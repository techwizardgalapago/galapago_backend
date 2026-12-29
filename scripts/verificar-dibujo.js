// Ejecuta el script del panel contra un DOM de mentira:
//
//   node scripts/verificar-dibujo.js
//
// El panel es una pagina suelta sin ninguna herramienta detras: un id mal
// escrito o una propiedad que no existe no da error en ningun sitio, solo deja
// la pagina en blanco (o peor, media pagina) y nadie se entera hasta que
// alguien la abre. Peor aun, el propio panel envuelve el dibujo en un .catch(),
// asi que un fallo al pintar se traga solo y se queda en 'No se pudieron
// cargar los numeros', que parece un problema de la clave.
//
// Aqui se monta el DOM mas pequeño que el script necesita, con los ids sacados
// de la propia pagina, y se le dan unos datos con todos los casos raros dentro:
// un dia sin nadie, un 'nuevos' que es null, horas a cero y al maximo, para que
// ningun alto ni ningun ancho salga como 'NaN%'.
const fs = require("fs");
const assert = require("node:assert/strict");
const RUTA = require("node:path").join(__dirname, "..", "views", "analitica.html");

const html = fs.readFileSync(RUTA, "utf8");

// --- Un DOM del tamaño justo ------------------------------------------------

const crear = (tag) => {
  const n = {
    tagName: String(tag).toLowerCase(),
    children: [],
    style: {},
    _clases: new Set(),
    _text: "",
    _attrs: {},
    hidden: false,
    parentNode: null,
    appendChild(h) { h.parentNode = n; n.children.push(h); return h; },
    removeChild(h) { n.children = n.children.filter((c) => c !== h); return h; },
    setAttribute(k, v) { n._attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(n._attrs, k) ? n._attrs[k] : null; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    // Las tablas se construyen con la API de verdad, asi que hace falta.
    createTHead() { return n.appendChild(crear("thead")); },
    createTBody() { return n.appendChild(crear("tbody")); },
    insertRow() {
      const fila = crear("tr");
      fila.insertCell = () => fila.appendChild(crear("td"));
      return n.appendChild(fila);
    },
    insertCell() { return n.appendChild(crear("td")); },
  };
  n.classList = {
    add: (c) => n._clases.add(c),
    remove: (c) => n._clases.delete(c),
    contains: (c) => n._clases.has(c),
    toggle: (c, si) => { const poner = si === undefined ? !n._clases.has(c) : !!si; return poner ? n._clases.add(c) && true : (n._clases.delete(c), false); },
  };
  Object.defineProperty(n, "className", {
    get: () => [...n._clases].join(" "),
    set: (v) => { n._clases = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(n, "textContent", {
    get: () => (n.children.length ? n.children.map((c) => c.textContent).join("") : n._text),
    // Igual que en un navegador: asignar textContent borra los hijos.
    set: (v) => { n.children = []; n._text = String(v); },
  });
  return n;
};

const CODIGO = html.match(/<script>([\s\S]*?)<\/script>/)[1];

/**
 * Monta un DOM limpio, le da un payload y corre el script de la pagina.
 *
 * Es una funcion y no codigo suelto para poder pasarle mas de un escenario: el
 * panel se ve distinto el primer dia (todo a cero) que con un mes de uso, y el
 * primer dia es justo el que nadie prueba.
 */
async function montar(payload) {
  // Los ids salen de la pagina, no de una lista escrita aqui: con una lista
  // propia, renombrar un id en el HTML no rompia nada y la comprobacion pasaba
  // igual con la pagina estropeada.
  const nodos = new Map();
  [...html.matchAll(/\bid="([^"]+)"/g)].forEach(([, id]) => nodos.set(id, crear("div")));

  // Los botones de 'Ver tabla' no tienen id, se buscan por clase. Se sacan de
  // sus data-para para que un data-para que no exista como id salte aqui.
  const botonesTabla = [...html.matchAll(/data-para="([^"]+)"/g)].map(([, para]) => {
    const b = crear("button");
    b.className = "verTabla";
    b.setAttribute("data-para", para);
    return b;
  });

  let pedido = false;
  global.fetch = () => {
    pedido = true;
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) });
  };
  global.document = {
    getElementById: (id) => nodos.get(id) || null,
    createElement: crear,
    createTextNode: (t) => { const n = crear("#text"); n.textContent = t; return n; },
    querySelectorAll: (sel) => {
      if (sel === ".verTabla") return botonesTabla;
      throw new Error("el doble no sabe buscar '" + sel + "'");
    },
  };

  new Function(CODIGO)();
  await new Promise((listo) => setTimeout(listo, 20));
  return { nodos, botonesTabla, pedido: () => pedido };
}

// --- Unos datos con todos los casos raros dentro ------------------------------

const payload = {
  desde: "2026-12-01", hasta: "2026-12-03",
  plataformas: ["web", "ios", "android", "otra"],
  porDia: [
    { fecha: "2026-12-01", personasTotal: 10, peticionesTotal: 100, nuevos: 10, personas: { web: 5, ios: 5 }, peticiones: { web: 50, ios: 50 }, errores: [], erroresTotal: 0 },
    { fecha: "2026-12-02", personasTotal: 14, peticionesTotal: 140, nuevos: null, personas: { web: 7, ios: 7 }, peticiones: { web: 70, ios: 70 }, errores: [], erroresTotal: 0 },
    { fecha: "2026-12-03", personasTotal: 0, peticionesTotal: 0, nuevos: 0, personas: {}, peticiones: {}, errores: [], erroresTotal: 0 },
  ],
  versiones: [
    { plataforma: "ios", version: "1.0.0", personas: 9 },
    { plataforma: "web", version: "otra", personas: 3 },
  ],
  errores: [{ grupo: "events/:id", codigo: 500, veces: 4 }],
  horas: Array.from({ length: 24 }, (_, h) => ({ hora: h, peticiones: h === 20 ? 900 : (h === 9 ? 300 : 0) })),
  rutas: [{ grupo: "events", veces: 400 }, { grupo: "venues/:id", veces: 250 }],
  lentitud: [
    { grupo: "events", veces: 400, lentas: 3, media: 100 },
    { grupo: "venues/:id", veces: 250, lentas: 0, media: 2 },
  ],
  retencion: [
    { fecha: "2026-12-01", siguiente: "2026-12-02", personas: 10, vuelven: 3, porcentaje: 30 },
    { fecha: "2026-12-02", siguiente: "2026-12-03", personas: 0, vuelven: 0, porcentaje: null },
  ],
  fichas: [
    { tipo: "evento", id: "recAAAAAAAAAAAAAA", titulo: "Fiesta de la Isla", veces: 31 },
    { tipo: "local", id: "recBBBBBBBBBBBBBB", titulo: "El Muelle", veces: 12 },
    // Una ficha que se abrio pero de la que no se guardo el nombre.
    { tipo: "sitio", id: "recCCCCCCCCCCCCCC", titulo: "", veces: 4 },
  ],
  umbralLentoMs: 1000,
  tipoDeDia: {
    laborables: { dias: 2, personas: 24, media: 12 },
    finde: { dias: 1, personas: 0, media: 0 },
  },
  anterior: { desde: "2026-11-28", hasta: "2026-11-30", personas: 16, peticiones: 200, nuevos: 20 },
  variacion: { personas: 25, peticiones: 20, nuevos: -50 },
  totales: {
    personas: 20, personasPorPlataforma: { web: 12, ios: 12, android: 0, otra: 0 },
    peticiones: 240, errores: 4, nuevos: 10, lentas: 3, mediaMs: 62,
  },
};

// --- Las comprobaciones --------------------------------------------------------

let hechas = 0;
const prueba = (nombre, fn) => {
  try { fn(); hechas += 1; console.log("  ok  " + nombre); }
  catch (e) { console.error("  FALLA  " + nombre + "\n        " + e.message); process.exitCode = 1; }
};

let nodos;
let botonesTabla;
const $ = (id) => {
  const n = nodos.get(id);
  assert.ok(n, "la pagina no tiene el id '" + id + "'");
  return n;
};
const hijos = (id, tag) => $(id).children.filter((c) => c.tagName === tag);

/** Un payload con todo a cero: el panel recien desplegado. */
const vacio = {
  desde: "2026-12-01", hasta: "2026-12-03",
  plataformas: ["web", "ios", "android", "otra"],
  porDia: payload.porDia.map((f) => ({ ...f, personasTotal: 0, peticionesTotal: 0, nuevos: null })),
  versiones: [], errores: [],
  horas: Array.from({ length: 24 }, (_, h) => ({ hora: h, peticiones: 0 })),
  rutas: [], lentitud: [],
  fichas: [],
  retencion: payload.retencion.map((r) => ({ ...r, personas: 0, vuelven: 0, porcentaje: null })),
  tipoDeDia: { laborables: { dias: 0, personas: 0, media: 0 }, finde: { dias: 0, personas: 0, media: 0 } },
  anterior: { desde: "2026-11-28", hasta: "2026-11-30", personas: 0, peticiones: 0, nuevos: null },
  // Nada antes con lo que comparar.
  variacion: { personas: null, peticiones: null, nuevos: null },
  umbralLentoMs: 1000,
  totales: {
    personas: 0, personasPorPlataforma: { web: 0, ios: 0, android: 0, otra: 0 },
    peticiones: 0, errores: 0, nuevos: 0, lentas: 0, mediaMs: 0,
  },
};

(async () => {
  let montado = await montar(payload);
  nodos = montado.nodos;
  botonesTabla = montado.botonesTabla;

  console.log("\nEl panel se dibuja entero");

  prueba("pide los datos y no se va por el camino del error", () => {
    assert.ok(montado.pedido(), "no llego a pedir los datos");
    // El panel envuelve el dibujo en un .catch(), asi que un fallo al pintar no
    // revienta: solo cambia este texto. Comprobarlo es lo que impide que esta
    // prueba pase con la pagina rota.
    assert.ok(
      !$("rango").textContent.startsWith("No se pudieron"),
      "se fue por el catch: " + $("rango").textContent
    );
    assert.equal($("rango").textContent, "2026-12-01 → 2026-12-03");
    assert.equal($("panel").classList.contains("cargando"), false, "se queda a media luz");
  });

  prueba("las cifras de cabecera salen donde toca", () => {
    assert.equal($("personas").textContent, "20");
    assert.equal($("nuevos").textContent, "10");
    assert.equal($("errores").textContent, "4");
    assert.equal($("lentas").textContent, "3");
    assert.equal($("etiquetaLentas").textContent, "respuestas de más de 1 s");
    // La media de los dias que tienen dato: solo el de 30%, el otro es null.
    assert.equal($("vuelven").textContent, "30%");
  });

  prueba("la comparacion con el periodo anterior lleva flecha, no solo color", () => {
    // Sin la flecha, quien no distinga el rojo del verde no sabe si sube.
    const sube = $("deltaPersonas");
    assert.match(sube.textContent, /^▲ \+25% frente a los 30 días previos$/);
    assert.ok(sube.classList.contains("sube"));
    const baja = $("deltaNuevos");
    assert.match(baja.textContent, /^▼ -50% /);
    assert.ok(baja.classList.contains("baja"));
    assert.equal(baja.classList.contains("sube"), false);
  });

  prueba("las peticiones se llaman peticiones, con su media por persona", () => {
    // 'Aperturas' multiplicaba el uso real: la app pide varias cosas cada vez
    // que arranca, porque se descarga todo de golpe.
    const t = $("peticiones").textContent;
    assert.match(t, /240 peticiones a la API/);
    assert.match(t, /12 por persona/); // 240 / 20
  });

  prueba("entre semana y fin de semana salen como media por dia", () => {
    const nombres = $("tipoDeDia").children
      .filter((c) => c.classList.contains("nom"))
      .map((c) => c.textContent);
    // El finde se lista aunque su media sea 0: 'el fin de semana no se usa' es
    // un dato, no un hueco. Lo que no se lista es un tipo de dia que no ha
    // ocurrido en el periodo (dias = 0), que es otra cosa.
    assert.deepEqual(nombres, ["Entre semana", "Fin de semana"]);
    const valores = $("tipoDeDia").children
      .filter((c) => c.classList.contains("val"))
      .map((c) => c.textContent);
    assert.deepEqual(valores, ["12 al día", "0 al día"]);
    const anchos = $("tipoDeDia").children
      .filter((c) => c.classList.contains("pista"))
      .map((c) => c.children[0].style.width);
    assert.deepEqual(anchos, ["100%", "0%"]);
  });

  prueba("lo que va mal se marca en rojo, y solo si lo hay", () => {
    assert.ok($("tarjetaErrores").classList.contains("mal"));
    assert.ok($("tarjetaLentas").classList.contains("mal"));
  });

  prueba("las 24 horas, medidas contra un eje redondo", () => {
    const cols = $("horas").children[0].children[1].children;
    assert.equal(cols.length, 24);
    const altos = cols.map((c) => c.children[0].style.height);
    // El maximo es 900, pero el eje sube a 1000: un eje que dice '4898' no
    // sirve para comparar nada. La punta ocupa entonces el 90%, no el 100%.
    assert.equal(altos[20], "90%");
    assert.equal(altos[9], "30%");
    assert.equal(altos[0], "0%", "una hora sin nada no dibuja barra");
    assert.ok(!altos.some((a) => a.includes("NaN")), altos.join(" "));
  });

  prueba("el eje se etiqueta con el numero redondo, no con el maximo", () => {
    const lineas = $("horas").children[0].children[0].children;
    // Tres lineas: arriba, la mitad, y la de base, que no lleva numero.
    assert.equal(lineas.length, 3);
    assert.equal(lineas[0].textContent, "1000");
    assert.equal(lineas[1].textContent, "500");
    assert.equal(lineas[2].textContent, "");
  });

  prueba("la etiqueta de en medio nunca miente ni repite a la de arriba", () => {
    // Las dos cosas se vieron en el panel de verdad el primer dia: con un
    // maximo de 1 las dos etiquetas decian '1', y con 23 el techo era 25 y la
    // de en medio decia '13' con la linea puesta en 12,5.
    const codigo = fs.readFileSync(RUTA, "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
    const techo = new Function(
      codigo.slice(codigo.indexOf("var ESCALONES"), codigo.indexOf("function columnas")) +
      "; return techo;"
    )();
    [1, 2, 3, 7, 14, 23, 99, 217, 900, 4898, 123456].forEach((maximo) => {
      const t = techo(maximo);
      assert.ok(t >= maximo, maximo + ": el techo se queda corto (" + t + ")");
      assert.ok(Number.isInteger(t), maximo + ": techo no entero (" + t + ")");
      assert.ok(Number.isInteger(t / 2), maximo + ": la mitad no es entera (" + t / 2 + ")");
      assert.notEqual(t, t / 2, maximo + ": las dos etiquetas dirian lo mismo");
      // Y que no se pase de la raya: mas del doble del dato es un grafico de
      // barras diminutas en un marco vacio.
      assert.ok(t <= Math.max(2, maximo * 2), maximo + ": demasiado aire (" + t + ")");
    });
  });

  prueba("cada columna se puede leer sin el raton", () => {
    // El globo nunca puede ser la unica forma de leer un numero.
    const cols = $("horas").children[0].children[1].children;
    assert.equal(cols[20].getAttribute("aria-label"), "20:00: 900 peticiones");
    assert.equal(cols[20].tagName, "button", "enfocable con el teclado");
  });

  prueba("la retencion va en escala de 0 a 100, no al maximo del periodo", () => {
    // Un 30% tiene que parecer un 30% aunque sea el maximo que hay.
    const cols = $("retencion").children[0].children[1].children;
    assert.equal(cols.length, 2);
    assert.equal(cols[0].children[0].style.height, "30%");
    // Sin nadie el primer dia no hay porcentaje: 'sin dato', no '0%'.
    assert.equal(cols[1].getAttribute("aria-label"), "mié 2 dic → jue 3 dic: sin dato");
  });

  prueba("ningun ancho de las listas se pasa ni sale NaN", () => {
    ["plataformas", "versiones", "rutas", "tipoDeDia"].forEach((id) => {
      const anchos = $(id).children
        .filter((c) => c.classList.contains("pista"))
        .map((c) => c.children[0].style.width);
      assert.ok(anchos.length, "la lista '" + id + "' esta vacia");
      anchos.forEach((a) => {
        assert.ok(!a.includes("NaN"), id + ": " + a);
        assert.ok(parseFloat(a) >= 0 && parseFloat(a) <= 100, id + ": " + a);
      });
    });
    // La plataforma con 0 personas no se lista: una barra vacia no dice nada.
    assert.equal($("plataformas").children.filter((c) => c.classList.contains("pista")).length, 2);
  });

  prueba("las tablas de 'que va lento' y 'que falla' se llenan", () => {
    const lento = hijos("lentitud", "table")[0];
    assert.ok(lento, "no hay tabla de lentitud");
    assert.ok(lento.textContent.includes("100 ms"));
    assert.ok(hijos("fallos", "table")[0].textContent.includes("500"));
  });

  prueba("la nota de lentitud lleva la media del periodo", () => {
    assert.ok($("notaLentitud").textContent.includes("62 ms"), $("notaLentitud").textContent);
  });

  prueba("se avisa de que las plataformas sumen mas que el total", () => {
    // 12 + 12 = 24 contra 20 en el total. Sin la nota, cuadrar las cifras a
    // mano parece imposible y da la sensacion de que esto esta roto.
    assert.equal($("notaPlataformas").hidden, false);
  });

  console.log("\nLos botones de 'Ver tabla'");

  prueba("hay un boton por cada grafico, y apunta a ids que existen", () => {
    assert.equal(botonesTabla.length, 3, "deberia haber uno por grafico");
    botonesTabla.forEach((b) => {
      const para = b.getAttribute("data-para");
      assert.ok(nodos.get(para), "no existe el grafico '" + para + "'");
      assert.ok(nodos.get(para + "Tabla"), "no existe la tabla '" + para + "Tabla'");
      assert.ok(b.onclick, "el boton de '" + para + "' no tiene nada enganchado");
    });
  });

  prueba("al pulsarlo se cambia el grafico por su tabla, y vuelve", () => {
    const boton = botonesTabla[0];
    const para = boton.getAttribute("data-para");
    assert.equal($(para).classList.contains("oculto"), false);
    boton.onclick();
    assert.equal($(para).classList.contains("oculto"), true, "el grafico sigue a la vista");
    assert.equal($(para + "Tabla").classList.contains("oculto"), false, "la tabla no aparece");
    assert.equal(boton.textContent, "Ver gráfico");
    boton.onclick();
    assert.equal($(para).classList.contains("oculto"), false);
    assert.equal(boton.textContent, "Ver tabla");
  });

  prueba("la tabla gemela lleva los mismos numeros que el grafico", () => {
    // Si no, el panel seria accesible de mentira: la tabla esta para que nadie
    // dependa del color ni del raton.
    const t = hijos("horasTabla", "table")[0];
    assert.ok(t, "no se pinto la tabla de horas");
    assert.ok(t.textContent.includes("20:00"));
    assert.ok(t.textContent.includes("900"));
    const dias = hijos("diasTabla", "table")[0].textContent;
    // El 'nuevos' que es null sale como guion, no como cero.
    assert.ok(dias.includes("–"), "un nuevos null tiene que ser un guion: " + dias);
  });

  prueba("las fichas mas abiertas salen en orden y con su tipo en castellano", () => {
    const filas = hijos("fichas", "table")[0].children[1].children;
    assert.equal(filas.length, 3);
    assert.deepEqual(
      filas[0].children.map((c) => String(c.textContent)),
      ["Evento", "Fiesta de la Isla", "31"]
    );
    assert.equal(filas[1].children[0].textContent, "Local");
  });

  prueba("una ficha sin nombre guardado sale igual, con su id", () => {
    // Si se cayera de la tabla, el total de la tarjeta mentiria.
    const filas = hijos("fichas", "table")[0].children[1].children;
    const ultima = filas[2].children.map((c) => String(c.textContent));
    assert.deepEqual(ultima, ["Sitio", "recCCCCCCCCCCCCCC", "4"]);
  });

  console.log("\nRecien desplegado, con todo a cero");
  montado = await montar(vacio);
  nodos = montado.nodos;

  prueba("ningun grafico deja el marco vacio con su eje y nada dentro", () => {
    // Un marco con tres lineas y ni una barra parece roto aunque el dato sea
    // correcto. Esto se vio en el panel de verdad el primer dia.
    ["horas", "dias", "retencion"].forEach((id) => {
      const lienzos = $(id).children.filter((c) => c.classList.contains("lienzo"));
      assert.equal(lienzos.length, 0, id + ": dibuja un marco sin barras");
      const aviso = $(id).children.filter((c) => c.classList.contains("vacio"));
      assert.equal(aviso.length, 1, id + ": no dice por que no hay nada");
      assert.ok(aviso[0].textContent.length > 10, id + ": " + aviso[0].textContent);
    });
  });

  prueba("el de retencion no dice 'no hay datos', dice que nadie volvio", () => {
    // No es lo mismo. Con un dia de uso no hay a quien seguirle la pista.
    const aviso = $("retencion").children.filter((c) => c.classList.contains("vacio"))[0];
    assert.match(aviso.textContent, /vuelto nadie/);
  });

  prueba("las cifras en cero salen como cero, sin 'undefined' ni 'NaN'", () => {
    assert.equal($("personas").textContent, "0");
    assert.equal($("nuevos").textContent, "0");
    // Sin ningun dia con dato no hay media posible: raya, no 0%.
    assert.equal($("vuelven").textContent, "—");
    assert.equal($("etiquetaVuelven").textContent, "aún no se puede calcular");
    // Y nada en rojo: un cero en rojo asusta sin motivo.
    assert.equal($("tarjetaErrores").classList.contains("mal"), false);
    assert.equal($("tarjetaLentas").classList.contains("mal"), false);
  });

  prueba("sin periodo anterior no se pinta ningun porcentaje", () => {
    // Un '+100%' salido de un cero de partida es un numero inventado al lado
    // de uno de verdad.
    assert.equal($("deltaPersonas").textContent, "");
    assert.equal($("deltaNuevos").textContent, "");
    assert.equal($("deltaPersonas").classList.contains("sube"), false);
    assert.equal($("deltaPersonas").classList.contains("baja"), false);
  });

  prueba("sin nadie, la media por persona no divide por cero", () => {
    const t = $("peticiones").textContent;
    assert.ok(!t.includes("NaN") && !t.includes("Infinity"), t);
    assert.ok(!t.includes("por persona"), "no hay media que dar: " + t);
  });

  prueba("las listas vacias tampoco se quedan en blanco", () => {
    ["plataformas", "versiones", "rutas"].forEach((id) => {
      const texto = $(id).textContent;
      assert.ok(texto.length > 10, id + ": no dice nada (" + texto + ")");
    });
  });

  prueba("sin ninguna ficha abierta lo dice, no deja la tabla sola", () => {
    const filas = hijos("fichas", "table")[0].children[1].children;
    assert.equal(filas.length, 1);
    assert.match(filas[0].children[0].textContent, /ninguna ficha/);
  });

  console.log(`\n${hechas} comprobaciones pasadas${process.exitCode ? " (con fallos)" : ""}\n`);
})();
