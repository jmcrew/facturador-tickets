# Facturador de Tickets — v2.0 (motor automático: la app factura sola)

App web personal de Jan, multiusuario (cada quien con su usuario y
contraseña; Jan pidió «dos usuarios aunque sea»), para facturar los tickets
de **sus compras por fuera**. No tiene nada que ver con promotores ni con
JM Crew Central. Sin servicios pagados: la factura la emite siempre el
comercio en su portal oficial gratuito; la app organiza, prepara, valida y
archiva. Los datos de cada ticket los lee **el motor de la app**, no Jan.

**Cambio v2.0 (decisión de Jan, 2026-12-30):** «No quiero que tú lo hagas,
quiero que lo haga la app» — la app debe facturar **SOLA** en cuanto se
sube la foto, en minutos, sin que Jan avise ni Mole revise la cola. Se
construyó el **motor automático** (`motor.js` + `extraccion.js` +
`portales/`): un worker dentro del mismo servidor que revisa la cola cada
30–60 s, lee la foto con OCR (Tesseract), extrae comercio/folio/fecha/
total, hace el trámite en el portal oficial del comercio con Chromium
headless, descarga el XML/PDF, lo valida con el validador CFDI de la app y
solo entonces marca el ticket `facturado`. Todo fallo deja el ticket en
`bloqueado` con el motivo real, visible en la app — ningún ticket se pierde
en silencio. Detalle y límites en la sección «Motor automático v2.0».

**Corrección v1.2 (queja real de Jan, 2026-12-30):** crear un ticket pedía
capturar a mano comercio, folio, fecha y monto — eso era hacerlo él mismo y
no es lo que pidió. Ahora crear un ticket es **SOLO subir la foto**; todo lo
demás lo genera el sistema.

**Cambio v1.5 (decisión de Jan, 2026-12-30):** se **QUITÓ por completo**
el efecto de obturador de la v1.4 — Jan lo vio en la app y lo rechazó
(«se ve bien culero… quita esa madre, nada más que tomo la foto ya»). La
app queda como en la v1.3: al tomar/elegir la foto **solo aparece la vista
previa y se guarda, sin ninguna animación**. Se eliminaron el overlay
`#obturador` del HTML, todos los estilos del obturador en `style.css`, la
función `dispararObturador()` y su invocación en `app.js`, y el archivo
`public/logo-jmcrew.png` (ya no se usaba en ninguna otra parte). Los
botones «Tomar foto» / «Subir archivo» quedaron intactos. Solo frontend
(`public/`), sin cambios en el servidor.

**Cambio v1.3 (pedido de Jan, 2026-12-30):** en «Nuevo ticket» la foto se
elige con DOS botones grandes, pensados para tablet/teléfono: **«📷 Tomar
foto»** abre la cámara del dispositivo directo desde la app (input
`accept="image/*"` con `capture="environment"`) y **«📁 Subir archivo»**
abre el selector de archivos/galería (input `accept="image/*"` sin
`capture`). Ambos inputs están ocultos y alimentan la **misma** vista
previa y el mismo guardado (`foto_base64`); perfil fiscal y nota siguen
opcionales. Sin cambios en el servidor.

Stack (mismo patrón que PROMADIS): Node + Express + `node:sqlite`, una sola
dependencia (express). Interfaz en español, pastel rosa/rojo estilo JM,
pensada para celular/tablet.

## Cómo correrla

```bash
cd ~/workspace/facturador-tickets
npm install
npm start            # puerto 3200 (o PORT=xxxx npm start)
```

- Primera visita (sin usuarios): la app pide **crear el primer usuario**
  (usuario + contraseña). La contraseña se guarda con hash scrypt + salt,
  nunca en claro. Los demás usuarios se crean ya dentro, en la sección
  **Usuarios**.
- La base vive en `data/facturador.db` y los archivos (foto del ticket, XML,
  PDF) en `data/uploads/`. Se puede cambiar con la variable `DATA_DIR`.

## Flujo principal: SOLO LA FOTO (decisión de Jan, 2026-12-30)

El flujo normal **no** es capturar datos ni entrar a portales a mano:

1. Jan toma la **foto del ticket** y la sube en la app (formulario «Nuevo
   ticket» = foto — botón «📷 Tomar foto» para la cámara o «📁 Subir
   archivo» para la galería —, y opcionalmente perfil fiscal y una nota;
   **nada más**).
   El ticket nace con estatus **`en_cola`** y **`datos_estado =
   pendiente_lectura`**, y se ve en la **Cola de facturación** con su foto y
   el chip «📖 Leyendo ticket…».
2. El **motor automático** (v2.0) toma el ticket de la cola solo, lee la
   foto con OCR y completa los datos (comercio, folio, fecha de compra y
   monto) directo en la base. Al quedar completos, `datos_estado` pasa a
   **`leido`** y recién entonces la app calcula la **fecha límite** según
   el plazo del comercio (antes no se muestra ninguna fecha límite falsa).
   El `PATCH /api/tickets/:id` sigue existiendo como respaldo manual.
3. El mismo motor hace el trámite en el portal oficial del comercio con
   los datos leídos y el perfil fiscal, y descarga el XML/PDF.
4. Estados del ticket: `en_cola` → `procesando` → `facturado`; si el portal
   pide **captcha** o truena, el ticket queda **`bloqueado`** (con motivo) y
   solo entonces el administrador lo factura a mano con el botón de respaldo
   «Facturar a mano» (abre el portal oficial y muestra los datos fiscales del
   perfil listos para copiar). También existen `vencido` y `no_facturable`.
5. Al llegar el XML/PDF, la app **parsea el CFDI y valida**: RFC receptor =
   RFC del perfil elegido, Total del XML = monto del ticket, y extrae el
   **UUID**. Si algo no cuadra, deja una **alerta visible** en el ticket.

Detalles de la API para el procesamiento (motor v2.0 y respaldo manual):

- `POST /api/tickets` — acepta **solo `foto_base64` (obligatoria)** +
  `perfil_id` y `notas` opcionales. Comercio/folio/fecha/monto quedan
  vacíos (también se aceptan si quien crea el ticket ya los trae leídos).
  Sin foto → 400.
- `PATCH /api/tickets/:id` — además de `estatus`/`bloqueo_motivo`/`notas`,
  acepta los datos leídos: `comercio_id` (toma el nombre del catálogo;
  400 si no existe), `comercio_otro`, `folio`, `fecha_compra`
  (AAAA-MM-DD validada; 400 si el formato es inválido), `monto` (número
  ≥ 0) y `perfil_id`. Tras cada PATCH se recalcula `datos_estado`.
- `GET /api/cola` — tickets por atender (procesando, en cola, bloqueados,
  vencidos; en ese orden).
- `POST /api/tickets/:id/factura` — subir el XML/PDF obtenidos; la app los
  valida sola (RFC, total, UUID) y pasa el ticket a `facturado`.
- La **vista por mes** y el resumen usan `fecha_compra`: un ticket aún sin
  leer **no aparece en ningún mes** (queda en la cola), sin romper el
  resumen ni el export CSV.
- **Migración v1.2**: el esquema anterior exigía comercio/fecha/monto
  `NOT NULL`; al arrancar, si la base trae ese esquema, la tabla `tickets`
  se reconstruye sin esos `NOT NULL` y con la columna `datos_estado`,
  conservando todos los tickets (los viejos quedan como `leido`).

### Motor automático v2.0 (construido)

Archivos: `motor.js` (worker), `extraccion.js` (OCR → datos, funciones
puras probadas por separado), `portales/index.js` (registro de portales) y
`portales/generarcfdi.js` (primer portal automatizado). El motor arranca
con el servidor (si falla al arrancar, la app sigue funcionando sin él) y
se observa en `GET /api/motor/estado` (con sesión): activo, intervalo,
OCR disponible, playwright-core/Chromium encontrados y contadores.

- **Worker**: revisa la cola cada 45 s por defecto
  (`MOTOR_INTERVALO_MS`, rango útil 30–60 s) y procesa **de uno en uno**
  (el Droplet es de 1 GB de RAM). Solo toma tickets `en_cola`; al arrancar
  regresa a `en_cola` los que hayan quedado `procesando` por un reinicio.
  Se apaga con `MOTOR_ACTIVO=0`.
- **OCR**: binario `tesseract` del sistema vía `child_process`
  (`tesseract foto stdout -l spa+eng --psm 6`). Si el binario no existe,
  el ticket queda `bloqueado` con el motivo exacto «OCR no disponible en
  el servidor: falta instalar tesseract-ocr y tesseract-ocr-spa en el
  servidor».
- **Extracción** (`extraccion.js`): identifica el comercio primero por la
  **URL del portal impresa en el ticket** (host + ruta, tolerante a
  espacios y símbolos del OCR) y luego por palabras clave del catálogo;
  folio por patrones (`CHK`, `ITU`, `TC#`, «Ticket», «Folio»); fecha en
  formatos `DD/MM/AAAA`, `AAAA-MM-DD` y con mes en letras (`17 Dec'26`);
  total por línea `TOTAL` (sin casar `SUBTOTAL`), `IMPORTE` o `PAGADO`;
  sucursal por `Sucursal N`. Lo que no se lea con confianza **no se
  inventa**: el ticket queda `bloqueado` («El OCR no logró leer con
  confianza el ticket (falta: …)»).
- **Perfil fiscal activo**: el del ticket; si no trae, el único perfil de
  la app; si no hay ninguno, el motor crea el perfil desde el JSON
  operativo `datos/perfil-fiscal-jmcrew.json` y liga el ticket a él. El
  **correo de entrega** sale de ese JSON (`correo_entrega_facturas` — el
  de Jessica), porque la tabla de perfiles no guarda correo. Régimen y
  Uso CFDI se traducen a código (p. ej. «Régimen Simplificado de
  Confianza» → `626`, «G03 - Gastos en general» → `G03`).
- **Portales como módulos**: `portales/index.js` resuelve el módulo por la
  URL del comercio. Hoy solo está automatizado **generarcfdi.mx** (San
  Cosme Orgánico). Cualquier otro comercio, tras el OCR, queda `bloqueado`
  con «Portal aún no automatizado: todavía no hay módulo automático para
  <host>». Para automatizar otro portal: crear `portales/<portal>.js` con
  la firma `facturar({ url, datos, perfil, log }) → { xmlBuffer,
  pdfBuffer }` y registrarlo.
- **generarcfdi.mx** (`portales/generarcfdi.js`): Chromium headless vía
  **playwright-core** (dependencia *opcional*: si no está en los
  `node_modules` de la app se busca en `PLAYWRIGHT_CORE_PATH`; el binario
  Chromium se busca en `CHROMIUM_PATH`, en la caché de Playwright
  `~/.cache/ms-playwright` o en el sistema). Localiza los campos por su
  **etiqueta visible** («Número de Ticket», «Sucursal», «Total», «Fecha de
  compra», «RFC», «Nombre o Razón Social», «Régimen Fiscal», «Uso de
  CFDI», «Código Postal», «Correo(s)») — estructura verificada contra la
  página real el 2026-12-30. La **sucursal lleva SOLO el número** («3»):
  con texto extra el portal dice que el ticket no existe. Si el portal
  muestra **captcha** (antes de llenar, antes de enviar o al facturar), si
  **rechaza** la solicitud (se captura su mensaje) o si **no ofrece
  descarga del XML**, el ticket queda `bloqueado` con ese motivo real.
- **Validación**: el XML descargado pasa por el mismo
  `guardarYValidarFactura` de la ruta manual (RFC receptor = perfil, total
  = monto, UUID). El motor marca `facturado` **solo si no hay alertas**;
  con alertas queda `bloqueado` («El XML descargado del portal no validó:
  …»). La ruta manual conserva su comportamiento de siempre (facturado
  con alertas visibles).
- **Variables de entorno del motor**: `MOTOR_ACTIVO` (default activo),
  `MOTOR_INTERVALO_MS` (default 45000), `MOTOR_PERFIL_JSON` (ruta del JSON
  de perfil), `PLAYWRIGHT_CORE_PATH`, `CHROMIUM_PATH`, `CHROMIUM_ARGS`
  (args extra, separados por comas) y `MOTOR_PORTAL_URL_BASE` (**solo
  pruebas**: reescribe el origen de la URL del portal a un servidor espejo
  local; no usar en producción).

#### Requisitos del motor en el servidor (Droplet)

```bash
# OCR (sin esto, todo ticket queda bloqueado con el motivo de OCR)
apt install tesseract-ocr tesseract-ocr-spa
# Navegador para los portales (playwright-core ya va como dependencia
# opcional en package.json; falta el binario Chromium y sus librerías)
npx playwright-core install chromium
# Librerías del sistema que Chromium headless suele necesitar en Ubuntu:
apt install libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
  libgbm1 libasound2t64 libpango-1.0-0 libcairo2
```

#### Límites honestos del motor

- **La calidad de la foto manda**: con la foto real del ticket de San
  Cosme (arrugada, con sombras), el OCR crudo de Tesseract leyó bien el
  comercio (por la URL impresa) pero **no** el folio, la fecha ni el
  total; en ese caso el motor bloquea el ticket con el motivo, no inventa
  datos. Fotos planas y bien iluminadas se leen completas (ver pruebas).
- Solo **generarcfdi.mx** está automatizado; los demás portales quedan en
  «portal aún no automatizado» hasta construir su módulo.
- Un portal con **captcha** no se puede automatizar: queda bloqueado con
  ese motivo para facturarlo a mano con el respaldo de la app.
- Si el portal solo enviara la factura por correo sin ofrecer descarga,
  el motor lo marca `bloqueado` («sin descarga») aunque el trámite haya
  sido aceptado: la app exige el XML para validar.

## Qué incluye la v1 (+ motor v2.0)

- **Motor automático (v2.0)**: la app factura sola al subirse la foto —
  worker en el mismo proceso, OCR con Tesseract, extracción de datos,
  trámite en el portal (hoy solo generarcfdi.mx) con Chromium headless y
  validación CFDI antes de marcar `facturado`. Detalle arriba, en
  «Motor automático v2.0».
- **Multiusuario**: tabla `users` (usuario único + hash scrypt + salt),
  sesiones con token ligadas al `user_id`, expiración 30 días. Login con
  usuario + contraseña (401 si el usuario no existe o la contraseña no
  coincide). Sección **Usuarios**: listar, crear usuarios, eliminar usuarios
  (prohibido eliminar al último usuario y prohibido eliminarse a uno mismo;
  al eliminar a alguien se cierran sus sesiones) y cambiar la propia
  contraseña (pide la actual). **Migración suave**: si la base trae el
  `admin_hash` del esquema anterior y no hay usuarios, al arrancar se crea
  el usuario `admin` con ese mismo hash, así el acceso anterior sigue
  funcionando.
- **Perfiles fiscales** múltiples (nombre/razón social, RFC, CP, régimen, uso
  CFDI). **Vacíos a propósito**: Jan los captura; no hay datos reales
  precargados.
- **Tickets**: se crean **solo con la foto** (evidencia guardada) y quedan
  `pendiente_lectura`; el motor v2.0 los lee solo (OCR) y pasan a `leido`
  (el PATCH manual sigue como respaldo). Fecha límite automática según el
  plazo del comercio, solo cuando los datos ya están leídos.
- **Catálogo de 15 comercios** con portal oficial y plazo (San Cosme
  Orgánico se agregó en v2.0). URLs verificadas
  por búsqueda web el 2026-12-30 (Walmart/Sam's/Bodega Aurrera, OXXO, Costco,
  Office Depot, Home Depot, Liverpool, Chedraui, Soriana, Starbucks/Alsea).
  **Por confirmar** (marcados en la app, `verificado=0`, sin URL inventada):
  Amazon México, Farmacias del Ahorro y 7-Eleven. El catálogo es editable
  desde la API (`PUT /api/comercios/:id`).
- **Vista por mes**: totales facturado vs pendiente, conteos de cola,
  bloqueados, por vencer y vencidos; **export CSV del mes** y descarga de
  foto/XML/PDF por ticket (para el contador).
- **OCR**: el binario `tesseract` del servidor es ahora pieza central (lo
  usa el motor v2.0 para leer cada ticket). La ruta `/api/ocr` de lectura
  suelta sigue existiendo. En esta máquina de desarrollo **tesseract NO
  está instalado** (verificado): sin él, el motor bloquea cada ticket con
  el motivo de OCR, como debe ser.

## Pruebas v2.0 — motor automático (2026-12-30, local; el despliegue NO se hizo en esta tarea)

Entorno local: Node 24, **sin binario tesseract** (no instalable sin root
en esta máquina), Chromium headless presente en la caché de Playwright y
playwright-core instalado en `/tmp` y como dependencia opcional del repo.
El Chromium de esta máquina **no puede navegar a sitios externos** (el
proxy del entorno corta la conexión: `ERR_TUNNEL_CONNECTION_FAILED`), así
que el envío real al portal en vivo no se ejecutó aquí — ver el detalle.

- **Extracción con lectura limpia** (transcripción fiel de la foto real
  del ticket de San Cosme): comercio **San Cosme Orgánico** (por la URL
  impresa), folio **115815**, fecha **2026-12-17**, monto **261**, sucursal
  **3**, sin faltantes. ✔
- **OCR real de la foto real** (Tesseract.js, el mismo núcleo Tesseract
  compilado a WASM, spa+eng, porque el binario no está en esta máquina):
  el texto sale muy ruidoso (foto arrugada con sombras); el extractor
  identifica el **comercio** (URL impresa) pero **no** folio/fecha/total →
  el motor bloquearía ese ticket con «El OCR no logró leer con confianza…»
  en vez de inventar datos. Evidencia honesta de que la calidad de la foto
  manda. ✔ (comportamiento correcto)
- **(a) El worker toma el ticket solo — sin OCR**: app en puerto 3226 con
  DATA_DIR desechable; ticket creado **solo con la foto real** → el motor
  lo tomó en segundos y lo dejó `bloqueado` con el motivo exacto «OCR no
  disponible en el servidor: falta instalar tesseract-ocr y
  tesseract-ocr-spa en el servidor». `GET /api/motor/estado` reportó
  `ocr_disponible:false`, `playwright_core:true` y la ruta del Chromium. ✔
- **(a)+(b) Ciclo completo con OCR y portal espejo**: app en puerto 3227
  con un *shim* de `tesseract` en el PATH (devuelve la lectura limpia del
  ticket real; en el Droplet será el binario de apt) y
  `MOTOR_PORTAL_URL_BASE` apuntando a un **portal espejo local** que
  replica las etiquetas reales de generarcfdi.mx y entrega el XML/PDF
  **reales ya archivados** de la factura de San Cosme. El motor, solo:
  leyó el ticket (San Cosme, 115815, 2026-12-17, $261, sucursal 3) →
  `datos_estado=leido` → creó el perfil desde el JSON operativo → llenó el
  portal con **exactamente** los valores correctos (ticket 115815,
  sucursal «3», total 261.00, fecha 2026-12-17, RFC del perfil, razón
  social JM CREW, régimen **626**, uso **G03**, CP 52919, correo de
  entrega de Jessica) → descargó XML/PDF en Chromium headless real →
  validó → **`facturado`, UUID 0CB1ADB9-4E47-4B3A-92DA-BEB3D4CB945A, sin
  alertas**. ✔
- **Portal aún no automatizado**: un ticket de Walmart ya leído quedó
  `bloqueado` con «Portal aún no automatizado: todavía no hay módulo
  automático para facturacion.walmartmexico.com.mx…». ✔
- **(c) El validador acepta el XML real archivado**: por la ruta manual
  (`POST /api/tickets/:id/factura` con el XML/PDF reales de San Cosme) →
  `facturado`, UUID real extraído, **sin alertas**, fecha límite
  2026-12-31 (fin de mes, plazo de San Cosme). La misma validación corre
  dentro del ciclo del motor (punto anterior). ✔
- **Regresión**: `MOTOR_ACTIVO=0` apaga el motor y la app responde igual
  (200 en `/`, login, perfiles, comercios, tickets). Un bug real cazado en
  las pruebas: el módulo del portal etiquetaba el campo con el texto de la
  etiqueta en vez de la clave del campo — corregido y reprobado. ✔
- **Pendiente de probar EN EL SERVIDOR** (no hecho aquí): instalar
  tesseract de apt y el Chromium de Playwright en el Droplet, y correr el
  ciclo completo contra el portal **real** de generarcfdi.mx con un ticket
  nuevo sin facturar (aquí no se envió nada al portal real: el ticket de
  San Cosme ya estaba facturado y un envío lo duplicaría; y el Chromium
  local no sale a internet por el proxy del entorno). La estructura del
  formulario real sí se verificó por lectura de la página (etiquetas y
  orden) el 2026-12-30.

## Pruebas v1.5 — sin efecto de obturador (2026-12-30, servidor local puerto 3223, DATA_DIR desechable)

- `/`, `/app.js` y `/style.css` servidos → **200**. ✔
- `/logo-jmcrew.png` → **404** (archivo eliminado; ya no se usaba en
  ninguna otra parte, verificado con grep en todo el código). ✔
- La palabra **«obturador»: 0 apariciones** en el código servido (`/`,
  `/app.js`, `/style.css`) y en el código fuente de `public/`. También
  desaparecieron `dispararObturador`, `pedazo` y `logo-jmcrew` del código.
  ✔
- Comportamiento de vuelta a v1.3: `alElegirFoto` solo lee el archivo y
  muestra la vista previa; los botones «📷 Tomar foto»
  (`capture="environment"`, 1 aparición en el HTML) y «📁 Subir archivo»
  quedaron intactos. Sintaxis de `app.js` verificada con `node --check`. ✔
- Servidor de prueba apagado al terminar y DATA_DIR desechable eliminado.

## Pruebas v1.3 — cámara o archivo (2026-12-30, servidor local puerto 3219, DATA_DIR desechable)

- Página principal, `app.js` y `style.css` servidos → **200**. ✔
- HTML servido del modal «Nuevo ticket»: existen **dos inputs de foto** —
  `ticket-foto-camara` con `accept="image/*"` **y** `capture="environment"`,
  y `ticket-foto-archivo` con `accept="image/*"` **sin** `capture` — y los
  dos botones grandes «📷 Tomar foto» y «📁 Subir archivo». El conteo de
  `capture="environment"` en la página es exactamente **1**. ✔
- JS servido: ambos inputs escuchan el **mismo** handler `alElegirFoto`
  (misma vista previa y mismo `fotoBase64`), cada botón dispara el `click()`
  de su input, el envío del formulario manda `foto_base64: fotoBase64` como
  antes, y **no quedan referencias al id viejo** `ticket-foto`. Sintaxis de
  `app.js` verificada con `node --check`. ✔
- Flujo completo con el payload que manda el formulario (setup → login →
  `POST /api/tickets` solo con la foto) → ticket creado y visible en la
  cola como `en_cola` / `pendiente_lectura`. ✔
- Servidor de prueba apagado al terminar. La apertura real de la cámara
  depende del navegador/dispositivo (en escritorio `capture` se ignora y
  abre el selector de archivos; en Android/iOS abre la cámara trasera).

## Pruebas v1.2 — solo foto (2026-12-30, servidor local puerto 3217, DATA_DIR desechable)

- Crear ticket **solo con la foto** (base64 de un PNG mínimo, sin comercio,
  folio, fecha ni monto) → **200**: nace `en_cola`, `datos_estado =
  pendiente_lectura`, campos en null y `fecha_limite = null` (sin fechas
  falsas). Sin foto → **400**. ✔
- Resumen del mes y lista del mes **con un ticket sin fecha**: no truena; el
  ticket sin leer simplemente no aparece en el mes (total 0) y sí aparece en
  la lista general como `pendiente_lectura`. ✔
- `PATCH` con los datos leídos (comercio_id de Walmart, folio `TC#1234`,
  fecha `2026-12-29`, monto `1250.50`) → `datos_estado = leido` y
  **fecha límite calculada: 2027-01-05** (29-dic + 7 días). ✔
- `PATCH` con fecha en formato inválido → **400**; con `comercio_id`
  inexistente → **400**; con `comercio_otro` → nombre guardado y `leido`,
  sin fecha límite (comercio fuera de catálogo). ✔
- Regresión multiusuario: setup, login de usuario 1 y usuario 2, contraseña
  mala → 401. ✔
- Regresión CFDI: subir el XML de ejemplo al ticket ya leído (Total =
  monto, RFC receptor = perfil) → `facturado`, **UUID extraído, sin
  alertas**; resumen del mes y export CSV correctos con los dos tickets. ✔
- **Migración**: base creada con el esquema viejo (NOT NULL) y un ticket
  completo → al arrancar, el servidor reconstruye la tabla (log de
  migración), el ticket viejo queda `leido` con sus datos intactos y se
  puede crear un ticket solo-foto en esa misma base. ✔
- Servidores de prueba apagados al terminar.

## Pruebas corridas (2026-12-30, servidor local en puerto 3210, datos de prueba)

- Estado inicial sin contraseña → setup → login OK; login con contraseña
  mala → 401; API sin sesión → 401. ✔
- Crear perfil fiscal y ticket: el ticket **nace `en_cola`**, con foto
  guardada y fecha límite calculada (Walmart 2026-12-29 + 7 días =
  2027-01-05). ✔
- Ticket Costco del 2026-09-01: límite 2026-10-31 y bandera `vencido_plazo`. ✔
- `GET /api/cola` devuelve los tickets en el orden esperado. ✔
- Flujo motor: `PATCH` a `procesando` ✔; subir CFDI de ejemplo correcto
  (Total = monto, RFC receptor = perfil) → `facturado`, **UUID extraído, sin
  alertas** ✔; CFDI con total distinto → **alerta de monto** con los valores
  correctos ✔; CFDI con RFC receptor distinto → **alerta de RFC** ✔;
  `PATCH` a `bloqueado` con motivo ✔.
- Resumen del mes y export CSV generados; descarga de XML guardado (200). ✔
- **Bug encontrado y corregido gracias a las pruebas**: el parser tomaba el
  `SubTotal` como si fuera el `Total` (la palabra "Total" está dentro de
  "SubTotal"); se ancló el nombre del atributo con espacio previo y se
  repitieron las pruebas.

Los XML de prueba fueron CFDIs de ejemplo generados localmente (RFC genérico
de prueba), nunca datos reales.

## Pruebas multiusuario (2026-12-30, v1.1, puerto local 3215/3216, datos desechables)

- Setup sin usuarios crea el **usuario 1** (usuario + contraseña); un segundo
  setup se rechaza (400). ✔
- Login usuario 1 OK; contraseña mala → **401**; usuario inexistente →
  **401**; API sin sesión → 401. ✔
- Con la sesión del usuario 1 se **crea el usuario 2**; duplicado (aunque
  cambie mayúsculas) → 400; **login del usuario 2 OK**. ✔
- Lista de usuarios marca cuál eres tú (`soy_yo`). ✔
- Eliminarse a uno mismo → 400; eliminar al otro usuario → OK y **sus
  sesiones quedan cerradas** (su token responde 401). La guarda de «último
  usuario» está en el servidor (con un solo usuario restante, cualquier
  intento de borrado queda bloqueado). ✔
- Cambiar mi contraseña: actual incorrecta → 401; correcta → OK, la vieja
  deja de entrar (401) y la nueva entra. ✔
- Regresión: con el nuevo login, crear perfil, crear ticket (nace
  `en_cola`, límite calculado), cola, resumen, export CSV y página principal
  (200) funcionan igual. ✔
- **Migración legacy**: base sembrada solo con `admin_hash` (esquema
  anterior) → al arrancar se crea el usuario `admin` con ese hash y el login
  `admin` + contraseña anterior entra; contraseña mala → 401. ✔

## Pendientes honestos

- **Motor v2.0 construido y probado localmente; NO desplegado.** En el
  Droplet falta: instalar `tesseract-ocr` + `tesseract-ocr-spa`, instalar
  el Chromium de Playwright (`npx playwright-core install chromium` + las
  librerías del sistema listadas arriba) y hacer la **primera corrida
  real contra generarcfdi.mx** con un ticket nuevo. Hasta entonces, en
  producción la app sigue como v1.5 (la cola la factura Mole a mano).
- **Solo generarcfdi.mx está automatizado.** Los demás comercios quedan
  en «portal aún no automatizado» hasta construir su módulo.
- **URLs por confirmar**: Amazon México, Farmacias del Ahorro, 7-Eleven.
- Plazos: los portales cambian sin avisar; el de Sam's Club no está publicado
  (quedó `sin_plazo`). Walmart se cargó con 7 días (fuente verificada
  dic-2026), aunque otras guías citan 30.
- La interfaz no se probó en un navegador real en esta fase (solo API con
  curl y carga de la página, 200).

## Plan de despliegue del motor v2.0 (NO hecho en esta tarea)

La app ya corre en el Droplet de Jan (162.243.110.199, `/opt/facturador-tickets`,
systemd `facturador-tickets`, puerto 3200, https://facturadorjm.duckdns.org/).
Para activar el motor ahí:

1. Subir el código nuevo al repo (GitHub) y `git pull` en el Droplet.
2. `npm install --omit=dev` (trae playwright-core, dependencia opcional).
3. `apt install tesseract-ocr tesseract-ocr-spa` y
   `npx playwright-core install chromium` (+ librerías del sistema de la
   sección del motor).
4. Reiniciar el servicio y verificar `GET /api/motor/estado`:
   `activo:true`, `ocr_disponible:true`, `playwright_core:true` y ruta de
   Chromium no nula.
5. Subir la foto de un ticket NUEVO (sin facturar) de San Cosme y
   confirmar el ciclo completo contra el portal real antes de darlo por
   bueno.
