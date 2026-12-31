// Motor automático de facturación (v2.2: ORIENTACIÓN primero — se
// generan las 4 rotaciones de la foto a tamaño contenido, Tesseract
// corre en cada una y se elige la de mejor puntaje de legibilidad; las
// variantes y bandas de la v2.1 corren después SOLO sobre la imagen ya
// orientada, generadas de una en una y con lado mayor máx. 1800 px, con
// el navegador cerrado antes del OCR — memoria segura en el Droplet de
// 1 GB sin swap. v2.1: lectura reforzada multipasada; al arrancar, los
// tickets bloqueados por lectura/OCR se reintentan una vez).
// Decisión de Jan (2026-12-30): la app factura SOLA en cuanto se sube la
// foto del ticket, sin que nadie avise a nadie, y rápido (minutos, no
// días). Este worker vive dentro del mismo proceso del servidor: revisa la
// cola cada 30–60 s (MOTOR_INTERVALO_MS, default 45000) y procesa los
// tickets DE UNO EN UNO (el servidor es chico: 1 vCPU / 1 GB RAM).
//
// Pipeline por ticket (estatus en_cola):
//   1. Si los datos aún no están leídos (datos_estado='pendiente_lectura'):
//      OCR de la foto con Tesseract (binario del sistema, spa+eng) y
//      extracción de comercio/folio/fecha/total/sucursal (extraccion.js).
//      Lo leído se guarda en la BD igual que lo hacía el PATCH manual.
//   2. Con los datos completos ('leido'), busca el módulo del portal del
//      comercio (portales/index.js). Sin módulo → 'bloqueado' con motivo
//      'portal aún no automatizado' (honesto, nada de éxitos falsos).
//   3. El módulo llena el portal oficial en Chromium headless y descarga
//      XML/PDF. Captcha, rechazo del portal o falta de descarga →
//      'bloqueado' con el motivo real.
//   4. El XML se valida con el MISMO validador de la app (RFC receptor,
//      total, UUID — guardarYValidarFactura de server.js). Solo si valida
//      sin alertas el ticket pasa a 'facturado'.
// Ningún fallo pierde un ticket en silencio: todo queda en 'bloqueado' con
// `bloqueo_motivo` visible en la app.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { extraerDatosTicket, puntuarTexto } = require('./extraccion');
const { resolverModulo } = require('./portales');
const generarcfdi = require('./portales/generarcfdi');

const PERFIL_JSON = process.env.MOTOR_PERFIL_JSON
  || path.join(__dirname, 'datos', 'perfil-fiscal-jmcrew.json');

// ------------------------------- OCR --------------------------------------
let _tesseract = null; // null = aún no revisado
function tesseractDisponible() {
  return new Promise((resolve) => {
    if (_tesseract !== null) return resolve(_tesseract);
    execFile('tesseract', ['--version'], { timeout: 10000 }, (err) => {
      _tesseract = !err;
      resolve(_tesseract);
    });
  });
}

async function ocrFoto(rutaAbs, psm = 6) {
  const ok = await tesseractDisponible();
  if (!ok) {
    const e = new Error('OCR no disponible en el servidor: falta instalar tesseract-ocr y tesseract-ocr-spa en el servidor.');
    e.codigo = 'OCR_NO_DISPONIBLE';
    throw e;
  }
  return new Promise((resolve, reject) => {
    execFile('tesseract', [rutaAbs, 'stdout', '-l', 'spa+eng', '--psm', String(psm)],
      { maxBuffer: 8 * 1024 * 1024, timeout: 180000 }, (err, stdout) => {
        if (err) {
          const e = new Error('Tesseract no pudo leer la foto: ' + String(err.message || err).slice(0, 160));
          e.codigo = 'OCR_ERROR';
          return reject(e);
        }
        resolve(String(stdout || ''));
      });
  });
}

// Lectura completa de un ticket (v2.2). Orden del pipeline:
//   0. ORIENTACIÓN: se generan las 4 rotaciones de la foto (0/90/180/270°,
//      lado mayor máx. 1600 px — preprocesar.js) y Tesseract (PSM 6) corre
//      en cada una; gana el texto con mejor puntaje de legibilidad
//      (puntuarTexto: campos extraídos + palabras del catálogo +
//      proporción de palabras con vocales). Diagnóstico de producción: la
//      foto del ticket de prueba venía GIRADA (EXIF sin aplicar) y
//      Tesseract devolvía solo ruido; el navegador la mostraba bien. Si
//      la foto ya venía derecha, la rotación 0 gana sola.
//   1. VARIANTES sobre la imagen YA orientada (si ganó 0°, la foto
//      original a resolución completa; si no, la rotación corregida):
//      las variantes y bandas de la v2.1, generadas de una en una con
//      lado mayor máx. 1800 px. El navegador se cierra al generarlas,
//      ANTES de cualquier pasada de Tesseract (memoria: el Droplet es de
//      1 GB sin swap y la v2.1 ya sufrió un OOM).
//   2. OCR multipasada sobre las variantes en orden de prioridad
//      (bandas inferior y superior en grises → foto completa en grises →
//      binarizadas) y textos CONCATENADOS: la extracción aprovecha lo
//      leído en cualquier pasada.
// Cualquier fallo del preproceso cae a leer la foto original, como antes:
// el preproceso nunca puede tumbar el servicio.
async function ocrTicket(rutaFoto, opciones = {}) {
  const log = typeof opciones === 'function' ? opciones : (opciones.log || (() => {}));
  const comercios = (opciones && opciones.comercios) || [];
  const ok = await tesseractDisponible();
  if (!ok) {
    const e = new Error('OCR no disponible en el servidor: falta instalar tesseract-ocr y tesseract-ocr-spa en el servidor.');
    e.codigo = 'OCR_NO_DISPONIBLE';
    throw e;
  }
  const { generarVariantes, generarRotaciones, limpiarVariantes } = require('./preprocesar');
  const textos = [];
  let rutaBase = rutaFoto;
  let genRot = null;
  let genVar = null;
  try {
    // --- 0. Orientación ---
    try {
      genRot = await generarRotaciones(rutaFoto);
    } catch (e) {
      log('motor: no se pudieron generar las rotaciones de la foto (' + String((e && e.message) || e).slice(0, 140) + '); se sigue con la foto tal cual.');
    }
    if (genRot) {
      log(`motor: rotaciones generadas y navegador cerrado (foto ${genRot.ancho}x${genRot.alto}); eligiendo orientación con Tesseract.`);
      let mejor = null;
      for (const r of genRot.rotaciones) {
        let texto = '';
        try { texto = await ocrFoto(r.ruta, 6); } catch (e) {
          log(`motor: OCR de la rotación ${r.grados}° falló: ` + String((e && e.message) || e).slice(0, 120));
        }
        const p = puntuarTexto(texto, comercios);
        log(`motor: rotación ${r.grados}° → puntaje ${p.puntaje} (comercio ${p.campos.comercio ? 'sí' : 'no'}, folio ${p.campos.folio ? 'sí' : 'no'}, fecha ${p.campos.fecha ? 'sí' : 'no'}, total ${p.campos.monto ? 'sí' : 'no'}, palabras con vocal ${Math.round(p.proporcion * 100)} %).`);
        if (!mejor || p.puntaje > mejor.p.puntaje) mejor = { r, p, texto };
      }
      if (mejor) {
        log(`motor: orientación elegida: ${mejor.r.grados}° (puntaje ${mejor.p.puntaje}).`);
        if (mejor.texto && mejor.texto.trim()) textos.push(mejor.texto);
        if (mejor.r.grados !== 0) rutaBase = mejor.r.ruta;
      }
    }

    // --- 1. Variantes sobre la imagen ya orientada ---
    try {
      genVar = await generarVariantes(rutaBase);
    } catch (e) {
      log('motor: preproceso de variantes no disponible (' + String((e && e.message) || e).slice(0, 140) + '); se lee la imagen base.');
    }
    if (genVar) {
      log(`motor: variantes generadas y navegador cerrado: ${genVar.variantes.map((v) => `${v.clave} ${v.ancho}x${v.alto}`).join(', ')}. Corre Tesseract.`);
      // Prioridad v2.2: bandas inferior y superior en grises → foto
      // completa en grises (B, PSM 6 y 11) → banda centro → binarizadas
      // → original.
      const plan = [
        ['BANDA_INFERIOR', 6], ['BANDA_SUPERIOR', 6],
        ['B', 6], ['B', 11], ['BANDA_CENTRO', 6],
        ['C', 6],
        ['BANDA_SUPERIOR_BIN', 6], ['BANDA_INFERIOR_BIN', 6], ['BANDA_CENTRO_BIN', 6],
        ['A', 6],
      ];
      for (const [clave, psm] of plan) {
        const v = genVar.variantes.find((x) => x.clave === clave);
        if (!v) continue;
        try {
          const t = await ocrFoto(v.ruta, psm);
          if (t && t.trim()) textos.push(t);
        } catch (e) {
          log(`motor: OCR de la variante ${clave} (PSM ${psm}) falló: ` + String((e && e.message) || e).slice(0, 120));
        }
      }
      log(`motor: lectura multipasada lista (${textos.length} textos unidos).`);
    }
  } finally {
    if (genVar) limpiarVariantes(genVar);
    if (genRot) limpiarVariantes(genRot);
  }
  if (!textos.length) {
    textos.push(await ocrFoto(rutaBase, 6));
    if (rutaBase !== rutaFoto) {
      try { textos.push(await ocrFoto(rutaFoto, 6)); } catch (e) { /* con la base basta */ }
    } else {
      try { textos.push(await ocrFoto(rutaFoto, 11)); } catch (e) { /* con la pasada 6 basta */ }
    }
  }
  return textos.filter(Boolean).join('\n');
}

// --------------------------- perfil fiscal --------------------------------
const REGIMENES = [
  ['626', /SIMPLIFICADO DE CONFIANZA|RESICO/],
  ['601', /GENERAL DE LEY PERSONAS MORALES/],
  ['603', /PERSONAS MORALES CON FINES NO LUCRATIVOS/],
  ['605', /SUELDOS Y SALARIOS/],
  ['606', /ARRENDAMIENTO/],
  ['607', /ENA(J|J)ENACION DE BIENES/],
  ['612', /ACTIVIDADES EMPRESARIALES Y PROFESIONALES/],
  ['614', /DIVIDENDOS/],
  ['616', /SIN OBLIGACIONES FISCALES/],
  ['621', /INCORPORACION FISCAL/],
  ['625', /PLATAFORMAS TECNOLOGICAS/],
  ['629', /REGIMENES FISCALES PREFERENTES/],
];
function sinAcentos(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
}
function codigoRegimen(texto) {
  const t = sinAcentos(texto);
  const m = t.match(/\b(\d{3})\b/);
  if (m) return m[1];
  for (const [cod, re] of REGIMENES) if (re.test(t)) return cod;
  return '';
}
function codigoUso(texto) {
  const m = sinAcentos(texto).match(/\b([A-Z]\d{2})\b/);
  return m ? m[1] : '';
}

// Perfil fiscal activo: el del ticket; si no trae, el único perfil de la
// app. El correo de entrega sale de la columna perfiles.correo (v2.3); si
// el perfil de la BD no trae correo, el JSON operativo
// datos/perfil-fiscal-jmcrew.json funciona como respaldo: FUSIONA sus
// datos en los huecos del perfil de la BD, nunca lo sustituye.
function resolverPerfil(db, ticket) {
  let base = null;
  const deFila = (p) => ({ rfc: p.rfc, razon_social: p.nombre, cp: p.cp || '', regimen: p.regimen || '', uso_cfdi: p.uso_cfdi || '', correo: p.correo || '' });
  if (ticket.perfil_id) {
    const p = db.get('SELECT * FROM perfiles WHERE id = ?', [ticket.perfil_id]);
    if (p) base = deFila(p);
  }
  if (!base) {
    const todos = db.all('SELECT * FROM perfiles ORDER BY id');
    if (todos.length === 1) base = deFila(todos[0]);
  }
  try {
    const j = JSON.parse(fs.readFileSync(PERFIL_JSON, 'utf8'));
    const deJson = {
      rfc: j.rfc || '', razon_social: j.razon_social || '', cp: j.codigo_postal_fiscal || '',
      regimen: j.regimen_fiscal || '', uso_cfdi: j.uso_cfdi_habitual || '', correo: j.correo_entrega_facturas || '',
    };
    if (!base) base = deJson;
    else for (const k of Object.keys(deJson)) if (!base[k] && deJson[k]) base[k] = deJson[k];
  } catch (e) { /* sin JSON: se trabaja con lo de la BD */ }
  if (!base || !base.rfc) return null;
  base.regimen_codigo = codigoRegimen(base.regimen);
  base.uso_cfdi_codigo = codigoUso(base.uso_cfdi) || 'G03';
  return base;
}

// Deja el ticket ligado a su perfil fiscal en la BD (si aún no lo está),
// para que el validador de CFDI compare el RFC receptor contra el perfil
// correcto. Usa el único perfil de la app o, si no hay ninguno, crea el
// perfil desde el JSON operativo de Jan. Devuelve el id o null.
function asegurarPerfilTicket(db, ticket) {
  if (ticket.perfil_id) return ticket.perfil_id;
  const porRfc = (rfc) => db.get('SELECT * FROM perfiles WHERE UPPER(rfc) = ?', [String(rfc || '').toUpperCase()]);
  let perfil = null;
  try {
    const j = JSON.parse(fs.readFileSync(PERFIL_JSON, 'utf8'));
    if (j.rfc) {
      perfil = porRfc(j.rfc);
      if (!perfil) {
        const r = db.run('INSERT INTO perfiles (nombre, rfc, cp, regimen, uso_cfdi, correo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [j.razon_social || 'JM Crew', String(j.rfc).toUpperCase(), j.codigo_postal_fiscal || '', j.regimen_fiscal || '', j.uso_cfdi_habitual || '', j.correo_entrega_facturas || '', new Date().toISOString()]);
        perfil = db.get('SELECT * FROM perfiles WHERE id = ?', [r.lastInsertRowid]);
      }
    }
  } catch (e) { /* sin JSON: se intenta con el único perfil existente */ }
  if (!perfil) {
    const todos = db.all('SELECT * FROM perfiles ORDER BY id');
    if (todos.length === 1) perfil = todos[0];
  }
  if (perfil) {
    db.run('UPDATE tickets SET perfil_id = ? WHERE id = ?', [perfil.id, ticket.id]);
    ticket.perfil_id = perfil.id;
  }
  return ticket.perfil_id || null;
}

// ------------------------------ worker ------------------------------------
function iniciarMotor(ctx) {
  const { db, uploadDir, guardarYValidarFactura, calcularDatosEstado } = ctx;
  const log = ctx.log || ((m) => console.log(m));
  const intervalo = Math.max(1000, parseInt(process.env.MOTOR_INTERVALO_MS || '45000', 10) || 45000);
  const estado = {
    activo: process.env.MOTOR_ACTIVO !== '0',
    intervalo_ms: intervalo, corriendo: false,
    ultimo_ticket: null, ultima_corrida: null, facturados: 0, bloqueados: 0,
  };
  if (!estado.activo) {
    log('motor: desactivado (MOTOR_ACTIVO=0); la cola no se procesa sola.');
    return { estado: () => estado, detener: () => {} };
  }
  // Retomar tickets que quedaron 'procesando' por un reinicio a media tarea.
  try { db.run("UPDATE tickets SET estatus = 'en_cola' WHERE estatus = 'procesando'"); } catch (e) { /* tabla aún no lista */ }
  // Reintento de lectura al arrancar (v2.1): los tickets bloqueados por un
  // motivo de LECTURA/OCR (comercio no identificado, datos que el OCR no
  // logró leer, OCR no disponible, error de Tesseract) regresan a la cola
  // UNA vez por arranque del motor, para que el pipeline nuevo (variantes
  // + bandas + comparación tolerante) los vuelva a intentar con la misma
  // foto. Los bloqueos de otro tipo (portal no automatizado, captcha,
  // rechazo del portal, sin foto…) NO se reintentan solos.
  try {
    const cand = db.all("SELECT id FROM tickets WHERE estatus = 'bloqueado' AND (bloqueo_motivo LIKE '%OCR%' OR bloqueo_motivo LIKE '%Tesseract%')");
    for (const t of cand) {
      db.run("UPDATE tickets SET estatus = 'en_cola', bloqueo_motivo = NULL, datos_estado = 'pendiente_lectura' WHERE id = ?", [t.id]);
    }
    if (cand.length) log(`motor: ${cand.length} ticket(s) bloqueado(s) por lectura regresan a la cola para reintentarse: ${cand.map((t) => t.id).join(', ')}.`);
  } catch (e) { /* tabla aún no lista */ }

  function bloquear(id, motivo) {
    db.run("UPDATE tickets SET estatus = 'bloqueado', bloqueo_motivo = ? WHERE id = ?", [motivo, id]);
    log(`motor: ticket ${id} BLOQUEADO — ${motivo}`);
  }

  async function procesarTicket(t) {
    db.run("UPDATE tickets SET estatus = 'procesando', bloqueo_motivo = NULL WHERE id = ?", [t.id]);
    try {
      let actual = db.get('SELECT * FROM tickets WHERE id = ?', [t.id]);

      // 1) Lectura del ticket (OCR + extracción) si aún falta.
      if (actual.datos_estado !== 'leido') {
        const rutaFoto = actual.foto_path ? path.join(uploadDir, actual.foto_path) : null;
        if (!rutaFoto || !fs.existsSync(rutaFoto)) {
          return bloquear(actual.id, 'El ticket no tiene foto guardada: no hay nada que leer.');
        }
        const comercios = db.all('SELECT * FROM comercios ORDER BY nombre');
        const texto = await ocrTicket(rutaFoto, { log, comercios });
        const datos = extraerDatosTicket(texto, comercios);
        const sets = [], vals = [];
        if (datos.comercio) { sets.push('comercio_id = ?', 'comercio_nombre = ?'); vals.push(datos.comercio.id, datos.comercio.nombre); }
        if (datos.folio) { sets.push('folio = ?'); vals.push(datos.folio); }
        if (datos.fecha_compra) { sets.push('fecha_compra = ?'); vals.push(datos.fecha_compra); }
        if (datos.monto !== null && datos.monto !== undefined) { sets.push('monto = ?'); vals.push(datos.monto); }
        if (datos.sucursal) {
          try { db.run('ALTER TABLE tickets ADD COLUMN sucursal TEXT'); } catch (e) { /* ya existe */ }
          sets.push('sucursal = ?'); vals.push(datos.sucursal);
        }
        if (sets.length) db.run(`UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`, [...vals, actual.id]);
        actual = db.get('SELECT * FROM tickets WHERE id = ?', [t.id]);
        const de = calcularDatosEstado(actual);
        db.run('UPDATE tickets SET datos_estado = ? WHERE id = ?', [de, actual.id]);
        actual.datos_estado = de;
        log(`motor: ticket ${t.id} leído por OCR (comercio=${datos.comercio_nombre || '?'}, folio=${datos.folio || '?'}, fecha=${datos.fecha_compra || '?'}, monto=${datos.monto ?? '?'}).`);
        if (!datos.comercio) {
          return bloquear(actual.id, 'No se pudo identificar el comercio en la foto: el texto leído por OCR no coincide con ningún comercio del catálogo. Hay que revisarlo a mano.');
        }
        if (de !== 'leido') {
          return bloquear(actual.id, `El OCR no logró leer con confianza el ticket (falta: ${datos.faltantes.join(', ')}). La foto pudo salir borrosa, con sombras o arrugada; hay que capturar los datos a mano y reponer el ticket en la cola.`);
        }
      }

      // 2) Portal del comercio.
      const comercio = actual.comercio_id ? db.get('SELECT * FROM comercios WHERE id = ?', [actual.comercio_id]) : null;
      if (!comercio || !comercio.url) {
        return bloquear(actual.id, `Portal aún no automatizado: «${actual.comercio_nombre || 'este comercio'}» no tiene portal de facturación registrado en el catálogo.`);
      }
      const entrada = resolverModulo(comercio);
      if (!entrada) {
        let host = comercio.url;
        try { host = new URL(comercio.url).hostname; } catch (e) { /* se queda la URL */ }
        return bloquear(actual.id, `Portal aún no automatizado: todavía no hay módulo automático para ${host}. El ticket queda con sus datos leídos, listo para facturarlo a mano.`);
      }

      // 3) Perfil fiscal.
      asegurarPerfilTicket(db, actual);
      const perfil = resolverPerfil(db, actual);
      if (!perfil) return bloquear(actual.id, 'No hay perfil fiscal disponible para facturar: captura un perfil fiscal en la app.');
      if (!perfil.correo) return bloquear(actual.id, 'Falta el correo de entrega en el perfil fiscal: el portal lo necesita para enviar la factura.');

      // 4) Facturar en el portal (MOTOR_PORTAL_URL_BASE solo para pruebas:
      //    reescribe el origen de la URL a un servidor espejo local).
      let urlPortal = comercio.url;
      if (process.env.MOTOR_PORTAL_URL_BASE) {
        try {
          const u = new URL(urlPortal);
          urlPortal = new URL(process.env.MOTOR_PORTAL_URL_BASE).origin + u.pathname;
        } catch (e) { /* se usa la URL tal cual */ }
      }
      log(`motor: facturando ticket ${actual.id} (${comercio.nombre}, folio ${actual.folio}) vía ${entrada.nombre}.`);
      const { xmlBuffer, pdfBuffer } = await entrada.modulo.facturar({
        url: urlPortal,
        datos: { folio: actual.folio, sucursal: actual.sucursal || null, monto: actual.monto, fecha_compra: actual.fecha_compra },
        perfil,
        log,
      });

      // 5) Validar el CFDI con el validador de la app; solo entonces facturado.
      const fresco = db.get('SELECT * FROM tickets WHERE id = ?', [actual.id]);
      const { alertas } = guardarYValidarFactura(fresco, {
        xml_base64: xmlBuffer ? xmlBuffer.toString('base64') : null,
        pdf_base64: pdfBuffer ? pdfBuffer.toString('base64') : null,
      });
      if (alertas && alertas.length) {
        return bloquear(actual.id, 'El XML descargado del portal no validó: ' + alertas.join(' '));
      }
      db.run("UPDATE tickets SET estatus = 'facturado', bloqueo_motivo = NULL WHERE id = ?", [actual.id]);
      log(`motor: ticket ${actual.id} FACTURADO y validado.`);
    } catch (e) {
      if (e && e.codigo) return bloquear(t.id, e.message);
      return bloquear(t.id, 'Error inesperado del motor: ' + String((e && e.message) || e).slice(0, 200));
    }
  }

  async function tick() {
    if (estado.corriendo) return;
    estado.corriendo = true;
    try {
      const t = db.get("SELECT * FROM tickets WHERE estatus = 'en_cola' ORDER BY id ASC LIMIT 1");
      if (t) {
        estado.ultimo_ticket = t.id;
        await procesarTicket(t);
        const despues = db.get('SELECT estatus FROM tickets WHERE id = ?', [t.id]);
        if (despues && despues.estatus === 'facturado') estado.facturados++;
        else if (despues && despues.estatus === 'bloqueado') estado.bloqueados++;
      }
      estado.ultima_corrida = new Date().toISOString();
    } catch (e) {
      log('motor: error de ciclo: ' + String((e && e.message) || e));
    } finally {
      estado.corriendo = false;
    }
  }

  const timer = setInterval(tick, intervalo);
  if (timer.unref) timer.unref();
  const arranque = setTimeout(tick, 1500);
  if (arranque.unref) arranque.unref();
  log(`motor: activo — revisa la cola cada ${Math.round(intervalo / 1000)} s y procesa de uno en uno.`);
  return { estado: () => estado, detener: () => clearInterval(timer), procesarTicket };
}

module.exports = { iniciarMotor, resolverPerfil, tesseractDisponible, ocrTicket, ocrFoto, navegadorDisponible: generarcfdi.navegadorDisponible };
