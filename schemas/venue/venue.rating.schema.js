const Joi = require("joi");

const recordID = Joi.string().regex(/^rec[a-zA-Z0-9]{14}$/);

const ratingStars = Joi.number().integer().min(1).max(5);

// El comentario es obligatorio por decision de producto: una nota suelta no le
// dice nada a quien esta eligiendo donde comer. El minimo evita el 'ok' y el
// maximo evita que una sola opinion ocupe la ficha entera.
const ratingComment = Joi.string().trim().min(5).max(1000);

const createVenueRatingSchema = Joi.object({
  venueID: recordID.required(),
  ratingStars: ratingStars.required(),
  ratingComment: ratingComment.required(),
});

const getVenueRatingSchema = Joi.object({
  id: recordID.required(),
});

const queryVenueRatingSchema = Joi.object({
  venueID: recordID.required(),
});

module.exports = {
  createVenueRatingSchema,
  getVenueRatingSchema,
  queryVenueRatingSchema,
};
