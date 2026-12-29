// Comprueba la puerta del panel de uso, con un servidor de verdad:
//
//   node scripts/verificar-panel.js
//
// Lo importante que se comprueba aqui es que sin la clave la ruta responde
// 404 y no 403. Un 403 confirma que ahi hay algo y solo falta la contraseña;
// un 404 es lo mismo que responde cualquier direccion inventada, asi que desde
// fuera no se puede distinguir esta ruta de las otras mil que se pueden
// probar. Es facil romperlo sin darse cuenta y no se nota mirando la pantalla,
// porque con la clave todo sigue funcionando igual.
//
// No necesita Redis ni Airtable: el servicio se sustituye por datos fijos.
const express = require("express");
const assert = require("node:assert/strict");

process.env.ANALITICA_CLAVE = "clave-secreta-de-prueba";

// El servicio habla con Redis; aqui se sustituye por datos fijos.
const ruta = require.resolve("../services/analitica.service.js");
require.cache[ruta] = {
  id: ruta, filename: ruta, loaded: true,
  exports: { resumen: async ({ dias }) => ({ desde: "a", hasta: "b", porDia: [], totales: { personas: 7, personasPorPlataforma: {}, peticiones: 9 }, dias }) },
};

const router = require("../routes/analitica.router.js");
const app = express();
app.use("/api/v1/analitica", router);

const servidor = app.listen(0, async () => {
  const base = `http://127.0.0.1:${servidor.address().port}/api/v1/analitica`;
  // En serie, no en paralelo: unas dependen de la cookie que deja otra.
  const ok = async (nombre, fn) => {
    try { await fn(); console.log("  ok  " + nombre); }
    catch (e) { console.error("  FALLA  " + nombre + "\n        " + e.message); process.exitCode = 1; }
  };

  await ok("sin clave: 404, igual que cualquier ruta que no existe", async () => {
    const r = await fetch(base);
    assert.equal(r.status, 404);
    const cuerpo = await r.text();
    assert.ok(!cuerpo.includes("Uso de GalaGO"), "no se cuela la pagina");
    assert.ok(!/clave|password|auth/i.test(cuerpo), "el cuerpo no delata que hay algo");
  });

  await ok("con clave mala: 404 tambien, no 403", async () => {
    const r = await fetch(`${base}?clave=nope`);
    assert.equal(r.status, 404);
  });

  await ok("sin clave, el www-authenticate no delata nada", async () => {
    const r = await fetch(base);
    assert.equal(r.headers.get("www-authenticate"), null);
  });

  let cookie = null;
  await ok("con la clave: llega la pagina y deja la cookie", async () => {
    const r = await fetch(`${base}?clave=clave-secreta-de-prueba`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes("Uso de GalaGO"));
    assert.ok(html.includes("noindex"), "lleva el meta de no indexar");
    assert.equal(r.headers.get("cache-control"), "no-store");
    const set = r.headers.get("set-cookie") || "";
    assert.ok(set.includes("analitica="), "pone la cookie");
    assert.ok(/HttpOnly/i.test(set), "la cookie es httpOnly");
    assert.ok(/SameSite=Strict/i.test(set), "la cookie es sameSite strict");
    cookie = set.split(";")[0];
  });

  await ok("los datos sin clave: 404", async () => {
    const r = await fetch(`${base}/datos?dias=7`);
    assert.equal(r.status, 404);
  });

  await ok("los datos con la cookie: json, sin volver a poner la clave en la URL", async () => {
    const r = await fetch(`${base}/datos?dias=7`, { headers: { cookie } });
    assert.equal(r.status, 200);
    const datos = await r.json();
    assert.equal(datos.totales.personas, 7);
    assert.equal(datos.dias, 7);
  });

  await ok("un 'dias' absurdo se recorta, no lanza un millon de comandos", async () => {
    const r = await fetch(`${base}/datos?dias=100000`, { headers: { cookie } });
    assert.equal((await r.json()).dias, 400);
  });

  await ok("un 'dias' que no es numero cae en 30", async () => {
    const r = await fetch(`${base}/datos?dias=vaya`, { headers: { cookie } });
    assert.equal((await r.json()).dias, 30);
  });

  await ok("un 'dias' negativo o cero cae en 1, no en algo raro", async () => {
    assert.equal((await (await fetch(`${base}/datos?dias=-5`, { headers: { cookie } })).json()).dias, 1);
    assert.equal((await (await fetch(`${base}/datos?dias=0`, { headers: { cookie } })).json()).dias, 1);
  });

  servidor.close();
});
