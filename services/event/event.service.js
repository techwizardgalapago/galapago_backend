const boom = require("@hapi/boom");

const AirtableCrud = require("../../libs/airtable.crud");
const VenueScheduleService = require("../venue/venue.schedule.service");
const { withPermanentUrls, mapWithPermanentUrls } = require("../../libs/attachments");

const airtableCrud = new AirtableCrud();
const scheduleService = new VenueScheduleService();

const tableName = "tblqkq5UMENrV5Ff1";

const vacio = (valor) =>
  valor == null || valor === "" || (Array.isArray(valor) && valor.length === 0);

// `eventVenueName`, `direccionVenues` y `eventIslandLocation` son lookups del
// lugar enlazado. Un evento con el lugar escrito a mano no tiene enlace, asi
// que los tres llegan vacios; se rellenan con los campos `lugar*` para que la
// app los lea igual venga de donde venga el lugar. Se devuelven en lista, como
// los da el lookup. La isla del lookup sale de `venueLocation` ("Isla Santa
// Cruz") y `islaEvento` se guarda sin "Isla": se anade para que coincidan.
function completarLugar(evento) {
  if (!evento || !vacio(evento.eventVenueID) || vacio(evento.lugarNombre)) {
    return evento;
  }
  const completo = { ...evento, eventVenueName: [evento.lugarNombre] };
  if (!vacio(evento.lugarDireccion)) {
    completo.direccionVenues = [evento.lugarDireccion];
  }
  if (!vacio(evento.islaEvento)) {
    completo.eventIslandLocation = [`Isla ${evento.islaEvento}`];
  }
  return completo;
}

// Los eventos que crea una persona, sin negocio, se publican al momento pero
// quedan marcados para que GalaGO los revise en Airtable (checkbox
// `sinRevisar`, que se desmarca a mano). Lo decide el servidor y no la app:
// el esquema no deja que nadie mande `sinRevisar`.
function marcarSinRevisar(registro) {
  const f = registro?.fields || {};
  if (!vacio(f.eventOrganizerVenueID)) return registro;
  return { ...registro, fields: { ...f, sinRevisar: true } };
}

class EventService {
  constructor() {
    //
  }

  async find(query) {
    const { limit, offset, filterField, filterValue } = query;

    let options = {};

    if (limit) {
      options.maxRecords = parseInt(limit);
    }
    if (limit && offset) {
      options.maxRecords = parseInt(limit);
      options.pageSize = parseInt(offset);
    }

    if (filterField && filterValue) {
      options.filterByFormula = `{${filterField}} = "${filterValue}"`;
    }

    options.sort = [{ field: "startTime", direction: "desc" }];

    const fields = mapWithPermanentUrls(
      await airtableCrud.getRecords(tableName, options),
      "eventImage"
    ).map(completarLugar);

    function obtenerFechaLocal(fechaISO) {
      const fecha = new Date(fechaISO);
      return fecha.toLocaleDateString("es-ES", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    }

    // Objeto para agrupar eventos por fecha local
    const eventosAgrupados = {};

    fields.forEach((evento) => {
      const fechaLocal = obtenerFechaLocal(evento.startTime);
      if (!eventosAgrupados[fechaLocal]) {
        eventosAgrupados[fechaLocal] = [];
      }
      eventosAgrupados[fechaLocal].push(evento);
    });

    // Convertir el objeto en un array de objetos con formato { fecha: "YYYY-MM-DD", eventos: [...] }
    const resultado = Object.entries(eventosAgrupados).map(([fecha]) => ({
      fecha,
      eventos: eventosAgrupados[fecha],
    }));

    return await resultado;
  }

  async findOne(id) {
    const fields = await airtableCrud.getRecordById(tableName, id);
    if (!fields) {
      throw boom.notFound("Record not found");
    }
    // Get the schedule for the venue
    const schedule = await scheduleService.find({
      filterField: "linkedVenue",
      filterValue: fields.venueID,
    });
    // Add the schedule to the venue object
    fields.VenueSchedules = await schedule;

    return completarLugar(withPermanentUrls(fields, "eventImage"));
  }

  async create(fields) {
    const newFields = await airtableCrud.createRecord(
      tableName,
      (fields || []).map(marcarSinRevisar)
    );
    return newFields;
  }

  async update(id, fields) {
    // Si al editar pasa a organizarlo una persona, vuelve a quedar sin
    // revisar. Al reves no se toca: quitar la marca es cosa de GalaGO.
    const cambios =
      !vacio(fields?.eventUsers) && vacio(fields?.eventOrganizerVenueID)
        ? { ...fields, sinRevisar: true }
        : fields;
    const updatedFields = await airtableCrud.updateRecord(
      tableName,
      id,
      cambios
    );
    return updatedFields;
  }

  async delete(id) {
    const deletedFields = await airtableCrud.deleteRecord(tableName, id);
    if (!deletedFields) {
      throw boom.notFound("Record not found");
    }
    return {
      message: "Element deleted",
      id,
    };
  }
}

module.exports = EventService;
