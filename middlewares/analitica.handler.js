// Apunta cada visita, sin estorbar.
//
// Dos reglas que no se pueden romper:
//
//  1. No hace esperar a nadie. Se responde primero y se cuenta despues; la
//     analitica no vale lo que vale un milisegundo de la persona que esta
//     mirando la app.
//  2. No rompe nada. Si Redis esta caido, la peticion sigue su camino como si
//     no existiera este middleware. Un contador no puede tumbar la app.
const jwt = require("jsonwebtoken");

const { config } = require("../config/config");
const { registrarVisita } = require("../services/analitica.service");

// De donde sale la IP. El backend esta detras de un proxy, asi que
// req.ip seria la del proxy; x-forwarded-for trae la real en el primer sitio.
// Solo se usa para calcular un hash con sal diaria, nunca se guarda.
const ipDe = (req) => {
  const reenviada = req.headers["x-forwarded-for"];
  if (typeof reenviada === "string" && reenviada.length) {
    return reenviada.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "";
};

// El userID, si hay sesion. Este middleware corre antes que passport, asi que
// el token se lee aqui. Se verifica la firma: con un token inventado se
// podrian inflar los numeros con usuarios que no existen.
const usuarioDe = (req) => {
  const cabecera = req.headers.authorization || "";
  if (!cabecera.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(cabecera.slice(7), config.jwtSecret)?.sub ?? null;
  } catch {
    return null;
  }
};

function analitica(req, res, next) {
  // Solo las llamadas a la API. Health checks y la raiz no son gente usando
  // la app, y contarlos haria que los numeros subieran solos.
  if (!req.path.startsWith("/api/v1/")) return next();

  // El preflight de CORS es del navegador, no de la persona: contarlo
  // duplicaria cada peticion que se hace desde la web.
  if (req.method === "OPTIONS") return next();

  // Que no se cuente a si misma: pedir el panel no es usar la app.
  if (req.path.startsWith("/api/v1/analitica")) return next();

  // Cuando empezo, para saber cuanto tardo. Se usa el reloj monotono y no
  // Date.now(): si el servidor ajusta la hora por NTP mientras se responde,
  // una resta de fechas puede salir negativa o disparatada, y eso iria a
  // parar directo a la media del dia.
  const empezo = process.hrtime.bigint();

  const datos = {
    plataforma: req.headers["x-galago-plataforma"],
    version: req.headers["x-galago-version"],
    ruta: req.path,
    usuario: usuarioDe(req),
    ip: ipDe(req),
    navegador: req.headers["user-agent"],
    cuando: new Date(),
  };

  // Una sola vez por peticion, y despues de responder.
  //
  // El codigo de respuesta se lee aqui dentro y no arriba: en 'finish' ya esta
  // decidido, que es justo el motivo de contar al final y no al principio.
  res.once("finish", () => {
    const duracionMs = Number(process.hrtime.bigint() - empezo) / 1e6;
    registrarVisita({ ...datos, estado: res.statusCode, duracionMs }).catch((error) => {
      console.log("analitica: no se pudo registrar la visita:", error.message);
    });
  });

  next();
}

module.exports = { analitica };
