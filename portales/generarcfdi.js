// Módulo de portal: generarcfdi.mx (autofactura). v2.0.
// Lo usa el motor para facturar SOLO, sin navegador visible: abre la página
// del comercio (p. ej. https://generarcfdi.mx/sancosmeorganico) en Chromium
// headless vía playwright-core, llena el formulario con los datos del ticket
// y del perfil fiscal, envía y descarga el XML/PDF resultantes.
//
// Estructura del formulario (verificada contra la página real el
// 2026-12-30): "Datos de la Compra" — * Número de Ticket, Sucursal,
// * Total, * Fecha de compra; "Datos de la Factura" — RFC, Nombre o Razón
// Social, Régimen Fiscal (select), Uso de CFDI (select), Código Postal y
// Correo(s). La sucursal lleva SOLO el número ("3"), sin nombre: con texto
// extra el portal responde que el ticket no existe (aprendido en la primera
// factura real, San Cosme 2026-12-30).
//
// Errores: se lanzan Error con `.codigo` para que el motor bloquee el ticket
// con el motivo real:
//   NAVEGADOR_NO_DISPONIBLE | CAPTCHA | PORTAL_RECHAZO | SIN_DESCARGA |
//   CAMPO_NO_ENCONTRADO | TIMEOUT | PORTAL_ERROR
const fs = require('fs');
const os = require('os');
const path = require('path');

function errorPortal(codigo, mensaje) {
  const e = new Error(mensaje);
  e.codigo = codigo;
  return e;
}

// playwright-core es dependencia OPCIONAL: se busca en los node_modules de
// la app y, si no está, en la ruta de PLAYWRIGHT_CORE_PATH.
function cargarPlaywright() {
  try { return require('playwright-core'); } catch (e) { /* sigue */ }
  const alt = process.env.PLAYWRIGHT_CORE_PATH;
  if (alt) { try { return require(alt); } catch (e) { /* sigue */ } }
  return null;
}

// Ruta del binario Chromium: CHROMIUM_PATH, caché de Playwright o el del
// sistema. Devuelve null si no hay ninguno (se intenta el launch por
// defecto de playwright y, si falla, NAVEGADOR_NO_DISPONIBLE).
function rutaChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  try {
    const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
    if (fs.existsSync(cache)) {
      const dirs = fs.readdirSync(cache).filter((d) => d.startsWith('chromium')).sort().reverse();
      for (const d of dirs) {
        const candidatos = [
          path.join(cache, d, 'chrome-linux64', 'chrome'),
          path.join(cache, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
          path.join(cache, d, 'chrome-linux', 'chrome'),
        ];
        for (const c of candidatos) if (fs.existsSync(c)) return c;
      }
    }
  } catch (e) { /* sigue */ }
  for (const c of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function navegadorDisponible() {
  return { playwright: !!cargarPlaywright(), chromium: rutaChromium() };
}

// Marca en la página el control asociado a una etiqueta visible y devuelve
// true si lo encontró. Estrategias, en orden: label[for], control dentro
// del label, control en el contenedor del label, siguiente control tras el
// label. Es la pieza que acopla el módulo al formulario real sin depender
// de ids internos del portal.
async function etiquetarCampo(page, nombre, textos) {
  return page.evaluate(([nombreCampo, lista]) => {
    const norm = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
    const buscados = lista.map(norm);
    const controles = 'input:not([type="hidden"]), select, textarea';
    const labels = Array.from(document.querySelectorAll('label'));
    for (const lab of labels) {
      const txt = norm(lab.textContent);
      if (!buscados.some((b) => txt === b || txt.replace(/\*$/, '').trim() === b || txt.includes(b))) continue;
      let ctrl = null;
      if (lab.htmlFor) ctrl = document.getElementById(lab.htmlFor);
      if (!ctrl) ctrl = lab.querySelector(controles);
      if (!ctrl && lab.parentElement) ctrl = lab.parentElement.querySelector(controles);
      if (!ctrl) {
        let n = lab.nextElementSibling;
        while (n && !ctrl) { ctrl = n.matches && n.matches(controles) ? n : (n.querySelector ? n.querySelector(controles) : null); n = n.nextElementSibling; }
      }
      if (ctrl) { ctrl.setAttribute('data-motor-campo', nombreCampo); return true; }
    }
    return false;
  }, [nombre, textos]).catch(() => false);
}

async function campo(page, nombre, textos, { obligatorio = true } = {}) {
  const ok = await etiquetarCampo(page, nombre, textos);
  if (!ok) {
    if (obligatorio) throw errorPortal('CAMPO_NO_ENCONTRADO', `El portal no mostró el campo «${textos[0]}»; su formulario pudo cambiar.`);
    return null;
  }
  return page.locator(`[data-motor-campo="${nombre}"]`).first();
}

async function llenar(loc, valor) {
  if (valor === null || valor === undefined || valor === '') return;
  await loc.fill(String(valor), { timeout: 10000 });
}

// Selecciona en un <select> por código (value o texto) o por nombre.
async function seleccionar(loc, { codigo = '', textos = [] } = {}) {
  const handle = await loc.elementHandle();
  if (!handle) return false;
  return handle.evaluate((sel, { codigo, textos }) => {
    const norm = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
    const opciones = Array.from(sel.options || []);
    const porCodigo = opciones.find((o) => o.value === codigo || norm(o.textContent).startsWith(codigo));
    const porTexto = opciones.find((o) => textos.some((t) => norm(o.textContent).includes(norm(t))));
    const elegida = porCodigo || porTexto;
    if (!elegida) return false;
    sel.value = elegida.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, { codigo, textos }).catch(() => false);
}

async function hayCaptcha(page) {
  return page.evaluate(() => {
    if (document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="captcha"], .g-recaptcha')) return true;
    return /captcha/i.test(document.body ? document.body.innerText || '' : '');
  }).catch(() => false);
}

// Localiza (sin llenar ni enviar) los campos principales del formulario.
// Lo usan las pruebas para verificar que el módulo sigue casando con la
// página real del portal.
async function localizarCampos(page) {
  const defs = {
    ticket: ['Número de Ticket', 'Numero de Ticket'],
    sucursal: ['Sucursal'],
    total: ['Total'],
    fecha: ['Fecha de compra'],
    rfc: ['RFC'],
    razon_social: ['Nombre o Razón Social', 'Razón Social'],
    regimen: ['Régimen Fiscal', 'Regimen Fiscal'],
    uso_cfdi: ['Uso de CFDI', 'Uso del CFDI'],
    cp: ['Código Postal', 'Codigo Postal'],
    correo: ['Correo(s)', 'Correo', 'Correos'],
  };
  const encontrados = {};
  for (const [nombre, textos] of Object.entries(defs)) {
    encontrados[nombre] = await etiquetarCampo(page, nombre, textos);
  }
  return encontrados;
}

// Flujo completo. datos: {folio, sucursal, monto, fecha_compra}.
// perfil: {rfc, razon_social, cp, regimen_codigo, regimen, uso_cfdi_codigo,
//          uso_cfdi, correo}.
// Devuelve { xmlBuffer, pdfBuffer } (pdfBuffer puede ser null).
async function facturar({ url, datos, perfil, log = () => {} }) {
  const pw = cargarPlaywright();
  if (!pw) {
    throw errorPortal('NAVEGADOR_NO_DISPONIBLE',
      'Navegador no disponible en el servidor: falta playwright-core (npm install playwright-core o PLAYWRIGHT_CORE_PATH).');
  }
  const exe = rutaChromium();
  let browser;
  try {
    const argsExtra = process.env.CHROMIUM_ARGS ? process.env.CHROMIUM_ARGS.split(',').map((s) => s.trim()).filter(Boolean) : [];
    browser = await pw.chromium.launch({
      headless: true,
      ...(exe ? { executablePath: exe } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage', ...argsExtra],
    });
  } catch (e) {
    throw errorPortal('NAVEGADOR_NO_DISPONIBLE', `No se pudo arrancar Chromium en el servidor: ${String(e.message || e).slice(0, 200)}`);
  }
  try {
    const ctx = await browser.newContext({ acceptDownloads: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30000);
    log(`generarcfdi: abriendo ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(1500);
    if (await hayCaptcha(page)) {
      throw errorPortal('CAPTCHA', 'El portal mostró un captcha: la facturación automática no puede pasar esa verificación.');
    }

    // --- Datos de la compra ---
    await llenar(await campo(page, 'ticket', ['Número de Ticket', 'Numero de Ticket']), datos.folio);
    await llenar(await campo(page, 'sucursal', ['Sucursal'], { obligatorio: false }), datos.sucursal); // SOLO el número
    await llenar(await campo(page, 'total', ['Total']), Number(datos.monto).toFixed(2));
    const locFecha = await campo(page, 'fecha', ['Fecha de compra']);
    if (locFecha) {
      const [y, m, d] = String(datos.fecha_compra).split('-');
      await llenar(locFecha, datos.fecha_compra); // input type=date espera AAAA-MM-DD
      const val = await locFecha.inputValue().catch(() => '');
      if (val !== datos.fecha_compra && val !== `${d}/${m}/${y}` && val !== `${d}-${m}-${y}`) {
        await llenar(locFecha, `${d}/${m}/${y}`); // campo de texto: DD/MM/AAAA
      }
    }

    // --- Datos de la factura ---
    await llenar(await campo(page, 'rfc', ['RFC']), perfil.rfc);
    await llenar(await campo(page, 'razon', ['Nombre o Razón Social', 'Razón Social']), perfil.razon_social);
    const locReg = await campo(page, 'regimen', ['Régimen Fiscal', 'Regimen Fiscal'], { obligatorio: false });
    if (locReg) await seleccionar(locReg, { codigo: perfil.regimen_codigo || '', textos: [perfil.regimen || ''] });
    const locUso = await campo(page, 'uso', ['Uso de CFDI', 'Uso del CFDI'], { obligatorio: false });
    if (locUso) await seleccionar(locUso, { codigo: perfil.uso_cfdi_codigo || 'G03', textos: [perfil.uso_cfdi || 'Gastos en general'] });
    await llenar(await campo(page, 'cp', ['Código Postal', 'Codigo Postal'], { obligatorio: false }), perfil.cp);
    await llenar(await campo(page, 'correo', ['Correo(s)', 'Correo', 'Correos']), perfil.correo);

    // --- Enviar ---
    const boton = page.getByRole('button', { name: /facturar|generar|emitir/i }).first();
    const hayBoton = await boton.count().catch(() => 0);
    if (await hayCaptcha(page)) {
      throw errorPortal('CAPTCHA', 'El portal pidió captcha antes de facturar: la facturación automática no puede pasar esa verificación.');
    }
    if (hayBoton) await boton.click({ timeout: 15000 });
    else {
      const submit = page.locator('button[type="submit"], input[type="submit"]').first();
      if (await submit.count().catch(() => 0)) await submit.click({ timeout: 15000 });
      else throw errorPortal('CAMPO_NO_ENCONTRADO', 'El portal no mostró botón para generar la factura; su formulario pudo cambiar.');
    }
    log('generarcfdi: formulario enviado, esperando resultado');

    // --- Resultado: descargas o mensaje del portal ---
    const inicio = Date.now();
    let xmlBuffer = null, pdfBuffer = null, ultimoTexto = '';
    while (Date.now() - inicio < 90000 && !xmlBuffer) {
      if (await hayCaptcha(page)) {
        throw errorPortal('CAPTCHA', 'El portal pidió captcha al facturar: la facturación automática no puede pasar esa verificación.');
      }
      const texto = await page.evaluate(() => (document.body ? document.body.innerText || '' : '')).catch(() => '');
      ultimoTexto = texto;
      const rechazo = texto.match(/(el ticket[^.\n]{0,120}|ya fue facturad[^.\n]{0,80}|no existe[^.\n]{0,80}|no se encontr[^.\n]{0,80}|datos incorrectos[^.\n]{0,80}|error[^.\n]{0,120})/i);
      const hayExito = /factura (generada|emitida)|cfdi|descargar/i.test(texto);
      if (rechazo && !hayExito) {
        throw errorPortal('PORTAL_RECHAZO', `El portal rechazó la solicitud: «${rechazo[0].replace(/\s+/g, ' ').trim()}».`);
      }
      for (const [ext, guardar] of [['xml', (b) => { xmlBuffer = b; }], ['pdf', (b) => { pdfBuffer = b; }]]) {
        if ((ext === 'xml' && xmlBuffer) || (ext === 'pdf' && pdfBuffer)) continue;
        const link = page.locator(`a[href$=".${ext}"], a[href*=".${ext}?"], a[href*=".${ext}&"]`).first();
        if (await link.count().catch(() => 0)) {
          try {
            const [descarga] = await Promise.all([
              page.waitForEvent('download', { timeout: 15000 }),
              link.click({ timeout: 10000 }),
            ]);
            const ruta = await descarga.path();
            if (ruta) guardar(fs.readFileSync(ruta));
          } catch (e) { /* el enlace pudo no descargar; se reintenta en la vuelta */ }
        }
      }
      if (!xmlBuffer) await page.waitForTimeout(3000);
    }
    if (!xmlBuffer) {
      const frag = ultimoTexto.replace(/\s+/g, ' ').trim().slice(0, 200);
      throw errorPortal('SIN_DESCARGA', `El portal no ofreció la descarga del XML tras enviar los datos (respuesta del portal: «${frag}»). La factura pudo haberse enviado solo por correo; hay que revisarlo a mano.`);
    }
    log('generarcfdi: XML descargado' + (pdfBuffer ? ' y PDF también' : ' (sin PDF)'));
    return { xmlBuffer, pdfBuffer };
  } catch (e) {
    if (e && e.codigo) throw e;
    if (/timeout/i.test(String(e && e.message))) {
      throw errorPortal('TIMEOUT', `El portal tardó demasiado en responder: ${String(e.message).slice(0, 160)}`);
    }
    throw errorPortal('PORTAL_ERROR', `Fallo en el portal: ${String(e && e.message || e).slice(0, 200)}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

module.exports = { facturar, localizarCampos, navegadorDisponible, errorPortal, cargarPlaywright, rutaChromium };
