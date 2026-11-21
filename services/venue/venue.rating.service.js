const boom = require("@hapi/boom");

const AirtableCrud = require("../../libs/airtable.crud");
const VenueService = require("./venue.sevice");

const airtableCrud = new AirtableCrud();
const venueService = new VenueService();

const tableName = "tbl2modMHYt3MHixi"; // Ratings
const usersTableName = "Users";

// Airtable bautizo solo el enlace a Users al crearlo desde el lado de Venues.
// Si algun dia se renombra a 'ratingUser' en la base, esta constante es el
// unico sitio del codigo que hay que tocar.
const CAMPO_USUARIO = "Assignee";

// Las valoraciones nacen ocultas y se revisan antes de contar. El rollup
// venueRating de Airtable solo promedia las 'publicada', asi que una opinion
// recien escrita no mueve la nota del local hasta que alguien la aprueba.
const ESTADO_INICIAL = "oculta";
const ESTADO_PUBLICADA = "publicada";

// Los ids que llegan a las formulas vienen validados por Joi contra
// /^rec[a-zA-Z0-9]{14}$/, asi que no pueden contener comillas. Airtable no
// tiene consultas parametrizadas: sin esa validacion previa esto seria
// inyectable.
const formulaDeVenuePublicadas = (venueID) =>
  `AND({ratingVenue} = "${venueID}", {ratingStatus} = "${ESTADO_PUBLICADA}")`;

const formulaDeVenueYUsuario = (venueID, userID) =>
  `AND({ratingVenue} = "${venueID}", {${CAMPO_USUARIO}} = "${userID}")`;

const primerEnlace = (valor) => {
  if (Array.isArray(valor)) return valor[0] || null;
  return valor || null;
};

// Lo que sale a la app. Se construye campo a campo en lugar de reenviar el
// registro de Airtable: asi un campo nuevo en la tabla (una nota interna de
// moderacion, por ejemplo) no se publica solo.
const comoPublica = (registro, autor) => ({
  ratingID: registro.ratingID,
  ratingStars: registro.ratingStars ?? null,
  ratingComment: registro.ratingComment || "",
  ratingCreatedAt: registro.ratingCreatedAt || null,
  ratingStatus: registro.ratingStatus || ESTADO_INICIAL,
  ratingAuthor: autor || null,
});

class VenueRatingService {
  constructor() {
    //
  }

  // El nombre de quien escribio cada opinion, en una sola consulta.
  //
  // Resolver el autor valoracion por valoracion agotaba la cuota de Airtable
  // en una ficha con varias opiniones. Del usuario se toma unicamente el
  // nombre: el registro completo lleva email y contrasena.
  async conAutores(registros) {
    const ids = [
      ...new Set(
        registros.map((r) => primerEnlace(r[CAMPO_USUARIO])).filter(Boolean)
      ),
    ];

    if (ids.length === 0) {
      return registros.map((r) => comoPublica(r, null));
    }

    const filterByFormula = `OR(${ids
      .map((id) => `{userID} = "${id}"`)
      .join(", ")})`;

    let usuarios = [];
    try {
      usuarios = await airtableCrud.getRecords(usersTableName, {
        filterByFormula,
        maxRecords: ids.length,
      });
    } catch (error) {
      // Sin el nombre la opinion sigue siendo util: se muestra sin autor en
      // vez de tumbar la ficha entera.
      console.log("no se pudieron resolver los autores:", error.message);
    }

    const nombrePorId = new Map(
      usuarios.map((u) => [u.userID, (u.firstName || u.fullName || "").trim()])
    );

    return registros.map((r) =>
      comoPublica(r, nombrePorId.get(primerEnlace(r[CAMPO_USUARIO])))
    );
  }

  // Las opiniones publicadas de un local, de la mas reciente a la mas vieja.
  async findByVenue(venueID) {
    const registros = await airtableCrud.getRecords(tableName, {
      filterByFormula: formulaDeVenuePublicadas(venueID),
      maxRecords: 500,
      sort: [{ field: "ratingCreatedAt", direction: "desc" }],
    });

    return await this.conAutores(registros);
  }

  // La valoracion de una persona concreta, publicada o no: la pantalla
  // necesita poder decir 'la tuya esta en revision'.
  async findMine(venueID, userID) {
    const registros = await airtableCrud.getRecords(tableName, {
      filterByFormula: formulaDeVenueYUsuario(venueID, userID),
      maxRecords: 1,
    });

    if (registros.length === 0) return null;
    return comoPublica(registros[0], null);
  }

  // Una valoracion por persona y local: si ya existe se reescribe en lugar de
  // acumular otra. Airtable no sabe imponer esa unicidad, asi que vive aqui.
  async upsert({ venueID, userID, ratingStars, ratingComment }) {
    const duenos = await venueService.findOwners(venueID);

    if (duenos === null) {
      throw boom.notFound("Venue not found");
    }

    if (duenos.includes(userID)) {
      throw boom.forbidden("No se puede calificar un negocio propio");
    }

    const fields = {
      ratingVenue: [venueID],
      [CAMPO_USUARIO]: [userID],
      ratingStars,
      ratingComment,
      // Tambien al editar: una opinion ya publicada que cambia de texto
      // vuelve a la cola de revision en vez de colarse sin leer.
      ratingStatus: ESTADO_INICIAL,
    };

    const previa = await this.findMine(venueID, userID);

    if (previa) {
      const actualizada = await airtableCrud.updateRecord(
        tableName,
        previa.ratingID,
        fields
      );
      return comoPublica(actualizada, null);
    }

    const creadas = await airtableCrud.createRecord(tableName, [{ fields }]);
    return comoPublica(creadas[0] || {}, null);
  }

  // Solo se puede retirar la propia. Se lee antes de borrar porque despues ya
  // no hay forma de saber de quien era ni a que local pertenecia.
  async delete(id, userID) {
    let registro = null;
    try {
      registro = await airtableCrud.getRecordById(tableName, id);
    } catch (error) {
      registro = null;
    }

    if (!registro || !registro.ratingID) {
      throw boom.notFound("Record not found");
    }

    if (primerEnlace(registro[CAMPO_USUARIO]) !== userID) {
      throw boom.forbidden("Esa valoracion no es tuya");
    }

    await airtableCrud.deleteRecord(tableName, id);

    return {
      message: "Element deleted",
      id,
      venueID: primerEnlace(registro.ratingVenue),
    };
  }
}

module.exports = VenueRatingService;
