// Comprueba la logica de la analitica. No necesita Redis ni servidor:
//
//   node scripts/verificar-analitica.js
//
// Va con node:assert y no con un framework porque este repo no tiene ninguno
// y no hacia falta añadir una dependencia para seis comprobaciones.
const assert = require("node:assert/strict");

const { claveCorrecta, claveDePeticion } = require("../libs/analitica.acceso");
const {
  calcularNuevos,
  calcularRetencion,
  variacion,
  esFinde,
  porTipoDeDia,
  erroresDelPeriodo,
  horasDelPeriodo,
  rutasDelPeriodo,
  lentitudDelPeriodo,
} = require("../services/analitica.puro");
const {
  PLATAFORMA_DESCONOCIDA,
  GRUPO_DESCONOCIDO,
  VERSION_DESCONOCIDA,
  normalizarVersion,
  grupoDeRuta,
  horaLocal,
  campoLentitud,
  partirCampoLentitud,
  esError,
  miembroDeError,
  partirMiembroDeError,
  miembroDeVersion,
  partirMiembroDeVersion,
  fechaLocal,
  normalizarPlataforma,
  clavePersonas,
  clavePeticiones,
  identificarVisitante,
  diasEntre,
  ultimosDias,
} = require("../libs/analitica.keys");

let hechas = 0;
const prueba = (nombre, fn) => {
  try {
    fn();
    hechas += 1;
    console.log(`  ok  ${nombre}`);
  } catch (error) {
    console.error(`  FALLA  ${nombre}`);
    console.error(`        ${error.message}`);
    process.exitCode = 1;
  }
};

console.log("\nLa fecha se corta a la hora de Galapagos");
prueba("las 23:00 del dia 5 en las islas son el dia 5, no el 6", () => {
  // 23:00 en Galapagos (UTC-6) son las 05:00 UTC del dia siguiente. Si el
  // corte fuera UTC, esta visita contaria en el dia equivocado.
  assert.equal(fechaLocal(new Date("2026-12-06T05:00:00Z")), "2026-12-05");
});
prueba("las 18:00 UTC son ya mediodia del mismo dia", () => {
  assert.equal(fechaLocal(new Date("2026-12-05T18:00:00Z")), "2026-12-05");
});
prueba("justo la medianoche local empieza dia nuevo", () => {
  assert.equal(fechaLocal(new Date("2026-12-06T06:00:00Z")), "2026-12-06");
});

console.log("\nLa plataforma viene de una cabecera: lista cerrada");
prueba("web, ios y android pasan tal cual", () => {
  assert.equal(normalizarPlataforma("web"), "web");
  assert.equal(normalizarPlataforma("IOS"), "ios");
  assert.equal(normalizarPlataforma(" android "), "android");
});
prueba("cualquier otra cosa cae en 'otra', no crea una clave nueva", () => {
  // Sin esto, quien llame a la API podria inventarse plataformas y llenar
  // Redis de claves distintas con solo cambiar una cabecera.
  for (const valor of ["", null, undefined, "windows", "../../otro", "a".repeat(500)]) {
    assert.equal(normalizarPlataforma(valor), PLATAFORMA_DESCONOCIDA);
  }
});
prueba("las claves siempre llevan la etiqueta del cluster", () => {
  // Sin la etiqueta entre llaves, PFCOUNT sobre varios dias falla en cluster.
  assert.match(clavePersonas("web", "2026-12-05"), /\{galago-analitica\}/);
  assert.match(clavePeticiones("web", "2026-12-05"), /\{galago-analitica\}/);
  assert.match(clavePersonas("windows", "2026-12-05"), /:otra:/);
});

console.log("\nQuien es quien, sin guardar quien es nadie");
prueba("con sesion, la misma persona es la misma en web y en movil", () => {
  const web = identificarVisitante({ usuario: "recABC", ip: "1.1.1.1", navegador: "Chrome", fecha: "2026-12-05", secreto: "s" });
  const movil = identificarVisitante({ usuario: "recABC", ip: "2.2.2.2", navegador: "okhttp", fecha: "2026-12-05", secreto: "s" });
  assert.equal(web, movil);
});
prueba("sin sesion, el mismo visitante se reconoce dentro del mismo dia", () => {
  const a = identificarVisitante({ ip: "1.1.1.1", navegador: "Chrome", fecha: "2026-12-05", secreto: "s" });
  const b = identificarVisitante({ ip: "1.1.1.1", navegador: "Chrome", fecha: "2026-12-05", secreto: "s" });
  assert.equal(a, b);
});
prueba("sin sesion, al dia siguiente ya es otro: no se sigue a nadie", () => {
  // La sal cambia cada dia a proposito. Es lo que diferencia 'contar cuanta
  // gente vino' de 'seguir a una persona por el tiempo'.
  const hoy = identificarVisitante({ ip: "1.1.1.1", navegador: "Chrome", fecha: "2026-12-05", secreto: "s" });
  const mañana = identificarVisitante({ ip: "1.1.1.1", navegador: "Chrome", fecha: "2026-12-06", secreto: "s" });
  assert.notEqual(hoy, mañana);
});
prueba("el identificador no contiene la IP ni el navegador", () => {
  const id = identificarVisitante({ ip: "203.0.113.45", navegador: "Mozilla/5.0 Chrome", fecha: "2026-12-05", secreto: "s" });
  assert.ok(!id.includes("203.0.113.45"));
  assert.ok(!id.includes("Chrome"));
});

console.log("\nLos rangos de dias");
prueba("un rango incluye los dos extremos", () => {
  assert.deepEqual(diasEntre("2026-12-03", "2026-12-05"), [
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
  ]);
});
prueba("'un dia' es hoy, no hoy y ayer", () => {
  const dias = ultimosDias(1, new Date("2026-12-05T18:00:00Z"));
  assert.deepEqual(dias, ["2026-12-05"]);
});
prueba("'siete dias' son siete, contando hoy", () => {
  const dias = ultimosDias(7, new Date("2026-12-05T18:00:00Z"));
  assert.equal(dias.length, 7);
  assert.equal(dias[0], "2026-11-29");
  assert.equal(dias[6], "2026-12-05");
});
prueba("cruza el cambio de mes sin saltarse dias", () => {
  const dias = ultimosDias(3, new Date("2026-03-01T18:00:00Z"));
  assert.deepEqual(dias, ["2026-02-27", "2026-02-28", "2026-03-01"]);
});

console.log("\nLa version de la app");
prueba("una version normal pasa tal cual", () => {
  assert.equal(normalizarVersion("1.0.0"), "1.0.0");
  assert.equal(normalizarVersion(" 2.13.4 "), "2.13.4");
  assert.equal(normalizarVersion("3"), "3");
  assert.equal(normalizarVersion("1.2"), "1.2");
});
prueba("lo que no encaje cae en 'otra', no crea claves nuevas", () => {
  // Llega en una cabecera, asi que la elige quien llama.
  for (const valor of ["", null, undefined, "1.0.0-beta", "../../x", "9".repeat(200), "a.b.c"]) {
    assert.equal(normalizarVersion(valor), VERSION_DESCONOCIDA);
  }
});
prueba("plataforma y version se guardan juntas y se vuelven a separar", () => {
  const miembro = miembroDeVersion("ios", "1.0.0");
  assert.deepEqual(partirMiembroDeVersion(miembro), { plataforma: "ios", version: "1.0.0" });
});

console.log("\nQue ruta esta fallando");
prueba("el ID de la ficha se cambia por ':id'", () => {
  // Con el ID dentro habria un campo por cada evento y local, y lo que se
  // quiere saber es que ruta falla, no en que ficha.
  assert.equal(grupoDeRuta("/api/v1/events/recABC123"), "events/:id");
  assert.equal(grupoDeRuta("/api/v1/venues/recXYZ"), "venues/:id");
});
prueba("las rutas con nombre se quedan con su nombre", () => {
  assert.equal(grupoDeRuta("/api/v1/venues-rating/mine"), "venues-rating/mine");
  assert.equal(grupoDeRuta("/api/v1/auth/login"), "auth/login");
  assert.equal(grupoDeRuta("/api/v1/events"), "events");
});
prueba("una ruta que no conocemos cae en 'otra'", () => {
  for (const ruta of ["/api/v1/inventada", "/otra/cosa", "", null, "/api/v1/" + "x".repeat(500)]) {
    assert.equal(grupoDeRuta(ruta), GRUPO_DESCONOCIDO);
  }
});
prueba("solo cuenta como error de 400 para arriba", () => {
  assert.equal(esError(200), false);
  assert.equal(esError(304), false);
  assert.equal(esError(400), true);
  assert.equal(esError(401), true);
  assert.equal(esError(500), true);
});
prueba("ruta y codigo se guardan juntos y se vuelven a separar", () => {
  assert.deepEqual(partirMiembroDeError(miembroDeError("/api/v1/events/recA", 500)), {
    grupo: "events/:id",
    codigo: 500,
  });
});
prueba("los errores del periodo se juntan y se ordenan", () => {
  const porDia = [
    { errores: [{ grupo: "events", codigo: 500, veces: 2 }, { grupo: "auth/login", codigo: 401, veces: 9 }] },
    { errores: [{ grupo: "events", codigo: 500, veces: 3 }] },
  ];
  assert.deepEqual(erroresDelPeriodo(porDia), [
    { grupo: "auth/login", codigo: 401, veces: 9 },
    { grupo: "events", codigo: 500, veces: 5 },
  ]);
});

console.log("\nGente que viene por primera vez");
prueba("los nuevos de un dia son cuanto crecio el historico", () => {
  const porDia = [
    { historicoAlEmpezar: 100 },
    { historicoAlEmpezar: 107 },
    { historicoAlEmpezar: 107 },
  ];
  calcularNuevos(porDia, 120, 999);
  assert.deepEqual(porDia.map((f) => f.nuevos), [7, 0, 13]);
});
prueba("sin foto del dia siguiente se usa el historico de ahora", () => {
  const porDia = [{ historicoAlEmpezar: 100 }];
  calcularNuevos(porDia, null, 118);
  assert.equal(porDia[0].nuevos, 18);
});
prueba("un dia sin dato devuelve null, no cero", () => {
  // 'Cero personas nuevas' y 'no lo sabemos' son cosas distintas. Pintar un
  // cero donde no hay dato es inventarse una respuesta, y ademas haria creer
  // que la app dejo de crecer justo antes de que esto existiera.
  const porDia = [{ historicoAlEmpezar: null }, { historicoAlEmpezar: 50 }];
  calcularNuevos(porDia, 60, 60);
  assert.equal(porDia[0].nuevos, null);
  assert.equal(porDia[1].nuevos, 10);
});
prueba("nunca sale un numero negativo", () => {
  // El historico solo crece, pero si alguien borra la clave a mano un
  // '-40 personas nuevas' no significaria nada.
  const porDia = [{ historicoAlEmpezar: 100 }];
  calcularNuevos(porDia, 60, 60);
  assert.equal(porDia[0].nuevos, 0);
});

console.log("\nQuien entra al panel");
{
  const original = process.env.ANALITICA_CLAVE;
  const restaurar = () => {
    if (original === undefined) delete process.env.ANALITICA_CLAVE;
    else process.env.ANALITICA_CLAVE = original;
  };

  prueba("sin clave configurada no entra nadie, ni con la clave vacia", () => {
    // Abierto por defecto seria lo comodo y lo peligroso: el dia que alguien
    // despliegue sin esta variable, el panel quedaria a la vista y todo
    // seguiria 'funcionando'.
    delete process.env.ANALITICA_CLAVE;
    assert.equal(claveCorrecta(""), false);
    assert.equal(claveCorrecta("loquesea"), false);
    assert.equal(claveCorrecta(undefined), false);
    process.env.ANALITICA_CLAVE = "   ";
    assert.equal(claveCorrecta("   "), false);
    restaurar();
  });

  prueba("con la clave correcta entra, y con cualquier otra no", () => {
    process.env.ANALITICA_CLAVE = "clave-larga-de-prueba";
    assert.equal(claveCorrecta("clave-larga-de-prueba"), true);
    assert.equal(claveCorrecta("clave-larga-de-prueb"), false);
    assert.equal(claveCorrecta("clave-larga-de-pruebaX"), false);
    assert.equal(claveCorrecta("CLAVE-LARGA-DE-PRUEBA"), false);
    assert.equal(claveCorrecta(""), false);
    assert.equal(claveCorrecta(null), false);
    restaurar();
  });

  prueba("comparar claves de distinto largo no revienta", () => {
    // timingSafeEqual lanza si los buffers miden distinto. Sin el control de
    // largo, una clave mas corta daria un error 500 en vez de un 404.
    process.env.ANALITICA_CLAVE = "corta";
    assert.doesNotThrow(() => claveCorrecta("a".repeat(5000)));
    assert.equal(claveCorrecta("a".repeat(5000)), false);
    restaurar();
  });

  prueba("la clave se lee de la cookie antes que de la URL", () => {
    // Asi deja de pasearse por la barra de direcciones en cada recarga.
    const req = {
      headers: { cookie: "otra=1; analitica=de-la-cookie; mas=2" },
      query: { clave: "de-la-url" },
    };
    assert.equal(claveDePeticion(req), "de-la-cookie");
  });

  prueba("si no hay cookie, vale la de la URL", () => {
    assert.equal(claveDePeticion({ headers: {}, query: { clave: "de-la-url" } }), "de-la-url");
  });

  prueba("una peticion pelada no trae ninguna clave", () => {
    assert.equal(claveDePeticion({ headers: {}, query: {} }), null);
    assert.equal(claveDePeticion({ headers: {}, query: undefined }), null);
  });

  prueba("una cookie con caracteres escapados se lee bien", () => {
    const req = { headers: { cookie: "analitica=a%2Fb%2Bc" }, query: {} };
    assert.equal(claveDePeticion(req), "a/b+c");
  });
}

// ---------------------------------------------------------------------------
// Horas, retencion, rutas y lentitud
// ---------------------------------------------------------------------------

prueba("la hora es la de las islas, no la del servidor", () => {
  // Las 02:00 UTC son las 20:00 del dia anterior en Galapagos. Si se usara la
  // hora UTC, toda la actividad de la noche apareceria de madrugada y el grafico
  // de horas punta diria justo lo contrario de lo que pasa.
  assert.equal(horaLocal(new Date("2026-12-29T02:00:00Z")), 20);
  assert.equal(horaLocal(new Date("2026-12-29T18:00:00Z")), 12);
  assert.equal(horaLocal(new Date("2026-12-29T06:00:00Z")), 0);
});

prueba("una ruta inventada no crea un campo nuevo en el hash", () => {
  // Antes, cualquier segundo segmento que no empezara por 'rec' pasaba tal
  // cual: pedir /api/v1/venues/aaa1, aaa2, aaa3... creaba un campo por intento
  // y el hash del dia crecia sin limite.
  assert.equal(grupoDeRuta("/api/v1/venues/aaa1"), "venues/:id");
  assert.equal(grupoDeRuta("/api/v1/venues/aaa2"), "venues/:id");
  assert.equal(grupoDeRuta("/api/v1/venues/recABC123"), "venues/:id");
  assert.equal(grupoDeRuta("/api/v1/venues/../../etc/passwd"), "venues/:id");
});

prueba("las rutas que existen de verdad se siguen distinguiendo", () => {
  // Si todo fuera ':id', un fallo en el login y uno en el registro contarian
  // juntos, que es justo lo que no se quiere saber.
  assert.equal(grupoDeRuta("/api/v1/auth/login"), "auth/login");
  assert.equal(grupoDeRuta("/api/v1/auth/sign-up"), "auth/sign-up");
  assert.equal(grupoDeRuta("/api/v1/users/me"), "users/me");
  assert.equal(grupoDeRuta("/api/v1/venues/mine"), "venues/mine");
  assert.equal(grupoDeRuta("/api/v1/events"), "events");
});

prueba("el campo de lentitud se parte por el final", () => {
  // El grupo lleva barras dentro ('events/:id'), asi que partir por la primera
  // barra vertical no valdria si algun dia el grupo tuviera una.
  const { grupo, medida } = partirCampoLentitud(campoLentitud("events/:id", "ms"));
  assert.equal(grupo, "events/:id");
  assert.equal(medida, "ms");
});

prueba("las horas salen siempre las 24, y solo las 24", () => {
  const horas = horasDelPeriodo([
    { horas: { 0: "5", 9: "10", 23: "2", 99: "1000", hola: "7" } },
    { horas: { 9: "1" } },
  ]);
  assert.equal(horas.length, 24);
  assert.equal(horas[9].peticiones, 11, "se suman los dias");
  assert.equal(horas[0].peticiones, 5);
  assert.equal(horas[12].peticiones, 0, "una hora sin nada es cero, no falta");
  // Un campo que no es una hora no se cuela como si lo fuera.
  assert.equal(horas.some((h) => h.peticiones === 1000 || h.peticiones === 7), false);
});

prueba("las rutas se suman entre dias y salen de mas a menos", () => {
  const rutas = rutasDelPeriodo([
    { rutas: { events: "10", "venues/:id": "50" } },
    { rutas: { events: "100" } },
  ]);
  assert.deepEqual(rutas, [
    { grupo: "events", veces: 110 },
    { grupo: "venues/:id", veces: 50 },
  ]);
});

prueba("la media de lentitud se pesa por respuestas, no por dias", () => {
  // Un dia de 1 respuesta de 1000 ms y otro de 999 de 10 ms. Promediar las
  // medias de cada dia daria ~505 ms; lo correcto son 11 ms.
  const lento = lentitudDelPeriodo([
    { lentitud: { "events|ms": "1000", "events|veces": "1", "events|lentas": "1" } },
    { lentitud: { "events|ms": "9990", "events|veces": "999" } },
  ]);
  assert.equal(lento.length, 1);
  assert.equal(lento[0].veces, 1000);
  assert.equal(lento[0].media, 11);
  assert.equal(lento[0].lentas, 1);
});

prueba("una medida desconocida no suma en ningun sitio", () => {
  const lento = lentitudDelPeriodo([
    { lentitud: { "events|ms": "100", "events|veces": "10", "events|loquesea": "99999" } },
  ]);
  assert.equal(lento[0].media, 10);
  assert.equal(lento[0].lentas, 0);
});

prueba("quien repite nunca pasa del dia mas pequeño ni baja de cero", () => {
  const porDia = [
    { fecha: "2026-12-01", personasTotal: 100 },
    { fecha: "2026-12-02", personasTotal: 40 },
  ];
  // Union 110: repiten 100 + 40 - 110 = 30, que cabe en el dia de 40.
  assert.deepEqual(calcularRetencion(porDia, [110]), [
    { fecha: "2026-12-01", siguiente: "2026-12-02", personas: 100, vuelven: 30, porcentaje: 30 },
  ]);
  // Union 101: la resta da 39... pero con una union tan baja el solapamiento
  // real no puede pasar de 40. Se recorta ahi.
  assert.equal(calcularRetencion(porDia, [101])[0].vuelven, 39);
  // Union 140 (ningun solapamiento): la resta da 0, no un negativo.
  assert.equal(calcularRetencion(porDia, [140])[0].vuelven, 0);
  // Union 1: la resta se dispara; se recorta al menor de los dos dias.
  assert.equal(calcularRetencion(porDia, [1])[0].vuelven, 40);
});

prueba("sin nadie el primer dia no hay porcentaje, y no es 0%", () => {
  const sinNadie = calcularRetencion(
    [{ fecha: "a", personasTotal: 0 }, { fecha: "b", personasTotal: 5 }],
    [5]
  );
  // Un 0% se leeria como 'no volvio nadie' en vez de 'no habia nadie'.
  assert.equal(sinNadie[0].porcentaje, null);
  assert.equal(sinNadie[0].vuelven, 0);
});

prueba("con un solo dia no hay pares que comparar", () => {
  assert.deepEqual(calcularRetencion([{ fecha: "a", personasTotal: 9 }], []), []);
  assert.deepEqual(calcularRetencion([], []), []);
});

prueba("sin nada antes no hay porcentaje, y no es +100%", () => {
  // El periodo anterior a que esto existiera esta lleno de ceros porque no se
  // contaba, no porque no viniera nadie. Un '+100%' ahi seria inventado.
  assert.equal(variacion(50, 0), null);
  assert.equal(variacion(0, 0), null);
  assert.equal(variacion(50, null), null);
  assert.equal(variacion(50, undefined), null);
});

prueba("la variacion sube, baja y se queda igual", () => {
  assert.equal(variacion(120, 100), 20);
  assert.equal(variacion(80, 100), -20);
  assert.equal(variacion(100, 100), 0);
  // Que baje a cero es -100%, no null: ahi si se sabe lo que paso.
  assert.equal(variacion(0, 40), -100);
});

prueba("el fin de semana se mira en hora de las islas", () => {
  // 2026-12-26 es sabado y 2026-12-27 domingo.
  assert.equal(esFinde("2026-12-26"), true);
  assert.equal(esFinde("2026-12-27"), true);
  assert.equal(esFinde("2026-12-28"), false);
  assert.equal(esFinde("2026-12-25"), false);
  assert.equal(esFinde("vaya"), false);
});

prueba("laborables y finde se comparan por media, no por total", () => {
  // En 30 dias hay unos 22 laborables y 8 de finde: comparando totales,
  // entre semana ganaria siempre, pase lo que pase.
  const porDia = [
    { fecha: "2026-12-25", personasTotal: 10 }, // viernes
    { fecha: "2026-12-26", personasTotal: 30 }, // sabado
    { fecha: "2026-12-27", personasTotal: 20 }, // domingo
    { fecha: "2026-12-28", personasTotal: 12 }, // lunes
  ];
  const t = porTipoDeDia(porDia);
  assert.equal(t.laborables.dias, 2);
  assert.equal(t.finde.dias, 2);
  assert.equal(t.laborables.media, 11);
  assert.equal(t.finde.media, 25);
});

prueba("sin ningun dia de un tipo, la media es cero y no NaN", () => {
  const t = porTipoDeDia([{ fecha: "2026-12-28", personasTotal: 7 }]);
  assert.equal(t.finde.dias, 0);
  assert.equal(t.finde.media, 0);
  assert.equal(Number.isNaN(t.finde.media), false);
});

console.log(`\n${hechas} comprobaciones pasadas${process.exitCode ? " (con fallos)" : ""}\n`);
