// Las cuentas de la analitica que no tocan Redis.
//
// Aparte del servicio porque requerir ese archivo abre la conexion con Redis,
// y entonces no se podrian comprobar estas cuentas sin levantar un cluster.
const {
  partirMiembroDeVista,
  partirMiembroDeError,
  partirCampoLentitud,
  HORAS,
  UMBRAL_LENTO_MS,
} = require("../libs/analitica.keys");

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

/**
 * Cuanta gente de un dia vuelve al dia siguiente.
 *
 * Sale de lo que ya habia guardado, sin apuntar nada nuevo. El truco es que
 * PFCOUNT sobre dos dias da la union, y entonces los que repiten son
 *
 *     |lunes| + |martes| - |lunes U martes|
 *
 * Como los tres numeros son estimaciones con un ~0,8% de error cada una, la
 * resta arrastra los tres errores. Con pocos usuarios el resultado es ruidoso
 * (si el solapamiento real es de 3 personas sobre 500, el numero no significa
 * nada); con cientos o miles vale para ver la tendencia. Por eso tambien se
 * devuelve el porcentaje: lo que se mira es si sube o baja, no el entero.
 *
 * Se recorta a [0, el menor de los dos dias]: la resta de estimaciones puede
 * dar negativo o pasarse, y ninguna de esas dos cosas significa nada.
 */
function calcularRetencion(porDia, uniones) {
  return porDia.slice(0, -1).map((fila, indice) => {
    const siguiente = porDia[indice + 1];
    const a = Number(fila.personasTotal) || 0;
    const b = Number(siguiente.personasTotal) || 0;
    const union = Number(uniones[indice]) || 0;
    const techo = Math.min(a, b);
    const vuelven = Math.max(0, Math.min(techo, a + b - union));
    return {
      fecha: fila.fecha,
      siguiente: siguiente.fecha,
      personas: a,
      vuelven,
      // Sin nadie el primer dia no hay a quien hacerle seguimiento: null, no
      // 0%, que se leeria como 'no volvio nadie'.
      porcentaje: a > 0 ? Math.round((vuelven / a) * 100) : null,
    };
  });
}

/** Las peticiones de cada hora del dia, sumando todo el periodo. */
function horasDelPeriodo(porDia) {
  const suma = new Map(HORAS.map((h) => [h, 0]));
  porDia.forEach((fila) => {
    Object.entries(fila.horas || {}).forEach(([hora, veces]) => {
      const h = Number(hora);
      // Solo 0-23. Un campo raro en el hash no deberia poder existir, pero si
      // existiera no va a aparecer como si fuera una hora de verdad.
      if (suma.has(h)) suma.set(h, suma.get(h) + (Number(veces) || 0));
    });
  });
  return HORAS.map((hora) => ({ hora, peticiones: suma.get(hora) }));
}

/** Que partes de la app se usan, de mas a menos. */
function rutasDelPeriodo(porDia) {
  const juntas = new Map();
  porDia.forEach((fila) => {
    Object.entries(fila.rutas || {}).forEach(([grupo, veces]) => {
      juntas.set(grupo, (juntas.get(grupo) || 0) + (Number(veces) || 0));
    });
  });
  return [...juntas.entries()]
    .map(([grupo, veces]) => ({ grupo, veces }))
    .sort((a, b) => b.veces - a.veces);
}

/**
 * Cuanto tarda cada parte, sumando el periodo.
 *
 * La media sale de dividir los milisegundos entre las respuestas, y se pide a
 * Redis asi (dos contadores) y no como una media ya hecha porque las medias no
 * se pueden promediar entre dias: un dia de 10 respuestas pesaria lo mismo que
 * uno de 10.000.
 *
 * 'lentas' va aparte porque la media las esconde: mil respuestas de 50 ms y
 * diez de ocho segundos dan una media de 130 ms y diez personas enfadadas.
 */
function lentitudDelPeriodo(porDia) {
  const juntas = new Map();
  porDia.forEach((fila) => {
    Object.entries(fila.lentitud || {}).forEach(([campo, valor]) => {
      const { grupo, medida } = partirCampoLentitud(campo);
      if (!grupo) return;
      const actual = juntas.get(grupo) || { ms: 0, veces: 0, lentas: 0 };
      if (medida === "ms" || medida === "veces" || medida === "lentas") {
        actual[medida] += Number(valor) || 0;
        juntas.set(grupo, actual);
      }
    });
  });
  return [...juntas.entries()]
    .map(([grupo, { ms, veces, lentas }]) => ({
      grupo,
      veces,
      lentas,
      media: veces > 0 ? Math.round(ms / veces) : 0,
    }))
    .filter((f) => f.veces > 0)
    // Primero lo que mas duele: las lentas, y a igualdad, la media mas alta.
    .sort((a, b) => b.lentas - a.lentas || b.media - a.media);
}

/**
 * Cuanto ha subido o bajado algo, en porcentaje.
 *
 * Devuelve null si antes no habia nada. Un 0 de partida no da un '+100%' ni
 * un '+infinito%': da una division sin sentido, y pintar un porcentaje
 * inventado al lado de una cifra es peor que no pintar nada. Tambien es el
 * caso del periodo anterior a que esto existiera, que esta lleno de ceros
 * porque no se contaba, no porque no viniera nadie.
 */
function variacion(ahora, antes) {
  const a = Number(antes) || 0;
  if (a <= 0) return null;
  return Math.round(((Number(ahora) || 0) - a) / a * 100);
}

// Sabado y domingo. La fecha viene en hora de Galapagos, asi que se construye
// y se lee en UTC: con el reloj del servidor, un dia podria correrse y un
// domingo contaria como lunes.
const FINDE = [0, 6];

const esFinde = (fecha) => {
  const p = String(fecha).split("-").map(Number);
  if (!p[0] || !p[1] || !p[2]) return false;
  return FINDE.includes(new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay());
};

/**
 * Cuanta gente entra un dia laborable y cuanta un fin de semana.
 *
 * Se devuelve la media por dia y no el total: en 30 dias hay unos 22
 * laborables y 8 de fin de semana, asi que comparar los totales diria siempre
 * que entre semana se usa mas, pase lo que pase.
 */
function porTipoDeDia(porDia) {
  const juntar = (filas) => {
    const personas = filas.reduce((suma, f) => suma + (Number(f.personasTotal) || 0), 0);
    return {
      dias: filas.length,
      personas,
      media: filas.length ? Math.round(personas / filas.length) : 0,
    };
  };
  return {
    laborables: juntar(porDia.filter((f) => !esFinde(f.fecha))),
    finde: juntar(porDia.filter((f) => esFinde(f.fecha))),
  };
}

/**
 * Que fichas se han mirado mas en el periodo.
 *
 * El nombre es solo una etiqueta: la clave es el id, asi que una ficha sin
 * nombre guardado sigue saliendo, con su id a la vista. Perder la fila porque
 * falta el nombre seria perder el dato por culpa de la etiqueta.
 */
function fichasDelPeriodo(porDia, titulos) {
  const juntas = new Map();
  porDia.forEach((fila) => {
    Object.entries(fila.vistas || {}).forEach(([miembro, veces]) => {
      juntas.set(miembro, (juntas.get(miembro) || 0) + (Number(veces) || 0));
    });
  });
  return [...juntas.entries()]
    .map(([miembro, veces]) => {
      const { tipo, id } = partirMiembroDeVista(miembro);
      return { tipo, id, titulo: (titulos || {})[miembro] || "", veces };
    })
    .filter((f) => f.veces > 0)
    .sort((a, b) => b.veces - a.veces || String(a.id).localeCompare(String(b.id)));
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

module.exports = {
  diaSiguiente,
  variacion,
  esFinde,
  porTipoDeDia,
  calcularNuevos,
  calcularRetencion,
  erroresDelPeriodo,
  fichasDelPeriodo,
  horasDelPeriodo,
  rutasDelPeriodo,
  lentitudDelPeriodo,
  UMBRAL_LENTO_MS,
};
