// Quien puede ver las cifras de uso: una sola clave, la del dueño.
//
// No hay usuarios ni roles. La analitica no se ve desde la app a proposito:
// ni un boton, ni una pantalla, ni una bandera en /auth/me. Asi el publico no
// tiene forma de saber que existe, y no hay nada que explicar en las fichas de
// privacidad de la App Store ni de Google Play.
const crypto = require("crypto");

/** La clave configurada, o null si no hay ninguna. */
const claveConfigurada = () => {
  const clave = String(process.env.ANALITICA_CLAVE || "").trim();
  return clave.length ? clave : null;
};

/**
 * Compara en tiempo constante.
 *
 * Un '===' normal corta en cuanto encuentra una letra distinta, asi que tarda
 * un poquito mas cuantas mas letras coinciden. Con suficientes intentos, esa
 * diferencia deja adivinar la clave letra a letra. timingSafeEqual siempre
 * tarda lo mismo.
 */
const mismaClave = (recibida, esperada) => {
  const a = Buffer.from(String(recibida ?? ""));
  const b = Buffer.from(String(esperada ?? ""));
  // timingSafeEqual exige el mismo largo. Comparar los largos si delata algo,
  // pero solo cuantas letras tiene la clave, no cuales.
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

/**
 * Sin clave configurada no entra nadie.
 *
 * Al reves (sin clave, pasa cualquiera) seria lo comodo y lo peligroso: el dia
 * que alguien despliegue sin esa variable, o se escriba mal el nombre, el
 * panel quedaria abierto y nadie se enteraria, porque todo seguiria
 * funcionando.
 */
const claveCorrecta = (recibida) => {
  const esperada = claveConfigurada();
  if (!esperada) return false;
  if (!recibida) return false;
  return mismaClave(recibida, esperada);
};

/** La clave que trae una peticion: primero la cookie, luego la query. */
const claveDePeticion = (req) => {
  const galletas = String(req.headers.cookie || "")
    .split(";")
    .map((trozo) => trozo.trim().split("="))
    .find(([nombre]) => nombre === "analitica");
  if (galletas?.[1]) return decodeURIComponent(galletas[1]);
  return req.query?.clave ?? null;
};

module.exports = { claveConfigurada, claveCorrecta, claveDePeticion };
