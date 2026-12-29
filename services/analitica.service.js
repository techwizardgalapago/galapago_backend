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
  grupoDeRuta,
  esError,
  miembroDeError,
  partirMiembroDeError,
  claveHistorico,
  claveHistoricoAlEmpezar,
  identificarVisitante,
  ultimosDias,
} = require("../libs/analitica.keys");
const {
  diaSiguiente,
  calcularNuevos,
  erroresDelPeriodo,
} = require("./analitica.puro");

// Trece meses: deja comparar con el mismo mes del año pasado y luego se borra
// solo. Sin caducidad, estas claves se quedarian para siempre.
const CADUCIDAD_SEG = 400 * 24 * 60 * 60;

const TODAS = [...PLATAFORMAS, PLATAFORMA_DESCONOCIDA];

/**
 * Apunta una visita. No devuelve nada util y no debe hacer esperar a nadie.
 */
async function registrarVisita({ plataforma, version, ruta, estado, usuario, ip, navegador, cuando }) {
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
    .exists(kInicio);

  // Los errores solo se apuntan cuando los hay. Un hash por dia, no una clave
  // por combinacion: una sola clave, se lee de una vez y no crece sin control.
  if (esError(estado)) {
    tuberia.hincrby(claveErrores(fecha), miembroDeError(ruta, estado), 1);
    tuberia.expire(claveErrores(fecha), CADUCIDAD_SEG);
  }

  const resultados = await tuberia.exec();

  // La foto del historico al empezar el dia, una sola vez al dia.
  //
  // El EXISTS va en la tuberia de arriba para no gastar una ida y vuelta de
  // mas en cada peticion: solo la primera del dia entra aqui. El visitante de
  // esa primera peticion ya se ha sumado al historico, asi que el numero puede
  // quedarse corto por uno; con un margen de error del 0,8% en el propio
  // HyperLogLog, esa persona es ruido.
  const [, yaEstaba] = resultados?.[resultados.length - 1] ?? [];
  if (!yaEstaba) {
    const cuenta = await redisClient.pfcount(kHistorico);
    // NX: si dos peticiones entran a la vez, la segunda no pisa a la primera.
    await redisClient.set(kInicio, String(cuenta), "EX", CADUCIDAD_SEG, "NX");
  }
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
  const totales = await union.exec();

  const personasPorPlataforma = {};
  TODAS.forEach((plataforma, indice) => {
    personasPorPlataforma[plataforma] = Number(totales[indice]?.[1] ?? 0);
  });

  const [versiones, errores] = await Promise.all([
    personasPorVersion(fechas),
    erroresDelPeriodo(porDia),
  ]);

  return {
    desde: fechas[0],
    hasta: fechas[fechas.length - 1],
    plataformas: TODAS,
    porDia,
    versiones,
    errores,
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
    },
  };
}

module.exports = { registrarVisita, resumen, normalizarPlataforma, CADUCIDAD_SEG };
