# Facturador de Tickets — v1.4 (obturador con el logo JM Crew en 4 pedazos)

App web personal de Jan, multiusuario (cada quien con su usuario y
contraseña; Jan pidió «dos usuarios aunque sea»), para facturar los tickets
de **sus compras por fuera**. No tiene nada que ver con promotores ni con
JM Crew Central. Sin servicios pagados: la factura la emite siempre el
comercio en su portal oficial gratuito; la app organiza, prepara, valida y
archiva. Los datos de cada ticket los lee **Mole**, no Jan.

**Corrección v1.2 (queja real de Jan, 2026-12-30):** crear un ticket pedía
capturar a mano comercio, folio, fecha y monto — eso era hacerlo él mismo y
no es lo que pidió. Ahora crear un ticket es **SOLO subir la foto**; todo lo
demás lo genera el sistema.

**Cambio v1.4 (pedido y corrección final de Jan, 2026-12-30):** al
tomar/elegir la foto de un ticket, la app muestra un **obturador hecho con
el logo oficial de JM Crew partido en 4 pedazos** (`public/logo-jmcrew.png`,
copia exacta del asset oficial `jmcrew-logo-transparente.png`, sin
redibujar). Los 4 cuadrantes del logo (cada uno un div con el logo de fondo
recortado a su cuadrante: `background-size: 200% 200%` +
`background-position` por esquina) entran desde fuera como las hojas del
obturador cerrándose, **se juntan al centro y FORMAN el logo completo**;
pausa breve con el logo formado; luego los pedazos se separan como
obturador que se abre y el logo desaparece. **SIN flash** (Jan lo quitó
expresamente). Duración total **1 s**, overlay con `pointer-events: none`
(no bloquea: la lectura de la foto y la vista previa siguen en paralelo),
se dispara en el handler compartido `alElegirFoto` y respeta
`prefers-reduced-motion` (con esa preferencia activa el efecto no se
muestra). Solo frontend (`public/`), sin cambios en el servidor.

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
2. **Mole lee la foto** y completa los datos del ticket (comercio, folio,
   fecha de compra y monto) vía `PATCH /api/tickets/:id`. Al quedar
   completos, `datos_estado` pasa a **`leido`** y recién entonces la app
   calcula la **fecha límite** según el plazo del comercio (antes no se
   muestra ninguna fecha límite falsa).
3. El **motor automático** toma la cola y hace el trámite en el portal
   oficial de cada comercio con los datos leídos y el perfil fiscal.
4. Estados del ticket: `en_cola` → `procesando` → `facturado`; si el portal
   pide **captcha** o truena, el ticket queda **`bloqueado`** (con motivo) y
   solo entonces el administrador lo factura a mano con el botón de respaldo
   «Facturar a mano» (abre el portal oficial y muestra los datos fiscales del
   perfil listos para copiar). También existen `vencido` y `no_facturable`.
5. Al llegar el XML/PDF, la app **parsea el CFDI y valida**: RFC receptor =
   RFC del perfil elegido, Total del XML = monto del ticket, y extrae el
   **UUID**. Si algo no cuadra, deja una **alerta visible** en el ticket.

Detalles de la API para el procesador (Mole):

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

### Diseño del motor automático (pendiente de construir, fase 2)

- Proceso operado por Mole con navegador, en sesiones programadas.
- Por cada ticket: lee la foto, completa los datos con `PATCH`, abre el
  portal oficial del comercio (catálogo de la app), captura los datos del
  ticket y los datos fiscales del perfil, y descarga o recibe el XML y el
  PDF.
- Los portales con captcha, los que exigen cuenta (p. ej. Soriana) o los que
  fallen dejan el ticket en `bloqueado` para intervención manual; el motor no
  insiste en bucle.
- Respeta los plazos: la cola se ordena también por fecha de compra y la app
  calcula la fecha límite de cada comercio (aviso «por vencer» ≤ 3 días).

## Qué incluye la v1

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
  `pendiente_lectura`; Mole completa comercio, folio, fecha de compra y
  monto vía PATCH y pasan a `leido`. Fecha límite automática según el plazo
  del comercio, solo cuando los datos ya están leídos.
- **Catálogo de 14 comercios** con portal oficial y plazo. URLs verificadas
  por búsqueda web el 2026-12-30 (Walmart/Sam's/Bodega Aurrera, OXXO, Costco,
  Office Depot, Home Depot, Liverpool, Chedraui, Soriana, Starbucks/Alsea).
  **Por confirmar** (marcados en la app, `verificado=0`, sin URL inventada):
  Amazon México, Farmacias del Ahorro y 7-Eleven. El catálogo es editable
  desde la API (`PUT /api/comercios/:id`).
- **Vista por mes**: totales facturado vs pendiente, conteos de cola,
  bloqueados, por vencer y vencidos; **export CSV del mes** y descarga de
  foto/XML/PDF por ticket (para el contador).
- **OCR opcional**: si el binario `tesseract` está instalado en el servidor,
  la app puede intentar leer monto y fecha de la foto (`/api/ocr`); si no
  está, responde `disponible:false` sin romper nada. Ya no se usa para
  prellenar formularios (el formulario ya no captura datos): la lectura de
  los tickets la hace Mole. En esta máquina **tesseract NO está
  instalado** (verificado).

## Pruebas v1.4 — obturador con el logo en 4 pedazos (2026-12-30, servidor local puerto 3221, DATA_DIR desechable)

- `/`, `/app.js`, `/style.css` y `/logo-jmcrew.png` servidos → **200**. ✔
- El logo servido es **idéntico al asset oficial**: md5
  `04bd1cedf219f3245168b9cded37f01a` = el de
  `~/workspace/your_files/jmcrew-logo-transparente.png`. ✔
- HTML servido: overlay `#obturador` con `.obturador-logo4` y **exactamente
  los 4 pedazos** (`pedazo-tl`, `pedazo-tr`, `pedazo-bl`, `pedazo-br`). ✔
- CSS servido: existe `@keyframes obturador-pedazo` (pedazos entran →
  forman el logo entre 35%–58% → se separan), el recorte por cuadrante
  (`background-size: 200% 200%`, `background-position` por esquina,
  dirección de entrada `--dx`/`--dy` por pedazo), la guarda
  `prefers-reduced-motion`, y **ya no queda nada del diseño anterior**
  (`obturador-iris`: 0 apariciones). **Sin flash**: la única mención de la
  palabra en `public/` es «SIN flash». ✔
- JS servido: `dispararObturador()` está definida y **se invoca dentro de
  `alElegirFoto`** (justo tras elegir foto, antes de leerla), con guarda de
  `prefers-reduced-motion` y ocultado a los 1050 ms. Sintaxis verificada
  con `node --check`. ✔
- Servidor de prueba apagado al terminar. La animación en sí (movimiento)
  no se puede verificar sin un navegador/dispositivo real; se verificó el
  código servido completo.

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

- **Motor automático**: solo está el diseño (arriba) y la cola/estados/API
  listos. Nadie ha automatizado portales reales todavía.
- **URLs por confirmar**: Amazon México, Farmacias del Ahorro, 7-Eleven.
- **OCR**: requiere instalar `tesseract-ocr` (+ idioma `spa`) en el servidor
  donde corra; hoy no está instalado. No bloquea nada: la lectura de los
  datos la hace Mole leyendo la foto.
- Plazos: los portales cambian sin avisar; el de Sam's Club no está publicado
  (quedó `sin_plazo`). Walmart se cargó con 7 días (fuente verificada
  dic-2026), aunque otras guías citan 30.
- La interfaz no se probó en un navegador real en esta fase (solo API con
  curl y carga de la página, 200).

## Plan de despliegue futuro (NO hecho en esta tarea)

Mismo patrón que PROMADIS en el Droplet de Jan (162.243.110.199):

1. Subir el código al repo (GitHub) y `git pull` en el Droplet, carpeta
   `/opt/facturador-tickets`.
2. `npm install --omit=dev`, servicio systemd `facturador-tickets` con
   `PORT=3200` y `DATA_DIR=/opt/facturador-tickets/data`.
3. Subdominio propio vía DuckDNS (o bloque nuevo en Caddy) con HTTPS — la
   geolocalización no aplica aquí, pero la contraseña sí merece HTTPS.
4. Opcional: instalar `tesseract-ocr` y `tesseract-ocr-spa` para activar OCR.
5. Verificar login y un ticket de prueba ya en producción antes de avisar.
