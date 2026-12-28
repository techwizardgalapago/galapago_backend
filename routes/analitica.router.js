// El panel: cuanta gente usa GalaGO.
//
// Cerrado: son numeros del negocio, no datos publicos.
//
// No se usa checkRoles porque no hay ningun rol de administrador. Los roles
// que existen son 'Explorer' y 'Curators & Providers', y un Curator es
// cualquiera que registre un negocio: darle a todos ellos las cifras de uso de
// la app seria abrirlas de par en par. Asi que la lista va en una variable de
// entorno, con los userID que pueden verlo.
const express = require("express");
const passport = require("passport");
const boom = require("@hapi/boom");

const { resumen } = require("../services/analitica.service");

const router = express.Router();

// Cuantos dias como mucho. El limite existe porque cada dia son unas diez
// lecturas a Redis: sin tope, un '?dias=100000' convierte una consulta en un
// millon de comandos.
const DIAS_MAXIMO = 400;

const administradores = () =>
  String(process.env.ANALITICA_ADMINS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

// Sin lista configurada no entra nadie.
//
// Al reves (sin lista, pasa cualquiera) seria lo comodo y lo peligroso: el dia
// que alguien despliegue sin esa variable, o se escriba mal el nombre, el
// panel quedaria abierto a cualquier persona con sesion y nadie se enteraria,
// porque todo seguiria funcionando.
const soloAdministradores = (req, res, next) => {
  const permitidos = administradores();
  if (!permitidos.length) {
    console.log("analitica: ANALITICA_ADMINS esta vacia, no se deja entrar a nadie");
    return next(boom.forbidden());
  }
  if (!permitidos.includes(req.user?.sub)) return next(boom.forbidden());
  next();
};

router.get(
  "/",
  passport.authenticate("jwt", { session: false }),
  soloAdministradores,
  async (req, res, next) => {
    try {
      const pedidos = Number.parseInt(req.query.dias ?? "30", 10);
      if (req.query.dias !== undefined && !Number.isFinite(pedidos)) {
        throw boom.badRequest("dias tiene que ser un numero");
      }
      const dias = Math.min(Math.max(pedidos || 30, 1), DIAS_MAXIMO);
      res.json(await resumen({ dias }));
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
