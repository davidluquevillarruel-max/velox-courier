/* ============================================================
   facturas.js — Caja → Facturas (SOLO admin)
   Las tiendas con Factura = SÍ (Tiendas → Editar), una fila por tienda
   y semana (lunes a domingo, por fecha de reparto) con el servicio de
   Velox: el delivery de las órdenes entregadas, ausentes y en
   devolución (lo calcula el servidor con caja-motor.js; acá solo se
   pinta). El prepago cuenta igual.
   · "Subir factura" (solo semanas cerradas): número, fecha de emisión y
     1 a 3 archivos (PDF, o foto de la cámara / galería). La factura se
     guarda primero (POST /caja/facturas) y los archivos entran DESPUÉS a
     la cola de siempre (encolarArchivoFactura): nadie espera la subida.
   · Facturada (verde) con sus archivos: las imágenes en el visor, el
     PDF en una pestaña nueva. "Deshacer": solo admin, con motivo.
   · Si el monto de una semana facturada cambió después (se editó una
     orden): ámbar, "facturado S/ x, hoy S/ y" (y un aviso a los admins).
   Usa los helpers de js/caja.js (_escCaja, _solesCaja, _ddmmCaja…), el
   filtro de js/filtro-periodo.js y abrirVentanaConfirmar (js/utils.js).
   ============================================================ */

var _factPer = { modo: 'todos', tipo: '', desde: '', hasta: '' };
var _factEstado = 'pendientes';     /* pendientes | facturadas | todas */
var _factDatos = null;              /* respuesta de GET /caja/facturas */
var _factFirma = '';
var _factAbiertas = {};             /* 'idTienda|lunes' → { ordenes, error } */
var _factCarga = 0;
var _FACT_MAX_ARCHIVOS = 3;
var _FACT_MAX_BYTES = 10 * 1024 * 1024;

function _factClave(s) { return s.id_tienda + '|' + s.desde; }
function _factSemanaTexto(s) { return _ddmmCaja(s.desde) + ' al ' + _ddmmCaja(s.hasta); }
function _factVisible() {
  var tab = document.getElementById('tab-facturas');
  return !!tab && tab.style.display !== 'none';
}

/* ── Filtro de períodos (el mismo componente que Tiendas / Motorizados,
   con su propio estado) ── */
function _pintarFiltroFacturas() {
  var barra = document.getElementById('fact-filtro');
  if (!barra) return;
  barra.innerHTML = filtroPeriodoBarraHTML({
    id: 'fact-per', modo: _factPer.modo, tipo: _factPer.tipo, desde: _factPer.desde, hasta: _factPer.hasta,
    onDias: 'factPeriodoDias', onPeriodo: 'factPeriodo', onTodos: 'factPeriodoTodos',
  });
}
function _ponerPeriodoFacturas(p) {
  _factPer = { modo: p.modo, tipo: p.tipo || '', desde: p.desde || '', hasta: p.hasta || '' };
  _factAbiertas = {};
  _pintarFiltroFacturas();
  renderFacturasCaja();
}
window.factPeriodo = function(tipo) {
  var r = leerRangoFiltroPeriodo('fact-per', tipo);
  if (r) _ponerPeriodoFacturas({ modo: 'periodo', tipo: tipo, desde: r.desde, hasta: r.hasta });
};
/* "Últimos 7 días": las semanas que tocan los últimos 7 días */
window.factPeriodoDias = function() { _ponerPeriodoFacturas({ modo: 'dias', desde: hoyLima(-6), hasta: hoyLima() }); };
window.factPeriodoTodos = function() { _ponerPeriodoFacturas({ modo: 'todos' }); };

window.factFiltroEstado = function(estado) {
  _factEstado = estado;
  ['pendientes', 'facturadas', 'todas'].forEach(function(e) {
    var b = document.getElementById('btn-fact-' + e);
    if (b) b.classList.toggle('active', e === estado);
  });
  _factFirma = '';
  _pintarFacturas();
};

/* ── Carga ── */
window.initFacturasCaja = function() {
  _factPer = { modo: 'todos', tipo: '', desde: '', hasta: '' };
  _factEstado = 'pendientes';
  _factDatos = null; _factFirma = ''; _factAbiertas = {};
  _pintarFiltroFacturas();
};

window.renderFacturasCaja = async function() {
  if (!document.getElementById('tbody-facturas')) return;
  var carga = ++_factCarga;
  var q = _factPer.modo === 'todos' ? 'todos=1' : 'desde=' + _factPer.desde + '&hasta=' + _factPer.hasta;
  try {
    var r = await fetch(API + '/caja/facturas?' + q);
    var j = await r.json().catch(function() { return {}; });
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    if (carga !== _factCarga) return;   /* llegó una respuesta más nueva */
    _factDatos = j;
    /* Las semanas abiertas: se recargan sus órdenes (pueden haber cambiado) */
    var abiertas = Object.keys(_factAbiertas);
    for (var i = 0; i < abiertas.length; i++) await _cargarOrdenesSemana(abiertas[i]);
    _pintarFacturas();
  } catch (err) {
    console.error('Facturas:', err);
    if (carga !== _factCarga) return;
    var tb = document.getElementById('tbody-facturas');
    if (tb && !_factDatos) tb.innerHTML = '<tr><td colspan="7" class="caja-tenue" style="padding:16px">No se pudieron cargar las facturas.</td></tr>';
  }
};

async function _cargarOrdenesSemana(clave) {
  var p = clave.split('|');
  try {
    var r = await fetch(API + '/caja/facturas/semana?id_tienda=' + p[0] + '&desde=' + p[1]);
    var j = await r.json().catch(function() { return {}; });
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    if (_factAbiertas[clave]) _factAbiertas[clave] = { ordenes: j.ordenes, error: false };
  } catch (err) {
    console.error('Órdenes de la semana:', err);
    if (_factAbiertas[clave]) _factAbiertas[clave] = { ordenes: null, error: true };
  }
}

/* ── Pintado ── */
function _factFiltradas() {
  var lista = (_factDatos && _factDatos.semanas) || [];
  var txt = ((document.getElementById('fact-buscar') || {}).value || '').trim().toLowerCase();
  return lista.filter(function(s) {
    if (_factEstado === 'pendientes' && s.estado === 'facturada' && !parseFloat(s.cambio)) return false;
    if (_factEstado === 'facturadas' && s.estado !== 'facturada') return false;
    if (txt && s.tienda.toLowerCase().indexOf(txt) === -1) return false;
    return true;
  });
}

function _pintarFacturas() {
  var tb = document.getElementById('tbody-facturas');
  if (!tb || !_factDatos) return;
  var t = _factDatos.totales || {};
  var html = _factKpisHTML(t) + '|' + _factFiltradas().map(_filaFacturaHTML).join('');
  /* No repintar si nada cambió (no se pierde el scroll ni lo escrito) */
  if (html === _factFirma) return;
  _factFirma = html;
  var kpis = document.getElementById('fact-kpis');
  if (kpis) kpis.innerHTML = _factKpisHTML(t);
  var filas = _factFiltradas();
  tb.innerHTML = filas.length ? filas.map(_filaFacturaHTML).join('')
    : '<tr><td colspan="7" class="caja-tenue" style="padding:16px">' + _factVacioTexto() + '</td></tr>';
}

function _factVacioTexto() {
  if (!(_factDatos.semanas || []).length) {
    return 'No hay semanas con servicio de tiendas con Factura = SÍ en este período. ' +
      'Se activa en Tiendas → Editar → Factura.';
  }
  if (_factEstado === 'pendientes') return 'No hay semanas pendientes de factura en este período.';
  if (_factEstado === 'facturadas') return 'No hay semanas facturadas en este período.';
  return 'Ninguna tienda coincide con la búsqueda.';
}

function _factKpisHTML(t) {
  var sem = function(n) { return (n || 0) + ' semana' + (n === 1 ? '' : 's'); };
  return '<div class="metric"><div class="metric-label">Pendiente de factura · ' + sem(t.semanas_pendientes) + '</div>' +
      '<div class="metric-val amber">' + _solesCaja(t.monto_pendiente) + '</div></div>' +
    '<div class="metric"><div class="metric-label">Facturado · ' + sem(t.semanas_facturadas) + '</div>' +
      '<div class="metric-val green">' + _solesCaja(t.monto_facturado) + '</div></div>' +
    '<div class="metric"><div class="metric-label">Cambió después de facturar</div>' +
      '<div class="metric-val' + (t.con_cambio ? ' amber' : '') + '">' + (t.con_cambio || 0) + '</div></div>';
}

function _archivosFacturaHTML(f, titulo) {
  var html = (f.archivos || []).map(function(a) {
    if (a.tipo === 'application/pdf') {
      return '<a class="fact-archivo" href="' + _escCaja(a.url) + '" target="_blank" rel="noopener" title="Abrir el PDF">' +
        '<i class="ti ti-file-type-pdf"></i> PDF</a>';
    }
    return '<img class="pago-orden-mini" src="' + _escCaja(a.url) + '" loading="lazy" alt="Factura"' + atributosVisor(a.url, titulo) + ' />';
  }).join('');
  var faltan = (f.archivos_esperados || 0) - (f.archivos || []).length;
  if (faltan > 0) html += '<span class="caja-tenue fact-subiendo"><i class="ti ti-cloud-upload"></i> ' + faltan + ' subiendo…</span>';
  return html ? '<div class="fact-archivos">' + html + '</div>' : '';
}

function _filaFacturaHTML(s) {
  var clave = _factClave(s);
  var abierta = !!_factAbiertas[clave];
  var estado, accion;
  if (s.factura) {
    var f = s.factura;
    var titulo = 'Factura ' + f.numero + ' · ' + s.tienda + ' · semana del ' + _factSemanaTexto(s);
    estado = '<span class="badge entregado"><i class="ti ti-file-check"></i> Facturada</span>' +
      '<div class="fact-num">' + _escCaja(f.numero) + ' · emitida ' + _ddmmCaja(f.fecha_emision) + '</div>' +
      _archivosFacturaHTML(f, titulo);
    if (parseFloat(s.cambio)) {
      estado += '<div class="fact-cambio"><i class="ti ti-alert-triangle"></i> El monto cambió después de facturar: ' +
        'facturado ' + _solesCaja(f.monto) + ', hoy ' + _solesCaja(s.monto) + '</div>';
    }
    accion = '<button type="button" class="btn btn-sm" style="color:var(--color-red-text)" ' +
      'onclick="deshacerFacturaSemana(\'' + _escCaja(f.id) + '\', this)"><i class="ti ti-arrow-back-up"></i> Deshacer</button>';
  } else if (s.estado === 'pendiente') {
    estado = '<span class="badge ausente">Pendiente de factura</span>';
    accion = '<button type="button" class="btn btn-sm btn-primary" onclick="subirFacturaSemana(' + s.id_tienda + ', \'' + s.desde + '\', this)">' +
      '<i class="ti ti-upload"></i> Subir factura</button>';
  } else {
    estado = '<span class="badge badge-inactivo">Semana en curso</span>';
    accion = '<span class="caja-tenue" style="font-size:12px">Se factura desde el lunes ' + _ddmmCaja(_factSumarDias(s.hasta, 1)) + '</span>';
  }
  /* data-l: el título de la celda en la tarjeta del celular */
  var fila = '<tr class="fact-fila' + (s.factura && parseFloat(s.cambio) ? ' fact-fila-cambio' : '') + '">' +
    '<td class="f-tienda"><strong>' + _escCaja(s.tienda) + '</strong></td>' +
    '<td class="f-semana fact-semana" data-l="Semana">' + _factSemanaTexto(s) + '</td>' +
    '<td class="f-ord" data-l="Órdenes">' + s.ordenes + (s.prepagos ? '<div class="caja-tenue" style="font-size:11px">' + s.prepagos + ' prepago' + (s.prepagos === 1 ? '' : 's') + '</div>' : '') + '</td>' +
    '<td class="f-monto fact-monto" data-l="Servicio"><strong>' + _solesCaja(s.monto) + '</strong></td>' +
    '<td class="f-estado">' + estado + '</td>' +
    '<td class="f-accion">' + accion + '</td>' +
    '<td class="f-ver"><button type="button" class="btn btn-sm" title="' + (abierta ? 'Cerrar las órdenes' : 'Ver las órdenes de la semana') + '" ' +
      'aria-expanded="' + abierta + '" onclick="toggleSemanaFactura(\'' + clave + '\')"><i class="ti ' + (abierta ? 'ti-eye-off' : 'ti-eye') + '"></i></button></td>' +
    '</tr>';
  if (abierta) fila += '<tr class="fact-detalle"><td colspan="7">' + _ordenesSemanaHTML(_factAbiertas[clave]) + '</td></tr>';
  return fila;
}

function _ordenesSemanaHTML(st) {
  if (!st || (!st.ordenes && !st.error)) return '<div class="caja-tenue" style="padding:8px">Cargando órdenes…</div>';
  if (st.error) return '<div class="caja-tenue" style="padding:8px;color:var(--color-red-text)">No se pudieron cargar las órdenes.</div>';
  if (!st.ordenes.length) return '<div class="caja-tenue" style="padding:8px">Sin órdenes con servicio en esta semana.</div>';
  var total = st.ordenes.reduce(function(a, o) { return a + Math.round((parseFloat(o.delivery) || 0) * 100); }, 0);
  var ESTADO = { entregado: 'Entregado', ausente: 'Ausente', devolucion: 'Devolución' };
  return '<div class="fact-ordenes"><table><thead><tr><th>Orden</th><th>Fecha</th><th>Estado</th><th>Cliente</th>' +
      '<th>Base</th><th>Adicional</th><th>Delivery</th></tr></thead><tbody>' +
    st.ordenes.map(function(o) {
      return '<tr><td>#' + _escCaja(o.codigo) + (o.prepago ? ' <span class="badge pendiente" style="font-size:10px">Prepago</span>' : '') + '</td>' +
        '<td>' + _ddmmCaja(o.fecha) + '</td><td>' + (ESTADO[o.estado] || _escCaja(o.estado)) + '</td>' +
        '<td>' + _escCaja(o.cliente || '—') + '</td>' +
        '<td>' + _solesCaja(o.delivery_base) + '</td><td>' + _solesCaja(o.monto_adicional) + '</td>' +
        '<td><strong>' + _solesCaja(o.delivery) + '</strong></td></tr>';
    }).join('') +
    '</tbody><tfoot><tr><td colspan="6">' + _factOrdenesTexto(st.ordenes.length) + '</td>' +
      '<td><strong>' + _solesCaja(total / 100) + '</strong></td></tr></tfoot></table></div>';
}

function _factOrdenesTexto(n) { return n + (n === 1 ? ' orden' : ' órdenes'); }

function _factSumarDias(f, n) {
  var d = new Date(f + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

window.toggleSemanaFactura = async function(clave) {
  if (_factAbiertas[clave]) { delete _factAbiertas[clave]; _factFirma = ''; _pintarFacturas(); return; }
  _factAbiertas[clave] = { ordenes: null, error: false };
  _factFirma = ''; _pintarFacturas();
  await _cargarOrdenesSemana(clave);
  _factFirma = ''; _pintarFacturas();
};

/* ── Subir factura ── */
var _factSubida = null;   /* { archivos: [{ blob, mime, nombre, url }] } mientras la ventana está abierta */

function _factArchivosElegidosHTML() {
  if (!_factSubida || !_factSubida.archivos.length) return '<div class="caja-tenue" style="font-size:12px">Ningún archivo todavía.</div>';
  return _factSubida.archivos.map(function(a, i) {
    var vista = a.mime === 'application/pdf'
      ? '<span class="fact-archivo"><i class="ti ti-file-type-pdf"></i> PDF</span>'
      : '<img class="pago-orden-mini" src="' + a.url + '" alt="" />';
    return '<div class="fact-elegido">' + vista + '<span class="fact-elegido-nombre">' + _escCaja(a.nombre) + '</span>' +
      '<button type="button" class="btn btn-sm" title="Quitar" onclick="quitarArchivoFactura(' + i + ')"><i class="ti ti-x"></i></button></div>';
  }).join('');
}
function _repintarElegidosFactura() {
  var cont = document.getElementById('fact-elegidos');
  if (cont) cont.innerHTML = _factArchivosElegidosHTML();
  var lleno = _factSubida && _factSubida.archivos.length >= _FACT_MAX_ARCHIVOS;
  ['fact-btn-camara', 'fact-btn-archivo'].forEach(function(id) { var b = document.getElementById(id); if (b) b.disabled = !!lleno; });
}
function _agregarArchivoFactura(blob, mime, nombre) {
  if (!_factSubida) return;
  if (_factSubida.archivos.length >= _FACT_MAX_ARCHIVOS) {
    if (typeof showNotif === 'function') showNotif('Máximo ' + _FACT_MAX_ARCHIVOS + ' archivos por factura');
    return;
  }
  _factSubida.archivos.push({ blob: blob, mime: mime, nombre: nombre, url: mime === 'application/pdf' ? '' : URL.createObjectURL(blob) });
  _repintarElegidosFactura();
}
function _soltarArchivosFactura() {
  if (!_factSubida) return;
  _factSubida.archivos.forEach(function(a) { if (a.url) URL.revokeObjectURL(a.url); });
  _factSubida = null;
}

window.quitarArchivoFactura = function(i) {
  if (!_factSubida || !_factSubida.archivos[i]) return;
  if (_factSubida.archivos[i].url) URL.revokeObjectURL(_factSubida.archivos[i].url);
  _factSubida.archivos.splice(i, 1);
  _repintarElegidosFactura();
};
window.tomarFotoFactura = async function() {
  if (!_factSubida || typeof pedirFoto !== 'function') return;
  var actual = _factSubida;
  var blob = await pedirFoto({ titulo: 'Foto de la factura', textoOk: 'Agregar foto' });
  if (blob && _factSubida === actual) _agregarArchivoFactura(blob, 'image/jpeg', 'Foto de la cámara');
};
/* "Subir archivo": PDF tal cual (hasta 10 MB) o imágenes (se comprimen) */
window.onArchivosFactura = async function(input) {
  var lista = Array.prototype.slice.call(input.files || []);
  input.value = '';
  var actual = _factSubida;
  for (var i = 0; i < lista.length; i++) {
    if (_factSubida !== actual || !actual) return;
    var a = lista[i];
    try {
      if (a.type === 'application/pdf' || /\.pdf$/i.test(a.name)) {
        if (a.size > _FACT_MAX_BYTES) { showNotif('"' + a.name + '" pesa más de 10 MB'); continue; }
        _agregarArchivoFactura(a, 'application/pdf', a.name);
      } else if (/^image\//.test(a.type)) {
        _agregarArchivoFactura(await comprimirImagenJPEG(a, _FOTO_MAX_ANCHO, _FOTO_CALIDAD), 'image/jpeg', a.name);
      } else {
        showNotif('"' + a.name + '" no es un PDF ni una imagen');
      }
    } catch (err) {
      showNotif(err.message || 'No se pudo procesar "' + a.name + '"');
    }
  }
};

window.subirFacturaSemana = function(idTienda, desde, btn) {
  var s = ((_factDatos && _factDatos.semanas) || []).find(function(x) { return x.id_tienda === idTienda && x.desde === desde; });
  if (!s || s.factura || s.estado !== 'pendiente') return;
  _soltarArchivosFactura();
  _factSubida = { archivos: [] };
  var actual = _factSubida;
  var hoy = hoyLima();
  var v = abrirVentanaConfirmar({
    titulo: 'Subir factura', icono: 'ti-file-invoice', botonOrigen: btn,
    infoHTML: '<strong>' + _escCaja(s.tienda) + '</strong> · semana del ' + _factSemanaTexto(s) + '<br>' +
      _factOrdenesTexto(s.ordenes) + ' · servicio de Velox <strong>' + _solesCaja(s.monto) + '</strong>',
    cuerpoHTML:
      '<div class="fact-form">' +
        '<label for="fact-numero">Número de factura</label>' +
        '<input id="fact-numero" class="search-box" maxlength="40" placeholder="Ej: F001-000123" autocomplete="off" />' +
        '<label for="fact-fecha">Fecha de emisión</label>' +
        '<input id="fact-fecha" type="date" class="search-box" max="' + hoy + '" value="' + hoy + '" />' +
        '<label>Archivo de la factura (PDF o foto, hasta ' + _FACT_MAX_ARCHIVOS + ')</label>' +
        '<div class="fact-botones">' +
          '<button type="button" class="btn btn-sm" id="fact-btn-camara" onclick="tomarFotoFactura()"><i class="ti ti-camera"></i> Tomar foto</button>' +
          '<label class="btn btn-sm" id="fact-btn-archivo" style="margin:0"><i class="ti ti-paperclip"></i> Subir archivo' +
            '<input type="file" accept="application/pdf,image/*" multiple style="display:none" onchange="onArchivosFactura(this)" /></label>' +
        '</div>' +
        '<div id="fact-elegidos">' + _factArchivosElegidosHTML() + '</div>' +
      '</div>',
    textoConfirmar: 'Guardar factura', claseConfirmar: 'btn-primary', textoEnCurso: 'Guardando…',
    onCancelar: function() { if (_factSubida === actual) _soltarArchivosFactura(); },
    onConfirmar: async function() {
      var numero = (document.getElementById('fact-numero').value || '').trim();
      var fecha = document.getElementById('fact-fecha').value;
      if (!numero) return { error: 'Escribí el número de factura.' };
      if (!fecha || fecha > hoyLima()) return { error: 'Elegí la fecha de emisión (no puede ser futura).' };
      if (!actual.archivos.length) return { error: 'Agregá el PDF o una foto de la factura.' };
      var r, j;
      try {
        r = await fetch(API + '/caja/facturas', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id_tienda: s.id_tienda, desde: s.desde, numero: numero, fecha_emision: fecha,
            archivos: actual.archivos.length, monto: s.monto }),
        });
        j = await r.json().catch(function() { return {}; });
      } catch (e) { return { error: 'Sin conexión: la factura no se guardó. Probá de nuevo.' }; }
      if (!r.ok) {
        if (j.montoCambio) renderFacturasCaja();
        return { error: j.error || 'No se pudo guardar la factura.' };
      }
      /* Guardada: los archivos a la cola (solo espera el guardado en el teléfono) */
      var archivos = actual.archivos.slice();
      for (var i = 0; i < archivos.length; i++) {
        try { await encolarArchivoFactura(j.id, archivos[i].blob, archivos[i].mime, s.tienda); }
        catch (e) { console.error('Cola de la factura:', e); }
      }
      if (_factSubida === actual) _soltarArchivosFactura();
      renderFacturasCaja();
      return { cerrar: true, aviso: 'Factura ' + numero + ' guardada · los archivos suben en segundo plano' };
    },
  });
  if (!v) { _soltarArchivosFactura(); return; }
  setTimeout(function() { var c = document.getElementById('fact-numero'); if (c) c.focus(); }, 0);
};

/* ── Deshacer (solo admin, con motivo) ── */
window.deshacerFacturaSemana = function(idFactura, btn) {
  var s = ((_factDatos && _factDatos.semanas) || []).find(function(x) { return x.factura && String(x.factura.id) === String(idFactura); });
  if (!s) return;
  abrirVentanaConfirmar({
    titulo: 'Deshacer la factura', icono: 'ti-arrow-back-up', botonOrigen: btn,
    infoHTML: 'Factura <strong>' + _escCaja(s.factura.numero) + '</strong> · ' + _escCaja(s.tienda) + ' · semana del ' + _factSemanaTexto(s),
    cuerpoHTML: 'La semana vuelve a "Pendiente de factura". La factura queda en el historial.' +
      '<label for="fact-motivo" style="display:block;margin-top:10px;font-size:12px;color:var(--color-text-secondary)">Motivo</label>' +
      '<input id="fact-motivo" class="search-box" style="width:100%" maxlength="300" placeholder="Ej: número equivocado" autocomplete="off" />',
    textoConfirmar: 'Deshacer', claseConfirmar: 'btn-danger', textoEnCurso: 'Deshaciendo…',
    onConfirmar: async function() {
      var motivo = (document.getElementById('fact-motivo').value || '').trim();
      if (motivo.length < 3) return { error: 'Escribí el motivo.' };
      try {
        var r = await fetch(API + '/caja/facturas/' + encodeURIComponent(idFactura) + '/deshacer', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ motivo: motivo }),
        });
        var j = await r.json().catch(function() { return {}; });
        if (!r.ok) return { error: j.error || 'No se pudo deshacer.' };
      } catch (e) { return { error: 'Sin conexión. Probá de nuevo.' }; }
      renderFacturasCaja();
      return { cerrar: true, aviso: 'Factura ' + s.factura.numero + ' deshecha' };
    },
  });
  setTimeout(function() { var c = document.getElementById('fact-motivo'); if (c) c.focus(); }, 0);
};

/* "Abrir" del aviso "el monto cambió después de facturar": la pestaña
   Facturas, en esa semana, con la tienda en el buscador */
var _factAbrirAlEntrar = null;
window.abrirFacturaDesdeAviso = function(idTienda, lunes, nombre) {
  if (!document.getElementById('tab-facturas')) {
    _factAbrirAlEntrar = { id: idTienda, lunes: lunes, nombre: nombre };
    if (typeof showPage === 'function') showPage('caja');
    return;
  }
  var btn = document.getElementById('caja-tab-facturas');
  cambiarTab('facturas', btn, true);
  _factPer = lunes ? { modo: 'periodo', tipo: 'rango', desde: lunes, hasta: _factSumarDias(lunes, 6) } : { modo: 'todos', tipo: '', desde: '', hasta: '' };
  factFiltroEstado('todas');
  var b = document.getElementById('fact-buscar');
  if (b && nombre) b.value = nombre;
  if (idTienda && lunes) _factAbiertas[idTienda + '|' + lunes] = { ordenes: null, error: false };
  _pintarFiltroFacturas();
  renderFacturasCaja();
};
function _abrirFacturaPendiente() {
  if (!_factAbrirAlEntrar) return;
  var ir = _factAbrirAlEntrar;
  _factAbrirAlEntrar = null;
  abrirFacturaDesdeAviso(ir.id, ir.lunes, ir.nombre);
}

/* Llegó un archivo de una factura: la lista lo muestra sin esperar el refresco */
window.addEventListener('velox:foto-subida', function(e) {
  if (e.detail && e.detail.tipo === 'archivo_factura' && _factVisible()) renderFacturasCaja();
});
