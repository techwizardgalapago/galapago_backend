// Quien puede ver las cifras de uso.
//
// En un solo sitio porque lo consultan dos: la ruta del panel, que es la que
// de verdad decide, y /auth/me, que solo le dice a la app si enseñar el boton.
// Si la lista estuviera copiada en los dos, el dia que cambie uno el otro se
// queda atras y aparece un boton que siempre responde 403.
const { config } = require("../config/config");

const administradores = () =>
  String(process.env.ANALITICA_ADMINS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

/**
 * Sin lista configurada no entra nadie.
 *
 * Al reves (sin lista, pasa cualquiera) seria lo comodo y lo peligroso: el dia
 * que alguien despliegue sin esa variable, o se escriba mal el nombre, el
 * panel quedaria abierto a cualquier persona con sesion y nadie se enteraria,
 * porque todo seguiria funcionando.
 */
const esAdministrador = (userID) => {
  const permitidos = administradores();
  if (!permitidos.length) return false;
  if (!userID) return false;
  return permitidos.includes(String(userID));
};

module.exports = { administradores, esAdministrador, config };
