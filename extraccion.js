// Extracción de datos de un ticket a partir del texto OCR (v2.1: la
// identificación del comercio tolera ruido de OCR — confusiones típicas y
// distancia de edición corta en hosts/rutas/palabras largas; folio, total
// y fecha siguen estrictos. v2.2: `puntuarTexto` califica la legibilidad
// de un texto OCR para que el motor elija la orientación de la foto).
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

// --- Comparación tolerante (v2.1) -----------------------------------------
// SOLO se usa para identificar el COMERCIO (hosts/rutas del catálogo y
// palabras clave largas). El OCR confunde caracteres parecidos, así que al
// comparar se normalizan las confusiones típicas (0↔O, 1↔L, 5↔S, º→O) y se
// acepta una distancia de edición corta en textos largos. Folio, total y
// fecha NO pasan por aquí: se quedan estrictos, porque un dígito mal leído
// en un monto o un folio es una factura equivocada.
function normalizarConfusiones(s) {
  return String(s || '')
    .replace(/0/g, 'O')
    .replace(/1/g, 'L')
    .replace(/5/g, 'S')
    .replace(/º/g, 'O');
}

// Distancia de Levenshtein con tope: si la distancia pasa de maxDist se
// deja de calcular y se devuelve maxDist + 1 (solo importa saber si el
// texto está "cerca").
function distanciaEdicion(a, b, maxDist) {
  a = String(a || ''); b = String(b || '');
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  let prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1);
    cur[0] = i;
    let minFila = cur[0];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < minFila) minFila = cur[j];
    }
    if (minFila > maxDist) return maxDist + 1;
    prev = cur;
  }
  return prev[b.length];
}

// ¿Aparece `patron` en `texto` permitiendo hasta maxDist errores de OCR?
// Prueba ventanas del texto del largo del patrón (± maxDist) y compara.
function contieneAproximado(texto, patron, maxDist) {
  texto = String(texto || ''); patron = String(patron || '');
  if (!patron) return false;
  if (maxDist <= 0) return texto.includes(patron);
  if (texto.includes(patron)) return true;
  const L = patron.length;
  for (let i = 0; i < texto.length; i++) {
    for (let len = Math.max(1, L - maxDist); len <= L + maxDist && i + len <= texto.length; len++) {
      if (distanciaEdicion(texto.slice(i, i + len), patron, maxDist) <= maxDist) return true;
    }
  }
  return false;
}

// Errores tolerados según el largo del patrón: textos cortos no se aflojan
// (cualquiera se parece a cualquiera); los largos aguantan 1–2 errores.
function tolerancia(largo) {
  if (largo >= 10) return 2;
  if (largo >= 6) return 1;
  return 0;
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

  // v2.1 — URL con ruido de OCR: la ruta del portal impresa en el ticket
  // ("sancosmeorgamco" por "sancosmeorganico") o el host se aceptan con
  // distancia de edición corta, comparando con las confusiones típicas ya
  // normalizadas (0→O, 1→L, 5→S). Las rutas son largas y únicas por
  // comercio, así que una coincidencia cercana sigue siendo señal fuerte.
  const pegadoConf = normalizarConfusiones(pegado);
  const infoUrl = (comercios || []).map((c) => {
    if (!c.url) return null;
    try {
      const u = new URL(c.url);
      return {
        c,
        host: normalizarConfusiones(u.hostname.toUpperCase().replace(/[^A-Z0-9.]/g, '')),
        ruta: normalizarConfusiones(u.pathname.toUpperCase().replace(/[^A-Z0-9]/g, '')),
      };
    } catch (e) { return null; }
  }).filter(Boolean);
  // v2.2: solo rutas LARGAS (≥ 8) entran a la comparación tolerante, y si
  // varias casan gana la más larga (la más específica). Una ruta corta y
  // genérica —«INICIO», la del portal de Liverpool— casa por azar a
  // distancia 1 en el ruido de un ticket completo («INICO» en la sopa de
  // letras de la foto real de San Cosme) y le robaba el comercio a la
  // ruta correcta «SANCOSMEORGANICO», que también estaba en el texto.
  // Las rutas cortas siguen identificando por la pasada exacta de arriba
  // cuando el OCR las lee limpias.
  let mejorRuta = null;
  for (const i of infoUrl) {
    if (i.ruta && i.ruta.length >= 8 && contieneAproximado(pegadoConf, i.ruta, tolerancia(i.ruta.length))) {
      if (!mejorRuta || i.ruta.length > mejorRuta.ruta.length) mejorRuta = i;
    }
  }
  if (mejorRuta) return mejorRuta.c;
  for (const i of infoUrl) {
    if (!i.host) continue;
    const mismoHost = infoUrl.filter((x) => x.host === i.host);
    if (mismoHost.length === 1 && contieneAproximado(pegadoConf, i.host, tolerancia(i.host.length))) return i.c;
  }

  // Palabras clave: exactas primero (también sobre el texto con las
  // confusiones normalizadas, para cazar "SAN C0SME" o "WA1MART")…
  const textoConf = normalizarConfusiones(textoNorm).replace(/\n/g, ' ');
  for (const c of comercios || []) {
    const claves = PALABRAS_CLAVE[c.nombre] || palabrasDeNombre(c.nombre);
    if (claves.some((k) => textoNorm.includes(k))) return c;
    if (claves.some((k) => textoConf.includes(normalizarConfusiones(k)))) return c;
  }
  // …y al final, palabras clave LARGAS con distancia corta ("SANCOSME"
  // leído como "SANCOSNE" y similares).
  for (const c of comercios || []) {
    const claves = PALABRAS_CLAVE[c.nombre] || palabrasDeNombre(c.nombre);
    for (const k of claves) {
      const kc = normalizarConfusiones(k);
      if (kc.replace(/ /g, '').length >= 7 && contieneAproximado(textoConf, kc, tolerancia(kc.length))) return c;
    }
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
  // Los patrones de folio numérico llevan (?![0-9A-Z]) al final: si el
  // número viene pegado a una letra ("CHK 11581S"), NO se acepta el pedazo
  // numérico — un folio truncado podría casar con otro ticket real.
  const patrones = [
    /\bCHK\s*[:#]?\s*(\d{4,})(?![0-9A-Z])/,                 // San Cosme y restaurantes: "CHK 115815"
    /\bITU\s*[:#]?\s*(\d{10,})(?![0-9A-Z])/,                // Office Depot / Farmacias del Ahorro
    /\bTC\s*#\s*(\d{4,})(?![0-9A-Z])/,                      // Walmart / Sam's: "TC# ..."
    /\bTICKET\s*(?:NO\.?|NUM\.?|NUMERO|#)?\s*[:#]?\s*(\d{4,})(?![0-9A-Z])/,
    /\bFOLIO\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,})/,
    /\bNO\.?\s*DE\s*TICKET\s*[:#]?\s*(\d{4,})(?![0-9A-Z])/,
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

// --- Puntaje de legibilidad (v2.2) ----------------------------------------
// Califica qué tan legible es un texto OCR de un ticket. Lo usa el motor
// para elegir la ORIENTACIÓN correcta de la foto: corre Tesseract sobre
// las 4 rotaciones y se queda con el texto de mayor puntaje. Un texto de
// una foto girada sale con ruido (palabras sin vocales, ningún campo
// reconocible); el de la foto derecha saca campos y palabras del catálogo.
//   - campos extraídos (extraerDatosTicket): comercio 200, folio/fecha/
//     total 100 c/u — la señal más fuerte;
//   - aciertos de palabras del catálogo (palabras clave, palabras del
//     nombre y la ruta del portal impresa): 20 c/u, tope 6;
//   - proporción de palabras "reales" (tokens de 2+ caracteres que traen
//     al menos una vocal): hasta 100 — el ruido de OCR produce muchos
//     tokens sin vocales.
function puntuarTexto(textoCrudo, comercios) {
  const t = normalizar(textoCrudo);
  const datos = extraerDatosTicket(textoCrudo, comercios);
  const campos = {
    comercio: !!datos.comercio,
    folio: !!datos.folio,
    fecha: !!datos.fecha_compra,
    monto: datos.monto !== null && datos.monto !== undefined,
  };
  let puntaje = 0;
  if (campos.comercio) puntaje += 200;
  if (campos.folio) puntaje += 100;
  if (campos.fecha) puntaje += 100;
  if (campos.monto) puntaje += 100;

  let aciertos = 0;
  const contadas = new Set();
  const peg = pegar(t);
  for (const c of comercios || []) {
    const claves = PALABRAS_CLAVE[c.nombre] || palabrasDeNombre(c.nombre);
    for (const k of claves) {
      if (k.length >= 4 && !contadas.has(k) && t.includes(k)) { aciertos++; contadas.add(k); }
    }
    if (c.url) {
      try {
        const ruta = new URL(c.url).pathname.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (ruta.length >= 6 && peg.includes(ruta)) aciertos++;
      } catch (e) { /* URL inválida en el catálogo: se ignora */ }
    }
  }
  puntaje += Math.min(aciertos, 6) * 20;

  const palabras = t.split(/[^A-ZÑ0-9]+/).filter((w) => w.length >= 2);
  let reales = 0;
  for (const w of palabras) if (/[AEIOU]/.test(w)) reales++;
  const proporcion = palabras.length ? reales / palabras.length : 0;
  puntaje += Math.round(proporcion * 100);

  return {
    puntaje, campos, aciertos,
    palabras: palabras.length, palabras_reales: reales,
    proporcion: Math.round(proporcion * 100) / 100,
  };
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

module.exports = { extraerDatosTicket, normalizar, identificarComercio, extraerFecha, extraerFolio, extraerTotal, extraerSucursal, normalizarConfusiones, distanciaEdicion, contieneAproximado, tolerancia, puntuarTexto };
