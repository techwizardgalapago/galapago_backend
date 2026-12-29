# galapago_backend

# prueba

## Analitica de uso

Cuanta gente usa GalaGO, contado aqui mismo: sin librerias de analitica en la
app y sin que ningun dato salga a un tercero.

Cada peticion a `/api/v1/*` deja dos marcas en Redis, por plataforma y por dia
(con el dia cortado a la hora de Galapagos, UTC-6):

- **personas**: un HyperLogLog. Ocupa ~12 KB haya 10 visitas o 10 millones, y
  da el numero de personas distintas con un error de ~0,8%. No guarda la
  lista: de ahi no se puede sacar quien entro, solo cuantos eran.
- **peticiones**: un contador, para distinguir "vino mas gente" de "vino la
  misma y abrio la app veinte veces".

Quien ha iniciado sesion se identifica por su `userID`, asi que la misma
persona en el movil y en la web cuenta una vez. Quien no, por un hash de
IP + navegador con una **sal que cambia cada dia**: dentro del mismo dia se
reconoce, al dia siguiente ya es otro. Eso es lo que separa "contar cuanta
gente vino" de "seguir a una persona".

Las claves caducan a los 400 dias.

### Verlo

En el navegador, una sola vez:

    https://api.galago.ec/api/v1/analitica?clave=<ANALITICA_CLAVE>

Eso sirve el panel y deja una cookie, asi que al recargar o cambiar de periodo
la clave ya no vuelve a aparecer en la barra de direcciones. Dura 30 dias.

**La app no entra aqui.** No tiene pantalla, ni boton, ni sabe que esto
existe. Es a proposito: el publico no tiene forma de enterarse de que hay
analitica, y no hay nada que declarar en las fichas de privacidad de la App
Store ni de Google Play.

**Sin la clave responde 404, no 403.** Un 403 confirma que ahi hay algo y solo
falta la contraseña, y entonces merece la pena insistir. Un 404 es lo mismo que
responde cualquier direccion inventada.

La clave se saca con `openssl rand -hex 32` y se pone en `ANALITICA_CLAVE`
(ver `.env.example`). **Sin esa variable, el panel responde 404 para todo el
mundo**, tambien para ti.

Los datos sueltos, por si los quieres en bruto:

    GET /api/v1/analitica/datos?dias=30

Ojo con el total: `totales.personas` **no** es la suma de las plataformas ni de
los dias. PFCOUNT fusiona los HyperLogLogs, asi que quien volvio el martes no
se cuenta dos veces. Sumar las columnas da un numero mas alto y falso.

### Comprobar

    npm test

Dos cosas: la logica de los numeros (fechas, plataformas, identificacion) y la
puerta del panel, con un servidor de verdad. No necesita Redis ni Airtable.

### Limites conocidos

- Las visitas sin sesion detras de un mismo NAT (una red de hotel, los datos
  moviles de una operadora) con el mismo navegador cuentan como una sola
  persona. Afecta solo a quien navega sin iniciar sesion.
- Un movil con la app y la web, sin sesion en ninguna, cuenta dos veces.
- El HyperLogLog es aproximado: con pocos cientos de visitas el numero es
  exacto, a partir de ahi tiene ese ~0,8% de error.
- La clave viaja en la URL la primera vez, asi que queda en el historial del
  navegador y puede quedar en los logs del proxy. Despues va solo en la cookie.
  Si alguna vez se filtra, se cambia `ANALITICA_CLAVE` y listo.
