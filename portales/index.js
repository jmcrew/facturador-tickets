// Registro de módulos de portal (v2.0). Cada comercio cuyo portal ya está
// automatizado tiene un módulo aquí; el motor resuelve el módulo por la URL
// del comercio en el catálogo. Para automatizar un portal nuevo: crear
// portales/<portal>.js con la misma firma `facturar({ url, datos, perfil,
// log }) -> { xmlBuffer, pdfBuffer }` y registrarlo en esta lista.
// Los comercios sin módulo quedan 'bloqueado' con motivo
// 'portal aún no automatizado' — nada de éxitos falsos.
const MODULOS = [
  { patron: /generarcfdi\.mx/i, modulo: require('./generarcfdi'), nombre: 'generarcfdi.mx' },
];

function resolverModulo(comercio) {
  if (!comercio || !comercio.url) return null;
  for (const m of MODULOS) {
    if (m.patron.test(comercio.url)) return m;
  }
  return null;
}

module.exports = { MODULOS, resolverModulo };
