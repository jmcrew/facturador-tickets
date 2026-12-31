// Preprocesamiento de la foto del ticket ANTES del OCR (v2.1).
// Problema real (producción, 2026-12-30): Tesseract sobre la foto tal cual
// no identificaba ni el comercio en fotos de tickets arrugados con sombras
// y el motor bloqueaba los tickets. La lectura mejora mucho si el OCR
// trabaja sobre varias versiones de la imagen y sobre la imagen por
// partes, así que este módulo usa el MISMO Chromium headless del motor
// (playwright-core, vía portales/generarcfdi) para generar, con canvas:
//
//   A — la foto original, reexportada a PNG.
//   B — escala de grises + contraste fuerte, ampliada (hasta 2x).
//   C — binarizada con umbral adaptativo simple (media local calculada en
//       el propio canvas: la imagen se reduce a bloques y se reescala de
//       vuelta como mapa de luz local; cada píxel se compara contra su
//       media local).
//   BANDA_SUPERIOR / BANDA_CENTRO / BANDA_INFERIOR — el ticket completo
//       partido en 3 bandas horizontales con traslape (0–40 %, 30–70 % y
//       60–100 % del alto), cada una en grises + contraste y ampliada 2x.
//       Los tickets son largos: en la foto completa los extremos pierden
//       resolución; por bandas cada zona se lee en grande.
//   BANDA_*_BIN — las mismas 3 bandas binarizadas con umbral adaptativo
//       de bloque fino (sigue los bordes de sombra dura que parten el
//       papel; en pruebas fue la única versión que leyó bien la fecha
//       bajo la sombra de la mano).
//
// El motor corre Tesseract sobre TODAS estas imágenes y concatena los
// textos antes de extraer: si un dato se lee en cualquier variante o
// banda, se aprovecha (la extracción sigue siendo estricta: no se
// inventa nada).
const fs = require('fs');
const os = require('os');
const path = require('path');
const generarcfdi = require('./portales/generarcfdi');

function errorPre(codigo, mensaje) {
  const e = new Error(mensaje);
  e.codigo = codigo;
  return e;
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp' };

// Trabajo pesado dentro de la página (canvas 2D). Recibe la foto como
// data URL y devuelve {ancho, alto, variantes: {CLAVE: dataURL}}.
async function procesarEnPagina(page, dataUrl) {
  return page.evaluate(async (src) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = src; });
    const W = img.naturalWidth, H = img.naturalHeight;
    if (!W || !H) throw new Error('La foto no se pudo decodificar en el navegador.');
    // Factor de ampliación: 2x, sin pasar de ~3600 px de ancho por canvas
    // (memoria del servidor chico).
    const F = Math.max(1, Math.min(2, 3600 / W));
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
    const grisContraste = (cv, factor) => {
      const cx = cv.getContext('2d');
      const d = cx.getImageData(0, 0, cv.width, cv.height);
      const a = d.data;
      for (let i = 0; i < a.length; i += 4) {
        let g = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
        g = ((g / 255 - 0.5) * factor + 0.5) * 255;
        g = g < 0 ? 0 : g > 255 ? 255 : g;
        a[i] = a[i + 1] = a[i + 2] = g;
      }
      cx.putImageData(d, 0, 0);
    };
    const out = {};

    // A: original.
    let c = mk(W, H);
    c.getContext('2d').drawImage(img, 0, 0);
    out.A = c.toDataURL('image/png');

    // B: grises + contraste, ampliada.
    c = mk(W * F, H * F);
    const bx = c.getContext('2d');
    bx.imageSmoothingEnabled = true;
    bx.drawImage(img, 0, 0, c.width, c.height);
    grisContraste(c, 1.7);
    out.B = c.toDataURL('image/png');

    // C: binarizada con umbral adaptativo (media local por bloques).
    const cw = c.width, ch = c.height;
    const base = mk(cw, ch);
    const gx = base.getContext('2d');
    gx.drawImage(img, 0, 0, cw, ch);
    const gd = gx.getImageData(0, 0, cw, ch);
    const ga = gd.data;
    const gris = new Float32Array(cw * ch);
    for (let i = 0, p = 0; i < ga.length; i += 4, p++) gris[p] = 0.299 * ga[i] + 0.587 * ga[i + 1] + 0.114 * ga[i + 2];
    const bw = Math.max(1, Math.round(cw / 24)), bh = Math.max(1, Math.round(ch / 24));
    const chico = mk(bw, bh);
    chico.getContext('2d').drawImage(base, 0, 0, bw, bh);
    const borroso = mk(cw, ch);
    const brx = borroso.getContext('2d');
    brx.imageSmoothingEnabled = true;
    brx.drawImage(chico, 0, 0, cw, ch);
    const bd = brx.getImageData(0, 0, cw, ch).data;
    const oc = gx.createImageData(cw, ch);
    const oa = oc.data;
    for (let p = 0, i = 0; i < oa.length; i += 4, p++) {
      const v = gris[p] > bd[i] - 12 ? 255 : 0;
      oa[i] = oa[i + 1] = oa[i + 2] = v; oa[i + 3] = 255;
    }
    gx.putImageData(oc, 0, 0);
    out.C = base.toDataURL('image/png');

    // Binarización adaptativa de bloque FINO (bloques de ~1/60 del ancho y
    // offset mayor): sigue mejor los bordes de sombra dura que parten el
    // ticket (p. ej. la sombra de la mano sobre la fecha). Medido en
    // pruebas: con bloque grueso la fecha salía "DeqÍZB"; con bloque fino
    // se lee "17 Dec".
    const binFina = (cv) => {
      const w = cv.width, h = cv.height, cx = cv.getContext('2d');
      const gd = cx.getImageData(0, 0, w, h), ga = gd.data, gris = new Float32Array(w * h);
      for (let i = 0, p = 0; i < ga.length; i += 4, p++) gris[p] = 0.299 * ga[i] + 0.587 * ga[i + 1] + 0.114 * ga[i + 2];
      const bw = Math.max(1, Math.round(w / 60)), bh = Math.max(1, Math.round(h / 60));
      const chico = mk(bw, bh);
      chico.getContext('2d').drawImage(cv, 0, 0, bw, bh);
      const bor = mk(w, h), bx = bor.getContext('2d');
      bx.imageSmoothingEnabled = true;
      bx.drawImage(chico, 0, 0, w, h);
      const bd = bx.getImageData(0, 0, w, h).data;
      const oc = cx.createImageData(w, h), oa = oc.data;
      for (let p = 0, i = 0; i < oa.length; i += 4, p++) {
        const v = gris[p] > bd[i] - 20 ? 255 : 0;
        oa[i] = oa[i + 1] = oa[i + 2] = v; oa[i + 3] = 255;
      }
      cx.putImageData(oc, 0, 0);
    };

    // Bandas horizontales con traslape (~40 % del alto cada una):
    // superior 0–40 %, centro 30–70 %, inferior 60–100 %. Cada banda va en
    // dos versiones: grises+contraste y binarizada de bloque fino (_BIN).
    const bandas = [
      ['BANDA_SUPERIOR', 0.0, 0.4],
      ['BANDA_CENTRO', 0.3, 0.7],
      ['BANDA_INFERIOR', 0.6, 1.0],
    ];
    for (const [nombre, y0, y1] of bandas) {
      const sy = Math.round(y0 * H);
      const sh = Math.round((y1 - y0) * H);
      const bc = mk(W * F, sh * F);
      const bcx = bc.getContext('2d');
      bcx.imageSmoothingEnabled = true;
      bcx.drawImage(img, 0, sy, W, sh, 0, 0, bc.width, bc.height);
      grisContraste(bc, 1.7);
      out[nombre] = bc.toDataURL('image/png');
      const bb = mk(W * F, sh * F);
      const bbx = bb.getContext('2d');
      bbx.imageSmoothingEnabled = true;
      bbx.drawImage(img, 0, sy, W, sh, 0, 0, bb.width, bb.height);
      binFina(bb);
      out[nombre + '_BIN'] = bb.toDataURL('image/png');
    }
    return { ancho: W, alto: H, variantes: out };
  }, dataUrl);
}

// Genera las variantes de una foto en un directorio temporal.
// Devuelve {dir, ancho, alto, variantes: [{clave, ruta}]}.
async function generarVariantes(rutaFoto) {
  const pw = generarcfdi.cargarPlaywright();
  if (!pw) {
    throw errorPre('PREPROCESO_NO_DISPONIBLE', 'Preproceso no disponible: falta playwright-core para generar las variantes de la foto.');
  }
  const exe = generarcfdi.rutaChromium();
  let browser;
  try {
    browser = await pw.chromium.launch({
      headless: true,
      ...(exe ? { executablePath: exe } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  } catch (e) {
    throw errorPre('PREPROCESO_NO_DISPONIBLE', 'Preproceso no disponible: no se pudo arrancar Chromium: ' + String(e.message || e).slice(0, 160));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fact-ocr-'));
  try {
    const ext = path.extname(rutaFoto).toLowerCase();
    const dataUrl = 'data:' + (MIME[ext] || 'image/jpeg') + ';base64,' + fs.readFileSync(rutaFoto).toString('base64');
    const page = await browser.newPage();
    const r = await procesarEnPagina(page, dataUrl);
    const variantes = [];
    for (const [clave, durl] of Object.entries(r.variantes)) {
      const ruta = path.join(dir, clave.toLowerCase() + '.png');
      fs.writeFileSync(ruta, Buffer.from(String(durl).split(',')[1], 'base64'));
      variantes.push({ clave, ruta });
    }
    return { dir, ancho: r.ancho, alto: r.alto, variantes };
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) { /* nada */ }
    if (e && e.codigo) throw e;
    throw errorPre('PREPROCESO_ERROR', 'El preproceso de la foto falló: ' + String((e && e.message) || e).slice(0, 200));
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

function limpiarVariantes(gen) {
  if (gen && gen.dir) { try { fs.rmSync(gen.dir, { recursive: true, force: true }); } catch (e) { /* nada */ } }
}

module.exports = { generarVariantes, limpiarVariantes };
