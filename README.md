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
- **version**: cuanta gente hay en cada version de la app. Con actualizaciones
  OTA parte de la gente se queda dias en una version vieja, o sea viendo fallos
  que ya estan arreglados; sin esto, arreglar algo y que sigan llegando quejas
  del mismo fallo no se distingue de no haberlo arreglado.
- **errores**: cuantas respuestas de 400 para arriba, por ruta y codigo, en un
  hash por dia. Antes solo nos enterabamos de un fallo si alguien se molestaba
  en reportarlo.
- **horas**: a que hora del dia (de las islas) se usa la app. Son peticiones y
  no personas a proposito: personas por hora serian 24 HyperLogLogs al dia,
  unos 288 KB diarios, para contestar lo mismo.
- **rutas**: que partes del backend sostienen la app. Dice donde merece la pena
  optimizar y que se puede tocar con menos miedo.
- **lentitud**: cuanto tarda el servidor en responder cada tipo de ruta. Se
  guardan la suma de milisegundos, el numero de respuestas y cuantas pasaron de
  un segundo. La media sale de los dos primeros, y las lentas van aparte porque
  la media las esconde: mil respuestas de 50 ms y diez de ocho segundos dan una
  media estupenda y diez personas enfadadas.

Y aparte, **un HyperLogLog historico que no caduca**, con todo el mundo que ha
pasado alguna vez. Los que vienen por primera vez un dia son cuanto crecio ese
historico, asi que basta con guardar su tamaño al empezar cada dia. Un dia sin
dato se devuelve como `null` y no como `0`: "no vino nadie nuevo" y "no lo
sabemos" son cosas distintas.

Quien ha iniciado sesion se identifica por su `userID`, asi que la misma
persona en el movil y en la web cuenta una vez. Quien no, por un hash de
IP + navegador con una **sal que cambia cada dia**: dentro del mismo dia se
reconoce, al dia siguiente ya es otro. Eso es lo que separa "contar cuanta
gente vino" de "seguir a una persona".

**Cuanta gente vuelve** no se guarda: se calcula. PFCOUNT sobre dos dias da su
union, asi que los que repiten son `|lunes| + |martes| - |lunes U martes|`. No
cuesta ni una escritura mas, pero arrastra el error de las tres estimaciones:
con pocos usuarios el numero baila y lo que vale es la tendencia.

**La comparacion con el periodo anterior** tampoco se guarda. Se piden los
totales de los N dias de antes con tres comandos (un PFCOUNT sobre todas las
claves de personas, un MGET con los contadores de peticiones, y una foto del
historico), no uno por dia: pedir el detalle costaria cientos de comandos para
enseñar un porcentaje. Si antes no habia nada, la variacion es `null` y no se
pinta: un '+100%' salido de un cero de partida es un numero inventado, y el
periodo anterior a que esto existiera esta lleno de ceros porque no se
contaba, no porque no viniera nadie.

Las claves caducan a los 400 dias.

#### Que fichas se miran

La app se descarga todo al arrancar y luego navega desde su copia local, asi que
abrir un evento o un local no genera ni una peticion. Para verlo hay que pedirselo
a la app, y eso es lo que hace `POST /api/v1/analitica/evento`:

```
{ "tipo": "evento" | "local" | "sitio", "id": "rec...", "titulo": "Fiestas de..." }
```

Se guarda un contador por ficha y dia (`analitica:{galago-analitica}:vistas:FECHA`,
un hash con `tipo|id` de campo) y el nombre en un hash aparte, una sola vez por
ficha. El nombre lo manda el cliente: resolverlo contra Airtable costaria una
consulta por ficha y Airtable limita a ~5 por segundo, asi que pintar veinte
nombres serian cuarenta peticiones por carga del panel. Lo que identifica a la
ficha es el id; el titulo es solo la etiqueta, y si una ficha se renombra el panel
puede seguir enseñando el viejo hasta que caduque.

Es el unico sitio donde se escribe sin sesion, asi que esta acotado por los
cuatro lados: el `tipo` es una lista cerrada, el `id` tiene que tener forma de
id de Airtable (`rec` + 10-20 alfanumericos), el titulo se recorta a 60
caracteres, y un dia no admite mas de 500 fichas distintas (se comprueba con
`HEXISTS` + `HLEN` antes de crear un campo nuevo; sumar a una ficha que ya esta
no hace crecer el hash, asi que eso nunca se corta). Responde **204 siempre**,
tambien a lo que rechaza: un 400 convertiria el endpoint en un oraculo para
averiguar que ids existen. Lo que si se puede es inflar la cuenta de una ficha
que ya existe, igual que se puede inflar cualquier otro numero del panel.

La app lo manda desde `useApuntarVista`, que espera a tener el nombre (el id
llega antes, por la URL) y apunta una vez por ficha: ni bloquea la pantalla ni
puede romperla, y no va con el ningun dato de quien mira.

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

Cuatro scripts, 110 comprobaciones. No necesitan Redis ni Airtable:

- `verificar-analitica.js`: la logica de los numeros (fechas, plataformas,
  versiones, rutas, gente nueva).
- `verificar-resumen.js`: que cada numero acaba en su sitio. El resumen pide
  decenas de cosas a Redis en una tuberia y recorre las respuestas por
  posicion; si se añade un comando y no se ajusta el recorrido no falla nada,
  simplemente los errores aparecen como peticiones y el panel enseña numeros
  creibles y equivocados.
- `verificar-panel.js`: la puerta, con un servidor de verdad.
- `verificar-dibujo.js`: que el panel se pinta. Es una pagina suelta sin
  herramientas detras, asi que un id mal escrito la deja en blanco sin dar
  error en ningun sitio; peor aun, el panel envuelve el dibujo en un .catch(),
  asi que el fallo se traga solo y parece un problema de la clave. Los ids del
  DOM de mentira salen de la propia pagina, no de una lista escrita a mano.

El doble de Redis de `verificar-resumen.js` responde lo mismo que Redis de
verdad en lo que importa (un EXPIRE sobre una clave que existe devuelve 1, no
0). No es un detalle: con un 0 ahi, la comprobacion de la foto del historico
pasaba igual estando el codigo mal.

### Limites conocidos

- Las visitas sin sesion detras de un mismo NAT (una red de hotel, los datos
  moviles de una operadora) con el mismo navegador cuentan como una sola
  persona. Afecta solo a quien navega sin iniciar sesion.
- Un movil con la app y la web, sin sesion en ninguna, cuenta dos veces.
- El HyperLogLog es aproximado: con pocos cientos de visitas el numero es
  exacto, a partir de ahi tiene ese ~0,8% de error.
- La version llega en una cabecera, asi que la elige quien llama. El formato se
  valida, pero la lista no puede ser cerrada (las versiones futuras no existen
  todavia). Un cliente malintencionado podria ensuciar el panel con versiones
  inventadas; cada una le cuesta una peticion, asi que el daño es cosmetico. Si
  llega a pasar, se corta con un limite de peticiones.
- La app descarga todo al arrancar y luego navega desde su copia local, asi que
  de las peticiones solo se deduce quien abre la app, no que mira dentro. Lo que
  se mira sale del aviso que manda la app al abrir una ficha, y por eso esos
  numeros solo existen desde las versiones que lo mandan.
- El nombre de una ficha lo manda el cliente, asi que es una etiqueta, no un
  dato de confianza. El id si lo es.
- Lo que se cuenta son peticiones a la API, no aperturas de la app: cada vez
  que arranca se descarga todo, o sea varias peticiones de golpe. La media por
  persona ronda las 20, asi que llamarlas aperturas multiplicaba el uso real
  por veinte.
- La lentitud es la del servidor, no la que nota la persona: no incluye la red
  ni lo que tarde el telefono en pintar. Algo rapido aqui puede seguir
  sintiendose lento con mala cobertura; algo lento aqui lo es para todo el
  mundo, y eso es justo lo que se quiere encontrar.
- Las horas son las de la peticion, o sea las de cuando la app habla con el
  servidor. Como descarga todo al arrancar, el pico es el de "cuando se abre la
  app", no el de "cuando se usa".
- La clave viaja en la URL la primera vez, asi que queda en el historial del
  navegador y puede quedar en los logs del proxy. Despues va solo en la cookie.
  Si alguna vez se filtra, se cambia `ANALITICA_CLAVE` y listo.
