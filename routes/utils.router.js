const express = require('express');

const router = express.Router();

// GET /api/v1/resolve-url?url=<encodedUrl>
// Resuelve un link corto (ej: maps.app.goo.gl) siguiendo redirects server-side
router.get('/', async (req, res) => {
  const { url } = req.query;

  if (!url) {
    return res.status(400).json({ error: 'Missing url query parameter' });
  }

  // Compartir un sitio desde la app de Google Maps copia el nombre del lugar
  // y debajo el enlace, no la URL sola. Si llega ese texto entero, fetch falla
  // y antes se respondia 500, como si el servidor tuviera la culpa.
  //
  // La app ya recorta el enlace antes de enviarlo, pero esto se queda aqui
  // tambien: las versiones instaladas en los telefonos siguen mandando el
  // texto completo y no se actualizan a la vez que la web.
  const encontrado = String(url).match(/https?:\/\/\S+/i);
  const limpia = encontrado
    ? encontrado[0].replace(/[.,;:!?)\]}>'"]+$/, '')
    : null;

  if (!limpia) {
    return res
      .status(400)
      .json({ error: 'El texto recibido no contiene ninguna URL' });
  }

  try {
    const response = await fetch(limpia, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    res.json({ resolved: response.url });
  } catch (error) {
    console.error('Error resolviendo URL:', error);
    res.status(500).json({ error: 'No se pudo resolver la URL', resolved: limpia });
  }
});

module.exports = router;
