// Comprueba que el resumen coloca cada numero en su sitio:
//
//   node scripts/verificar-resumen.js
//
// Es lo mas facil de romper de toda la analitica y lo que peor se nota. El
// resumen pide decenas de cosas a Redis en una sola tuberia y luego recorre
// las respuestas por posicion (resultados[i++]). Si se añade o se quita una
// peticion y no se ajusta el recorrido, no falla nada: los errores de un dia
// aparecen como peticiones, los nuevos como personas, y el panel enseña
// numeros perfectamente creibles y equivocados.
//
// Aqui se sustituye Redis por un doble que responde un valor distinto a cada
// comando, para poder comprobar donde acaba cada uno.
const assert = require("node:assert/strict");
const path = require("node:path");

// --- El doble de Redis ------------------------------------------------------

// Lo que responde cada comando, por clave. Numeros bien distintos entre si
// para que un cruce se vea a la legua.
const respuestas = new Map();
const responder = (comando, clave, valor) => respuestas.set(`${comando} ${clave}`, valor);

const ejecutar = (comando, claves) => {
  const clave = claves[0];
  if (respuestas.has(`${comando} ${clave}`)) return respuestas.get(`${comando} ${clave}`);
  // pfcount sobre varias claves = la union. Para el doble basta con sumar.
  if (comando === "pfcount" && claves.length > 1) {
    return claves.reduce((s, k) => s + (respuestas.get(`pfcount ${k}`) || 0), 0);
  }
  if (comando === "hgetall") return {};
  if (comando === "smembers") return [];
  if (comando === "get") return null;
  return 0;
};

// Lo ultimo que se mando, para comprobar el camino de escritura.
let ultimosPasos = [];

const hacerTuberia = () => {
  const pasos = [];
  ultimosPasos = pasos;
  const tuberia = new Proxy({}, {
    get: (_, prop) => {
      if (prop === "exec") {
        return async () => pasos.map(([comando, claves]) => [null, ejecutar(comando, claves)]);
      }
      return (...args) => {
        pasos.push([String(prop), args.filter((a) => typeof a === "string")]);
        return tuberia;
      };
    },
  });
  return tuberia;
};

const redisClient = {
  pipeline: hacerTuberia,
  pfcount: async (...claves) => ejecutar("pfcount", claves),
  set: async () => "OK",
};

const rutaRedis = require.resolve(path.join(__dirname, "..", "libs", "redis.client.js"));
require.cache[rutaRedis] = {
  id: rutaRedis, filename: rutaRedis, loaded: true,
  exports: { redisClient, getOrSetCache: async (k, cb) => cb(), invalidateCache: async () => {}, invalidateKeys: async () => {} },
};

const { resumen, registrarVisita } = require("../services/analitica.service");
const {
  clavePersonas,
  clavePeticiones,
  claveErrores,
  claveHistoricoAlEmpezar,
  claveVersionesDelDia,
  clavePersonasVersion,
  claveHistorico,
  miembroDeVersion,
  miembroDeError,
} = require("../libs/analitica.keys");

let hechas = 0;
const prueba = async (nombre, fn) => {
  try { await fn(); hechas += 1; console.log("  ok  " + nombre); }
  catch (e) { console.error("  FALLA  " + nombre + "\n        " + e.message); process.exitCode = 1; }
};

(async () => {
  // Dos dias, con la hora fijada para que 'ultimosDias' de siempre lo mismo.
  const cuando = new Date("2026-12-05T18:00:00Z"); // mediodia en Galapagos
  const AYER = "2026-12-04";
  const HOY = "2026-12-05";

  console.log("\nCada numero acaba en su sitio");

  respuestas.clear();
  // Personas: un numero distinto por dia y plataforma.
  responder("pfcount", clavePersonas("web", AYER), 11);
  responder("pfcount", clavePersonas("ios", AYER), 12);
  responder("pfcount", clavePersonas("web", HOY), 21);
  responder("pfcount", clavePersonas("ios", HOY), 22);
  // Peticiones: otros numeros, bien lejos.
  responder("get", clavePeticiones("web", AYER), "1100");
  responder("get", clavePeticiones("ios", AYER), "1200");
  responder("get", clavePeticiones("web", HOY), "2100");
  responder("get", clavePeticiones("ios", HOY), "2200");
  // Historico: 100 al empezar ayer, 130 al empezar hoy, 145 mañana.
  responder("get", claveHistoricoAlEmpezar(AYER), "100");
  responder("get", claveHistoricoAlEmpezar(HOY), "130");
  responder("get", claveHistoricoAlEmpezar("2026-12-06"), "145");
  responder("pfcount", claveHistorico(), 145);
  // Errores de hoy.
  responder("hgetall", claveErrores(HOY), { [miembroDeError("/api/v1/events/recA", 500)]: "4" });
  // Versiones vistas hoy.
  responder("smembers", claveVersionesDelDia(HOY), [miembroDeVersion("ios", "1.0.0")]);
  responder("pfcount", clavePersonasVersion("ios", "1.0.0", HOY), 22);

  const datos = await resumen({ dias: 2, cuando });

  await prueba("las personas de cada dia y plataforma no se cruzan", () => {
    assert.equal(datos.porDia[0].personas.web, 11);
    assert.equal(datos.porDia[0].personas.ios, 12);
    assert.equal(datos.porDia[1].personas.web, 21);
    assert.equal(datos.porDia[1].personas.ios, 22);
  });

  await prueba("las peticiones no acaban donde las personas", () => {
    assert.equal(datos.porDia[0].peticiones.web, 1100);
    assert.equal(datos.porDia[1].peticiones.ios, 2200);
    assert.equal(datos.porDia[0].peticionesTotal, 2300);
  });

  await prueba("los nuevos salen de la resta del historico", () => {
    // Ayer: 130 - 100 = 30. Hoy: 145 - 130 = 15.
    assert.equal(datos.porDia[0].nuevos, 30);
    assert.equal(datos.porDia[1].nuevos, 15);
    assert.equal(datos.totales.nuevos, 45);
  });

  await prueba("los errores van al dia que les toca", () => {
    assert.equal(datos.porDia[0].erroresTotal, 0);
    assert.equal(datos.porDia[1].erroresTotal, 4);
    assert.deepEqual(datos.errores, [{ grupo: "events/:id", codigo: 500, veces: 4 }]);
    assert.equal(datos.totales.errores, 4);
  });

  await prueba("las versiones se leen con su plataforma", () => {
    assert.deepEqual(datos.versiones, [{ plataforma: "ios", version: "1.0.0", personas: 22 }]);
  });

  await prueba("el rango de fechas es el que se pidio", () => {
    assert.equal(datos.desde, AYER);
    assert.equal(datos.hasta, HOY);
    assert.equal(datos.porDia.length, 2);
    assert.equal(datos.porDia[0].fecha, AYER);
  });

  console.log("\nSin nada guardado todavia");
  respuestas.clear();
  const vacio = await resumen({ dias: 2, cuando });
  await prueba("todo a cero y nada a 'undefined' ni 'NaN'", () => {
    assert.equal(vacio.totales.personas, 0);
    assert.equal(vacio.totales.peticiones, 0);
    assert.equal(vacio.totales.errores, 0);
    assert.deepEqual(vacio.versiones, []);
    assert.deepEqual(vacio.errores, []);
    const texto = JSON.stringify(vacio);
    assert.ok(!texto.includes("undefined"), "no se cuela 'undefined'");
    assert.ok(!texto.includes("NaN"), "no se cuela 'NaN'");
  });
  await prueba("sin foto del historico, los nuevos son null y no cero", () => {
    // 'No lo sabemos' no es 'no vino nadie'.
    assert.equal(vacio.porDia[0].nuevos, null);
  });

  console.log("\nAl apuntar una visita");
  respuestas.clear();

  await registrarVisita({
    plataforma: "ios", version: "1.0.0", ruta: "/api/v1/events", estado: 200,
    usuario: "recUSER", ip: "1.1.1.1", navegador: "app", cuando,
  });
  const buena = ultimosPasos.map(([comando, claves]) => comando + " " + claves[0]);

  await prueba("una respuesta buena no apunta ningun error", () => {
    assert.ok(!buena.some((paso) => paso.startsWith("hincrby")), buena.join("\n"));
  });

  await prueba("se apunta persona, peticion, version e historico", () => {
    assert.ok(buena.includes("pfadd " + clavePersonas("ios", HOY)));
    assert.ok(buena.includes("incr " + clavePeticiones("ios", HOY)));
    assert.ok(buena.includes("pfadd " + clavePersonasVersion("ios", "1.0.0", HOY)));
    assert.ok(buena.includes("pfadd " + claveHistorico()));
  });

  await prueba("el historico no caduca; lo demas si", () => {
    // Si caducara, se perderia la unica forma de saber quien es nuevo.
    const expiraciones = ultimosPasos.filter(([c]) => c === "expire").map(([, k]) => k[0]);
    assert.ok(!expiraciones.includes(claveHistorico()));
    assert.ok(expiraciones.includes(clavePersonas("ios", HOY)));
  });

  await registrarVisita({
    plataforma: "web", version: "1.0.0", ruta: "/api/v1/events/recABC", estado: 500,
    usuario: null, ip: "1.1.1.1", navegador: "Chrome", cuando,
  });
  const mala = ultimosPasos.map(([comando, claves]) => comando + " " + claves[0]);

  await prueba("un 500 si apunta el error, con su ruta y su codigo", () => {
    assert.ok(mala.includes("hincrby " + claveErrores(HOY)), mala.join("\n"));
    const paso = ultimosPasos.find(([c]) => c === "hincrby");
    assert.ok(paso[1].includes(miembroDeError("/api/v1/events/recABC", 500)), paso[1].join("|"));
  });

  console.log(`\n${hechas} comprobaciones pasadas${process.exitCode ? " (con fallos)" : ""}\n`);
})();
