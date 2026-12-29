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
  // pfcount sobre varias claves = la union. Para el doble basta con sumar.
  //
  // Va antes del atajo de una sola clave a proposito: al reves, un PFCOUNT de
  // ocho claves cuya primera tenia valor devolvia solo esa, y las cuentas del
  // periodo entero se comprobaban contra un numero que no era la union.
  if (comando === "pfcount" && claves.length > 1) {
    return claves.reduce((s, k) => s + (respuestas.get(`pfcount ${k}`) || 0), 0);
  }
  const clave = claves[0];
  if (respuestas.has(`${comando} ${clave}`)) return respuestas.get(`${comando} ${clave}`);
  // Como responde Redis de verdad, que es lo que importa: EXPIRE sobre una
  // clave que existe devuelve 1. Devolver 0 aqui haria que la prueba de la
  // foto del historico pasara incluso con el error que viene a cazar.
  if (comando === "expire") return 1;
  // MGET devuelve una lista, una entrada por clave, con null donde no hay
  // nada. Sin esto devolvia 0 y la comprobacion del periodo anterior pasaba
  // sin comprobar nada.
  if (comando === "mget") return claves.map((k) => respuestas.get(`get ${k}`) ?? null);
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
      // length es un numero, no un comando. El servicio lo usa para apuntar en
      // que posicion de la tuberia va el EXISTS: si aqui devolviera una funcion,
      // el indice seria basura y la prueba no comprobaria nada.
      if (prop === "length") return pasos.length;
      return (...args) => {
        pasos.push([String(prop), args.filter((a) => typeof a === "string")]);
        return tuberia;
      };
    },
  });
  return tuberia;
};

// Lo que se escribio fuera de la tuberia (la foto del historico).
let fotosGuardadas = [];

const redisClient = {
  pipeline: hacerTuberia,
  pfcount: async (...claves) => ejecutar("pfcount", claves),
  hgetall: async (clave) => ejecutar("hgetall", [clave]),
  hexists: async (clave, campo) => ejecutar("hexists", [clave, campo]),
  set: async (clave, valor) => { fotosGuardadas.push([clave, valor]); return "OK"; },
};

const rutaRedis = require.resolve(path.join(__dirname, "..", "libs", "redis.client.js"));
require.cache[rutaRedis] = {
  id: rutaRedis, filename: rutaRedis, loaded: true,
  exports: { redisClient, getOrSetCache: async (k, cb) => cb(), invalidateCache: async () => {}, invalidateKeys: async () => {} },
};

const { resumen, registrarVisita, apuntarVista } = require("../services/analitica.service");
const { variacion } = require("../services/analitica.puro");
const {
  clavePersonas,
  clavePeticiones,
  claveErrores,
  claveHistoricoAlEmpezar,
  claveVersionesDelDia,
  clavePersonasVersion,
  claveHistorico,
  claveHoras,
  claveRutas,
  claveVistas,
  claveTitulos,
  miembroDeVista,
  LIMITE_FICHAS_DIA,
  claveLentitud,
  campoLentitud,
  miembroDeVersion,
  miembroDeError,
  UMBRAL_LENTO_MS,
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
  // El periodo de antes: 2026-12-02 y 2026-12-03, con la mitad de gente.
  responder("pfcount", clavePersonas("web", "2026-12-02"), 5);
  responder("pfcount", clavePersonas("ios", "2026-12-03"), 6);
  responder("get", clavePeticiones("web", "2026-12-02"), "500");
  responder("get", clavePeticiones("ios", "2026-12-03"), "600");
  responder("get", claveHistoricoAlEmpezar("2026-12-02"), "80");
  // Horas, rutas y tiempos de hoy.
  responder("hgetall", claveHoras(HOY), { "9": "300", "20": "900", "99": "7" });
  responder("hgetall", claveRutas(HOY), { events: "400", "venues/:id": "250" });
  responder("hgetall", claveLentitud(HOY), {
    [campoLentitud("events", "ms")]: "40000",
    [campoLentitud("events", "veces")]: "400",
    [campoLentitud("events", "lentas")]: "3",
    [campoLentitud("venues/:id", "ms")]: "500",
    [campoLentitud("venues/:id", "veces")]: "250",
  });
  // Union de los dos dias, para la retencion: 11+12+21+22 = 66 por separado,
  // pero el doble suma las claves, asi que la union sale 66 y no hay
  // solapamiento. Se comprueba el recorte, no un numero inventado.
  // Fichas miradas hoy y ayer, y sus nombres.
  responder("hgetall", claveVistas(HOY), {
    [miembroDeVista("evento", "recEVENTO111111")]: "7",
    [miembroDeVista("local", "recLOCAL2222222")]: "3",
    [miembroDeVista("sitio", "recSITIO3333333")]: "1",
  });
  responder("hgetall", claveVistas(AYER), {
    [miembroDeVista("evento", "recEVENTO111111")]: "2",
  });
  responder("hgetall", claveTitulos(), {
    [miembroDeVista("evento", "recEVENTO111111")]: "Fiesta de la Isla",
    [miembroDeVista("local", "recLOCAL2222222")]: "Bar Pepe",
  });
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

  await prueba("las horas no se cruzan con las rutas ni con los tiempos", () => {
    const h = Object.fromEntries(datos.horas.map((x) => [x.hora, x.peticiones]));
    assert.equal(h[9], 300);
    assert.equal(h[20], 900);
    assert.equal(datos.horas.length, 24, "siempre las 24 horas");
    // Un campo que no es una hora no puede colarse como si lo fuera.
    assert.equal(datos.horas.some((x) => x.peticiones === 7), false);
  });

  await prueba("que partes se usan sale ordenado de mas a menos", () => {
    assert.deepEqual(datos.rutas, [
      { grupo: "events", veces: 400 },
      { grupo: "venues/:id", veces: 250 },
    ]);
  });

  await prueba("la media es la suma partida por las veces, no la media de medias", () => {
    const events = datos.lentitud.find((f) => f.grupo === "events");
    const venues = datos.lentitud.find((f) => f.grupo === "venues/:id");
    assert.equal(events.media, 100); // 40000 / 400
    assert.equal(events.lentas, 3);
    assert.equal(venues.media, 2); // 500 / 250
    assert.equal(venues.lentas, 0, "sin campo 'lentas' es cero, no undefined");
    // Primero lo que mas duele. Si se ordenara por la media, 'events' (100 ms)
    // iria delante igual, asi que esto comprueba el criterio de verdad.
    assert.equal(datos.lentitud[0].grupo, "events");
    assert.equal(datos.totales.lentas, 3);
    // Pesada por el numero de respuestas: (40000 + 500) / 650 = 62.
    assert.equal(datos.totales.mediaMs, 62);
  });

  await prueba("quien repite no puede ser mas que el dia mas pequeño", () => {
    // Ayer 23 personas, hoy 43, y el doble da 66 de union: la resta sale 0.
    // Lo que se comprueba es que nunca pase del menor de los dos dias ni baje
    // de cero, que es lo unico que una resta de estimaciones puede hacer mal.
    assert.equal(datos.retencion.length, 1);
    const r = datos.retencion[0];
    assert.equal(r.fecha, AYER);
    assert.equal(r.siguiente, HOY);
    assert.ok(r.vuelven >= 0 && r.vuelven <= Math.min(r.personas, 43), JSON.stringify(r));
    assert.ok(r.porcentaje >= 0 && r.porcentaje <= 100, String(r.porcentaje));
  });

  await prueba("el periodo anterior es del mismo largo y va justo antes", () => {
    assert.equal(datos.anterior.desde, "2026-12-02");
    assert.equal(datos.anterior.hasta, "2026-12-03");
  });

  await prueba("los numeros de antes no se mezclan con los de ahora", () => {
    // El doble suma las claves en un PFCOUNT de varias: 5 + 6 = 11.
    assert.equal(datos.anterior.personas, 11);
    assert.equal(datos.anterior.peticiones, 1100);
    // Nuevos de antes: la foto del primer dia de ahora (100) menos la del
    // primer dia de antes (80).
    assert.equal(datos.anterior.nuevos, 20);
    // Y los de ahora siguen donde estaban.
    assert.equal(datos.totales.peticiones, 6600);
  });

  await prueba("la variacion se calcula contra ese periodo, no contra nada", () => {
    // Personas ahora 66 (el doble suma), antes 11: +500%.
    assert.equal(datos.variacion.personas, variacion(datos.totales.personas, 11));
    assert.equal(datos.variacion.peticiones, variacion(6600, 1100));
    assert.equal(datos.variacion.nuevos, variacion(45, 20));
  });

  await prueba("entre semana y fin de semana se separan bien", () => {
    // 2026-12-04 es viernes y 2026-12-05 sabado.
    assert.equal(datos.tipoDeDia.laborables.dias, 1);
    assert.equal(datos.tipoDeDia.finde.dias, 1);
    assert.equal(datos.tipoDeDia.laborables.media, datos.porDia[0].personasTotal);
    assert.equal(datos.tipoDeDia.finde.media, datos.porDia[1].personasTotal);
  });

  await prueba("las fichas se suman entre dias y salen de mas a menos", () => {
    assert.equal(datos.fichas.length, 3);
    assert.deepEqual(datos.fichas[0], {
      tipo: "evento", id: "recEVENTO111111", titulo: "Fiesta de la Isla", veces: 9,
    });
    assert.equal(datos.fichas[1].titulo, "Bar Pepe");
  });

  await prueba("una ficha sin nombre guardado sigue saliendo, con su id", () => {
    // Perder la fila por culpa de la etiqueta seria perder el dato.
    const sitio = datos.fichas.find((f) => f.tipo === "sitio");
    assert.equal(sitio.id, "recSITIO3333333");
    assert.equal(sitio.titulo, "");
    assert.equal(sitio.veces, 1);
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
    assert.deepEqual(vacio.rutas, []);
    assert.deepEqual(vacio.fichas, []);
    assert.deepEqual(vacio.lentitud, []);
    assert.equal(vacio.totales.lentas, 0);
    assert.equal(vacio.totales.mediaMs, 0);
    assert.equal(vacio.horas.length, 24);
    assert.equal(vacio.horas.every((h) => h.peticiones === 0), true);
    assert.equal(vacio.retencion[0].porcentaje, null, "sin nadie, null y no 0%");
    // Sin nada antes no hay porcentaje posible: null, nunca '+100%'.
    assert.equal(vacio.variacion.personas, null);
    assert.equal(vacio.variacion.peticiones, null);
    assert.equal(vacio.anterior.personas, 0);
    assert.equal(vacio.anterior.nuevos, null, "sin foto del historico, no se sabe");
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

  fotosGuardadas = [];
  await registrarVisita({
    plataforma: "ios", version: "1.0.0", ruta: "/api/v1/events", estado: 200,
    duracionMs: 1500, usuario: "recUSER", ip: "1.1.1.1", navegador: "app", cuando,
  });
  const buena = ultimosPasos.map(([comando, claves]) => comando + " " + claves[0]);

  await prueba("una respuesta buena no apunta ningun error", () => {
    assert.ok(!buena.includes("hincrby " + claveErrores(HOY)), buena.join("\n"));
  });

  await prueba("se apunta la hora, la ruta y lo que tardo", () => {
    assert.ok(buena.includes("hincrby " + claveHoras(HOY)));
    assert.ok(buena.includes("hincrby " + claveRutas(HOY)));
    assert.ok(buena.includes("hincrby " + claveLentitud(HOY)));
    const campos = ultimosPasos
      .filter(([c, k]) => c === "hincrby" && k[0] === claveLentitud(HOY))
      .map(([, k]) => k[1]);
    assert.ok(campos.includes(campoLentitud("events", "ms")), campos.join("|"));
    assert.ok(campos.includes(campoLentitud("events", "veces")));
    // 1500 ms pasa del umbral, asi que ademas cuenta como lenta.
    assert.ok(UMBRAL_LENTO_MS <= 1500);
    assert.ok(campos.includes(campoLentitud("events", "lentas")), campos.join("|"));
    // La hora: las 12 del mediodia en Galapagos.
    const hora = ultimosPasos.find(([c, k]) => c === "hincrby" && k[0] === claveHoras(HOY));
    assert.equal(hora[1][1], "12");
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

  fotosGuardadas = [];
  await registrarVisita({
    plataforma: "web", version: "1.0.0", ruta: "/api/v1/events/recABC", estado: 500,
    duracionMs: 20, usuario: null, ip: "1.1.1.1", navegador: "Chrome", cuando,
  });
  const mala = ultimosPasos.map(([comando, claves]) => comando + " " + claves[0]);

  await prueba("un 500 si apunta el error, con su ruta y su codigo", () => {
    assert.ok(mala.includes("hincrby " + claveErrores(HOY)), mala.join("\n"));
    // Por clave y no el primer hincrby que aparezca: ahora hay varios (horas,
    // rutas, lentitud) y el primero no es el del error.
    const paso = ultimosPasos.find(([c, k]) => c === "hincrby" && k[0] === claveErrores(HOY));
    assert.ok(paso[1].includes(miembroDeError("/api/v1/events/recABC", 500)), paso[1].join("|"));
  });

  await prueba("la foto del historico se toma aunque la peticion falle", () => {
    // El EXISTS se leia por el final de la tuberia, pero detras de el solo a
    // veces se añaden comandos (los errores, la lentitud). En una peticion que
    // fallaba se leia un EXPIRE, que vale 1, o sea 'ya estaba': la foto no se
    // tomaba nunca y los nuevos de ese dia se quedaban en null para siempre.
    // La visita de justo arriba es la del 500.
    assert.equal(fotosGuardadas.length, 1, JSON.stringify(fotosGuardadas));
    assert.equal(fotosGuardadas[0][0], claveHistoricoAlEmpezar(HOY));
  });

  for (const mala of [undefined, -1, NaN, Infinity, "vaya"]) {
    fotosGuardadas = [];
    await registrarVisita({
      plataforma: "web", version: "1.0.0", ruta: "/api/v1/events", estado: 200,
      duracionMs: mala, usuario: "recUSER", ip: "1.1.1.1", navegador: "app", cuando,
    });
    const pasos = ultimosPasos.map(([c, k]) => c + " " + k[0]);
    await prueba(`una duracion de '${String(mala)}' no ensucia la media`, () => {
      // Un valor raro se sumaria al total del dia para siempre y dejaria la
      // media inservible sin que nada diera error.
      assert.ok(!pasos.includes("hincrby " + claveLentitud(HOY)), pasos.join("\n"));
      // Y aun asi lo demas se sigue apuntando: la lentitud es lo unico que se
      // salta, no la visita entera.
      assert.ok(pasos.includes("hincrby " + claveHoras(HOY)));
      assert.equal(fotosGuardadas.length, 1, "la foto se toma igual");
    });
  }

  console.log("\nAl apuntar que alguien abre una ficha");

  const apuntar = async (datos) => { respuestas.clear(); return apuntarVista({ ...datos, cuando }); };
  const pasos = () => ultimosPasos.map(([c, k]) => c + " " + k.join(" "));

  await prueba("se apunta la ficha y se guarda su nombre la primera vez", async () => {
    const hecho = await apuntar({ tipo: "evento", id: "recABC1234567890", titulo: "Fiesta" });
    assert.equal(hecho, true);
    const todos = pasos();
    assert.ok(todos.some((p) => p.startsWith("hincrby " + claveVistas(HOY))), todos.join("\n"));
    assert.ok(todos.some((p) => p.startsWith("hset " + claveTitulos())), todos.join("\n"));
  });

  await prueba("si ya se habia visto, no se vuelve a escribir el nombre", async () => {
    respuestas.clear();
    responder("hexists", claveVistas(HOY), 1);
    const hecho = await apuntarVista({ tipo: "evento", id: "recABC1234567890", titulo: "Fiesta", cuando });
    assert.equal(hecho, true);
    // El nombre no cambia a diario; escribirlo en cada visita es gastar por gusto.
    assert.ok(!pasos().some((p) => p.startsWith("hset ")), pasos().join("\n"));
  });

  for (const malo of [
    { tipo: "inventado", id: "recABC1234567890" },
    { tipo: "evento", id: "aaa1" },
    { tipo: "evento", id: "rec" },
    { tipo: "evento", id: "" },
    { tipo: "evento" },
    {},
  ]) {
    await prueba(`'${JSON.stringify(malo)}' no escribe nada`, async () => {
      ultimosPasos = [];
      const hecho = await apuntar(malo);
      assert.equal(hecho, false);
      // Ni una sola orden a Redis: el filtro va antes de tocar nada.
      assert.equal(ultimosPasos.length, 0, pasos().join("\n"));
    });
  }

  await prueba("pasado el tope del dia, una ficha nueva ya no entra", async () => {
    // Es lo que impide que el hash crezca sin limite por mucho que insistan.
    respuestas.clear();
    responder("hexists", claveVistas(HOY), 0);
    responder("hlen", claveVistas(HOY), LIMITE_FICHAS_DIA);
    const hecho = await apuntarVista({ tipo: "evento", id: "recNUEVA12345678", cuando });
    assert.equal(hecho, false);
    assert.ok(!pasos().some((p) => p.startsWith("hincrby ")), pasos().join("\n"));
  });

  await prueba("pero una que ya estaba sigue contando aunque se llegue al tope", async () => {
    // No hace crecer el hash, asi que no hay motivo para perderla.
    respuestas.clear();
    responder("hexists", claveVistas(HOY), 1);
    responder("hlen", claveVistas(HOY), LIMITE_FICHAS_DIA * 10);
    assert.equal(await apuntarVista({ tipo: "local", id: "recVIEJA12345678", cuando }), true);
    assert.ok(pasos().some((p) => p.startsWith("hincrby " + claveVistas(HOY))));
  });

  console.log(`\n${hechas} comprobaciones pasadas${process.exitCode ? " (con fallos)" : ""}\n`);
})();
