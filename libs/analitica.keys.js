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

// ---------------------------------------------------------------------------
// Version de la app
// ---------------------------------------------------------------------------

// Con actualizaciones OTA, parte de la gente se queda en una version vieja
// durante dias: siguen viendo fallos que ya estan arreglados, y sin esto no
// hay forma de saber cuantos son.
//
// La version llega en una cabecera, asi que la elige quien llama. El formato
// se valida estrictamente, pero a diferencia de la plataforma la lista no
// puede ser cerrada (las versiones futuras todavia no existen). Un cliente
// malintencionado podria crear claves mandando versiones inventadas; cada una
// le cuesta una peticion y un HyperLogLog recien creado ocupa unas decenas de
// bytes, asi que el daño es ensuciar el panel, no tumbar Redis. Si algun dia
// hace falta, se corta con un limite de peticiones.
const VERSION_VALIDA = /^\d{1,3}(\.\d{1,3}){0,2}$/;
const VERSION_DESCONOCIDA = "otra";

const normalizarVersion = (valor) => {
  const limpia = String(valor ?? "").trim();
  return VERSION_VALIDA.test(limpia) ? limpia : VERSION_DESCONOCIDA;
};

/** Cuanta gente hay en cada version: un HyperLogLog por version y dia. */
const clavePersonasVersion = (plataforma, version, fecha) =>
  `analitica:${ETIQUETA}:version:${normalizarPlataforma(plataforma)}:${normalizarVersion(version)}:${fecha}`;

/** Que versiones se han visto ese dia, para saber cuales preguntar luego. */
const claveVersionesDelDia = (fecha) => `analitica:${ETIQUETA}:versiones:${fecha}`;

/** Como se guarda una version dentro del conjunto del dia. */
const miembroDeVersion = (plataforma, version) =>
  `${normalizarPlataforma(plataforma)}|${normalizarVersion(version)}`;

const partirMiembroDeVersion = (miembro) => {
  const [plataforma, ...resto] = String(miembro ?? "").split("|");
  return { plataforma, version: resto.join("|") };
};

// ---------------------------------------------------------------------------
// Errores
// ---------------------------------------------------------------------------

// Hoy solo nos enteramos de un fallo si alguien se molesta en reportarlo.
//
// Se guardan en un hash por dia (campo 'grupo|codigo') y no en una clave por
// combinacion: asi es una sola clave al dia, se lee de una vez con HGETALL, y
// no hay forma de que crezca sin control.
const claveErrores = (fecha) => `analitica:${ETIQUETA}:errores:${fecha}`;

// Los grupos de ruta que existen. Cerrado como la lista de plataformas, y por
// el mismo motivo: la ruta la escribe quien llama, y sin lista cualquiera
// podria inventarse campos nuevos en el hash.
const GRUPOS = [
  "auth",
  "users",
  "venues",
  "venues-img",
  "venues-schedule",
  "venues-rating",
  "events",
  "events-img",
  "tourist-sites",
  "resolve-url",
  "analitica",
];
const GRUPO_DESCONOCIDO = "otra";

// Los segundos segmentos que son una ruta de verdad y no un identificador.
//
// Cerrada por el mismo motivo que GRUPOS, y hace falta: sin ella, cualquier
// cosa que no empiece por 'rec' pasaba tal cual al nombre del grupo, asi que
// pedir /api/v1/venues/aaa1, aaa2, aaa3... creaba un campo nuevo en el hash
// por cada intento y el hash crecia sin limite. Ahora lo que no esta en esta
// lista es ':id', y el numero de campos posibles queda acotado.
const SEGUNDOS = [
  "login",
  "sign-up",
  "google-login",
  "google",
  "recovery",
  "change-password",
  "me",
  "mine",
  "datos",
];

/**
 * De '/api/v1/events/recABC123' a 'events/:id'.
 *
 * El ID se cambia por ':id' a proposito: con el dentro habria un campo por
 * cada evento y local, y lo que se quiere saber aqui es que ruta falla, no en
 * que ficha concreta.
 */
const grupoDeRuta = (ruta) => {
  const limpia = String(ruta ?? "").replace(/^\/api\/v1\//, "").split("?")[0];
  const trozos = limpia.split("/").filter(Boolean);
  const grupo = GRUPOS.includes(trozos[0]) ? trozos[0] : GRUPO_DESCONOCIDO;
  if (grupo === GRUPO_DESCONOCIDO) return GRUPO_DESCONOCIDO;
  if (trozos.length <= 1) return grupo;
  const segundo = SEGUNDOS.includes(trozos[1]) ? trozos[1] : ":id";
  return `${grupo}/${segundo}`;
};

/** Si un codigo de respuesta cuenta como fallo. */
const esError = (codigo) => Number(codigo) >= 400;

const miembroDeError = (ruta, codigo) => `${grupoDeRuta(ruta)}|${Number(codigo) || 0}`;

const partirMiembroDeError = (miembro) => {
  const trozos = String(miembro ?? "").split("|");
  return { grupo: trozos[0], codigo: Number(trozos[1]) || 0 };
};

// ---------------------------------------------------------------------------
// Horas punta
// ---------------------------------------------------------------------------

/**
 * A que hora se usa la app: un hash por dia con 24 campos, '0' a '23'.
 *
 * Se cuentan peticiones y no personas a proposito. Personas por hora serian
 * 24 HyperLogLogs al dia, unos 288 KB diarios, para responder a una pregunta
 * ('cuando hay movimiento') que las peticiones ya contestan igual de bien.
 */
const claveHoras = (fecha) => `analitica:${ETIQUETA}:horas:${fecha}`;

/** La hora (0-23) segun el reloj de las islas, igual que la fecha. */
const horaLocal = (cuando = new Date()) => {
  const local = new Date(cuando.getTime() + DESFASE_GALAPAGOS_MIN * 60 * 1000);
  return local.getUTCHours();
};

const HORAS = Array.from({ length: 24 }, (_, h) => h);

// ---------------------------------------------------------------------------
// Que partes de la app se usan
// ---------------------------------------------------------------------------

// Lo mismo que los errores pero contando todas las respuestas, no solo las
// que fallan. Responde a que partes del backend sostienen la app, que es lo
// que dice donde merece la pena optimizar y que se puede tocar sin miedo.
const claveRutas = (fecha) => `analitica:${ETIQUETA}:rutas:${fecha}`;

// ---------------------------------------------------------------------------
// Lentitud
// ---------------------------------------------------------------------------

// Cuanto tarda el backend en responder cada tipo de ruta.
//
// Mide el tiempo del servidor, no el que nota la persona: no incluye la red
// ni lo que tarde el telefono en pintar. Una ruta rapida aqui puede seguir
// sintiendose lenta con mala cobertura, pero una lenta aqui lo es para todo
// el mundo, y eso es justo lo que se quiere encontrar.
//
// En un hash por dia con tres campos por grupo: la suma de milisegundos, el
// numero de respuestas y cuantas pasaron del umbral. Con la suma y el numero
// sale la media; el contador de lentas esta aparte porque la media esconde
// los casos malos (mil respuestas de 50 ms y diez de 8 segundos dan una media
// estupenda).
const claveLentitud = (fecha) => `analitica:${ETIQUETA}:lentitud:${fecha}`;

const UMBRAL_LENTO_MS = 1000;

const MEDIDAS = ["ms", "veces", "lentas"];

const campoLentitud = (grupo, medida) => `${grupo}|${medida}`;

const partirCampoLentitud = (campo) => {
  const trozos = String(campo ?? "").split("|");
  return { grupo: trozos.slice(0, -1).join("|"), medida: trozos[trozos.length - 1] };
};

// ---------------------------------------------------------------------------
// Que fichas se miran
// ---------------------------------------------------------------------------

// La app se descarga todo al arrancar y luego navega desde su copia local, asi
// que abrir la ficha de un evento no genera ninguna peticion. Esto es lo unico
// que el servidor no puede deducir: hay que decirselo a proposito.
//
// Todo en un hash por dia, con el campo 'tipo|id', y no un hash por tipo: asi
// es una sola lectura al dia en vez de tres.
const TIPOS_VISTA = ["evento", "local", "sitio"];

const claveVistas = (fecha) => `analitica:${ETIQUETA}:vistas:${fecha}`;

/** Los nombres, aparte: no cambian a diario y ocupan mucho mas que un numero. */
const claveTitulos = () => `analitica:${ETIQUETA}:titulos`;

// Un id de Airtable y nada mas. Esto es lo que impide que cualquiera llene el
// hash inventandose identificadores: sin el formato no entra.
const ID_FICHA = /^rec[A-Za-z0-9]{10,20}$/;

const idDeFichaValido = (valor) => ID_FICHA.test(String(valor ?? "").trim());

// Cuantas fichas distintas se pueden apuntar en un dia. Es el tope de lo que
// puede crecer el hash: el formato del id no basta, porque los ids validos son
// infinitos. Con esto, el peor caso de un dia son unos pocos kilobytes.
const LIMITE_FICHAS_DIA = 500;

// El titulo lo manda la app, asi que es texto de fuera. Se recorta y se guarda
// como etiqueta; la clave de verdad es el id. Lo peor que puede hacer quien
// mienta es dejar un nombre feo en el panel, igual que con la version.
const LARGO_TITULO = 60;

const normalizarTitulo = (valor) =>
  String(valor ?? "").replace(/\s+/g, " ").trim().slice(0, LARGO_TITULO);

const miembroDeVista = (tipo, id) => `${tipo}|${id}`;

const partirMiembroDeVista = (miembro) => {
  const trozos = String(miembro ?? "").split("|");
  return { tipo: trozos[0], id: trozos.slice(1).join("|") };
};

// ---------------------------------------------------------------------------
// Gente nueva
// ---------------------------------------------------------------------------

// Un solo HyperLogLog con todo el mundo que ha pasado alguna vez. No caduca:
// es lo que permite saber si alguien es nuevo o ya habia venido.
const claveHistorico = () => `analitica:${ETIQUETA}:historico`;

/**
 * Cuanta gente habia en el historico al empezar el dia.
 *
 * Se guarda un numero por dia, no un HyperLogLog: los nuevos de un dia son
 * cuanto crecio el historico, o sea la resta entre el numero del dia siguiente
 * y el de ese dia. Asi aguanta un dia sin visitas, que romperia una cadena de
 * acumulados encadenados.
 */
const claveHistoricoAlEmpezar = (fecha) => `analitica:${ETIQUETA}:historico-inicio:${fecha}`;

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
  VERSION_DESCONOCIDA,
  GRUPOS,
  GRUPO_DESCONOCIDO,
  SEGUNDOS,
  fechaLocal,
  normalizarPlataforma,
  normalizarVersion,
  clavePersonas,
  clavePeticiones,
  clavePersonasVersion,
  claveVersionesDelDia,
  miembroDeVersion,
  partirMiembroDeVersion,
  claveErrores,
  claveHoras,
  horaLocal,
  HORAS,
  claveRutas,
  claveLentitud,
  UMBRAL_LENTO_MS,
  MEDIDAS,
  campoLentitud,
  partirCampoLentitud,
  grupoDeRuta,
  esError,
  miembroDeError,
  partirMiembroDeError,
  claveHistorico,
  claveHistoricoAlEmpezar,
  TIPOS_VISTA,
  claveVistas,
  claveTitulos,
  idDeFichaValido,
  LIMITE_FICHAS_DIA,
  LARGO_TITULO,
  normalizarTitulo,
  miembroDeVista,
  partirMiembroDeVista,
  identificarVisitante,
  diasEntre,
  ultimosDias,
};
