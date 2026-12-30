# Facturador de Tickets — v1.1 (multiusuario)

App web personal de Jan, ahora con **varios usuarios** (cada quien con su
usuario y contraseña; Jan pidió «dos usuarios aunque sea»), para facturar los
tickets de **sus compras por fuera**. No tiene nada que ver con promotores ni
con JM Crew Central. Sin servicios pagados: la factura la emite siempre el
comercio en su portal oficial gratuito; la app organiza, lee, prepara, valida
y archiva.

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

## Flujo principal: facturación AUTOMÁTICA (decisión de Jan, 2026-12-30)

El flujo normal **no** es entrar a portales a mano:

1. Jan toma la **foto del ticket** y lo guarda en la app. El ticket nace con
   estatus **`en_cola`** y entra a la vista **Cola de facturación**.
2. Un **motor automático** (fuera de esta app, ver abajo) toma la cola y hace
   el trámite en el portal oficial de cada comercio.
3. Estados del ticket: `en_cola` → `procesando` → `facturado`; si el portal
   pide **captcha** o truena, el ticket queda **`bloqueado`** (con motivo) y
   solo entonces el administrador lo factura a mano con el botón de respaldo
   «Facturar a mano» (abre el portal oficial y muestra los datos fiscales del
   perfil listos para copiar). También existen `vencido` y `no_facturable`.
4. Al llegar el XML/PDF, la app **parsea el CFDI y valida**: RFC receptor =
   RFC del perfil elegido, Total del XML = monto del ticket, y extrae el
   **UUID**. Si algo no cuadra, deja una **alerta visible** en el ticket.

### Diseño del motor automático (pendiente de construir, fase 2)

- Proceso operado por Mole con navegador, en sesiones programadas.
- Consume la cola por la API de la app:
  - `GET /api/cola` — tickets por atender (procesando, en cola, bloqueados,
    vencidos; en ese orden).
  - `PATCH /api/tickets/:id` — marcar `procesando`; si el portal pide captcha
    o falla, marcar `bloqueado` con `bloqueo_motivo`.
  - `POST /api/tickets/:id/factura` — subir el XML/PDF obtenidos; la app los
    valida sola (RFC, total, UUID) y pasa el ticket a `facturado`.
- Por cada ticket: abre el portal oficial del comercio (catálogo de la app),
  captura folio/fecha/monto del ticket y los datos fiscales del perfil, y
  descarga o recibe el XML y el PDF.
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
- **Tickets**: foto (evidencia guardada), comercio, folio, fecha de compra,
  monto, perfil fiscal. Fecha límite automática según el plazo del comercio.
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
  la app intenta leer monto y fecha de la foto (`/api/ocr`); si no está,
  responde `disponible:false` y la captura es manual asistida, sin romper
  nada. En esta máquina **tesseract NO está instalado** (verificado).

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
  donde corra; hoy no está instalado y la lectura es manual.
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
