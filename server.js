// Facturador de Tickets — app personal, multiusuario (varios usuarios con
// usuario + contraseña; Jan pidió al menos dos).
// Node + Express + SQLite (node:sqlite). Sin servicios pagados: la factura la
// emite el comercio en su portal oficial gratuito; la app organiza los
// tickets, prepara los datos fiscales, valida el CFDI (XML) y archiva todo.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3200;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const sql = new DatabaseSync(path.join(DATA_DIR, 'facturador.db'));
const db = {
  run: (q, p = []) => sql.prepare(q).run(...p),
  get: (q, p = []) => sql.prepare(q).get(...p),
  all: (q, p = []) => sql.prepare(q).all(...p),
};
const now = () => new Date().toISOString();

db.run(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
db.run(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, created_at TEXT, expires_at TEXT)`);
db.run(`CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, created_at TEXT)`);
try { db.run('ALTER TABLE sessions ADD COLUMN user_id INTEGER'); } catch (e) { /* ya existe */ }
db.run(`CREATE TABLE IF NOT EXISTS perfiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL, rfc TEXT NOT NULL,
  cp TEXT, regimen TEXT, uso_cfdi TEXT, created_at TEXT)`);
db.run(`CREATE TABLE IF NOT EXISTS comercios (
  id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT UNIQUE NOT NULL, url TEXT,
  plazo_tipo TEXT NOT NULL DEFAULT 'dias', plazo_dias INTEGER,
  verificado INTEGER NOT NULL DEFAULT 0, nota TEXT)`);
db.run(`CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, comercio_id INTEGER, comercio_nombre TEXT NOT NULL,
  folio TEXT, fecha_compra TEXT NOT NULL, monto REAL NOT NULL, perfil_id INTEGER,
  foto_path TEXT, estatus TEXT NOT NULL DEFAULT 'pendiente',
  uuid TEXT, xml_path TEXT, pdf_path TEXT, alerta TEXT, notas TEXT,
  bloqueo_motivo TEXT, created_at TEXT)`);
try { db.run('ALTER TABLE tickets ADD COLUMN bloqueo_motivo TEXT'); } catch (e) { /* ya existe */ }

// ---------------------------------------------------------------------------
// Catálogo inicial de comercios. URLs y plazos verificados por búsqueda web
// el 2026-12-30 contra guías y páginas oficiales. verificado=0 significa que
// la URL NO se pudo confirmar: queda marcada "por confirmar", nunca inventada.
// plazo_tipo: dias | fin_mes | fin_mes_siguiente | dia10_mes_siguiente |
//             mes_mas_5 | sin_plazo
// ---------------------------------------------------------------------------
const CATALOGO = [
  { nombre: 'Walmart', url: 'https://facturacion.walmartmexico.com.mx', plazo_tipo: 'dias', plazo_dias: 7, verificado: 1, nota: 'Portal único del grupo Walmart (redirige a facturacion-clientes.walmart.com). Plazo en tienda: 7 días naturales según guía verificada dic-2026; algunas guías citan 30 días, se usa el más conservador.' },
  { nombre: "Sam's Club", url: 'https://facturacion.walmartmexico.com.mx', plazo_tipo: 'sin_plazo', plazo_dias: null, verificado: 1, nota: 'Mismo portal del grupo Walmart. El portal no publica plazo propio de Sam\'s: POR CONFIRMAR. Se pide TC# y TR# del ticket y membresía o RFC.' },
  { nombre: 'Bodega Aurrera', url: 'https://facturacion.walmartmexico.com.mx', plazo_tipo: 'dias', plazo_dias: 30, verificado: 1, nota: 'Mismo portal del grupo Walmart. Plazo citado: 30 días naturales.' },
  { nombre: 'OXXO', url: 'https://www4.oxxo.com:9443/facturacionElectronica-web/views/layout/inicio.do', plazo_tipo: 'fin_mes', plazo_dias: null, verificado: 1, nota: 'Portal oficial de OXXO (Buzón Fiscal). La mayoría de las fuentes indica facturar dentro del mismo mes de la compra; el ticket puede tardar hasta 24 h en aparecer.' },
  { nombre: 'Costco', url: 'https://www3.costco.com.mx/facturacion', plazo_tipo: 'dias', plazo_dias: 60, verificado: 1, nota: '60 días desde la compra, dentro del mismo año. La gasolina se factura en módulo aparte.' },
  { nombre: 'Office Depot', url: 'https://facturacion.officedepot.com.mx/#/generaF', plazo_tipo: 'fin_mes_siguiente', plazo_dias: null, verificado: 1, nota: 'Se factura con el ITU (parte inferior del ticket) y el monto, hasta el último día del mes siguiente a la compra.' },
  { nombre: 'Home Depot', url: 'https://facturacion.homedepot.com.mx', plazo_tipo: 'dias', plazo_dias: 60, verificado: 1, nota: '60 días naturales desde la fecha del ticket. Pide RFC y los dígitos bajo el código de barras del recibo.' },
  { nombre: 'Liverpool', url: 'https://facturacionclientes.liverpool.com.mx/inicio/', plazo_tipo: 'fin_mes', plazo_dias: null, verificado: 1, nota: 'Portal compartido con Suburbia. Plazo: hasta el último día del mes de la compra.' },
  { nombre: 'Chedraui', url: 'https://www.chedraui.com.mx/facturacion', plazo_tipo: 'dia10_mes_siguiente', plazo_dias: null, verificado: 1, nota: 'Hasta el día 10 del mes siguiente a la compra. Folio de 19 dígitos del ticket.' },
  { nombre: 'Soriana', url: 'https://www.soriana.com/facturacionelectronica', plazo_tipo: 'dias', plazo_dias: 70, verificado: 1, nota: '70 días naturales desde la compra. El portal requiere cuenta en soriana.com y constancia de situación fiscal reciente.' },
  { nombre: 'Amazon México', url: '', plazo_tipo: 'dias', plazo_dias: 60, verificado: 0, nota: 'POR CONFIRMAR: la factura se pide desde la propia cuenta de Amazon (Mis pedidos / datos fiscales). Plazo citado: 60 días desde el envío.' },
  { nombre: 'Farmacias del Ahorro', url: '', plazo_tipo: 'dias', plazo_dias: 30, verificado: 0, nota: 'POR CONFIRMAR la URL del portal. Plazo citado: 30 días naturales desde la compra; se factura con el ITU del ticket.' },
  { nombre: '7-Eleven', url: '', plazo_tipo: 'mes_mas_5', plazo_dias: null, verificado: 0, nota: 'POR CONFIRMAR la URL (sistema Factura Express enlazado desde 7-eleven.com.mx). Plazo: mes de la compra y hasta el día 5 del siguiente.' },
  { nombre: 'Starbucks', url: 'https://alsea.interfactura.com/RegistroDocumento.aspx?opc=Starbucks', plazo_tipo: 'dias', plazo_dias: 30, verificado: 1, nota: 'Portal de Alsea (Interfactura) con la marca Starbucks preseleccionada. 30 días naturales desde el consumo, dentro del mismo año.' },
];
for (const c of CATALOGO) {
  db.run('INSERT OR IGNORE INTO comercios (nombre, url, plazo_tipo, plazo_dias, verificado, nota) VALUES (?, ?, ?, ?, ?, ?)',
    [c.nombre, c.url, c.plazo_tipo, c.plazo_dias, c.verificado, c.nota]);
}

// ----------------------------- utilidades ---------------------------------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(pw, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(calc, 'hex'));
}
function getSetting(k) { const r = db.get('SELECT value FROM settings WHERE key = ?', [k]); return r ? r.value : null; }
function setSetting(k, v) { db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v]); }

// Migración suave del esquema anterior (contraseña única en settings):
// si existe admin_hash y todavía no hay usuarios, se crea el usuario "admin"
// con ese mismo hash, para que el acceso actual siga funcionando.
(function migrarAdminLegacy() {
  const legacy = getSetting('admin_hash');
  if (!legacy) return;
  const n = db.get('SELECT COUNT(*) AS n FROM users');
  if (n && n.n === 0) {
    db.run('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)', ['admin', legacy, now()]);
    console.log('Migración: usuario "admin" creado desde la contraseña legacy.');
  }
})();

function contarUsuarios() { const r = db.get('SELECT COUNT(*) AS n FROM users'); return r ? r.n : 0; }
function buscarUsuario(username) {
  return db.get('SELECT * FROM users WHERE username = ? COLLATE NOCASE', [String(username || '').trim()]);
}
function crearSesion(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  db.run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [token, userId, now(), expires]);
  return token;
}

function getSession(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  const s = db.get('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!s) return null;
  if (s.expires_at && s.expires_at < now()) { db.run('DELETE FROM sessions WHERE token = ?', [token]); return null; }
  return s;
}
function requireAuth(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: 'Sesión requerida' });
  req.session = s;
  req.userId = s.user_id;
  next();
}

// Fecha límite según el tipo de plazo del comercio. fecha_compra: YYYY-MM-DD.
function fechaLimite(fechaCompra, comercio) {
  if (!comercio || !fechaCompra) return null;
  const [y, m, d] = fechaCompra.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const addDays = (dt, n) => { const x = new Date(dt); x.setUTCDate(x.getUTCDate() + n); return x; };
  const iso = (dt) => dt.toISOString().slice(0, 10);
  switch (comercio.plazo_tipo) {
    case 'dias': return comercio.plazo_dias ? iso(addDays(base, comercio.plazo_dias)) : null;
    case 'fin_mes': return iso(new Date(Date.UTC(y, m, 0)));
    case 'fin_mes_siguiente': return iso(new Date(Date.UTC(y, m + 1, 0)));
    case 'dia10_mes_siguiente': return iso(new Date(Date.UTC(y, m, 10)));
    case 'mes_mas_5': return iso(new Date(Date.UTC(y, m, 5)));
    default: return null; // sin_plazo
  }
}
function hoyISO() { return new Date().toISOString().slice(0, 10); }
function decorarTicket(t) {
  const comercio = t.comercio_id ? db.get('SELECT * FROM comercios WHERE id = ?', [t.comercio_id]) : null;
  const limite = fechaLimite(t.fecha_compra, comercio);
  let diasRestantes = null;
  if (limite) diasRestantes = Math.round((new Date(limite) - new Date(hoyISO())) / 86400000);
  const abierto = !['facturado', 'no_facturable'].includes(t.estatus);
  return {
    ...t,
    fecha_limite: limite,
    dias_restantes: diasRestantes,
    por_vencer: abierto && diasRestantes !== null && diasRestantes >= 0 && diasRestantes <= 3,
    vencido_plazo: abierto && diasRestantes !== null && diasRestantes < 0,
    alerta_lista: t.alerta ? JSON.parse(t.alerta) : [],
  };
}

function guardarBase64(base64, ext) {
  if (!base64) return null;
  const limpio = String(base64).replace(/^data:[^;]+;base64,/, '');
  const nombre = crypto.randomBytes(12).toString('hex') + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, nombre), Buffer.from(limpio, 'base64'));
  return nombre;
}

// Parseo mínimo de un CFDI (3.3 / 4.0): Total, RFC receptor y UUID del timbre.
function parseCFDI(xmlText) {
  const txt = String(xmlText || '');
  const attr = (tagRe, nombre) => {
    const tag = txt.match(tagRe);
    if (!tag) return null;
    // Ojo: exigir espacio antes del nombre; si no, "Total" casa dentro de "SubTotal".
    const m = tag[0].match(new RegExp('(?:^|\\s)' + nombre + '="([^"]+)"'));
    return m ? m[1] : null;
  };
  const total = attr(/<(?:\w+:)?Comprobante\b[^>]*>/, 'Total');
  const rfcReceptor = attr(/<(?:\w+:)?Receptor\b[^>]*>/, 'Rfc');
  const uuid = attr(/<(?:\w+:)?TimbreFiscalDigital\b[^>]*>/, 'UUID');
  const rfcEmisor = attr(/<(?:\w+:)?Emisor\b[^>]*>/, 'Rfc');
  return {
    total: total !== null ? parseFloat(total) : null,
    rfcReceptor: rfcReceptor ? rfcReceptor.toUpperCase() : null,
    rfcEmisor: rfcEmisor ? rfcEmisor.toUpperCase() : null,
    uuid: uuid ? uuid.toUpperCase() : null,
  };
}

// --------------------------------- app ------------------------------------
const app = express();
app.use(express.json({ limit: '30mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---- auth: multiusuario (usuario + contraseña) ----
app.get('/api/auth/estado', (req, res) => {
  const s = getSession(req);
  let usuario = null;
  if (s && s.user_id) { const u = db.get('SELECT username FROM users WHERE id = ?', [s.user_id]); usuario = u ? u.username : null; }
  const hayUsuarios = contarUsuarios() > 0;
  res.json({ tienePassword: hayUsuarios, hayUsuarios, autenticado: !!s, usuario });
});
app.post('/api/auth/setup', (req, res) => {
  if (contarUsuarios() > 0) return res.status(400).json({ error: 'Ya existe al menos un usuario; el alta de usuarios se hace desde la sección Usuarios' });
  const username = String(req.body.username || '').trim();
  const pw = String(req.body.password || '');
  if (!username) return res.status(400).json({ error: 'El usuario es obligatorio' });
  if (pw.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const r = db.run('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)', [username, hashPassword(pw), now()]);
  res.json({ ok: true, id: r.lastInsertRowid, username });
});
app.post('/api/auth/login', (req, res) => {
  if (contarUsuarios() === 0) return res.status(400).json({ error: 'Primero crea el primer usuario' });
  const u = buscarUsuario(req.body.username);
  if (!u || !verifyPassword(String(req.body.password || ''), u.password_hash)) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
  }
  res.json({ token: crearSesion(u.id), username: u.username });
});
app.post('/api/auth/logout', requireAuth, (req, res) => {
  const token = (req.headers.authorization || '').slice(7);
  db.run('DELETE FROM sessions WHERE token = ?', [token]);
  res.json({ ok: true });
});

// ---- usuarios (cualquier usuario autenticado) ----
app.get('/api/usuarios', requireAuth, (req, res) => {
  const rows = db.all('SELECT id, username, created_at FROM users ORDER BY username');
  res.json(rows.map((u) => ({ ...u, soy_yo: u.id === req.userId })));
});
app.post('/api/usuarios', requireAuth, (req, res) => {
  const username = String(req.body.username || '').trim();
  const pw = String(req.body.password || '');
  if (!username) return res.status(400).json({ error: 'El usuario es obligatorio' });
  if (pw.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  if (buscarUsuario(username)) return res.status(400).json({ error: 'Ese usuario ya existe' });
  const r = db.run('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)', [username, hashPassword(pw), now()]);
  res.json({ id: Number(r.lastInsertRowid), username, created_at: now() });
});
app.delete('/api/usuarios/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const u = db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
  if (id === req.userId) return res.status(400).json({ error: 'No puedes eliminarte a ti mismo' });
  if (contarUsuarios() <= 1) return res.status(400).json({ error: 'No se puede eliminar el último usuario' });
  db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
  db.run('DELETE FROM users WHERE id = ?', [id]);
  res.json({ ok: true });
});
app.post('/api/usuarios/mi-password', requireAuth, (req, res) => {
  const u = db.get('SELECT * FROM users WHERE id = ?', [req.userId]);
  if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
  if (!verifyPassword(String(req.body.password_actual || ''), u.password_hash)) {
    return res.status(401).json({ error: 'La contraseña actual no es correcta' });
  }
  const pw = String(req.body.password_nueva || '');
  if (pw.length < 6) return res.status(400).json({ error: 'La contraseña nueva debe tener al menos 6 caracteres' });
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(pw), u.id]);
  res.json({ ok: true });
});

// ---- perfiles fiscales ----
app.get('/api/perfiles', requireAuth, (req, res) => res.json(db.all('SELECT * FROM perfiles ORDER BY nombre')));
app.post('/api/perfiles', requireAuth, (req, res) => {
  const { nombre, rfc, cp, regimen, uso_cfdi } = req.body;
  if (!nombre || !rfc) return res.status(400).json({ error: 'Nombre y RFC son obligatorios' });
  const r = db.run('INSERT INTO perfiles (nombre, rfc, cp, regimen, uso_cfdi, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [nombre, String(rfc).toUpperCase().trim(), cp || '', regimen || '', uso_cfdi || '', now()]);
  res.json(db.get('SELECT * FROM perfiles WHERE id = ?', [r.lastInsertRowid]));
});
app.put('/api/perfiles/:id', requireAuth, (req, res) => {
  const { nombre, rfc, cp, regimen, uso_cfdi } = req.body;
  db.run('UPDATE perfiles SET nombre = ?, rfc = ?, cp = ?, regimen = ?, uso_cfdi = ? WHERE id = ?',
    [nombre, String(rfc || '').toUpperCase().trim(), cp || '', regimen || '', uso_cfdi || '', req.params.id]);
  res.json(db.get('SELECT * FROM perfiles WHERE id = ?', [req.params.id]));
});
app.delete('/api/perfiles/:id', requireAuth, (req, res) => { db.run('DELETE FROM perfiles WHERE id = ?', [req.params.id]); res.json({ ok: true }); });

// ---- comercios ----
app.get('/api/comercios', requireAuth, (req, res) => res.json(db.all('SELECT * FROM comercios ORDER BY nombre')));
app.put('/api/comercios/:id', requireAuth, (req, res) => {
  const { url, plazo_tipo, plazo_dias, verificado, nota } = req.body;
  db.run('UPDATE comercios SET url = ?, plazo_tipo = ?, plazo_dias = ?, verificado = ?, nota = ? WHERE id = ?',
    [url || '', plazo_tipo || 'dias', plazo_dias === '' || plazo_dias === undefined ? null : plazo_dias, verificado ? 1 : 0, nota || '', req.params.id]);
  res.json(db.get('SELECT * FROM comercios WHERE id = ?', [req.params.id]));
});

// ---- tickets ----
app.get('/api/tickets', requireAuth, (req, res) => {
  const mes = req.query.mes; // YYYY-MM
  let rows;
  if (mes) rows = db.all("SELECT * FROM tickets WHERE substr(fecha_compra, 1, 7) = ? ORDER BY fecha_compra DESC, id DESC", [mes]);
  else rows = db.all('SELECT * FROM tickets ORDER BY fecha_compra DESC, id DESC');
  res.json(rows.map(decorarTicket));
});
app.post('/api/tickets', requireAuth, (req, res) => {
  const { comercio_id, comercio_otro, folio, fecha_compra, monto, perfil_id, foto_base64, notas } = req.body;
  if (!fecha_compra || monto === undefined || monto === null || monto === '') return res.status(400).json({ error: 'Fecha de compra y monto son obligatorios' });
  let comercioNombre = comercio_otro || '';
  if (comercio_id) { const c = db.get('SELECT * FROM comercios WHERE id = ?', [comercio_id]); if (c) comercioNombre = c.nombre; }
  if (!comercioNombre) return res.status(400).json({ error: 'Elige un comercio o escribe su nombre' });
  const fotoPath = guardarBase64(foto_base64, '.jpg');
  // Flujo principal (decisión de Jan, 2026-12-30): el ticket nace EN COLA.
  // El motor automático lo toma de ahí; el trámite manual es solo respaldo.
  const r = db.run('INSERT INTO tickets (comercio_id, comercio_nombre, folio, fecha_compra, monto, perfil_id, foto_path, estatus, notas, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [comercio_id || null, comercioNombre, folio || '', fecha_compra, parseFloat(monto), perfil_id || null, fotoPath, 'en_cola', notas || '', now()]);
  res.json(decorarTicket(db.get('SELECT * FROM tickets WHERE id = ?', [r.lastInsertRowid])));
});
app.patch('/api/tickets/:id', requireAuth, (req, res) => {
  const t = db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]);
  if (!t) return res.status(404).json({ error: 'Ticket no encontrado' });
  const permitidos = ['en_cola', 'procesando', 'facturado', 'bloqueado', 'vencido', 'no_facturable', 'pendiente', 'en_tramite'];
  if (req.body.estatus !== undefined) {
    if (!permitidos.includes(req.body.estatus)) return res.status(400).json({ error: 'Estatus inválido' });
    db.run('UPDATE tickets SET estatus = ? WHERE id = ?', [req.body.estatus, t.id]);
  }
  if (req.body.bloqueo_motivo !== undefined) db.run('UPDATE tickets SET bloqueo_motivo = ? WHERE id = ?', [req.body.bloqueo_motivo, t.id]);
  if (req.body.notas !== undefined) db.run('UPDATE tickets SET notas = ? WHERE id = ?', [req.body.notas, t.id]);
  res.json(decorarTicket(db.get('SELECT * FROM tickets WHERE id = ?', [t.id])));
});
app.delete('/api/tickets/:id', requireAuth, (req, res) => { db.run('DELETE FROM tickets WHERE id = ?', [req.params.id]); res.json({ ok: true }); });

// Subir la factura (XML y/o PDF) y validar el CFDI contra el ticket.
app.post('/api/tickets/:id/factura', requireAuth, (req, res) => {
  const t = db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]);
  if (!t) return res.status(404).json({ error: 'Ticket no encontrado' });
  const { xml_base64, pdf_base64 } = req.body;
  if (!xml_base64 && !pdf_base64) return res.status(400).json({ error: 'Sube al menos el XML o el PDF' });
  let xmlPath = t.xml_path, pdfPath = t.pdf_path, uuid = t.uuid, alertas = [];
  if (pdf_base64) pdfPath = guardarBase64(pdf_base64, '.pdf');
  if (xml_base64) {
    const limpio = String(xml_base64).replace(/^data:[^;]+;base64,/, '');
    const xmlText = Buffer.from(limpio, 'base64').toString('utf8');
    xmlPath = guardarBase64(xml_base64, '.xml');
    const datos = parseCFDI(xmlText);
    uuid = datos.uuid;
    const perfil = t.perfil_id ? db.get('SELECT * FROM perfiles WHERE id = ?', [t.perfil_id]) : null;
    if (!datos.uuid) alertas.push('El XML no trae folio fiscal (UUID) de timbre: puede no ser un CFDI timbrado.');
    if (perfil && datos.rfcReceptor && datos.rfcReceptor !== String(perfil.rfc).toUpperCase()) {
      alertas.push(`El RFC receptor del XML (${datos.rfcReceptor}) NO coincide con el del perfil (${String(perfil.rfc).toUpperCase()}).`);
    }
    if (!perfil) alertas.push('El ticket no tiene perfil fiscal elegido: no se pudo validar el RFC receptor.');
    if (!datos.rfcReceptor) alertas.push('No se encontró el RFC receptor en el XML.');
    if (datos.total === null) alertas.push('No se encontró el total en el XML.');
    else if (Math.abs(datos.total - t.monto) > 0.011) {
      alertas.push(`El total del XML ($${datos.total.toFixed(2)}) NO coincide con el monto del ticket ($${Number(t.monto).toFixed(2)}).`);
    }
    if (!alertas.length && !uuid) alertas.push('No se pudo leer el XML.');
  }
  const nuevoEstatus = xml_base64 ? 'facturado' : t.estatus;
  db.run('UPDATE tickets SET xml_path = ?, pdf_path = ?, uuid = ?, alerta = ?, estatus = ? WHERE id = ?',
    [xmlPath, pdfPath, uuid, alertas.length ? JSON.stringify(alertas) : null, nuevoEstatus, t.id]);
  res.json(decorarTicket(db.get('SELECT * FROM tickets WHERE id = ?', [t.id])));
});

// ---- cola de procesamiento (la consume el motor automático) ----
// Devuelve los tickets que el motor debe atender, en orden de llegada:
// primero los que están procesando (retomar), luego en cola, y al final los
// bloqueados/vencidos para revisión del administrador.
app.get('/api/cola', requireAuth, (req, res) => {
  const rows = db.all("SELECT * FROM tickets WHERE estatus IN ('en_cola', 'procesando', 'bloqueado', 'vencido') ORDER BY CASE estatus WHEN 'procesando' THEN 0 WHEN 'en_cola' THEN 1 WHEN 'bloqueado' THEN 2 ELSE 3 END, fecha_compra ASC, id ASC");
  res.json(rows.map(decorarTicket));
});

// Descargar archivos guardados (foto del ticket, XML, PDF).
app.get('/api/tickets/:id/archivo/:tipo', requireAuth, (req, res) => {
  const t = db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]);
  if (!t) return res.status(404).json({ error: 'Ticket no encontrado' });
  const mapa = { foto: t.foto_path, xml: t.xml_path, pdf: t.pdf_path };
  const archivo = mapa[req.params.tipo];
  if (!archivo) return res.status(404).json({ error: 'Ese archivo no está guardado' });
  res.download(path.join(UPLOAD_DIR, archivo), `ticket-${t.id}-${req.params.tipo}${path.extname(archivo)}`);
});

// ---- resumen y export del mes ----
app.get('/api/resumen', requireAuth, (req, res) => {
  const mes = req.query.mes || hoyISO().slice(0, 7);
  const rows = db.all("SELECT * FROM tickets WHERE substr(fecha_compra, 1, 7) = ?", [mes]).map(decorarTicket);
  const suma = (arr) => arr.reduce((a, t) => a + Number(t.monto), 0);
  res.json({
    mes,
    total_tickets: rows.length,
    monto_total: suma(rows),
    monto_facturado: suma(rows.filter((t) => t.estatus === 'facturado')),
    monto_pendiente: suma(rows.filter((t) => t.estatus !== 'facturado')),
    por_vencer: rows.filter((t) => t.por_vencer).length,
    vencidos: rows.filter((t) => t.estatus === 'vencido' || t.vencido_plazo).length,
    en_cola: rows.filter((t) => t.estatus === 'en_cola').length,
    procesando: rows.filter((t) => t.estatus === 'procesando').length,
    bloqueados: rows.filter((t) => t.estatus === 'bloqueado').length,
  });
});
app.get('/api/export', requireAuth, (req, res) => {
  const mes = req.query.mes || hoyISO().slice(0, 7);
  const rows = db.all("SELECT tk.*, pf.nombre AS perfil_nombre, pf.rfc AS perfil_rfc FROM tickets tk LEFT JOIN perfiles pf ON pf.id = tk.perfil_id WHERE substr(tk.fecha_compra, 1, 7) = ? ORDER BY tk.fecha_compra, tk.id", [mes]).map(decorarTicket);
  const esc = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  const lineas = [['ID', 'Comercio', 'Folio', 'Fecha compra', 'Fecha límite', 'Monto', 'Perfil fiscal', 'RFC', 'Estatus', 'UUID', 'Alertas'].join(',')];
  for (const t of rows) lineas.push([t.id, t.comercio_nombre, t.folio || '', t.fecha_compra, t.fecha_limite || '', Number(t.monto).toFixed(2), t.perfil_nombre || '', t.perfil_rfc || '', t.estatus, t.uuid || '', (t.alerta_lista || []).join(' | ')].map(esc).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="facturas-${mes}.csv"`);
  res.send('﻿' + lineas.join('\r\n'));
});

// ---- OCR opcional (tesseract si está instalado; si no, captura manual) ----
let tesseractDisponible = null;
function revisarTesseract(cb) {
  if (tesseractDisponible !== null) return cb(tesseractDisponible);
  execFile('which', ['tesseract'], (err) => { tesseractDisponible = !err; cb(tesseractDisponible); });
}
app.get('/api/ocr/estado', requireAuth, (req, res) => {
  revisarTesseract((ok) => res.json({ disponible: ok }));
});
app.post('/api/ocr', requireAuth, (req, res) => {
  revisarTesseract((ok) => {
    if (!ok) return res.json({ disponible: false, mensaje: 'Tesseract no está instalado en el servidor. Captura los datos a mano; la foto queda guardada como evidencia.' });
    const tmp = guardarBase64(req.body.foto_base64, '.jpg');
    if (!tmp) return res.status(400).json({ error: 'Falta la foto' });
    execFile('tesseract', [path.join(UPLOAD_DIR, tmp), 'stdout', '-l', 'spa+eng'], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return res.json({ disponible: true, texto: '', sugerencias: {}, mensaje: 'No se pudo leer la foto con OCR.' });
      const texto = stdout || '';
      const sugerencias = {};
      const mMonto = texto.match(/TOTAL[^0-9]{0,12}\$?\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})/i);
      if (mMonto) sugerencias.monto = parseFloat(mMonto[1].replace(/,/g, ''));
      const mFecha = texto.match(/(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
      if (mFecha) sugerencias.fecha_compra = `${mFecha[3]}-${mFecha[2]}-${mFecha[1]}`;
      res.json({ disponible: true, texto, sugerencias });
    });
  });
});

app.listen(PORT, () => console.log(`Facturador de Tickets en puerto ${PORT} (db: ${path.join(DATA_DIR, 'facturador.db')})`));
