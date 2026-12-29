// Las cuentas de la analitica que no tocan Redis.
//
// Aparte del servicio porque requerir ese archivo abre la conexion con Redis,
// y entonces no se podrian comprobar estas cuentas sin levantar un cluster.
const { partirMiembroDeError } = require("../libs/analitica.keys");

/** El dia siguiente a una fecha YYYY-MM-DD. */
const diaSiguiente = (fecha) => {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/**
 * Cuanta gente vino por primera vez cada dia.
 *
 * Es cuanto crecio el historico ese dia: la foto del dia siguiente menos la de
 * ese dia. Para el ultimo dia no hay foto del siguiente (todavia no ha
 * llegado), asi que se usa el tamaño actual del historico.
 *
 * Un dia sin foto es un dia en el que no hubo ni una visita, o uno anterior a
 * que esto existiera. Se devuelve null y no 0: '0 personas nuevas' y 'no lo
 * sabemos' son cosas distintas, y pintar un cero donde no hay dato es
 * inventarse una respuesta.
 */
function calcularNuevos(porDia, historicoTrasElUltimo, historicoAhora) {
  const cierreDelUltimo =
    historicoTrasElUltimo !== null && historicoTrasElUltimo !== undefined
      ? Number(historicoTrasElUltimo)
      : Number(historicoAhora ?? 0);

  porDia.forEach((fila, indice) => {
    const inicio = fila.historicoAlEmpezar;
    const siguiente =
      indice + 1 < porDia.length ? porDia[indice + 1].historicoAlEmpezar : cierreDelUltimo;
    if (inicio === null || siguiente === null || siguiente === undefined) {
      fila.nuevos = null;
      return;
    }
    // Nunca negativo: el historico solo crece, pero si alguna vez se borra la
    // clave a mano, un numero negativo en el panel no significaria nada.
    fila.nuevos = Math.max(0, Number(siguiente) - Number(inicio));
  });
}

/** Los errores del periodo, juntando los dias y de mas a menos frecuente. */
function erroresDelPeriodo(porDia) {
  const juntos = new Map();
  porDia.forEach((fila) => {
    fila.errores.forEach(({ grupo, codigo, veces }) => {
      const llave = `${grupo}|${codigo}`;
      juntos.set(llave, (juntos.get(llave) || 0) + veces);
    });
  });
  return [...juntos.entries()]
    .map(([llave, veces]) => ({ ...partirMiembroDeError(llave), veces }))
    .sort((a, b) => b.veces - a.veces);
}

module.exports = { diaSiguiente, calcularNuevos, erroresDelPeriodo };
