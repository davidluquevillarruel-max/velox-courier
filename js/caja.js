/* ============================================================
   caja.js — Módulo de Caja
   El cálculo de la plata está en el servidor (server/caja-motor.js);
   acá solo se pinta.
   ============================================================ */
var API = '/api';
var _cajaFiltroDesde = '';
var _cajaFiltroHasta = '';
var _cajaFiltroPago  = 'pendientes';
var _motoFiltroDesde = '';
var _motoFiltroHasta = '';
var _motoFiltroPago  = 'pendientes';

function _fechaDisplayCaja(f) {
  if (!f) return '—';
  var p = (f.substring?f:String(f)).substring(0,10).split('-');
  var meses = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  return p[2]+' '+meses[parseInt(p[1])-1]+' '+p[0];
}

/* ── Rangos rápidos (mismo cálculo que en Clientes: semana lunes-sábado) ── */
function _formatFechaCaja(d) {
  var mm = ('0'+(d.getMonth()+1)).slice(-2);
  var dd = ('0'+d.getDate()).slice(-2);
  return d.getFullYear() + '-' + mm + '-' + dd;
}

function _lunesDeSemanaCaja(d) {
  var dia = d.getDay(); /* 0=domingo,1=lunes,...,6=sábado */
  var offset = dia === 0 ? -6 : 1 - dia;
  var lunes = new Date(d);
  lunes.setDate(d.getDate() + offset);
  return lunes;
}

function _rangoSemanaActualCaja() {
  var hoy = new Date();
  var lunes = _lunesDeSemanaCaja(hoy);
  var sabado = new Date(lunes);
  sabado.setDate(lunes.getDate() + 5);
  var fin = hoy > sabado ? sabado : hoy;
  return { desde: _formatFechaCaja(lunes), hasta: _formatFechaCaja(fin) };
}

function _rangoSemanaPasadaCaja() {
  var hoy = new Date();
  var lunesEsta = _lunesDeSemanaCaja(hoy);
  var lunesPasada = new Date(lunesEsta);
  lunesPasada.setDate(lunesEsta.getDate() - 7);
  var sabadoPasada = new Date(lunesPasada);
  sabadoPasada.setDate(lunesPasada.getDate() + 5);
  return { desde: _formatFechaCaja(lunesPasada), hasta: _formatFechaCaja(sabadoPasada) };
}

function _rangoMesActualCaja() {
  var hoy = new Date();
  var inicio = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  return { desde: _formatFechaCaja(inicio), hasta: _formatFechaCaja(hoy) };
}

function _rangoMesPasadoCaja() {
  var hoy = new Date();
  var inicio = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  var fin    = new Date(hoy.getFullYear(), hoy.getMonth(), 0); /* día 0 = último día del mes anterior */
  return { desde: _formatFechaCaja(inicio), hasta: _formatFechaCaja(fin) };
}

function _rangoPorTipoCaja(tipo) {
  if (tipo === 'semana')             return _rangoSemanaActualCaja();
  if (tipo === 'semana-pasada')      return _rangoSemanaPasadaCaja();
  if (tipo === 'mes')                return _rangoMesActualCaja();
  if (tipo === 'mes-pasado')         return _rangoMesPasadoCaja();
  return null;
}

/* prefijo: 'tiendas' | 'liquidez' | 'motos' — ids esperados: btn-<tipo>-<prefijo> */
function _marcarBotonActivoCaja(prefijo, tipo) {
  ['semana','semana-pasada','mes','mes-pasado'].forEach(function(t) {
    var el = document.getElementById('btn-'+t+'-'+prefijo);
    if (el) el.classList.toggle('active', tipo === t);
  });
}

/* ── Tabs ── */
window.cambiarTab = function(id, btn) {
  ['tiendas','liquidez','motorizados'].forEach(function(t){
    var el = document.getElementById('tab-'+t);
    if (el) el.style.display = 'none';
  });
  document.querySelectorAll('.caja-tab').forEach(function(b){ b.classList.remove('active'); });
  var target = document.getElementById('tab-'+id);
  if (target) target.style.display = 'block';
  if (btn) btn.classList.add('active');
  if (id === 'liquidez')    renderLiquidez();
  if (id === 'motorizados') renderMotosCaja();
  if (id === 'tiendas')     renderTiendasCaja();
};

/* ════════════════════════════════════════════
   FILTRO DE PERÍODOS de Tiendas y Motorizados (el mismo componente que
   Gestión / Motorizado: js/filtro-periodo.js). UN solo estado para las
   dos pestañas: el período y el día elegidos se mantienen al pasar de
   una a la otra. Liquidez sigue con su filtro propio.
   · modo 'todos' = todos los registros (sin fecha; así arranca, como
     antes), 'dias' = los últimos 7 días con órdenes, 'periodo' = un
     botón o desde–hasta.
   · Con un período, abajo: "Todo el período" + un día por pestaña (los
     que tienen órdenes en la Caja, GET /caja/dias) con ✓ si ese día no
     queda nada pendiente (para todas las tiendas / motos, o para la
     única cuyo detalle está abierto).
   · El rango elegido (el día, o todo el período) pasa a _cajaFiltroDesde
     / _cajaFiltroHasta y _motoFiltroDesde / _motoFiltroHasta, que son
     los que ya usan la lista, los cuadros, el detalle, el reporte y
     "Marcar pagado": esa lógica no cambió.
════════════════════════════════════════════ */
var _cajaPer = { modo: 'todos', tipo: '', desde: '', hasta: '', dia: '',
                 dias: { tienda: null, moto: null }, firmaDias: { tienda: '', moto: '' } };

function _cajaLadoVisible() {
  var m = document.getElementById('tab-motorizados');
  return m && m.style.display !== 'none' ? 'moto' : 'tienda';
}
function _sufijoCaja(lado) { return lado === 'moto' ? 'motos' : 'tiendas'; }

function _aplicarRangoCaja() {
  var todos = _cajaPer.modo === 'todos';
  var d = todos ? '' : (_cajaPer.dia || _cajaPer.desde);
  var h = todos ? '' : (_cajaPer.dia || _cajaPer.hasta);
  _cajaFiltroDesde = d; _cajaFiltroHasta = h;
  _motoFiltroDesde = d; _motoFiltroHasta = h;
}

/* El ✓ de los días: de la única tienda / moto con el detalle abierto, o de todos */
function _idDetalleUnicoCaja(lado) {
  var ids = Object.keys(lado === 'moto' ? _motoDetalles : _cajaDetallesTienda);
  return ids.length === 1 ? ids[0] : null;
}

function _pintarFiltroCaja() {
  ['tienda', 'moto'].forEach(function(lado) {
    var barra = document.getElementById('caja-filtro-' + _sufijoCaja(lado));
    if (barra) barra.innerHTML = filtroPeriodoBarraHTML({
      id: 'caja-per-' + _sufijoCaja(lado), modo: _cajaPer.modo, tipo: _cajaPer.tipo,
      desde: _cajaPer.desde, hasta: _cajaPer.hasta,
      onDias: 'cajaPeriodoDias', onPeriodo: 'cajaPeriodo', onTodos: 'cajaPeriodoTodos',
    });
    _pintarDiasCaja(lado);
  });
}

function _pintarDiasCaja(lado) {
  var cont = document.getElementById('caja-dias-' + _sufijoCaja(lado));
  if (!cont) return;
  if (_cajaPer.modo === 'todos') { cont.innerHTML = ''; return; }
  var info = _cajaPer.dias[lado];
  if (!info) { cont.innerHTML = '<div class="caja-dias-nota">Cargando días…</div>'; return; }
  var dias = info.dias || [];
  if (!dias.length) {
    cont.innerHTML = '<div class="caja-dias-nota">Sin órdenes en la Caja en este período.</div>';
    return;
  }
  var items = [{
    etiqueta: 'Todo el período', activo: !_cajaPer.dia, onclick: "cajaElegirDia('')",
    marca: dias.every(function(d) { return !d.pendiente; }),
    titulo: _fechaDisplayCaja(_cajaPer.desde) + ' al ' + _fechaDisplayCaja(_cajaPer.hasta),
  }];
  dias.forEach(function(d) {
    items.push({
      etiqueta: _fechaDisplayCaja(d.fecha), activo: _cajaPer.dia === d.fecha,
      onclick: "cajaElegirDia('" + d.fecha + "')", marca: !d.pendiente,
      titulo: d.pedidos + (d.pedidos === 1 ? ' orden' : ' órdenes') + (d.pendiente ? ' · con saldo pendiente' : ' · nada pendiente'),
    });
  });
  var quien = info.nombre ? 'de ' + info.nombre : (lado === 'moto' ? 'de todos los motorizados' : 'de todas las tiendas');
  cont.innerHTML = pestanasDiasHTML(items) +
    '<div class="caja-dias-nota"><i class="ti ti-circle-check" style="color:var(--color-green)"></i> = no queda nada pendiente ' +
    _escCaja(quien) + '</div>';
  /* En el celular las pestañas se deslizan: la elegida, a la vista (solo
     se mueve la fila, no la página) */
  var fila = cont.querySelector('.dias-tabs'), activa = cont.querySelector('.dia-tab.active');
  if (fila && activa) fila.scrollLeft = Math.max(0, activa.offsetLeft - fila.offsetLeft - 16);
}

/* Lee los días del período (GET /caja/dias) y repinta las pestañas solo
   si algo cambió (lo llaman los refrescos de la lista y abrir / cerrar
   un detalle) */
async function _cargarDiasCaja(lado) {
  if (_cajaPer.modo === 'todos' || lado !== _cajaLadoVisible()) return;
  var id = _idDetalleUnicoCaja(lado);
  var clave = lado + '|' + _cajaPer.desde + '|' + _cajaPer.hasta + '|' + (id || '');
  try {
    var r = await fetch(API + '/caja/dias?lado=' + lado + '&desde=' + _cajaPer.desde + '&hasta=' + _cajaPer.hasta + (id ? '&id=' + id : ''));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var j = await r.json();
    /* El período o el detalle abierto cambiaron mientras tanto */
    if (clave !== lado + '|' + _cajaPer.desde + '|' + _cajaPer.hasta + '|' + (_idDetalleUnicoCaja(lado) || '')) return;
    var fila = id && (lado === 'moto'
      ? (_motoResumen && _motoResumen.motorizados.find(function(x) { return String(x.id) === String(id); }))
      : (_cajaResumenTiendas && _cajaResumenTiendas.tiendas.find(function(x) { return String(x.id) === String(id); })));
    j.nombre = fila ? (lado === 'moto' ? fila.motorizado : fila.tienda) : '';
    var firma = JSON.stringify(j);
    if (firma === _cajaPer.firmaDias[lado]) return;
    _cajaPer.firmaDias[lado] = firma;
    _cajaPer.dias[lado] = j;
    _pintarDiasCaja(lado);
  } catch (err) { console.error('Días de la Caja:', err); }
}

function _ponerPeriodoCaja(p) {
  _cajaPer.modo = p.modo; _cajaPer.tipo = p.tipo || '';
  _cajaPer.desde = p.desde || ''; _cajaPer.hasta = p.hasta || '';
  _cajaPer.dia = '';  /* al cambiar de período, "Todo el período" */
  _cajaPer.dias = { tienda: null, moto: null };
  _cajaPer.firmaDias = { tienda: '', moto: '' };
  _aplicarRangoCaja();
  _pintarFiltroCaja();
  _recargarListaCaja();
}

function _recargarListaCaja() {
  if (_cajaLadoVisible() === 'moto') renderMotosCaja(); else renderTiendasCaja();
}

/* Botones del filtro (onclick de filtroPeriodoBarraHTML) */
window.cajaPeriodo = function(tipo) {
  var r = leerRangoFiltroPeriodo('caja-per-' + _sufijoCaja(_cajaLadoVisible()), tipo);
  if (!r) return;
  _ponerPeriodoCaja({ modo: 'periodo', tipo: tipo, desde: r.desde, hasta: r.hasta });
};
window.cajaPeriodoDias = async function() {
  var hoy = hoyLima();
  try {
    var r = await fetch(API + '/caja/dias?lado=' + _cajaLadoVisible() + '&hasta=' + hoy);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var j = await r.json();
    _ponerPeriodoCaja({ modo: 'dias', desde: j.desde || hoy, hasta: hoy });
  } catch (err) {
    console.error('Últimos 7 días:', err);
    if (typeof showNotif === 'function') showNotif('No se pudieron leer los últimos días con órdenes');
  }
};
window.cajaPeriodoTodos = function() { _ponerPeriodoCaja({ modo: 'todos' }); };

/* Una pestaña: un día, o '' = todo el período */
window.cajaElegirDia = function(fecha) {
  _cajaPer.dia = fecha || '';
  _aplicarRangoCaja();
  _pintarDiasCaja('tienda'); _pintarDiasCaja('moto');
  _recargarListaCaja();
};

/* "del 04/12" · "del 01/12 al 07/12" · "de todas las fechas" (Marcar pagado) */
function _rangoTextoCaja(d, h) {
  if (!d && !h) return 'de todas las fechas';
  if (!h || d === h) return 'del ' + _ddmmCaja(d || h);
  if (!d) return 'hasta el ' + _ddmmCaja(h);
  return 'del ' + _ddmmCaja(d) + ' al ' + _ddmmCaja(h);
}

/* Pendientes / Pagados / Todos */
window.filtroPagoTiendas = function(estado) {
  _cajaFiltroPago = estado;
  ['pendientes','pagados','todos'].forEach(function(e) {
    var b = document.getElementById('btn-pago-'+e);
    if (b) b.classList.toggle('active', e === estado);
  });
  renderTiendasCaja();
};

/* ════════════════════════════════════════════
   TAB TIENDAS
   El cálculo (delivery, retenido, saldo) lo hace el servidor con el
   motor (server/caja-motor.js); acá solo se pinta. El saldo de un día
   pagado es el guardado al pagar, no se recalcula. El detalle por pedido se abre inline debajo de la
   tienda (ojito) y queda abierto entre refrescos.
════════════════════════════════════════════ */
var _cajaResumenTiendas = null;   /* última respuesta de GET /caja/tiendas */
var _cajaDetallesTienda = {};     /* idTienda → respuesta de /detalle (las abiertas) */
var _cajaFirmaTiendas   = '';
var _cajaSecTiendas     = 0;

function _escCaja(s) {
  return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function _solesCaja(v) { return 'S/ ' + Math.abs(parseFloat(v) || 0).toFixed(2); }

function _paramsCajaTiendas() {
  var p = ['estado=' + _cajaFiltroPago];
  if (_cajaFiltroDesde) p.push('desde=' + _cajaFiltroDesde);
  if (_cajaFiltroHasta) p.push('hasta=' + _cajaFiltroHasta);
  return '?' + p.join('&');
}

/* Saldo con su sentido: > 0 nos debe (verde) · < 0 le debemos (ámbar) */
function _saldoCajaHTML(saldo, grande) {
  saldo = parseFloat(saldo) || 0;
  var clase = saldo > 0 ? 'pos' : saldo < 0 ? 'neg' : 'cero';
  var texto = saldo > 0 ? 'nos debe' : saldo < 0 ? 'le debemos' : 'saldado';
  if (!grande) {
    return '<span class="caja-saldo ' + clase + '" style="font-size:12px">' + (saldo < 0 ? '− ' : '') + _solesCaja(saldo) +
      ' <span style="font-weight:500">· ' + texto + '</span></span>';
  }
  return '<div class="caja-saldo ' + clase + '">' + _solesCaja(saldo) + '<small>' + texto + '</small></div>';
}

var _MEDIO_PAGO_CAJA = {
  'yape-motorizado': 'Yape moto', 'efectivo-motorizado': 'Efectivo moto',
  'pago-tienda': 'Pago tienda', 'pago-empresa': 'Pago Velox',
};
function _medioPagoCajaHTML(p) {
  if (p.metodo_pago !== 'contraentrega') return '<span class="caja-tenue">Sin cobro</span>';
  if (!p.medio_pago) return '<span class="caja-medio-falta">Por definir</span>';
  return _escCaja(_MEDIO_PAGO_CAJA[p.medio_pago] || p.medio_pago);
}

var _ESTADO_CAJA_LABEL = { entregado: 'Entregado', ausente: 'Ausente', devolucion: 'Devolución' };

/* Días pagados cuyo saldo guardado no coincide con lo que dan hoy sus pedidos */
function _diasDifierenHTML(dias) {
  var lista = (dias || []).filter(function(d) { return d.difiere; });
  if (!lista.length) return '';
  var monto = function(v) { return (v < 0 ? '− ' : '') + _solesCaja(v); };
  return '<div class="caja-difiere-lista"><div class="caja-difiere"><i class="ti ti-alert-triangle"></i> Difiere de lo pagado</div>' +
    lista.map(function(d) {
      return '<div>' + _fechaDisplayCaja(d.fecha) + ': se guardó ' + monto(d.saldo_pagado) +
        ', sus pedidos hoy dan ' + monto(d.saldo_hoy) + '. Los totales usan lo guardado.</div>';
    }).join('') + '</div>';
}

/* ════════════════════════════════════════════
   DETALLE DE UNA TIENDA POR DÍAS (el ojito de la lista)
   Adentro, su propio filtro de períodos (el componente compartido,
   js/filtro-periodo.js), por defecto "Últimos 7 días", y una fila por
   DÍA (GET /caja/tiendas/:id/por-dia): pedidos, delivery, cobrado,
   PENDIENTE DEL DÍA (solo lo que falta; lo pagado orden por orden va
   abajo, aparte) y el pago del día NO / SÍ. El ojito de cada día
   despliega sus órdenes con su NO / SÍ de siempre (/detalle de ese día).
   Arriba de los días: AMARILLO = paga los días pendientes del período
   elegido; AZUL = toda la deuda de la tienda, cualquier fecha. Los tres
   pagos piden la foto del comprobante y la contraseña (ver
   _iniciarPagoTienda). El filtro de arriba de la Caja queda para la
   lista de tiendas: no cambia lo que muestra el detalle.
   Estado por tienda abierta (_cajaDetallesTienda[id]):
   { per: {modo, tipo, desde, hasta}, pagina, abiertos: {fecha: detalle},
     data: respuesta de por-dia | null, error }
════════════════════════════════════════════ */
var _CAJA_DIAS_POR_PAGINA = 15;

function _nuevoDetalleTiendaCaja() {
  return { per: { modo: 'dias', tipo: '', desde: '', hasta: '' }, pagina: 1, abiertos: {}, data: null, error: false };
}

/* Las órdenes de un día abierto (la tabla de siempre, con su NO / SÍ) */
function _tablaPedidosTiendaHTML(d, nombre) {
  if (!d || d.cargando) return '<div class="caja-tenue" style="padding:10px 12px;font-size:12px">Cargando órdenes…</div>';
  if (d.error) return '<div style="padding:10px 12px;font-size:12px;color:var(--color-red-text)">No se pudieron cargar las órdenes.</div>';
  var filas = d.pedidos.map(function(p) {
    return '<tr>' +
      '<td><strong>#' + _escCaja(p.codigo) + '</strong><div class="caja-tenue" style="font-size:11px">' + _escCaja(p.dest_nombre || '—') + '</div></td>' +
      '<td><span class="caja-estado ' + _escCaja(p.estado) + '">' + _escCaja(_ESTADO_CAJA_LABEL[p.estado] || p.estado) + '</span></td>' +
      '<td>' + _medioPagoCajaHTML(p) + '</td>' +
      '<td>' + _deliveryTiendaCajaHTML(p) + '</td>' +
      '<td>' + _retenidoTiendaCajaHTML(p) + '</td>' +
      '<td>' + _saldoCajaHTML(p.saldo, false) + '</td>' +
      '<td>' + (p.pago_oficina === 'pre' ? 'Prepago' : 'Postpago') + '</td>' +
      '<td>' + _celdaPagoOrdenHTML(p, 'tienda', nombre) + '</td>' +
      '<td><button class="btn btn-sm" title="Editar orden" onclick="editarOrdenDesdeCaja(' + p.id + ',' + (p.dia_pagado ? 1 : 0) + ',\'' + p.fecha + '\')">' +
        '<i class="ti ti-pencil"></i> Editar</button></td>' +
    '</tr>';
  }).join('');
  if (!filas) filas = '<tr><td colspan="9" style="text-align:center;padding:12px;color:var(--color-text-tertiary)">Sin órdenes en la Caja este día</td></tr>';
  return '<div class="caja-detalle caja-dia-ordenes"><table>' +
    '<thead><tr><th>N° pedido</th><th>Estado</th><th>Medio de pago</th><th>Delivery</th>' +
      '<th>Retenido</th><th>Saldo</th><th>Pre/Post</th><th>Pago</th><th></th></tr></thead>' +
    '<tbody>' + filas + '</tbody></table></div>';
}

/* "nos paga S/ 40.00" / "le pagamos S/ 40.00" (monto > 0 = la tienda nos debe) */
function _sentidoCortoTienda(monto) {
  monto = parseFloat(monto) || 0;
  return (monto > 0 ? 'nos paga ' : monto < 0 ? 'le pagamos ' : '') + _solesCaja(monto);
}

/* Los días que quedan afuera por tener órdenes en proceso */
function _diasEnProcesoTexto(lista) {
  return (lista || []).map(function(x) {
    return _ddmmCaja(x.fecha) + ' (' + x.ordenes + (x.ordenes === 1 ? ' orden' : ' órdenes') + ')';
  }).join(', ');
}

/* Columna "Pendiente del día" */
function _pendienteDiaHTML(d) {
  var html;
  if (d.estado === 'pagado') {
    html = '<span class="caja-tenue">S/ 0.00</span>' +
      '<div class="pago-orden-quien">pagado ' + _montoSignoCaja(d.liquidado.saldo_pagado) + '</div>' +
      (d.liquidado.difiere ? '<div class="caja-difiere"><i class="ti ti-alert-triangle"></i> Difiere de lo pagado</div>' : '');
  } else if (d.estado === 'pendiente') {
    html = _saldoCajaHTML(d.pendiente, false);
  } else {
    html = '<span class="caja-tenue">S/ 0.00</span>';
  }
  if (d.ordenes_pagadas) {
    html += '<div class="caja-dia-yapagado">' + _montoSignoCaja(d.pagado_por_orden) + ' ya pagado por orden' +
      (d.ordenes_pagadas > 1 ? ' (' + d.ordenes_pagadas + ')' : '') + '</div>';
  }
  return html;
}

/* Columna "Pago": NO (rojo, paga el día) / SÍ (verde, con fecha y comprobante) */
function _pagoDiaHTML(idTienda, d, nombre) {
  if (d.estado === 'pagado') {
    var l = d.liquidado, titulo = 'Pago a tienda · ' + (nombre || '') + ' · día ' + _ddmmCaja(d.fecha) + ' · pagado ' + _ddmmCaja(l.fecha_pago);
    var fotos = (l.fotos || []).map(function(u, i) {
      return i === 0 ? _miniComprobanteHTML(u, titulo)
        : '<span hidden' + atributosVisor(u, titulo) + '></span>';   /* las demás, para las flechas del visor */
    }).join('');
    return '<div class="pago-orden" data-visor-grupo>' +
        '<span class="pago-orden-si">SÍ</span>' + fotos +
        (l.fotos_pendientes && !(l.fotos || []).length ? '<span class="pago-orden-subiendo" title="La foto del comprobante todavía se está subiendo"><i class="ti ti-cloud-upload"></i></span>' : '') +
      '</div>' +
      '<div class="pago-orden-quien">' + _ddmmCaja(l.fecha_pago) + (l.usuario ? ' · ' + _escCaja(l.usuario) : '') + '</div>' +
      (_esAdminCaja() ? '<button type="button" class="pago-orden-deshacer" onclick="deshacerDiaTiendaCaja(' + idTienda + ',\'' + d.fecha + '\')">Deshacer</button>' : '');
  }
  if (d.estado === 'por_orden') {
    return '<span class="pago-orden-si">SÍ</span><div class="pago-orden-quien">orden por orden</div>';
  }
  if (d.estado !== 'pendiente') return '<span class="caja-tenue" title="Este día no tiene saldo">—</span>';
  if (d.en_proceso) {
    return '<button type="button" class="pago-orden-no" disabled title="Tiene órdenes en proceso">NO</button>' +
      '<div class="caja-dia-enproceso">' + d.en_proceso + (d.en_proceso === 1 ? ' orden' : ' órdenes') + ' en proceso: se paga cuando se cierren</div>';
  }
  return '<button type="button" class="pago-orden-no" title="Pagar lo pendiente de este día (pide el comprobante y tu contraseña)" ' +
    'onclick="pagarDiaTiendaCaja(' + idTienda + ',\'' + d.fecha + '\',this)">NO</button>';
}

function _detalleTiendaHTML(idTienda, nombre) {
  var st = _cajaDetallesTienda[idTienda];
  var per = st ? st.per : { modo: 'dias' };
  var barra = '<div class="caja-tienda-filtro">' + filtroPeriodoBarraHTML({
    /* El componente llama onPeriodo('semana'): con bind va también la tienda */
    id: 'caja-tper-' + idTienda, modo: per.modo, tipo: per.tipo, desde: per.desde, hasta: per.hasta,
    onDias: 'cajaTiendaPeriodo.bind(null,' + idTienda + ',\'dias\')',
    onPeriodo: 'cajaTiendaPeriodo.bind(null,' + idTienda + ')',
    onTodos: 'cajaTiendaPeriodo.bind(null,' + idTienda + ',\'todos\')',
  }) + '</div>';
  if (!st || !st.data) {
    return '<div class="caja-tienda-dias">' + barra +
      '<div style="padding:12px 4px;font-size:12px;color:' + (st && st.error ? 'var(--color-red-text)">No se pudieron cargar los días.' : 'var(--color-text-tertiary)">Cargando días…') + '</div></div>';
  }
  var j = st.data;

  /* Los dos botones */
  var pg = j.pagable, dt = j.deuda;
  var nota = function(x) {
    return x.dias_en_proceso && x.dias_en_proceso.length
      ? 'No se pagan (órdenes en proceso): ' + _escCaja(_diasEnProcesoTexto(x.dias_en_proceso)) : '';
  };
  var botones = '<div class="caja-tienda-botones">' +
      '<button type="button" class="btn caja-btn-amarillo" ' + (pg.dias ? '' : 'disabled ') +
        'onclick="pagarRangoTiendaCaja(' + idTienda + ',false,this)">Marcar pagado · días seleccionados (' + _escCaja(_sentidoCortoTienda(pg.monto)) + ')</button>' +
      '<button type="button" class="btn caja-btn-azul" ' + (dt.dias ? '' : 'disabled ') +
        'onclick="pagarRangoTiendaCaja(' + idTienda + ',true,this)">Marcar pagado · toda la deuda de la tienda (' + _escCaja(_sentidoCortoTienda(dt.monto)) + ')</button>' +
    '</div>' +
    (nota(dt) || nota(pg) ? '<div class="caja-dia-enproceso" style="margin:-4px 0 8px">' + (nota(dt) || nota(pg)) + '</div>' : '');

  /* Días, de a 15 por página */
  var dias = j.dias || [];
  var paginas = Math.max(1, Math.ceil(dias.length / _CAJA_DIAS_POR_PAGINA));
  if (st.pagina > paginas) st.pagina = paginas;
  var desdeI = (st.pagina - 1) * _CAJA_DIAS_POR_PAGINA;
  var visibles = dias.slice(desdeI, desdeI + _CAJA_DIAS_POR_PAGINA);
  var filas = visibles.map(function(d) {
    var abierto = !!st.abiertos[d.fecha];
    /* data-l: el nombre de la columna, que el celular muestra adentro de la tarjeta */
    return '<tr class="cd-fila' + (abierto ? ' caja-fila-abierta' : '') + '">' +
        '<td class="cd-dia" style="white-space:nowrap"><strong>' + _fechaDisplayCaja(d.fecha) + '</strong></td>' +
        '<td class="cd-ped" data-l="Pedidos">' + d.pedidos + '</td>' +
        '<td class="cd-del" data-l="Delivery">' + _solesCaja(d.delivery) + '</td>' +
        '<td class="cd-cob" data-l="Cobrado">' + _solesCaja(d.retenido) + '</td>' +
        '<td class="cd-pend" data-l="Pendiente del día">' + _pendienteDiaHTML(d) + '</td>' +
        '<td class="cd-pago">' + _pagoDiaHTML(idTienda, d, nombre) + '</td>' +
        '<td class="cd-ver"><button class="btn btn-sm" title="' + (abierto ? 'Ocultar' : 'Ver') + ' órdenes del ' + _ddmmCaja(d.fecha) + '" ' +
          'aria-label="' + (abierto ? 'Ocultar' : 'Ver') + ' órdenes del ' + _ddmmCaja(d.fecha) + '" ' +
          'onclick="toggleDiaTiendaCaja(' + idTienda + ',\'' + d.fecha + '\')"><i class="ti ' + (abierto ? 'ti-eye-off' : 'ti-eye') + '"></i></button></td>' +
      '</tr>' +
      (abierto ? '<tr><td colspan="7" class="caja-detalle-celda">' + _tablaPedidosTiendaHTML(st.abiertos[d.fecha], nombre) + '</td></tr>' : '');
  }).join('');
  if (!filas) {
    filas = '<tr><td colspan="7" style="text-align:center;padding:16px;color:var(--color-text-tertiary)">Sin órdenes en la Caja en este período</td></tr>';
  }
  var paginador = paginas > 1
    ? '<div class="caja-paginador">' +
        '<button type="button" class="btn btn-sm" ' + (st.pagina > 1 ? '' : 'disabled ') + 'onclick="cajaTiendaPagina(' + idTienda + ',-1)"><i class="ti ti-chevron-left"></i> Anterior</button>' +
        '<span>Página ' + st.pagina + ' de ' + paginas + ' · ' + dias.length + ' días</span>' +
        '<button type="button" class="btn btn-sm" ' + (st.pagina < paginas ? '' : 'disabled ') + 'onclick="cajaTiendaPagina(' + idTienda + ',1)">Siguiente <i class="ti ti-chevron-right"></i></button>' +
      '</div>'
    : '';
  return '<div class="caja-tienda-dias">' + barra + botones +
    '<div class="caja-detalle"><table class="caja-dias-tabla">' +
      '<thead><tr><th>Día</th><th>Pedidos</th><th>Delivery</th><th>Cobrado</th><th>Pendiente del día</th><th>Pago</th><th></th></tr></thead>' +
      '<tbody>' + filas + '</tbody></table></div>' + paginador + '</div>';
}

/* Pinta KPIs + lista con lo que ya está en memoria (el buscador usa
   esto directo, sin volver a pedir). No repinta si nada cambió. */
window.pintarTiendasCaja = function() {
  var tbody = document.getElementById('tbody-tiendas-caja');
  if (!tbody || !_cajaResumenTiendas) return;
  var k = _cajaResumenTiendas.kpis;

  var set = function(id, v){ var el = document.getElementById(id); if (el) el.textContent = v; };
  set('kpi-cobrar',   _solesCaja(k.por_cobrar));
  set('kpi-devolver', _solesCaja(k.por_devolver));
  set('kpi-neta',     _solesCaja(k.posicion_neta));
  set('kpi-neta-nota', k.posicion_neta > 0 ? 'nos deben' : k.posicion_neta < 0 ? 'le debemos' : 'saldado');
  var elNeta = document.getElementById('kpi-neta');
  if (elNeta) elNeta.className = 'metric-val ' + (k.posicion_neta > 0 ? 'green' : k.posicion_neta < 0 ? 'amber' : '');
  set('kpi-aldia',    k.al_dia);
  set('kpi-consaldo', k.con_saldo);

  var inpBuscar = document.getElementById('caja-buscar-tienda');
  var buscar = (inpBuscar && inpBuscar.value || '').trim().toLowerCase();
  var tiendas = _cajaResumenTiendas.tiendas.filter(function(t) {
    return !buscar || String(t.tienda).toLowerCase().indexOf(buscar) !== -1;
  });

  var html = tiendas.map(function(t) {
    var abierta = !!_cajaDetallesTienda[t.id];
    var estado = t.estado === 'pagado'
      ? '<span class="caja-chip pagado">Pagado</span>' +
        (t.ultimo_pago ? '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + _fechaDisplayCaja(t.ultimo_pago) + '</div>' : '')
      : '<span class="caja-chip pendiente">Pendiente</span>' +
        '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + t.dias_pendientes + ' día' + (t.dias_pendientes === 1 ? '' : 's') + '</div>';
    var accion = t.dias_pendientes > 0
      ? '<button class="btn-pagar" onclick="marcarTiendaPagada(' + t.id + ',this)">Marcar pagado</button>'
      : '<span class="caja-tenue" style="font-size:12px">Liquidado</span>';
    var fila = '<tr class="' + (abierta ? 'caja-fila-abierta' : '') + '">' +
      '<td><strong>' + _escCaja(t.tienda) + '</strong><br><span class="caja-ciclo">' + _escCaja(t.ciclo_pago || '—') + '</span></td>' +
      '<td>' + t.pedidos + '</td>' +
      '<td style="font-weight:500">' + _solesCaja(t.delivery) + '</td>' +
      '<td style="font-weight:500">' + _solesCaja(t.retenido) + '</td>' +
      '<td>' + _saldoCajaHTML(t.saldo, true) +
        (t.dias_difieren ? '<div class="caja-difiere"><i class="ti ti-alert-triangle"></i> Difiere de lo pagado</div>' : '') + '</td>' +
      '<td>' + estado + '</td>' +
      '<td>' + accion + '</td>' +
      '<td class="col-ver-tienda-fijo"><button class="btn btn-sm" title="' + (abierta ? 'Ocultar pedidos' : 'Ver pedidos') + '" onclick="toggleDetalleTiendaCaja(' + t.id + ')">' +
        '<i class="ti ' + (abierta ? 'ti-eye-off' : 'ti-eye') + '"></i></button></td>' +
    '</tr>';
    if (abierta) fila += '<tr><td colspan="8" class="caja-detalle-celda">' + _detalleTiendaHTML(t.id, t.tienda) + '</td></tr>';
    return fila;
  }).join('');

  if (!html) {
    var msg = buscar ? 'Ninguna tienda coincide con la búsqueda'
            : _cajaFiltroPago === 'pagados' ? 'No hay pagos registrados en el período'
            : _cajaFiltroPago === 'pendientes' ? 'No hay pendientes — todo al día ✓'
            : 'Sin pedidos cobrables en el período';
    html = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">' + msg + '</td></tr>';
  }
  if (html === _cajaFirmaTiendas) return;
  _cajaFirmaTiendas = html;
  tbody.innerHTML = html;
};

/* Lee los días de una tienda abierta (y las órdenes de sus días
   desplegados) con SU período. Devuelve el estado nuevo, sin tocar el
   guardado (el que llama decide si todavía corresponde). */
async function _cargarDetalleTiendaCaja(idTienda) {
  var st = _cajaDetallesTienda[idTienda] || _nuevoDetalleTiendaCaja();
  var per = st.per;
  var q = per.modo === 'todos' ? '?todos=1'
        : per.modo === 'periodo' ? '?desde=' + per.desde + '&hasta=' + per.hasta
        : '?hasta=' + hoyLima();
  var nuevo = { per: per, pagina: st.pagina, abiertos: {}, data: st.data, error: false };
  try {
    var r = await fetch(API + '/caja/tiendas/' + idTienda + '/por-dia' + q);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    nuevo.data = await r.json();
    var fechas = Object.keys(st.abiertos).filter(function(f) {
      return nuevo.data.dias.some(function(d) { return d.fecha === f; });
    });
    var dets = await Promise.all(fechas.map(function(f) { return _cargarOrdenesDiaTienda(idTienda, f); }));
    fechas.forEach(function(f, i) { nuevo.abiertos[f] = dets[i]; });
  } catch (err) {
    console.error('Error días de la tienda:', err);
    nuevo.error = true;
    nuevo.abiertos = st.abiertos;
  }
  return nuevo;
}

async function _cargarOrdenesDiaTienda(idTienda, fecha) {
  try {
    var r = await fetch(API + '/caja/tiendas/' + idTienda + '/detalle?estado=todos&desde=' + fecha + '&hasta=' + fecha);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (err) {
    console.error('Error órdenes del día:', err);
    return { error: true };
  }
}

/* Vuelve a leer una tienda abierta y repinta (si no la cerraron ni le
   cambiaron el período mientras tanto) */
async function _recargarDetalleTienda(idTienda) {
  var antes = _cajaDetallesTienda[idTienda];
  if (!antes) return;
  var nuevo = await _cargarDetalleTiendaCaja(idTienda);
  var ahora = _cajaDetallesTienda[idTienda];
  if (!ahora || ahora.per !== antes.per) return;
  nuevo.pagina = ahora.pagina;
  /* un día que se abrió mientras cargaba queda abierto */
  Object.keys(ahora.abiertos).forEach(function(f) { if (!(f in nuevo.abiertos)) nuevo.abiertos[f] = ahora.abiertos[f]; });
  _cajaDetallesTienda[idTienda] = nuevo;
  pintarTiendasCaja();
}

/* Trae resumen + el detalle de las tiendas abiertas y repinta. Si
   llega una respuesta vieja (otro filtro ya pidió después), se ignora. */
window.renderTiendasCaja = async function() {
  if (!document.getElementById('tbody-tiendas-caja')) return;
  var sec = ++_cajaSecTiendas;
  try {
    var r = await fetch(API + '/caja/tiendas' + _paramsCajaTiendas());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var resumen = await r.json();

    var abiertas = Object.keys(_cajaDetallesTienda);
    var pers = abiertas.map(function(id) { return _cajaDetallesTienda[id].per; });
    var detalles = await Promise.all(abiertas.map(_cargarDetalleTiendaCaja));
    if (sec !== _cajaSecTiendas) return;

    _cajaResumenTiendas = resumen;
    abiertas.forEach(function(id, i) {
      var ahora = _cajaDetallesTienda[id];
      /* si no la cerraron ni le cambiaron el período mientras tanto */
      if (ahora && ahora.per === pers[i]) {
        detalles[i].pagina = ahora.pagina;
        Object.keys(ahora.abiertos).forEach(function(f) { if (!(f in detalles[i].abiertos)) detalles[i].abiertos[f] = ahora.abiertos[f]; });
        _cajaDetallesTienda[id] = detalles[i];
      }
    });
    pintarTiendasCaja();
    _cargarDiasCaja('tienda');
  } catch (err) { console.error('Error caja tiendas:', err); }
};

window.toggleDetalleTiendaCaja = async function(idTienda) {
  if (_cajaDetallesTienda[idTienda]) {
    delete _cajaDetallesTienda[idTienda];
    pintarTiendasCaja();
    _cargarDiasCaja('tienda');  /* el ✓ de los días puede pasar a ser de todas */
    return;
  }
  /* Arranca en "Últimos 7 días", con su propio filtro */
  _cajaDetallesTienda[idTienda] = _nuevoDetalleTiendaCaja();
  pintarTiendasCaja();
  _cargarDiasCaja('tienda');
  await _recargarDetalleTienda(idTienda);
};

/* El filtro de períodos del detalle: 'dias' (Últimos 7 días), 'todos',
   o un botón / 'rango' (lo escrito en desde–hasta) */
window.cajaTiendaPeriodo = function(idTienda, tipo) {
  var st = _cajaDetallesTienda[idTienda];
  if (!st) return;
  var per;
  if (tipo === 'dias' || tipo === 'todos') per = { modo: tipo, tipo: '', desde: '', hasta: '' };
  else {
    var r = leerRangoFiltroPeriodo('caja-tper-' + idTienda, tipo);
    if (!r) return;
    per = { modo: 'periodo', tipo: tipo, desde: r.desde, hasta: r.hasta };
  }
  _cajaDetallesTienda[idTienda] = { per: per, pagina: 1, abiertos: {}, data: null, error: false };
  pintarTiendasCaja();
  _recargarDetalleTienda(idTienda);
};

window.cajaTiendaPagina = function(idTienda, delta) {
  var st = _cajaDetallesTienda[idTienda];
  if (!st) return;
  st.pagina = Math.max(1, st.pagina + delta);
  pintarTiendasCaja();
};

/* El ojito de un día: sus órdenes */
window.toggleDiaTiendaCaja = async function(idTienda, fecha) {
  var st = _cajaDetallesTienda[idTienda];
  if (!st) return;
  if (st.abiertos[fecha]) { delete st.abiertos[fecha]; pintarTiendasCaja(); return; }
  st.abiertos[fecha] = { cargando: true };
  pintarTiendasCaja();
  var d = await _cargarOrdenesDiaTienda(idTienda, fecha);
  var ahora = _cajaDetallesTienda[idTienda];
  if (!ahora || !ahora.abiertos[fecha]) return;   /* lo cerraron mientras cargaba */
  ahora.abiertos[fecha] = d;
  pintarTiendasCaja();
};

/* ════════════════════════════════════════════
   MARCAR PAGADO con foto del pago (tiendas y motorizados)
   1) Paso de foto: cámara (pedirFoto) o "Subir imagen", mín. 1 y
      hasta 5; las fotos quedan en memoria, ya comprimidas.
   2) Confirmación de días + monto (la de siempre).
   3) POST /caja/.../pagar → crea la liquidación (necesita señal).
   4) Recién ahí cada foto entra a la cola (encolarFotoPagoTienda /
      encolarFotoPagoMoto): el await solo espera IndexedDB, la subida
      sigue en segundo plano.
   Si el POST falla, la ventana sigue abierta con las fotos.
════════════════════════════════════════════ */
var _MAX_FOTOS_PAGO = 5;
var _pagoFotos = null;  /* { tipo: 'tienda'|'moto', id, nombre, fotos: [{ blob, url }] } */

function _tiendaCaja(idTienda) {
  return _cajaResumenTiendas && _cajaResumenTiendas.tiendas.find(function(x) { return x.id === idTienda; });
}

function _pintarFotosPago() {
  if (!_pagoFotos) return;
  var grilla = document.getElementById('pago-foto-grilla');
  if (grilla) {
    grilla.innerHTML = _pagoFotos.fotos.map(function(f, i) {
      return '<div class="pago-foto-mini"><img src="' + f.url + '" alt="Foto ' + (i + 1) + '" />' +
        '<button type="button" title="Quitar" onclick="quitarFotoPagoTienda(' + i + ')"><i class="ti ti-x"></i></button></div>';
    }).join('');
  }
  var n = _pagoFotos.fotos.length;
  var lleno = n >= _MAX_FOTOS_PAGO;
  var set = function(id, prop, v) { var el = document.getElementById(id); if (el) el[prop] = v; };
  set('pago-foto-contador', 'textContent', n + ' de ' + _MAX_FOTOS_PAGO);
  set('pago-foto-btn-camara', 'disabled', lleno);
  set('pago-foto-btn-galeria', 'disabled', lleno);
  set('pago-foto-btn-continuar', 'disabled', n === 0);
}

function _agregarFotoPago(blob) {
  if (!_pagoFotos || !blob) return false;
  if (_pagoFotos.fotos.length >= _MAX_FOTOS_PAGO) return false;
  _pagoFotos.fotos.push({ blob: blob, url: URL.createObjectURL(blob) });
  _pintarFotosPago();
  return true;
}

function _cerrarFotosPago() {
  if (_pagoFotos) _pagoFotos.fotos.forEach(function(f) { URL.revokeObjectURL(f.url); });
  _pagoFotos = null;
  var ov = document.getElementById('pago-foto-overlay');
  if (ov) ov.style.display = 'none';
}

function _abrirPasoFotoPago(tipo, id, nombre, subtitulo) {
  _cerrarFotosPago();
  _pagoFotos = { tipo: tipo, id: id, nombre: nombre, fotos: [] };
  var titulo = document.getElementById('pago-foto-titulo');
  if (titulo) titulo.textContent = 'Foto del pago · ' + nombre;
  var sub = document.getElementById('pago-foto-sub');
  if (sub) sub.textContent = subtitulo;
  _pintarFotosPago();
  var ov = document.getElementById('pago-foto-overlay');
  if (ov) ov.style.display = 'flex';
}

/* ── Pagar a una tienda: el SÍ de un día, el AMARILLO (días del período
   del detalle), el AZUL (toda la deuda) y "Marcar pagado" de la lista
   (el período de arriba). Un solo camino:
   1) GET por-dia del rango → monto y días (con el motor; sin los días con
      órdenes en proceso, que no se liquidan y la ventana avisa).
   2) Foto del comprobante (obligatoria, 1 a 5: el paso de siempre).
   3) Ventana: rango, monto, días que quedan afuera y TU CONTRASEÑA.
   4) POST /tiendas/pagar con la contraseña y el monto que se vio (si
      cambió en el medio, 409 y se muestra el nuevo).
   5) Recién ahí las fotos entran a la cola. ── */

/* rango = { desde, hasta } (un día, el período) o null = toda la deuda */
async function _iniciarPagoTienda(idTienda, nombre, rango, btn) {
  if (btn) btn.disabled = true;
  var j;
  try {
    var q = rango ? '?desde=' + rango.desde + '&hasta=' + rango.hasta : '?todos=1';
    var r = await fetch(API + '/caja/tiendas/' + idTienda + '/por-dia' + q);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    j = await r.json();
  } catch (err) {
    console.error(err);
    if (btn) btn.disabled = false;
    if (typeof showNotif === 'function') showNotif('Sin conexión: no se pudo leer lo pendiente de la tienda.');
    return;
  }
  if (btn) btn.disabled = false;
  var pg = rango ? j.pagable : j.deuda;
  if (!pg.dias) {
    if (typeof showNotif === 'function') {
      showNotif(pg.dias_en_proceso.length
        ? 'Lo pendiente tiene órdenes en proceso (' + _diasEnProcesoTexto(pg.dias_en_proceso) + '): se paga cuando se cierren.'
        : 'No hay nada pendiente para pagar.', 4000);
    }
    return;
  }
  var texto = rango ? _rangoTextoCaja(rango.desde, rango.hasta)
                    : 'toda la deuda (' + _rangoTextoCaja(pg.desde, pg.hasta) + ')';
  _abrirPasoFotoPago('tienda', idTienda, nombre,
    texto.charAt(0).toUpperCase() + texto.slice(1) + ' · ' + pg.dias + ' día' + (pg.dias === 1 ? '' : 's') + ' · ' +
    (pg.monto > 0 ? 'La tienda nos paga ' : pg.monto < 0 ? 'Le pagamos ' : 'Saldo ') + _solesCaja(pg.monto));
  _pagoFotos.rango = rango;
  _pagoFotos.texto = texto;
  _pagoFotos.pg = pg;
}

function _nombreTiendaCaja(idTienda) {
  var t = _tiendaCaja(idTienda);
  return t ? t.tienda : 'la tienda';
}

/* NO de un día */
window.pagarDiaTiendaCaja = function(idTienda, fecha, btn) {
  _iniciarPagoTienda(idTienda, _nombreTiendaCaja(idTienda), { desde: fecha, hasta: fecha }, btn);
};

/* AMARILLO (todo = false: los días del período del detalle) y AZUL (todo) */
window.pagarRangoTiendaCaja = function(idTienda, todo, btn) {
  var st = _cajaDetallesTienda[idTienda];
  if (!st || !st.data) return;
  var rango = null;   /* AZUL, o AMARILLO con "Ver todos": todo */
  if (!todo && !st.data.todos) {
    if (!st.data.desde) return;
    rango = { desde: st.data.desde, hasta: st.data.hasta };
  }
  _iniciarPagoTienda(idTienda, _nombreTiendaCaja(idTienda), rango, btn);
};

/* "Marcar pagado" de la fila de la lista: el período de arriba de la Caja */
window.marcarTiendaPagada = function(idTienda, btn) {
  var rango = _cajaFiltroDesde ? { desde: _cajaFiltroDesde, hasta: _cajaFiltroHasta || _cajaFiltroDesde } : null;
  _iniciarPagoTienda(idTienda, _nombreTiendaCaja(idTienda), rango, btn);
};

window.tomarFotoPagoTienda = async function() {
  if (!_pagoFotos || typeof pedirFoto !== 'function') return;
  var actual = _pagoFotos;
  var blob = await pedirFoto({ titulo: 'Foto del pago · ' + actual.nombre, textoOk: 'Agregar foto' });
  if (blob && _pagoFotos === actual) _agregarFotoPago(blob);
};

/* "Subir imagen": varias de la galería; se comprimen de a una */
window.onImagenesPagoTienda = async function(input) {
  var archivos = Array.prototype.slice.call(input.files || []);
  input.value = ''; /* permite volver a elegir las mismas */
  if (!_pagoFotos || !archivos.length) return;
  var actual = _pagoFotos;
  var sobran = 0;
  for (var i = 0; i < archivos.length; i++) {
    if (_pagoFotos !== actual) return;  /* cerraron la ventana mientras tanto */
    if (actual.fotos.length >= _MAX_FOTOS_PAGO) { sobran = archivos.length - i; break; }
    try {
      _agregarFotoPago(await comprimirImagenJPEG(archivos[i], _FOTO_MAX_ANCHO, _FOTO_CALIDAD));
    } catch (err) {
      if (typeof showNotif === 'function') showNotif(err.message || 'No se pudo procesar una imagen');
    }
  }
  if (sobran && typeof showNotif === 'function') {
    showNotif('Máximo ' + _MAX_FOTOS_PAGO + ' fotos: ' + sobran + ' imagen(es) no se agregaron');
  }
};

window.quitarFotoPagoTienda = function(i) {
  if (!_pagoFotos || !_pagoFotos.fotos[i]) return;
  URL.revokeObjectURL(_pagoFotos.fotos[i].url);
  _pagoFotos.fotos.splice(i, 1);
  _pintarFotosPago();
};

window.cancelarFotoPagoTienda = function() { _cerrarFotosPago(); };

/* Con al menos 1 foto: la ventana con el rango, el monto y la
   contraseña, y liquida */
window.continuarPagoTienda = function() {
  if (!_pagoFotos || !_pagoFotos.fotos.length) return;
  if (_pagoFotos.tipo === 'moto') return _continuarPagoMoto();
  var actual = _pagoFotos;
  if (!actual.pg) { _cerrarFotosPago(); return; }
  var ov = document.getElementById('pago-foto-overlay');
  var volverAFotos = function() { if (_pagoFotos === actual && ov) ov.style.display = 'flex'; };
  if (ov) ov.style.display = 'none';   /* la ventana va arriba; las fotos siguen en memoria */

  var pg = actual.pg, nFotos = actual.fotos.length;
  var sentido = pg.monto > 0 ? 'La tienda le paga a Velox' : pg.monto < 0 ? 'Velox le paga a la tienda' : 'Saldo en cero';
  var afuera = pg.dias_en_proceso && pg.dias_en_proceso.length
    ? '<div class="caja-dia-enproceso" style="margin-bottom:8px;max-width:none">No se pagan (órdenes en proceso): ' + escHTML(_diasEnProcesoTexto(pg.dias_en_proceso)) + '. Se pagan cuando se cierren.</div>'
    : '';
  abrirVentanaConfirmar({
    titulo: 'Marcar pagado · ' + actual.nombre,
    icono: 'ti-cash',
    infoHTML: 'Vas a marcar pagado a <strong>' + escHTML(actual.nombre) + '</strong> ' + escHTML(actual.texto) +
      ': <strong>' + _solesCaja(pg.monto) + '</strong>.',
    cuerpoHTML:
      '<div style="font-weight:600;margin-bottom:6px">' + escHTML(sentido) + ' ' + _solesCaja(pg.monto) + '</div>' +
      '<div style="font-size:13px;margin-bottom:8px">' + pg.dias + ' día' + (pg.dias === 1 ? '' : 's') + ' pendiente' + (pg.dias === 1 ? '' : 's') +
        ' · ' + nFotos + ' foto' + (nFotos === 1 ? '' : 's') + ' del comprobante. Solo se paga lo pendiente: lo ya pagado orden por orden no se vuelve a pagar.</div>' +
      afuera +
      '<label for="pago-tienda-password" style="font-size:12px;font-weight:600;display:block;margin-bottom:4px">Tu contraseña</label>' +
      '<input type="password" id="pago-tienda-password" autocomplete="current-password" style="width:100%;box-sizing:border-box" />' +
      '<div style="font-size:11px;color:var(--color-text-tertiary);margin-top:4px">Para confirmar que lo pagás vos. Los intentos fallidos cuentan como los del inicio de sesión.</div>',
    textoConfirmar: 'Confirmar pago',
    claseConfirmar: 'btn-pagar-orden',
    textoEnCurso: 'Pagando…',
    onCancelar: volverAFotos,
    onConfirmar: async function(el) {
      var password = el.querySelector('#pago-tienda-password').value;
      if (!password) return { error: 'Escribí tu contraseña para confirmar el pago.' };
      var body = { id_tienda: actual.id, fotos: nFotos, password: password, monto: pg.monto };
      if (actual.rango) { body.desde = actual.rango.desde; body.hasta = actual.rango.hasta; }
      var resp = await fetch(API + '/caja/tiendas/pagar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      var json = await resp.json().catch(function() { return {}; });
      if (!resp.ok || !json.ok) {
        if (json.montoCambio && json.pagable) {
          /* El monto cambió: vuelve a las fotos con el nuevo, para confirmar otra vez */
          actual.pg = json.pagable;
          var sub = document.getElementById('pago-foto-sub');
          if (sub) sub.textContent = actual.texto + ' · ahora ' + _sentidoCortoTienda(json.pagable.monto);
          volverAFotos();
          renderTiendasCaja();
          return { cerrar: true, aviso: json.error };
        }
        var campo = el.querySelector('#pago-tienda-password');
        if (json.passwordIncorrecta && campo) campo.value = '';
        if (resp.status === 409) renderTiendasCaja();
        return { error: json.error || 'No se pudo marcar pagado.' };
      }
      /* La liquidación ya existe: las fotos entran a la cola (solo espera
         el guardado en el teléfono) y suben solas */
      var fallaronCola = 0;
      for (var i = 0; i < actual.fotos.length; i++) {
        try {
          await encolarFotoPagoTienda(json.id_liquidacion, actual.fotos[i].blob, actual.nombre);
        } catch (errCola) {
          console.error('Cola de fotos (pago tienda):', errCola);
          fallaronCola++;
        }
      }
      _cerrarFotosPago();
      renderTiendasCaja();
      return {
        cerrar: true,
        aviso: fallaronCola
          ? 'Pago registrado, pero ' + fallaronCola + ' foto(s) no se pudieron guardar en este dispositivo.'
          : 'Pago registrado · ' + actual.nombre + ' · ' + json.dias + ' día' + (json.dias === 1 ? '' : 's') + ' · ' + _solesCaja(json.monto),
      };
    },
  });
  setTimeout(function() { var c = document.getElementById('pago-tienda-password'); if (c) c.focus(); }, 0);
};

/* Deshacer el SÍ de un día (solo admin, con motivo): vuelve a NO; queda
   el historial y las órdenes pagadas solas siguen pagadas */
window.deshacerDiaTiendaCaja = function(idTienda, fecha) {
  var st = _cajaDetallesTienda[idTienda];
  var d = st && st.data && st.data.dias.find(function(x) { return x.fecha === fecha; });
  if (!d || !d.liquidado) return;
  var nombre = _nombreTiendaCaja(idTienda);
  abrirVentanaConfirmar({
    titulo: 'Deshacer el pago del ' + _ddmmCaja(fecha),
    icono: 'ti-arrow-back-up',
    infoHTML: escHTML(nombre) + ' · día ' + _fechaDisplayCaja(fecha) + ' · pagado el ' + _fechaDisplayCaja(d.liquidado.fecha_pago) +
      (d.liquidado.usuario ? ' por ' + escHTML(d.liquidado.usuario) : '') + ' · ' + _montoSignoCaja(d.liquidado.saldo_pagado),
    cuerpoHTML:
      '<div style="margin-bottom:8px">El día vuelve a <strong>NO</strong> (pendiente). Las órdenes pagadas una por una siguen pagadas. ' +
        'El pago no se borra: queda en el historial con tu nombre y el motivo.</div>' +
      '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px" for="deshacer-dia-motivo">Motivo</label>' +
      '<textarea id="deshacer-dia-motivo" maxlength="300" rows="3" style="width:100%;box-sizing:border-box" placeholder="Ej.: se marcó el día equivocado"></textarea>',
    textoConfirmar: 'Deshacer pago',
    claseConfirmar: 'btn-danger',
    textoEnCurso: 'Deshaciendo…',
    onConfirmar: async function(el) {
      var motivo = (el.querySelector('#deshacer-dia-motivo').value || '').trim();
      if (motivo.length < 3) return { error: 'Escribí el motivo para deshacer el pago.' };
      var r = await fetch(API + '/caja/tiendas/dias/deshacer', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_tienda: idTienda, fecha: fecha, motivo: motivo }),
      });
      var json = await r.json().catch(function() { return {}; });
      if (!r.ok) {
        if (r.status === 409) { renderTiendasCaja(); return { cerrar: true, aviso: json.error }; }
        return { error: json.error || 'No se pudo deshacer el pago.' };
      }
      renderTiendasCaja();
      return { cerrar: true, aviso: nombre + ' · ' + _ddmmCaja(fecha) + ': el pago se deshizo (vuelve a NO)' };
    },
  });
};

/* ── Historial: pagos registrados con sus fotos ── */
var _cajaLiqAbiertas = {};

window.toggleFotosLiquidacion = function(clave) {
  if (_cajaLiqAbiertas[clave]) delete _cajaLiqAbiertas[clave];
  else _cajaLiqAbiertas[clave] = true;
  pintarTiendasCaja();
  pintarMotosCaja();
};

/* Las fotos de cada pago se abren en el visor (js/visor-imagen.js):
   las de un mismo pago van juntas, con flechas. nombre = la tienda o
   el motorizado, para el título. */
function _liquidacionesHTML(liqs, tipo, nombre) {
  if (!liqs || !liqs.length) return '';
  return '<div class="caja-liqs"><div class="caja-liqs-titulo"><i class="ti ti-receipt"></i> Pagos registrados</div>' +
    liqs.map(function(l) {
      var clave = (tipo || 'tienda') + '-' + l.id;
      var abierta = !!_cajaLiqAbiertas[clave];
      var dias = l.primer_dia === l.ultimo_dia
        ? _fechaDisplayCaja(l.primer_dia)
        : _fechaDisplayCaja(l.primer_dia) + ' – ' + _fechaDisplayCaja(l.ultimo_dia);
      var faltan = Math.max((l.fotos_declaradas || 0) - l.fotos.length, 0);
      var fotos = '';
      if (abierta) {
        var tituloFoto = (tipo === 'moto' ? 'Pago al motorizado' : 'Pago a tienda') +
          (nombre ? ' · ' + nombre : '') + ' · ' + _fechaDisplayCaja(l.fecha_pago);
        fotos = '<div class="caja-liq-fotos" data-visor-grupo>' +
          l.fotos.map(function(f, i) {
            return '<img src="' + _escCaja(f.url) + '" loading="lazy" alt="Foto del pago ' + (i + 1) + '"' +
              atributosVisor(f.url, tituloFoto) + ' />';
          }).join('') +
          (l.fotos.length ? '' : '<span class="caja-tenue">Sin fotos todavía</span>') +
        '</div>';
      }
      return '<div class="caja-liq"><div class="caja-liq-fila">' +
        '<span class="caja-chip pagado">Pagado ' + _fechaDisplayCaja(l.fecha_pago) + '</span>' +
        '<span>' + l.dias + ' día' + (l.dias === 1 ? '' : 's') + ' · ' + dias + '</span>' +
        '<span class="caja-saldo ' + (l.neto > 0 ? 'pos' : l.neto < 0 ? 'neg' : 'cero') + '" style="font-size:12px">' +
          (l.neto > 0 ? (tipo === 'moto' ? 'Nos rindió ' : 'Nos pagó ') : l.neto < 0 ? 'Le pagamos ' : 'Saldado ') + _solesCaja(l.neto) + '</span>' +
        (tipo === 'moto' ? '<span class="caja-tenue">Efectivo ' + _solesCaja(l.monto_efectivo) + ' · Yape ' + _solesCaja(l.monto_yape) + ' · Su pago ' + _solesCaja(l.monto_a_pagar) + '</span>' : '') +
        (l.usuario ? '<span class="caja-tenue">por ' + _escCaja(l.usuario) + '</span>' : '') +
        (faltan ? '<span class="caja-medio-falta">' + faltan + ' foto' + (faltan === 1 ? '' : 's') + ' por subir</span>' : '') +
        '<button class="btn btn-sm" style="margin-left:auto" onclick="toggleFotosLiquidacion(\'' + _escCaja(clave) + '\')">' +
          '<i class="ti ' + (abierta ? 'ti-eye-off' : 'ti-photo') + '"></i> ' + (abierta ? 'Ocultar' : 'Ver') + ' fotos (' + l.fotos.length + ')</button>' +
      '</div>' + fotos + '</div>';
    }).join('') + '</div>';
}

/* ════════════════════════════════════════════
   TAB LIQUIDEZ DIARIA
════════════════════════════════════════════ */
window.limpiarFiltroLiquidez = function() {
  var d = document.getElementById('filtro-liquidez-desde');
  var h = document.getElementById('filtro-liquidez-hasta');
  if (d) d.value = '';
  if (h) h.value = '';
  _marcarBotonActivoCaja('liquidez', null);
  renderLiquidez();
};

window.aplicarFiltroLiquidezManual = function() {
  _marcarBotonActivoCaja('liquidez', null);
  renderLiquidez();
};

window.filtroRapidoLiquidez = function(tipo) {
  var rango = _rangoPorTipoCaja(tipo);
  if (!rango) return;
  var inpD = document.getElementById('filtro-liquidez-desde');
  var inpH = document.getElementById('filtro-liquidez-hasta');
  if (inpD) inpD.value = rango.desde;
  if (inpH) inpH.value = rango.hasta;
  _marcarBotonActivoCaja('liquidez', tipo);
  renderLiquidez();
};

/* Monto con signo: − S/ 10.00 */
function _solesSigno(v) { v = parseFloat(v) || 0; return (v < 0 ? '− ' : '') + _solesCaja(v); }

function _metricaHTML(etiqueta, valor, clase, nota) {
  return '<div class="metric"><div class="metric-label">' + etiqueta + '</div>' +
    '<div class="metric-val ' + (clase || '') + '">' + _solesSigno(valor) + '</div>' +
    (nota ? '<div class="caja-kpi-nota">' + nota + '</div>' : '') + '</div>';
}
function _claseSigno(v) { return v > 0 ? 'green' : v < 0 ? 'red' : ''; }

/* Control de cuadre del período */
function _cuadreHTML(c) {
  var sinMoto = c.sin_motorizado && c.sin_motorizado.length
    ? ' · ' + c.sin_motorizado.length + ' cobrable(s) sin motorizado: ' +
      c.sin_motorizado.slice(0, 5).map(function(o) { return '#' + _escCaja(o.codigo); }).join(', ')
    : '';
  var detalle = 'Motos ' + _solesSigno(c.saldo_motos) + ' + Tiendas ' + _solesSigno(c.saldo_tiendas) +
    ' + Pago Velox ' + _solesCaja(c.pago_velox) + ' + Prepagos ' + _solesCaja(c.prepagos) +
    ' = ' + _solesSigno(c.izquierda) + ' · Delivery ' + _solesCaja(c.delivery) + ' − Pago motos ' + _solesCaja(c.pago_motos) +
    ' = ' + _solesSigno(c.derecha);
  return '<div class="caja-cuadre ' + (c.ok ? 'ok' : 'mal') + '">' +
    '<strong><i class="ti ' + (c.ok ? 'ti-circle-check' : 'ti-alert-triangle') + '"></i> ' +
      (c.ok ? 'Cuadre OK' : 'No cuadra: diferencia ' + _solesSigno(c.diferencia)) + '</strong>' +
    '<span>' + detalle + sinMoto + '</span></div>';
}

/* Caja real: plata que ya cambió de mano */
function _cajaRealHTML(r) {
  var v = r.vias;
  return '<div class="card" style="margin-top:16px">' +
      '<div class="card-head"><span class="card-title">Caja real (Velox)</span></div>' +
      '<div class="metrics caja-kpis-real">' +
        _metricaHTML('Neto con motorizados', r.neto_motorizados, _claseSigno(r.neto_motorizados)) +
        _metricaHTML('Neto con tiendas', r.neto_tiendas, _claseSigno(r.neto_tiendas)) +
        _metricaHTML('Pago Velox', r.pago_velox, _claseSigno(r.pago_velox)) +
        _metricaHTML('Prepagos', r.prepagos, _claseSigno(r.prepagos)) +
        _metricaHTML('Prepagos no cobrables', r.prepagos_no_cobrables, _claseSigno(r.prepagos_no_cobrables), 'en proceso, canceladas…') +
        _metricaHTML('Caja real total', r.caja_real, _claseSigno(r.caja_real)) +
      '</div>' +
      '<div class="caja-vias-titulo">Ingresos por vía</div>' +
      '<div class="metrics caja-kpis-vias">' +
        _metricaHTML('Efectivo', v.efectivo) + _metricaHTML('Yape', v.yape) + _metricaHTML('Depósito', v.deposito) +
        (v.prepago_sin_metodo ? _metricaHTML('Prepago sin método', v.prepago_sin_metodo) : '') +
        (v.sin_desglose ? _metricaHTML('Sin desglose', v.sin_desglose, '', 'días del moto pagados antes de guardar la vía') : '') +
      '</div>' +
      '<div class="caja-nota-card">' +
        'Motos y tiendas: lo ya marcado pagado, con el monto guardado y por su fecha de pago. Pago Velox y prepagos: por su fecha de reparto. ' +
        'Las vías son cómo pagó el cliente: efectivo y Yape cuentan cuando el moto los rinde, sin descontar su pago. Lo que pagan las tiendas al liquidar no entra en las vías.' +
      '</div>' +
    '</div>';
}

var _liquidezFirma = '';
var _liquidezSec = 0;

window.renderLiquidez = async function() {
  var tbody = document.getElementById('tbody-liquidez');
  if (!tbody) return;
  var sec = ++_liquidezSec;
  try {
    var desde = document.getElementById('filtro-liquidez-desde');
    var hasta = document.getElementById('filtro-liquidez-hasta');
    var params = [];
    if (desde && desde.value) params.push('desde=' + desde.value);
    if (hasta && hasta.value) params.push('hasta=' + hasta.value);
    var q = params.length ? '?' + params.join('&') : '';

    var respuestas = await Promise.all([fetch(API + '/caja/liquidez' + q), fetch(API + '/caja/real' + q)]);
    if (!respuestas[0].ok || !respuestas[1].ok) throw new Error('HTTP ' + respuestas[0].status + '/' + respuestas[1].status);
    var data = await respuestas[0].json();
    var real = await respuestas[1].json();
    if (sec !== _liquidezSec) return;

    var firma = JSON.stringify([data, real]);
    if (firma === _liquidezFirma) return;
    _liquidezFirma = firma;

    var t = data.totales;
    var claseG = function(v) { return v >= 0 ? 'color:var(--color-green)' : 'color:var(--color-red-text)'; };
    var fila = function(d, etiqueta, estilo) {
      return '<tr' + (estilo || '') + '>' +
        '<td style="font-weight:' + (estilo ? 700 : 500) + '">' + etiqueta + '</td>' +
        '<td>' + d.pedidos + '</td>' +
        '<td style="font-weight:600">' + _solesCaja(d.delivery) + '</td>' +
        '<td style="color:var(--color-purple-text);font-weight:600">' + _solesCaja(d.pago_motos) + '</td>' +
        '<td style="' + claseG(d.ganancia) + ';font-weight:700">' + _solesSigno(d.ganancia) + '</td>' +
        '<td>' + _solesCaja(d.retenido) + '</td>' +
        '<td>' + _solesCaja(d.efectivo) + '</td>' +
        '<td>' + _solesCaja(d.yape) + '</td>' +
        '<td>' + _solesCaja(d.deposito) + '</td>' +
      '</tr>';
    };
    tbody.innerHTML = data.dias.length
      ? data.dias.map(function(d) { return fila(d, _fechaDisplayCaja(d.fecha)); }).join('') +
        fila(t, 'TOTAL', ' style="background:var(--color-bg-secondary);border-top:2px solid var(--color-border-secondary)"')
      : '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">Sin datos para el período seleccionado</td></tr>';

    var set = function(id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };
    set('kpi-liq-delivery', _solesCaja(t.delivery));
    set('kpi-liq-motos',    _solesCaja(t.pago_motos));
    set('kpi-liq-ganancia', _solesSigno(t.ganancia));
    set('kpi-liq-retenido', _solesCaja(t.retenido));
    var elG = document.getElementById('kpi-liq-ganancia');
    if (elG) elG.className = 'metric-val ' + (t.ganancia >= 0 ? 'green' : 'red');

    var elCuadre = document.getElementById('cuadre-liquidez');
    if (elCuadre) {
      elCuadre.innerHTML = _cuadreHTML(data.cuadre) +
        (t.prepago_sin_metodo
          ? '<div class="caja-kpi-nota" style="margin-top:6px">Además, ' + _solesCaja(t.prepago_sin_metodo) + ' de prepagos sin método, que no están en ninguna columna de vía.</div>'
          : '');
    }
    var elReal = document.getElementById('balance-periodo-liquidez');
    if (elReal) elReal.innerHTML = _cajaRealHTML(real);
  } catch (err) { console.error('Error liquidez:', err); }
};

/* ════════════════════════════════════════════
   TAB MOTORIZADOS
   Mismo patrón que Caja Tienda. Saldo del moto = plata que pasó por sus
   manos (efectivo + Yape) − su pago. El cálculo es del servidor.
════════════════════════════════════════════ */
var _motoResumen  = null;  /* última respuesta de GET /caja/motorizados */
var _motoDetalles = {};    /* idMoto → respuesta de /detalle (las abiertas) */
var _motoFirma    = '';
var _motoSec      = 0;

/* El período de esta pestaña es el mismo de Tiendas: ver _cajaPer, arriba */

window.filtroPagoMotos = function(estado) {
  _motoFiltroPago = estado;
  ['pendientes','pagados','todos'].forEach(function(e) {
    var b = document.getElementById('btn-moto-' + e);
    if (b) b.classList.toggle('active', e === estado);
  });
  renderMotosCaja();
};

function _paramsCajaMotos() {
  var p = ['estado=' + _motoFiltroPago];
  if (_motoFiltroDesde) p.push('desde=' + _motoFiltroDesde);
  if (_motoFiltroHasta) p.push('hasta=' + _motoFiltroHasta);
  return '?' + p.join('&');
}

function _motoCaja(idMoto) {
  return _motoResumen && _motoResumen.motorizados.find(function(x) { return x.id === idMoto; });
}

/* Reporte del día en imagen (js/reporte-moto.js, solo admin). Es de UN
   día: el del filtro si es uno solo; sin filtro, hoy. Con un rango de
   varios días se pide elegir uno. */
function _fechaReporteMotoCaja() {
  var d = _motoFiltroDesde, h = _motoFiltroHasta;
  if (!d && !h) return _formatFechaCaja(new Date());
  if (d && (!h || h === d)) return d;
  return null;
}

function _reporteMotoCajaHTML(idMoto, nombre) {
  if (typeof botonesReporteMotoHTML !== 'function') return '';
  var fecha = _fechaReporteMotoCaja();
  var html = fecha
    ? botonesReporteMotoHTML(idMoto, fecha, nombre)
    : (typeof _repEsAdmin === 'function' && _repEsAdmin()
        ? '<span class="caja-tenue" style="font-size:12px"><i class="ti ti-photo"></i> Para el reporte en imagen, filtrá un solo día</span>'
        : '');
  return html ? '<div style="display:flex;justify-content:flex-end;padding:10px 24px 0">' + html + '</div>' : '';
}

function _detalleMotoHTML(idMoto, nombre) {
  var d = _motoDetalles[idMoto];
  if (!d || d.cargando) {
    return '<div class="caja-detalle" style="padding:14px 24px;color:var(--color-text-tertiary);font-size:12px">Cargando pedidos…</div>';
  }
  if (d.error) {
    return '<div class="caja-detalle" style="padding:14px 24px;color:var(--color-red-text);font-size:12px">No se pudo cargar el detalle.</div>';
  }
  var filas = d.pedidos.map(function(p) {
    return '<tr>' +
      '<td><strong>#' + _escCaja(p.codigo) + '</strong><div class="caja-tenue" style="font-size:11px">' + _escCaja(p.dest_nombre || '—') + '</div></td>' +
      '<td style="white-space:nowrap">' + _fechaDisplayCaja(p.fecha) + '</td>' +
      '<td>' + _escCaja(p.tienda) + '</td>' +
      '<td><span class="caja-estado ' + _escCaja(p.estado) + '">' + _escCaja(_ESTADO_CAJA_LABEL[p.estado] || p.estado) + '</span></td>' +
      '<td>' + _medioPagoCajaHTML(p) +
        (p.cobrado && !p.en_mano ? '<div class="caja-tenue" style="font-size:11px">cobró ' + _solesCaja(p.cobrado) + ', no pasó por el moto</div>' : '') + '</td>' +
      '<td>' + (p.en_mano ? _solesCaja(p.en_mano) : '<span class="caja-tenue">S/ 0.00</span>') + '</td>' +
      '<td>' + _solesCaja(p.pago_moto) + '</td>' +
      '<td>' + _saldoCajaHTML(p.saldo, false) + '</td>' +
      '<td>' + _celdaPagoOrdenHTML(p, 'moto', nombre) + '</td>' +
      '<td><button class="btn btn-sm" title="Editar orden" onclick="editarOrdenDesdeCaja(' + p.id + ',' + (p.dia_pagado ? 1 : 0) + ',\'' + p.fecha + '\',\'moto\')">' +
        '<i class="ti ti-pencil"></i> Editar orden</button></td>' +
    '</tr>';
  }).join('');
  if (!filas) {
    filas = '<tr><td colspan="10" style="text-align:center;padding:16px;color:var(--color-text-tertiary)">Sin pedidos en este filtro</td></tr>';
  }
  var abiertos = (d.dias_abiertos || []).length
    ? '<div class="caja-difiere-lista"><div class="caja-difiere"><i class="ti ti-clock"></i> Con órdenes en proceso</div>' +
        d.dias_abiertos.map(_fechaDisplayCaja).join(', ') + ': no se liquidan hasta cerrarlas.</div>'
    : '';
  var t = d.totales;
  return _reporteMotoCajaHTML(idMoto, nombre) +
    _liquidacionesHTML(d.liquidaciones, 'moto', nombre) + _diasDifierenHTML(d.dias_pagados) + abiertos + '<div class="caja-detalle"><table>' +
    '<thead><tr><th>N° pedido</th><th>Fecha</th><th>Tienda</th><th>Estado</th><th>Medio de pago</th>' +
      '<th>En mano</th><th>Su pago</th><th>Saldo</th><th>Pago</th><th></th></tr></thead>' +
    '<tbody>' + filas +
      '<tr class="caja-totales"><td colspan="5">TOTALES · ' + t.pedidos + ' pedido' + (t.pedidos === 1 ? '' : 's') +
          ' · Efectivo ' + _solesCaja(t.efectivo) + ' · Yape ' + _solesCaja(t.yape) + '</td>' +
        '<td>' + _solesCaja(t.efectivo + t.yape) + '</td><td>' + _solesCaja(t.pago) + '</td>' +
        '<td colspan="3">' + _saldoCajaHTML(t.saldo, false) + '</td></tr>' +
    '</tbody></table></div>';
}

/* Pinta KPIs + lista con lo que ya está en memoria. No repinta si nada cambió. */
window.pintarMotosCaja = function() {
  var tbody = document.getElementById('tbody-motos-caja');
  if (!tbody || !_motoResumen) return;
  var k = _motoResumen.kpis;

  var set = function(id, v){ var el = document.getElementById(id); if (el) el.textContent = v; };
  set('kpi-moto-cobrar',  _solesCaja(k.por_cobrar));
  set('kpi-moto-pagar',   _solesCaja(k.por_pagar));
  set('kpi-moto-neta',    _solesCaja(k.posicion_neta));
  set('kpi-moto-neta-nota', k.posicion_neta > 0 ? 'nos deben' : k.posicion_neta < 0 ? 'les debemos' : 'saldado');
  var elNeta = document.getElementById('kpi-moto-neta');
  if (elNeta) elNeta.className = 'metric-val ' + (k.posicion_neta > 0 ? 'green' : k.posicion_neta < 0 ? 'amber' : '');
  set('kpi-moto-aldia',   k.al_dia);
  set('kpi-moto-consaldo', k.con_saldo);

  var inpBuscar = document.getElementById('caja-buscar-moto');
  var buscar = (inpBuscar && inpBuscar.value || '').trim().toLowerCase();
  var motos = _motoResumen.motorizados.filter(function(m) {
    return !buscar || String(m.motorizado).toLowerCase().indexOf(buscar) !== -1;
  });
  motos.sort(function(a, b) { return String(a.motorizado).localeCompare(String(b.motorizado)); });

  var html = motos.map(function(m) {
    var abierta = !!_motoDetalles[m.id];
    var estado = m.estado === 'pagado'
      ? '<span class="caja-chip pagado">Pagado</span>' +
        (m.ultimo_pago ? '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + _fechaDisplayCaja(m.ultimo_pago) + '</div>' : '')
      : '<span class="caja-chip pendiente">Pendiente</span>' +
        '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + m.dias_pendientes + ' día' + (m.dias_pendientes === 1 ? '' : 's') + '</div>' +
        (m.dias_abiertos ? '<div class="caja-difiere">' + m.dias_abiertos + ' en proceso</div>' : '');
    var accion = m.dias_liquidables > 0
      ? '<button class="btn-pagar" onclick="marcarMotoPagado(' + m.id + ')">Marcar pagado</button>'
      : m.dias_pendientes > 0
        ? '<span class="caja-tenue" style="font-size:12px">Hay que cerrar sus órdenes</span>'
        : '<span class="caja-tenue" style="font-size:12px">Liquidado</span>';
    var fila = '<tr class="' + (abierta ? 'caja-fila-abierta' : '') + '">' +
      '<td><strong>' + _escCaja(m.motorizado) + '</strong>' +
        (m.medios_por_definir ? '<div class="caja-medio-falta" style="font-size:11px;margin-top:3px">' + m.medios_por_definir + ' medio' + (m.medios_por_definir === 1 ? '' : 's') + ' por definir</div>' : '') + '</td>' +
      '<td>' + m.pedidos + '</td>' +
      '<td style="font-weight:500">' + _solesCaja(m.efectivo) + '</td>' +
      '<td style="font-weight:500">' + _solesCaja(m.yape) + '</td>' +
      '<td style="font-weight:500">' + _solesCaja(m.pago) + '</td>' +
      '<td>' + _saldoCajaHTML(m.saldo, true) +
        (m.dias_difieren ? '<div class="caja-difiere"><i class="ti ti-alert-triangle"></i> Difiere de lo pagado</div>' : '') + '</td>' +
      '<td>' + estado + '</td>' +
      '<td>' + accion + '</td>' +
      '<td class="col-ver-tienda-fijo"><button class="btn btn-sm" title="' + (abierta ? 'Ocultar pedidos' : 'Ver pedidos') + '" onclick="toggleDetalleMotoCaja(' + m.id + ')">' +
        '<i class="ti ' + (abierta ? 'ti-eye-off' : 'ti-eye') + '"></i></button></td>' +
    '</tr>';
    if (abierta) fila += '<tr><td colspan="9" class="caja-detalle-celda">' + _detalleMotoHTML(m.id, m.motorizado) + '</td></tr>';
    return fila;
  }).join('');

  if (!html) {
    var msg = buscar ? 'Ningún motorizado coincide con la búsqueda'
            : _motoFiltroPago === 'pagados' ? 'No hay pagos registrados en el período'
            : _motoFiltroPago === 'pendientes' ? 'No hay pendientes — todo al día ✓'
            : 'Sin pedidos cobrables en el período';
    html = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">' + msg + '</td></tr>';
  }
  if (html === _motoFirma) return;
  _motoFirma = html;
  tbody.innerHTML = html;
  if (typeof hidratarReportes === 'function') hidratarReportes(tbody);
};

async function _cargarDetalleMotoCaja(idMoto) {
  try {
    var r = await fetch(API + '/caja/motorizados/' + idMoto + '/detalle' + _paramsCajaMotos());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (err) {
    console.error('Error detalle caja moto:', err);
    return { error: true };
  }
}

/* Trae resumen + el detalle de los motos abiertos y repinta. Si llega
   una respuesta vieja (otro filtro ya pidió después), se ignora. */
window.renderMotosCaja = async function() {
  if (!document.getElementById('tbody-motos-caja')) return;
  var sec = ++_motoSec;
  try {
    var r = await fetch(API + '/caja/motorizados' + _paramsCajaMotos());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var resumen = await r.json();

    var abiertas = Object.keys(_motoDetalles);
    var detalles = await Promise.all(abiertas.map(_cargarDetalleMotoCaja));
    if (sec !== _motoSec) return;

    _motoResumen = resumen;
    abiertas.forEach(function(id, i) {
      if (_motoDetalles[id]) _motoDetalles[id] = detalles[i];
    });
    pintarMotosCaja();
    _cargarDiasCaja('moto');
  } catch (err) { console.error('Error motos caja:', err); }
};

window.toggleDetalleMotoCaja = async function(idMoto) {
  if (_motoDetalles[idMoto]) {
    delete _motoDetalles[idMoto];
    pintarMotosCaja();
    _cargarDiasCaja('moto');
    return;
  }
  _motoDetalles[idMoto] = { cargando: true };
  pintarMotosCaja();
  _cargarDiasCaja('moto');
  var d = await _cargarDetalleMotoCaja(idMoto);
  if (!_motoDetalles[idMoto]) return; /* lo cerraron mientras cargaba */
  _motoDetalles[idMoto] = d;
  pintarMotosCaja();
};

/* "Marcar pagado" del moto: mismo paso de foto que el de tiendas */
window.marcarMotoPagado = function(idMoto) {
  var m = _motoCaja(idMoto);
  if (!m) return;
  var saldo = parseFloat(m.saldo_liquidable) || 0;
  _abrirPasoFotoPago('moto', idMoto, m.motorizado,
    m.dias_liquidables + ' día' + (m.dias_liquidables === 1 ? '' : 's') + ' por liquidar · ' +
    (saldo > 0 ? 'El moto nos rinde ' : saldo < 0 ? 'Le pagamos ' : 'Saldo ') + _solesCaja(saldo));
};

async function _continuarPagoMoto() {
  var actual = _pagoFotos;
  var m = _motoCaja(actual.id);
  if (!m) { _cerrarFotosPago(); return; }
  /* Lo elegido (el día o todo el período) y solo lo pendiente; los días
     con órdenes en proceso no se liquidan (el monto ya los deja afuera) */
  var saldo = parseFloat(m.saldo_liquidable) || 0;
  var sentido = saldo > 0 ? 'El moto nos rinde'
              : saldo < 0 ? 'Le pagamos al moto'
              : 'Saldo en cero';
  var aviso = m.dias_abiertos
    ? '\n' + m.dias_abiertos + ' día(s) con órdenes en proceso no se liquidan.'
    : '';
  var nFotos = actual.fotos.length;
  if (!confirm('Vas a marcar pagado a ' + m.motorizado + ' ' + _rangoTextoCaja(_motoFiltroDesde, _motoFiltroHasta) + ': ' + _solesCaja(saldo) + '.\n' +
               sentido + ' · ' + m.dias_liquidables + ' día(s).' + aviso + '\n' + nFotos + ' foto(s) del pago.\n\nLa Caja no tiene "desmarcar". ¿Continuar?')) return;

  var btn = document.getElementById('pago-foto-btn-continuar');
  if (btn) btn.disabled = true;
  var json;
  try {
    var resp = await fetch(API + '/caja/motorizados/pagar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_motorizado: actual.id, desde: _motoFiltroDesde, hasta: _motoFiltroHasta, fotos: nFotos }),
    });
    json = await resp.json().catch(function() { return {}; });
    if (!resp.ok || !json.ok) {
      if (btn) btn.disabled = false;
      if (typeof showNotif === 'function') showNotif('Error: ' + (json.error || 'No se pudo marcar pagado'));
      if (resp.status === 409) renderMotosCaja();
      return;
    }
  } catch (err) {
    console.error(err);
    if (btn) btn.disabled = false;
    if (typeof showNotif === 'function') showNotif('Sin conexión: el pago no se registró. Las fotos siguen acá, vuelve a intentar.', 5000);
    return;
  }

  var fallaronCola = 0;
  for (var i = 0; i < actual.fotos.length; i++) {
    try {
      await encolarFotoPagoMoto(json.id_liquidacion, actual.fotos[i].blob, m.motorizado);
    } catch (errCola) {
      console.error('Cola de fotos (pago moto):', errCola);
      fallaronCola++;
    }
  }
  _cerrarFotosPago();
  renderMotosCaja();
  if (typeof showNotif === 'function') {
    showNotif(fallaronCola
      ? 'Pago registrado, pero ' + fallaronCola + ' foto(s) no se pudieron guardar en este dispositivo.'
      : 'Pago registrado · ' + m.motorizado + ' · ' + json.dias + ' día(s)', fallaronCola ? 5000 : 2500);
  }
}

/* ── Init ── */
window.initCaja = function() {
  _cajaFiltroDesde = ''; _cajaFiltroHasta = '';
  _cajaFiltroPago  = 'pendientes';
  _cajaResumenTiendas = null; _cajaDetallesTienda = {}; _cajaFirmaTiendas = '';
  _cerrarFotosPago(); _cajaLiqAbiertas = {};
  _motoFiltroDesde = ''; _motoFiltroHasta = '';
  _motoFiltroPago  = 'pendientes';
  _motoResumen = null; _motoDetalles = {}; _motoFirma = '';
  _liquidezFirma = '';
  ['tiendas','liquidez','motorizados'].forEach(function(t){
    var el = document.getElementById('tab-'+t);
    if (el) el.style.display = t==='tiendas' ? 'block' : 'none';
  });
  /* Arranca como antes: todos los registros, sin fecha (decisión del
     usuario, 5/12); el período elegido se comparte entre Tiendas y
     Motorizados */
  _cajaPer = { modo: 'todos', tipo: '', desde: '', hasta: '', dia: '',
               dias: { tienda: null, moto: null }, firmaDias: { tienda: '', moto: '' } };
  _aplicarRangoCaja();
  _pintarFiltroCaja();
  renderTiendasCaja();

  /* _refrescarCajaActual() ya repinta las 3 tabs y cualquier panel de
     detalle abierto sin importar cuál esté activa — un solo refresco
     cubre toda la página (tbody-tiendas-caja existe siempre, tab
     activa o no, así que sirve de guardia para las 3). */
  if (typeof iniciarRefrescoAutomatico === 'function') {
    iniciarRefrescoAutomatico('tbody-tiendas-caja', _refrescarCajaActual);
  }
};

/* Llegó una foto de un pago: el historial abierto la muestra sin
   esperar el refresco de 8 s (no hace nada fuera de Caja) */
window.addEventListener('velox:foto-subida', function(e) {
  if (!e.detail || !document.getElementById('tbody-tiendas-caja')) return;
  if (e.detail.tipo === 'foto_pago_tienda') renderTiendasCaja();
  if (e.detail.tipo === 'foto_pago_moto') renderMotosCaja();
});

/* ── Editar orden desde Caja ── */
window.editarOrdenDesdeCaja = function(ordenId, diaPagado, fecha, tipo) {
  /* Reutiliza el mismo modal "Actualizar orden" de Todos los pedidos. El
     refresco de caja al guardar ya lo hace guardarActualizarEstadoOrden()
     por su cuenta (ver _refrescarCajaActual más abajo). Si su día ya se
     liquidó, se avisa antes: cambiar montos o estado descuadra lo pagado. */
  if (diaPagado && !confirm('El ' + _fechaDisplayCaja(fecha) + ' ya está marcado como pagado para ' + (tipo === 'moto' ? 'este motorizado' : 'esta tienda') + '.\n' +
      'Editar la orden puede descuadrar esa liquidación (la Caja no tiene "desmarcar").\n\n¿Editar igual?')) {
    return;
  }
  if (typeof abrirActualizarEstadoOrden === 'function') {
    abrirActualizarEstadoOrden(ordenId);
  }
};

/* ── Refresca todo lo que dependa de órdenes dentro de Caja ──
   Se llama desde guardarActualizarEstadoOrden() (js/motorizados.js)
   cada vez que se guarda una orden, sin importar desde qué página se
   abrió el modal. Si Caja no está en pantalla, los guards de cada
   render (if (!tbody) return) hacen que esto no haga nada. */
window._refrescarCajaActual = function() {
  if (typeof renderTiendasCaja === 'function') renderTiendasCaja();
  if (typeof renderMotosCaja   === 'function') renderMotosCaja();
  if (typeof renderLiquidez    === 'function') renderLiquidez();
  /* renderTiendasCaja y renderMotosCaja ya recargan los detalles abiertos */
};
/* ════════════════════════════════════════════
   PAGO ORDEN POR ORDEN (botón NO / SÍ del detalle)
   Caja → Tiendas y Caja → Motorizados. NO (rojo) = el saldo de la
   orden sigue pendiente; al tocarlo: foto del comprobante (cámara o
   galería, obligatoria) → confirmación → POST /caja/ordenes/:id/pagar
   con el idSubida de la foto → recién ahí la foto entra a la cola
   (encolarFoto con ese mismo id: así el servidor la enlaza al pago).
   SÍ (verde) = pagada sola (con su miniatura, fecha y quién) o con su
   día ("Marcar pagado"). Deshacer: solo admin, con motivo.
   Prepago: el delivery ya pagado en verde con su comprobante; si Velox
   además cobró al cliente, "Le debemos" aparte (la orden sigue en NO).
════════════════════════════════════════════ */
function _esAdminCaja() {
  try { return (JSON.parse(localStorage.getItem('velox_usuario') || '{}').rol) === 'admin'; }
  catch (e) { return false; }
}

function _montoSignoCaja(v) {
  v = parseFloat(v) || 0;
  return (v < 0 ? '− ' : '') + _solesCaja(v);
}

function _miniComprobanteHTML(url, titulo) {
  return '<img class="pago-orden-mini" src="' + _escCaja(url) + '" loading="lazy" alt="Comprobante"' +
    atributosVisor(url, titulo) + ' />';
}

/* La orden del detalle abierto, por id (para el botón) */
function _pedidoDetalleCaja(idOrden, lado) {
  /* Tiendas: las órdenes están en los días desplegados de cada tienda */
  var listas = [];
  if (lado === 'moto') {
    for (var m in _motoDetalles) listas.push({ d: _motoDetalles[m], k: m });
  } else {
    for (var t in _cajaDetallesTienda) {
      var ab = (_cajaDetallesTienda[t] && _cajaDetallesTienda[t].abiertos) || {};
      for (var f in ab) listas.push({ d: ab[f], k: t });
    }
  }
  for (var j = 0; j < listas.length; j++) {
    var d = listas[j].d;
    if (!d || !d.pedidos) continue;
    for (var i = 0; i < d.pedidos.length; i++) {
      if (String(d.pedidos[i].id) === String(idOrden)) return { p: d.pedidos[i], idDuenio: listas[j].k };
    }
  }
  return null;
}

/* Quién le paga a quién, con el saldo de la orden (> 0 nos deben) */
function _sentidoPagoOrdenCaja(saldo, lado) {
  saldo = parseFloat(saldo) || 0;
  if (lado === 'moto') {
    return saldo > 0 ? 'El motorizado le entrega a Velox ' + _solesCaja(saldo)
                     : 'Velox le paga al motorizado ' + _solesCaja(saldo);
  }
  return saldo > 0 ? 'La tienda le paga a Velox ' + _solesCaja(saldo)
                   : 'Velox le paga a la tienda ' + _solesCaja(saldo);
}

/* Celda "Pago" de una orden. nombre = la tienda o el moto (para el visor) */
function _celdaPagoOrdenHTML(p, lado, nombre) {
  var pd = p.pago_detalle || { forma: null };
  if (pd.forma === 'orden') {
    var titulo = 'Comprobante · #' + p.codigo + ' · ' + (lado === 'moto' ? 'Pago al motorizado' : 'Pago a tienda') +
      (nombre ? ' · ' + nombre : '') + ' · ' + _fechaDisplayCaja(pd.fecha_pago);
    return '<div class="pago-orden">' +
        '<span class="pago-orden-si">SÍ</span>' +
        (pd.foto_url ? _miniComprobanteHTML(pd.foto_url, titulo)
          : pd.foto_pendiente ? '<span class="pago-orden-subiendo" title="La foto del comprobante todavía se está subiendo"><i class="ti ti-cloud-upload"></i></span>' : '') +
      '</div>' +
      '<div class="pago-orden-quien">' + _fechaDisplayCaja(pd.fecha_pago) + (pd.usuario ? ' · ' + _escCaja(pd.usuario) : '') + '</div>' +
      (pd.difiere ? '<div class="caja-difiere">Difiere: se pagó ' + _montoSignoCaja(pd.saldo_pagado) + '</div>' : '') +
      (_esAdminCaja() ? '<button type="button" class="pago-orden-deshacer" onclick="deshacerPagoOrdenCaja(\'' +
        _escCaja(String(p.id)) + '\',\'' + lado + '\')">Deshacer</button>' : '');
  }
  if (pd.forma === 'dia') {
    return '<span class="pago-orden-si">SÍ</span>' +
      '<div class="pago-orden-quien">día liquidado' + (pd.fecha_pago ? ' ' + _fechaDisplayCaja(pd.fecha_pago) : '') + '</div>';
  }
  if (!(parseFloat(p.saldo) || 0)) return '<span class="caja-tenue" title="Esta orden no tiene saldo">—</span>';
  return '<button type="button" class="pago-orden-no" title="Pagar esta orden (pide el comprobante)" ' +
    'onclick="pagarOrdenCaja(\'' + _escCaja(String(p.id)) + '\',\'' + lado + '\',this)">NO</button>';
}

/* La misma marca, de SOLO LECTURA, para las pantallas de la tienda ("Mi
   cuenta") y del moto ("Gestión / Motorizado"). k = el o.caja que manda el
   servidor: { cobrable, pago_orden, fecha_pago (su día liquidado) } y el
   saldo de ese lado. Sin botones: pagar es de la Caja. */
function _ddmmCaja(f) {
  f = String(f || '');
  return f.length >= 10 ? f.slice(8, 10) + '/' + f.slice(5, 7) : '—';
}

function pagoOrdenSoloLecturaHTML(k, saldo, titulo) {
  k = k || {};
  if (k.pago_orden) {
    var po = k.pago_orden;
    return '<div class="pago-orden">' +
        '<span class="pago-orden-si">SÍ</span>' +
        (po.foto_url ? _miniComprobanteHTML(po.foto_url, (titulo || 'Comprobante') + ' · ' + _ddmmCaja(po.fecha_pago))
          : po.foto_pendiente ? '<span class="pago-orden-subiendo" title="La foto del comprobante todavía se está subiendo"><i class="ti ti-cloud-upload"></i></span>' : '') +
      '</div>' +
      '<div class="pago-orden-quien">pagado ' + _ddmmCaja(po.fecha_pago) + '</div>';
  }
  if (k.fecha_pago) {
    return '<span class="pago-orden-si">SÍ</span>' +
      '<div class="pago-orden-quien">con el día ' + _ddmmCaja(k.fecha_pago) + '</div>';
  }
  if (!k.cobrable || !(parseFloat(saldo) || 0)) return '';
  return '<span class="pago-orden-no solo-lectura" title="Todavía no se pagó">NO</span>' +
    '<div class="pago-orden-quien">pendiente</div>';
}

/* Columna Delivery del detalle de la tienda: el prepago, en verde y
   con su comprobante */
function _deliveryTiendaCajaHTML(p) {
  var html = _solesCaja(p.delivery);
  if (p.pago_oficina !== 'pre') return html;
  return html + '<div class="pago-orden-prepago"><i class="ti ti-circle-check"></i> Pagado (prepago)' +
      (p.comprobante_prepago_url ? ' ' + _miniComprobanteHTML(p.comprobante_prepago_url, 'Comprobante del prepago · #' + p.codigo) : '') +
    '</div>' +
    (p.comprobante_prepago_url ? '' : '<div class="caja-medio-falta" style="font-size:11px">sin comprobante</div>');
}

/* Columna Retenido: en un prepago, lo cobrado al cliente es lo que
   Velox todavía le debe a la tienda (aparte, así no parece saldada) */
function _retenidoTiendaCajaHTML(p) {
  var ret = parseFloat(p.retenido) || 0;
  var html = ret ? _solesCaja(ret) : '<span class="caja-tenue">S/ 0.00</span>';
  if (p.pago_oficina !== 'pre' || !ret) return html;
  return html + '<div class="pago-orden-ledebemos">Le debemos ' + _solesCaja(ret) +
    '<small>cobrado al cliente</small></div>';
}

function _refrescarCajaLado(lado) {
  if (lado === 'moto') { if (typeof renderMotosCaja === 'function') renderMotosCaja(); }
  else if (typeof renderTiendasCaja === 'function') renderTiendasCaja();
}

window.pagarOrdenCaja = async function(idOrden, lado, btn) {
  var hallada = _pedidoDetalleCaja(idOrden, lado);
  if (!hallada || typeof pedirFoto !== 'function') return;
  var p = hallada.p;
  var blob = await pedirFoto({ titulo: 'Comprobante del pago · #' + p.codigo, textoOk: 'Usar comprobante', galeria: true });
  if (!blob) return;  /* sin comprobante no se paga */

  var idSubida = nuevoIdSubidaFoto();
  var urlVista = URL.createObjectURL(blob);
  var duenio = lado === 'moto' ? (p.tienda ? 'Tienda ' + p.tienda : '') : '';
  abrirVentanaConfirmar({
    titulo: 'Pagar la orden #' + p.codigo,
    icono: 'ti-cash',
    infoHTML: '#' + escHTML(p.codigo) + ' · ' + escHTML(p.dest_nombre || '—') + (duenio ? ' · ' + escHTML(duenio) : '') +
      ' · ' + _fechaDisplayCaja(p.fecha),
    cuerpoHTML:
      '<div style="font-weight:600;margin-bottom:8px">' + escHTML(_sentidoPagoOrdenCaja(p.saldo, lado)) + '</div>' +
      '<img src="' + urlVista + '" alt="Comprobante" style="display:block;max-width:100%;max-height:200px;border-radius:var(--radius-md);margin-bottom:8px" />' +
      '<div style="font-size:12px;color:var(--color-text-secondary)">La orden queda en <strong>SÍ</strong>, con este comprobante, tu nombre y la fecha de hoy. ' +
      '"Marcar pagado" ya no la vuelve a pagar.</div>',
    textoConfirmar: 'Confirmar pago',
    claseConfirmar: 'btn-pagar-orden',
    textoEnCurso: 'Pagando…',
    botonOrigen: btn,
    onCancelar: function() { URL.revokeObjectURL(urlVista); },
    onConfirmar: async function() {
      var r = await fetch(API + '/caja/ordenes/' + encodeURIComponent(idOrden) + '/pagar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lado: lado, idSubida: idSubida }),
      });
      var json = await r.json().catch(function() { return {}; });
      if (r.status === 409) { _refrescarCajaLado(lado); return { cerrar: true, aviso: json.error || 'Esta orden ya estaba pagada.' }; }
      if (!r.ok) return { error: json.error || 'No se pudo registrar el pago.' };
      /* El pago ya existe: el comprobante entra a la cola con su id */
      var aviso = '#' + p.codigo + ': pagada (SÍ)';
      try {
        await encolarFoto(idOrden, lado === 'moto' ? 'comprobante_pago_moto' : 'comprobante_pago_tienda', blob, p.codigo, idSubida);
      } catch (errCola) {
        console.error('Cola de fotos (comprobante):', errCola);
        aviso += ', pero el comprobante no se pudo guardar en este teléfono';
      }
      URL.revokeObjectURL(urlVista);
      _refrescarCajaLado(lado);
      return { cerrar: true, aviso: aviso };
    },
  });
};

window.deshacerPagoOrdenCaja = function(idOrden, lado) {
  var hallada = _pedidoDetalleCaja(idOrden, lado);
  if (!hallada) return;
  var p = hallada.p, pd = p.pago_detalle || {};
  abrirVentanaConfirmar({
    titulo: 'Deshacer el pago de #' + p.codigo,
    icono: 'ti-arrow-back-up',
    infoHTML: '#' + escHTML(p.codigo) + ' · pagada el ' + _fechaDisplayCaja(pd.fecha_pago) + (pd.usuario ? ' por ' + escHTML(pd.usuario) : ''),
    cuerpoHTML:
      '<div style="margin-bottom:8px">La orden vuelve a <strong>NO</strong> (pendiente). El pago no se borra: queda en el historial con tu nombre y el motivo.</div>' +
      '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px" for="deshacer-pago-motivo">Motivo</label>' +
      '<textarea id="deshacer-pago-motivo" maxlength="300" rows="3" style="width:100%;box-sizing:border-box" placeholder="Ej.: se marcó la orden equivocada"></textarea>',
    textoConfirmar: 'Deshacer pago',
    claseConfirmar: 'btn-danger',
    textoEnCurso: 'Deshaciendo…',
    onConfirmar: async function(el) {
      var motivo = (el.querySelector('#deshacer-pago-motivo').value || '').trim();
      if (motivo.length < 3) return { error: 'Escribí el motivo para deshacer el pago.' };
      var r = await fetch(API + '/caja/ordenes/' + encodeURIComponent(idOrden) + '/deshacer-pago', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lado: lado, motivo: motivo }),
      });
      var json = await r.json().catch(function() { return {}; });
      if (!r.ok) {
        if (r.status === 409) { _refrescarCajaLado(lado); return { cerrar: true, aviso: json.error }; }
        return { error: json.error || 'No se pudo deshacer el pago.' };
      }
      _refrescarCajaLado(lado);
      return { cerrar: true, aviso: '#' + p.codigo + ': el pago se deshizo (vuelve a NO)' };
    },
  });
};

/* Cuando llega una foto de comprobante, se repinta para mostrar la miniatura */
window.addEventListener('velox:foto-subida', function(e) {
  var t = e.detail && e.detail.tipo;
  if (t === 'comprobante_pago_tienda' || t === 'comprobante_prepago') _refrescarCajaLado('tienda');
  if (t === 'comprobante_pago_moto') _refrescarCajaLado('moto');
});
