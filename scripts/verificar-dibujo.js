// Ejecuta el script del panel contra un DOM de mentira:
//
//   node scripts/verificar-dibujo.js
//
// El panel es una pagina suelta sin ninguna herramienta detras: un id mal
// escrito o una propiedad que no existe no da error en ningun sitio, solo deja
// la pagina en blanco (o peor, media pagina) y nadie se entera hasta que
// alguien la abre. Aqui se monta el DOM mas pequeño que el script necesita y
// se le dan unos datos con todos los casos raros dentro: un dia sin nadie, un
// 'nuevos' que es null, horas a cero y el maximo, para que ningun ancho ni
// ninguna altura salga como 'NaN%'.
const fs = require("fs");
const assert = require("node:assert/strict");
const RUTA = require("node:path").join(__dirname, "..", "views", "analitica.html");

const nodos = new Map();
const crear = (tag) => {
  const n = {
    tagName: tag, children: [], style: {}, className: "", _text: "", innerHTML: "",
    parentNode: null, title: "", hidden: false,
    appendChild(h) { h.parentNode = n; n.children.push(h); return h; },
    insertRow() { const r = crear("tr"); r.cells = []; r.insertCell = () => { const c = crear("td"); r.cells.push(c); n.appendChild(c); return c; }; return n.appendChild(r); },
    insertCell() { return n.appendChild(crear("td")); },
    setAttribute() {}, removeChild() {},
  };
  Object.defineProperty(n, "textContent", { get: () => n._text, set: (v) => { n._text = String(v); } });
  Object.defineProperty(n, "outerHTML", { get: () => n.innerHTML, set: (v) => { n.innerHTML = String(v); } });
  return n;
};
// Los ids salen de la pagina, no de una lista escrita aqui: con una lista
// propia, renombrar un id en el HTML no rompia nada y la comprobacion pasaba
// igual con la pagina estropeada.
const html = fs.readFileSync(RUTA, "utf8");
const IDS = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
IDS.forEach((id) => nodos.set(id, crear("div")));
// Una tarjeta padre para los que miran parentNode.className.
["errores","lentas"].forEach((id) => { nodos.get(id).parentNode = crear("div"); });

global.document = {
  getElementById: (id) => {
    const n = nodos.get(id);
    if (!n) throw new Error("falta el id '" + id + "' en la pagina");
    return n;
  },
  createElement: crear,
};

const payload = {
  desde: "2026-12-01", hasta: "2026-12-03",
  plataformas: ["web","ios","android","otra"],
  porDia: [
    { fecha:"2026-12-01", personasTotal:10, peticionesTotal:100, nuevos:10, personas:{web:5,ios:5}, peticiones:{web:50,ios:50}, errores:[], erroresTotal:0 },
    { fecha:"2026-12-02", personasTotal:14, peticionesTotal:140, nuevos:null, personas:{web:7,ios:7}, peticiones:{web:70,ios:70}, errores:[], erroresTotal:0 },
    { fecha:"2026-12-03", personasTotal:0,  peticionesTotal:0,   nuevos:0,    personas:{}, peticiones:{}, errores:[], erroresTotal:0 },
  ],
  versiones: [{ plataforma:"ios", version:"1.0.0", personas:9 }, { plataforma:"web", version:"otra", personas:3 }],
  errores: [{ grupo:"events/:id", codigo:500, veces:4 }],
  horas: Array.from({length:24},(_,h)=>({hora:h,peticiones:h===20?900:(h===9?300:0)})),
  rutas: [{ grupo:"events", veces:400 }, { grupo:"venues/:id", veces:250 }],
  lentitud: [{ grupo:"events", veces:400, lentas:3, media:100 }, { grupo:"venues/:id", veces:250, lentas:0, media:2 }],
  retencion: [
    { fecha:"2026-12-01", siguiente:"2026-12-02", personas:10, vuelven:3, porcentaje:30 },
    { fecha:"2026-12-02", siguiente:"2026-12-03", personas:0, vuelven:0, porcentaje:null },
  ],
  umbralLentoMs: 1000,
  totales: { personas:20, personasPorPlataforma:{web:12,ios:12,android:0,otra:0}, peticiones:240, errores:4, nuevos:10, lentas:3, mediaMs:62 },
};

let pintado = false;
global.fetch = () => { pintado = true; return Promise.resolve({ ok:true, status:200, json:()=>Promise.resolve(payload) }); };

const codigo = html.match(/<script>([\s\S]*?)<\/script>/)[1];
new Function(codigo)();

setTimeout(() => {
  assert.ok(pintado, "no llego a pedir los datos");
  // El panel envuelve el dibujo en un .catch(), asi que un fallo al pintar no
  // revienta: solo cambia este texto. Comprobarlo es lo que impide que esta
  // prueba pase con la pagina rota.
  assert.ok(
    !nodos.get("rango").textContent.startsWith("No se pudieron"),
    "el panel se fue por el camino del error: " + nodos.get("rango").textContent
  );
  assert.equal(nodos.get("rango").textContent, "2026-12-01 → 2026-12-03");
  assert.equal(nodos.get("personas").textContent, "20");
  assert.equal(nodos.get("lentas").textContent, "3");
  assert.equal(nodos.get("lentas").parentNode.className, "mal", "las lentas se marcan en rojo");
  assert.equal(nodos.get("etiquetaLentas").textContent, "respuestas de más de 1 s");
  assert.equal(nodos.get("horas").children.length, 24, "24 columnas de horas");
  // La hora punta al 100% y una hora vacia a 0, no a 'NaN%'.
  const alturas = nodos.get("horas").children.map((c) => c.children[0].style.height);
  assert.equal(alturas[20], "100%");
  assert.equal(alturas[9], String(300/900*100) + "%");
  assert.equal(alturas[0], "0%");
  assert.ok(!alturas.some((a) => a.includes("NaN")), "ninguna altura es NaN%");
  // Retencion: el dia sin nadie sale como guion, no como 0%.
  const ret = nodos.get("retencion").children.filter((c) => c.tagName === "tr");
  assert.equal(ret.length, 2);
  assert.ok(ret[0].cells[1].innerHTML.includes("–"), "el dia sin nadie es un guion: " + ret[0].cells[1].innerHTML);
  assert.ok(ret[1].cells[1].innerHTML.includes("30%"));
  // Dia a dia: el 'nuevos' null sale como guion.
  const dias = nodos.get("dias").children.filter((c) => c.tagName === "tr");
  assert.equal(dias.length, 3);
  assert.ok(dias.some((d) => d.cells[2].innerHTML.includes("(–)")), "un nuevos null es un guion");
  const anchos = dias.map((d) => d.cells[1].children[0].children[0].style.width);
  assert.ok(!anchos.some((a) => a.includes("NaN") || parseFloat(a) > 100), anchos.join(" "));
  assert.ok(nodos.get("notaLentitud").textContent.includes("62 ms"));
  assert.equal(nodos.get("rutas").children.filter((c)=>c.tagName==="tr").length, 2);
  assert.equal(nodos.get("lentitud").children.filter((c)=>c.tagName==="tr").length, 2);
  console.log("el panel se pinta entero, sin NaN y sin ceros inventados");
}, 20);
