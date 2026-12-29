// El panel de uso, servido desde aqui mismo.
//
// No se entra desde la app: la app no tiene pantalla, ni boton, ni sabe que
// esto existe. Se abre en el navegador con la clave:
//
//   https://api.galago.ec/api/v1/analitica?clave=<ANALITICA_CLAVE>
//
// Y sin clave valida responde 404, no 403.
//
// Eso es a proposito: un 403 confirma que ahi hay algo y solo falta la
// contraseña, y entonces merece la pena insistir. Un 404 es exactamente lo
// mismo que responde cualquier direccion que no existe, asi que desde fuera no
// hay nada que distinga esta ruta de las otras mil que se pueden probar.
const express = require("express");
const path = require("node:path");

const { config } = require("../config/config");
const { resumen, apuntarVista } = require("../services/analitica.service");
const { claveCorrecta, claveDePeticion } = require("../libs/analitica.acceso");

const router = express.Router();

// Cuantos dias como mucho. El limite existe porque cada dia son unas diez
// lecturas a Redis: sin tope, un '?dias=100000' convierte una consulta en un
// millon de comandos.
const DIAS_MAXIMO = 400;

// Treinta dias sin volver a escribir la clave.
const COOKIE_SEG = 30 * 24 * 60 * 60;

const comoSiNoExistiera = (res) => res.status(404).send("Not Found");

const conClave = (req, res, next) => {
  if (!claveCorrecta(claveDePeticion(req))) return comoSiNoExistiera(res);
  next();
};

router.get("/", (req, res) => {
  const clave = claveDePeticion(req);
  if (!claveCorrecta(clave)) return comoSiNoExistiera(res);

  // La clave se guarda en una cookie para que no quede paseandose por la barra
  // de direcciones en cada recarga: las URLs acaban en el historial, en los
  // logs del proxy y en el boton de compartir.
  //
  // httpOnly: ningun script de la pagina puede leerla.
  // sameSite strict: no viaja si alguien enlaza aqui desde otro sitio.
  // secure en produccion: no sale por http. En local va sin el, porque si no
  // el navegador la descarta y el panel no funcionaria en desarrollo.
  res.cookie("analitica", clave, {
    httpOnly: true,
    sameSite: "strict",
    secure: Boolean(config.isProd),
    maxAge: COOKIE_SEG * 1000,
    path: "/api/v1/analitica",
  });

  // Que no quede en ninguna cache intermedia ni lo indexe nadie.
  res.set("Cache-Control", "no-store");
  res.set("X-Robots-Tag", "noindex, nofollow");
  res.sendFile(path.join(__dirname, "..", "views", "analitica.html"));
});

router.get("/datos", conClave, async (req, res, next) => {
  try {
    const pedidos = Number.parseInt(req.query.dias ?? "30", 10);
    const dias = Math.min(Math.max(Number.isFinite(pedidos) ? pedidos : 30, 1), DIAS_MAXIMO);
    res.set("Cache-Control", "no-store");
    res.json(await resumen({ dias }));
  } catch (error) {
    next(error);
  }
});

/**
 * La app dice que ficha ha abierto alguien.
 *
 *   POST /api/v1/analitica/evento  { tipo, id, titulo }
 *
 * Es el unico sitio de toda la analitica donde alguien de fuera escribe a
 * proposito, asi que va cerrado por defecto:
 *
 *  - 'tipo' sale de una lista cerrada y el 'id' tiene que ser un id de
 *    Airtable. Sin las dos cosas no entra nada.
 *  - Un dia no puede guardar mas de unos cientos de fichas distintas, asi que
 *    el hash no crece sin limite por mucho que insistan.
 *  - La respuesta es SIEMPRE 204, se haya apuntado o no. Un 400 para lo que no
 *    pasa el filtro seria un modo de ir probando hasta dar con lo que si entra.
 *  - No lleva sesion. No hace falta saber quien abrio la ficha, solo cuantas
 *    veces se abrio, y pedir el token convertiria esto en algo que solo cuenta
 *    a quien ha iniciado sesion.
 *
 * Lo que si puede hacer quien quiera: inflar la cuenta de una ficha que
 * exista. Es lo mismo que ya pasa con el resto de los numeros (cualquiera
 * puede llamar a la API muchas veces) y vale lo que vale un panel interno.
 */
router.post("/evento", async (req, res) => {
  // Se responde antes de escribir: la app no debe esperar por esto, y si Redis
  // esta caido la pantalla tiene que abrirse igual.
  res.status(204).end();
  try {
    const { tipo, id, titulo } = req.body || {};
    await apuntarVista({ tipo, id, titulo, cuando: new Date() });
  } catch (error) {
    console.log("analitica: no se pudo apuntar la vista:", error.message);
  }
});

module.exports = router;
