// Comprueba la logica de la analitica. No necesita Redis ni servidor:
//
//   node scripts/verificar-analitica.js
//
// Va con node:assert y no con un framework porque este repo no tiene ninguno
// y no hacia falta añadir una dependencia para seis comprobaciones.
const assert = require("node:assert/strict");

const { claveCorrecta, claveDePeticion } = require("../libs/analitica.acceso");
const {
  PLATAFORMA_DESCONOCIDA,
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

console.log(`\n${hechas} comprobaciones pasadas${process.exitCode ? " (con fallos)" : ""}\n`);
