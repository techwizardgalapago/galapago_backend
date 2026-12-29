const express = require("express");
const routerApi = require("./routes/index");
const multer = require("multer");
const cors = require("cors");
const { analitica } = require("./middlewares/analitica.handler");
const {
  logErrors,
  boomErrorHandler,
  errorHandler,
} = require("./middlewares/error.handler");

const port = process.env.PORT || 8080;
const app = express();

app.use(cors({
  // origin: ["http://localhost:3000",'http://localhost:8081', "https://api.galago.ec"],
  origin: "*",
  methods: ['GET', 'POST', 'PUT', "PATCH", 'DELETE', 'OPTIONS'],
  // X-Galago-Plataforma tiene que estar aqui o la web deja de funcionar
  // entera: el navegador pregunta antes (preflight) si puede mandar esa
  // cabecera, y si no esta en la lista cancela la peticion. No falla la
  // analitica, fallan todas las llamadas a la API.
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    "X-Requested-With",
    'X-Galago-Plataforma',
    'X-Galago-Version',
  ],
  credentials: true
}));

// not sure if needed
app.options('*', cors());

app.use(express.json());
// app.use(express.urlencoded({ extended: true })); no se si es necesario

require("./utils/auth");

// Cuenta las visitas. Va despues de express.json y antes de las rutas, y no
// bloquea ni rompe ninguna peticion (ver el middleware).
app.use(analitica);

app.get("/", (req, res) => {
  res.send("galapago Api!");
});

routerApi(app);

// Los middlewares de error van despues de las rutas: sin ellos Express
// responde 500 con el stack trace en el cuerpo.
app.use(logErrors);
app.use(boomErrorHandler);
app.use(errorHandler);

app.listen(port, () => {
  console.log(`App listening at http://localhost:${port}`);
});
