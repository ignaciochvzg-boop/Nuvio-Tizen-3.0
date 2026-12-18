# Nuvio Tizen 3.0

_Nuvio para Samsung Smart TV 2017 (Tizen 3.0 / Chromium 47)_

Fork de [NuvioMedia/NuvioTVSmart](https://github.com/NuvioMedia/NuvioTVSmart) que añade soporte real para **Tizen 3.0 / Chromium 47**: el sistema de las TVs Samsung de 2017, que la versión oficial **no soporta** (su política de compatibilidad exige Tizen 4.0+ / Chromium 56+, es decir, TV 2018 en adelante).

**Dispositivo de pruebas:** Samsung **UN58MU6120F** (2017, Tizen 3.0, Chromium 47, SoC de un solo núcleo).

**Versión base:** 1.5.9 del proyecto original, integrada vía merge en `sync/1.5.9` y verificada (gate completo: build Chrome 47, unit, parity, perf, lint y `test:tizen-lean` en verde). Sobre esa base se conservan las fases **V1–V6** y las divergencias del fork para Tizen 3.0.

## Estado: qué funciona y qué no

### Funciona (verificado en el TV) ✅

- **Addons HTML** (streams HTTP directos): sincronización, listado y reproducción. **Testeado con addons HTML** — 9 addons instalados, entre ellos catálogo Nuvio, OpenSubtitles v3 y addons de streaming tipo hdhub / webstreamrmbg.
- **Subtítulos funcionando**: OpenSubtitles v3 y subtítulos embebidos en la reproducción.
- **Login por QR** con tu cuenta Nuvio; la sesión persiste entre reinicios.
- **Reproducción 1080p** por MSE, en tiempo real, sin errores de consola.
- **Velocidad de carga**: arranque rápido, movimiento de D-pad suave y respuesta inmediata (cifras abajo).
- Ajustes, biblioteca, búsqueda y navegación general.

### No probado ⚠️

- **Debrid y servicios similares** (Real-Debrid, AllDebrid, etc.): **no se ha probado** en este equipo. No se puede afirmar que funcione ni que falle.

### No funciona ❌

- **Torrents / streams P2P**: **no funcionan en Tizen**. No es una omisión de este port: la propia aplicación lo indica en pantalla (_«Torrent/P2P streaming is not supported on this TV»_) y su código desactiva el motor P2P en Tizen. Útil solo con addons HTML.

## Servicio local de cabeceras (Tizen 3.0)

El paquete de Tizen 3.0 incluye un `<tizen:service>` propio (`NuvioTV001.PlaybackHeadersService`, `services/tizen/playback-headers-service.js`) que solo escucha en `127.0.0.1:29217` y se arranca de forma perezosa (`type="ui" on-boot="false" auto-restart="false"`). Cuando una fuente HLS declara cabeceras que AVPlay no puede enviar (`Referer`, `Origin`, `Authorization` o cabeceras propias), el reproductor reescribe la URL al servicio local y reproduce con `hls.js` sobre MSE; `Cookie` y `User-Agent` siguen yendo directos. El servicio inyecta las cabeceras declaradas, soporta `Range`, streaming y CORS, valida cada destino con `dns.lookup` (bloquea loopback, direcciones privadas, link-local, CGNAT y multicast, también tras redirecciones) y no desactiva la verificación TLS: en el Node 4.4.3 de Tizen 3.0 usa el bundle CA empaquetado (`services/plugin-ca.pem`).

- **Requisitos:** paquete generado con `package-tizen.mjs` (el servicio se incluye por defecto en Tizen < 5; `--no-playback-headers-service` o `TIZEN_INCLUDE_PLAYBACK_HEADERS_SERVICE=false` lo omiten). El paquete declara `feature web.service` y el privilegio `application.launch`: en Tizen 3.0 el servicio se arranca con `tizen.application.launch(serviceId)` (`wrt:service.startService` no existe en la TV probada y queda solo como alternativa para Tizen ≥ 5).
- **Limitaciones:** solo resuelve las cabeceras declaradas por la fuente; no evade DRM ni CORS del CDN, y algunos CDN con TLS antiguo pueden fallar si su CA no está en el bundle empaquetado. Si el servicio no arranca o no responde, se mantiene el aviso actual `Tizen playback proxy unavailable; declared request headers cannot be forwarded` sin pantalla en blanco.

## Rendimiento medido (UN58MU6120F)

> Cifras **medidas en 1.4.4** (no se han vuelto a medir con números tras el sync a 1.5.2; las 8 pruebas de aceptación de V1–V6 se ejecutaron en la TV y pasaron sin regresión visible).

| Métrica                                               | Resultado                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------- |
| Procesado de variables CSS (antes, cuello de botella) | 57,6 s → **9,5 s**, y sin bloquear la interfaz                |
| Contenido visible tras arrancar                       | 76–92 s → **~14,5 s**                                         |
| Movimiento D-pad                                      | 25–111 ms por pulsación (media 52 ms)                         |
| Tarjeta de stream → pantalla de reproductor           | **1,4 s**                                                     |
| Reproducción                                          | 1080p en tiempo real, 35 min de buffer, 0 errores             |
| Pósters / tarjetas del inicio                         | 204×314 / 212×322 (idéntico al original)                      |
| Almacenamiento                                        | 159 KB en localStorage, 61 MB de heap, sin escrituras a disco |

### Optimizaciones de rendimiento (V1–V6)

Se controlan en **Ajustes → Rendimiento** y vienen **activadas por defecto**.
Las mejoras que dependen del hardware solo se aplican en TVs restringidas
(`isPerformanceConstrained`, Tizen 3.0 / 1 GB), de modo que el resto de equipos
mantiene el comportamiento anterior:

- **Métricas y ajustes (V1):** marcas de arranque (`home:first-paint`,
  `player:first-frame`…) y overlay con latencia pulsación→pintado p50/p95 y
  heap. Añade Optimizaciones de rendimiento, Calidad de imágenes y Efectos
  visuales a Ajustes.
- **Calidad en Equilibrada (V2):** backdrop de hero y ficha en `w780`, logo
  `w300` y póster grande de ficha `w342`; las tarjetas siguen ligeras
  (`w300`/`w185`) y el hero usa la imagen pequeña hasta que se queda en pantalla
  (dwell de 300 ms), así el arranque no paga la imagen grande.
- **Copia guardada del Inicio (V3):** snapshot por perfil
  (`nuvio.homeSnapshot.v1`, ~150 KB, ~12 elementos por fila) que pinta el Inicio
  antes de que respondan los addons, con refresco en segundo plano, escrituras
  con debounce, filas progresivas y reintentos cada ~10 min.
- **Ventana de arranque (V4):** tras el primer pintado, las filas de colección
  pintan 30 elementos y el resto se completa en tiempo libre (sin tocar “Ver
  todo”); los intervalos de modo ambiente y sync se pausan con la app oculta o
  en navegación rápida.
- **Efectos reducidos (V5a):** opción _Reducidos_ que quita blur y
  `backdrop-filter` del foco, sustituye el halo por un contorno nítido y elimina
  transiciones de tamaño/posición; el blur funcional de spoilers se conserva.
- **Variables CSS (V5b):** la resolución estática no es equivalente (61
  variables se publican en runtime y 12 no tienen valor estático), así que se
  mantiene `css-vars-ponyfill`; el análisis reproducible queda en
  `scripts/audit-css-vars.mjs`.

Las 8 pruebas de aceptación (arranque, imágenes, snapshot, filas de 30, ventana
de arranque, efectos reducidos, persistencia e instalación encima) se
ejecutaron en la TV Tizen 3.0 y pasaron.

## Proveedores de la comunidad (beta)

Esta función permite ejecutar **proveedores de streaming de la comunidad** en
Tizen 3.0 sin QuickJS ni WebAssembly, mediante un worker clásico compatible con
Chromium 47. Está **desactivada por defecto** y solo aparece en Ajustes cuando
la TV no puede usar el runtime de plugins oficial (Tizen anterior a 5.0).

- **No incluye ningún repositorio.** Añades tú la URL de un `manifest.json`
  compatible con Nuvio (el mismo contrato que usa la app oficial: `scrapers[]`
  con `id`, `name`, `version` y `filename`). El repositorio recibe un UUID local
  y cada proveedor se identifica como `repositoryId:providerId`.
- **Bajo tu responsabilidad.** Los proveedores son código de terceros, no forman
  parte de Nuvio ni de este fork. Se ejecutan en la TV y pueden acceder a la
  red. Añade solo repositorios que conozcas y revisa su licencia y origen.
- **Aislamiento:** cada proveedor corre en su propio worker y se termina al
  acabar. Un error, un bloqueo o un tiempo de espera (~8 s por proveedor,
  configurable en código) devuelve una lista vacía sin detener a los demás.
- **Tus plugins de siempre, sin tocar pantallas:** cuando la TV no puede
  arrancar QuickJS/WASM, esta capa ejecuta también los replays/scrapers que ya
  tengas añadidos en tu cuenta (Ajustes → Plugins) con las mismas reglas de
  activación, tipos soportados, grupos por repositorio y ajustes por scraper.
  No se añade ningún plugin por defecto y no hay que volver a darlos de alta.
- **Transpilación en la TV (capa 2):** si un proveedor usa sintaxis moderna
  (`async`, `const`/`let` en ámbito no estricto, destructuración, parámetros por
  defecto…), el worker lo detecta como error de compilación, lo baja a ES5 con
  Babel (asset local, se carga solo la primera vez) y lo ejecuta de nuevo. La
  copia transpilada se guarda en `localStorage` por id + versión + hash y se
  reutiliza tras reiniciar la app. Un proveedor que siga fallando no afecta a
  los demás.
- **Red y formato:** las peticiones pasan por un puente XHR en el hilo de la
  página (Chromium 47 no tiene `fetch`). El worker incluye `cheerio` y
  `crypto-js` mediante `require`, igual que los proveedores publicados.
- **Addons HTTP:** un adaptador tolerante lee respuestas con BOM, prefijo XSSI,
  aviso HTML o comas finales, acepta arrays sueltos y envoltorios `data`, y
  normaliza manifiestos, catálogos, metadatos, fuentes y subtítulos. Un addon
  con una respuesta rota falla solo él; los demás siguen cargando.
- **Caché por sesión:** los resultados se guardan 10 minutos por perfil, título,
  temporada, episodio y conjunto de proveedores activos.
- **Filtro existente:** las fuentes comunitarias pasan por el mismo
  `classifyStream`/`probeStreamUrl` que el resto; no se duplica esa lógica.
- **Rendimiento:** el prototipo QuickJS/WASM medido en esta TV tardaba ~40–45 s
  en scrapear y ~55–60 s hasta el primer resultado. El motor nativo ES5 de este
  worker fue **entre 20 y 100 veces más rápido** en la misma prueba, según el
  tamaño de la página; aun así el scraping en un SoC de un solo núcleo es lento
  y la función es experimental.

Las dependencias nuevas mantienen las licencias de sus proyectos: `cheerio`
(MIT) y `crypto-js` (MIT). Los proveedores que añadas conservan la licencia que
decida su autor; este fork no los redistribuye.

### Ejemplo mínimo que funciona

En [`examples/community-provider/`](examples/community-provider/) hay un
repositorio completo listo para probar. Añade esta URL en **Ajustes →
Proveedores de la comunidad (beta) → Añadir repositorio**:

```
https://raw.githubusercontent.com/ignaciochvzg-boop/Nuvio-Tizen-3.0/tizen3-lean/examples/community-provider/manifest.json
```

`manifest.json` es el contrato de Nuvio (sin campos extra obligatorios):

```json
{
  "name": "Ejemplo Nuvio ES5",
  "version": "1.0.0",
  "scrapers": [
    {
      "id": "ejemplo",
      "name": "Ejemplo",
      "version": "1.0.0",
      "filename": "provider.js",
      "supportedTypes": ["movie", "series"],
      "enabled": true
    }
  ]
}
```

`filename` es relativo a la URL del manifiesto. El código se ejecuta en Chrome
47 y debe exponer
`module.exports.getStreams(tmdbId, mediaType, season, episode)` devolviendo un
array de objetos con `url`. Si está en **ES5 puro** (sin `async/await`,
funciones flecha, `?.`, `??`, plantillas, spread ni clases) corre directamente;
si usa sintaxis moderna se transpila en la TV y se cachea la copia ES5 (más
lento la primera vez, igual de rápido después). Aun así, ES5 puro sigue siendo
lo recomendado: evita depender del transpilador y arranca antes.

`npm run build` emite `app.bundle.js` (el bundle moderno, rebajado a Chrome 47
con Babel) y `app.bundle.legacy.js` (ES5 para motores por debajo de 47); el boot
guard elige el que corresponde antes de arrancar. Los dos van dentro del mismo
WGT.

Validado con repositorios públicos reales (All-in-One, Michat88, MoOnCrOwN,
Yoru y Spidey): sus manifiestos se aceptan sin cambios y una muestra de 58
proveedores se ejecutó o transpiló a Chrome 47 sin errores de compilación
(3 ya eran ES5; 54 se rebajaron en 4–116 ms cada uno, 2,5–60 KB). Los addons
Cinemeta, OpenSubtitles v3 y Torrentio también se leyeron con el adaptador
tolerante (50 catálogos, 500 fuentes y 26 subtítulos en las respuestas de
prueba).

## Instalar con Apps2Samsung (sin Tizen Studio)

[Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung) (licencia MIT) instala apps de Tizen en la TV desde Windows, Linux, macOS, Android o iPhone, sin abrir Tizen Studio. Créditos al proyecto [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung).

1. **Modo Desarrollador en la TV**: actívalo siguiendo la [wiki de Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung/wiki/FAQ#-how-to-enable-developer-mode-on-your-tv) (Developer Mode, IP del PC y reinicio de la TV).
2. **Instala Apps2Samsung en el PC**: descárgalo de [github.com/Apps2Samsung/Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung) (MIT).
3. **Añade este repositorio como fuente**: en Apps2Samsung abre **Settings > Installing > Your sources** y pega `https://github.com/ignaciochvzg-boop/Nuvio-Tizen-3.0`.
4. **Instala**: elige **Nuvio Tizen 3.0** en la lista y pulsa instalar. Apps2Samsung firma el paquete para tu TV; solo te pedirá iniciar sesión con tu cuenta de Samsung la primera vez.
5. **Para actualizar**: cuando haya un release nuevo, repite desde **Installed apps** o **Your sources** (la fuente ya está añadida).

Notas:

- El `.wgt` de las releases va **sin firmar a propósito**: Apps2Samsung (o Tizen Studio) lo firma para tu TV, así no se comparte ningún certificado.
- Este fork usa el **mismo `package id` (`NuvioTV001`)** que el Nuvio oficial, así que instalar uno encima del otro lo reemplaza y conserva sesión, perfiles y claves. Solo puede haber una versión instalada a la vez.
- **No incluye fuentes, addons de streaming ni scrapers preinstalados**: solo los metadatos de Cinemeta y los subtítulos de OpenSubtitles v3 que hereda del proyecto original. Tú añades tus propias fuentes.

## Instalación con Tizen Studio

En la TV se instala en modo desarrollador, firmado con tu propio certificado (mismo proceso que cualquier app WGT de Tizen).

### Requisitos

- PC con **Tizen Studio** (incluye las herramientas `tizen` y `sdb`) — descarga desde `developer.tizen.org`.
- TV en la misma red local que el PC.
- Node.js (para compilar desde el código).

### Pasos

1. **TV — Developer Mode**: instala la app **«Developer Mode»** desde la tienda de la TV, introduce la IP de tu PC, actívalo y **reinicia la TV**.
2. **Conectar**: `sdb connect <IP-DE-LA-TV>`.
3. **Certificado**: en Tizen Studio abre _Certificate Manager_ → _+_ → **Author** (alias y contraseña; anótalos). Es el que permite instalar en modo desarrollador.
4. **Configuración de claves (`local.properties`)** — opcional:

   `local.example.properties` ya trae las credenciales públicas del servicio oficial de Nuvio (`NUVIO_SUPABASE_URL`, `NUVIO_SUPABASE_ANON_KEY` y el `NUVIO_SUPABASE_FALLBACK_URL`), las mismas que distribuye la app oficial en su `.wgt` (`nuvio.env.js`). Por eso el login por QR funciona de fábrica sin configurar nada: el QR conecta con la cuenta de Nuvio del usuario, igual que en la app original.

   Si quieres cambiar claves o añadir integraciones opcionales (TMDB, Trakt, Simkl, Premiumize), copia el ejemplo y edítalo; **no subas nunca `local.properties` al repositorio**:

   ```bash
   cp local.example.properties local.properties
   ```

   El build usa `local.properties` si existe y, si no, `local.example.properties` (avisa con `WARNING: using local.example.properties as fallback`). Si prefieres que falle cuando falten claves:

   ```bash
   NUVIO_REQUIRE_LOCAL_PROPERTIES=1 npm run package:tizen
   ```

5. **Compilar**: en este repositorio:

   ```bash
   npm install
   npm run package:tizen
   ```

   genera el paquete `NuvioTV001_<versión>.wgt` (la versión sale de `package.json`). La versión del paquete es `X.Y.Z.R`: `X.Y.Z` de `package.json` y `R` la revisión de `fork.json` (p. ej. `1.5.2.1`). Apps2Samsung usa ese cuarto componente para detectar revisiones del fork; si necesitas la versión clásica de 3 componentes, añade `-- --no-four-part-version`.

6. **Firmar** (reemplaza `<alias>` por el de tu certificado):

   ```bash
   tizen package -t wgt -s <alias> -o salida -- NuvioTV001_<versión>.wgt
   ```

7. **Instalar** en la TV:

   ```bash
   python scripts/sdb_install.py <IP-DE-LA-TV>
   ```

   (o `sdb install salida/NuvioTV001_<versión>.wgt`).

8. Abre la app en la TV y **inicia sesión escaneando el QR** con tu teléfono (con sesión en Nuvio).

## Actualizar

La app **no se auto-instala**: en Tizen 3.0 una app normal no puede instalar paquetes, y el `.wgt` firmado solo se instala en las TV incluidas en el DUID del certificado con el que se firmó. Por eso la app **avisa cuando sale una versión nueva** y te explica cómo actualizar.

**Camino recomendado: Apps2Samsung** (ver [Instalar con Apps2Samsung](#instalar-con-apps2samsung-sin-tizen-studio)):

1. Cuando haya una versión nueva (p. ej. `v1.5.2-t1`), la TV muestra un aviso con tres opciones: **Cómo actualizar** (abre la guía en un QR para escanear con el teléfono), **Más tarde** y **No avisar de esta versión**.
2. En Apps2Samsung, abre **Installed apps** o **Your sources** (con el repositorio ya añadido) y pulsa instalar/actualizar **Nuvio Tizen 3.0**. Apps2Samsung firma el `.wgt` para tu TV y lo instala **encima**, conservando sesión, perfiles y claves (mismo `package id` y mismo certificado de autor).
3. Si no aparece la versión nueva, refresca la lista de **Your sources** o vuelve a pegar `https://github.com/ignaciochvzg-boop/Nuvio-Tizen-3.0`.

**Alternativa: Tizen Studio**:

1. Descarga el `.wgt` **sin firmar** de la [última release del fork](https://github.com/ignaciochvzg-boop/Nuvio-Tizen-3.0/releases/latest); el release publica también su `.sha256`.
2. Fírmalo con tu propio certificado e instálalo igual que en [Instalación con Tizen Studio](#instalación-con-tizen-studio) (pasos 6 y 7): **mismo `package id` y mismo certificado de autor**, para que la actualización no borre sesión ni claves.

Los releases del fork usan el tag `v<versión>-t<revisión>` (p. ej. `v1.5.2-t1`). La revisión del fork vive en `fork.json` y se inyecta al compilar como `FORK_REVISION`; además, el `.wgt` declara la versión de paquete `X.Y.Z.R` (p. ej. `1.5.2.1`) para que Apps2Samsung detecte una revisión nueva aunque la versión base no cambie. El aviso interno de la app sigue usando los tags `-tN`.

<a id="claves"></a>

## Claves y servicios

**Supabase viene configurado de fábrica**: el login por QR usa el servicio oficial de Nuvio (la cuenta del usuario en Nuvio), no un backend propio de este fork. `local.example.properties` incluye las mismas credenciales públicas que la app oficial distribuye en su `.wgt` (`nuvio.env.js` del release público `NuvioTV-Tizen-1.5.7.wgt`), así que no hace falta crear ningún proyecto de Supabase. Las claves de TMDB, Trakt, Simkl y Premiumize son opcionales y las pones tú. Hay dos vías:

**(a) En la compilación** (para el paquete `.wgt`):

1. `cp local.example.properties local.properties`
2. Rellena los valores opcionales: `TMDB_API_KEY`, `TRAKT_CLIENT_ID`, `TRAKT_CLIENT_SECRET`, `SIMKL_CLIENT_ID`, `PREMIUMIZE_CLIENT_ID`.
3. Compila con `npm run package:tizen`. Con `NUVIO_REQUIRE_LOCAL_PROPERTIES=1` el build **falla** si faltan.

**(b) En la app** — Ajustes → **Claves y servicios**: edita cada clave (el valor se muestra enmascarado) y guarda. Al guardar, la app ofrece **Reiniciar ahora**: los bundles leen las claves al arrancar, así que el cambio aplica con un reinicio. Las claves se guardan en `localStorage`, así que **sobreviven a las actualizaciones** (y entran en la copia de seguridad automática, ver más abajo).

### Dónde obtener cada clave

- **TMDB**: cuenta gratuita en themoviedb.org → [Settings → API](https://www.themoviedb.org/settings/api) → _Request API Key_ (versión v3). Desde la app puedes comprobarla con **Check TMDB key**.
- **Trakt**: crea tu propia aplicación en [trakt.tv/oauth/applications](https://trakt.tv/oauth/applications) y copia el `client id` y el `client secret`.
- **Simkl**: registra una aplicación en el [panel de desarrolladores de Simkl](https://simkl.com/settings/developer/) y copia el `client id`.
- **Premiumize**: el application client id de tu cuenta de Premiumize (sección API).
- **Supabase / login por QR**: no necesitas proyecto ni claves propias. El fork usa el servicio oficial de Nuvio (`https://api.nuvio.tv`, con `https://api-two.nuvioapp.space` como respaldo) con las mismas credenciales públicas de la app oficial, ya incluidas en `local.example.properties`; el QR vincula la cuenta real de Nuvio del usuario (`auth/v1`, `rest/v1/rpc/poll_tv_login_session`, `functions/v1/tv-logins-exchange`).

### Actualizar conserva la sesión y las claves

Instalar un `.wgt` nuevo **encima** (mismo package id y mismo certificado) conserva sesión, perfiles y claves. Además, en el primer arranque tras una actualización la app guarda una copia de las claves críticas y la restaura una sola vez si la sesión apareciera vacía (salvo que hayas cerrado sesión de forma explícita).

## Cambios respecto al proyecto original

- Compilación a dos etapas (esbuild + Babel) con verificador de sintaxis para Chromium 47.
- Bundle dividido en scripts ordenados (Chromium 47 no compila un bundle de 4 MB de una pasada en estos SoC).
- Polyfills para Chromium 47: AbortController, URLSearchParams, IntersectionObserver, ResizeObserver, css-vars-ponyfill.
- Procesado de variables CSS acelerado de 58 s a ~9 s, sin bloquear el hilo principal.
- `Node.isConnected` polyfill (posters del inicio).
- `startFragPrefetch` activado (primer fragmento de vídeo antes).
- Política de compatibilidad: Tizen 2017 / 3.0 / Chromium 47.
- Paquete lean para Tizen 3.0: sin EngineFS/Plugin service, sin QuickJS/WASM/plugin-worker (Chromium 47 no soporta WebAssembly); incluye el servicio local propio de cabeceras de reproducción en loopback (ver [Servicio local de cabeceras](#servicio-local-de-cabeceras-tizen-30)).
- Autor propio en `config.xml`; se conserva el package id (`NuvioTV001`) para que actualizar no borre sesión ni claves.
- Prueba automática del contenido del paquete (`npm run test:tizen-lean`).
- Optimizaciones de rendimiento V1–V6 (métricas, calidad de imagen, snapshot del Inicio, ventana de arranque de 30 elementos, efectos reducidos) descritas en [Optimizaciones de rendimiento](#optimizaciones-de-rendimiento-v1v6).
- Los releases del fork publican el `.wgt` **sin firmar** (más su SHA-256): cada usuario lo firma con su propio certificado, así que el DUID de la TV es el suyo.
- No se preinstalan fuentes, addons de streaming ni scrapers: solo los metadatos de Cinemeta y los subtítulos de OpenSubtitles v3 heredados del proyecto original. El usuario añade sus propias fuentes.
- Ocultación de fuentes no reproducibles (Ajustes → Reproducción → «Ocultar fuentes no reproducibles»): _Básico_ aplica reglas sin red (contenedores `iso/rar/zip/…`, AV1, 4K en paneles sin UHD, sin enlace utilizable) y _Completo_ (por defecto) además verifica cada enlace visible con una petición ligera `Range: bytes=0-1` a la que se aborta la respuesta en cuanto llegan las cabeceras. **Nota:** algunos servicios de debrid contabilizan esa petición como un acceso; usa _Básico_ si tu proveedor la penaliza. Al final de la lista aparece «N fuentes ocultas — Mostrar» para revertir los falsos positivos.

## Limitaciones conocidas

- **Torrents/P2P y plugins JS de QuickJS no existen en Tizen 3.0**: el paquete lean no incluye los servicios EngineFS/Plugin ni QuickJS/WASM (Chromium 47 no soporta WebAssembly). Como alternativa experimental existe [Proveedores de la comunidad (beta)](#proveedores-de-la-comunidad-beta), desactivado por defecto y sin repositorios incluidos; además, esa misma capa nativa ejecuta los scrapers que ya tengas añadidos en tu cuenta (sin duplicarlos ni activarlos por defecto) y transpila a ES5 los que usen sintaxis moderna.
- **Plugins/scrapers de Nuvio (ejecución QuickJS en la TV)**: se investigó ejecutar el runtime de plugins de Nuvio (QuickJS) dentro de la TV con un prototipo aislado. La carga del runtime y la memoria fueron aceptables, pero el tiempo de scraping (CPU) resultó demasiado alto para un uso práctico en Tizen 3.0 (~40–45 s de scrape y ~55–60 s hasta el primer resultado; medición de un solo prototipo, no exhaustiva). Por eso el runtime QuickJS sigue desactivado; la vía ES5 de la sección anterior es la única disponible. Los addons HTTP (Stremio) sí funcionan con normalidad.
- **Debrid sin probar**: Real-Debrid y similares no se han probado en este equipo; no se afirma ni que funcionen ni que fallen.
- **`crypto-js` está deprecado**: se mantiene por compatibilidad con Chromium 47, donde WebCrypto completo no está garantizado.
- **No se auto-actualiza**: en Tizen 3.0 una app normal no puede instalar paquetes (la app avisa y explica cómo actualizar, ver [Actualizar](#actualizar)); además, el `.wgt` firmado solo se instala en las TV incluidas en el DUID del certificado con el que se firmó.

## Licencia y atribución

- **GPL-3.0** (ver [LICENSE](LICENSE)) — igual que el proyecto original.
- Fork no oficial de [NuvioMedia/NuvioTVSmart](https://github.com/NuvioMedia/NuvioTVSmart); el crédito es suyo. Sin relación con NuvioMedia ni con Samsung.
- El README original del upstream está en el [repositorio oficial](https://github.com/NuvioMedia/NuvioTVSmart#readme).

## Apoya este proyecto

Si este fork te resultó útil y quieres apoyar su mantenimiento (pruebas en TVs, correcciones, guías), puedes hacer una donación con PayPal:

- **[Donar con PayPal](https://www.paypal.com/qrcodes/p2pqrc/BVBMZXPVDZLUQ)**
- O escanea este código QR con tu celular:

<img src="docs/paypal-qr.svg" alt="Código QR de donación con PayPal" width="160">

> Las donaciones van a la persona que mantiene este fork, **no a NuvioMedia** (el proyecto original). Agradecido igualmente si solo usas el proyecto sin donar.
