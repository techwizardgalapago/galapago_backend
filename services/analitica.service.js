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
  clavePersonas,
  clavePeticiones,
  identificarVisitante,
  ultimosDias,
} = require("../libs/analitica.keys");

// Trece meses: deja comparar con el mismo mes del año pasado y luego se borra
// solo. Sin caducidad, estas claves se quedarian para siempre.
const CADUCIDAD_SEG = 400 * 24 * 60 * 60;

const TODAS = [...PLATAFORMAS, PLATAFORMA_DESCONOCIDA];

/**
 * Apunta una visita. No devuelve nada util y no debe hacer esperar a nadie.
 */
async function registrarVisita({ plataforma, usuario, ip, navegador, cuando }) {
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

  // Una tuberia y no cuatro idas y vueltas: es una peticion mas por cada
  // peticion de la app, conviene que cueste lo menos posible.
  await redisClient
    .pipeline()
    .pfadd(kPersonas, visitante)
    .expire(kPersonas, CADUCIDAD_SEG)
    .incr(kPeticiones)
    .expire(kPeticiones, CADUCIDAD_SEG)
    .exec();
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
  }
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
    fila.personasTotal = Number(personasTotal ?? 0);
    fila.peticionesTotal = TODAS.reduce((suma, p) => suma + fila.peticiones[p], 0);
    porDia.push(fila);
  }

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

  return {
    desde: fechas[0],
    hasta: fechas[fechas.length - 1],
    plataformas: TODAS,
    porDia,
    totales: {
      // El total NO es la suma de las plataformas: quien usa la app en el
      // movil y en la web es una sola persona, y con sesion iniciada se
      // reconoce como tal.
      personas: Number(totales[TODAS.length]?.[1] ?? 0),
      personasPorPlataforma,
      // Las peticiones si se suman: son contadores, no estimaciones.
      peticiones: porDia.reduce((suma, fila) => suma + fila.peticionesTotal, 0),
    },
  };
}

module.exports = { registrarVisita, resumen, normalizarPlataforma, CADUCIDAD_SEG };
