// Las piezas de la analitica que no tocan Redis.
//
// Estan aparte porque son las que se pueden equivocar en silencio: una fecha
// mal cortada o una plataforma sin validar no da ningun error, solo numeros
// que no significan lo que parece. Aqui se pueden comprobar sin levantar nada
// (ver scripts/verificar-analitica.js).
const crypto = require("crypto");

// Galapagos es UTC-6 todo el año, sin horario de verano.
//
// Si el dia se cortara a medianoche UTC, el corte caeria a las 18:00 en las
// islas y cada noche quedaria partida en dos dias. En una app de turismo la
// noche es justo cuando la gente mira que hacer, asi que el dato saldria mal
// a diario y de una forma dificil de notar.
const DESFASE_GALAPAGOS_MIN = -6 * 60;

/** La fecha YYYY-MM-DD segun la hora de las islas. */
const fechaLocal = (cuando = new Date()) => {
  const local = new Date(cuando.getTime() + DESFASE_GALAPAGOS_MIN * 60 * 1000);
  return local.toISOString().slice(0, 10);
};

// Las plataformas que existen. La lista es cerrada a proposito: la plataforma
// llega en una cabecera, o sea que la elige quien llama. Sin esta lista,
// cualquiera podria crear claves nuevas en Redis a voluntad mandando
// cabeceras distintas, y Redis se llenaria de basura que ademas no se puede
// borrar facil porque no sabriamos que claves existen.
const PLATAFORMAS = ["web", "ios", "android"];
const PLATAFORMA_DESCONOCIDA = "otra";

const normalizarPlataforma = (valor) => {
  const limpia = String(valor ?? "").trim().toLowerCase();
  return PLATAFORMAS.includes(limpia) ? limpia : PLATAFORMA_DESCONOCIDA;
};

// La etiqueta entre llaves fija el slot del cluster: sin ella, PFCOUNT sobre
// varias claves falla en Redis Cluster porque las claves caen en nodos
// distintos. Son unos pocos kilobytes, asi que juntarlas no pesa.
const ETIQUETA = "{galago-analitica}";

/** Cuantas personas distintas: un HyperLogLog por plataforma y dia. */
const clavePersonas = (plataforma, fecha) =>
  `analitica:${ETIQUETA}:personas:${normalizarPlataforma(plataforma)}:${fecha}`;

/** Cuantas peticiones: un contador por plataforma y dia. */
const clavePeticiones = (plataforma, fecha) =>
  `analitica:${ETIQUETA}:peticiones:${normalizarPlataforma(plataforma)}:${fecha}`;

/**
 * Quien es quien, sin guardar quien es nadie.
 *
 * Con sesion se usa el userID, que es lo que permite no contar dos veces a la
 * misma persona entre el movil y la web.
 *
 * Sin sesion se usa un hash de IP + navegador + una sal que cambia cada dia.
 * La sal diaria es lo que impide seguir a alguien de un dia para otro: el
 * mismo telefono da un identificador distinto mañana. Y como lo que se guarda
 * es un HyperLogLog, ni siquiera el hash queda almacenado, solo un resumen
 * del que no se puede sacar la lista.
 */
const identificarVisitante = ({ usuario, ip, navegador, fecha, secreto }) => {
  if (usuario) return `u:${usuario}`;
  const sal = crypto
    .createHash("sha256")
    .update(`${secreto ?? ""}:${fecha}`)
    .digest("hex");
  const huella = crypto
    .createHash("sha256")
    .update(`${sal}:${ip ?? ""}:${navegador ?? ""}`)
    .digest("hex");
  return `a:${huella.slice(0, 32)}`;
};

/** Los dias de un rango, en orden, como YYYY-MM-DD. */
const diasEntre = (desde, hasta) => {
  const dias = [];
  const fin = new Date(`${hasta}T00:00:00Z`);
  for (let d = new Date(`${desde}T00:00:00Z`); d <= fin; d.setUTCDate(d.getUTCDate() + 1)) {
    dias.push(d.toISOString().slice(0, 10));
  }
  return dias;
};

/** Los ultimos `cantidad` dias contando hoy, en orden. */
const ultimosDias = (cantidad, cuando = new Date()) => {
  const hasta = fechaLocal(cuando);
  const inicio = new Date(`${hasta}T00:00:00Z`);
  inicio.setUTCDate(inicio.getUTCDate() - (Math.max(1, cantidad) - 1));
  return diasEntre(inicio.toISOString().slice(0, 10), hasta);
};

module.exports = {
  DESFASE_GALAPAGOS_MIN,
  PLATAFORMAS,
  PLATAFORMA_DESCONOCIDA,
  fechaLocal,
  normalizarPlataforma,
  clavePersonas,
  clavePeticiones,
  identificarVisitante,
  diasEntre,
  ultimosDias,
};
