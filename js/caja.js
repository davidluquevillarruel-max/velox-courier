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
/* Por cobrar / Por pagar / Ambos (''): UNO para Tiendas y Motorizados,
   así se mantiene al pasar de una pestaña a la otra */
var _cajaSentido = '';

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
window.cambiarTab = function(id, btn, sinRender) {
  ['tiendas','liquidez','motorizados','facturas'].forEach(function(t){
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
  /* Facturas (solo admin, js/facturas.js); sinRender: quien la abre ya la pinta */
  if (id === 'facturas' && !sinRender) renderFacturasCaja();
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

/* ── Por cobrar / Por pagar / Ambos (11/12) ──
   Se combina con Pendientes / Pagados / Todos, el período y el buscador.
   El servidor manda el sentido de cada fila y de cada día (el signo del
   saldo que se ve: > 0 nos debe, verde · < 0 le debemos, ámbar) y, con
   el filtro, los indicadores y los montos de los botones amarillo / azul
   ya filtrados: acá solo se elige y se cuenta. La tienda / el moto (su
   propia Caja) no lo tiene. */
var _TEXTO_SENTIDO = { cobrar: 'Por cobrar', pagar: 'Por pagar' };
function _sentidoActivoCaja() { return _miCaja ? '' : _cajaSentido; }
function _paramSentidoCaja() { var s = _sentidoActivoCaja(); return s ? '&sentido=' + s : ''; }

/* Los botones, con cuántas filas de la lista (con el buscador) hay en cada uno */
function _pintarSentidoCaja(lado, filas) {
  var cont = document.getElementById('caja-sentido-' + _sufijoCaja(lado));
  if (!cont) return;
  var n = { cobrar: 0, pagar: 0 };
  filas.forEach(function(x) { if (n[x.sentido] !== undefined) n[x.sentido]++; });
  var html = ['cobrar', 'pagar', ''].map(function(s) {
    return '<button type="button" class="' + (s ? 'caja-sentido-' + s : '') + (_cajaSentido === s ? ' active' : '') + '" ' +
      'aria-pressed="' + (_cajaSentido === s) + '" onclick="filtroSentidoCaja(\'' + s + '\')">' +
      (s ? _TEXTO_SENTIDO[s] + ' <span class="caja-sentido-n">(' + n[s] + ')</span>' : 'Ambos') + '</button>';
  }).join('');
  if (cont.innerHTML !== html) cont.innerHTML = html;
}

/* La fila que ya no es del filtro (sigue por tener el detalle abierto) */
function _claseFueraSentidoCaja(x) { return _cajaSentido && x.sentido !== _cajaSentido ? ' caja-fila-salio' : ''; }

window.filtroSentidoCaja = function(s) {
  _cajaSentido = s === 'cobrar' || s === 'pagar' ? s : '';
  _cajaFirmaTiendas = ''; _motoFirma = '';
  /* los dos lados: al pasar al otro ya está elegido */
  if (_cajaResumenTiendas) pintarTiendasCaja();
  if (_motoResumen) pintarMotosCaja();
  _recargarListaCaja();   /* los indicadores y los montos de los botones, del servidor */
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
  if (_cajaSentido) p.push('sentido=' + _cajaSentido);
  if (_cajaFiltroDesde) p.push('desde=' + _cajaFiltroDesde);
  if (_cajaFiltroHasta) p.push('hasta=' + _cajaFiltroHasta);
  return '?' + p.join('&');
}

/* Saldo con su sentido: > 0 nos debe (verde) · < 0 le debemos (ámbar) */
function _saldoCajaHTML(saldo, grande) {
  saldo = parseFloat(saldo) || 0;
  var clase = saldo > 0 ? 'pos' : saldo < 0 ? 'neg' : 'cero';
  /* La tienda / el moto lo lee desde su lado (D-041) */
  var texto = _esDuenioCaja()
    ? (saldo > 0 ? 'le debés a Velox' : saldo < 0 ? 'Velox te debe' : 'saldado')
    : (saldo > 0 ? 'nos debe' : saldo < 0 ? 'le debemos' : 'saldado');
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

/* ════════════════════════════════════════════
   DETALLE POR DÍAS de una tienda / un moto (el ojito de la lista)
   Una sola pantalla para Caja → Tiendas y Caja → Motorizados: lo que
   cambia de un lado al otro está en _LADOS_DIAS_UI (la ruta, las
   columnas de cada día, cómo se dice quién le paga a quién, la tabla de
   órdenes del día y la cola de la foto del pago).
   Adentro, su propio filtro de períodos (el componente compartido,
   js/filtro-periodo.js), por defecto "Últimos 7 días", y una fila por
   DÍA (GET /caja/<lado>/:id/por-dia): pedidos, las columnas del lado,
   PENDIENTE DEL DÍA (solo lo que falta; lo pagado orden por orden va
   abajo, aparte) y el pago del día NO / SÍ. El ojito de cada día
   despliega sus órdenes con su NO / SÍ de siempre (/detalle de ese día).
   Arriba de los días: AMARILLO = paga los días pendientes del período
   elegido; AZUL = toda la deuda, cualquier fecha. Los tres pagos piden
   la foto del comprobante y la contraseña (ver _iniciarPagoCaja). El
   filtro de arriba de la Caja queda para la lista: no cambia el detalle.
   Estado por tienda / moto abierto (_mapaDiasCaja(lado)[id]):
   { per: {modo, tipo, desde, hasta}, pagina, abiertos: {fecha: detalle},
     data: respuesta de por-dia | null, error }
════════════════════════════════════════════ */
var _CAJA_DIAS_POR_PAGINA = 15;

var _LADOS_DIAS_UI = {
  tienda: {
    api: 'tiendas', campoId: 'id_tienda',
    nombre: function(id) { if (_miCaja) return _miCaja.nombre; var t = _tiendaCaja(id); return t ? t.tienda : 'la tienda'; },
    columnas: [{ titulo: 'Delivery', campo: 'delivery' }, { titulo: 'Cobrado', campo: 'retenido' }],
    /* monto > 0 = la tienda nos debe */
    sentidoCorto: function(m) { return (m > 0 ? 'nos paga ' : m < 0 ? 'le pagamos ' : '') + _solesCaja(m); },
    sentidoLargo: function(m) { return m > 0 ? 'La tienda le paga a Velox' : m < 0 ? 'Velox le paga a la tienda' : 'Saldo en cero'; },
    deuda: 'toda la deuda de la tienda',
    tituloFoto: 'Pago a tienda',
    tablaOrdenes: function(id, fecha, d, nombre) { return _tablaPedidosTiendaHTML(d, nombre); },
    encolar: function(idLiq, blob, nombre) { return encolarFotoPagoTienda(idLiq, blob, nombre); },
  },
  moto: {
    api: 'motorizados', campoId: 'id_motorizado',
    nombre: function(id) { if (_miCaja) return _miCaja.nombre; var m = _motoCaja(id); return m ? m.motorizado : 'el motorizado'; },
    columnas: [{ titulo: 'Efectivo', campo: 'efectivo' }, { titulo: 'Yape', campo: 'yape' }, { titulo: 'Su pago', campo: 'pago' }],
    /* monto > 0 = el moto tiene plata de Velox (nos la entrega) */
    sentidoCorto: function(m) { return (m > 0 ? 'el moto nos entrega ' : m < 0 ? 'le pagamos ' : '') + _solesCaja(m); },
    sentidoLargo: function(m) { return m > 0 ? 'El motorizado le entrega a Velox' : m < 0 ? 'Velox le paga al motorizado' : 'Saldo en cero'; },
    deuda: 'toda la deuda del moto',
    tituloFoto: 'Pago al motorizado',
    tablaOrdenes: function(id, fecha, d, nombre) { return _tablaPedidosMotoHTML(id, fecha, d, nombre); },
    encolar: function(idLiq, blob, nombre) { return encolarFotoPagoMoto(idLiq, blob, nombre); },
  },
};

/* Las tiendas / motos abiertas */
function _mapaDiasCaja(lado) { return lado === 'moto' ? _motoDetalles : _cajaDetallesTienda; }
function _repintarCaja(lado) {
  if (_miCaja) { _pintarMiCaja(); return; }      /* la Caja de la tienda / del moto */
  if (lado === 'moto') pintarMotosCaja(); else pintarTiendasCaja();
}
function _recargarListaLado(lado) {
  if (_miCaja) { _recargarDetalleDias(_miCaja.lado, _miCaja.id); return; }
  if (lado === 'moto') renderMotosCaja(); else renderTiendasCaja();
}

/* La pestaña Pendientes / Pagados / Todos de cada lado (Caja → Tiendas,
   → Motorizados y la Caja de la tienda / del moto) */
/* La nota de los indicadores (dice si están filtrados) */
function _notaKpisCaja(quienes) {
  var moto = quienes === 'motos';
  return 'Los indicadores miran lo pendiente del período (días sin marcar pagado)' +
    (_cajaSentido === 'cobrar' ? (moto ? ', solo de los motorizados que nos deben.' : ', solo de las tiendas que nos deben.')
      : _cajaSentido === 'pagar' ? (moto ? ', solo de los motorizados a los que les debemos.' : ', solo de las tiendas a las que les debemos.')
      : '.');
}

function _pestanaDiasCaja(lado) { return lado === 'moto' ? _motoFiltroPago : _cajaFiltroPago; }
/* ¿El día va en esa pestaña? (en_pendientes / en_pagados los decide el
   servidor, claseDia: Pendientes = NO, EN REVISIÓN y AJUSTE; Pagados = SÍ
   y sin saldo) */
function _diaEnPestanaCaja(d, pestana) {
  if (pestana === 'todos') return true;
  /* Un servidor que todavía no manda en_pendientes / en_pagados (no se
     reinició después de actualizar): la regla de antes, así no esconde
     días en NO. */
  if (d.en_pendientes === undefined) {
    var pendiente = d.estado === 'pendiente' || d.estado === 'revision' || !!_numCaja(d.ajuste);
    return pestana === 'pendientes' ? pendiente : !pendiente;
  }
  return pestana === 'pendientes' ? !!d.en_pendientes : !!d.en_pagados;
}

function _nuevoDetalleDiasCaja() {
  return { per: { modo: 'dias', tipo: '', desde: '', hasta: '' }, pagina: 1, abiertos: {}, data: null, error: false };
}

/* Las órdenes de un día abierto de una tienda (la tabla de siempre, con su NO / SÍ) */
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
      '<td>' + (_esGestorCaja() ? '<button class="btn btn-sm" title="Editar orden" onclick="editarOrdenDesdeCaja(' + p.id + ',' + (p.dia_pagado ? 1 : 0) + ',\'' + p.fecha + '\')">' +
        '<i class="ti ti-pencil"></i> Editar</button>' : '') + '</td>' +
    '</tr>';
  }).join('');
  if (!filas) filas = '<tr><td colspan="9" style="text-align:center;padding:12px;color:var(--color-text-tertiary)">Sin órdenes en la Caja este día</td></tr>';
  return '<div class="caja-detalle caja-dia-ordenes"><table>' +
    '<thead><tr><th>N° pedido</th><th>Estado</th><th>Medio de pago</th><th>Delivery</th>' +
      '<th>Retenido</th><th>Saldo</th><th>Pre/Post</th><th>Pago</th><th></th></tr></thead>' +
    '<tbody>' + filas + '</tbody></table></div>';
}

/* Las órdenes de un día abierto de un moto, con su NO / SÍ, y arriba el
   reporte en imagen de ese día (js/reporte-moto.js, solo admin) */
function _tablaPedidosMotoHTML(idMoto, fecha, d, nombre) {
  if (!d || d.cargando) return '<div class="caja-tenue" style="padding:10px 12px;font-size:12px">Cargando órdenes…</div>';
  if (d.error) return '<div style="padding:10px 12px;font-size:12px;color:var(--color-red-text)">No se pudieron cargar las órdenes.</div>';
  var filas = d.pedidos.map(function(p) {
    return '<tr>' +
      '<td><strong>#' + _escCaja(p.codigo) + '</strong><div class="caja-tenue" style="font-size:11px">' + _escCaja(p.dest_nombre || '—') + '</div></td>' +
      '<td>' + _escCaja(p.tienda) + '</td>' +
      '<td><span class="caja-estado ' + _escCaja(p.estado) + '">' + _escCaja(_ESTADO_CAJA_LABEL[p.estado] || p.estado) + '</span></td>' +
      '<td>' + _medioPagoCajaHTML(p) +
        (p.cobrado && !p.en_mano ? '<div class="caja-tenue" style="font-size:11px">cobró ' + _solesCaja(p.cobrado) + ', no pasó por el moto</div>' : '') + '</td>' +
      '<td>' + (p.en_mano ? _solesCaja(p.en_mano) : '<span class="caja-tenue">S/ 0.00</span>') + '</td>' +
      '<td>' + _solesCaja(p.pago_moto) + '</td>' +
      '<td>' + _saldoCajaHTML(p.saldo, false) + '</td>' +
      '<td>' + _celdaPagoOrdenHTML(p, 'moto', nombre) + '</td>' +
      '<td>' + (_esGestorCaja() ? '<button class="btn btn-sm" title="Editar orden" onclick="editarOrdenDesdeCaja(' + p.id + ',' + (p.dia_pagado ? 1 : 0) + ',\'' + p.fecha + '\',\'moto\')">' +
        '<i class="ti ti-pencil"></i> Editar</button>' : '') + '</td>' +
    '</tr>';
  }).join('');
  if (!filas) filas = '<tr><td colspan="9" style="text-align:center;padding:12px;color:var(--color-text-tertiary)">Sin órdenes en la Caja este día</td></tr>';
  var reporte = typeof botonesReporteMotoHTML === 'function' ? botonesReporteMotoHTML(idMoto, fecha, nombre) : '';
  return (reporte ? '<div class="caja-dia-reporte">' + reporte + '</div>' : '') +
    '<div class="caja-detalle caja-dia-ordenes"><table>' +
    '<thead><tr><th>N° pedido</th><th>Tienda</th><th>Estado</th><th>Medio de pago</th>' +
      '<th>En mano</th><th>Su pago</th><th>Saldo</th><th>Pago</th><th></th></tr></thead>' +
    '<tbody>' + filas + '</tbody></table></div>';
}

/* CUÁLES son las órdenes en proceso de un día (o de varios): código,
   moto, estado y fecha (y la tienda en la Caja del moto). La lista del
   día solo trae las órdenes cerradas, así que la que está en proceso no
   se ve ahí: con el link (gestores) se abre en "Actualizar orden". */
function _ordenesEnProcesoHTML(ordenes, lado) {
  if (!ordenes || !ordenes.length) return '';
  var gestor = _esGestorCaja();
  return '<ul class="caja-enproceso-lista">' + ordenes.map(function(o) {
    var codigo = '#' + _escCaja(o.codigo);
    var link = gestor
      ? '<a href="#" title="Abrir la orden ' + codigo + '" onclick="abrirOrdenEnProcesoCaja(\'' + _escCaja(String(o.id)) + '\');return false">' + codigo + '</a>'
      : '<strong>' + codigo + '</strong>';
    return '<li>' + link +
      (lado === 'moto' ? ' · ' + _escCaja(o.tienda || '') : '') +
      ' · ' + _escCaja(o.motorizado || 'Sin moto') +
      ' · En proceso' + (o.por_completar ? ' (Por completar)' : '') +
      ' · ' + _ddmmCaja(o.fecha) + '</li>';
  }).join('') + '</ul>';
}

/* Todas las órdenes de una lista de días en proceso ([{ fecha, lista }]) */
function _ordenesDeDiasEnProceso(dias) {
  var todas = [];
  (dias || []).forEach(function(x) { todas = todas.concat(x.lista || []); });
  return todas;
}

window.abrirOrdenEnProcesoCaja = function(ordenId) {
  if (typeof abrirActualizarEstadoOrden === 'function') abrirActualizarEstadoOrden(ordenId);
};

/* Los días que quedan afuera por tener órdenes en proceso */
function _diasEnProcesoTexto(lista) {
  return (lista || []).map(function(x) {
    return _ddmmCaja(x.fecha) + ' (' + x.ordenes + (x.ordenes === 1 ? ' orden' : ' órdenes') + ')';
  }).join(', ');
}

/* Columna "Pendiente del día" (con lo que está EN REVISIÓN, el último
   rechazo y el AJUSTE de un día ya pagado, D-041) */
function _pendienteDiaHTML(d) {
  var html;
  if (d.estado === 'pagado') {
    html = '<span class="caja-tenue">S/ 0.00</span>' +
      '<div class="pago-orden-quien">pagado ' + _montoSignoCaja(d.liquidado.saldo_pagado) + '</div>';
  } else if (d.estado === 'pendiente' || d.estado === 'revision') {
    html = _saldoCajaHTML(d.pendiente, false);
  } else {
    html = '<span class="caja-tenue">S/ 0.00</span>';
  }
  if (d.ordenes_pagadas) {
    html += '<div class="caja-dia-yapagado">' + _montoSignoCaja(d.pagado_por_orden) + ' ya pagado por orden' +
      (d.ordenes_pagadas > 1 ? ' (' + d.ordenes_pagadas + ')' : '') + '</div>';
  }
  if (d.ordenes_en_revision) {
    html += '<div class="caja-dia-revision-nota">' + _montoSignoCaja(d.monto_en_revision) + ' en revisión (' +
      d.ordenes_en_revision + (d.ordenes_en_revision === 1 ? ' orden' : ' órdenes') + ')</div>';
  }
  if (_numCaja(d.ajuste)) html += _ajusteDiaHTML(d);
  if (d.rechazo) {
    html += '<div class="caja-dia-rechazo" title="Rechazado por ' + _escCaja(d.rechazo.revisada_por || '') + '">' +
      '<i class="ti ti-circle-x"></i> Rechazado ' + _ddmmCaja(d.rechazo.revisada_en) + ': ' + _escCaja(d.rechazo.motivo) + '</div>';
  }
  return html;
}

/* Columna "Pago": NO (rojo, paga el día) / SÍ (verde, con fecha y comprobante) */
function _pagoDiaHTML(lado, id, d, nombre) {
  var cfg = _LADOS_DIAS_UI[lado];
  var args = '\'' + lado + '\',' + id + ',\'' + d.fecha + '\'';
  /* EN REVISIÓN: lo subió la tienda / el moto y espera aprobación (ÁMBAR) */
  if (d.estado === 'revision' && d.revision) {
    return _revisionPagoHTML(lado, id, nombre, { idLiq: d.revision.id_liquidacion, monto: d.revision.monto,
      subido_en: d.revision.subido_en, usuario: d.revision.usuario, fotos: d.revision.fotos,
      fotos_pendientes: d.revision.fotos_pendientes, fecha: d.fecha, tipo: 'dias' });
  }
  if (d.estado === 'pagado') {
    var l = d.liquidado, varios = l.pago_varios;
    /* Pago de varios días: la misma foto sale en cada uno; se aclara que es
       la del pago entero (sus días y su monto total), no la de este día */
    var referencial = varios
      ? 'Foto referencial del ' + _ddmmCaja(varios.desde) + ' al ' + _ddmmCaja(varios.hasta) + ' · pago total ' + _solesCaja(varios.total)
      : '';
    var titulo = cfg.tituloFoto + ' · ' + (nombre || '') +
      (varios ? ' · ' + referencial : ' · día ' + _ddmmCaja(d.fecha)) + ' · pagado ' + _ddmmCaja(l.fecha_pago);
    var fotos = (l.fotos || []).map(function(u, i) {
      return i === 0 ? _miniComprobanteHTML(u, titulo)
        : '<span hidden' + atributosVisor(u, titulo) + '></span>';   /* las demás, para las flechas del visor */
    }).join('');
    return '<div class="pago-orden" data-visor-grupo>' +
        '<span class="pago-orden-si">SÍ</span>' + fotos +
        (l.fotos_pendientes && !(l.fotos || []).length ? '<span class="pago-orden-subiendo" title="La foto del comprobante todavía se está subiendo"><i class="ti ti-cloud-upload"></i></span>' : '') +
      '</div>' +
      (varios && (l.fotos || []).length ? '<div class="pago-orden-referencial">' + _escCaja(referencial) + '</div>' : '') +
      '<div class="pago-orden-quien">' + _ddmmCaja(l.fecha_pago) + (l.usuario ? ' · ' + _escCaja(l.usuario) : '') + '</div>' +
      (_esAdminCaja() && !d.revision ? '<button type="button" class="pago-orden-deshacer" onclick="deshacerDiaCaja(' + args + ')">Deshacer</button>' : '') +
      /* El pago del AJUSTE de este día, en revisión o para pagar */
      (d.revision && d.revision.tipo === 'ajuste'
        ? _revisionPagoHTML(lado, id, nombre, { idLiq: d.revision.id_liquidacion, monto: d.revision.monto,
            subido_en: d.revision.subido_en, usuario: d.revision.usuario, fotos: d.revision.fotos,
            fotos_pendientes: d.revision.fotos_pendientes, fecha: d.fecha, tipo: 'ajuste' })
        : _botonAjusteHTML(lado, id, d));
  }
  if (d.estado === 'por_orden') {
    return '<span class="pago-orden-si">SÍ</span><div class="pago-orden-quien">orden por orden</div>' +
      (d.revision && d.revision.tipo === 'ajuste'
        ? _revisionPagoHTML(lado, id, nombre, { idLiq: d.revision.id_liquidacion, monto: d.revision.monto,
            subido_en: d.revision.subido_en, usuario: d.revision.usuario, fotos: d.revision.fotos,
            fotos_pendientes: d.revision.fotos_pendientes, fecha: d.fecha, tipo: 'ajuste' })
        : _botonAjusteHTML(lado, id, d));
  }
  /* Día sin saldo (nada que cobrar ni devolver, 9/12): no se paga */
  if (d.estado === 'sin_saldo') {
    return '<span class="pago-orden-si caja-sin-saldo" title="Nada que cobrar ni devolver: este día no se paga">SÍ</span>' +
      '<div class="pago-orden-quien">sin saldo</div>';
  }
  if (d.estado !== 'pendiente') return '<span class="caja-tenue" title="Este día no tiene saldo">—</span>';
  if (d.en_proceso) {
    return '<button type="button" class="pago-orden-no" disabled title="Tiene órdenes en proceso">NO</button>' +
      '<div class="caja-dia-enproceso">' + d.en_proceso + (d.en_proceso === 1 ? ' orden' : ' órdenes') + ' en proceso: se paga cuando se cierren' +
        _ordenesEnProcesoHTML(d.en_proceso_ordenes, lado) + '</div>';
  }
  if (d.ordenes_en_revision) {
    return '<button type="button" class="pago-orden-no" disabled title="Tiene una orden en revisión">NO</button>' +
      '<div class="caja-dia-enproceso">Hay una orden en revisión: el día se paga cuando la revisen</div>';
  }
  /* La tienda / el moto solo paga lo que le debe a Velox; lo demás se lo paga la oficina */
  if (_esDuenioCaja() && !(_numCaja(d.pendiente) > 0)) {
    return '<span class="pago-orden-no solo-lectura">NO</span><div class="pago-orden-quien">te lo paga Velox</div>';
  }
  return '<button type="button" class="pago-orden-no" title="Pagar lo pendiente de este día (pide el comprobante y tu contraseña)" ' +
    'onclick="pagarDiaCaja(' + args + ',this)">NO</button>';
}

function _detalleDiasHTML(lado, id, nombre) {
  var cfg = _LADOS_DIAS_UI[lado];
  var st = _mapaDiasCaja(lado)[id];
  var per = st ? st.per : { modo: 'dias' };
  var pre = '\'' + lado + '\',' + id;
  var barra = '<div class="caja-tienda-filtro">' + filtroPeriodoBarraHTML({
    /* El componente llama onPeriodo('semana'): con bind van también el lado y el id */
    id: 'caja-per-' + lado + '-' + id, modo: per.modo, tipo: per.tipo, desde: per.desde, hasta: per.hasta,
    onDias: 'cajaDiasPeriodo.bind(null,' + pre + ',\'dias\')',
    onPeriodo: 'cajaDiasPeriodo.bind(null,' + pre + ')',
    onTodos: 'cajaDiasPeriodo.bind(null,' + pre + ',\'todos\')',
  }) + '</div>';
  if (!st || !st.data) {
    return '<div class="caja-tienda-dias">' + barra +
      '<div style="padding:12px 4px;font-size:12px;color:' + (st && st.error ? 'var(--color-red-text)">No se pudieron cargar los días.' : 'var(--color-text-tertiary)">Cargando días…') + '</div></div>';
  }
  var j = st.data;

  /* Los dos botones, con quién le paga a quién */
  var pg = j.pagable, dt = j.deuda;
  var nota = function(x) {
    var partes = [];
    if (x.dias_en_revision && x.dias_en_revision.length) partes.push('En revisión: ' + x.dias_en_revision.map(_ddmmCaja).join(', '));
    if (x.dias_en_proceso && x.dias_en_proceso.length) {
      partes.push('No se pagan (órdenes en proceso): ' + _escCaja(_diasEnProcesoTexto(x.dias_en_proceso)) +
        _ordenesEnProcesoHTML(_ordenesDeDiasEnProceso(x.dias_en_proceso), lado));
    }
    return partes.join(' · ');
  };
  /* La tienda / el moto: lo que le debe a Velox (el servidor ya los suma así) */
  var duenio = _esDuenioCaja();
  var sentido = _sentidoActivoCaja();
  var cuales = sentido ? 'días ' + _TEXTO_SENTIDO[sentido].toLowerCase() : 'días seleccionados';
  var botones = '<div class="caja-tienda-botones">' +
      '<button type="button" class="btn caja-btn-amarillo" ' + (pg.dias ? '' : 'disabled ') +
        'onclick="pagarRangoCaja(' + pre + ',false,this)">' +
        (duenio ? 'Pagar · días seleccionados (' + _solesCaja(pg.monto) + ')'
                : 'Marcar pagado · ' + cuales + ' (' + _escCaja(cfg.sentidoCorto(pg.monto)) + ')') + '</button>' +
      '<button type="button" class="btn caja-btn-azul" ' + (dt.dias ? '' : 'disabled ') +
        'onclick="pagarRangoCaja(' + pre + ',true,this)">' +
        (duenio ? 'Pagar · todo lo que le debo a Velox (' + _solesCaja(dt.monto) + ')'
                : 'Marcar pagado · ' + (sentido ? 'todos los ' + cuales : cfg.deuda) + ' (' + _escCaja(cfg.sentidoCorto(dt.monto)) + ')') + '</button>' +
    '</div>' +
    (nota(dt) || nota(pg) ? '<div class="caja-dia-enproceso" style="margin:-4px 0 8px;max-width:none">' + (nota(dt) || nota(pg)) + '</div>' : '');

  /* Días de la pestaña elegida (Pendientes / Pagados / Todos, 9/12), de a
     15 por página. Para "quedarse donde estaba": un día que se vio en esta
     pestaña sigue en su lugar (más tenue) si se paga o se aprueba mientras
     el detalle está abierto; se va al cerrarlo o al cambiar de pestaña o
     de período (cambia la clave y se olvidan). */
  var pestana = _pestanaDiasCaja(lado);
  var claveFijos = pestana + '|' + sentido + '|' + per.modo + '|' + (per.desde || '') + '|' + (per.hasta || '');
  if (st.fijosClave !== claveFijos) { st.fijos = {}; st.fijosClave = claveFijos; st.pagina = 1; }
  var dias = (j.dias || []).filter(function(d) {
    /* y Por cobrar / Por pagar: los días en que nos debe / le debemos */
    var entra = _diaEnPestanaCaja(d, pestana) && (!sentido || d.sentido === sentido);
    if (entra) st.fijos[d.fecha] = true;
    return entra || st.fijos[d.fecha];
  });
  var paginas = Math.max(1, Math.ceil(dias.length / _CAJA_DIAS_POR_PAGINA));
  if (st.pagina > paginas) st.pagina = paginas;
  var desdeI = (st.pagina - 1) * _CAJA_DIAS_POR_PAGINA;
  var visibles = dias.slice(desdeI, desdeI + _CAJA_DIAS_POR_PAGINA);
  var nCols = cfg.columnas.length;
  var filas = visibles.map(function(d) {
    var abierto = !!st.abiertos[d.fecha];
    /* data-l: el nombre de la columna, que el celular muestra adentro de la tarjeta */
    var claseEstado = d.estado === 'revision' || (d.revision && d.revision.tipo === 'ajuste') ? ' caja-fila-revision'
      : _numCaja(d.ajuste) ? ' caja-fila-ajuste' : '';
    /* ya no es de esta pestaña (se pagó o se aprobó recién): queda, más tenue */
    if (!_diaEnPestanaCaja(d, pestana) || (sentido && d.sentido !== sentido)) claseEstado += ' caja-fila-salio';
    return '<tr class="cd-fila cd-' + nCols + claseEstado + (abierto ? ' caja-fila-abierta' : '') + '">' +
        '<td class="cd-dia" style="white-space:nowrap"><strong>' + _fechaDisplayCaja(d.fecha) + '</strong></td>' +
        '<td class="cd-ped" data-l="Pedidos">' + d.pedidos + '</td>' +
        cfg.columnas.map(function(c, i) {
          return '<td class="cd-m' + (i + 1) + '" data-l="' + c.titulo + '">' + _solesCaja(d[c.campo]) + '</td>';
        }).join('') +
        '<td class="cd-pend" data-l="Pendiente del día">' + _pendienteDiaHTML(d) + '</td>' +
        '<td class="cd-pago">' + _pagoDiaHTML(lado, id, d, nombre) + '</td>' +
        '<td class="cd-ver"><button class="btn btn-sm" title="' + (abierto ? 'Ocultar' : 'Ver') + ' órdenes del ' + _ddmmCaja(d.fecha) + '" ' +
          'aria-label="' + (abierto ? 'Ocultar' : 'Ver') + ' órdenes del ' + _ddmmCaja(d.fecha) + '" ' +
          'onclick="toggleDiaCaja(' + pre + ',\'' + d.fecha + '\')"><i class="ti ' + (abierto ? 'ti-eye-off' : 'ti-eye') + '"></i></button></td>' +
      '</tr>' +
      (abierto ? '<tr><td colspan="' + (5 + nCols) + '" class="caja-detalle-celda">' + cfg.tablaOrdenes(id, d.fecha, st.abiertos[d.fecha], nombre) + '</td></tr>' : '');
  }).join('');
  if (!filas) {
    filas = '<tr><td colspan="' + (5 + nCols) + '" style="text-align:center;padding:16px;color:var(--color-text-tertiary)">' +
      (!(j.dias || []).length ? 'Sin órdenes en la Caja en este período'
        : sentido ? 'No hay días ' + (pestana === 'pendientes' ? 'pendientes ' : pestana === 'pagados' ? 'pagados ' : '') +
            (sentido === 'cobrar' ? 'en que nos deba' : 'en que le debamos') + ' en este período'
        : pestana === 'pendientes' ? 'No hay días pendientes en este período ✓'
        : 'No hay días pagados en este período') + '</td></tr>';
  }
  var paginador = paginas > 1
    ? '<div class="caja-paginador">' +
        '<button type="button" class="btn btn-sm" ' + (st.pagina > 1 ? '' : 'disabled ') + 'onclick="cajaDiasPagina(' + pre + ',-1)"><i class="ti ti-chevron-left"></i> Anterior</button>' +
        '<span>Página ' + st.pagina + ' de ' + paginas + ' · ' + dias.length + ' días</span>' +
        '<button type="button" class="btn btn-sm" ' + (st.pagina < paginas ? '' : 'disabled ') + 'onclick="cajaDiasPagina(' + pre + ',1)">Siguiente <i class="ti ti-chevron-right"></i></button>' +
      '</div>'
    : '';
  return '<div class="caja-tienda-dias">' + barra + botones +
    '<div class="caja-detalle"><table class="caja-dias-tabla">' +
      '<thead><tr><th>Día</th><th>Pedidos</th>' + cfg.columnas.map(function(c) { return '<th>' + c.titulo + '</th>'; }).join('') +
        '<th>Pendiente del día</th><th>Pago</th><th></th></tr></thead>' +
      '<tbody>' + filas + '</tbody></table></div>' + paginador + '</div>';
}
function _detalleTiendaHTML(idTienda, nombre) { return _detalleDiasHTML('tienda', idTienda, nombre); }

/* ── Después de pagar, la pantalla se queda donde estaba ──
   La lista pide "Pendientes": una tienda / un moto que quedó sin nada
   pendiente ya no viene del servidor, y con su fila se iba el detalle
   abierto. Mientras su detalle esté abierto, la fila se queda en el
   mismo lugar con lo pendiente en cero (se va al cerrarlo).
   Y cada repintado guarda y devuelve el scroll de la página, de la
   lista y de las tablas de adentro, así no salta a ningún lado. */
var _filasCaja = { tienda: { cache: {}, orden: [] }, moto: { cache: {}, orden: [] } };
var _CEROS_FILA_CAJA = {
  tienda: { pedidos: 0, delivery: 0, retenido: 0, saldo: 0, saldo_pendiente: 0, dias_pendientes: 0, dias_pagables: 0,
            dias_difieren: 0, estado: 'pagado' },
  moto:   { pedidos: 0, efectivo: 0, yape: 0, pago: 0, saldo: 0, saldo_pendiente: 0, saldo_liquidable: 0,
            dias_pendientes: 0, dias_abiertos: 0, dias_liquidables: 0, dias_difieren: 0, medios_por_definir: 0,
            estado: 'pagado' },
};
function _filasConAbiertosCaja(lado, lista) {
  var f = _filasCaja[lado], mapa = _mapaDiasCaja(lado);
  var res = lista.slice();
  res.forEach(function(x) { f.cache[x.id] = x; });
  Object.keys(mapa).forEach(function(id) {
    if (res.some(function(x) { return String(x.id) === String(id); }) || !f.cache[id]) return;
    var fila = Object.assign({}, f.cache[id], _CEROS_FILA_CAJA[lado]);
    var i = f.orden.indexOf(String(id));
    res.splice(i < 0 ? res.length : Math.min(i, res.length), 0, fila);
  });
  f.orden = res.map(function(x) { return String(x.id); });
  return res;
}

function _conScrollCaja(tbody, fn) {
  var wrap = tbody.closest('.table-wrap');
  var main = document.getElementById('main-content');
  var raiz = document.scrollingElement || document.documentElement;
  var antes = {
    wt: wrap ? wrap.scrollTop : 0, wl: wrap ? wrap.scrollLeft : 0,
    mt: main ? main.scrollTop : 0, rt: raiz.scrollTop,
    /* las tablas de adentro (días y órdenes) que se deslizan de costado */
    adentro: Array.prototype.map.call(tbody.querySelectorAll('.caja-detalle'), function(el) { return el.scrollLeft; }),
  };
  fn();
  if (wrap) { wrap.scrollTop = antes.wt; wrap.scrollLeft = antes.wl; }
  if (main) main.scrollTop = antes.mt;
  raiz.scrollTop = antes.rt;
  Array.prototype.forEach.call(tbody.querySelectorAll('.caja-detalle'), function(el, i) {
    if (antes.adentro[i]) el.scrollLeft = antes.adentro[i];
  });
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
  set('kpi-nota-tiendas', _notaKpisCaja('tiendas'));
  set('kpi-consaldo', k.con_saldo);

  var inpBuscar = document.getElementById('caja-buscar-tienda');
  var buscar = (inpBuscar && inpBuscar.value || '').trim().toLowerCase();
  var tiendas = _filasConAbiertosCaja('tienda', _cajaResumenTiendas.tiendas).filter(function(t) {
    return !buscar || String(t.tienda).toLowerCase().indexOf(buscar) !== -1;
  });
  _pintarSentidoCaja('tienda', tiendas);
  /* una con el detalle abierto se queda (más tenue) aunque ya no sea de este filtro */
  tiendas = tiendas.filter(function(t) { return !_cajaSentido || t.sentido === _cajaSentido || _cajaDetallesTienda[t.id]; });

  var html = tiendas.map(function(t) {
    var abierta = !!_cajaDetallesTienda[t.id];
    var estado = t.estado === 'pagado'
      ? '<span class="caja-chip pagado">Al día</span>' +
        (t.ultimo_pago ? '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + _fechaDisplayCaja(t.ultimo_pago) + '</div>' : '')
      : '<span class="caja-chip pendiente">Pendiente</span>' +
        '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + t.dias_pendientes + ' día' + (t.dias_pendientes === 1 ? '' : 's') + '</div>';
    /* dias_pagables: con saldo, sin órdenes en proceso ni nada en revisión */
    /* sin dias_pagables (servidor sin reiniciar): como antes */
    var accion = (t.dias_pagables === undefined ? t.dias_pendientes : t.dias_pagables) > 0
      ? '<button class="btn-pagar" onclick="marcarTiendaPagada(' + t.id + ',this)">Marcar pagado</button>'
      : t.dias_pendientes > 0
        ? '<span class="caja-tenue" style="font-size:12px">Ver el detalle</span>'
        : '<span class="caja-tenue" style="font-size:12px">Liquidado</span>';
    var fila = '<tr class="' + (abierta ? 'caja-fila-abierta' : '') + _claseFueraSentidoCaja(t) + '">' +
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
    var msg = buscar ? 'Ninguna tienda coincide con la búsqueda' + (_cajaSentido ? ' (' + _TEXTO_SENTIDO[_cajaSentido].toLowerCase() + ')' : '')
            : _cajaSentido ? (_cajaSentido === 'cobrar' ? 'Ninguna tienda nos debe' : 'No le debemos a ninguna tienda') + ' en esta pestaña y período'
            : _cajaFiltroPago === 'pagados' ? 'No hay pagos registrados en el período'
            : _cajaFiltroPago === 'pendientes' ? 'No hay pendientes — todo al día ✓'
            : 'Sin pedidos cobrables en el período';
    html = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">' + msg + '</td></tr>';
  }
  if (html === _cajaFirmaTiendas) return;
  _cajaFirmaTiendas = html;
  _conScrollCaja(tbody, function() { tbody.innerHTML = html; });
};

/* Lee los días de una tienda / un moto abierto (y las órdenes de sus
   días desplegados) con SU período. Devuelve el estado nuevo, sin tocar
   el guardado (el que llama decide si todavía corresponde). */
async function _cargarDetalleDiasCaja(lado, id) {
  var cfg = _LADOS_DIAS_UI[lado];
  var st = _mapaDiasCaja(lado)[id] || _nuevoDetalleDiasCaja();
  var per = st.per;
  var q = per.modo === 'todos' ? '?todos=1'
        : per.modo === 'periodo' ? '?desde=' + per.desde + '&hasta=' + per.hasta
        : '?hasta=' + hoyLima();
  var nuevo = { per: per, pagina: st.pagina, abiertos: {}, data: st.data, error: false };
  try {
    var r = await fetch(API + '/caja/' + cfg.api + '/' + id + '/por-dia' + q + _paramSentidoCaja());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    nuevo.data = await r.json();
    var fechas = Object.keys(st.abiertos).filter(function(f) {
      return nuevo.data.dias.some(function(d) { return d.fecha === f; });
    });
    var dets = await Promise.all(fechas.map(function(f) { return _cargarOrdenesDiaCaja(lado, id, f); }));
    fechas.forEach(function(f, i) { nuevo.abiertos[f] = dets[i]; });
  } catch (err) {
    console.error('Error días de la Caja:', err);
    nuevo.error = true;
    nuevo.abiertos = st.abiertos;
  }
  return nuevo;
}

/* liq=0: sin "Pagos registrados" (cada día SÍ ya trae su comprobante) */
async function _cargarOrdenesDiaCaja(lado, id, fecha) {
  try {
    var r = await fetch(API + '/caja/' + _LADOS_DIAS_UI[lado].api + '/' + id + '/detalle?estado=todos&liq=0&desde=' + fecha + '&hasta=' + fecha);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (err) {
    console.error('Error órdenes del día:', err);
    return { error: true };
  }
}

/* El estado nuevo se guarda si no lo cerraron ni le cambiaron el período
   mientras cargaba; la página y un día abierto mientras tanto se quedan */
function _guardarDetalleDias(lado, id, per, nuevo) {
  var mapa = _mapaDiasCaja(lado), ahora = mapa[id];
  if (!ahora || ahora.per !== per) return false;
  nuevo.pagina = ahora.pagina;
  /* los días ya vistos en la pestaña siguen en su lugar (ver _detalleDiasHTML) */
  nuevo.fijos = ahora.fijos; nuevo.fijosClave = ahora.fijosClave;
  Object.keys(ahora.abiertos).forEach(function(f) { if (!(f in nuevo.abiertos)) nuevo.abiertos[f] = ahora.abiertos[f]; });
  mapa[id] = nuevo;
  return true;
}

async function _recargarDetalleDias(lado, id) {
  var antes = _mapaDiasCaja(lado)[id];
  if (!antes) return;
  var nuevo = await _cargarDetalleDiasCaja(lado, id);
  if (_guardarDetalleDias(lado, id, antes.per, nuevo)) _repintarCaja(lado);
}

/* Los abiertos de un lado, para el refresco de la lista */
async function _recargarAbiertosCaja(lado) {
  var mapa = _mapaDiasCaja(lado);
  var ids = Object.keys(mapa);
  var pers = ids.map(function(id) { return mapa[id].per; });
  var nuevos = await Promise.all(ids.map(function(id) { return _cargarDetalleDiasCaja(lado, id); }));
  return function guardar() {
    ids.forEach(function(id, i) { _guardarDetalleDias(lado, id, pers[i], nuevos[i]); });
  };
}

/* Trae resumen + los detalles abiertos y repinta. Si llega una respuesta
   vieja (otro filtro ya pidió después), se ignora. */
window.renderTiendasCaja = async function() {
  if (!document.getElementById('tbody-tiendas-caja')) return;
  var sec = ++_cajaSecTiendas;
  try {
    var r = await fetch(API + '/caja/tiendas' + _paramsCajaTiendas());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var resumen = await r.json();
    var guardar = await _recargarAbiertosCaja('tienda');
    if (sec !== _cajaSecTiendas) return;
    _cajaResumenTiendas = resumen;
    guardar();
    pintarTiendasCaja();
    _cargarDiasCaja('tienda');
    _cargarRevisionCaja();
  } catch (err) { console.error('Error caja tiendas:', err); }
};

/* El ojito de la lista: abre / cierra el detalle por días */
async function _toggleDetalleCaja(lado, id) {
  var mapa = _mapaDiasCaja(lado);
  if (mapa[id]) {
    delete mapa[id];
    _repintarCaja(lado);
    _cargarDiasCaja(lado);  /* el ✓ de los días puede pasar a ser de todos */
    return;
  }
  /* Arranca en "Últimos 7 días", con su propio filtro */
  mapa[id] = _nuevoDetalleDiasCaja();
  _repintarCaja(lado);
  _cargarDiasCaja(lado);
  await _recargarDetalleDias(lado, id);
}
window.toggleDetalleTiendaCaja = function(idTienda) { return _toggleDetalleCaja('tienda', idTienda); };

/* El filtro de períodos del detalle: 'dias' (Últimos 7 días), 'todos',
   o un botón / 'rango' (lo escrito en desde–hasta) */
window.cajaDiasPeriodo = function(lado, id, tipo) {
  var mapa = _mapaDiasCaja(lado);
  if (!mapa[id]) return;
  var per;
  if (tipo === 'dias' || tipo === 'todos') per = { modo: tipo, tipo: '', desde: '', hasta: '' };
  else {
    var r = leerRangoFiltroPeriodo('caja-per-' + lado + '-' + id, tipo);
    if (!r) return;
    per = { modo: 'periodo', tipo: tipo, desde: r.desde, hasta: r.hasta };
  }
  mapa[id] = { per: per, pagina: 1, abiertos: {}, data: null, error: false };
  _repintarCaja(lado);
  _recargarDetalleDias(lado, id);
};

window.cajaDiasPagina = function(lado, id, delta) {
  var st = _mapaDiasCaja(lado)[id];
  if (!st) return;
  st.pagina = Math.max(1, st.pagina + delta);
  _repintarCaja(lado);
};

/* El ojito de un día: sus órdenes */
window.toggleDiaCaja = async function(lado, id, fecha) {
  var st = _mapaDiasCaja(lado)[id];
  if (!st) return;
  if (st.abiertos[fecha]) { delete st.abiertos[fecha]; _repintarCaja(lado); return; }
  st.abiertos[fecha] = { cargando: true };
  _repintarCaja(lado);
  var d = await _cargarOrdenesDiaCaja(lado, id, fecha);
  var ahora = _mapaDiasCaja(lado)[id];
  if (!ahora || !ahora.abiertos[fecha]) return;   /* lo cerraron mientras cargaba */
  ahora.abiertos[fecha] = d;
  _repintarCaja(lado);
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

/* ── Pagar a una tienda / un moto: el SÍ de un día, el AMARILLO (días
   del período del detalle), el AZUL (toda la deuda) y "Marcar pagado"
   de la lista (el período de arriba). Un solo camino:
   1) GET por-dia del rango → monto y días (con el motor; sin los días con
      órdenes en proceso, que no se liquidan y la ventana avisa).
   2) Foto del comprobante (obligatoria, 1 a 5: el paso de siempre).
   3) Ventana: rango, monto, quién le paga a quién, días que quedan
      afuera y TU CONTRASEÑA.
   4) POST /caja/<lado>/pagar con la contraseña y el monto que se vio (si
      cambió en el medio, 409 y se muestra el nuevo).
   5) Recién ahí las fotos entran a la cola. ── */

/* rango = { desde, hasta } (un día, el período) o null = toda la deuda */
async function _iniciarPagoCaja(lado, id, rango, btn) {
  var cfg = _LADOS_DIAS_UI[lado];
  var nombre = cfg.nombre(id);
  if (btn) btn.disabled = true;
  /* filtro (Por cobrar / Por pagar): no "sentido", que más abajo es el texto */
  var j, filtro = _sentidoActivoCaja();
  try {
    var q = rango ? '?desde=' + rango.desde + '&hasta=' + rango.hasta : '?todos=1';
    var r = await fetch(API + '/caja/' + cfg.api + '/' + id + '/por-dia' + q + _paramSentidoCaja());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    j = await r.json();
  } catch (err) {
    console.error(err);
    if (btn) btn.disabled = false;
    if (typeof showNotif === 'function') showNotif('Sin conexión: no se pudo leer lo pendiente.');
    return;
  }
  if (btn) btn.disabled = false;
  var pg = rango ? j.pagable : j.deuda;
  if (!pg.dias) {
    if (typeof showNotif === 'function') {
      showNotif(pg.dias_en_proceso.length
        ? 'Lo pendiente tiene órdenes en proceso (' + _diasEnProcesoTexto(pg.dias_en_proceso) + '): se paga cuando se cierren.'
        : (pg.dias_en_revision || []).length ? 'Lo pendiente tiene un pago en revisión: se resuelve cuando la oficina lo revise.'
        : _esDuenioCaja() ? 'No le debés nada a Velox en ese período.'
        : filtro ? 'No hay días ' + _TEXTO_SENTIDO[filtro].toLowerCase() + ' para pagar en ese período.'
        : 'No hay nada pendiente para pagar.', 4000);
    }
    return;
  }
  var texto = rango ? _rangoTextoCaja(rango.desde, rango.hasta)
                    : (_esDuenioCaja() ? 'todo lo que le debés (' : 'toda la deuda (') + _rangoTextoCaja(pg.desde, pg.hasta) + ')';
  /* Con Por cobrar / Por pagar se paga solo una parte: los días exactos */
  if (filtro) {
    texto = (rango ? texto + ', solo ' : 'solo ') + 'los días en que ' +
      (filtro === 'cobrar' ? (lado === 'moto' ? 'el moto' : 'la tienda') + ' nos debe' : 'le debemos') +
      ' (' + _rangoTextoCaja(pg.desde, pg.hasta) + ')';
  }
  var sentido = _esDuenioCaja() ? 'le pagás a Velox ' + _solesCaja(pg.monto) : cfg.sentidoCorto(pg.monto);
  _abrirPasoFotoPago(lado, id, nombre,
    texto.charAt(0).toUpperCase() + texto.slice(1) + ' · ' + pg.dias + ' día' + (pg.dias === 1 ? '' : 's') + ' · ' +
    sentido.charAt(0).toUpperCase() + sentido.slice(1));
  _pagoFotos.rango = rango;
  _pagoFotos.sentido = filtro;
  _pagoFotos.texto = texto;
  _pagoFotos.pg = pg;
}

function _nombreTiendaCaja(idTienda) { return _LADOS_DIAS_UI.tienda.nombre(idTienda); }

/* NO de un día */
window.pagarDiaCaja = function(lado, id, fecha, btn) {
  _iniciarPagoCaja(lado, id, { desde: fecha, hasta: fecha }, btn);
};

/* AMARILLO (todo = false: los días del período del detalle) y AZUL (todo) */
window.pagarRangoCaja = function(lado, id, todo, btn) {
  var st = _mapaDiasCaja(lado)[id];
  if (!st || !st.data) return;
  var rango = null;   /* AZUL, o AMARILLO con "Ver todos": todo */
  if (!todo && !st.data.todos) {
    if (!st.data.desde) return;
    rango = { desde: st.data.desde, hasta: st.data.hasta };
  }
  _iniciarPagoCaja(lado, id, rango, btn);
};

/* "Marcar pagado" de la fila de la lista: el período de arriba de la Caja */
function _marcarPagadoLista(lado, id, btn) {
  var d = lado === 'moto' ? _motoFiltroDesde : _cajaFiltroDesde;
  var h = lado === 'moto' ? _motoFiltroHasta : _cajaFiltroHasta;
  _iniciarPagoCaja(lado, id, d ? { desde: d, hasta: h || d } : null, btn);
}
window.marcarTiendaPagada = function(idTienda, btn) { _marcarPagadoLista('tienda', idTienda, btn); };
window.marcarMotoPagado = function(idMoto, btn) { _marcarPagadoLista('moto', idMoto, btn); };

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

/* El campo de la contraseña, en su PROPIO <form> y con su usuario (el
   correo de la sesión, escondido). Sin esto, Chrome toma toda la página
   como un formulario de login y mete el usuario guardado en el último
   campo de texto antes de la contraseña: el buscador de la lista, que
   quedaba con el correo y la vaciaba. El form no se envía nunca (Enter
   no recarga la página). */
function _formPasswordPagoHTML() {
  var correo = '';
  try { correo = (JSON.parse(localStorage.getItem('velox_usuario') || '{}').email) || ''; } catch (e) {}
  return '<form class="pago-password-form" onsubmit="return false" autocomplete="on">' +
      '<input type="text" name="username" autocomplete="username" value="' + escHTML(correo) + '" readonly tabindex="-1" aria-hidden="true" ' +
        'style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0" />' +
      '<label for="pago-tienda-password" style="font-size:12px;font-weight:600;display:block;margin-bottom:4px">Tu contraseña</label>' +
      '<input type="password" id="pago-tienda-password" name="password" autocomplete="current-password" style="width:100%;box-sizing:border-box" />' +
    '</form>';
}

/* Con al menos 1 foto: la ventana con el rango, el monto y la
   contraseña, y liquida (tiendas y motos: _pagoFotos.tipo es el lado) */
window.continuarPagoTienda = function() {
  if (!_pagoFotos || !_pagoFotos.fotos.length) return;
  var actual = _pagoFotos, lado = actual.tipo, cfg = _LADOS_DIAS_UI[lado];
  if (!actual.pg || !cfg) { _cerrarFotosPago(); return; }
  var ov = document.getElementById('pago-foto-overlay');
  var volverAFotos = function() { if (_pagoFotos === actual && ov) ov.style.display = 'flex'; };
  if (ov) ov.style.display = 'none';   /* la ventana va arriba; las fotos siguen en memoria */

  var pg = actual.pg, nFotos = actual.fotos.length;
  var duenio = _esDuenioCaja(), ajuste = actual.ajuste;
  var afuera = pg.dias_en_proceso && pg.dias_en_proceso.length
    ? '<div class="caja-dia-enproceso" style="margin-bottom:8px;max-width:none">No se pagan (órdenes en proceso): ' + escHTML(_diasEnProcesoTexto(pg.dias_en_proceso)) + '. Se pagan cuando se cierren.' +
        _ordenesEnProcesoHTML(_ordenesDeDiasEnProceso(pg.dias_en_proceso), lado) + '</div>'
    : '';
  abrirVentanaConfirmar({
    titulo: (duenio ? 'Pagarle a Velox' : ajuste ? 'Pagar el ajuste' : 'Marcar pagado') + ' · ' + actual.nombre,
    icono: 'ti-cash',
    infoHTML: duenio
      ? 'Vas a pagarle a Velox ' + escHTML(actual.texto) + ': <strong>' + _solesCaja(pg.monto) + '</strong>.'
      : ajuste
        ? 'Vas a pagar ' + escHTML(actual.texto) + ' de <strong>' + escHTML(actual.nombre) + '</strong>: <strong>' + _solesCaja(pg.monto) + '</strong>.'
        : 'Vas a marcar pagado a <strong>' + escHTML(actual.nombre) + '</strong> ' + escHTML(actual.texto) +
          ': <strong>' + _solesCaja(pg.monto) + '</strong>.',
    cuerpoHTML:
      '<div style="font-weight:600;margin-bottom:6px">' + escHTML(duenio ? 'Le pagás a Velox' : cfg.sentidoLargo(pg.monto)) + ' ' + _solesCaja(pg.monto) + '</div>' +
      '<div style="font-size:13px;margin-bottom:8px">' +
        (ajuste ? 'La diferencia de un día que ya estaba pagado'
                : pg.dias + ' día' + (pg.dias === 1 ? '' : 's') + ' pendiente' + (pg.dias === 1 ? '' : 's')) +
        ' · ' + nFotos + ' foto' + (nFotos === 1 ? '' : 's') + ' del comprobante.' +
        (ajuste ? '' : ' Solo se paga lo pendiente: lo ya pagado orden por orden no se vuelve a pagar.') +
        (duenio ? ' <strong>Queda en revisión</strong> hasta que la oficina lo apruebe.' : '') + '</div>' +
      afuera +
      _formPasswordPagoHTML() +
      '<div style="font-size:11px;color:var(--color-text-tertiary);margin-top:4px">Para confirmar que lo pagás vos. Los intentos fallidos cuentan como los del inicio de sesión.</div>',
    textoConfirmar: 'Confirmar pago',
    claseConfirmar: 'btn-pagar-orden',
    textoEnCurso: 'Pagando…',
    onCancelar: volverAFotos,
    onConfirmar: async function(el) {
      var password = el.querySelector('#pago-tienda-password').value;
      if (!password) return { error: 'Escribí tu contraseña para confirmar el pago.' };
      var body = { fotos: nFotos, password: password, monto: pg.monto };
      body[cfg.campoId] = actual.id;
      if (actual.rango) { body.desde = actual.rango.desde; body.hasta = actual.rango.hasta; }
      if (actual.sentido && !ajuste) body.sentido = actual.sentido;
      if (ajuste) body.fecha = ajuste.fecha;
      var resp = await fetch(API + '/caja/' + cfg.api + (ajuste ? '/ajuste/pagar' : '/pagar'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      var json = await resp.json().catch(function() { return {}; });
      if (!resp.ok || !json.ok) {
        if (json.montoCambio && (json.pagable || json.ajuste !== undefined)) {
          /* El monto cambió: vuelve a las fotos con el nuevo, para confirmar otra vez */
          actual.pg = json.pagable || { monto: json.ajuste, dias: 1, dias_en_proceso: [] };
          json.pagable = actual.pg;
          var sub = document.getElementById('pago-foto-sub');
          if (sub) sub.textContent = actual.texto + ' · ahora ' + cfg.sentidoCorto(json.pagable.monto);
          volverAFotos();
          _recargarListaLado(lado);
          return { cerrar: true, aviso: json.error };
        }
        var campo = el.querySelector('#pago-tienda-password');
        if (json.passwordIncorrecta && campo) campo.value = '';
        if (resp.status === 409) _recargarListaLado(lado);
        return { error: json.error || 'No se pudo marcar pagado.' };
      }
      /* La liquidación ya existe: las fotos entran a la cola (solo espera
         el guardado en el teléfono) y suben solas */
      var fallaronCola = 0;
      for (var i = 0; i < actual.fotos.length; i++) {
        try {
          await cfg.encolar(json.id_liquidacion, actual.fotos[i].blob, actual.nombre);
        } catch (errCola) {
          console.error('Cola de fotos (pago ' + lado + '):', errCola);
          fallaronCola++;
        }
      }
      _cerrarFotosPago();
      _recargarListaLado(lado);
      var hecho = json.en_revision
        ? 'Pago enviado: ' + _solesCaja(json.monto) + ' · queda en revisión hasta que la oficina lo apruebe'
        : ajuste ? 'Ajuste pagado · ' + actual.nombre + ' · ' + _ddmmCaja(ajuste.fecha) + ' · ' + _solesCaja(json.monto)
        : 'Pago registrado · ' + actual.nombre + ' · ' + json.dias + ' día' + (json.dias === 1 ? '' : 's') + ' · ' + _solesCaja(json.monto);
      return {
        cerrar: true,
        aviso: fallaronCola
          ? (json.en_revision ? 'Pago enviado' : 'Pago registrado') + ', pero ' + fallaronCola + ' foto(s) no se pudieron guardar en este dispositivo.'
          : hecho,
      };
    },
  });
  setTimeout(function() { var c = document.getElementById('pago-tienda-password'); if (c) c.focus(); }, 0);
};

/* Deshacer el SÍ de un día (solo admin, con motivo): vuelve a NO; queda
   el historial y las órdenes pagadas solas siguen pagadas */
window.deshacerDiaCaja = function(lado, id, fecha) {
  var cfg = _LADOS_DIAS_UI[lado];
  var st = _mapaDiasCaja(lado)[id];
  var d = st && st.data && st.data.dias.find(function(x) { return x.fecha === fecha; });
  if (!d || !d.liquidado) return;
  var nombre = cfg.nombre(id);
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
      var body = { fecha: fecha, motivo: motivo };
      body[cfg.campoId] = id;
      var r = await fetch(API + '/caja/' + cfg.api + '/dias/deshacer', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      var json = await r.json().catch(function() { return {}; });
      if (!r.ok) {
        if (r.status === 409) { _recargarListaLado(lado); return { cerrar: true, aviso: json.error }; }
        return { error: json.error || 'No se pudo deshacer el pago.' };
      }
      _recargarListaLado(lado);
      return { cerrar: true, aviso: nombre + ' · ' + _ddmmCaja(fecha) + ': el pago se deshizo (vuelve a NO)' };
    },
  });
};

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
var _motoDetalles = {};    /* idMoto → su detalle por días (los abiertos; ver _detalleDiasHTML) */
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
  if (_cajaSentido) p.push('sentido=' + _cajaSentido);
  if (_motoFiltroDesde) p.push('desde=' + _motoFiltroDesde);
  if (_motoFiltroHasta) p.push('hasta=' + _motoFiltroHasta);
  return '?' + p.join('&');
}

function _motoCaja(idMoto) {
  return _motoResumen && _motoResumen.motorizados.find(function(x) { return x.id === idMoto; });
}

/* El detalle de un moto: el mismo detalle por días que el de las
   tiendas. El reporte en imagen va en cada día desplegado
   (_tablaPedidosMotoHTML): ya no depende del filtro de arriba. */
function _detalleMotoHTML(idMoto, nombre) { return _detalleDiasHTML('moto', idMoto, nombre); }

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
  set('kpi-nota-motos', _notaKpisCaja('motos'));
  set('kpi-moto-consaldo', k.con_saldo);

  var inpBuscar = document.getElementById('caja-buscar-moto');
  var buscar = (inpBuscar && inpBuscar.value || '').trim().toLowerCase();
  var motos = _filasConAbiertosCaja('moto', _motoResumen.motorizados).filter(function(m) {
    return !buscar || String(m.motorizado).toLowerCase().indexOf(buscar) !== -1;
  });
  _pintarSentidoCaja('moto', motos);
  motos = motos.filter(function(m) { return !_cajaSentido || m.sentido === _cajaSentido || _motoDetalles[m.id]; });
  motos.sort(function(a, b) { return String(a.motorizado).localeCompare(String(b.motorizado)); });

  var html = motos.map(function(m) {
    var abierta = !!_motoDetalles[m.id];
    var estado = m.estado === 'pagado'
      ? '<span class="caja-chip pagado">Al día</span>' +
        (m.ultimo_pago ? '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + _fechaDisplayCaja(m.ultimo_pago) + '</div>' : '')
      : '<span class="caja-chip pendiente">Pendiente</span>' +
        '<div class="caja-tenue" style="font-size:11px;margin-top:3px">' + m.dias_pendientes + ' día' + (m.dias_pendientes === 1 ? '' : 's') + '</div>' +
        (m.dias_abiertos ? '<div class="caja-difiere">' + m.dias_abiertos + ' en proceso</div>' : '');
    var accion = m.dias_liquidables > 0
      ? '<button class="btn-pagar" onclick="marcarMotoPagado(' + m.id + ',this)">Marcar pagado</button>'
      : m.dias_abiertos > 0
        ? '<span class="caja-tenue" style="font-size:12px">Hay que cerrar sus órdenes</span>'
      : m.dias_pendientes > 0
        ? '<span class="caja-tenue" style="font-size:12px">Ver el detalle</span>'
        : '<span class="caja-tenue" style="font-size:12px">Liquidado</span>';
    var fila = '<tr class="' + (abierta ? 'caja-fila-abierta' : '') + _claseFueraSentidoCaja(m) + '">' +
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
    var msg = buscar ? 'Ningún motorizado coincide con la búsqueda' + (_cajaSentido ? ' (' + _TEXTO_SENTIDO[_cajaSentido].toLowerCase() + ')' : '')
            : _cajaSentido ? (_cajaSentido === 'cobrar' ? 'Ningún motorizado nos debe' : 'No le debemos a ningún motorizado') + ' en esta pestaña y período'
            : _motoFiltroPago === 'pagados' ? 'No hay pagos registrados en el período'
            : _motoFiltroPago === 'pendientes' ? 'No hay pendientes — todo al día ✓'
            : 'Sin pedidos cobrables en el período';
    html = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">' + msg + '</td></tr>';
  }
  if (html === _motoFirma) return;
  _motoFirma = html;
  _conScrollCaja(tbody, function() { tbody.innerHTML = html; });
  if (typeof hidratarReportes === 'function') hidratarReportes(tbody);
};

/* Trae resumen + los detalles abiertos y repinta. Si llega una respuesta
   vieja (otro filtro ya pidió después), se ignora. */
window.renderMotosCaja = async function() {
  if (!document.getElementById('tbody-motos-caja')) return;
  var sec = ++_motoSec;
  try {
    var r = await fetch(API + '/caja/motorizados' + _paramsCajaMotos());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var resumen = await r.json();
    var guardar = await _recargarAbiertosCaja('moto');
    if (sec !== _motoSec) return;
    _motoResumen = resumen;
    guardar();
    pintarMotosCaja();
    _cargarDiasCaja('moto');
    _cargarRevisionCaja();
  } catch (err) { console.error('Error motos caja:', err); }
};

window.toggleDetalleMotoCaja = function(idMoto) { return _toggleDetalleCaja('moto', idMoto); };

/* ── Init ── */
window.initCaja = function() {
  /* La tienda y el moto: SU Caja (autogestión, D-041), sin pestañas ni listas */
  _miCaja = null;
  if (_esDuenioCaja()) { _initMiCaja(); return; }
  _cajaFiltroDesde = ''; _cajaFiltroHasta = '';
  _cajaFiltroPago  = 'pendientes';
  _cajaResumenTiendas = null; _cajaDetallesTienda = {}; _cajaFirmaTiendas = '';
  _cerrarFotosPago();
  _motoFiltroDesde = ''; _motoFiltroHasta = '';
  _motoFiltroPago  = 'pendientes';
  _motoResumen = null; _motoDetalles = {}; _motoFirma = '';
  _liquidezFirma = '';
  _cajaRevision = null; _cajaRevisionFirma = { tienda: '', moto: '' }; _cajaRevisionHora = 0;
  ['tiendas','liquidez','motorizados','facturas'].forEach(function(t){
    var el = document.getElementById('tab-'+t);
    if (el) el.style.display = t==='tiendas' ? 'block' : 'none';
  });
  /* Facturas: solo el admin (el servidor la cierra a los demás) */
  var tabFact = document.getElementById('caja-tab-facturas');
  if (tabFact) tabFact.style.display = _esAdminCaja() ? '' : 'none';
  if (typeof initFacturasCaja === 'function') initFacturasCaja();
  /* Arranca como antes: todos los registros, sin fecha (decisión del
     usuario, 5/12); el período elegido se comparte entre Tiendas y
     Motorizados */
  _cajaPer = { modo: 'todos', tipo: '', desde: '', hasta: '', dia: '',
               dias: { tienda: null, moto: null }, firmaDias: { tienda: '', moto: '' } };
  _aplicarRangoCaja();
  _pintarFiltroCaja();
  renderTiendasCaja();
  /* "Abrir" de una notificación de la Caja desde otra página */
  if (_cajaAbrirAlEntrar) {
    var ir = _cajaAbrirAlEntrar;
    _cajaAbrirAlEntrar = null;
    abrirDuenioEnCaja(ir.lado, ir.id, ir.fecha, ir.nombre);
  }
  /* "Abrir" del aviso de una factura desde otra página */
  if (typeof _abrirFacturaPendiente === 'function' && _esAdminCaja()) _abrirFacturaPendiente();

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
  var p = [];
  if (typeof renderTiendasCaja === 'function') p.push(renderTiendasCaja());
  if (typeof renderMotosCaja   === 'function') p.push(renderMotosCaja());
  if (typeof renderLiquidez    === 'function') p.push(renderLiquidez());
  if (typeof _factVisible === 'function' && _factVisible()) p.push(renderFacturasCaja());
  /* renderTiendasCaja y renderMotosCaja ya recargan los detalles abiertos.
     Devuelve la promesa: el refresco automático no arranca otra vuelta
     mientras esta siga en curso (iniciarRefrescoAutomatico) */
  return Promise.all(p);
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
  /* Las órdenes están en los días desplegados de cada tienda / moto */
  var listas = [], mapa = _mapaDiasCaja(lado);
  for (var k in mapa) {
    var ab = (mapa[k] && mapa[k].abiertos) || {};
    for (var f in ab) listas.push({ d: ab[f], k: k });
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
  /* EN REVISIÓN: la tienda / el moto pagó esta orden y espera aprobación */
  if (p.pago_revision) {
    var pr = p.pago_revision;
    return _revisionPagoHTML(lado, null, nombre, { idPo: pr.id_pago_orden, monto: pr.saldo, subido_en: pr.subido_en,
      usuario: pr.usuario, fotos: pr.foto_url ? [pr.foto_url] : [], fotos_pendientes: pr.foto_pendiente ? 1 : 0,
      codigo: p.codigo, fecha: p.fecha, tipo: 'orden' });
  }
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
  if (_esDuenioCaja() && !(parseFloat(p.saldo) > 0)) {
    return '<span class="pago-orden-no solo-lectura">NO</span><div class="pago-orden-quien">te lo paga Velox</div>';
  }
  return '<button type="button" class="pago-orden-no" title="Pagar esta orden (pide el comprobante)" ' +
    'onclick="pagarOrdenCaja(\'' + _escCaja(String(p.id)) + '\',\'' + lado + '\',this)">NO</button>' +
    _rechazoOrdenHTML(p.pago_rechazo);
}

/* El motivo del último pago rechazado de la orden (en rojo, debajo del NO),
   hasta que se vuelva a pagar. r = { motivo, por, en } o null */
function _rechazoOrdenHTML(r) {
  if (!r || !r.motivo) return '';
  return '<div class="caja-dia-rechazo pago-orden-rechazo">Rechazado ' + _ddmmCaja(r.en) + ': ' + _escCaja(r.motivo) + '</div>';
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
  /* EN REVISIÓN: la tienda / el moto la pagó desde su Caja y espera a la oficina */
  if (k.pago_revision) {
    return '<span class="pago-orden-revision solo-lectura" title="Pagada desde la Caja: espera que la oficina la apruebe">⏳ en revisión</span>' +
      '<div class="pago-orden-quien">' + _solesCaja(k.pago_revision.saldo) + ' · subido ' + _ddmmCaja(k.pago_revision.subido_en) + '</div>';
  }
  return '<span class="pago-orden-no solo-lectura" title="Todavía no se pagó">NO</span>' +
    '<div class="pago-orden-quien">pendiente</div>' + _rechazoOrdenHTML(k.pago_rechazo);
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
  if (_miCaja) { _recargarDetalleDias(_miCaja.lado, _miCaja.id); return; }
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
      '<div style="font-weight:600;margin-bottom:8px">' + escHTML(_esDuenioCaja() ? 'Le pagás a Velox ' + _solesCaja(p.saldo) : _sentidoPagoOrdenCaja(p.saldo, lado)) + '</div>' +
      '<img src="' + urlVista + '" alt="Comprobante" style="display:block;max-width:100%;max-height:200px;border-radius:var(--radius-md);margin-bottom:8px" />' +
      (_esDuenioCaja()
        ? '<div style="font-size:12px;color:var(--color-text-secondary);margin-bottom:8px">La orden queda <strong>en revisión</strong> hasta que la oficina la apruebe.</div>' +
          _formPasswordPagoHTML()
        : '<div style="font-size:12px;color:var(--color-text-secondary)">La orden queda en <strong>SÍ</strong>, con este comprobante, tu nombre y la fecha de hoy. ' +
          '"Marcar pagado" ya no la vuelve a pagar.</div>'),
    textoConfirmar: 'Confirmar pago',
    claseConfirmar: 'btn-pagar-orden',
    textoEnCurso: 'Pagando…',
    botonOrigen: btn,
    onCancelar: function() { URL.revokeObjectURL(urlVista); },
    onConfirmar: async function(el) {
      var body = { lado: lado, idSubida: idSubida };
      if (_esDuenioCaja()) {
        body.password = (el.querySelector('#pago-tienda-password') || {}).value || '';
        if (!body.password) return { error: 'Escribí tu contraseña para confirmar el pago.' };
      }
      var r = await fetch(API + '/caja/ordenes/' + encodeURIComponent(idOrden) + '/pagar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      var json = await r.json().catch(function() { return {}; });
      if (r.status === 409) { _refrescarCajaLado(lado); return { cerrar: true, aviso: json.error || 'Esta orden ya estaba pagada.' }; }
      if (!r.ok) {
        var campo = el.querySelector('#pago-tienda-password');
        if (json.passwordIncorrecta && campo) campo.value = '';
        return { error: json.error || 'No se pudo registrar el pago.' };
      }
      /* El pago ya existe: el comprobante entra a la cola con su id */
      var aviso = json.en_revision ? '#' + p.codigo + ': pago enviado, queda en revisión' : '#' + p.codigo + ': pagada (SÍ)';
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

/* ════════════════════════════════════════════
   AUTOGESTIÓN (D-041): pagos EN REVISIÓN y AJUSTES
   · La tienda / el moto paga lo que le debe a Velox: queda EN REVISIÓN
     (ÁMBAR) con su comprobante hasta que un admin u operador lo aprueba
     (→ SÍ) o lo rechaza con el motivo (→ NO, el motivo lo ve quien pagó).
   · AJUSTE (AMARILLO): un día ya pagado cuyas órdenes cambiaron después;
     se paga aparte con el mismo camino (foto + contraseña). Lo calcula
     el servidor (caja-revision.js): la pantalla no calcula plata.
   · Arriba de Tiendas y de Motorizados, "Pagos en revisión" con todo lo
     que espera, para aprobar o rechazar sin buscarlo.
════════════════════════════════════════════ */
function _numCaja(v) { return parseFloat(v) || 0; }
function _rolCaja() {
  try { return JSON.parse(localStorage.getItem('velox_usuario') || '{}').rol || ''; } catch (e) { return ''; }
}
function _esDuenioCaja() { var r = _rolCaja(); return r === 'tienda' || r === 'motorizado'; }
function _esGestorCaja() { var r = _rolCaja(); return r === 'admin' || r === 'operador'; }

/* "AJUSTE: nos debe S/ x" / "le debemos S/ x" (para la tienda / el moto:
   "tenés que pagar" / "Velox te debe") */
function _textoAjusteCaja(m) {
  if (_esDuenioCaja()) return m > 0 ? 'AJUSTE: le debés a Velox ' + _solesCaja(m) : 'AJUSTE: Velox te debe ' + _solesCaja(m);
  return m > 0 ? 'AJUSTE: nos debe ' + _solesCaja(m) : 'AJUSTE: le debemos ' + _solesCaja(m);
}
function _ajusteDiaHTML(d) {
  return '<div class="caja-ajuste" title="El día ya estaba pagado y sus órdenes cambiaron después: la diferencia se paga aparte">' +
    '<i class="ti ti-scale"></i> ' + _textoAjusteCaja(_numCaja(d.ajuste)) + '</div>';
}
/* El botón para pagar el ajuste (gestor: cualquier signo; la tienda / el
   moto: solo lo que le debe a Velox) */
function _botonAjusteHTML(lado, id, d) {
  var m = _numCaja(d.ajuste);
  if (!m) return '';
  if (_esDuenioCaja() && m < 0) return '<div class="pago-orden-quien">el ajuste te lo paga Velox</div>';
  if (!_esDuenioCaja() && !_esGestorCaja()) return '';
  return '<button type="button" class="btn btn-sm caja-btn-ajuste" title="Pagar la diferencia (pide el comprobante y tu contraseña)" ' +
    'onclick="pagarAjusteCaja(\'' + lado + '\',' + id + ',\'' + d.fecha + '\',this)">Pagar ajuste</button>';
}

/* El pago EN REVISIÓN (de un día, de su ajuste o de una orden), en ÁMBAR.
   x = { idLiq | idPo, monto, subido_en, usuario, fotos, fotos_pendientes,
         fecha, tipo: 'dias' | 'ajuste' | 'orden', codigo } */
function _revisionPagoHTML(lado, idDuenio, nombre, x) {
  var titulo = 'Pago en revisión · ' + (nombre || '') + ' · ' + (x.tipo === 'orden' ? '#' + x.codigo : 'día ' + _ddmmCaja(x.fecha));
  var fotos = (x.fotos || []).map(function(u, i) {
    return i === 0 ? _miniComprobanteHTML(u, titulo) : '<span hidden' + atributosVisor(u, titulo) + '></span>';
  }).join('');
  var ref = x.idLiq ? '\'liq\',\'' + _escCaja(String(x.idLiq)) + '\'' : '\'po\',\'' + _escCaja(String(x.idPo)) + '\'';
  var acciones = _esGestorCaja()
    ? '<div class="pago-revision-acciones">' +
        '<button type="button" class="btn btn-sm pago-revision-aprobar" onclick="aprobarPagoCaja(\'' + lado + '\',' + ref + ',this)">Aprobar</button>' +
        '<button type="button" class="btn btn-sm pago-revision-rechazar" onclick="rechazarPagoCaja(\'' + lado + '\',' + ref + ',this)">Rechazar</button>' +
      '</div>'
    : '';
  return '<div class="pago-revision" data-visor-grupo>' +
      '<div class="pago-orden"><span class="pago-orden-revision">' + (x.tipo === 'ajuste' ? 'AJUSTE EN REVISIÓN' : 'EN REVISIÓN') + '</span>' + fotos +
        (x.fotos_pendientes && !(x.fotos || []).length ? '<span class="pago-orden-subiendo" title="La foto del comprobante todavía se está subiendo"><i class="ti ti-cloud-upload"></i></span>' : '') +
      '</div>' +
      '<div class="pago-orden-quien">' + _montoSignoCaja(x.monto) + ' · subido ' + _fechaAvisoCaja(x.subido_en) +
        (x.usuario && !_esDuenioCaja() ? ' · ' + _escCaja(x.usuario) : '') + '</div>' +
      acciones +
    '</div>';
}
/* 'YYYY-MM-DD HH:mm' → 'dd/mm HH:mm' */
function _fechaAvisoCaja(s) {
  var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/);
  return m ? m[3] + '/' + m[2] + (m[4] ? ' ' + m[4] + ':' + m[5] : '') : '';
}

/* Pagar el AJUSTE de un día: el mismo paso de foto y la misma ventana con
   contraseña que "Marcar pagado" (continuarPagoTienda, modo ajuste) */
window.pagarAjusteCaja = function(lado, id, fecha, btn) {
  var st = _mapaDiasCaja(lado)[id];
  var d = st && st.data && st.data.dias.find(function(x) { return x.fecha === fecha; });
  if (!d || !_numCaja(d.ajuste)) return;
  var cfg = _LADOS_DIAS_UI[lado];
  var nombre = cfg.nombre(id);
  var m = _numCaja(d.ajuste);
  _abrirPasoFotoPago(lado, id, nombre, 'Ajuste del ' + _ddmmCaja(fecha) + ' · ' +
    (_esDuenioCaja() ? 'Le pagás a Velox ' + _solesCaja(m) : cfg.sentidoCorto(m).charAt(0).toUpperCase() + cfg.sentidoCorto(m).slice(1)));
  _pagoFotos.ajuste = { fecha: fecha };
  _pagoFotos.texto = 'el ajuste del ' + _ddmmCaja(fecha);
  _pagoFotos.pg = { monto: m, dias: 1, dias_en_proceso: [] };
  _pagoFotos.rango = null;
};

/* Lo que está en revisión (GET /caja/revision), para la franja de arriba */
var _cajaRevision = null;
var _cajaRevisionFirma = { tienda: '', moto: '' };
var _cajaRevisionHora = 0;
async function _cargarRevisionCaja() {
  if (!_esGestorCaja()) return;
  /* El refresco de 8 s pide las dos listas: una sola lectura por vuelta */
  if (Date.now() - _cajaRevisionHora < 2000) return;
  _cajaRevisionHora = Date.now();
  try {
    var r = await fetch(API + '/caja/revision');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    _cajaRevision = await r.json();
  } catch (err) { console.error('Pagos en revisión:', err); return; }
  _pintarRevisionCaja('tienda');
  _pintarRevisionCaja('moto');
}

/* Una línea de la franja: quién, qué, cuánto, el comprobante y los botones */
function _itemRevisionCajaHTML(x) {
  var cfg = _LADOS_DIAS_UI[x.lado];
  var que = x.id_pago_orden ? 'la orden #' + _escCaja(x.codigo)
          : x.tipo === 'ajuste' ? 'el ajuste del ' + _ddmmCaja(x.desde)
          : (x.desde === x.hasta ? 'el ' + _ddmmCaja(x.desde) : 'del ' + _ddmmCaja(x.desde) + ' al ' + _ddmmCaja(x.hasta)) +
            ' (' + x.dias + ' día' + (x.dias === 1 ? '' : 's') + ')';
  var fotos = x.fotos || (x.foto_url ? [x.foto_url] : []);
  var titulo = 'Pago en revisión · ' + x.nombre + ' · ' + que.replace(/<[^>]*>/g, '');
  var ref = x.id_liquidacion ? '\'liq\',\'' + _escCaja(x.id_liquidacion) + '\'' : '\'po\',\'' + _escCaja(x.id_pago_orden) + '\'';
  var fecha = x.id_pago_orden ? x.fecha : x.desde;
  return '<div class="caja-rev-item" data-visor-grupo>' +
      '<span class="pago-orden-revision">EN REVISIÓN</span>' +
      '<div class="caja-rev-texto"><strong>' + _escCaja(x.nombre) + '</strong> · ' + que + ' · ' +
        '<strong>' + _escCaja(cfg.sentidoCorto(x.monto)) + '</strong>' +
        '<div class="caja-tenue" style="font-size:11px">subido ' + _fechaAvisoCaja(x.subido_en) + (x.usuario ? ' por ' + _escCaja(x.usuario) : '') + '</div></div>' +
      '<div class="caja-rev-fotos">' +
        (fotos.length ? fotos.map(function(u, i) {
          return i === 0 ? _miniComprobanteHTML(u, titulo) : '<span hidden' + atributosVisor(u, titulo) + '></span>';
        }).join('') : (x.fotos_pendientes || x.foto_pendiente ? '<span class="pago-orden-subiendo" title="La foto todavía se está subiendo"><i class="ti ti-cloud-upload"></i></span>' : '')) +
      '</div>' +
      '<div class="caja-rev-acciones">' +
        '<button type="button" class="btn btn-sm" data-nombre="' + _escCaja(x.nombre) + '" ' +
          'onclick="abrirDuenioEnCaja(\'' + x.lado + '\',' + x.id_duenio + ',\'' + (fecha || '') + '\',this.dataset.nombre)"><i class="ti ti-eye"></i> Ver</button>' +
        '<button type="button" class="btn btn-sm pago-revision-aprobar" onclick="aprobarPagoCaja(\'' + x.lado + '\',' + ref + ',this)">Aprobar</button>' +
        '<button type="button" class="btn btn-sm pago-revision-rechazar" onclick="rechazarPagoCaja(\'' + x.lado + '\',' + ref + ',this)">Rechazar</button>' +
      '</div>' +
    '</div>';
}

function _pintarRevisionCaja(lado) {
  var cont = document.getElementById(lado === 'moto' ? 'caja-revision-motorizados' : 'caja-revision-tiendas');
  if (!cont || !_cajaRevision) return;
  var items = _cajaRevision.liquidaciones.concat(_cajaRevision.ordenes).filter(function(x) { return x.lado === lado; });
  var html = items.length
    ? '<div class="caja-rev"><div class="caja-rev-head"><i class="ti ti-hourglass"></i> Pagos en revisión (' + items.length + ')' +
        '<span class="caja-tenue" style="font-weight:400"> · los subió ' + (lado === 'moto' ? 'el motorizado' : 'la tienda') + ': aprobalos o rechazalos</span></div>' +
        items.map(_itemRevisionCajaHTML).join('') + '</div>'
    : '';
  if (html === _cajaRevisionFirma[lado]) return;
  _cajaRevisionFirma[lado] = html;
  cont.innerHTML = html;
}

/* Lo que se revisa, para la ventana: busca en la franja y en los días abiertos */
function _datosRevisionCaja(lado, tipoRef, idRef) {
  var lista = _cajaRevision ? _cajaRevision.liquidaciones.concat(_cajaRevision.ordenes) : [];
  var x = lista.find(function(i) {
    return i.lado === lado && (tipoRef === 'liq' ? String(i.id_liquidacion) === String(idRef) : String(i.id_pago_orden) === String(idRef));
  });
  if (!x) return { texto: 'este pago', nombre: '' };
  var que = x.id_pago_orden ? 'la orden #' + x.codigo
          : x.tipo === 'ajuste' ? 'el ajuste del ' + _ddmmCaja(x.desde)
          : (x.desde === x.hasta ? 'el ' + _ddmmCaja(x.desde) : 'del ' + _ddmmCaja(x.desde) + ' al ' + _ddmmCaja(x.hasta));
  return { texto: que + ' · ' + _solesCaja(x.monto), nombre: x.nombre, x: x };
}

function _trasRevisarCaja(lado) {
  _cajaRevisionFirma[lado] = '';
  _cajaRevisionHora = 0;      /* sin la espera de 2 s: lo revisado se va ya */
  _cargarRevisionCaja();
  _refrescarCajaLado(lado);
  if (typeof _refrescarContadorAvisos === 'function') _refrescarContadorAvisos(true);
}

window.aprobarPagoCaja = function(lado, tipoRef, idRef, btn) {
  var info = _datosRevisionCaja(lado, tipoRef, idRef);
  abrirVentanaConfirmar({
    titulo: 'Aprobar el pago' + (info.nombre ? ' · ' + info.nombre : ''),
    icono: 'ti-circle-check',
    infoHTML: 'Pago de <strong>' + escHTML(info.nombre || '—') + '</strong>: ' + escHTML(info.texto) + '.',
    cuerpoHTML: '<div style="font-size:13px;margin-bottom:8px">Queda en <strong>SÍ</strong> con la fecha de hoy y lo que pagó. ' +
      'Si mientras tanto cambió alguna orden, la diferencia queda como <strong>ajuste</strong> del día.</div>' +
      _formPasswordPagoHTML(),
    textoConfirmar: 'Aprobar',
    claseConfirmar: 'btn-pagar-orden',
    textoEnCurso: 'Aprobando…',
    botonOrigen: btn,
    onConfirmar: async function(el) {
      /* Aprobar pide la contraseña de quien aprueba, igual que pagar */
      var campo = el.querySelector('#pago-tienda-password');
      var body = { lado: lado, password: (campo && campo.value) || '' };
      if (!body.password) return { error: 'Escribí tu contraseña para aprobar el pago.' };
      body[tipoRef === 'liq' ? 'id_liquidacion' : 'id_pago_orden'] = idRef;
      var r = await fetch(API + '/caja/revision/aprobar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      var json = await r.json().catch(function() { return {}; });
      if (r.status === 409) { _trasRevisarCaja(lado); return { cerrar: true, aviso: json.error || 'Ese pago ya se revisó.' }; }
      if (!r.ok) {
        if (json.passwordIncorrecta && campo) campo.value = '';
        return { error: json.error || 'No se pudo aprobar el pago.' };
      }
      _trasRevisarCaja(lado);
      return { cerrar: true, aviso: 'Pago aprobado' + (info.nombre ? ' · ' + info.nombre : '') };
    },
  });
  setTimeout(function() { var c = document.getElementById('pago-tienda-password'); if (c) c.focus(); }, 0);
};

window.rechazarPagoCaja = function(lado, tipoRef, idRef, btn) {
  var info = _datosRevisionCaja(lado, tipoRef, idRef);
  abrirVentanaConfirmar({
    titulo: 'Rechazar el pago' + (info.nombre ? ' · ' + info.nombre : ''),
    icono: 'ti-circle-x',
    infoHTML: 'Pago de <strong>' + escHTML(info.nombre || '—') + '</strong>: ' + escHTML(info.texto) + '.',
    cuerpoHTML:
      '<div style="margin-bottom:8px">Vuelve a <strong>NO</strong>. ' + (lado === 'moto' ? 'El motorizado' : 'La tienda') +
        ' ve el motivo y puede volver a pagarlo.</div>' +
      '<label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px" for="rechazo-pago-motivo">Motivo</label>' +
      '<textarea id="rechazo-pago-motivo" maxlength="300" rows="3" style="width:100%;box-sizing:border-box" placeholder="Ej.: la foto no se ve / el monto no llegó"></textarea>',
    textoConfirmar: 'Rechazar',
    claseConfirmar: 'btn-danger',
    textoEnCurso: 'Rechazando…',
    botonOrigen: btn,
    onConfirmar: async function(el) {
      var motivo = (el.querySelector('#rechazo-pago-motivo').value || '').trim();
      if (motivo.length < 3) return { error: 'Escribí el motivo del rechazo: lo ve quien pagó.' };
      var body = { lado: lado, motivo: motivo };
      body[tipoRef === 'liq' ? 'id_liquidacion' : 'id_pago_orden'] = idRef;
      var r = await fetch(API + '/caja/revision/rechazar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      var json = await r.json().catch(function() { return {}; });
      if (r.status === 409) { _trasRevisarCaja(lado); return { cerrar: true, aviso: json.error || 'Ese pago ya se revisó.' }; }
      if (!r.ok) return { error: json.error || 'No se pudo rechazar el pago.' };
      _trasRevisarCaja(lado);
      return { cerrar: true, aviso: 'Pago rechazado' + (info.nombre ? ' · ' + info.nombre : '') };
    },
  });
  setTimeout(function() { var c = document.getElementById('rechazo-pago-motivo'); if (c) c.focus(); }, 0);
};

/* Abre una tienda / un moto en su pestaña, con el detalle en ese día (lo
   usan "Ver" de la franja y "Abrir" de las notificaciones). La lista pasa
   a "Todos" (la fila tiene que estar aunque el día ya esté pagado) y el
   buscador queda con su nombre, así la fila sale primera. */
window.abrirDuenioEnCaja = async function(lado, id, fecha, nombre) {
  id = parseInt(id, 10);
  if (!id) return;
  var tab = lado === 'moto' ? 'motorizados' : 'tiendas';
  var btn = Array.prototype.find.call(document.querySelectorAll('.caja-tab'), function(b) {
    return (b.getAttribute('onclick') || '').indexOf("'" + tab + "'") >= 0;
  });
  _mapaDiasCaja(lado)[id] = {
    per: fecha ? { modo: 'periodo', tipo: 'rango', desde: fecha, hasta: fecha } : { modo: 'dias', tipo: '', desde: '', hasta: '' },
    pagina: 1, abiertos: {}, data: null, error: false,
  };
  var buscar = document.getElementById(lado === 'moto' ? 'caja-buscar-moto' : 'caja-buscar-tienda');
  if (buscar && nombre) buscar.value = nombre;
  /* Sin el render de cambiarTab: uno solo, ya con "Todos" */
  ['tiendas', 'liquidez', 'motorizados', 'facturas'].forEach(function(t) {
    var el = document.getElementById('tab-' + t);
    if (el) el.style.display = t === tab ? 'block' : 'none';
  });
  document.querySelectorAll('.caja-tab').forEach(function(b) { b.classList.toggle('active', b === btn); });
  var estados = ['pendientes', 'pagados', 'todos'];
  if (lado === 'moto') {
    _motoFiltroPago = 'todos';
    estados.forEach(function(e) { var b = document.getElementById('btn-moto-' + e); if (b) b.classList.toggle('active', e === 'todos'); });
    await renderMotosCaja();
  } else {
    _cajaFiltroPago = 'todos';
    estados.forEach(function(e) { var b = document.getElementById('btn-pago-' + e); if (b) b.classList.toggle('active', e === 'todos'); });
    await renderTiendasCaja();
  }
  var det = document.querySelector('#' + (lado === 'moto' ? 'tbody-motos-caja' : 'tbody-tiendas-caja') + ' .caja-tienda-dias');
  if (det && det.scrollIntoView) det.scrollIntoView({ block: 'start' });
};

/* "Abrir" de una notificación desde otra página: Caja lo abre al entrar */
var _cajaAbrirAlEntrar = null;
window.abrirDuenioDesdeAviso = function(lado, id, fecha, nombre) {
  if (_esDuenioCaja()) { _abrirDiaMiCaja(fecha); return; }
  if (document.getElementById('tbody-tiendas-caja')) { abrirDuenioEnCaja(lado, id, fecha, nombre); return; }
  _cajaAbrirAlEntrar = { lado: lado, id: id, fecha: fecha, nombre: nombre };
  if (typeof showPage === 'function') showPage('caja');
};

/* ════════════════════════════════════════════
   LA CAJA DE LA TIENDA / DEL MOTO (autogestión, D-041)
   El ítem "Caja" de su menú abre esta misma página, pero sin pestañas,
   listas ni indicadores: SU detalle por días (el mismo _detalleDiasHTML de
   los gestores, con su filtro, sus días y sus órdenes). Solo paga lo que
   le debe a Velox (NO / amarillo / azul / pagar ajuste) con el comprobante
   y SU contraseña: queda EN REVISIÓN hasta que la oficina lo apruebe. Lo
   que Velox le debe lo ve, sin botón. El id sale de la sesión (el servidor
   igual usa el del token).
════════════════════════════════════════════ */
var _miCaja = null;   /* { lado: 'tienda' | 'moto', id, nombre, firma } */
var _miCajaAbrirFecha = '';

function _initMiCaja() {
  var u = {};
  try { u = JSON.parse(localStorage.getItem('velox_usuario') || '{}'); } catch (e) {}
  var lado = u.rol === 'tienda' ? 'tienda' : 'moto';
  var id = lado === 'tienda' ? u.id_tienda : u.id_motorizado;
  var root = document.getElementById('mi-caja');
  /* Afuera las pestañas y las listas de los gestores */
  ['caja-tabs', 'tab-tiendas', 'tab-liquidez', 'tab-motorizados', 'tab-facturas'].forEach(function(x) {
    var el = document.getElementById(x); if (el) el.style.display = 'none';
  });
  if (!root) return;
  root.style.display = 'block';
  if (!id) { root.innerHTML = '<div class="caja-tenue" style="padding:16px">Tu usuario no está vinculado a ' + (lado === 'tienda' ? 'una tienda' : 'un motorizado') + '.</div>'; return; }
  _miCaja = { lado: lado, id: id, nombre: lado === 'tienda' ? 'Tu tienda' : (u.nombre || 'Vos'), firma: '' };
  /* Arranca en "Todos" (lo que mostraba antes de las pestañas) */
  if (lado === 'moto') _motoFiltroPago = 'todos'; else _cajaFiltroPago = 'todos';
  _cajaDetallesTienda = {}; _motoDetalles = {};
  _cerrarFotosPago();
  var st = _nuevoDetalleDiasCaja();
  /* "Abrir" de un aviso: ese día */
  if (_miCajaAbrirFecha) {
    st.per = { modo: 'periodo', tipo: 'rango', desde: _miCajaAbrirFecha, hasta: _miCajaAbrirFecha };
    _miCajaAbrirFecha = '';
  }
  _mapaDiasCaja(lado)[id] = st;
  _pintarMiCaja();
  _recargarDetalleDias(lado, id);
  _nombreMiCaja(lado, id);
  if (typeof iniciarRefrescoAutomatico === 'function') {
    iniciarRefrescoAutomatico('mi-caja', function() { if (_miCaja) return _recargarDetalleDias(_miCaja.lado, _miCaja.id); });
  }
}

/* El nombre de su tienda / moto, para los títulos (no es plata) */
async function _nombreMiCaja(lado, id) {
  try {
    var r = await fetch(API + (lado === 'tienda' ? '/tiendas' : '/motorizados'));
    if (!r.ok) return;
    var lista = await r.json();
    var x = (Array.isArray(lista) ? lista : []).find(function(t) { return String(t.id) === String(id); });
    if (x && _miCaja && x.nombre) { _miCaja.nombre = x.nombre; _miCaja.firma = ''; _pintarMiCaja(); }
  } catch (e) { /* queda el nombre genérico */ }
}

/* Pendientes / Pagados / Todos en la Caja de la tienda / del moto (9/12):
   los mismos días que ve la oficina en cada pestaña */
function _pestanasMiCajaHTML() {
  var actual = _pestanaDiasCaja(_miCaja.lado);
  return '<div class="caja-segmento mi-caja-pestanas" role="group" aria-label="Estado de pago">' +
    [['pendientes', 'Pendientes'], ['pagados', 'Pagados'], ['todos', 'Todos']].map(function(x) {
      return '<button type="button"' + (x[0] === actual ? ' class="active"' : '') + ' onclick="miCajaPestana(\'' + x[0] + '\')">' + x[1] + '</button>';
    }).join('') + '</div>';
}
window.miCajaPestana = function(estado) {
  if (!_miCaja) return;
  if (_miCaja.lado === 'moto') _motoFiltroPago = estado; else _cajaFiltroPago = estado;
  _pintarMiCaja();
};

function _pintarMiCaja() {
  var root = document.getElementById('mi-caja');
  if (!root || !_miCaja) return;
  var esMoto = _miCaja.lado === 'moto';
  var html =
    '<div class="page-title" style="margin-bottom:4px">Mi Caja</div>' +
    '<div class="page-sub">' + (esMoto
      ? 'Lo que tenés de Velox (efectivo y Yape) menos tu pago, día por día. Verde = le entregás a Velox · Ámbar = Velox te paga.'
      : 'Tu saldo con Velox, día por día. Verde = le pagás a Velox · Ámbar = Velox te paga.') +
    ' Pagás lo que le debés con el comprobante y tu contraseña: queda <strong>en revisión</strong> hasta que la oficina lo apruebe.</div>' +
    '<div class="card mi-caja-card">' + _pestanasMiCajaHTML() + _detalleDiasHTML(_miCaja.lado, _miCaja.id, _miCaja.nombre) + '</div>';
  if (html === _miCaja.firma) return;
  _miCaja.firma = html;
  _conScrollCaja(root, function() { root.innerHTML = html; });
}

/* "Abrir" de un aviso de la Caja, para la tienda / el moto: su Caja en ese día */
function _abrirDiaMiCaja(fecha) {
  if (_miCaja && document.getElementById('mi-caja')) {
    var st = _mapaDiasCaja(_miCaja.lado)[_miCaja.id];
    if (st && fecha) {
      st.per = { modo: 'periodo', tipo: 'rango', desde: fecha, hasta: fecha };
      st.pagina = 1; st.abiertos = {}; st.data = null;
      _pintarMiCaja();
      _recargarDetalleDias(_miCaja.lado, _miCaja.id);
    }
    return;
  }
  _miCajaAbrirFecha = fecha || '';
  if (typeof showPage === 'function') showPage('caja');
}

/* ════════════════════════════════════════════════════════════
   Autogestión de la Caja (D-041, parte 4): "en revisión" y "AJUSTE
   pendiente" en Mi cuenta, Gestión / Motorizado, los reportes en imagen
   y el WhatsApp. Los números salen del servidor (caja_dia de cada día:
   el pago del día en revisión, las órdenes en revisión y el ajuste;
   pago_revision de cada orden): acá solo se suma y se arma el texto.
   ════════════════════════════════════════════════════════════ */

/* diasCaja = los caja_dia de los días (uno por día); revOrdenes = los
   pago_revision de las órdenes (solo para la fecha "subido el").
   → { revision (soles), nRevision, subidoEn, ajuste (soles: > 0 le debe a Velox) } */
function resumenRevisionCaja(diasCaja, revOrdenes) {
  var rev = 0, n = 0, aj = 0, sub = '';
  (diasCaja || []).forEach(function(d) {
    if (!d) return;
    if (d.revision) {
      rev += Math.round((parseFloat(d.revision.monto) || 0) * 100); n++;
      if ((d.revision.subido_en || '') > sub) sub = d.revision.subido_en;
    }
    rev += Math.round((parseFloat(d.monto_ordenes_en_revision) || 0) * 100);
    n += parseInt(d.ordenes_en_revision, 10) || 0;
    aj += Math.round((parseFloat(d.ajuste) || 0) * 100);
  });
  (revOrdenes || []).forEach(function(r) { if (r && (r.subido_en || '') > sub) sub = r.subido_en; });
  return { revision: rev / 100, nRevision: n, subidoEn: sub, ajuste: aj / 100 };
}

/* El caja_dia de cada día de una lista de órdenes (Mi cuenta / Gestión),
   una vez por día. campoDia = 'fecha_reparto' (tienda) o 'fecha_trabajo' (moto) */
function resumenRevisionCajaDeOrdenes(ords, campoDia) {
  var dias = {}, revs = [];
  (ords || []).forEach(function(o) {
    var k = o.caja || {};
    if (k.dia_caja && !dias[o[campoDia]]) dias[o[campoDia]] = k.dia_caja;
    if (k.pago_revision) revs.push(k.pago_revision);
  });
  return resumenRevisionCaja(Object.keys(dias).map(function(f) { return dias[f]; }), revs);
}

/* Las dos líneas para los banners de Mi cuenta y Gestión. lado = 'tienda' | 'moto' */
function lineasRevisionAjusteHTML(r, lado) {
  if (!r) return '';
  var quien = lado === 'moto' ? 'el moto' : 'la tienda';
  var h = '';
  if (r.nRevision) {
    h += '<div class="caja-linea-revision"><i class="ti ti-hourglass"></i> Pago en revisión: ' + _solesCaja(r.revision) +
      (r.subidoEn ? ' (subido el ' + _ddmmCaja(r.subidoEn) + ')' : '') + '</div>';
  }
  if (Math.abs(r.ajuste) >= 0.005) {
    h += '<div class="caja-linea-ajuste"><i class="ti ti-alert-triangle"></i> AJUSTE pendiente: ' +
      (r.ajuste > 0 ? quien + ' le debe a Velox ' : 'Velox le debe a ' + quien + ' ') + _solesCaja(r.ajuste) + '</div>';
  }
  return h;
}

/* Lo mismo para el WhatsApp (le habla a la tienda / al moto) */
function lineasRevisionAjusteWA(r, lado) {
  if (!r) return '';
  var s = function(v) { return 'S/ ' + Math.abs(parseFloat(v) || 0).toFixed(2); };
  var msg = '';
  if (r.nRevision) msg += '⏳ Pago en revisión: ' + s(r.revision) + (r.subidoEn ? ' (subido el ' + _ddmmCaja(r.subidoEn) + ')' : '') + '\n';
  if (Math.abs(r.ajuste) >= 0.005) {
    msg += '⚠️ *AJUSTE pendiente:* ' + (r.ajuste > 0
      ? (lado === 'moto' ? 'le debés a Velox *' : 'nos debés *') + s(r.ajuste) + '*'
      : (lado === 'moto' ? 'Velox te debe *' : 'te devolvemos *') + s(r.ajuste) + '*') + '\n';
  }
  return msg;
}
