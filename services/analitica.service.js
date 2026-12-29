// Cuanta gente usa GalaGO, contado en casa.
//
// No hay ninguna libreria de analitica en la app ni ningun tercero: el
// backend ya recibe una peticion de cada persona que la abre, en web y en
// movil, asi que lo unico que faltaba era contarlas.
//
// Se guardan dos cosas por plataforma y por dia:
//
//   personas  -> un HyperLogLog. Ocupa unos 12 KB pase lo que pase y da el
//                numero de personas distintas con un error de ~0,8%. Lo
//                importante es que NO guarda la lista: no se puede sacar de
//                ahi quien entro, solo cuantos eran.
//   peticiones -> un contador normal. Sirve para ver si un dia raro es que
//                vino mas gente o que vino la misma y abrio la app 20 veces.
const { redisClient } = require("../libs/redis.client");
const { config } = require("../config/config");
const {
  PLATAFORMAS,
  PLATAFORMA_DESCONOCIDA,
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
  campoLentitud,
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
  normalizarTitulo,
  miembroDeVista,
  identificarVisitante,
  ultimosDias,
  diasEntre,
} = require("../libs/analitica.keys");
const {
  diaSiguiente,
  variacion,
  porTipoDeDia,
  calcularNuevos,
  calcularRetencion,
  erroresDelPeriodo,
  fichasDelPeriodo,
  horasDelPeriodo,
  rutasDelPeriodo,
  lentitudDelPeriodo,
} = require("./analitica.puro");

// Trece meses: deja comparar con el mismo mes del año pasado y luego se borra
// solo. Sin caducidad, estas claves se quedarian para siempre.
const CADUCIDAD_SEG = 400 * 24 * 60 * 60;

const TODAS = [...PLATAFORMAS, PLATAFORMA_DESCONOCIDA];

/**
 * Apunta una visita. No devuelve nada util y no debe hacer esperar a nadie.
 */
async function registrarVisita({
  plataforma,
  version,
  ruta,
  estado,
  duracionMs,
  usuario,
  ip,
  navegador,
  cuando,
}) {
  const fecha = fechaLocal(cuando);
  const visitante = identificarVisitante({
    usuario,
    ip,
    navegador,
    fecha,
    secreto: config.jwtSecret,
  });

  const kPersonas = clavePersonas(plataforma, fecha);
  const kPeticiones = clavePeticiones(plataforma, fecha);
  const kVersion = clavePersonasVersion(plataforma, version, fecha);
  const kVersiones = claveVersionesDelDia(fecha);
  const kHistorico = claveHistorico();
  const kInicio = claveHistoricoAlEmpezar(fecha);
  const kHoras = claveHoras(fecha);
  const kRutas = claveRutas(fecha);
  const kLentitud = claveLentitud(fecha);
  const grupo = grupoDeRuta(ruta);

  // Una tuberia y no diez idas y vueltas: es una peticion mas por cada
  // peticion de la app, conviene que cueste lo menos posible.
  const tuberia = redisClient
    .pipeline()
    .pfadd(kPersonas, visitante)
    .expire(kPersonas, CADUCIDAD_SEG)
    .incr(kPeticiones)
    .expire(kPeticiones, CADUCIDAD_SEG)
    .pfadd(kVersion, visitante)
    .expire(kVersion, CADUCIDAD_SEG)
    .sadd(kVersiones, miembroDeVersion(plataforma, version))
    .expire(kVersiones, CADUCIDAD_SEG)
    // El historico no caduca: es lo que distingue a quien viene por primera
    // vez de quien ya habia venido.
    .pfadd(kHistorico, visitante)
    // A que hora pasa esto, con el reloj de las islas.
    .hincrby(kHoras, String(horaLocal(cuando)), 1)
    .expire(kHoras, CADUCIDAD_SEG)
    // Que parte de la app se esta usando.
    .hincrby(kRutas, grupo, 1)
    .expire(kRutas, CADUCIDAD_SEG);

  // Cuanto tardo. Solo si llega un numero sensato: un valor raro aqui se
  // sumaria para siempre al total del dia y dejaria la media inservible sin
  // que nada diera error.
  const ms = Number(duracionMs);
  if (Number.isFinite(ms) && ms >= 0) {
    tuberia.hincrby(kLentitud, campoLentitud(grupo, "ms"), Math.round(ms));
    tuberia.hincrby(kLentitud, campoLentitud(grupo, "veces"), 1);
    if (ms >= UMBRAL_LENTO_MS) {
      tuberia.hincrby(kLentitud, campoLentitud(grupo, "lentas"), 1);
    }
    tuberia.expire(kLentitud, CADUCIDAD_SEG);
  }

  // Los errores solo se apuntan cuando los hay. Un hash por dia, no una clave
  // por combinacion: una sola clave, se lee de una vez y no crece sin control.
  if (esError(estado)) {
    tuberia.hincrby(claveErrores(fecha), miembroDeError(ruta, estado), 1);
    tuberia.expire(claveErrores(fecha), CADUCIDAD_SEG);
  }

  // La posicion del EXISTS se apunta aqui y no se busca luego por el final de
  // la lista: detras de el se añaden comandos solo a veces (los errores, la
  // lentitud), asi que 'el ultimo resultado' no es siempre el mismo comando.
  // Leerlo por el final daba el valor de un EXPIRE, que vale 1, o sea que en
  // una peticion que fallara la foto del historico no se tomaba nunca.
  const indiceExiste = tuberia.length;
  tuberia.exists(kInicio);

  const resultados = await tuberia.exec();

  // La foto del historico al empezar el dia, una sola vez al dia.
  //
  // El EXISTS va en la tuberia de arriba para no gastar una ida y vuelta de
  // mas en cada peticion: solo la primera del dia entra aqui. El visitante de
  // esa primera peticion ya se ha sumado al historico, asi que el numero puede
  // quedarse corto por uno; con un margen de error del 0,8% en el propio
  // HyperLogLog, esa persona es ruido.
  const [, yaEstaba] = resultados?.[indiceExiste] ?? [];
  if (!yaEstaba) {
    const cuenta = await redisClient.pfcount(kHistorico);
    // NX: si dos peticiones entran a la vez, la segunda no pisa a la primera.
    await redisClient.set(kInicio, String(cuenta), "EX", CADUCIDAD_SEG, "NX");
  }
}

/**
 * Apunta que alguien ha abierto una ficha.
 *
 * Es lo unico de toda la analitica que la app tiene que contar a proposito:
 * como se descarga todo al arrancar y navega desde su copia local, abrir un
 * evento no genera ninguna peticion y el servidor no se entera.
 *
 * Devuelve si se apunto o no, pero quien llama no deberia cambiar nada por
 * eso: la respuesta al navegador es siempre la misma, para no dar pistas de
 * que se acepta y que no.
 */
async function apuntarVista({ tipo, id, titulo, cuando }) {
  if (!TIPOS_VISTA.includes(tipo) || !idDeFichaValido(id)) return false;

  const fecha = fechaLocal(cuando);
  const kVistas = claveVistas(fecha);
  const miembro = miembroDeVista(tipo, String(id).trim());

  // El tope no se puede comprobar en la misma tuberia que la escritura, asi
  // que primero se mira y luego se escribe. Con dos peticiones a la vez el
  // tope se puede pasar por uno o dos; lo que importa es que no pueda crecer
  // sin limite, no que el numero sea exacto.
  const [existe, cuantas] = await redisClient
    .pipeline()
    .hexists(kVistas, miembro)
    .hlen(kVistas)
    .exec();

  const yaEstaba = Number(existe?.[1]) === 1;
  if (!yaEstaba && Number(cuantas?.[1] ?? 0) >= LIMITE_FICHAS_DIA) return false;

  const escritura = redisClient
    .pipeline()
    .hincrby(kVistas, miembro, 1)
    .expire(kVistas, CADUCIDAD_SEG);

  // El nombre, solo la primera vez que se ve esa ficha ese dia: no cambia a
  // diario y escribirlo en cada visita seria gastar por gusto.
  const limpio = normalizarTitulo(titulo);
  if (!yaEstaba && limpio) {
    escritura.hset(claveTitulos(), miembro, limpio);
    escritura.expire(claveTitulos(), CADUCIDAD_SEG);
  }

  await escritura.exec();
  return true;
}

/**
 * Cuanta gente hay en cada version de la app.
 *
 * Primero que versiones se han visto (un conjunto pequeño por dia) y luego
 * cuanta gente hay en cada una, fusionando sus HyperLogLogs de todos los dias:
 * quien uso la app el lunes y el martes con la misma version cuenta una vez.
 */
async function personasPorVersion(fechas) {
  const conjuntos = redisClient.pipeline();
  fechas.forEach((fecha) => conjuntos.smembers(claveVersionesDelDia(fecha)));
  const vistos = await conjuntos.exec();

  const miembros = new Set();
  vistos.forEach(([, lista]) => (lista || []).forEach((m) => miembros.add(m)));
  if (!miembros.size) return [];

  const cuentas = redisClient.pipeline();
  const orden = [...miembros];
  orden.forEach((miembro) => {
    const { plataforma, version } = partirMiembroDeVersion(miembro);
    cuentas.pfcount(...fechas.map((fecha) => clavePersonasVersion(plataforma, version, fecha)));
  });
  const resultados = await cuentas.exec();

  return orden
    .map((miembro, indice) => ({
      ...partirMiembroDeVersion(miembro),
      personas: Number(resultados[indice]?.[1] ?? 0),
    }))
    .filter((v) => v.personas > 0)
    .sort((a, b) => b.personas - a.personas);
}

/**
 * Los totales del periodo de antes, para poder decir si esto sube o baja.
 *
 * Son tres comandos, no uno por dia: un PFCOUNT sobre todas las claves de
 * personas de golpe, un MGET con todos los contadores de peticiones, y la foto
 * del historico del primer dia. Pedir el detalle dia a dia costaria cientos de
 * comandos para enseñar un solo porcentaje.
 *
 * Los nuevos del periodo anterior salen de restar dos fotos del historico: la
 * del primer dia de ahora menos la del primer dia de antes. Sin la segunda no
 * hay dato, y entonces es null y no cero.
 */
async function totalesDe(fechas, historicoAlEmpezarAhora) {
  const claves = fechas.flatMap((fecha) => TODAS.map((p) => clavePersonas(p, fecha)));
  const tuberia = redisClient.pipeline();
  tuberia.pfcount(...claves);
  tuberia.mget(...fechas.flatMap((fecha) => TODAS.map((p) => clavePeticiones(p, fecha))));
  tuberia.get(claveHistoricoAlEmpezar(fechas[0]));
  const [personas, peticiones, inicio] = await tuberia.exec();

  const primeraFoto = inicio?.[1] === null || inicio?.[1] === undefined ? null : Number(inicio[1]);
  const cierre =
    historicoAlEmpezarAhora === null || historicoAlEmpezarAhora === undefined
      ? null
      : Number(historicoAlEmpezarAhora);

  return {
    personas: Number(personas?.[1] ?? 0),
    peticiones: (peticiones?.[1] || []).reduce((suma, v) => suma + (Number(v) || 0), 0),
    // Nunca negativo: el historico solo crece.
    nuevos: primeraFoto === null || cierre === null ? null : Math.max(0, cierre - primeraFoto),
  };
}

/**
 * El resumen: por dia y plataforma, cuanta gente y cuantas peticiones.
 *
 * `personasUnicas` por plataforma no es la suma de los dias: PFCOUNT sobre
 * varios HyperLogLogs los fusiona, asi que quien entro el lunes y el martes
 * cuenta una vez. Sumar las columnas de la tabla daria un numero mas alto y
 * equivocado, y por eso el total viene calculado desde aqui.
 */
async function resumen({ dias = 30, cuando } = {}) {
  const fechas = ultimosDias(dias, cuando);

  const lectura = redisClient.pipeline();
  for (const fecha of fechas) {
    for (const plataforma of TODAS) {
      lectura.pfcount(clavePersonas(plataforma, fecha));
      lectura.get(clavePeticiones(plataforma, fecha));
    }
    // El total del dia se pide fusionando los HyperLogLogs de ese dia, no
    // sumando las plataformas: quien abrio la app en el movil y luego en la
    // web es una sola persona, y sumando saldrian dos. Quien lo pinte no
    // tiene forma de arreglarlo despues, asi que el numero correcto tiene que
    // salir de aqui.
    lectura.pfcount(...TODAS.map((plataforma) => clavePersonas(plataforma, fecha)));
    // Cuanta gente habia en el historico al empezar el dia. Los nuevos de un
    // dia son la diferencia con el dia siguiente, asi que hace falta pedir
    // tambien el del dia de despues del ultimo.
    lectura.get(claveHistoricoAlEmpezar(fecha));
    lectura.hgetall(claveErrores(fecha));
    lectura.hgetall(claveHoras(fecha));
    lectura.hgetall(claveRutas(fecha));
    lectura.hgetall(claveLentitud(fecha));
    lectura.hgetall(claveVistas(fecha));
  }
  // El dia siguiente al ultimo, para poder cerrar la cuenta de nuevos del
  // ultimo dia. Si es hoy, todavia no hay foto: se usa el historico actual.
  lectura.get(claveHistoricoAlEmpezar(diaSiguiente(fechas[fechas.length - 1])));
  lectura.pfcount(claveHistorico());
  const resultados = await lectura.exec();

  const porDia = [];
  let i = 0;
  for (const fecha of fechas) {
    const fila = { fecha, personas: {}, peticiones: {} };
    for (const plataforma of TODAS) {
      const [, personas] = resultados[i++] ?? [];
      const [, peticiones] = resultados[i++] ?? [];
      fila.personas[plataforma] = Number(personas ?? 0);
      fila.peticiones[plataforma] = Number(peticiones ?? 0);
    }
    const [, personasTotal] = resultados[i++] ?? [];
    const [, historicoAlEmpezar] = resultados[i++] ?? [];
    const [, erroresDelDia] = resultados[i++] ?? [];
    const [, horasDelDia] = resultados[i++] ?? [];
    const [, rutasDelDia] = resultados[i++] ?? [];
    const [, lentitudDelDia] = resultados[i++] ?? [];
    const [, vistasDelDia] = resultados[i++] ?? [];
    fila.personasTotal = Number(personasTotal ?? 0);
    fila.peticionesTotal = TODAS.reduce((suma, p) => suma + fila.peticiones[p], 0);
    // Se guarda en bruto; los nuevos se calculan despues, cuando ya se tienen
    // todos los dias y se puede restar cada uno con el siguiente.
    fila.historicoAlEmpezar =
      historicoAlEmpezar === null || historicoAlEmpezar === undefined
        ? null
        : Number(historicoAlEmpezar);
    fila.errores = Object.entries(erroresDelDia || {}).map(([miembro, veces]) => ({
      ...partirMiembroDeError(miembro),
      veces: Number(veces) || 0,
    }));
    fila.erroresTotal = fila.errores.reduce((suma, e) => suma + e.veces, 0);
    // En bruto: las cuentas del periodo se hacen luego, con todos los dias
    // juntos y sin tocar Redis (ver analitica.puro.js).
    fila.horas = horasDelDia || {};
    fila.rutas = rutasDelDia || {};
    fila.lentitud = lentitudDelDia || {};
    fila.vistas = vistasDelDia || {};
    porDia.push(fila);
  }

  const [, historicoTrasElUltimo] = resultados[i++] ?? [];
  const [, historicoAhora] = resultados[i++] ?? [];
  calcularNuevos(porDia, historicoTrasElUltimo, historicoAhora);

  // Personas distintas en todo el periodo, sin contar dos veces a quien
  // volvio otro dia.
  const union = redisClient.pipeline();
  for (const plataforma of TODAS) {
    union.pfcount(...fechas.map((fecha) => clavePersonas(plataforma, fecha)));
  }
  union.pfcount(
    ...fechas.flatMap((fecha) => TODAS.map((plataforma) => clavePersonas(plataforma, fecha)))
  );
  // La union de cada par de dias seguidos. Con eso y el total de cada dia se
  // saca cuanta gente repitio al dia siguiente, sin guardar nada mas.
  const pares = fechas.slice(0, -1);
  pares.forEach((fecha, indice) => {
    const manana = fechas[indice + 1];
    union.pfcount(
      ...[fecha, manana].flatMap((f) => TODAS.map((plataforma) => clavePersonas(plataforma, f)))
    );
  });
  const totales = await union.exec();

  const personasPorPlataforma = {};
  TODAS.forEach((plataforma, indice) => {
    personasPorPlataforma[plataforma] = Number(totales[indice]?.[1] ?? 0);
  });

  // Las uniones de pares empiezan justo detras de las plataformas y del total.
  const primeraUnion = TODAS.length + 1;
  const retencion = calcularRetencion(
    porDia,
    pares.map((_, indice) => Number(totales[primeraUnion + indice]?.[1] ?? 0))
  );

  // El periodo de antes, del mismo largo y pegado a este. Sin esto, '2.187
  // personas' no dice nada: no se sabe si es mucho o poco.
  const anteriores = diasEntre(
    new Date(new Date(`${fechas[0]}T00:00:00Z`).getTime() - fechas.length * 86400000)
      .toISOString()
      .slice(0, 10),
    new Date(new Date(`${fechas[0]}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10)
  );
  const antes = await totalesDe(anteriores, porDia[0].historicoAlEmpezar);

  const versiones = await personasPorVersion(fechas);
  const errores = erroresDelPeriodo(porDia);
  const horas = horasDelPeriodo(porDia);
  const rutas = rutasDelPeriodo(porDia);
  const lentitud = lentitudDelPeriodo(porDia);
  // Los nombres se piden una sola vez, no uno por dia: no cambian.
  const titulos = (await redisClient.hgetall(claveTitulos())) || {};
  const fichas = fichasDelPeriodo(porDia, titulos);

  const resultado = {
    desde: fechas[0],
    hasta: fechas[fechas.length - 1],
    plataformas: TODAS,
    porDia,
    versiones,
    errores,
    horas,
    rutas,
    lentitud,
    retencion,
    fichas,
    tipoDeDia: porTipoDeDia(porDia),
    umbralLentoMs: UMBRAL_LENTO_MS,
    totales: {
      // El total NO es la suma de las plataformas: quien usa la app en el
      // movil y en la web es una sola persona, y con sesion iniciada se
      // reconoce como tal.
      personas: Number(totales[TODAS.length]?.[1] ?? 0),
      personasPorPlataforma,
      // Las peticiones si se suman: son contadores, no estimaciones.
      peticiones: porDia.reduce((suma, fila) => suma + fila.peticionesTotal, 0),
      errores: porDia.reduce((suma, fila) => suma + fila.erroresTotal, 0),
      // Los nuevos si se suman: cada persona es nueva un solo dia.
      nuevos: porDia.reduce(
        (suma, fila) => (fila.nuevos === null ? suma : suma + fila.nuevos),
        0
      ),
      lentas: lentitud.reduce((suma, f) => suma + f.lentas, 0),
      // La media del periodo entero, pesada por el numero de respuestas y no
      // promediando las medias de cada grupo (ver lentitudDelPeriodo).
      mediaMs: (() => {
        const veces = lentitud.reduce((suma, f) => suma + f.veces, 0);
        if (!veces) return 0;
        const ms = lentitud.reduce((suma, f) => suma + f.media * f.veces, 0);
        return Math.round(ms / veces);
      })(),
    },
    // El mismo numero de dias, justo antes de este periodo. La variacion es
    // null cuando antes no habia nada: un 0 de partida no da un porcentaje,
    // y el periodo anterior a que esto existiera esta lleno de ceros porque no
    // se contaba, no porque no viniera nadie.
    anterior: {
      desde: anteriores[0],
      hasta: anteriores[anteriores.length - 1],
      ...antes,
    },
  };

  resultado.variacion = {
    personas: variacion(resultado.totales.personas, antes.personas),
    peticiones: variacion(resultado.totales.peticiones, antes.peticiones),
    nuevos: variacion(resultado.totales.nuevos, antes.nuevos),
  };
  return resultado;
}

module.exports = { registrarVisita, apuntarVista, resumen, normalizarPlataforma, CADUCIDAD_SEG };
