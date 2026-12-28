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

    GET /api/v1/analitica?dias=30

Pide sesion y que el `userID` este en `ANALITICA_ADMINS` (ver `.env.example`).
Sin esa variable no entra nadie.

Ojo con el total: `totales.personas` **no** es la suma de las plataformas ni de
los dias. PFCOUNT fusiona los HyperLogLogs, asi que quien volvio el martes no
se cuenta dos veces. Sumar las columnas da un numero mas alto y falso.

### Comprobar la logica

    npm test

No necesita Redis ni servidor.

### Limites conocidos

- Las visitas sin sesion detras de un mismo NAT (una red de hotel, los datos
  moviles de una operadora) con el mismo navegador cuentan como una sola
  persona. Afecta solo a quien navega sin iniciar sesion.
- Un movil con la app y la web, sin sesion en ninguna, cuenta dos veces.
- El HyperLogLog es aproximado: con pocos cientos de visitas el numero es
  exacto, a partir de ahi tiene ese ~0,8% de error.
