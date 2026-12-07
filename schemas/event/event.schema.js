const Joi = require("joi");

const limit = Joi.number().integer();
const offset = Joi.number().integer();
const filterField = Joi.string().min(3).max(30);
const filterValue = Joi.string().min(3).max(30);

const eventID = Joi.string().regex(/^rec[a-zA-Z0-9]{14}$/);
const eventName = Joi.string().min(3);
const eventDescription = Joi.string().min(3);
const eventTags = Joi.array().items(Joi.string().min(3).max(30));
const TelOrganizador = Joi.string().min(3);
const startTime = Joi.string().min(3).max(30);
const endTime = Joi.string().min(3).max(30);
const recordID = Joi.string().regex(/^rec[a-zA-Z0-9]{14}$/);
// El lugar del evento cuando esta en la lista: un negocio de cualquier dueno o
// un lugar publico (un Venue con negocio = false). Va vacio cuando el lugar se
// escribe a mano con los campos `lugar*`.
const eventVenueID = Joi.array().items(recordID).max(1);
// El negocio que organiza. Antes era el mismo `eventVenueID`; ahora el evento
// puede ser en un parque o en el bar de otra persona y hay que guardarlo aparte.
const eventOrganizerVenueID = Joi.array().items(recordID).max(1);
// O la persona que organiza, cuando el evento se crea sin negocio. Es el
// enlace Events -> Users que ya existia (su inverso en Users es userEvents).
const eventUsers = Joi.array().items(recordID).max(1);

// Lugar escrito a mano, cuando no esta en la lista. Las opciones de la isla
// son las del single select `islaEvento` de Airtable, sin "Isla" delante.
const ISLAS_EVENTO = ["San Cristóbal", "Isabela", "Santa Cruz"];
const islaEvento = Joi.string().valid(...ISLAS_EVENTO);
const lugarNombre = Joi.string().trim().min(3).max(100);
const lugarDireccion = Joi.string().trim().min(3).max(500);
const lugarMapsUrl = Joi.string().uri();
const lugarLatitud = Joi.number().min(-90).max(90);
const lugarLongitud = Joi.number().min(-180).max(180);
// Nombre de quien organiza. El limite era 30 porque antes se guardaba un id
// de Airtable; un nombre completo con dos apellidos se pasa de ahi.
const organizador = Joi.string().min(3).max(100);
const eventCapacity = Joi.number();
const eventPrice = Joi.number();
const userEvents = Joi.array().items(eventID);
const imageID = Joi.string().regex(/^att[a-zA-Z0-9]{14}$/);
const url = Joi.string().uri();
const filename = Joi.string().min(3);

const eventImage = Joi.array().items(
  Joi.object({
    id: imageID,
    url: url.required(),
    filename: filename,
  })
);

const createEventSchema = Joi.array().items(
  Joi.object({
    fields: Joi.object({
      eventName: eventName.required(),
      eventImage: eventImage,
      eventDescription: eventDescription.required(),
      eventTags: eventTags,
      TelOrganizador: TelOrganizador,
      startTime: startTime.required(),
      endTime: endTime.required(),
      eventVenueID: eventVenueID,
      eventOrganizerVenueID: eventOrganizerVenueID,
      eventUsers: eventUsers,
      islaEvento: islaEvento,
      lugarNombre: lugarNombre,
      lugarDireccion: lugarDireccion,
      lugarMapsUrl: lugarMapsUrl,
      lugarLatitud: lugarLatitud,
      lugarLongitud: lugarLongitud,
      organizador: organizador,
      eventCapacity: eventCapacity,
      eventPrice: eventPrice,
      userEvents: userEvents,
    })
      // O un lugar de la lista, o uno escrito a mano con nombre, direccion e
      // isla. Las dos cosas a la vez no: no sabriamos cual mostrar.
      .xor("eventVenueID", "lugarNombre")
      .with("lugarNombre", ["lugarDireccion", "islaEvento"])
      // Organiza un negocio o una persona, no los dos.
      .oxor("eventOrganizerVenueID", "eventUsers")
      .messages({
        "object.xor":
          "El evento necesita un lugar: uno de la lista o uno escrito a mano",
        "object.missing":
          "El evento necesita un lugar: uno de la lista o uno escrito a mano",
        "object.oxor":
          "El evento lo organiza un negocio o una persona, no los dos",
        "object.with":
          "Para escribir el lugar a mano hacen falta el nombre, la direccion y la isla",
      })
      .required(),
  })
);

const updateEventSchema = Joi.object({
  eventName: eventName,
  eventImage: eventImage,
  eventDescription: eventDescription,
  eventTags: eventTags,
  TelOrganizador: TelOrganizador,
  startTime: startTime,
  endTime: endTime,
  // Al editar se puede pasar de un lugar a otro: el que se deja se manda
  // vacio ([] el enlace, null los textos) para que Airtable lo borre.
  eventVenueID: eventVenueID,
  // Al pasar de negocio a persona (o al reves) el que se deja va como [].
  eventOrganizerVenueID: eventOrganizerVenueID,
  eventUsers: eventUsers,
  islaEvento: islaEvento.allow(null),
  lugarNombre: lugarNombre.allow(null),
  lugarDireccion: lugarDireccion.allow(null),
  lugarMapsUrl: lugarMapsUrl.allow(null),
  lugarLatitud: lugarLatitud.allow(null),
  lugarLongitud: lugarLongitud.allow(null),
  organizador: organizador,
  eventCapacity: eventCapacity,
  eventPrice: eventPrice,
  userEvents: userEvents,
});

const getEventSchema = Joi.object({
  id: eventID.required(),
});

const queryEventSchema = Joi.object({
  limit,
  offset,
  filterField,
  filterValue,
});

module.exports = {
  createEventSchema,
  updateEventSchema,
  getEventSchema,
  queryEventSchema,
};
