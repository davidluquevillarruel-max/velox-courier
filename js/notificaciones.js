/* ============================================================
   notificaciones.js — Botón "Notificaciones" del menú (admin y
   operador): contador rojo + panel "Para revisar".
   · No entregado                  → ícono ✕ en rojo
   · Entregado con Pago tienda     → ícono de tienda en ámbar
   · Reasignación aceptada (info)  → ícono de moto en verde
   "Abrir" lleva a Todos los pedidos con esa orden abierta en
   "Actualizar orden", sin marcar nada. El aviso queda revisado PARA
   TODOS recién cuando alguien GUARDA esa orden en "Actualizar orden"
   (desde el aviso o desde cualquier otro lado); cerrar sin guardar lo
   deja en la campana.
   El servidor esconde solo los que ya no aplican (la orden cambió).
   Contador: cada 20 s mientras la pestaña está a la vista.

   La TIENDA y el MOTORIZADO (D-041) tienen el mismo botón, siempre
   visible, con los avisos de SU Caja (pago aprobado / rechazado con el
   motivo, ajuste que tienen que pagar: "Abrir" lleva a su Caja en ese
   día). El MOTORIZADO además, con SUS avisos, que salen de GET /reasignaciones/mias
   (js/reasignaciones.js, panelNotificacionesMotoHTML): pedidos que le
   llegaron para aceptar (No / Sí, la acepto) y las respuestas a lo que
   él mandó ("X aceptó" / "X no aceptó", con "Entendido"). El contador
   se repinta cada vez que se leen (también con el refresco de 8 s de
   "Mis entregas de hoy", evento velox:reasignaciones-leidas).
   ============================================================ */

var _AVISOS_REFRESCO_MS = 20000;
var _avisosTimer = null;
var _avisosLista = [];
var _avisosCaja = [];      /* los de la Caja (D-041): pago en revisión y ajustes */
var _avisosTotal = 0;

function _avisosEsGestor() {
  var s = typeof _obtenerSesion === 'function' ? _obtenerSesion() : null;
  return !!s && (s.rol === 'admin' || s.rol === 'operador');
}

/* La tienda y el moto: sus avisos de la Caja (D-041) */
function _avisosEsDuenio() {
  var s = typeof _obtenerSesion === 'function' ? _obtenerSesion() : null;
  return !!s && (s.rol === 'tienda' || s.rol === 'motorizado');
}
function _avisosEsMoto() {
  var s = typeof _obtenerSesion === 'function' ? _obtenerSesion() : null;
  return !!s && s.rol === 'motorizado';
}

function _escAvisos(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* 'YYYY-MM-DD HH:mm:ss' → 'dd/mm HH:mm' */
function _fechaAviso(s) {
  if (!s) return '';
  var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/);
  if (!m) return s;
  return m[3] + '/' + m[2] + (m[4] ? ' ' + m[4] + ':' + m[5] : '');
}

/* ── Contador ─────────────────────────────────────────────── */

function _pintarContadorAvisos(total) {
  _avisosTotal = total;
  var c = document.getElementById('nav-notif-contador');
  if (c) {
    c.textContent = total > 99 ? '99+' : String(total);
    c.style.display = total > 0 ? '' : 'none';
  }
  /* En el celular el menú está escondido: un punto rojo en la hamburguesa */
  var h = document.getElementById('hamburger-btn');
  if (h) h.classList.toggle('con-avisos', total > 0);
}

/* forzar: después de una acción del usuario (guardar), aunque la
   pestaña figure escondida; el sondeo de 20 s no lee si no se ve */
async function _refrescarContadorAvisos(forzar) {
  if (document.hidden && forzar !== true) return;
  if (_avisosEsDuenio()) {
    /* El moto: al terminar dispara velox:reasignaciones-leidas → _pintarAvisosDuenio */
    if (_avisosEsMoto() && typeof cargarReasignacionesMias === 'function') cargarReasignacionesMias();
    try {
      var rc = await fetch(API + '/caja/avisos');
      if (rc.ok) _avisosCaja = await rc.json();
    } catch (e) { /* sin señal: se reintenta en el próximo ciclo */ }
    _pintarAvisosDuenio();
    return;
  }
  try {
    var rs = await Promise.all([fetch(API + '/notificaciones/total'), fetch(API + '/caja/avisos')]);
    if (!rs[0].ok) return;
    var d = await rs[0].json();
    if (rs[1].ok) _avisosCaja = await rs[1].json();
    _pintarContadorAvisos((d.total || 0) + _avisosCaja.length);
    /* Con el panel abierto, la lista también se mantiene al día */
    var panel = document.getElementById('notif-panel');
    if (panel && panel.style.display !== 'none') _cargarAvisos(false);
  } catch (e) { /* sin señal: se reintenta en el próximo ciclo */ }
}

/* ── Panel ────────────────────────────────────────────────── */

window.togglePanelNotificaciones = function() {
  var panel = document.getElementById('notif-panel');
  if (!panel) return;
  if (panel.style.display !== 'none') { cerrarPanelNotificaciones(); return; }
  panel.style.display = 'flex';
  document.getElementById('notif-capa').style.display = 'block';
  document.addEventListener('keydown', _escPanelAvisos);
  if (_avisosEsDuenio()) {
    _pintarAvisosDuenio();        /* lo último que se leyó, al instante */
    _refrescarContadorAvisos();   /* y lo fresco cuando llegue */
    return;
  }
  _cargarAvisos(true);
};

/* Contador y (si está abierto) panel de la tienda / del moto, con lo que
   ya se leyó (los avisos de la Caja y, del moto, js/reasignaciones.js):
   no va al servidor */
function _pintarAvisosDuenio() {
  var esMoto = _avisosEsMoto() && typeof totalNotificacionesMoto === 'function';
  var nMoto = esMoto ? totalNotificacionesMoto() : 0;
  var total = nMoto + _avisosCaja.length;
  _pintarContadorAvisos(total);
  var panel = document.getElementById('notif-panel');
  if (!panel || panel.style.display === 'none') return;
  var cuerpo = _avisosCaja.map(_avisoCajaHTML).join('');
  if (esMoto && (nMoto || !cuerpo)) cuerpo += panelNotificacionesMotoHTML();
  if (!cuerpo) cuerpo = '<div class="aviso-vacio"><i class="ti ti-circle-check"></i> No tenés notificaciones.</div>';
  var html = _cabezaPanelAvisos('Notificaciones', total) +
    '<div class="notif-panel-lista">' + cuerpo + '</div>';
  if (panel._ultimoHtml === html) return;
  panel._ultimoHtml = html;
  panel.innerHTML = html;
}

function _cabezaPanelAvisos(titulo, n) {
  return '<div class="notif-panel-head">' +
      '<span><i class="ti ti-bell"></i> ' + titulo +
        (n ? ' <span class="nav-contador">' + n + '</span>' : '') +
      '</span>' +
      '<button type="button" class="btn btn-sm" onclick="cerrarPanelNotificaciones()" aria-label="Cerrar"><i class="ti ti-x"></i></button>' +
    '</div>';
}

window.cerrarPanelNotificaciones = function() {
  var panel = document.getElementById('notif-panel');
  if (panel) panel.style.display = 'none';
  var capa = document.getElementById('notif-capa');
  if (capa) capa.style.display = 'none';
  document.removeEventListener('keydown', _escPanelAvisos);
};

function _escPanelAvisos(e) {
  if (e.key === 'Escape') cerrarPanelNotificaciones();
}

async function _cargarAvisos(inicial) {
  var panel = document.getElementById('notif-panel');
  if (!panel) return;
  if (inicial) _pintarPanelAvisos(null);
  try {
    var rs = await Promise.all([fetch(API + '/notificaciones'), fetch(API + '/caja/avisos')]);
    if (!rs[0].ok) throw new Error();
    _avisosLista = await rs[0].json();
    if (rs[1].ok) _avisosCaja = await rs[1].json();
    _pintarContadorAvisos(_avisosLista.length + _avisosCaja.length);
    _pintarPanelAvisos(_avisosLista);
  } catch (e) {
    if (inicial) _pintarPanelAvisos('error');
  }
}

var _AVISO_TIPOS = {
  no_entregado: { clase: 'aviso-rojo',  icono: 'ti-x',              titulo: 'No entregado' },
  pago_tienda:  { clase: 'aviso-ambar', icono: 'ti-building-store', titulo: 'Pago tienda' },
  reasignacion: { clase: 'aviso-verde', icono: 'ti-motorbike',      titulo: 'Reasignación' },
  observacion:  { clase: 'aviso-azul',  icono: 'ti-message-2',      titulo: 'Observación' },
};

/* Extracto de una nota larga: corta en una palabra y agrega "…" */
function _recortarAviso(texto, max) {
  texto = String(texto || '');
  if (texto.length <= max) return texto;
  var corte = texto.lastIndexOf(' ', max);
  return texto.slice(0, corte > max * 0.6 ? corte : max) + '…';
}

function _avisoHTML(a) {
  var t = _AVISO_TIPOS[a.tipo] || { clase: '', icono: 'ti-bell', titulo: a.tipo };
  var cliente = a.dest_nombre ? _escAvisos(a.dest_nombre) : 'Sin nombre';
  var principal, detalle, extracto = '';
  if (a.tipo === 'observacion') {
    /* "ALEX agregó una observación · #C-1095 · Berth A" y abajo la última
       nota (el aviso es uno por orden y guarda la última: autor, detalle) */
    principal = '<strong>' + _escAvisos(a.autor || a.motorizado || 'El motorizado') + '</strong> agregó una observación · #' +
                _escAvisos(a.codigo) + ' · <strong>' + cliente + '</strong>';
    if (a.detalle) extracto = '<span class="aviso-extracto">“' + _escAvisos(_recortarAviso(a.detalle, 140)) + '”</span>';
    detalle = [_escAvisos(a.distrito)];
  } else if (a.tipo === 'reasignacion') {
    principal = '<strong>' + _escAvisos(a.moto_de || '—') + '</strong> pasó #' + _escAvisos(a.codigo) +
                ' a <strong>' + _escAvisos(a.moto_para || '—') + '</strong>';
    detalle = [cliente, _escAvisos(a.distrito)];
  } else {
    principal = t.titulo + ' · <strong>' + cliente + '</strong>';
    detalle = ['#' + _escAvisos(a.codigo), _escAvisos(a.distrito)];
    if (a.metodo_pago === 'contraentrega') detalle.push('<span class="aviso-nowrap">S/ ' + (parseFloat(a.monto_cobrado) || 0).toFixed(2) + '</span>');
    if (a.motorizado) detalle.push('<span class="aviso-nowrap"><i class="ti ti-motorbike"></i> ' + _escAvisos(a.motorizado) + '</span>');
  }
  detalle.push('<span class="aviso-nowrap">' + _fechaAviso(a.creada_en) + '</span>');
  return '<button type="button" class="aviso-item" onclick="abrirAviso(' + a.id + ')">' +
      '<span class="aviso-icono ' + t.clase + '"><i class="ti ' + t.icono + '"></i></span>' +
      '<span class="aviso-texto">' +
        '<span class="aviso-principal">' + principal + '</span>' +
        extracto +
        '<span class="aviso-detalle">' + detalle.filter(Boolean).join(' · ') + '</span>' +
      '</span>' +
      '<span class="aviso-abrir">Abrir <i class="ti ti-chevron-right"></i></span>' +
    '</button>';
}

/* ── Avisos de la Caja (D-041, GET /caja/avisos) ──
   Gestores: "ALEX subió un pago de S/ x del 05/11" (se cierra al aprobar
   o rechazar) y los AJUSTES (se cierran solos cuando se pagan, o con
   "Entendido"). "Abrir" lleva a la Caja, a ese día. */
var _AVISO_CAJA_TIPOS = {
  pago_en_revision: { clase: 'aviso-ambar', icono: 'ti-hourglass',     titulo: 'Pago en revisión' },
  ajuste:           { clase: 'aviso-ambar', icono: 'ti-scale',         titulo: 'Ajuste' },
  pago_aprobado:    { clase: 'aviso-verde', icono: 'ti-circle-check',  titulo: 'Pago aprobado' },
  pago_rechazado:   { clase: 'aviso-rojo',  icono: 'ti-circle-x',      titulo: 'Pago rechazado' },
  /* Solo el admin: el monto de una semana facturada cambió (js/facturas.js) */
  factura_cambio:   { clase: 'aviso-ambar', icono: 'ti-file-alert',    titulo: 'Factura' },
};
function _avisoCajaHTML(a) {
  var t = _AVISO_CAJA_TIPOS[a.tipo] || { clase: '', icono: 'ti-cash', titulo: 'Caja' };
  /* Al gestor le dice de quién es; la tienda / el moto ya sabe */
  var quien = a.nombre && _avisosEsGestor() ? (a.lado === 'moto' ? 'Moto ' : 'Tienda ') + _escAvisos(a.nombre) : '';
  var detalle = [quien, a.fecha ? (a.tipo === 'factura_cambio' ? 'semana del ' : 'día ') + _fechaAviso(a.fecha).slice(0, 5) : '',
    '<span class="aviso-nowrap">' + _fechaAviso(a.creada_en) + '</span>'].filter(Boolean);
  /* El gestor cierra a mano solo los de ajuste; el dueño, los suyos */
  var cerrar = (!_avisosEsGestor() || a.tipo === 'ajuste' || a.tipo === 'factura_cambio')
    ? '<button type="button" class="btn btn-sm" onclick="vistoAvisoCaja(\'' + _escAvisos(a.id) + '\')">Entendido</button>' : '';
  var abrir = '<button type="button" class="btn btn-sm" onclick="abrirAvisoCaja(\'' + _escAvisos(a.id) + '\')">Abrir <i class="ti ti-chevron-right"></i></button>';
  return '<div class="aviso-item aviso-item-caja">' +
      '<span class="aviso-icono ' + t.clase + '"><i class="ti ' + t.icono + '"></i></span>' +
      '<span class="aviso-texto">' +
        /* El texto ya dice qué es ("Ajuste del 05/11 …"); el título va solo si no lo dice */
        '<span class="aviso-principal">' + (String(a.detalle || '').indexOf(t.titulo) === 0 ? '' : t.titulo + ' · ') +
          _escAvisos(a.detalle || '') + '</span>' +
        '<span class="aviso-detalle">' + detalle.join(' · ') + '</span>' +
      '</span>' +
      '<span class="aviso-caja-botones">' + abrir + cerrar + '</span>' +
    '</div>';
}
window.abrirAvisoCaja = function(idAviso) {
  /* id BIGINT: mssql lo manda como texto */
  var a = _avisosCaja.find(function(x) { return String(x.id) === String(idAviso); });
  if (!a) return;
  cerrarPanelNotificaciones();
  if (a.tipo === 'factura_cambio') {
    if (typeof abrirFacturaDesdeAviso === 'function') abrirFacturaDesdeAviso(a.id_tienda, a.fecha || '', a.nombre || '');
    return;
  }
  if (typeof abrirDuenioDesdeAviso === 'function') {
    abrirDuenioDesdeAviso(a.lado, a.lado === 'moto' ? a.id_motorizado : a.id_tienda, a.fecha || '', a.nombre || '');
  }
};
window.vistoAvisoCaja = async function(idAviso) {
  try {
    await fetch(API + '/caja/avisos/' + idAviso + '/visto', { method: 'POST' });
  } catch (e) { /* sin señal: queda para la próxima */ }
  _avisosCaja = _avisosCaja.filter(function(x) { return String(x.id) !== String(idAviso); });
  if (_avisosEsGestor()) { _pintarContadorAvisos(_avisosLista.length + _avisosCaja.length); _pintarPanelAvisos(_avisosLista); }
  else if (typeof _pintarAvisosDuenio === 'function') _pintarAvisosDuenio();
};

function _pintarPanelAvisos(lista) {
  var panel = document.getElementById('notif-panel');
  if (!panel) return;
  var cuerpo;
  if (lista === null) cuerpo = '<div class="aviso-vacio"><i class="ti ti-loader"></i> Cargando…</div>';
  else if (lista === 'error') cuerpo = '<div class="aviso-vacio" style="color:var(--color-red-text)">No se pudieron cargar los avisos.</div>';
  else if (!lista.length && !_avisosCaja.length) cuerpo = '<div class="aviso-vacio"><i class="ti ti-circle-check"></i> No hay nada para revisar.</div>';
  else cuerpo = _avisosCaja.map(_avisoCajaHTML).join('') + lista.map(_avisoHTML).join('');

  var html = _cabezaPanelAvisos('Para revisar', Array.isArray(lista) ? lista.length + _avisosCaja.length : 0) +
    '<div class="notif-panel-lista">' + cuerpo + '</div>';
  /* El refresco no repinta si nada cambió (no se pierde el scroll) */
  if (panel._ultimoHtml === html) return;
  panel._ultimoHtml = html;
  panel.innerHTML = html;
}

/* "Abrir": solo lleva a la orden. El aviso NO se marca acá: sigue en la
   campana hasta que alguien guarda "Actualizar orden" de esa orden
   (marcarAvisosOrdenRevisados, abajo). Cerrar sin guardar lo deja. */
window.abrirAviso = async function(idAviso) {
  try {
    var r = await fetch(API + '/notificaciones/' + idAviso);
    var d = await r.json().catch(function() { return {}; });
    if (!r.ok) throw new Error(d.error || 'No se pudo abrir el aviso');

    cerrarPanelNotificaciones();
    if (d.yaRevisada) {
      /* El panel tenía hasta 20 s de atraso: otro ya guardó la orden */
      _avisosLista = _avisosLista.filter(function(a) { return a.id !== idAviso; });
      _pintarContadorAvisos(_avisosLista.length);
      _pintarPanelAvisos(_avisosLista);
      if (typeof showNotif === 'function') {
        showNotif((d.revisadaPor ? d.revisadaPor : 'Otro usuario') + ' ya revisó este aviso', 4000);
      }
    }

    showPage('pedidos');
    if (typeof abrirActualizarEstadoOrden === 'function') abrirActualizarEstadoOrden(d.id_orden);
  } catch (err) {
    if (typeof showNotif === 'function') showNotif(err.message, 5000);
  }
};

/* Lo llama guardarActualizarEstadoOrden (js/motorizados.js) cuando los
   PATCH salieron bien, venga de donde venga el modal: guardar = revisada.
   Sin await del lado de quien guarda: si falla (sin señal), la orden ya
   quedó guardada y el aviso sigue en la campana para la próxima. */
window.marcarAvisosOrdenRevisados = async function(idOrden) {
  if (!idOrden || !_avisosEsGestor()) return;
  try {
    var r = await fetch(API + '/notificaciones/orden/' + idOrden + '/revisar', { method: 'POST' });
    if (!r.ok) return;
    var d = await r.json().catch(function() { return {}; });
    if (!d.marcadas) return;
    _avisosLista = _avisosLista.filter(function(a) { return String(a.id_orden) !== String(idOrden); });
    _refrescarContadorAvisos(true);
  } catch (e) { /* sin señal: el aviso queda, se revisa al guardar de nuevo */ }
};

/* ── Arranque ─────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', function() {
  if (!_avisosEsGestor() && !_avisosEsDuenio()) return;
  if (_avisosEsMoto()) {
    /* Cada lectura de /reasignaciones/mias (este botón, o el refresco de
       "Mis entregas de hoy") repinta contador y panel */
    window.addEventListener('velox:reasignaciones-leidas', _pintarAvisosDuenio);
    /* Aceptó, rechazó, canceló o mandó algo: leer de nuevo */
    window.addEventListener('velox:reasignaciones', _refrescarContadorAvisos);
  }
  var nav = document.getElementById('nav-notificaciones');
  if (nav) nav.style.display = '';
  _refrescarContadorAvisos();
  _avisosTimer = setInterval(_refrescarContadorAvisos, _AVISOS_REFRESCO_MS);
  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) _refrescarContadorAvisos();
  });
});
