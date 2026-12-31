// Extracción de datos de un ticket a partir del texto OCR (v2.0).
// Funciones puras, sin dependencias: reciben el texto que devolvió Tesseract
// y el catálogo de comercios de la app, y devuelven lo que se pudo leer con
// confianza. Lo que no se puede leer NO se inventa: queda en `faltantes` y el
// motor bloquea el ticket con ese motivo (un ticket bloqueado y visible vale
// más que una factura con datos equivocados).

// Mayúsculas, sin acentos, espacios colapsados (se conservan los saltos de
// línea: la búsqueda del total trabaja línea por línea).
function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

// Versión "pegada" para detectar URLs impresas aunque el OCR meta espacios
// o símbolos raros ("generarcfdi .mx/sancºsmeorgam co").
function pegar(textoNorm) {
  return String(textoNorm || '').replace(/[^A-Z0-9./]/g, '');
}

// Palabras clave por comercio (además del nombre). La clave es el nombre
// EXACTO del comercio en el catálogo de la app.
const PALABRAS_CLAVE = {
  'Walmart': ['WALMART'],
  "Sam's Club": ['SAMS CLUB', 'SAM S CLUB', 'SAMSCLUB'],
  'Bodega Aurrera': ['BODEGA AURRERA', 'AURRERA'],
  'OXXO': ['OXXO'],
  'Costco': ['COSTCO'],
  'Office Depot': ['OFFICE DEPOT'],
  'Home Depot': ['HOME DEPOT'],
  'Liverpool': ['LIVERPOOL'],
  'Chedraui': ['CHEDRAUI'],
  'Soriana': ['SORIANA'],
  'Amazon México': ['AMAZON'],
  'Farmacias del Ahorro': ['FARMACIAS DEL AHORRO', 'DEL AHORRO'],
  '7-Eleven': ['7-ELEVEN', '7 ELEVEN', 'SEVEN ELEVEN', '7ELEVEN'],
  'Starbucks': ['STARBUCKS'],
  'San Cosme Orgánico': ['SAN COSME', 'SANCOSME'],
};

function palabrasDeNombre(nombre) {
  return normalizar(nombre).split(' ').filter((w) => w.length >= 4);
}

// Identifica el comercio: primero por la URL del portal impresa en el ticket
// (señal más fuerte: host + ruta), luego por palabras clave del nombre.
function identificarComercio(textoNorm, comercios) {
  const pegado = pegar(textoNorm);
  let porUrl = null;
  for (const c of comercios || []) {
    if (!c.url) continue;
    let u;
    try { u = new URL(c.url); } catch (e) { continue; }
    const host = u.hostname.toUpperCase();
    const ruta = u.pathname.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const hostPegado = host.replace(/\./g, '.');
    if (pegado.includes(hostPegado) && (!ruta || pegado.includes(ruta))) {
      porUrl = c;
      break;
    }
    // Solo el host también sirve si es el único comercio con ese host.
    if (!porUrl && pegado.includes(hostPegado)) {
      const mismoHost = (comercios || []).filter((x) => {
        try { return x.url && new URL(x.url).hostname.toUpperCase() === host; } catch (e) { return false; }
      });
      if (mismoHost.length === 1) porUrl = c;
    }
  }
  if (porUrl) return porUrl;
  for (const c of comercios || []) {
    const claves = PALABRAS_CLAVE[c.nombre] || palabrasDeNombre(c.nombre);
    if (claves.some((k) => textoNorm.includes(k))) return c;
  }
  return null;
}

const MESES = {
  ENE: 1, JAN: 1, FEB: 2, MAR: 3, ABR: 4, APR: 4, MAY: 5, JUN: 6, JUL: 7,
  AGO: 8, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DIC: 12, DEC: 12,
};

function fechaISO(y, m, d) {
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (isNaN(dt) || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 2020 || y > 2035) return null;
  const iso = dt.toISOString().slice(0, 10);
  // Una compra no puede ser de mañana en adelante.
  if (iso > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) return null;
  return iso;
}

function extraerFecha(t) {
  let m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) { const f = fechaISO(+m[1], +m[2], +m[3]); if (f) return f; }
  m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})\b/);
  if (m) { const f = fechaISO(+m[3], +m[2], +m[1]); if (f) return f; }
  m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2})\b/);
  if (m) { const f = fechaISO(2000 + (+m[3]), +m[2], +m[1]); if (f) return f; }
  // "17 DEC'26", "17 DIC 2026", "3 ENE 26"...
  m = t.match(/\b(\d{1,2})\s+(ENE|JAN|FEB|MAR|ABR|APR|MAY|JUN|JUL|AGO|AUG|SEP|OCT|NOV|DIC|DEC)[A-Z]*\.?\s*'?\s*(\d{2,4})\b/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    const f = fechaISO(y, MESES[m[2]], +m[1]);
    if (f) return f;
  }
  return null;
}

function extraerFolio(t) {
  const patrones = [
    /\bCHK\s*[:#]?\s*(\d{4,})/,                 // San Cosme y restaurantes: "CHK 115815"
    /\bITU\s*[:#]?\s*(\d{10,})/,                // Office Depot / Farmacias del Ahorro
    /\bTC\s*#\s*(\d{4,})/,                      // Walmart / Sam's: "TC# ..."
    /\bTICKET\s*(?:NO\.?|NUM\.?|NUMERO|#)?\s*[:#]?\s*(\d{4,})/,
    /\bFOLIO\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,})/,
    /\bNO\.?\s*DE\s*TICKET\s*[:#]?\s*(\d{4,})/,
  ];
  for (const re of patrones) {
    const m = t.match(re);
    if (m) return m[1];
  }
  return null;
}

const RE_MONTO = /\$?\s*(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})/g;

function montosEn(linea) {
  const out = [];
  let m;
  RE_MONTO.lastIndex = 0;
  while ((m = RE_MONTO.exec(linea)) !== null) out.push(parseFloat(m[1].replace(/,/g, '')));
  return out;
}

// Total: se busca por palabra clave en su línea, en este orden. "TOTAL" con
// lookbehind para no casar el "TOTAL" de "SUBTOTAL".
function extraerTotal(t) {
  const lineas = t.split('\n');
  const buscar = (re) => {
    for (const ln of lineas) {
      if (re.test(ln)) {
        const ms = montosEn(ln);
        if (ms.length) return ms[ms.length - 1];
      }
    }
    return null;
  };
  return buscar(/(?<!SUB)TOTAL\s*A\s*PAGAR/)
      ?? buscar(/(?<!SUB)TOTAL/)
      ?? buscar(/IMPORTE/)
      ?? buscar(/PAGADO/)
      ?? buscar(/MONTO/)
      ?? null;
}

function extraerSucursal(t) {
  const m = t.match(/\bSUCURSAL\s*(?:NO\.?|NUM\.?|NUMERO|#)?\s*[:#]?\s*(\d{1,4})\b/);
  return m ? m[1] : null;
}

// Función principal. `comercios` = filas del catálogo de la app.
function extraerDatosTicket(textoCrudo, comercios) {
  const t = normalizar(textoCrudo);
  const comercio = identificarComercio(t, comercios);
  const folio = extraerFolio(t);
  const fecha = extraerFecha(t);
  const monto = extraerTotal(t);
  const sucursal = extraerSucursal(t);
  const faltantes = [];
  if (!comercio) faltantes.push('comercio');
  if (!folio) faltantes.push('folio');
  if (!fecha) faltantes.push('fecha de compra');
  if (monto === null) faltantes.push('total');
  return {
    comercio_id: comercio ? comercio.id : null,
    comercio_nombre: comercio ? comercio.nombre : null,
    comercio,
    folio,
    fecha_compra: fecha,
    monto,
    sucursal,
    faltantes,
  };
}

module.exports = { extraerDatosTicket, normalizar, identificarComercio, extraerFecha, extraerFolio, extraerTotal, extraerSucursal };
