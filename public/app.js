// Facturador de Tickets — frontend (vanilla JS)
let token = localStorage.getItem('ft_token') || '';
let perfiles = [], comercios = [], ticketActual = null, fotoBase64 = null;

const $ = (id) => document.getElementById(id);
const api = async (ruta, opciones = {}) => {
  const r = await fetch(ruta, {
    ...opciones,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opciones.headers || {}) },
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error || 'Error ' + r.status);
  return datos;
};
const dinero = (n) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ------------------------------- acceso ------------------------------------
async function iniciar() {
  const est = await api('/api/auth/estado');
  if (est.autenticado) return entrar();
  $('vista-acceso').classList.remove('oculto');
  if (!est.tienePassword) {
    $('acceso-texto').textContent = 'Primera vez: crea el primer usuario (usuario y contraseña) para entrar a la app.';
    $('acceso-pass2-wrap').classList.remove('oculto');
    $('acceso-btn').textContent = 'Crear usuario y entrar';
    $('form-acceso').dataset.modo = 'setup';
  } else {
    $('acceso-texto').textContent = 'Escribe tu usuario y contraseña.';
    $('form-acceso').dataset.modo = 'login';
  }
}
$('form-acceso').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('acceso-error').textContent = '';
  const pw = $('acceso-pass').value;
  const user = $('acceso-user').value.trim();
  try {
    if (e.target.dataset.modo === 'setup') {
      if (pw !== $('acceso-pass2').value) throw new Error('Las contraseñas no coinciden');
      await api('/api/auth/setup', { method: 'POST', body: JSON.stringify({ username: user, password: pw }) });
    }
    const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: user, password: pw }) });
    token = r.token;
    localStorage.setItem('ft_token', token);
    entrar();
  } catch (err) { $('acceso-error').textContent = err.message; }
});
async function entrar() {
  $('vista-acceso').classList.add('oculto');
  $('topbar').classList.remove('oculto');
  const hoy = new Date();
  $('mes').value = hoy.toISOString().slice(0, 7);
  await cargarCatalogos();
  mostrarVista('tickets');
}
$('btn-salir').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) {}
  token = ''; localStorage.removeItem('ft_token'); location.reload();
});

// ------------------------------- vistas ------------------------------------
document.querySelectorAll('.navbtn[data-vista]').forEach((b) => b.addEventListener('click', () => mostrarVista(b.dataset.vista)));
function mostrarVista(v) {
  document.querySelectorAll('.navbtn[data-vista]').forEach((b) => b.classList.toggle('activo', b.dataset.vista === v));
  ['tickets', 'cola', 'perfiles', 'catalogo', 'usuarios'].forEach((x) => $('vista-' + x).classList.toggle('oculto', x !== v));
  if (v === 'tickets') cargarTickets();
  if (v === 'cola') cargarCola();
  if (v === 'perfiles') renderPerfiles();
  if (v === 'catalogo') renderComercios();
  if (v === 'usuarios') cargarUsuarios();
}
async function cargarCatalogos() {
  perfiles = await api('/api/perfiles');
  comercios = await api('/api/comercios');
}

// ------------------------------- tickets -----------------------------------
$('mes').addEventListener('change', cargarTickets);
$('btn-export').addEventListener('click', async (e) => {
  e.preventDefault();
  const mes = $('mes').value;
  const r = await fetch('/api/export?mes=' + mes, { headers: { Authorization: 'Bearer ' + token } });
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'facturas-' + mes + '.csv'; a.click();
});
async function cargarTickets() {
  const mes = $('mes').value;
  const [resumen, tickets] = await Promise.all([api('/api/resumen?mes=' + mes), api('/api/tickets?mes=' + mes)]);
  $('resumen').innerHTML = `
    <div class="card"><div class="grande">${dinero(resumen.monto_facturado)}</div>Facturado</div>
    <div class="card"><div class="grande">${dinero(resumen.monto_pendiente)}</div>Pendiente de facturar</div>
    <div class="card"><div class="grande">${resumen.total_tickets}</div>Tickets del mes</div>
    <div class="card"><div class="grande">${resumen.por_vencer}</div>Por vencer (≤3 días)</div>
    <div class="card"><div class="grande">${resumen.vencidos}</div>Vencidos</div>
    <div class="card"><div class="grande">${resumen.en_cola || 0}</div>En cola automática</div>
    <div class="card"><div class="grande">${resumen.bloqueados || 0}</div>Bloqueados (a mano)</div>`;
  $('lista-tickets').innerHTML = tickets.length ? tickets.map(tarjetaTicket).join('') : '<div class="card">Sin tickets en este mes. Agrega el primero con «+ Nuevo ticket» (solo la foto). Los tickets recién subidos aparecen en la <b>Cola de facturación</b> mientras se leen sus datos.</div>';
  cargarFotosMini();
  document.querySelectorAll('[data-facturar]').forEach((b) => b.addEventListener('click', () => abrirFacturar(tickets.find((t) => t.id == b.dataset.facturar))));
  document.querySelectorAll('[data-estatus]').forEach((s) => s.addEventListener('change', async () => {
    await api('/api/tickets/' + s.dataset.estatus, { method: 'PATCH', body: JSON.stringify({ estatus: s.value }) });
    cargarTickets();
  }));
  document.querySelectorAll('[data-borrar]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('¿Borrar este ticket?')) return;
    await api('/api/tickets/' + b.dataset.borrar, { method: 'DELETE' });
    cargarTickets();
  }));
}
function tarjetaTicket(t) {
  const perfil = perfiles.find((p) => p.id === t.perfil_id);
  const leyendo = t.datos_estado === 'pendiente_lectura';
  const clases = ['ticket', t.estatus === 'facturado' ? 'facturado' : '', t.por_vencer ? 'por-vencer' : '', (t.estatus === 'vencido' || t.vencido_plazo) ? 'vencido' : ''].join(' ');
  // La fecha límite SOLO se muestra cuando ya hay fecha de compra y comercio
  // con plazo (fecha_limite viene null en cualquier otro caso).
  const limite = t.fecha_limite
    ? `<div class="dato"><span>Fecha límite</span><b>${t.fecha_limite}${t.dias_restantes !== null ? ` (${t.dias_restantes >= 0 ? 'faltan ' + t.dias_restantes : 'venció hace ' + (-t.dias_restantes)} días)` : ''}</b></div>`
    : (leyendo ? '' : '<div class="dato"><span>Fecha límite</span><b>sin plazo publicado</b></div>');
  return `<div class="card ${clases}">
    <div class="fila" style="justify-content:space-between;align-items:center">
      <strong>${t.comercio_nombre ? esc(t.comercio_nombre) : '🧾 Ticket por leer'}</strong>
      <span>
        ${leyendo ? '<span class="chip procesando">📖 Leyendo ticket…</span> ' : ''}
        <span class="chip ${esc(t.estatus)}">${esc(t.estatus.replace('_', ' '))}</span>
      </span>
    </div>
    ${t.foto_path ? `<img class="foto-ticket foto-tarjeta" data-foto="${t.id}" alt="Foto del ticket">` : ''}
    ${leyendo ? '<div class="aviso-caja">📖 Mole está leyendo los datos de la foto (comercio, folio, fecha y monto). Tú no tienes que capturar nada.</div>' : ''}
    ${t.monto !== null && t.monto !== undefined ? `<div class="dato"><span>Monto</span><b>${dinero(t.monto)}</b></div>` : ''}
    ${t.fecha_compra ? `<div class="dato"><span>Fecha de compra</span><b>${esc(t.fecha_compra)}</b></div>` : ''}
    ${t.folio ? `<div class="dato"><span>Folio</span><b>${esc(t.folio)}</b></div>` : ''}
    ${limite}
    ${perfil ? `<div class="dato"><span>Perfil fiscal</span><b>${esc(perfil.nombre)} (${esc(perfil.rfc)})</b></div>` : ''}
    ${t.uuid ? `<div class="dato"><span>UUID</span><b>${esc(t.uuid)}</b></div>` : ''}
    ${t.por_vencer && t.estatus !== 'facturado' ? '<div class="aviso-caja">⏰ Por vencer: factura este ticket cuanto antes.</div>' : ''}
    ${(t.estatus === 'vencido' || t.vencido_plazo) && t.estatus !== 'facturado' ? '<div class="alerta-caja">⚠ Plazo vencido según el portal del comercio.</div>' : ''}
    ${t.alerta_lista && t.alerta_lista.length ? `<div class="alerta-caja">⚠ ${t.alerta_lista.map(esc).join('<br>⚠ ')}</div>` : ''}
    ${t.estatus === 'bloqueado' && t.bloqueo_motivo ? `<div class="alerta-caja">🚧 Bloqueado: ${esc(t.bloqueo_motivo)}</div>` : ''}
    ${t.foto_path ? `<p><a href="#" onclick="descargar(${t.id},'foto');return false;">Ver foto del ticket</a></p>` : ''}
    <div class="acciones">
      ${t.estatus === 'bloqueado' ? `<button data-facturar="${t.id}" class="primario">Facturar a mano (respaldo)</button>` : ''}
      <label style="margin:0">Estatus
        <select data-estatus="${t.id}" style="width:auto">
          ${['en_cola', 'procesando', 'facturado', 'bloqueado', 'vencido', 'no_facturable'].map((e) => `<option value="${e}" ${e === t.estatus ? 'selected' : ''}>${e.replace(/_/g, ' ')}</option>`).join('')}
        </select>
      </label>
      ${t.xml_path ? `<button onclick="descargar(${t.id},'xml')">XML</button>` : ''}
      ${t.pdf_path ? `<button onclick="descargar(${t.id},'pdf')">PDF</button>` : ''}
      <button data-borrar="${t.id}">Borrar</button>
    </div>
  </div>`;
}
async function descargar(id, tipo) {
  const r = await fetch(`/api/tickets/${id}/archivo/${tipo}`, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) return alert('No se pudo descargar el archivo');
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `ticket-${id}-${tipo}`; a.target = '_blank'; a.click();
}
// Carga las fotos de las tarjetas (van con token, no se pueden poner como
// src directo): cada <img data-foto="id"> recibe su imagen.
function cargarFotosMini() {
  document.querySelectorAll('img[data-foto]').forEach((img) => {
    fetch(`/api/tickets/${img.dataset.foto}/archivo/foto`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => { if (b) img.src = URL.createObjectURL(b); })
      .catch(() => {});
  });
}

// ------------------------- cola de facturación -----------------------------
async function cargarCola() {
  const cola = await api('/api/cola');
  const grupos = [
    ['procesando', '⚙ Procesando ahora'],
    ['en_cola', '🕐 En cola (esperando al motor automático)'],
    ['bloqueado', '🚧 Bloqueados — requieren facturar a mano'],
    ['vencido', '⌛ Vencidos'],
  ];
  $('lista-cola').innerHTML = grupos.map(([est, titulo]) => {
    const items = cola.filter((t) => t.estatus === est);
    if (!items.length) return '';
    return `<h3 style="color:var(--rosa)">${titulo} (${items.length})</h3>` + items.map(tarjetaTicket).join('');
  }).join('') || '<div class="card">La cola está vacía. Los tickets nuevos entran aquí automáticamente.</div>';
  cargarFotosMini();
  document.querySelectorAll('#lista-cola [data-facturar]').forEach((b) => b.addEventListener('click', () => abrirFacturar(cola.find((t) => t.id == b.dataset.facturar))));
  document.querySelectorAll('#lista-cola [data-estatus]').forEach((s) => s.addEventListener('change', async () => {
    await api('/api/tickets/' + s.dataset.estatus, { method: 'PATCH', body: JSON.stringify({ estatus: s.value }) });
    cargarCola();
  }));
  document.querySelectorAll('#lista-cola [data-borrar]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('¿Borrar este ticket?')) return;
    await api('/api/tickets/' + b.dataset.borrar, { method: 'DELETE' });
    cargarCola();
  }));
}

// ---------------------------- nuevo ticket ---------------------------------
// SOLO la foto (corrección de Jan): comercio, folio, fecha y monto los lee
// Mole después; aquí no se captura nada de eso.
$('btn-nuevo').addEventListener('click', () => {
  fotoBase64 = null;
  $('ticket-error').textContent = '';
  $('form-ticket').reset();
  $('ticket-foto-preview').classList.add('oculto');
  $('ticket-foto-preview').removeAttribute('src');
  $('ticket-perfil').innerHTML = '<option value="">— Sin perfil (se elige al facturar) —</option>' + perfiles.map((p) => `<option value="${p.id}">${esc(p.nombre)} (${esc(p.rfc)})</option>`).join('');
  $('modal-ticket').classList.remove('oculto');
});
// La foto puede venir de DOS botones: «Tomar foto» abre la cámara del
// dispositivo (input con capture="environment") y «Subir archivo» abre el
// selector de archivos/galería (input sin capture). Ambas rutas alimentan
// la MISMA vista previa y el mismo fotoBase64 que se envía al guardar.
// Efecto de obturador con el logo de JM Crew (pedido de Jan): al regresar
// de la cámara o elegir el archivo, los 4 pedazos del logo entran como las
// hojas del obturador cerrándose (~1 s), se juntan al centro y FORMAN el
// logo completo; pausa breve; los pedazos se separan (el obturador se
// abre) y el logo desaparece. SIN flash. Es solo visual (pointer-events:
// none): la lectura de la foto y la vista previa siguen en paralelo.
function dispararObturador() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const o = $('obturador');
  if (!o) return;
  o.classList.remove('oculto', 'activo');
  void o.offsetWidth; // reinicia la animación si ya estaba corriendo
  o.classList.add('activo');
  clearTimeout(o._temporizador);
  o._temporizador = setTimeout(() => { o.classList.remove('activo'); o.classList.add('oculto'); }, 1050);
}
async function alElegirFoto(e) {
  const f = e.target.files[0];
  if (!f) return; // si cancela, se conserva la foto ya elegida (si había)
  dispararObturador();
  fotoBase64 = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
  const prev = $('ticket-foto-preview');
  prev.src = fotoBase64;
  prev.classList.remove('oculto');
}
$('ticket-foto-camara').addEventListener('change', alElegirFoto);
$('ticket-foto-archivo').addEventListener('change', alElegirFoto);
$('btn-foto-camara').addEventListener('click', () => $('ticket-foto-camara').click());
$('btn-foto-archivo').addEventListener('click', () => $('ticket-foto-archivo').click());
$('form-ticket').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    if (!fotoBase64) throw new Error('Falta la foto del ticket: es lo único que tienes que subir');
    await api('/api/tickets', {
      method: 'POST',
      body: JSON.stringify({
        foto_base64: fotoBase64,
        perfil_id: $('ticket-perfil').value ? Number($('ticket-perfil').value) : null,
        notas: $('ticket-notas').value,
      }),
    });
    $('modal-ticket').classList.add('oculto');
    // El ticket nuevo entra a la cola mientras se leen sus datos: ahí se ve.
    mostrarVista('cola');
  } catch (err) { $('ticket-error').textContent = err.message; }
});
document.querySelectorAll('.cerrar-modal').forEach((b) => b.addEventListener('click', () => b.closest('.modal').classList.add('oculto')));

// ------------------------------ facturar -----------------------------------
function abrirFacturar(t) {
  ticketActual = t;
  const perfil = perfiles.find((p) => p.id === t.perfil_id);
  const comercio = comercios.find((c) => c.id === t.comercio_id);
  const datos = perfil ? `
    <div class="dato"><span>RFC</span><b>${esc(perfil.rfc)}</b></div>
    <div class="dato"><span>Nombre / razón social</span><b>${esc(perfil.nombre)}</b></div>
    <div class="dato"><span>Código postal</span><b>${esc(perfil.cp || '')}</b></div>
    <div class="dato"><span>Régimen fiscal</span><b>${esc(perfil.regimen || '')}</b></div>
    <div class="dato"><span>Uso de CFDI</span><b>${esc(perfil.uso_cfdi || '')}</b></div>` : '<div class="alerta-caja">Este ticket no tiene perfil fiscal elegido.</div>';
  const portal = comercio && comercio.url
    ? `<p><a class="boton primario" href="${esc(comercio.url)}" target="_blank" rel="noopener">Abrir portal oficial de ${esc(t.comercio_nombre)} ↗</a></p>`
    : '<div class="aviso-caja">Este comercio no tiene portal verificado en el catálogo todavía. Pide la factura en tienda o desde tu cuenta del comercio, y sube aquí el XML y el PDF.</div>';
  $('facturar-contenido').innerHTML = `
    ${t.foto_path ? `<img class="foto-ticket" id="facturar-foto" alt="Foto del ticket">` : ''}
    <div class="dato"><span>Comercio</span><b>${esc(t.comercio_nombre || '—')}</b></div>
    <div class="dato"><span>Folio del ticket</span><b>${esc(t.folio || '—')}</b></div>
    <div class="dato"><span>Monto</span><b>${t.monto !== null && t.monto !== undefined ? dinero(t.monto) : '—'}</b></div>
    ${t.fecha_limite ? `<div class="dato"><span>Fecha límite</span><b>${t.fecha_limite}</b></div>` : ''}
    <h3>Datos fiscales para copiar al portal</h3>
    ${datos}
    ${portal}
    <h3>Ya tengo la factura</h3>
    <p class="nota">Sube el XML y el PDF que te dio el comercio. La app valida que el RFC receptor y el total coincidan con este ticket.</p>
    <label>XML del CFDI <input type="file" id="fac-xml" accept=".xml"></label>
    <label>PDF de la factura <input type="file" id="fac-pdf" accept=".pdf"></label>
    <button id="fac-subir" class="primario">Subir y validar</button>
    <p class="error" id="fac-error"></p>
    <div id="fac-resultado"></div>`;
  $('modal-facturar').classList.remove('oculto');
  if (t.foto_path) {
    fetch(`/api/tickets/${t.id}/archivo/foto`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => r.blob()).then((b) => { $('facturar-foto').src = URL.createObjectURL(b); }).catch(() => {});
  }
  $('fac-subir').addEventListener('click', async () => {
    const leer = (input) => new Promise((res) => {
      const f = input.files[0];
      if (!f) return res(null);
      const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f);
    });
    try {
      const [xml, pdf] = [await leer($('fac-xml')), await leer($('fac-pdf'))];
      if (!xml && !pdf) throw new Error('Elige al menos el XML o el PDF');
      const r = await api(`/api/tickets/${t.id}/factura`, { method: 'POST', body: JSON.stringify({ xml_base64: xml, pdf_base64: pdf }) });
      $('fac-resultado').innerHTML = r.alerta_lista && r.alerta_lista.length
        ? `<div class="alerta-caja">⚠ ${r.alerta_lista.map(esc).join('<br>⚠ ')}</div>`
        : '<div class="aviso-caja" style="background:#e3f2e8;border-color:#a9d3b8;color:var(--ok)">✔ Factura guardada y validada. UUID: ' + esc(r.uuid || '') + '</div>';
      cargarTickets();
    } catch (err) { $('fac-error').textContent = err.message; }
  });
}

// ------------------------------ perfiles -----------------------------------
function renderPerfiles() {
  $('lista-perfiles').innerHTML = perfiles.length ? perfiles.map((p) => `<div class="card">
    <strong>${esc(p.nombre)}</strong> — ${esc(p.rfc)}
    <div class="dato"><span>Código postal</span><b>${esc(p.cp || '')}</b></div>
    <div class="dato"><span>Régimen</span><b>${esc(p.regimen || '')}</b></div>
    <div class="dato"><span>Uso de CFDI</span><b>${esc(p.uso_cfdi || '')}</b></div>
    <div class="acciones"><button onclick="editarPerfil(${p.id})">Editar</button><button onclick="borrarPerfil(${p.id})">Borrar</button></div>
  </div>`).join('') : '<div class="card">Todavía no hay perfiles. Captura el primero en el formulario.</div>';
}
window.editarPerfil = (id) => {
  const p = perfiles.find((x) => x.id === id);
  $('perfil-id').value = p.id; $('perfil-nombre').value = p.nombre; $('perfil-rfc').value = p.rfc;
  $('perfil-cp').value = p.cp || ''; $('perfil-regimen').value = p.regimen || ''; $('perfil-uso').value = p.uso_cfdi || '';
  $('perfil-cancelar').classList.remove('oculto');
};
window.borrarPerfil = async (id) => { if (!confirm('¿Borrar este perfil fiscal?')) return; await api('/api/perfiles/' + id, { method: 'DELETE' }); perfiles = await api('/api/perfiles'); renderPerfiles(); };
$('perfil-cancelar').addEventListener('click', () => { $('form-perfil').reset(); $('perfil-id').value = ''; $('perfil-cancelar').classList.add('oculto'); });
$('form-perfil').addEventListener('submit', async (e) => {
  e.preventDefault();
  const datos = { nombre: $('perfil-nombre').value, rfc: $('perfil-rfc').value, cp: $('perfil-cp').value, regimen: $('perfil-regimen').value, uso_cfdi: $('perfil-uso').value };
  const id = $('perfil-id').value;
  if (id) await api('/api/perfiles/' + id, { method: 'PUT', body: JSON.stringify(datos) });
  else await api('/api/perfiles', { method: 'POST', body: JSON.stringify(datos) });
  $('form-perfil').reset(); $('perfil-id').value = ''; $('perfil-cancelar').classList.add('oculto');
  perfiles = await api('/api/perfiles'); renderPerfiles();
});

// ------------------------------ usuarios -----------------------------------
let usuariosCache = [];
async function cargarUsuarios() {
  usuariosCache = await api('/api/usuarios');
  $('lista-usuarios').innerHTML = usuariosCache.map((u) => `<div class="card">
    <strong>${esc(u.username)}</strong>${u.soy_yo ? ' <span class="chip en_cola">tú</span>' : ''}
    <div class="dato"><span>Creado</span><b>${esc((u.created_at || '').slice(0, 10))}</b></div>
    ${u.soy_yo ? '' : `<div class="acciones"><button onclick="borrarUsuario(${u.id})">Eliminar</button></div>`}
  </div>`).join('');
}
window.borrarUsuario = async (id) => {
  const u = usuariosCache.find((x) => x.id === id);
  if (!confirm('¿Eliminar al usuario «' + (u ? u.username : id) + '»? Ya no podrá entrar.')) return;
  try { await api('/api/usuarios/' + id, { method: 'DELETE' }); cargarUsuarios(); }
  catch (err) { alert(err.message); }
};
$('form-usuario').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('usuario-error').textContent = ''; $('usuario-ok').textContent = '';
  try {
    const u = await api('/api/usuarios', { method: 'POST', body: JSON.stringify({ username: $('usuario-nombre').value, password: $('usuario-pass').value }) });
    $('usuario-ok').textContent = 'Usuario «' + u.username + '» creado. Ya puede entrar con su contraseña.';
    $('form-usuario').reset();
    cargarUsuarios();
  } catch (err) { $('usuario-error').textContent = err.message; }
});
$('form-mi-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('mipass-error').textContent = ''; $('mipass-ok').textContent = '';
  try {
    await api('/api/usuarios/mi-password', { method: 'POST', body: JSON.stringify({ password_actual: $('mipass-actual').value, password_nueva: $('mipass-nueva').value }) });
    $('mipass-ok').textContent = 'Contraseña cambiada.';
    $('form-mi-password').reset();
  } catch (err) { $('mipass-error').textContent = err.message; }
});

// ------------------------------ comercios ----------------------------------
function renderComercios() {
  $('lista-comercios').innerHTML = comercios.map((c) => `<div class="card">
    <strong>${esc(c.nombre)}</strong> ${c.verificado ? '' : '<span class="chip vencido">URL por confirmar</span>'}
    ${c.url ? `<div class="dato"><span>Portal oficial</span><b><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.url)}</a></b></div>` : '<div class="dato"><span>Portal oficial</span><b>—</b></div>'}
    <div class="dato"><span>Plazo</span><b>${esc(describirPlazo(c))}</b></div>
    ${c.nota ? `<p class="nota">${esc(c.nota)}</p>` : ''}
  </div>`).join('');
}
function describirPlazo(c) {
  switch (c.plazo_tipo) {
    case 'dias': return c.plazo_dias + ' días naturales desde la compra';
    case 'fin_mes': return 'Hasta el último día del mes de la compra';
    case 'fin_mes_siguiente': return 'Hasta el último día del mes siguiente a la compra';
    case 'dia10_mes_siguiente': return 'Hasta el día 10 del mes siguiente a la compra';
    case 'mes_mas_5': return 'Mes de la compra y hasta el día 5 del siguiente';
    default: return 'Sin plazo publicado por el comercio';
  }
}

iniciar();
