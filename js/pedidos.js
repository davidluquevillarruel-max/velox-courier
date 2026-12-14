/* ============================================================
   pedidos.js — Conectado a la API REST
   Todos los datos vienen de /api/ordenes
   ============================================================ */

var API = '/api';

/* Catálogos en memoria — se cargan al iniciar */
var CATALOGO_TIENDAS     = [];   /* solo activas: para elegir al crear/editar */
var CATALOGO_MOTORIZADOS = [];   /* solo activos: para asignar */
/* Todos, con su estado: para los filtros de las tablas (historial), que
   con "Mostrar inactivos" también ofrecen los inactivos */
var CATALOGO_TIENDAS_TODAS     = [];
var CATALOGO_MOTORIZADOS_TODOS = [];
var CATALOGO_DISTRITOS   = [];

var _filtroFecha  = '';
var _ordenesCache = []; /* caché local del día activo */

/* ── FOTO DEL PRODUCTO ──
   La foto vive comprimida en memoria hasta que la orden existe: la
   subida necesita el id de la orden, que recién se conoce después
   del POST. Ahí pasa a la cola de fotos (js/cola-fotos.js), que la
   guarda en el teléfono y la sube aunque la señal vaya y venga. */
var _fotoProductoBlob = null;  /* JPEG comprimido listo para subir */
var _fotoProductoUrl  = null;  /* object URL solo para la vista previa */
var _modoOrdenRapida  = false; /* true = solo tienda, destinatario y teléfono */

/* Comboboxes buscables del modal "Agregar orden" (js/combobox.js).
   Se inicializan una sola vez por carga de página en initPedidos(). */
var _comboTienda     = null;
var _comboDistrito   = null;
var _comboMotorizado = null;

/* ════════════════════════════════════════════
   HELPERS
════════════════════════════════════════════ */
function _hoy() {
  var d  = new Date();
  var mm = ('0'+(d.getMonth()+1)).slice(-2);
  var dd = ('0'+d.getDate()).slice(-2);
  return d.getFullYear() + '-' + mm + '-' + dd;
}

/* Rol de la sesión (caché de pantalla, no es la seguridad real) */
function _esGestorPedidos() {
  try {
    var u = JSON.parse(localStorage.getItem('velox_usuario'));
    return !!u && (u.rol === 'admin' || u.rol === 'operador');
  } catch (e) { return false; }
}

function _horaActual() {
  var d = new Date();
  return ('0'+d.getHours()).slice(-2) + ':' + ('0'+d.getMinutes()).slice(-2);
}

/* Día de reparto de la orden (GET /ordenes lo manda como
   fecha_reparto: el de asignación o, sin asignar, el de creación) */
function _fechaRepartoOrden(o) {
  return o.fecha_reparto || o.fecha;
}

/* Celda "Fecha": el día de reparto y, si se creó otro día, ese día
   en gris debajo (mismo formato que la página Motorizados) */
function _celdaFechaOrden(o) {
  var dia  = _fechaRepartoOrden(o);
  var html = _fechaDisplay(dia);
  if (o.fecha && o.fecha !== dia) {
    html += '<div style="font-size:10px;color:var(--color-text-tertiary)">creada el ' + _fechaDisplay(o.fecha) + '</div>';
  }
  return html;
}

function _fechaDisplay(yyyymmdd) {
  if (!yyyymmdd) return '—';
  var p = yyyymmdd.split('-');
  var meses = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  return p[2] + ' ' + meses[parseInt(p[1])-1] + ' ' + p[0];
}

function _badgeEstado(estado) {
  var map = {
    'entregado':    '<span class="badge entregado">Entregado</span>',
    'no-entregado': '<span class="badge no-entregado">No entregado</span>',
    'ausente':      '<span class="badge ausente">Ausente</span>',
    'en-proceso':   '<span class="badge pendiente">En proceso</span>',
    'reprogramado': '<span class="badge reprogramado">Reprogramado</span>',
    'cancelado':    '<span class="badge no-entregado">Cancelado</span>',
    'devolucion':   '<span class="badge ausente">Devolución</span>',
    'anulado':      '<span class="badge anulado">Anulado</span>',
  };
  return map[estado] || '<span class="badge pendiente">' + estado + '</span>';
}

/* "Cambio"/"Recojo"/"Escoge talla" no son estados de progreso, son
   condiciones especiales aparte (columna condicion_especial) */
function _badgeCondicionEspecial(condicion) {
  var map = {
    'cambio':       '<span class="badge ausente">Cambio</span>',
    'recojo':       '<span class="badge pendiente">Recojo</span>',
    'escoge-talla': '<span class="badge reprogramado">Escoge talla</span>',
  };
  return map[condicion] || '<span style="color:var(--color-text-tertiary)">—</span>';
}

/* "Sub-estado" — no es el estado real de la orden (Entregado/Cancelado/
   etc.), es el seguimiento de la devolución física a la tienda para
   las Canceladas o con condición especial. Se calcula solo, no es una
   columna aparte en la base: sale de estado + condición + devuelto +
   devuelto_tienda. Compartido con js/devolucion-tienda.js. */
/* Sub-estado: en qué paso de la devolución está (las etapas de almacén
   "por recibir" / "por liberar" las pone el servidor, ver server/almacen.js).
   Devolución Tienda lista solo las "en-almacen": una que el almacén
   todavía no recibió no se le puede devolver a la tienda. */
function _subEstadoOrden(o) {
  if (o.estado === 'anulado') return '';
  if (o.almacen_etapa === 'por_recibir') return 'por-recibir';
  if (o.almacen_etapa === 'por_liberar') return 'por-liberar';
  /* 'devolucion' = estado final que deja "Devolución Tienda" */
  var aplica = (o.estado === 'cancelado' || o.estado === 'devolucion' || o.condicionEspecial) && parseInt(o.devuelto) > 0;
  /* Cancelada que no salió (D-047): ya está en el almacén sin haber "vuelto" */
  if (o.no_salio && o.estado === 'cancelado') aplica = true;
  if (!aplica) return '';
  return o.devuelto_tienda ? 'devuelto' : 'en-almacen';
}

function _badgeSubEstado(o) {
  var sub = _subEstadoOrden(o);
  if (sub === 'por-recibir') return '<span class="badge reprogramado" title="Almacén espera el paquete' +
    (o.motorizado_devuelve ? ' (lo trae ' + escHTML(o.motorizado_devuelve) + ')' : '') + '">Por recibir</span>';
  if (sub === 'por-liberar') return '<span class="badge asignado" title="En almacén: falta liberar su salida">Por liberar</span>';
  if (sub === 'en-almacen') return '<span class="badge reprogramado">En almacén</span>';
  if (sub === 'devuelto')   return '<span class="badge entregado">Devuelto</span>';
  return '<span style="color:var(--color-text-tertiary)">—</span>';
}

/* Botón para confirmar una devolución directo desde la tabla (usa
   _calificaDevolucion de js/motorizados.js). Solo se muestra cuando
   la orden lo necesita — el contador histórico se ve en "Actualizar",
   acá la columna es de acción, no de historial. */
function _celdaDevuelto(o) {
  var califica = typeof _calificaDevolucion === 'function' && _calificaDevolucion(o.estado, o.condicionEspecial, o.devuelto, o.no_salio);
  if (!califica) {
    return '<span style="color:var(--color-text-tertiary)">—</span>';
  }
  return '<button class="btn btn-sm" style="padding:4px 8px" title="Devuelto: vuelve al almacén" ' +
    atributosOrdenVentana(o) + ' onclick="confirmarDevolucionDesdeTabla(' + o.id + ', this)"><i class="ti ti-package-import"></i> Confirmar</button>';
}

/* La misma acción que "Confirmar devolución" del modal: la ventana
   "Devuelto" con la fecha de la nueva salida (sin foto: la saca el almacén
   al recibir el paquete) */
window.confirmarDevolucionDesdeTabla = function(ordenId, btnEl) {
  if (typeof confirmarDevolucionOrden === 'function') confirmarDevolucionOrden(ordenId, btnEl);
};

/* Ícono de cámara: abre la foto del producto en el visor
   (js/visor-imagen.js), sin salir de la página. Sin foto devuelve ''
   (no muestra nada). Lo usa la tabla de "Todos los pedidos"; las tablas
   de Clientes / Tiendas y Gestión / Motorizado muestran TODAS las fotos
   de la orden por columna (iconosFotosOrdenColumna, js/motorizados.js). */
function _iconoFotoProducto(url, codigo) {
  if (!url) return '';
  var href = String(url).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return ' <a href="' + href + '"' + atributosVisor(url, 'Foto del producto' + (codigo ? ' · #' + codigo : '')) +
    ' title="Ver la foto del producto" style="color:var(--color-blue);text-decoration:none"><i class="ti ti-camera"></i></a>';
}

/* Marca ámbar si la orden se cobró con un medio de pago que exige foto
   ("Pago tienda" / "Pago Velox") y la evidencia todavía no llegó al
   servidor (sigue en la cola de algún teléfono — ver js/cola-fotos.js).
   El dato lo calcula el servidor (evidencia_pendiente). Lo comparten
   "Todos los pedidos" y el detalle del motorizado (js/motorizados.js). */
function _iconoEvidenciaPendiente(o) {
  if (!o || !o.evidencia_pendiente) return '';
  return ' <span title="Evidencia de pago pendiente de subir" style="color:var(--color-amber)">' +
    '<i class="ti ti-clock-exclamation"></i></span>';
}

/* Arma la fila <tr> de una orden — la usa la tabla de "Todos los
   pedidos" (renderPedidos) y la de "Pendiente devolución"
   (js/pendiente-devolucion.js), para no repetir este HTML en dos lados */
/* opciones.sinIngreso: agrega la columna "Sin ingreso" al lado de
   "Devuelto" (solo la tabla de Pendiente devolución, ver
   _celdaSinIngreso en js/pendiente-devolucion.js) */
function _filaOrdenPedido(o, opciones) {
  var conSinIngreso = !!(opciones && opciones.sinIngreso) && typeof _celdaSinIngreso === 'function';
  var especial = o.producto_especial
    ? '<span title="Producto especial" style="color:var(--color-amber);margin-left:4px"><i class="ti ti-package-import"></i></span>'
    : '';
  var delivery = parseFloat(o.delivery_total || 0);
  var adicional = parseFloat(o.monto_adicional || 0);
  var deliveryHTML = 'S/ ' + delivery.toFixed(2) +
    (adicional > 0
      ? ' <span style="font-size:10px;color:var(--color-amber-text);background:var(--color-amber-bg);padding:1px 5px;border-radius:8px">+S/' + adicional.toFixed(2) + '</span>'
      : '');

  var pagoMoto = parseFloat(o.pago_moto_total || 0);
  var pagoMotoAdicional = parseFloat(o.pago_moto_adicional || 0);
  var pagoMotoHTML = 'S/ ' + pagoMoto.toFixed(2) +
    (pagoMotoAdicional > 0
      ? ' <span style="font-size:10px;color:var(--color-amber-text);background:var(--color-amber-bg);padding:1px 5px;border-radius:8px">+S/' + pagoMotoAdicional.toFixed(2) + '</span>'
      : '');

  /* Orden de foto en ráfaga a la que le faltan datos: en vez de la
     tienda comodín se muestra la marca (se completa en "Pendiente") */
  var tiendaHTML = (o.datos_pendientes && o.estado !== 'anulado')
    ? (o.tienda !== 'SIN DEFINIR' ? o.tienda + ' ' : '') +
      '<span title="Orden de foto en ráfaga: faltan datos (botón Pendiente)" ' +
      'style="font-size:10px;color:var(--color-amber-text);background:var(--color-amber-bg);padding:1px 6px;border-radius:8px;white-space:nowrap">' +
      '<i class="ti ti-bolt"></i> Por completar</span>'
    : o.tienda + especial;

  /* data-id: lo usa "Descargar Excel/CSV" (js/exportar-pedidos.js)
     para saber qué órdenes están visibles con los filtros.
     data-sin-asignar: el chip "Sin asignar" (js/filters.js); las
     anuladas no cuentan aunque no tengan motorizado, ni las "no salió"
     (están en el almacén a propósito, ver D-047). */
  var sinAsignar = !o.motorizado && !o.no_salio && o.estado !== 'anulado';
  /* data-tienda / data-motorizado: el nombre exacto para los filtros
     (js/filters.js); la celda puede traer más texto ("Por completar") */
  /* data-origen: el filtro de origen; la etiqueta va debajo de la tienda
     (sin columna nueva: no se corren los índices de los filtros) */
  return '<tr data-id="' + o.id + '"' + (sinAsignar ? ' data-sin-asignar="1"' : '') +
    ' data-tienda="' + escHTML(o.tienda || '') + '" data-motorizado="' + escHTML(nombreMotoOrden(o)) + '"' +
    ' data-origen="' + escHTML(o.origen || '') + '">' +
    '<td><strong>#' + o.codigo + '</strong>' + _iconoFotoProducto(o.foto_producto_url, o.codigo) + _iconoEvidenciaPendiente(o) + '</td>' +
    '<td>' + tiendaHTML + (o.origen ? '<div style="margin-top:3px">' + origenEtiquetaHTML(o.origen) + '</div>' : '') + '</td>' +
    '<td>' + (o.dest_nombre || '—') + '</td>' +
    '<td>' + (typeof _botonWhatsApp === 'function' ? _botonWhatsApp(o.dest_telefono, o.dest_nombre, o.dest_telefono_2) : (o.dest_telefono || '—')) + '</td>' +
    '<td>' + o.distrito + '</td>' +
    '<td>' + celdaMotoOrden(o) + '</td>' +
    '<td>' + _badgeEstado(o.estado) + '</td>' +
    '<td>' + _badgeCondicionEspecial(o.condicionEspecial) + '</td>' +
    '<td>' + _celdaDevuelto(o) + '</td>' +
    (conSinIngreso ? '<td>' + _celdaSinIngreso(o) + '</td>' : '') +
    '<td>' + _badgeSubEstado(o) + '</td>' +
    '<td>' + (o.hora_asignacion || '—') + '</td>' +
    '<td>' + deliveryHTML + '</td>' +
    '<td>' + pagoMotoHTML + '</td>' +
    '<td style="font-size:12px;color:var(--color-text-secondary)">' + _celdaFechaOrden(o) + '</td>' +
    '<td><button class="btn btn-sm" onclick="abrirActualizarEstadoOrden(' + o.id + ')"><i class="ti ti-refresh"></i> Actualizar</button></td>' +
  '</tr>';
}

/* ════════════════════════════════════════════
   CARGAR CATÁLOGOS DESDE LA API
════════════════════════════════════════════ */
async function _cargarCatalogos() {
  try {
    /* Tiendas */
    const rT = await fetch(API + '/tiendas');
    const tiendas = await rT.json();
    CATALOGO_TIENDAS.length = 0;
    CATALOGO_TIENDAS_TODAS.length = 0;
    tiendas.forEach(function(t) {
      CATALOGO_TIENDAS_TODAS.push({ id: t.id, nombre: t.nombre, activa: !!t.activa });
      if (t.activa) CATALOGO_TIENDAS.push({ id: t.id, nombre: t.nombre });
    });

    /* Motorizados */
    const rM = await fetch(API + '/motorizados');
    const motos = await rM.json();
    CATALOGO_MOTORIZADOS.length = 0;
    CATALOGO_MOTORIZADOS_TODOS.length = 0;
    motos.forEach(function(m) {
      CATALOGO_MOTORIZADOS_TODOS.push({ id: m.id, nombre: m.nombre, zona: m.zona || '', activo: !!m.activo });
      if (m.activo) CATALOGO_MOTORIZADOS.push({ id: m.id, nombre: m.nombre, zona: m.zona || '' });
    });

    /* Distritos desde tarifas — solo los activos: los inactivos no son
       elegibles, y ahí vive el comodín "SIN DEFINIR" del flujo rápido */
    const rD = await fetch(API + '/tarifas');
    const tarifas = await rD.json();
    CATALOGO_DISTRITOS.length = 0;
    tarifas.filter(function(t){ return t.activo; }).forEach(function(t) {
      CATALOGO_DISTRITOS.push(t.distrito);
    });

  } catch (err) {
    console.error('Error cargando catálogos:', err);
  }
}

/* ════════════════════════════════════════════
   CARGAR ÓRDENES DESDE LA API
════════════════════════════════════════════ */
async function _cargarOrdenes(fecha) {
  try {
    var url = API + '/ordenes';
    if (fecha) url += '?fecha=' + fecha;
    var r = await fetch(url);
    if (!r.ok) throw new Error('Error al cargar órdenes');
    _ordenesCache = await r.json();
    return _ordenesCache;
  } catch (err) {
    console.error('Error cargando órdenes:', err);
    _ordenesCache = [];
    return [];
  }
}

/* ════════════════════════════════════════════
   RENDER
════════════════════════════════════════════ */
window.renderPedidos = async function() {
  var ordenes = await _cargarOrdenes(_filtroFecha);

  /* Las anuladas se listan como registro, pero no cuentan */
  var total       = ordenes.filter(function(o){ return o.estado !== 'anulado'; }).length;
  var entregados  = ordenes.filter(function(o){ return o.estado === 'entregado'; }).length;
  var enRuta      = ordenes.filter(function(o){ return o.estado === 'en-proceso'; }).length;
  var sinEntregar = ordenes.filter(function(o){
    return o.estado === 'no-entregado' || o.estado === 'ausente';
  }).length;

  var set = function(id,v){ textoSiCambio(document.getElementById(id), v); };
  set('kpi-total',      total);
  set('kpi-entregados', entregados);
  set('kpi-enruta',     enRuta);
  set('kpi-sin',        sinEntregar);
  set('lbl-fecha-activa', _filtroFecha
    ? 'Mostrando: ' + _fechaDisplay(_filtroFecha)
    : 'Mostrando: todos los días');

  var tbody = document.getElementById('tbody-pedidos');
  if (!tbody) return;

  var html;
  if (ordenes.length === 0) {
    html =
      '<tr><td colspan="15" style="padding:0;border:none">' +
        '<div class="empty-state">' +
          '<div class="empty-state-icon"><i class="ti ti-clipboard-list"></i></div>' +
          '<div class="empty-state-title">Sin órdenes para esta fecha</div>' +
          '<div class="empty-state-sub">No se encontraron órdenes con los filtros seleccionados.</div>' +
        '</div>' +
      '</td></tr>';
  } else {
    html = ordenes.map(_filaOrdenPedido).join('');
  }

  /* Solo si algo cambió (el refresco de cada 8 s no la toca si no):
     reaplicar los filtros de texto/tienda/motorizado/estado tras repintar */
  if (pintarSiCambio(tbody, html) && typeof filtrarTablaPedidos === 'function') filtrarTablaPedidos();
};

/* ════════════════════════════════════════════
   FILTROS
════════════════════════════════════════════ */
window.aplicarFiltroPedidos = function() {
  var inp = document.getElementById('filtro-fecha-pedidos');
  _filtroFecha = inp ? inp.value : '';
  _marcarBotonActivoPedidos(null);
  renderPedidos();
};

window.limpiarFiltroPedidos = function() {
  _filtroFecha = '';
  var inp = document.getElementById('filtro-fecha-pedidos');
  if (inp) inp.value = '';
  _marcarBotonActivoPedidos(null);
  renderPedidos();
};

function _marcarBotonActivoPedidos(tipo) {
  var btnHoy  = document.getElementById('btn-hoy-pedidos');
  var btnAyer = document.getElementById('btn-ayer-pedidos');
  if (btnHoy)  btnHoy.classList.toggle('active', tipo === 'hoy');
  if (btnAyer) btnAyer.classList.toggle('active', tipo === 'ayer');
}

window.filtroRapidoPedidos = function(tipo) {
  var fecha = tipo === 'hoy' ? _hoy() : _hoyMenos1();
  _filtroFecha = fecha;
  var inp = document.getElementById('filtro-fecha-pedidos');
  if (inp) inp.value = fecha;
  _marcarBotonActivoPedidos(tipo);
  renderPedidos();
};

function _hoyMenos1() {
  var d = new Date();
  d.setDate(d.getDate() - 1);
  var mm = ('0'+(d.getMonth()+1)).slice(-2);
  var dd = ('0'+d.getDate()).slice(-2);
  return d.getFullYear() + '-' + mm + '-' + dd;
}

/* ════════════════════════════════════════════
   MODAL — AGREGAR ORDEN
════════════════════════════════════════════ */
/* Crea los comboboxes buscables (una sola vez; ver _initCombosOrden) */
function _initCombosOrden() {
  _comboTienda = initComboBuscable('f-orden-tienda', function() {
    return CATALOGO_TIENDAS.map(function(t) {
      return { value: t.nombre, label: t.nombre };
    });
  });

  _comboMotorizado = initComboBuscable('f-orden-motorizado', function() {
    return CATALOGO_MOTORIZADOS.map(function(m) {
      return { value: m.nombre, label: m.nombre + (m.zona ? ' — ' + m.zona : '') };
    });
  });

  _comboDistrito = initComboBuscable('f-orden-distrito', function() {
    return CATALOGO_DISTRITOS.map(function(d) {
      return { value: d, label: d };
    });
  }, function() { onDistritoChange(); });
}

/**
 * @param {boolean} [modoRapido] true cuando se entra desde el botón de
 *   cámara: la foto ya está adjunta y solo se piden tienda,
 *   destinatario y teléfono. Sin este parámetro (botón "Agregar
 *   orden") el modal arranca sin foto y pide los campos de siempre.
 */
window.abrirModalOrden = function(modoRapido) {
  _modoOrdenRapida = !!modoRapido;
  /* En el flujo normal se arranca sin foto; en el rápido se conserva
     la que se acaba de tomar */
  if (!_modoOrdenRapida) _limpiarFotoProducto();

  var fFecha = document.getElementById('f-orden-fecha');
  if (fFecha) fFecha.value = _hoy();

  if (_comboTienda)     _comboTienda.limpiar();
  if (_comboMotorizado) _comboMotorizado.limpiar();
  if (_comboDistrito)   _comboDistrito.limpiar();
  var hint = document.getElementById('delivery-hint');
  if (hint) hint.textContent = '';

  ['f-orden-dest','f-orden-telef','f-orden-direccion','f-orden-obs','f-orden-delivery',
   'f-orden-pagomoto','f-orden-pagomotoadic','f-orden-cobrado'].forEach(function(id){
    var el = document.getElementById(id); if (el) el.value = '';
  });
  var fTieneCondicion = document.getElementById('f-orden-tiene-condicion');
  var fCondicion = document.getElementById('f-orden-condicion');
  if (fTieneCondicion) fTieneCondicion.checked = false;
  if (fCondicion) { fCondicion.value = ''; fCondicion.disabled = true; }
  var fHora = document.getElementById('f-orden-hora');
  if (fHora) fHora.value = _horaActual();
  var fMetodo = document.getElementById('f-orden-metodo');
  if (fMetodo) fMetodo.value = 'sin-cobro';
  var fPrepagado = document.getElementById('f-orden-prepagado');
  var fPrepagadoLbl = document.getElementById('f-orden-prepagado-label');
  var fPrepagadoMetodo = document.getElementById('f-orden-prepagado-metodo');
  if (fPrepagado) fPrepagado.checked = false;
  if (fPrepagadoLbl) fPrepagadoLbl.textContent = 'Post pago';
  if (fPrepagadoMetodo) { fPrepagadoMetodo.value = ''; fPrepagadoMetodo.disabled = true; }
  var fCompPrepago = document.getElementById('comp-prepago-nueva-wrap');
  if (fCompPrepago) fCompPrepago.innerHTML = comprobantePrepagoHTML('comp-prepago-nueva', [], false);

  /* Origen: arranca en GAMARRA en cada orden nueva */
  var fOrigen = document.getElementById('f-orden-origen-wrap');
  if (fOrigen) fOrigen.innerHTML = origenBotonesHTML('f-orden-origen', _ORIGEN_POR_DEFECTO);

  var errEl = document.getElementById('orden-modal-error');
  if (errEl) errEl.style.display = 'none';
  _pintarEstadoFotoOrden();
  document.getElementById('orden-modal-overlay').style.display = 'flex';
};

/* Habilita el select de condición especial solo si el interruptor está prendido */
window.onToggleCondicionOrden = function() {
  var chk = document.getElementById('f-orden-tiene-condicion');
  var sel = document.getElementById('f-orden-condicion');
  if (!chk || !sel) return;
  sel.disabled = !chk.checked;
  if (!chk.checked) sel.value = '';
};

/* Actualiza la etiqueta "Post pago" / "Pre pagado" y habilita el
   select de Efectivo/Yape solo si el interruptor está prendido */
window.onTogglePrepagado = function() {
  var chk = document.getElementById('f-orden-prepagado');
  var lbl = document.getElementById('f-orden-prepagado-label');
  var sel = document.getElementById('f-orden-prepagado-metodo');
  if (!chk || !lbl) return;
  lbl.textContent = chk.checked ? 'Pre pagado' : 'Post pago';
  if (sel) {
    sel.disabled = !chk.checked;
    if (!chk.checked) sel.value = '';
  }
  mostrarComprobantePrepago('comp-prepago-nueva', chk.checked);
};

window.onDistritoChange = function() {
  /* Autocompletar delivery Y pago moto desde catálogo de tarifas */
  fetch(API + '/tarifas').then(function(r){ return r.json(); }).then(function(tarifas) {
    var selDist   = document.getElementById('f-orden-distrito');
    var fDeliv    = document.getElementById('f-orden-delivery');
    var fPagoMoto = document.getElementById('f-orden-pagomoto');
    if (!selDist || !fDeliv) return;
    var t = tarifas.find(function(x){ return x.distrito === selDist.value; });
    if (t) {
      fDeliv.value = t.precio_delivery;
      if (fPagoMoto) fPagoMoto.value = parseFloat(t.pago_motorizado || 0).toFixed(2);
      var hint = document.getElementById('delivery-hint');
      if (hint) hint.textContent = 'Tarifa: delivery S/ ' + parseFloat(t.precio_delivery).toFixed(2) +
        (t.pago_motorizado ? ' · moto S/ ' + parseFloat(t.pago_motorizado).toFixed(2) : '');
    }
  });
};

window.cerrarModalOrden = function() {
  document.getElementById('orden-modal-overlay').style.display = 'none';
  _limpiarFotoProducto();
  _modoOrdenRapida = false;
};

/* ════════════════════════════════════════════
   FOTO DEL PRODUCTO — captura, vista previa y subida

   Un solo ícono de cámara en el modal sirve para los dos flujos:
   · Botón de cámara de la barra → se toma la foto y el modal se
     abre con la foto ya adjunta (marca verde).
   · Botón "Agregar orden" → el modal arranca sin foto (marca roja)
     y se puede adjuntar un archivo o tomar la foto ahí mismo.
════════════════════════════════════════════ */

/* ── TAMAÑO DE LA FOTO ──
   Mismo criterio que el resto del proyecto (DECISIONES.md D-003) */
var _FOTO_MAX_ANCHO = 1280;
var _FOTO_CALIDAD   = 0.7;

/* Cámara en vivo: stream activo y si la captura viene del flujo rápido.
   _camaraSinVivo: la cámara en vivo no está (sin soporte o no abrió);
   entonces "Capturar" abre la cámara nativa del teléfono. */
var _camaraStream      = null;
var _camaraFlujoRapido = false;
var _camaraSinVivo     = false;

/* Aviso dentro de un visor de cámara cuando la cámara en vivo no está:
   se oculta el video y quedan "Capturar" (cámara nativa) y "Subir
   imagen" (galería). Lo comparten la cámara azul y la ráfaga. */
function _avisoSinCamaraEnVivo(idVideo, idAviso, detalle) {
  var video = document.getElementById(idVideo);
  var aviso = document.getElementById(idAviso);
  if (video) video.style.display = detalle == null ? 'block' : 'none';
  if (!aviso) return;
  aviso.style.display = detalle == null ? 'none' : 'block';
  aviso.textContent = detalle == null ? '' :
    'No se pudo abrir la cámara en vivo' + (detalle ? ' (' + detalle + ')' : '') +
    '. «Capturar» abre la cámara del teléfono, o subí la imagen desde la galería.';
}

/* Botón de cámara de la barra: abre la cámara y, con la foto tomada,
   abre el modal en modo rápido */
window.tomarFotoOrdenRapida = function() {
  abrirCamaraOrden(true);
};

/* Botones de adentro del modal */
window.tomarFotoOrden = function() {
  abrirCamaraOrden(false);
};
window.adjuntarFotoOrden = function() {
  var input = document.getElementById('f-orden-foto-archivo');
  if (input) input.click();
};

/* ── CÁMARA EN VIVO (getUserMedia) ──
   Funciona igual en PC (webcam) y en celular (cámara trasera). Antes
   esto usaba input capture="environment", pero eso es solo una
   sugerencia que las PC ignoran: ahí siempre abría el explorador de
   archivos en vez de la cámara.

   Ojo: getUserMedia exige contexto seguro (HTTPS o localhost). Si se
   entra desde el celular por http://IP-de-la-PC:3000, el navegador la
   bloquea — en ese caso se cae al input con capture, que en celular sí
   abre la cámara nativa. En producción (HTTPS) funciona directo. */

/* El overlay se arma una sola vez y se reutiliza */
function _overlayCamara() {
  var overlay = document.getElementById('camara-orden-overlay');
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'camara-orden-overlay';
  overlay.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,0.88);z-index:1300;align-items:center;justify-content:center;padding:16px';
  overlay.innerHTML =
    '<div style="width:100%;max-width:520px;display:flex;flex-direction:column;gap:12px">' +
      '<video id="camara-orden-video" autoplay playsinline muted ' +
             'style="width:100%;max-height:68vh;background:#000;border-radius:var(--radius-md);object-fit:contain"></video>' +
      '<div id="camara-orden-aviso" style="display:none;color:#fff;text-align:center;font-size:14px;padding:24px 8px"></div>' +
      '<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-primary" onclick="capturarFotoCamara()">' +
          '<i class="ti ti-camera"></i> Capturar' +
        '</button>' +
        '<button type="button" class="btn btn-primary" onclick="subirImagenCamaraOrden()">' +
          '<i class="ti ti-photo-up"></i> Subir imagen' +
        '</button>' +
        '<button type="button" class="btn" onclick="cerrarCamaraOrden()">' +
          '<i class="ti ti-x"></i> Cancelar' +
        '</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  return overlay;
}

/* Fallback: input nativo con capture (en celular abre la cámara) */
function _dispararInputCamara(esFlujoRapido) {
  var input = document.getElementById(esFlujoRapido ? 'f-orden-foto-rapida' : 'f-orden-foto-camara');
  if (input) input.click();
}

window.abrirCamaraOrden = async function(esFlujoRapido) {
  _camaraFlujoRapido = !!esFlujoRapido;
  _camaraSinVivo = false;

  var overlay = _overlayCamara();
  _avisoSinCamaraEnVivo('camara-orden-video', 'camara-orden-aviso', null);
  overlay.style.display = 'flex';

  /* Navegador sin getUserMedia o sin contexto seguro (http por IP):
     el visor queda con "Capturar" (cámara nativa) y "Subir imagen" */
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    _camaraSinVivo = true;
    _avisoSinCamaraEnVivo('camara-orden-video', 'camara-orden-aviso', '');
    return;
  }

  var video = document.getElementById('camara-orden-video');
  try {
    var stream = await _pedirStreamCamara();
    /* Ya se cerró el visor (Cancelar / "Subir imagen" mientras se
       pedía el permiso): no dejar la cámara prendida */
    if (overlay.style.display === 'none') {
      stream.getTracks().forEach(function(t) { t.stop(); });
      return;
    }
    _camaraStream = stream;
    video.srcObject = _camaraStream;
    try { await video.play(); } catch (e) { /* autoplay ya se encarga */ }
  } catch (err) {
    /* Permiso denegado, cámara ocupada o rota: el visor no se cierra,
       así se puede elegir la cámara nativa o la galería */
    _camaraSinVivo = true;
    _avisoSinCamaraEnVivo('camara-orden-video', 'camara-orden-aviso', err.name || 'error');
  }
};

/* "Subir imagen" del visor: elige de la galería y sigue el mismo
   camino que la foto tomada (onFotoProductoSeleccionada). En el flujo
   rápido abre "Nueva orden"; desde el modal usa su adjuntar de siempre. */
window.subirImagenCamaraOrden = function() {
  var input = document.getElementById(_camaraFlujoRapido ? 'f-orden-foto-galeria-rapida' : 'f-orden-foto-archivo');
  if (input) input.click();
  cerrarCamaraOrden();
};

/* Pide la cámara (la comparten la foto de la orden y la ráfaga).
   ideal (no exact) para que en PC no falle al no haber cámara trasera */
function _pedirStreamCamara() {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' } },
    audio: false,
  });
}

/* Copia el cuadro actual del video a un canvas, ya escalado. Se
   copia en el momento (sincrónico): así se puede cerrar la cámara
   o tomar la siguiente foto mientras se arma el JPEG.
   Devuelve null si la cámara todavía no está lista. */
function _cuadroDeVideo(video) {
  if (!video || !video.videoWidth) return null;
  var escala = video.videoWidth > _FOTO_MAX_ANCHO ? _FOTO_MAX_ANCHO / video.videoWidth : 1;
  var canvas = document.createElement('canvas');
  canvas.width  = Math.round(video.videoWidth  * escala);
  canvas.height = Math.round(video.videoHeight * escala);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/* Toma el frame actual del video, ya escalado, y lo deja listo */
window.capturarFotoCamara = function() {
  if (_camaraSinVivo) {
    _dispararInputCamara(_camaraFlujoRapido);
    cerrarCamaraOrden();
    return;
  }
  var canvas = _cuadroDeVideo(document.getElementById('camara-orden-video'));
  if (!canvas) {
    if (typeof showNotif === 'function') showNotif('La cámara todavía no está lista, probá de nuevo');
    return;
  }

  var esRapido = _camaraFlujoRapido;
  cerrarCamaraOrden();

  canvas.toBlob(function(blob) {
    if (!blob) {
      if (typeof showNotif === 'function') showNotif('No se pudo capturar la foto');
      return;
    }
    _guardarFotoEnMemoria(blob);
    _usarFotoTomada(esRapido);
  }, 'image/jpeg', _FOTO_CALIDAD);
};

/* Corta el stream: sin esto queda prendida la luz de la cámara */
window.cerrarCamaraOrden = function() {
  if (_camaraStream) {
    _camaraStream.getTracks().forEach(function(t) { t.stop(); });
    _camaraStream = null;
  }
  var video = document.getElementById('camara-orden-video');
  if (video) video.srcObject = null;
  var overlay = document.getElementById('camara-orden-overlay');
  if (overlay) overlay.style.display = 'none';
};

/* Deja la foto comprimida lista para subir (la comparten la cámara en
   vivo y el adjuntar archivo) */
function _guardarFotoEnMemoria(blob) {
  _limpiarFotoProducto();
  _fotoProductoBlob = blob;
  _fotoProductoUrl  = URL.createObjectURL(blob);
}

/* Qué hacer una vez que ya hay foto: en el flujo rápido abre el modal,
   en el normal solo refresca el indicador */
function _usarFotoTomada(esFlujoRapido) {
  if (esFlujoRapido) {
    abrirModalOrden(true);
  } else {
    _pintarEstadoFotoOrden();
    if (typeof showNotif === 'function') showNotif('Foto adjunta a la orden');
  }
}

/**
 * Se dispara al elegir una foto con el input (adjuntar archivo, o el
 * fallback de cámara en celular). Comprime y la deja lista en memoria.
 * @param {HTMLInputElement} input
 * @param {boolean} esFlujoRapido true si viene del botón de la barra:
 *   en ese caso además abre el modal con la foto ya adjunta.
 */
window.onFotoProductoSeleccionada = async function(input, esFlujoRapido) {
  var file = input.files && input.files[0];
  input.value = ''; /* permite volver a elegir el mismo archivo */
  if (!file) return;

  try {
    _guardarFotoEnMemoria(await comprimirImagenJPEG(file, _FOTO_MAX_ANCHO, _FOTO_CALIDAD));
  } catch (err) {
    if (typeof showNotif === 'function') showNotif(err.message || 'No se pudo procesar la foto');
    return;
  }

  _usarFotoTomada(esFlujoRapido);
};

/* Abre o cierra la vista previa de una foto. Compartida por el modal
   de nueva orden (foto en memoria) y por "Actualizar orden" en
   js/motorizados.js (foto ya subida). La imagen se pide recién al
   abrir, y solo si cambió: así no se gastan datos al abrir el modal. */
function _toggleVistaPreviaFoto(idContenedor, idImagen, src) {
  var cont = document.getElementById(idContenedor);
  var img  = document.getElementById(idImagen);
  if (!cont || !img) return;

  if (cont.style.display === 'block') { cont.style.display = 'none'; return; }
  if (img.getAttribute('src') !== src) img.src = src;
  cont.style.display = 'block';
}

/* El ícono de cámara del modal muestra u oculta la foto adjunta */
window.toggleVistaPreviaFotoOrden = function() {
  if (!_fotoProductoBlob) {
    if (typeof showNotif === 'function') showNotif('Todavía no hay foto adjunta');
    return;
  }
  _toggleVistaPreviaFoto('foto-orden-preview', 'foto-orden-preview-img', _fotoProductoUrl);
};

/* Marca roja = sin foto, verde = con foto */
function _pintarEstadoFotoOrden() {
  var hayFoto = !!_fotoProductoBlob;
  var badge   = document.getElementById('foto-orden-badge');
  var estado  = document.getElementById('foto-orden-estado');
  var btnVer  = document.getElementById('btn-ver-foto-orden');
  var hint    = document.getElementById('orden-modo-rapido-hint');

  if (badge)  badge.style.background = hayFoto ? 'var(--color-green)' : 'var(--color-red)';
  if (estado) estado.textContent = hayFoto
    ? 'Foto adjunta — toca la cámara para verla'
    : 'Sin foto adjunta';
  if (btnVer) {
    btnVer.style.color = hayFoto ? 'var(--color-green)' : 'var(--color-text-tertiary)';
    btnVer.title = hayFoto ? 'Ver la foto adjunta' : 'Todavía no hay foto adjunta';
  }
  if (hint) hint.style.display = _modoOrdenRapida ? 'block' : 'none';

  if (!hayFoto) {
    var cont = document.getElementById('foto-orden-preview');
    if (cont) cont.style.display = 'none';
  }
}

function _limpiarFotoProducto() {
  if (_fotoProductoUrl) URL.revokeObjectURL(_fotoProductoUrl);
  _fotoProductoBlob = null;
  _fotoProductoUrl  = null;
  var cont = document.getElementById('foto-orden-preview');
  if (cont) cont.style.display = 'none';
}

/* ════════════════════════════════════════════
   FOTO EN RÁFAGA (botón ⚡ amarillo)
   Primero se elige la tienda (una por ráfaga); después la cámara
   queda abierta y cada "Capturar" crea una orden con ESA tienda y
   sin los demás datos (distrito "SIN DEFINIR", "Por completar"). La
   foto se guarda en el teléfono y la cola (js/cola-fotos.js) crea
   la orden y sube la foto en segundo plano: el ritmo de la cámara
   no depende de la señal. Si no hay señal, las fotos se acumulan
   y las órdenes se crean en orden cuando vuelve.
   Los datos se completan después en la ventana "Pendiente", que se
   abre sola al tocar "Terminar".
════════════════════════════════════════════ */
var _rafagaTienda       = '';   /* tienda elegida para esta ráfaga */
var _rafagaOrigen       = '';   /* origen elegido para esta ráfaga (GAMARRA / LIMA / OFICINA) */
var _comboTiendaRafaga  = null;
var _rafagaStream       = null;
var _rafagaWakeLock     = null;
var _rafagaTomadas      = 0;
var _rafagaIds          = {};   /* idSubida de las fotos de esta ráfaga */
var _rafagaCreadas      = {};   /* idSubida → código, de las órdenes ya creadas */
var _rafagaUltimoCodigo = '';
var _rafagaAvisoMemoria = false;
var _rafagaMiniaturaUrl = null;
var _rafagaSinVivo      = false; /* sin cámara en vivo: "Capturar" usa la cámara nativa */
/* Sube en cada ráfaga: una imagen de la galería que termina de
   prepararse después de "Terminar" no toca el contador de la siguiente */
var _rafagaSesion       = 0;

/* Cuándo se tomó la foto: la orden queda con esa fecha aunque se
   cree al otro día (si recién vuelve la señal) */
function _momentoFoto() {
  return { fecha: _hoy(), hora: _horaActual() };
}

function _overlayRafaga() {
  var overlay = document.getElementById('camara-rafaga-overlay');
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'camara-rafaga-overlay';
  overlay.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,0.88);z-index:1300;align-items:center;justify-content:center;padding:16px';
  overlay.innerHTML =
    '<div style="width:100%;max-width:520px;display:flex;flex-direction:column;gap:12px">' +
      /* La tienda bien a la vista: todas las fotos van con ella */
      '<div id="rafaga-tienda-camara" style="color:#fff;text-align:center;font-size:17px;font-weight:600"></div>' +
      '<div id="rafaga-contador" style="color:#fff;text-align:center;font-size:14px;min-height:20px"></div>' +
      '<div style="position:relative">' +
        '<video id="camara-rafaga-video" autoplay playsinline muted ' +
               'style="width:100%;max-height:64vh;background:#000;border-radius:var(--radius-md);object-fit:contain;display:block"></video>' +
        /* Destello blanco al capturar: confirma la foto sin mirar el contador */
        '<div id="rafaga-destello" style="position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;transition:opacity 0.25s;border-radius:var(--radius-md)"></div>' +
        '<img id="rafaga-miniatura" alt="Última foto" ' +
             'style="display:none;position:absolute;left:8px;bottom:8px;width:64px;height:64px;object-fit:cover;border:2px solid #fff;border-radius:var(--radius-md)">' +
      '</div>' +
      '<div id="camara-rafaga-aviso" style="display:none;color:#fff;text-align:center;font-size:14px;padding:24px 8px"></div>' +
      '<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-rafaga" onclick="capturarFotoRafaga()">' +
          '<i class="ti ti-camera-bolt"></i> Capturar' +
        '</button>' +
        '<button type="button" class="btn btn-rafaga" onclick="subirImagenesRafaga()">' +
          '<i class="ti ti-photo-up"></i> Subir imágenes' +
        '</button>' +
        '<button type="button" class="btn" onclick="terminarRafaga()">' +
          '<i class="ti ti-check"></i> Terminar' +
        '</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  return overlay;
}

function _pintarContadorRafaga() {
  var elTienda = document.getElementById('rafaga-tienda-camara');
  if (elTienda) elTienda.textContent = 'Tienda: ' + _rafagaTienda + ' · ' + (_rafagaOrigen || _ORIGEN_POR_DEFECTO);
  var el = document.getElementById('rafaga-contador');
  if (!el) return;
  var creadas = Object.keys(_rafagaIds).filter(function(id) { return _rafagaCreadas[id]; }).length;

  if (!_rafagaTomadas) {
    el.textContent = 'Cada foto (tomada o subida) crea una orden. Los datos se completan después en "Pendiente".';
    return;
  }
  var partes = [
    _rafagaTomadas + (_rafagaTomadas === 1 ? ' foto' : ' fotos'),
    creadas + (creadas === 1 ? ' orden creada' : ' órdenes creadas'),
  ];
  if (_rafagaUltimoCodigo) partes.push('última #' + _rafagaUltimoCodigo);
  /* navigator.onLine solo es confiable cuando dice false */
  if (navigator.onLine === false) partes.push('sin señal: se crean al volver');
  el.textContent = partes.join(' · ');
}

/* La cola avisa cada vez que crea una orden de ráfaga */
window.addEventListener('velox:orden-rafaga-creada', function(e) {
  var d = e.detail || {};
  _rafagaCreadas[d.idSubida] = d.codigo || true;
  if (_rafagaIds[d.idSubida] && d.codigo) _rafagaUltimoCodigo = d.codigo;
  _pintarContadorRafaga();
});
window.addEventListener('online',  _pintarContadorRafaga);
window.addEventListener('offline', _pintarContadorRafaga);

/* Que no se apague la pantalla en medio de 40 fotos (si el
   navegador no lo soporta, no pasa nada) */
function _pedirPantallaEncendida() {
  if (!navigator.wakeLock || !navigator.wakeLock.request) return;
  navigator.wakeLock.request('screen').then(function(lock) {
    _rafagaWakeLock = lock;
  }).catch(function() {});
}

/* Botón ⚡: primero la tienda, después la cámara */
window.abrirCamaraRafaga = function() {
  if (!_comboTiendaRafaga) {
    _comboTiendaRafaga = initComboBuscable('f-rafaga-tienda', function() {
      return CATALOGO_TIENDAS.map(function(t) { return { value: t.nombre, label: t.nombre }; });
    });
  }
  /* Arranca vacío, para elegirla a conciencia en cada ráfaga (el visor
     queda abierto aun sin cámara en vivo, así que se elige una vez) */
  _comboTiendaRafaga.limpiar();
  /* El origen arranca en GAMARRA en cada ráfaga */
  var fOrigen = document.getElementById('f-rafaga-origen-wrap');
  if (fOrigen) fOrigen.innerHTML = origenBotonesHTML('f-rafaga-origen', _ORIGEN_POR_DEFECTO);

  var errEl = document.getElementById('rafaga-tienda-error');
  if (errEl) errEl.style.display = 'none';
  document.getElementById('rafaga-tienda-overlay').style.display = 'flex';
};

window.cerrarSelectorTiendaRafaga = function() {
  document.getElementById('rafaga-tienda-overlay').style.display = 'none';
};

window.confirmarTiendaRafaga = function() {
  var tienda = document.getElementById('f-rafaga-tienda').value;
  var valida = CATALOGO_TIENDAS.some(function(t) { return t.nombre === tienda; });
  if (!valida) {
    var errEl = document.getElementById('rafaga-tienda-error');
    errEl.textContent = 'Elegí la tienda de la lista.';
    errEl.style.display = 'block';
    return;
  }
  _rafagaTienda = tienda;
  _rafagaOrigen = origenElegido('f-rafaga-origen');
  cerrarSelectorTiendaRafaga();
  _iniciarCamaraRafaga();
};

async function _iniciarCamaraRafaga() {
  _rafagaSesion++;
  _rafagaTomadas = 0;
  _rafagaIds = {};
  _rafagaUltimoCodigo = '';
  _rafagaAvisoMemoria = false;
  _rafagaSinVivo = false;

  var overlay = _overlayRafaga();
  var mini = document.getElementById('rafaga-miniatura');
  if (mini) mini.style.display = 'none';
  _avisoSinCamaraEnVivo('camara-rafaga-video', 'camara-rafaga-aviso', null);
  _pintarContadorRafaga();
  overlay.style.display = 'flex';

  /* Sin cámara en vivo (http por IP): el visor queda con "Capturar"
     (cámara nativa, de a una) y "Subir imágenes" (galería, varias) */
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    _rafagaSinVivo = true;
    _avisoSinCamaraEnVivo('camara-rafaga-video', 'camara-rafaga-aviso', '');
    return;
  }

  var video = document.getElementById('camara-rafaga-video');
  try {
    var stream = await _pedirStreamCamara();
    /* Ya se terminó mientras se pedía el permiso: apagar la cámara */
    if (overlay.style.display === 'none') {
      stream.getTracks().forEach(function(t) { t.stop(); });
      return;
    }
    _rafagaStream = stream;
    video.srcObject = _rafagaStream;
    try { await video.play(); } catch (e) { /* autoplay ya se encarga */ }
    _pedirPantallaEncendida();
  } catch (err) {
    /* Permiso denegado, cámara ocupada o rota: el visor no se cierra */
    _rafagaSinVivo = true;
    _avisoSinCamaraEnVivo('camara-rafaga-video', 'camara-rafaga-aviso', err.name || 'error');
  }
};

/* Guarda una foto de la ráfaga en la cola. No espera a la red. La
   tienda y la sesión son las del momento de la foto (no las de ahora:
   una imagen de la galería puede terminar de prepararse más tarde). */
async function _encolarFotoDeRafaga(blob, momento, tienda, sesion, origen) {
  var r = await encolarFotoRafaga(blob, momento, tienda, origen);
  if (sesion !== _rafagaSesion) return;
  _rafagaIds[r.idSubida] = true;
  if (!r.persistente && !_rafagaAvisoMemoria) {
    _rafagaAvisoMemoria = true;
    if (typeof showNotif === 'function') {
      showNotif('Las fotos no se pudieron guardar en el teléfono: no cierres Velox hasta que suban.', 6000);
    }
  }
}

window.capturarFotoRafaga = function() {
  /* Sin cámara en vivo: cámara nativa, una foto por vez (el visor
     sigue abierto y la cuenta en onFotoRafagaSeleccionada) */
  if (_rafagaSinVivo) {
    var input = document.getElementById('f-orden-foto-rafaga');
    if (input) input.click();
    return;
  }

  var canvas = _cuadroDeVideo(document.getElementById('camara-rafaga-video'));
  if (!canvas) {
    if (typeof showNotif === 'function') showNotif('La cámara todavía no está lista, probá de nuevo');
    return;
  }

  /* Se cuenta ya, sin esperar al JPEG: así se puede seguir tocando */
  var momento = _momentoFoto();
  var tienda = _rafagaTienda, sesion = _rafagaSesion, origen = _rafagaOrigen;
  _rafagaTomadas++;
  _pintarContadorRafaga();
  var destello = document.getElementById('rafaga-destello');
  if (destello) {
    destello.style.opacity = '0.7';
    setTimeout(function() { destello.style.opacity = '0'; }, 80);
  }

  canvas.toBlob(async function(blob) {
    try {
      if (!blob) throw new Error('No se pudo capturar la foto');
      _mostrarMiniaturaRafaga(blob, sesion);
      await _encolarFotoDeRafaga(blob, momento, tienda, sesion, origen);
    } catch (err) {
      if (sesion === _rafagaSesion) _rafagaTomadas--;
      if (typeof showNotif === 'function') showNotif((err && err.message) || 'No se pudo guardar la foto');
    }
    _pintarContadorRafaga();
  }, 'image/jpeg', _FOTO_CALIDAD);
};

/* La última foto en la esquina del visor (solo si sigue siendo la
   misma ráfaga) */
function _mostrarMiniaturaRafaga(blob, sesion) {
  if (sesion !== _rafagaSesion) return;
  var mini = document.getElementById('rafaga-miniatura');
  if (!mini) return;
  if (_rafagaMiniaturaUrl) URL.revokeObjectURL(_rafagaMiniaturaUrl);
  _rafagaMiniaturaUrl = URL.createObjectURL(blob);
  mini.src = _rafagaMiniaturaUrl;
  mini.style.display = 'block';
}

/* "Subir imágenes": varias de la galería de una vez */
window.subirImagenesRafaga = function() {
  var input = document.getElementById('f-orden-fotos-rafaga-galeria');
  if (input) input.click();
};

function _cerrarCamaraRafaga() {
  if (_rafagaStream) {
    _rafagaStream.getTracks().forEach(function(t) { t.stop(); });
    _rafagaStream = null;
  }
  if (_rafagaWakeLock) {
    _rafagaWakeLock.release().catch(function() {});
    _rafagaWakeLock = null;
  }
  var video = document.getElementById('camara-rafaga-video');
  if (video) video.srcObject = null;
  if (_rafagaMiniaturaUrl) { URL.revokeObjectURL(_rafagaMiniaturaUrl); _rafagaMiniaturaUrl = null; }
  var overlay = document.getElementById('camara-rafaga-overlay');
  if (overlay) overlay.style.display = 'none';
}

/* Textos de la confirmación: { principal, detalle }. principal va
   grande en verde debajo de la tienda; detalle, chico y gris (vacío =
   no se muestra). tomadas = fotos de ESTA ráfaga (cada una es una
   orden); creadas = de esas, las que la cola ya creó en el servidor
   (las otras se crean en segundo plano, p. ej. sin señal). */
function _textoOrdenesRafaga(tomadas, creadas) {
  var principal = tomadas + (tomadas === 1 ? ' orden creada' : ' órdenes creadas');
  var faltan = tomadas - creadas;
  var detalle = faltan > 0
    ? (faltan === 1 ? '1 se termina' : faltan + ' se terminan') + ' de crear en segundo plano'
    : '';
  return { principal: principal, detalle: detalle };
}

/* Ventana de confirmación: se cierra sola a los 2 s o al tocarla.
   No espera a la cola: muestra lo que hay en este momento. */
function _mostrarFinRafaga(tienda, tomadas, creadas) {
  var anterior = document.getElementById('rafaga-fin-overlay');
  if (anterior) anterior.remove();

  var textos = _textoOrdenesRafaga(tomadas, creadas) || {};
  var overlay = document.createElement('div');
  overlay.id = 'rafaga-fin-overlay';
  overlay.className = 'rafaga-fin-overlay';
  overlay.setAttribute('role', 'status');
  overlay.innerHTML =
    '<div class="rafaga-fin-tarjeta">' +
      '<div class="rafaga-fin-check"><i class="ti ti-check"></i></div>' +
      '<div class="rafaga-fin-tienda"></div>' +
      '<div class="rafaga-fin-ordenes"></div>' +
      '<div class="rafaga-fin-detalle"></div>' +
    '</div>';
  /* textContent: el nombre de la tienda no se interpreta como HTML */
  overlay.querySelector('.rafaga-fin-tienda').textContent = tienda || '';
  overlay.querySelector('.rafaga-fin-ordenes').textContent = textos.principal || '';
  overlay.querySelector('.rafaga-fin-detalle').textContent = textos.detalle || '';

  var timer = null;
  function cerrar() {
    clearTimeout(timer);
    if (overlay.parentNode) overlay.remove();
  }
  overlay.addEventListener('click', cerrar);
  timer = setTimeout(cerrar, 2000);
  document.body.appendChild(overlay);
}

window.terminarRafaga = function() {
  var tomadas = _rafagaTomadas;
  /* Solo las de ESTA ráfaga (_rafagaIds se vacía al abrir la cámara) */
  var creadas = Object.keys(_rafagaIds).filter(function(id) { return _rafagaCreadas[id]; }).length;
  var tienda = _rafagaTienda;
  _cerrarCamaraRafaga();
  if (!tomadas) return;

  /* Vuelve directo a "Todos los pedidos" (no abre "Pendiente": se
     completan cuando se quiera, desde ese botón). La lista se repinta
     detrás de la confirmación; las órdenes que la cola todavía no creó
     aparecen solas con el refresco de 8 s. */
  renderPedidos();
  _mostrarFinRafaga(tienda, tomadas, creadas);
};

/* Imágenes elegidas para la ráfaga: varias de la galería ("Subir
   imágenes") o una de la cámara nativa (sin cámara en vivo). Cada
   una crea su orden igual que una foto capturada: se cuentan ya, se
   comprimen de a una (en el orden elegido) y entran a la cola, que
   crea las órdenes y sube las fotos en segundo plano. El visor sigue
   abierto: "Terminar" cuando ya no hay más que agregar. */
window.onFotoRafagaSeleccionada = async function(input) {
  var files = Array.prototype.slice.call(input.files || []);
  input.value = ''; /* permite volver a elegir las mismas */
  if (!files.length) return;

  var tienda = _rafagaTienda, sesion = _rafagaSesion, origen = _rafagaOrigen;
  _rafagaTomadas += files.length;
  _pintarContadorRafaga();

  var fallidas = 0;
  for (var i = 0; i < files.length; i++) {
    try {
      var blob = await comprimirImagenJPEG(files[i], _FOTO_MAX_ANCHO, _FOTO_CALIDAD);
      _mostrarMiniaturaRafaga(blob, sesion);
      await _encolarFotoDeRafaga(blob, _momentoFoto(), tienda, sesion, origen);
    } catch (err) {
      fallidas++;
      if (sesion === _rafagaSesion) _rafagaTomadas--;
    }
    _pintarContadorRafaga();
  }

  if (fallidas && typeof showNotif === 'function') {
    showNotif(fallidas === 1 ? 'Una imagen no se pudo usar (¿es una foto?).'
      : fallidas + ' imágenes no se pudieron usar (¿son fotos?).', 5000);
  }
};

window.guardarOrden = async function() {
  var fecha      = document.getElementById('f-orden-fecha').value;
  var tienda     = document.getElementById('f-orden-tienda').value;
  var dest       = document.getElementById('f-orden-dest').value.trim();
  var telef      = document.getElementById('f-orden-telef').value.trim();
  var direccion  = document.getElementById('f-orden-direccion').value.trim();
  var distrito   = document.getElementById('f-orden-distrito').value;
  var motorizado = document.getElementById('f-orden-motorizado').value;
  var tieneCondicion   = document.getElementById('f-orden-tiene-condicion').checked;
  var condicionEspecial = tieneCondicion ? document.getElementById('f-orden-condicion').value : '';
  var pagoVelox  = document.getElementById('f-orden-prepagado').checked ? 'pre-pagado' : 'post-pago';
  var pagoVeloxMetodo = pagoVelox === 'pre-pagado' ? document.getElementById('f-orden-prepagado-metodo').value : '';
  var hora       = document.getElementById('f-orden-hora').value;
  var delivery   = document.getElementById('f-orden-delivery').value;
  var pagoMoto   = document.getElementById('f-orden-pagomoto').value;
  var pagoMotoAdic = document.getElementById('f-orden-pagomotoadic').value;
  var cobrado    = document.getElementById('f-orden-cobrado').value;
  var metodoPago = document.getElementById('f-orden-metodo').value;
  var obs        = document.getElementById('f-orden-obs').value.trim();
  var errEl      = document.getElementById('orden-modal-error');

  /* En el flujo rápido (botón de cámara) solo se piden tienda,
     destinatario y teléfono: el distrito queda "SIN DEFINIR" y se
     completa después desde "Actualizar orden" */
  if (_modoOrdenRapida) {
    if (!tienda || !dest || !telef) {
      errEl.textContent = 'Tienda, destinatario y teléfono son obligatorios.';
      errEl.style.display = 'block';
      return;
    }
  } else if (!fecha || !tienda || !dest || !distrito) {
    errEl.textContent = 'Fecha, tienda, destinatario y distrito son obligatorios.';
    errEl.style.display = 'block';
    return;
  }

  var validaciones = [
    validarTexto(dest, { obligatorio: true, min: 2, max: 100, nombreCampo: 'El nombre del destinatario' }),
    _modoOrdenRapida ? validarTelefonoObligatorio(telef) : validarTelefono(telef),
    validarTexto(direccion, { min: 5, max: 200, nombreCampo: 'La dirección' }),
    validarTexto(obs, { max: 300, nombreCampo: 'Las observaciones' }),
  ];
  if (!ejecutarValidaciones(validaciones, errEl)) return;

  /* Prepago: con la foto del comprobante (sube a la cola al guardar) */
  if (pagoVelox === 'pre-pagado' && !tieneComprobantePrepago('comp-prepago-nueva')) {
    errEl.textContent = 'Para marcar el delivery como pre pagado, tomá o subí la foto del comprobante.';
    errEl.style.display = 'block';
    return;
  }

  try {
    var r = await fetch(API + '/ordenes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fecha:      fecha,
        tienda:     tienda,
        origen:     origenElegido('f-orden-origen'),
        dest:       dest,
        telefDest:  telef,
        direccion:  direccion,
        distrito:   distrito,
        motorizado: motorizado,
        condicionEspecial: condicionEspecial,
        pagoVelox:  pagoVelox,
        pagoVeloxMetodo: pagoVeloxMetodo,
        horaAsig:   hora || _horaActual(),
        delivery:   parseFloat(delivery) || 0,
        pagoMotoBase: parseFloat(pagoMoto) || 0,
        pagoMotoAdic: parseFloat(pagoMotoAdic) || 0,
        montoCobrado: parseFloat(cobrado) || 0,
        metodoPago: metodoPago,
        obs:        obs,
      }),
    });

    if (!r.ok) {
      var errData = await r.json();
      errEl.textContent = errData.error || 'Error al guardar la orden.';
      errEl.style.display = 'block';
      return;
    }

    var data = await r.json();

    /* La orden ya está creada: recién ahora existe el id que la subida
       necesita. La foto pasa a la cola (js/cola-fotos.js): queda
       guardada en el teléfono y sube en segundo plano, con reintentos
       si no hay señal. La orden no espera a la foto. */
    var avisoFoto = '';
    if (_fotoProductoBlob) {
      try {
        var enCola = await encolarFoto(data.id, 'foto_producto', _fotoProductoBlob, data.codigo);
        avisoFoto = enCola.persistente
          ? ' · la foto se sube en segundo plano'
          : ' · la foto no se pudo guardar en el teléfono: no cierres Velox hasta que suba';
      } catch (errFoto) {
        avisoFoto = ' · la orden se guardó, pero la foto no: ' + (errFoto.message || 'error al procesarla');
      }
    }

    if (pagoVelox === 'pre-pagado') avisoFoto += await encolarComprobantePrepago('comp-prepago-nueva', data.id, data.codigo);

    cerrarModalOrden();
    renderPedidos();
    if (typeof showNotif === 'function') showNotif('Orden #' + data.codigo + ' registrada' + avisoFoto, avisoFoto ? 5000 : 2500);

  } catch (err) {
    /* Sin respuesta del servidor. Lo normal es que la orden NO se haya
       creado, pero si la señal se cortó justo después del POST pudo
       haberse creado igual: por eso se pide revisar la lista antes de
       reintentar. El modal queda abierto con todo lo cargado, foto
       incluida. */
    errEl.textContent = 'Sin conexión con el servidor: no se pudo confirmar la orden. Lo que cargaste (y la foto) sigue acá. Cuando haya señal, revisa que no figure en la lista y vuelve a guardar.';
    errEl.style.display = 'block';
  }
};

/* ════════════════════════════════════════════
   INIT
════════════════════════════════════════════ */
window.initPedidos = async function() {
  await _cargarCatalogos();
  _filtroFecha = _hoy();
  var inp = document.getElementById('filtro-fecha-pedidos');
  if (inp) inp.value = _filtroFecha;
  _marcarBotonActivoPedidos('hoy');
  _initCombosOrden();
  _initFiltrosPedidosTabla();

  /* La ráfaga crea órdenes: solo admin / operador (el servidor lo
     exige igual en POST /ordenes/rafaga; esto es solo para no
     mostrar un botón que va a fallar) */
  var btnRafaga = document.getElementById('btn-rafaga-pedidos');
  if (btnRafaga && !_esGestorPedidos()) btnRafaga.style.display = 'none';
  /* Botón "Pendiente" (js/ordenes-pendientes.js) */
  if (typeof initBotonPendientes === 'function') initBotonPendientes();

  await renderPedidos();

  /* Repinta la tabla sola cada 8s, así los cambios de otros usuarios
     conectados aparecen sin que haga falta recargar (ver js/utils.js) */
  iniciarRefrescoAutomatico('tbody-pedidos', renderPedidos);
};

/* ── Filtros de las tablas: activos, o todos con "Mostrar inactivos" ──
   Las selecciones para crear/asignar usan CATALOGO_TIENDAS /
   CATALOGO_MOTORIZADOS (solo activos). Los filtros sirven para buscar
   historial, así que con la casilla marcada (idCasilla) también
   ofrecen los inactivos, marcados como tales. La usan Pedidos,
   Pendiente devolución y Devolución Tienda. */
function _casillaMarcada(idCasilla) {
  var c = document.getElementById(idCasilla);
  return !!(c && c.checked);
}

function opcionesFiltroTiendas(idCasilla) {
  var todas = _casillaMarcada(idCasilla);
  return CATALOGO_TIENDAS_TODAS
    .filter(function(t) { return todas || t.activa; })
    .map(function(t) { return { value: t.nombre, label: t.nombre + (t.activa ? '' : ' (inactiva)') }; });
}

function opcionesFiltroMotorizados(idCasilla) {
  var todos = _casillaMarcada(idCasilla);
  return CATALOGO_MOTORIZADOS_TODOS
    .filter(function(m) { return todos || m.activo; })
    .map(function(m) {
      return { value: m.nombre, label: m.nombre + (m.zona ? ' — ' + m.zona : '') + (m.activo ? '' : ' (inactivo)') };
    });
}

/* Comboboxes buscables de la barra de filtros de la tabla (no confundir
   con los del modal "Agregar orden" — ver _initCombosOrden) */
function _initFiltrosPedidosTabla() {
  initComboBuscable('f-filtro-tienda-pedidos', function() {
    return opcionesFiltroTiendas('chk-inactivos-pedidos');
  }, function() { filtrarTablaPedidos(); });

  initComboBuscable('f-filtro-motorizado-pedidos', function() {
    /* Más la marca "No salió" (no es un moto, ver D-047) */
    return [{ value: NOMBRE_ALMACEN_NO_SALIO, label: NOMBRE_ALMACEN_NO_SALIO }]
      .concat(opcionesFiltroMotorizados('chk-inactivos-pedidos'));
  }, function() { filtrarTablaPedidos(); });
}
