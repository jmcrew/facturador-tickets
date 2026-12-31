// Preprocesamiento de la foto del ticket ANTES del OCR (v2.2).
//
// v2.1 generó todas las variantes de golpe en Chromium (canvas de hasta
// 2400×3200 ×9 imágenes vivas) y en el Droplet de producción (1 GB de
// RAM, SIN swap) el OOM killer mató el servicio una vez. Además, en
// producción Tesseract sobre la foto del ticket de prueba devolvía SOLO
// ruido sin una sola palabra legible en PSM 6 y 11: patrón clásico de
// foto GIRADA (la orientación EXIF no aplicada — el navegador muestra la
// foto bien porque respeta el EXIF, pero Tesseract lee los píxeles crudos
// de lado).
//
// La v2.2 reordena el pipeline en dos fases, con memoria acotada:
//
//   Fase ORIENTACIÓN (generarRotaciones): las 4 rotaciones de la foto
//     (0°, 90°, 180°, 270°) a tamaño contenido (lado mayor máx. 1600 px).
//     El motor corre Tesseract PSM 6 en cada una y elige el texto con
//     mejor puntaje de legibilidad (extraccion.puntuarTexto); el resto
//     del pipeline trabaja SOLO sobre la rotación ganadora ya corregida.
//     Si la foto ya venía derecha, la rotación 0 gana sola.
//
//   Fase VARIANTES (generarVariantes): las variantes y bandas de la
//     v2.1 (A original; B grises+contraste; C binarizada adaptativa; 3
//     bandas horizontales con traslape, cada una en grises y binarizada
//     de bloque fino), pero sobre la imagen YA orientada y con lado
//     mayor máx. 1800 px en TODAS.
//
// Memoria segura en un servidor de 1 GB:
//   - NINGUNA imagen generada pasa de 1800 px de lado (rotaciones: 1600).
//   - Las variantes se generan DE UNA EN UNA (un solo canvas vivo por
//     llamada; el canvas se libera explícitamente al exportar).
//   - Chromium se lanza con flags de bajo consumo (--single-process,
//     --no-zygote, --disable-gpu, --disable-dev-shm-usage, --no-sandbox)
//     y se CIERRA antes de que corra cualquier pasada de Tesseract: el
//     OCR trabaja sobre los PNG ya escritos en disco.
//   - El preproceso nunca puede tumbar el servicio: cualquier fallo suyo
//     lo captura el motor y se cae a leer la foto original, como antes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const generarcfdi = require('./portales/generarcfdi');

const MAX_LADO_ROTACION = 1600; // rotaciones para elegir orientación
const MAX_LADO_VARIANTE = 1800; // variantes y bandas ya orientadas
const ARGS_BAJA_MEMORIA = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--single-process', '--no-zygote'];

function errorPre(codigo, mensaje) {
  const e = new Error(mensaje);
  e.codigo = codigo;
  return e;
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp' };

async function lanzarNavegador() {
  const pw = generarcfdi.cargarPlaywright();
  if (!pw) {
    throw errorPre('PREPROCESO_NO_DISPONIBLE', 'Preproceso no disponible: falta playwright-core para trabajar la foto.');
  }
  const exe = generarcfdi.rutaChromium();
  try {
    return await pw.chromium.launch({
      headless: true,
      ...(exe ? { executablePath: exe } : {}),
      args: ARGS_BAJA_MEMORIA,
    });
  } catch (e) {
    throw errorPre('PREPROCESO_NO_DISPONIBLE', 'Preproceso no disponible: no se pudo arrancar Chromium: ' + String(e.message || e).slice(0, 160));
  }
}

// Abre la foto en una página, instala las ayudas de canvas en `window` y
// ejecuta fn(page). El navegador se cierra SIEMPRE al terminar (finally),
// antes de devolver el control: quien llama puede correr Tesseract sobre
// los archivos resultantes con el navegador ya apagado.
async function conPagina(rutaFoto, fn) {
  const browser = await lanzarNavegador();
  try {
    const ext = path.extname(rutaFoto).toLowerCase();
    const dataUrl = 'data:' + (MIME[ext] || 'image/jpeg') + ';base64,' + fs.readFileSync(rutaFoto).toString('base64');
    const page = await browser.newPage();
    await page.evaluate((src) => {
      const img = new Image();
      window.__factImg = img;
      window.__factListo = new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      img.src = src;
      const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
      // Exporta el canvas a data URL y libera su memoria de inmediato.
      const sale = (c) => { const u = c.toDataURL('image/png'); const r = { durl: u, ancho: c.width, alto: c.height }; c.width = 0; c.height = 0; return r; };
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
      // Binarización con umbral adaptativo: media local por bloques
      // (la imagen se reduce a bloques y se reescala como mapa de luz).
      // div = en cuántos bloques se parte el ancho; offset = margen.
      const binarizar = (cv, div, offset) => {
        const w = cv.width, h = cv.height, cx = cv.getContext('2d');
        const gd = cx.getImageData(0, 0, w, h), ga = gd.data, gris = new Float32Array(w * h);
        for (let i = 0, p = 0; i < ga.length; i += 4, p++) gris[p] = 0.299 * ga[i] + 0.587 * ga[i + 1] + 0.114 * ga[i + 2];
        const bw = Math.max(1, Math.round(w / div)), bh = Math.max(1, Math.round(h / div));
        const chico = mk(bw, bh);
        chico.getContext('2d').drawImage(cv, 0, 0, bw, bh);
        const bor = mk(w, h), bx = bor.getContext('2d');
        bx.imageSmoothingEnabled = true;
        bx.drawImage(chico, 0, 0, w, h);
        const bd = bx.getImageData(0, 0, w, h).data;
        const oc = cx.createImageData(w, h), oa = oc.data;
        for (let p = 0, i = 0; i < oa.length; i += 4, p++) {
          const v = gris[p] > bd[i] - offset ? 255 : 0;
          oa[i] = oa[i + 1] = oa[i + 2] = v; oa[i + 3] = 255;
        }
        cx.putImageData(oc, 0, 0);
      };
      // Rotación en el sentido de las manecillas del reloj, con el lado
      // mayor contenido a maxLado (nunca amplía).
      window.__factRotar = (grados, maxLado) => {
        const W = img.naturalWidth, H = img.naturalHeight;
        const s = Math.min(1, maxLado / Math.max(W, H));
        const w2 = W * s, h2 = H * s;
        const gira = grados % 180 !== 0;
        const c = mk(gira ? h2 : w2, gira ? w2 : h2);
        const cx = c.getContext('2d');
        cx.translate(c.width / 2, c.height / 2);
        cx.rotate(grados * Math.PI / 180);
        cx.drawImage(img, -w2 / 2, -h2 / 2, w2, h2);
        return sale(c);
      };
      // Foto completa: 'A' original (solo tope), 'B' grises+contraste,
      // 'C' binarizada de bloque grueso. Ampliación máx. 2x y lado mayor
      // contenido a maxLado.
      window.__factCompleta = (tipo, maxLado) => {
        const W = img.naturalWidth, H = img.naturalHeight;
        const tope = Math.min(tipo === 'A' ? 1 : 2, maxLado / W, maxLado / H);
        const c = mk(W * tope, H * tope);
        const cx = c.getContext('2d');
        cx.imageSmoothingEnabled = true;
        cx.drawImage(img, 0, 0, c.width, c.height);
        if (tipo === 'B') grisContraste(c, 1.7);
        else if (tipo === 'C') binarizar(c, 24, 12);
        return sale(c);
      };
      // Banda horizontal [y0, y1) del alto: 'GRIS' grises+contraste,
      // 'BIN' binarizada de bloque fino (sigue los bordes de sombra dura).
      window.__factBanda = (y0, y1, tipo, maxLado) => {
        const W = img.naturalWidth, H = img.naturalHeight;
        const sy = Math.round(y0 * H), sh = Math.round((y1 - y0) * H);
        const tope = Math.min(2, maxLado / W, maxLado / sh);
        const c = mk(W * tope, sh * tope);
        const cx = c.getContext('2d');
        cx.imageSmoothingEnabled = true;
        cx.drawImage(img, 0, sy, W, sh, 0, 0, c.width, c.height);
        if (tipo === 'BIN') binarizar(c, 60, 20);
        else grisContraste(c, 1.7);
        return sale(c);
      };
    }, dataUrl);
    await page.evaluate(() => window.__factListo);
    const dims = await page.evaluate(() => ({ ancho: window.__factImg.naturalWidth, alto: window.__factImg.naturalHeight }));
    if (!dims.ancho || !dims.alto) throw errorPre('PREPROCESO_ERROR', 'La foto no se pudo decodificar en el navegador.');
    return await fn(page, dims);
  } finally {
    await browser.close().catch(() => {});
  }
}

function escribir(dir, nombre, durl) {
  const ruta = path.join(dir, nombre + '.png');
  fs.writeFileSync(ruta, Buffer.from(String(durl).split(',')[1], 'base64'));
  return ruta;
}

// Fase ORIENTACIÓN: genera las 4 rotaciones (0/90/180/270°) a lado mayor
// máx. 1600 px, DE UNA EN UNA. Devuelve {dir, ancho, alto, rotaciones:
// [{grados, ruta, ancho, alto}]}. El navegador queda cerrado al volver.
async function generarRotaciones(rutaFoto) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fact-rot-'));
  try {
    return await conPagina(rutaFoto, async (page, dims) => {
      const rotaciones = [];
      for (const grados of [0, 90, 180, 270]) {
        const r = await page.evaluate(([g, m]) => window.__factRotar(g, m), [grados, MAX_LADO_ROTACION]);
        const ruta = escribir(dir, 'rot-' + grados, r.durl);
        rotaciones.push({ grados, ruta, ancho: r.ancho, alto: r.alto });
      }
      return { dir, ancho: dims.ancho, alto: dims.alto, rotaciones };
    });
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) { /* nada */ }
    if (e && e.codigo) throw e;
    throw errorPre('PREPROCESO_ERROR', 'La generación de rotaciones falló: ' + String((e && e.message) || e).slice(0, 200));
  }
}

// Fase VARIANTES: las variantes y bandas de la v2.1 sobre la imagen que
// se le pase (la ya orientada), generadas DE UNA EN UNA y con lado mayor
// máx. 1800 px. Si una variante falla, se salta y se sigue con las demás;
// solo si fallan TODAS se lanza error. Devuelve {dir, ancho, alto,
// variantes: [{clave, ruta, ancho, alto}]}. Navegador cerrado al volver.
async function generarVariantes(rutaFoto) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fact-ocr-'));
  try {
    return await conPagina(rutaFoto, async (page, dims) => {
      const plan = [
        ['A', () => page.evaluate((m) => window.__factCompleta('A', m), MAX_LADO_VARIANTE)],
        ['B', () => page.evaluate((m) => window.__factCompleta('B', m), MAX_LADO_VARIANTE)],
        ['C', () => page.evaluate((m) => window.__factCompleta('C', m), MAX_LADO_VARIANTE)],
        ['BANDA_SUPERIOR', () => page.evaluate((m) => window.__factBanda(0.0, 0.4, 'GRIS', m), MAX_LADO_VARIANTE)],
        ['BANDA_CENTRO', () => page.evaluate((m) => window.__factBanda(0.3, 0.7, 'GRIS', m), MAX_LADO_VARIANTE)],
        ['BANDA_INFERIOR', () => page.evaluate((m) => window.__factBanda(0.6, 1.0, 'GRIS', m), MAX_LADO_VARIANTE)],
        ['BANDA_SUPERIOR_BIN', () => page.evaluate((m) => window.__factBanda(0.0, 0.4, 'BIN', m), MAX_LADO_VARIANTE)],
        ['BANDA_CENTRO_BIN', () => page.evaluate((m) => window.__factBanda(0.3, 0.7, 'BIN', m), MAX_LADO_VARIANTE)],
        ['BANDA_INFERIOR_BIN', () => page.evaluate((m) => window.__factBanda(0.6, 1.0, 'BIN', m), MAX_LADO_VARIANTE)],
      ];
      const variantes = [];
      let fallos = 0;
      for (const [clave, generar] of plan) {
        try {
          const r = await generar();
          const ruta = escribir(dir, clave.toLowerCase(), r.durl);
          variantes.push({ clave, ruta, ancho: r.ancho, alto: r.alto });
        } catch (e) { fallos++; /* una variante caída no tira las demás */ }
      }
      if (!variantes.length) throw errorPre('PREPROCESO_ERROR', `Ninguna variante de la foto se pudo generar (${fallos} fallos).`);
      return { dir, ancho: dims.ancho, alto: dims.alto, variantes };
    });
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) { /* nada */ }
    if (e && e.codigo) throw e;
    throw errorPre('PREPROCESO_ERROR', 'El preproceso de la foto falló: ' + String((e && e.message) || e).slice(0, 200));
  }
}

function limpiarVariantes(gen) {
  if (gen && gen.dir) { try { fs.rmSync(gen.dir, { recursive: true, force: true }); } catch (e) { /* nada */ } }
}

module.exports = { generarVariantes, generarRotaciones, limpiarVariantes, MAX_LADO_ROTACION, MAX_LADO_VARIANTE, ARGS_BAJA_MEMORIA };
