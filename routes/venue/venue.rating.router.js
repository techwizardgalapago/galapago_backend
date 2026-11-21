const express = require("express");
const passport = require("passport");

const VenueRatingService = require("../../services/venue/venue.rating.service");
const validatorHandler = require("../../middlewares/validator.handler");
const {
  createVenueRatingSchema,
  getVenueRatingSchema,
  queryVenueRatingSchema,
} = require("../../schemas/venue/venue.rating.schema");
const { getOrSetCache, invalidateKeys } = require("../../libs/redis.client");

const router = express.Router();
const service = new VenueRatingService();

const soloConSesion = passport.authenticate("jwt", { session: false });

// La nota promedio viaja dentro del local (venueRating, un rollup de
// Airtable), asi que escribir una valoracion tiene que tirar tambien las
// claves de venues y no solo la lista de opiniones.
//
// Ojo con lo que esto NO cubre: aprobar una valoracion se hace a mano en
// Airtable, y de eso el backend no se entera. Una opinion recien publicada
// tarda en aparecer lo que le quede de TTL a la cache, como mucho 5 minutos.
const clavesDeVenue = (venueID) =>
  [`venue:ratings:${venueID}`, `venues`, venueID ? `venues:${venueID}` : null];

router.get(
  "/",
  validatorHandler(queryVenueRatingSchema, "query"),
  async (req, res, next) => {
    try {
      const { venueID } = req.query;

      const ratings = await getOrSetCache(
        `venue:ratings:${venueID}`,
        async () => await service.findByVenue(venueID)
      );

      res.send(ratings);
    } catch (error) {
      next(error);
    }
  }
);

// La propia, publicada o en revision. No se cachea: es de una sola persona y
// tiene que reflejar al instante lo que acaba de escribir.
router.get(
  "/mine",
  soloConSesion,
  validatorHandler(queryVenueRatingSchema, "query"),
  async (req, res, next) => {
    try {
      const { venueID } = req.query;
      const rating = await service.findMine(venueID, req.user.sub);
      res.send(rating);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/",
  soloConSesion,
  validatorHandler(createVenueRatingSchema, "body"),
  async (req, res, next) => {
    try {
      const { venueID, ratingStars, ratingComment } = req.body;

      // El autor sale del token, nunca del cuerpo: si viniera del cliente
      // cualquiera podria calificar en nombre de otro.
      const rating = await service.upsert({
        venueID,
        userID: req.user.sub,
        ratingStars,
        ratingComment,
      });

      await invalidateKeys(clavesDeVenue(venueID));
      res.send(rating);
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  "/:id",
  soloConSesion,
  validatorHandler(getVenueRatingSchema, "params"),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      const rta = await service.delete(id, req.user.sub);
      await invalidateKeys(clavesDeVenue(rta.venueID));
      res.send(rta);
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
