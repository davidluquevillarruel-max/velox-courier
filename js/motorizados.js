/* ============================================================
   motorizados.js — Conectado a la API REST
   ============================================================ */

var API = '/api';
var MOTORIZADOS = []; /* caché local */

var _motoEditId      = null;
var _motoElimId      = null;

/* Si la sesión es de un motorizado, solo debe ver su propio registro */
function _motorizadosVisibles() {
  var raw = localStorage.getItem('velox_usuario');
  if (!raw) return MOTORIZADOS;
  try {
    var sesion = JSON.parse(raw);
    if (sesion.rol === 'motorizado' && sesion.id_motorizado) {
      return MOTORIZADOS.filter(function(m){ return m.id == sesion.id_motorizado; });
    }
  } catch(e) {}
  return MOTORIZADOS;
}

/* Solo para la pantalla: el permiso real lo revisa el servidor */
function _esSesionAdmin() {
  var raw = localStorage.getItem('velox_usuario');
  if (!raw) return false;
  try { return JSON.parse(raw).rol === 'admin'; } catch(e) { return false; }
}

function _esSesionMotorizado() {
  var raw = localStorage.getItem('velox_usuario');
  if (!raw) return false;
  try { return JSON.parse(raw).rol === 'motorizado'; } catch(e) { return false; }
}

/* Orden de las listas del motorizado ("Mis entregas de hoy" y "Órdenes
   asignadas al motorizado" en Asignación; el historial ya viene así del
   servidor): día de reparto más reciente arriba y, dentro del día, la
   ÚLTIMA asignada arriba (asignada_en, hora de Lima 'YYYY-MM-DD
   HH:mm:ss', se compara como texto). Las que no tienen hora van al
   final del día; entre ellas, y en empate, la de id mayor primero. */
function _compararPorAsignacion(a, b) {
  var fa = a.fecha_reparto || '', fb = b.fecha_reparto || '';
  if (fa !== fb) return fa < fb ? 1 : -1;
  var ha = a.asignada_en || '', hb = b.asignada_en || '';
  if (ha !== hb) {
    if (!ha) return 1;
    if (!hb) return -1;
    return ha < hb ? 1 : -1;
  }
  return (Number(b.id) || 0) - (Number(a.id) || 0);
}

/* ════════════════════════════════════════════
   HELPERS
════════════════════════════════════════════ */
function _initiales(nombre) {
  var p = nombre.trim().split(' ');
  return (p[0][0] + (p[1] ? p[1][0] : '')).toUpperCase();
}

function _fechaDisplayM(yyyymmdd) {
  if (!yyyymmdd) return '—';
  var p = yyyymmdd.split('-');
  var meses = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  return p[2] + ' ' + meses[parseInt(p[1])-1] + ' ' + p[0];
}

/* Día de trabajo de una orden: su fecha de reparto (fecha_trabajo,
   la calcula GET /motorizados/:id/ordenes con ordenes.fecha_reparto),
   el mismo día que usan Pedidos y la Caja. o.fecha es la de creación,
   que no cambia. */
function _fechaTrabajoM(o) {
  return o.fecha_trabajo || o.fecha;
}

/* Celda "Fecha" del detalle: el día de trabajo y, si la orden se creó
   otro día, ese día en gris debajo (para ubicarla en Caja / Pedidos) */
function _celdaFechaTrabajoM(o) {
  var dia = _fechaTrabajoM(o);
  var html = _fechaDisplayM(dia);
  if (o.fecha && o.fecha !== dia) {
    html += '<div style="font-size:10px;color:var(--color-text-tertiary)">creada el ' + _fechaDisplayM(o.fecha) + '</div>';
  }
  return html;
}

/* ════════════════════════════════════════════
   CARGAR MOTORIZADOS DESDE LA API
════════════════════════════════════════════ */
async function _cargarMotorizados() {
  try {
    var r = await fetch(API + '/motorizados');
    MOTORIZADOS = await r.json();
  } catch (err) {
    console.error('Error cargando motorizados:', err);
    MOTORIZADOS = [];
  }
}

/* ════════════════════════════════════════════
   PLATA DEL MOTORIZADO — misma cuenta que Caja → Motorizados
   Cada orden de GET /motorizados/:id/ordenes trae o.caja, calculada en
   el servidor con calcularOrdenCaja() (server/caja-motor.js). Acá solo
   se suma y se pinta: no se decide qué cobra y qué no.
     en mano  = efectivo + Yape que pasaron por sus manos (entregado +
                contraentrega + efectivo/Yape moto). Ausente, Pago tienda,
                Pago Velox, Sin cobro y medio por definir: 0.
     pago     = su delivery (entregado / ausente / devolución)
     deuda    = en mano − pago: > 0 le debe a Velox, < 0 Velox le debe
════════════════════════════════════════════ */
var _MEDIO_PAGO_MOTO = {
  'yape-motorizado': 'Yape moto', 'efectivo-motorizado': 'Efectivo moto',
  'pago-tienda': 'Pago tienda', 'pago-empresa': 'Pago Velox',
};

/* Se suma en céntimos para no arrastrar errores de coma flotante */
function _totalesCajaMoto(ordenes) {
  var c = function(v) { return Math.round((parseFloat(v) || 0) * 100); };
  var t = { efectivo: 0, yape: 0, pago: 0, delivery: 0 };
  ordenes.forEach(function(o) {
    var k = o.caja || {};
    t.efectivo += c(k.en_mano_efectivo);
    t.yape     += c(k.en_mano_yape);
    t.pago     += c(k.pago_moto);
    t.delivery += c(k.delivery);
  });
  return {
    efectivo: t.efectivo / 100, yape: t.yape / 100,
    enMano: (t.efectivo + t.yape) / 100,
    pago: t.pago / 100, delivery: t.delivery / 100,
    deuda: (t.efectivo + t.yape - t.pago) / 100,
  };
}

/* Color y texto de la deuda, con el mismo sentido que la Caja de motos:
   verde = le debe a Velox, ámbar = Velox le debe */
function _colorDeudaMoto(v) {
  return v > 0 ? 'var(--color-green)' : v < 0 ? 'var(--color-amber-text)' : 'var(--color-text-secondary)';
}
function _textoDeudaMoto(v) {
  return v > 0 ? 'Debe a Velox: S/ ' + v.toFixed(2)
       : v < 0 ? 'Velox le debe: S/ ' + Math.abs(v).toFixed(2)
       : 'Saldo en cero';
}
function _deudaMotoHTML(v) {
  v = parseFloat(v) || 0;
  return '<span style="font-weight:700;color:' + _colorDeudaMoto(v) + ';white-space:nowrap">' +
    (v < 0 ? '− ' : '') + 'S/ ' + Math.abs(v).toFixed(2) + '</span>';
}

/* Medio de pago: cómo entró la plata. Explica por qué una orden suma o no */
function _medioPagoMotoHTML(o) {
  if (o.metodo_pago !== 'contraentrega') return '<span style="color:var(--color-text-tertiary)">Sin cobro</span>';
  if (o.medio_pago) return _MEDIO_PAGO_MOTO[o.medio_pago] || o.medio_pago;
  /* "Por definir" solo cuando falta de verdad (entregada en contraentrega
     sin medio, igual que la Caja); un ausente o un reprogramado no cobra */
  return (o.caja && o.caja.medio_por_definir)
    ? '<span style="color:var(--color-amber-text);font-weight:600">Por definir</span>'
    : '<span style="color:var(--color-text-tertiary)">—</span>';
}

/* Cobrado = lo que tuvo EN MANO, con su tag. Si el cliente pagó pero la
   plata no pasó por el moto (Pago tienda / Pago Velox), lo aclara abajo */
function _cobradoMotoHTML(o) {
  var k = o.caja || {};
  var cero = '<span style="color:var(--color-text-tertiary)">S/ 0.00</span>';
  if (k.en_mano > 0) {
    var yape = k.en_mano_yape > 0;
    return '<span style="font-weight:600;white-space:nowrap">S/ ' + k.en_mano.toFixed(2) + '</span> ' +
      '<span style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:8px;white-space:nowrap;' +
        (yape ? 'color:var(--color-purple-text);background:var(--color-purple-bg)">Yape'
              : 'color:var(--color-green-text);background:var(--color-green-bg)">Efectivo') + '</span>';
  }
  if (k.directo_velox > 0 || (o.estado === 'entregado' && o.medio_pago === 'pago-tienda' && o.metodo_pago === 'contraentrega')) {
    return cero + '<div style="font-size:10px;color:var(--color-text-tertiary);white-space:nowrap">no pasó por el moto</div>';
  }
  return cero;
}

/* ════════════════════════════════════════════
   RENDER — GRID DE TARJETAS
════════════════════════════════════════════ */
window.renderMotorizados = async function() {
  await _cargarMotorizados();
  var grid = document.getElementById('moto-grid-content');
  if (!grid) return;

  var esMoto = _esSesionMotorizado();
  var visibles = _motorizadosVisibles();

  /* Ocultar botón "Agregar motorizado" si el rol es motorizado */
  var btnAgregar = document.querySelector('[onclick="abrirModalMoto()"]');
  if (btnAgregar && esMoto) btnAgregar.style.display = 'none';

  /* "Una página por pregunta": esta página es "quiénes son" (alta,
     edición, accesos; el moto, "Mis entregas de hoy" y su tarjeta). La
     plata por día está en "Gestión / Motorizado" (js/gestion-motos.js),
     también para el moto (solo lo suyo): "Ver detalle" lleva allá. */
  var accionDetalle = 'abrirGestionMoto';

  grid.innerHTML = visibles.map(function(m) {
    var estadoBadge = m.activo
      ? '<span class="badge pendiente">Activo</span>'
      : '<span style="background:#F0F0F0;color:#777;padding:3px 9px;border-radius:20px;font-size:11px">Inactivo</span>';
    var accionesEdicion = esMoto ? '' :
        '<div style="display:flex;gap:4px">' +
          '<button class="btn btn-sm" onclick="editarMoto(' + m.id + ')"><i class="ti ti-pencil"></i></button>' +
          '<button class="btn btn-sm" onclick="confirmarEliminarMoto(' + m.id + ')" style="color:#A32D2D;border-color:#F09595"><i class="ti ti-trash"></i></button>' +
        '</div>';
    return '<div class="moto-card">' +
      '<div class="moto-head">' +
        '<div class="avatar ' + m.color_avatar + '">' + m.iniciales + '</div>' +
        '<div style="flex:1">' +
          '<div class="moto-name">' + m.nombre + '</div>' +
          '<div class="moto-phone"><i class="ti ti-phone" style="font-size:11px"></i> ' +
            (m.telefono || 'Sin teléfono') + (m.zona ? ' · ' + m.zona : '') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div style="font-size:12px;color:var(--color-text-secondary);margin-bottom:8px">' +
        'Ingreso: ' + (m.fecha_ingreso || '—') + ' &nbsp;·&nbsp; ' + estadoBadge +
      '</div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:6px">' +
        '<button class="btn btn-primary btn-sm" onclick="' + accionDetalle + '(' + m.id + ')">' +
          '<i class="ti ti-eye"></i> Ver detalle</button>' +
        accionesEdicion +
      '</div>' +
    '</div>';
  }).join('');
};

/* Fecha de hace n días (la usa "Mis entregas de hoy") */
function _fechaHaceDiasMoto(n) {
  var d = new Date();
  d.setDate(d.getDate() - n);
  var mm = ('0'+(d.getMonth()+1)).slice(-2);
  var dd = ('0'+d.getDate()).slice(-2);
  return d.getFullYear() + '-' + mm + '-' + dd;
}

function _kpiCard(label, valor, color, icon) {
  return '<div class="metric ' + color + '" style="padding:14px 16px">' +
    '<div class="metric-body"><div class="metric-label">' + label + '</div>' +
    '<div class="metric-val ' + color + '">' + valor + '</div></div>' +
    '<div class="metric-icon ' + color + '"><i class="ti ' + icon + '"></i></div>' +
  '</div>';
}

function _linkWhatsApp(telefono, nombreDest) {
  var limpio = telefono.replace(/[^0-9]/g, '');
  if (limpio.length === 9) limpio = '51' + limpio;

  var saludo = nombreDest && nombreDest.trim() && nombreDest.trim() !== '—'
    ? 'Buenas tardes ' + nombreDest.trim() + ', le saludamos de Velox, para comentarle que estamos llegando a su ubicación en 10 minutos.'
    : 'Buenas tardes, le saludamos de Velox, para comentarle que estamos llegando a su ubicación en 10 minutos.';

  return 'https://api.whatsapp.com/send?phone=' + limpio + '&text=' + encodeURIComponent(saludo);
}

function _botonWhatsApp(telefono, nombreDest, telefono2) {
  if (!telefono && !telefono2) {
    return '<span style="color:var(--color-text-tertiary);font-size:11px">Sin teléfono</span>';
  }

  var html = '<div style="display:flex;flex-direction:column;gap:4px">';

  if (telefono) {
    html += '<a href="' + _linkWhatsApp(telefono, nombreDest) + '" target="_blank" rel="noopener" ' +
      'style="display:inline-flex;align-items:center;gap:5px;background:#25D366;color:#fff;' +
      'padding:5px 12px;border-radius:var(--radius-md);font-size:12px;font-weight:600;text-decoration:none">' +
      '<i class="ti ti-brand-whatsapp"></i> WhatsApp</a>';
  }
  if (telefono2) {
    html += '<a href="' + _linkWhatsApp(telefono2, nombreDest) + '" target="_blank" rel="noopener" ' +
      'style="display:inline-flex;align-items:center;gap:5px;background:#25D366;color:#fff;' +
      'padding:5px 12px;border-radius:var(--radius-md);font-size:11px;font-weight:600;text-decoration:none;opacity:0.85">' +
      '<i class="ti ti-brand-whatsapp"></i> Adicional</a>';
  }

  html += '</div>';
  return html;
}

/* opciones.sinAcciones: sin la columna Actualizar / Reasignar (el
   motorizado en "Gestión / Motorizado": sus órdenes las trabaja en
   "Mis entregas de hoy") */
/* opciones.sinDelivery: sin la columna Delivery y con "Especial" sin el
   monto adicional (el motorizado no recibe lo que paga la tienda) */
function _renderTablaOrdenesDetalle(ordenes, opciones) {
  var sinAcciones = !!(opciones && opciones.sinAcciones);
  var sinDelivery = !!(opciones && opciones.sinDelivery);
  var badgeMap = {
    'entregado':    '<span class="badge entregado">Entregado</span>',
    'no-entregado': '<span class="badge no-entregado">No entregado</span>',
    'ausente':      '<span class="badge ausente">Ausente</span>',
    'reprogramado': '<span class="badge reprogramado">Reprogramado</span>',
    'cancelado':    '<span class="badge no-entregado">Cancelado</span>',
    'cambio':       '<span class="badge ausente">Cambio</span>',
    'devolucion':   '<span class="badge ausente">Devolución</span>',
    'recojo':       '<span class="badge pendiente">Recojo</span>',
    'en-proceso':   '<span class="badge pendiente">En proceso</span>',
  };
  var metodoLabel = {
    'yape':'Yape','plin':'Plin','pos':'POS',
    'efectivo':'Efectivo','pago-tienda':'Pago tienda','sin-cobro':'Sin cobro',
    'contraentrega':'Contraentrega'
  };

  /* La plata de cada fila sale de o.caja (motor de la Caja, en el
     servidor): Cobrado = en mano, Deuda moto = en mano − su pago */
  var cols = ['Código','Tienda','Destinatario','','Distrito','Estado','Método','Medio de pago']
    .concat(sinDelivery ? [] : ['Delivery'])
    .concat(['Cobrado','Pago moto','Deuda moto','Especial','Fecha']);
  if (!sinAcciones) cols.push('');

  return '<div class="tabla-moto-aviso"><i class="ti ti-arrows-horizontal"></i> Desliza la tabla a los lados para ver todas las columnas</div>' +
    '<div class="table-wrap tabla-moto-wrap"><table id="tabla-ordenes-moto-detalle"' + (sinAcciones ? ' class="sin-acciones"' : '') + ' style="width:100%;border-collapse:collapse;font-size:12px">' +
    '<thead><tr>' +
    cols.map(function(h){
      return '<th style="background:var(--color-bg-secondary);padding:9px 12px;text-align:left;' +
             'font-weight:600;font-size:11px;color:var(--color-text-secondary);' +
             'border-bottom:1px solid var(--color-border-tertiary);white-space:nowrap">' + h + '</th>';
    }).join('') +
    '</tr></thead><tbody>' +
    ordenes.map(function(o) {
      var k = o.caja || {};
      var cero = '<span style="color:var(--color-text-tertiary)">S/ 0.00</span>';
      var deliveryStr = k.cobrable ? 'S/ ' + (k.delivery || 0).toFixed(2) : cero;
      var pagoMotoStr = k.pago_moto ? 'S/ ' + k.pago_moto.toFixed(2) : cero;
      var deudaStr    = k.cobrable ? _deudaMotoHTML(k.saldo_moto) : cero;
      /* Pagada sola con el moto, con su día o pendiente (Caja →
         Motorizados), de solo lectura (js/caja.js) */
      var marcaPago = typeof pagoOrdenSoloLecturaHTML === 'function'
        ? pagoOrdenSoloLecturaHTML(k, k.saldo_moto, 'Pago al motorizado · #' + o.codigo) : '';
      if (marcaPago) deudaStr += '<div class="pago-orden-celda">' + marcaPago + '</div>';

      var especial = !o.producto_especial ? '—'
        : sinDelivery ? '<span style="color:var(--color-amber-text);font-weight:600">Sí</span>'
        : '<span style="color:var(--color-amber-text);font-weight:600">+S/ ' + parseFloat(o.monto_adicional||0).toFixed(2) + '</span>';

      /* data-visor-grupo: todas las fotos de la orden en un juego de flechas */
      /* data-fod-*: los filtros de la tabla del detalle (filtroOrdenesDetalleHTML, js/filters.js) */
      return '<tr data-visor-grupo data-fod-tienda="' + escHTML(o.tienda || '') + '" data-fod-distrito="' + escHTML(o.distrito || '') + '" ' +
          'data-fod-dest="' + escHTML(o.dest_nombre || '') + '" style="border-bottom:1px solid var(--color-border-tertiary)">' +
        '<td style="padding:8px 12px;white-space:nowrap"><strong>#' + o.codigo + '</strong>' + iconosFotosOrdenColumna(o, 'codigo') + _iconoEvidenciaPendiente(o) + '</td>' +
        '<td style="padding:8px 12px">' + o.tienda + '</td>' +
        '<td style="padding:8px 12px">' + (o.dest_nombre||'—') + '</td>' +
        '<td style="padding:8px 12px">' + _botonWhatsApp(o.dest_telefono, o.dest_nombre, o.dest_telefono_2) + '</td>' +
        '<td style="padding:8px 12px">' + o.distrito + '</td>' +
        '<td style="padding:8px 12px;white-space:nowrap">' + (badgeMap[o.estado]||o.estado) + iconosFotosOrdenColumna(o, 'estado') + '</td>' +
        '<td style="padding:8px 12px;font-size:11px">' + (metodoLabel[o.metodo_pago]||o.metodo_pago||'—') + '</td>' +
        '<td style="padding:8px 12px;font-size:11px;white-space:nowrap">' + _medioPagoMotoHTML(o) + '</td>' +
        (sinDelivery ? '' : '<td style="padding:8px 12px;font-weight:500">' + deliveryStr + '</td>') +
        '<td style="padding:8px 12px">' + _cobradoMotoHTML(o) + iconosFotosOrdenColumna(o, 'cobrado') + '</td>' +
        '<td style="padding:8px 12px;color:var(--color-amber-text);font-weight:600">' + pagoMotoStr + '</td>' +
        '<td style="padding:8px 12px">' + deudaStr + '</td>' +
        '<td style="padding:8px 12px">' + especial + '</td>' +
        '<td style="padding:8px 12px;font-size:11px;color:var(--color-text-secondary);white-space:nowrap">' + _celdaFechaTrabajoM(o) + '</td>' +
        (sinAcciones ? '' :
        '<td style="padding:8px 12px"><div style="display:flex;gap:4px;flex-wrap:wrap">' +
          '<button class="btn btn-sm" onclick="abrirActualizarEstadoOrden(' + o.id + ')"><i class="ti ti-refresh"></i> Actualizar</button>' +
          /* Pedir a otro moto que la tome, con aceptación (js/reasignaciones.js):
             solo en reparto; el moto, las suyas; un gestor, en nombre del moto */
          (typeof celdaReasignarPanelHTML === 'function' ? celdaReasignarPanelHTML(o) : '') +
        '</div></td>') +
      '</tr>';
    }).join('') +
    '</tbody></table></div>';
}

/* El viejo "Reasignar" directo de este panel (PATCH /asignar, con la
   ventana de pages/detalle-motorizado.html, que no estaba en esta
   página y por eso el botón no hacía nada) se reemplazó por el pedido
   con aceptación de js/reasignaciones.js. La oficina sigue pudiendo
   pasar una orden directo desde Asignación. */

/* ════════════════════════════════════════════
   DETALLE COMPLETO (página detalle-motorizado)
════════════════════════════════════════════ */
window.renderDetalleMoto = async function(motoId) {
  var container = document.getElementById('detalle-root');
  if (!container) return;

  if (!MOTORIZADOS.length) await _cargarMotorizados();
  var m = MOTORIZADOS.find(function(x){ return x.id == motoId; });

  if (!m) {
    container.innerHTML = '<div style="padding:40px;color:var(--color-text-secondary)">Motorizado no encontrado.</div>';
    return;
  }

  container.innerHTML = '<div style="padding:40px;text-align:center;color:var(--color-text-secondary)"><i class="ti ti-loader" style="font-size:32px"></i><br>Cargando órdenes...</div>';

  /* Cargar todas las órdenes del motorizado */
  var r = await fetch(API + '/motorizados/' + motoId + '/ordenes');
  var todasOrdenes = await r.json();

  /* Agrupar por día de trabajo (el día en que se le asignó; ver
     _fechaTrabajoM), no por el día en que se creó la orden */
  var mapaFecha = {};
  todasOrdenes.forEach(function(o) {
    var dia = _fechaTrabajoM(o);
    if (!mapaFecha[dia]) mapaFecha[dia] = [];
    mapaFecha[dia].push(o);
  });
  var fechas = Object.keys(mapaFecha).sort().reverse();

  var html =
    '<div class="detalle-header">' +
      '<div class="detalle-header-left">' +
        '<button class="btn-back" onclick="showPage(\'motorizados\')"><i class="ti ti-arrow-left"></i> Volver</button>' +
        '<div class="detalle-avatar ' + m.color_avatar + '">' + m.iniciales + '</div>' +
        '<div><div class="detalle-nombre">' + m.nombre + '</div>' +
          '<div class="detalle-meta">' +
            '<span><i class="ti ti-phone"></i> ' + (m.telefono||'Sin teléfono') + '</span>' +
            (m.zona ? '<span><i class="ti ti-map-pin"></i> ' + m.zona + '</span>' : '') +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';

  if (fechas.length === 0) {
    html += '<div style="padding:40px;text-align:center;color:var(--color-text-tertiary)">Sin órdenes registradas.</div>';
    container.innerHTML = html;
    return;
  }

  html += '<div class="dias-tabs">';
  fechas.forEach(function(fecha, i) {
    html += '<div class="dia-tab' + (i===0?' active':'') + '" data-dia="' + fecha + '" onclick="cambiarDiaMoto(' + i + ')">' + _fechaDisplayM(fecha) + '</div>';
  });
  html += '</div>';

  fechas.forEach(function(fecha, i) {
    var ords = mapaFecha[fecha];
    var entregados   = ords.filter(function(o){ return o.estado==='entregado'; }).length;
    var noEntregados = ords.filter(function(o){ return o.estado==='no-entregado'; }).length;
    var reprog       = ords.filter(function(o){ return o.estado==='reprogramado'; }).length;
    /* Plata del día: misma cuenta que Caja → Motorizados (o.caja) */
    var tDia = _totalesCajaMoto(ords);
    var pagoTotal = tDia.pago;
    var cobrado = tDia.enMano;
    var saldo = tDia.deuda;
    var saldoColor   = _colorDeudaMoto(saldo);

    html += '<div class="tabla-dia' + (i===0?' active':'') + '">';
    html += '<div class="resumen-dia">' +
      '<div class="resumen-item"><div class="resumen-label">Total</div><div class="resumen-val blue">' + ords.length + '</div></div>' +
      '<div class="resumen-item"><div class="resumen-label">Entregados</div><div class="resumen-val green">' + entregados + '</div></div>' +
      '<div class="resumen-item"><div class="resumen-label">No entregados</div><div class="resumen-val red">' + noEntregados + '</div></div>' +
      '<div class="resumen-item"><div class="resumen-label">Reprogramados</div><div class="resumen-val purple">' + reprog + '</div></div>' +
      '<div class="resumen-item"><div class="resumen-label">Pago motorizado</div><div class="resumen-val amber">S/ ' + pagoTotal.toFixed(2) + '</div></div>' +
    '</div>';

    var saldoMsgFull = saldo ? 'En resumen: ' + _textoDeudaMoto(saldo) : 'Saldo en cero';
    html += '<div style="background:var(--color-bg-secondary);border-radius:var(--radius-lg);padding:16px 20px;' +
      'margin-bottom:14px;border-left:5px solid ' + saldoColor + ';display:flex;align-items:center;gap:14px">' +
        '<div style="background:' + saldoColor + ';border-radius:50%;width:38px;height:38px;display:flex;align-items:center;justify-content:center;flex-shrink:0">' +
          '<i class="ti ti-calculator" style="color:#fff;font-size:17px"></i>' +
        '</div>' +
        '<div>' +
          '<div style="font-size:11px;color:var(--color-text-secondary);font-weight:500;margin-bottom:2px">RESUMEN DEL DÍA</div>' +
          '<div style="font-size:15px;font-weight:700;color:' + saldoColor + '">' + saldoMsgFull + '</div>' +
          '<div style="font-size:12px;color:var(--color-text-secondary);margin-top:2px">En mano: <strong>S/ ' + cobrado.toFixed(2) + '</strong> (efectivo S/ ' + tDia.efectivo.toFixed(2) +
            ' · Yape S/ ' + tDia.yape.toFixed(2) + ') &nbsp;·&nbsp; Su pago: <strong>S/ ' + pagoTotal.toFixed(2) + '</strong></div>' +
        '</div>' +
      '</div>';

    html += '<div class="card"><div class="card-head">' +
      '<span class="card-title">Órdenes del ' + _fechaDisplayM(fecha) + '</span>' +
      '<span style="font-size:12px;color:var(--color-text-secondary)">' + ords.length + ' registros</span>' +
    '</div>' + _renderTablaOrdenesDetalle(ords) + '</div>';
    html += '</div>';
  });

  container.innerHTML = html;
};

window.cambiarDiaMoto = function(idx) {
  document.querySelectorAll('.dia-tab').forEach(function(t){ t.classList.remove('active'); });
  document.querySelectorAll('.tabla-dia').forEach(function(t){ t.classList.remove('active'); });
  document.querySelectorAll('.dia-tab')[idx].classList.add('active');
  document.querySelectorAll('.tabla-dia')[idx].classList.add('active');
};

/* ════════════════════════════════════════════
   MODAL AGREGAR / EDITAR
════════════════════════════════════════════ */
/* Mientras no se escriba a mano en "Número Yape", copia el teléfono.
   Vive acá y no en pages/motorizados.html porque las páginas se
   inyectan con innerHTML y el navegador no ejecuta sus <script>. */
window.sincronizarYapeMoto = function() {
  var tel  = document.getElementById('f-moto-telefono');
  var yape = document.getElementById('f-moto-yape');
  if (tel && yape && !yape._editadoManual) yape.value = tel.value;
};

window.abrirModalMoto = function() {
  _motoEditId = null;
  document.getElementById('moto-modal-titulo').textContent = 'Agregar motorizado';
  document.getElementById('btn-guardar-moto').innerHTML = '<i class="ti ti-plus"></i> Agregar';
  ['f-moto-nombre','f-moto-telefono','f-moto-yape','f-moto-dni','f-moto-placa','f-moto-referencia'].forEach(function(id){
    var el = document.getElementById(id); if (el) el.value = '';
  });
  document.getElementById('f-moto-yape')._editadoManual = false;
  document.getElementById('f-moto-zona').value   = '';
  document.getElementById('f-moto-color').value  = 'av-blue';
  document.getElementById('f-moto-activo').value = 'true';
  document.getElementById('moto-modal-error').style.display   = 'none';
  document.getElementById('moto-modal-overlay').style.display = 'flex';
};

window.editarMoto = function(id) {
  var m = MOTORIZADOS.find(function(x){ return x.id == id; });
  if (!m) return;
  _motoEditId = id;
  document.getElementById('moto-modal-titulo').textContent = 'Editar motorizado';
  document.getElementById('btn-guardar-moto').innerHTML = '<i class="ti ti-check"></i> Guardar cambios';
  document.getElementById('f-moto-nombre').value     = m.nombre;
  document.getElementById('f-moto-telefono').value   = m.telefono || '';
  /* Si el Yape guardado es distinto del teléfono, se trata como
     editado a mano: cambiar el teléfono ya no lo pisa */
  var yapeEl = document.getElementById('f-moto-yape');
  yapeEl.value = m.yape || '';
  yapeEl._editadoManual = !!m.yape && m.yape !== (m.telefono || '');
  document.getElementById('f-moto-dni').value        = m.dni || '';
  document.getElementById('f-moto-placa').value      = m.placa || '';
  document.getElementById('f-moto-referencia').value = m.referencia || '';
  document.getElementById('f-moto-zona').value       = m.zona || '';
  document.getElementById('f-moto-color').value      = m.color_avatar || 'av-blue';
  document.getElementById('f-moto-activo').value     = m.activo ? 'true' : 'false';
  document.getElementById('moto-modal-error').style.display   = 'none';
  document.getElementById('moto-modal-overlay').style.display = 'flex';
};

window.cerrarModalMoto = function() {
  document.getElementById('moto-modal-overlay').style.display = 'none';
};

window.guardarMoto = async function() {
  var nombre     = document.getElementById('f-moto-nombre').value.trim();
  var telefono   = document.getElementById('f-moto-telefono').value.trim();
  /* Vacío = el servidor copia el teléfono (routes/motorizados.js) */
  var yape       = document.getElementById('f-moto-yape').value.trim();
  var zona       = document.getElementById('f-moto-zona').value;
  var color      = document.getElementById('f-moto-color').value;
  var activo     = document.getElementById('f-moto-activo').value === 'true';
  var dni        = document.getElementById('f-moto-dni').value.trim();
  var placa      = document.getElementById('f-moto-placa').value.trim();
  var referencia = document.getElementById('f-moto-referencia').value.trim();
  var errEl      = document.getElementById('moto-modal-error');

  var validaciones = [
    validarTexto(nombre, { obligatorio: true, min: 2, max: 100, nombreCampo: 'El nombre del motorizado' }),
    validarTelefonoObligatorio(telefono),
    /* Mismo formato que un teléfono, pero con su propio mensaje */
    (yape && !/^[0-9]{9}$/.test(yape))
      ? { ok: false, msg: 'El número Yape debe tener exactamente 9 dígitos.' }
      : { ok: true },
    validarDNI(dni, { obligatorio: true }),
    validarPlaca(placa),
    validarTexto(referencia, { max: 200, nombreCampo: 'La referencia' }),
  ];
  if (!ejecutarValidaciones(validaciones, errEl)) return;

  var body = { nombre, telefono, yape, zona, color, activo, dni, placa, referencia,
               iniciales: _initiales(nombre) };
  var url    = API + '/motorizados' + (_motoEditId ? '/' + _motoEditId : '');
  var method = _motoEditId ? 'PUT' : 'POST';

  try {
    var r = await fetch(url, { method, headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (!r.ok) { var e = await r.json(); errEl.textContent = e.error||'Error'; errEl.style.display='block'; return; }
    cerrarModalMoto();
    renderMotorizados();
    if (typeof showNotif === 'function') showNotif(_motoEditId ? 'Motorizado actualizado' : 'Motorizado agregado');
  } catch(err) { errEl.textContent = 'Error de conexión.'; errEl.style.display = 'block'; }
};

window.confirmarEliminarMoto = function(id) {
  var m = MOTORIZADOS.find(function(x){ return x.id == id; });
  if (!m) return;
  _motoElimId = id;
  document.getElementById('confirm-moto-nombre').textContent   = m.nombre;
  document.getElementById('moto-confirm-overlay').style.display = 'flex';
};

window.cerrarConfirmMoto = function() {
  document.getElementById('moto-confirm-overlay').style.display = 'none';
  _motoElimId = null;
};

window.ejecutarEliminarMoto = async function() {
  try {
    await fetch(API + '/motorizados/' + _motoElimId, { method: 'DELETE' });
    cerrarConfirmMoto();
    renderMotorizados();
    if (typeof showNotif === 'function') showNotif('Motorizado eliminado');
  } catch(err) { console.error(err); }
};

window.abrirEliminarMotoFisico = function() {
  var m = MOTORIZADOS.find(function(x){ return x.id == _motoElimId; });
  if (!m) return;
  var idGuardado = m.id, nombreGuardado = m.nombre;
  cerrarConfirmMoto();
  abrirConfirmarEliminacionFisica(nombreGuardado, API + '/motorizados/' + idGuardado + '/permanente', function() {
    renderMotorizados();
  });
};

window.initMotorizados = function() {
  /* "Mis entregas de hoy" arriba de todo (solo el rol motorizado; ver
     js/entregas-moto.js) */
  if (typeof initEntregasMoto === 'function') initEntregasMoto();

  renderMotorizados();
};

/* ════════════════════════════════════════════
   ACTUALIZAR ESTADO DE ORDEN (desde el detalle
   de motorizado). Esto hace PATCH directo en la
   tabla "ordenes" — el cambio se refleja en TODA
   la app (Pedidos, Caja, Evidencias, Clientes)
   porque todas leen de la misma BD en tiempo real.
════════════════════════════════════════════ */
var _ordenActualizarId = null;
var _ordenActualizarBloqueaEnProceso = false; /* true si hace falta confirmar la devolución primero */

/* Control de concurrencia optimista (ver velox_agregar_concurrencia.sql
   y server/routes/ordenes.js): versión de la orden tal como la
   cargamos. Se va actualizando con la que devuelve cada PATCH
   exitoso, para encadenar los guardados de una misma sesión del
   modal — ver _patchOrdenConVersion(). */
var _ordenActualizarVersion = null;
var _ordenActualizarObsOriginal = '';
/* Código visible de la orden abierta (ej. "C-1234"), para que el
   indicador de fotos diga de qué orden es cada evidencia en cola */
var _ordenActualizarCodigo = '';

/* Evidencia elegida en esta apertura del modal: JPEG comprimido en
   memoria (o null). No se sube al elegirla: al guardar la orden pasa a
   la cola de fotos (js/cola-fotos.js), que la sube con reintentos. */
var _medioPagoEvidenciaBlob = null;
/* true si la orden YA tenía una evidencia subida de una vez anterior —
   en ese caso no hace falta volver a tomar una para poder guardar */
var _medioPagoTeniaEvidenciaPrevia = false;
/* true si en la cola de ESTE teléfono ya hay una evidencia de esta
   orden esperando subir — tampoco hace falta volver a tomarla */
var _medioPagoEvidenciaEnCola = false;

/* Gate "Recibido" — solo motorizado, solo si la orden tiene condición
   especial (ver confirmarRecibidoCondicionEspecial) */
var _ordenActualizarRecibidoRequerido  = false;
var _ordenActualizarRecibidoConfirmado = false;

var _ordenActualizarEstadoOriginal = '';
/* ¿La orden ya era pre pagada al abrir el modal? El comprobante se exige
   solo al MARCAR el prepago (ver guardarActualizarEstadoOrden) */
var _ordenActualizarEraPrepago = false;

var _ESTADOS_ORDEN = [
  { value: 'entregado',    label: 'Entregado' },
  { value: 'no-entregado', label: 'No entregado' },
  { value: 'ausente',      label: 'Ausente' },
  { value: 'reprogramado', label: 'Reprogramado' },
  { value: 'cancelado',    label: 'Cancelado' },
  { value: 'devolucion',   label: 'Devolución' },
  { value: 'en-proceso',   label: 'En proceso' },
  { value: 'anulado',      label: 'Anulado' },   /* solo el admin, ver _renderModalActualizarOrden */
];

/* "Cambio"/"Recojo"/"Escoge talla" no son estados de progreso, son
   condiciones especiales aparte (columna condicion_especial) */
var _CONDICIONES_ESPECIALES = [
  { value: 'cambio',       label: 'Cambio' },
  { value: 'recojo',       label: 'Recojo' },
  { value: 'escoge-talla', label: 'Escoge talla' },
];

var _METODOS_PAGO = [
  { value: 'sin-cobro',     label: 'Sin cobro' },
  { value: 'contraentrega', label: 'Contraentrega' },
];

/* Medio de pago real (distinto de "Método de pago" de arriba):
   cómo se recibió la plata en la práctica. Selección única.
   "pago-tienda" y "pago-empresa" exigen evidencia fotográfica
   (ver server/r2.js y velox_agregar_medio_pago.sql). "pago-empresa"
   se muestra como "Pago Velox" — nombre distinto por dentro para no
   confundirlo con la columna pago_velox (prepago de la tienda en oficina). */
var _MEDIOS_PAGO = [
  { value: 'yape-motorizado',     label: 'Yape motorizado',     evidencia: false },
  { value: 'efectivo-motorizado', label: 'Efectivo motorizado', evidencia: false },
  { value: 'pago-tienda',         label: 'Pago tienda',         evidencia: true },
  { value: 'pago-empresa',        label: 'Pago Velox',          evidencia: true },
];

window.abrirActualizarEstadoOrden = async function(ordenId) {
  _ordenActualizarId = ordenId;

  var overlay = document.getElementById('orden-estado-modal-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'orden-estado-modal-overlay';
    overlay.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,0.35);z-index:1100;align-items:flex-start;justify-content:center;overflow-y:auto;padding:40px 0';
    document.body.appendChild(overlay);
  }

  overlay.innerHTML = '<div style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:24px;width:480px;max-width:95vw;text-align:center;color:var(--color-text-secondary)"><i class="ti ti-loader"></i> Cargando datos de la orden...</div>';
  overlay.style.display = 'flex';

  try {
    var [rOrden, rTiendas, rDistritos, rMotos] = await Promise.all([
      fetch(API + '/ordenes/' + ordenId),
      fetch(API + '/tiendas'),
      fetch(API + '/tarifas'),
      fetch(API + '/motorizados'),
    ]);
    var orden       = await rOrden.json();
    var tiendas     = await rTiendas.json();
    var distritos   = await rDistritos.json();
    var motorizados = await rMotos.json();

    _renderModalActualizarOrden(orden, tiendas, distritos, motorizados);
  } catch (err) {
    overlay.innerHTML = '<div style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:24px;width:380px;text-align:center;color:#A32D2D">Error al cargar la orden.</div>';
  }
};

/* Estados que hacen que el motorizado vuelva a la oficina con el
   producto en mano. Compartido con js/pedidos.js y
   js/pendiente-devolucion.js (para no repetir esta lista en 3 lados). */
var _ESTADOS_CON_DEVOLUCION = ['reprogramado', 'cancelado', 'no-entregado', 'ausente'];

/* Reprogramado/No entregado cambian de estado al confirmar (vuelven a
   "en-proceso"), así que pueden volver a calificar en un ciclo futuro.
   Ausente/Cancelado/condición especial NO cambian de estado al confirmar
   (a propósito: Ausente conserva el cobro, Cancelado y condición especial
   pasan a "Devolución Tienda") — ahí el "ya se atendió" no lo dice el
   estado, lo dice el contador: si ya se confirmó una vez, no vuelve a
   calificar acá (para Cancelado/condición especial, el siguiente paso es
   la página "Devolución Tienda", no volver a aparecer en esta lista). */
var _ESTADOS_UNA_SOLA_VEZ = ['ausente', 'cancelado'];

function _calificaDevolucion(estado, condicionEspecial, devuelto, noSalio) {
  if (estado === 'anulado') return false;
  /* "No salió" (D-047): ya está en el almacén, no hay nada que traer */
  if (noSalio) return false;
  var yaConfirmado = parseInt(devuelto) > 0;
  if (_ESTADOS_UNA_SOLA_VEZ.includes(estado) || condicionEspecial) {
    return !yaConfirmado;
  }
  return _ESTADOS_CON_DEVOLUCION.includes(estado);
}

function _renderModalActualizarOrden(orden, tiendas, distritos, motorizados) {
  var overlay = document.getElementById('orden-estado-modal-overlay');
  if (!overlay) return;

  var calificaDevolucion = _calificaDevolucion(orden.estado, orden.condicionEspecial, orden.devuelto, orden.no_salio);
  var vecesDevuelto = parseInt(orden.devuelto) || 0;
  _ordenActualizarBloqueaEnProceso = calificaDevolucion;
  _ordenActualizarVersion = orden.version || null;
  /* Observaciones tal como estaban al abrir: el servidor solo las
     reescribe si el gestor las cambió (ver obsOriginal en /completo) */
  _ordenActualizarObsOriginal = orden.observaciones || '';
  _ordenActualizarCodigo  = orden.codigo || '';

  /* Contador siempre visible, sin importar si la orden está calificando
     ahora mismo o no — es el historial de esta orden */
  var contadorDevueltoHTML =
    '<div style="font-size:11px;color:var(--color-text-tertiary)">' +
      'Veces que volvió a la oficina: <strong style="color:var(--color-text-secondary)">' + vecesDevuelto + '</strong>' +
    '</div>';

  var fotosOrden = Array.isArray(orden.fotos) ? orden.fotos : [];
  var fotosDevolucionHTML = _fotosDevolucionHTML(fotosOrden.filter(function(f) {
    return f.tipo === 'foto_devolucion' || f.tipo === 'foto_devolucion_tienda';
  }), orden.codigo);
  var seccionFotosOrden = _seccionFotosOrdenHTML(fotosOrden, orden.motivo_no_entrega, orden.codigo);

  var seccionDevuelto = '';
  if (calificaDevolucion) {
    seccionDevuelto =
      '<div style="background:var(--color-amber-bg);border-radius:var(--radius-md);padding:12px 14px">' +
        '<div style="font-size:13px;font-weight:600;color:var(--color-amber-text);margin-bottom:4px">' +
          '¿El motorizado ya devolvió el producto a la oficina?' +
        '</div>' +
        '<div style="font-size:11px;color:var(--color-text-secondary);margin-bottom:10px">' +
          (orden.estado === 'ausente'
            ? 'A esta orden ya se le cobró el viaje a la tienda: se va a crear una orden nueva para reintentar la entrega, con la fecha de la nueva salida.'
            : (orden.estado === 'cancelado' || orden.condicionEspecial)
            ? 'El producto no vuelve a salir a reparto: vuelve al almacén y, cuando lo reciban, queda para devolverlo a la tienda (ver la página "Devolución Tienda").'
            : 'La orden vuelve al almacén con la fecha de la nueva salida: cuando almacén la reciba y libere su salida, vuelve a Asignación.') +
        '</div>' +
        '<div style="display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap">' +
          '<button type="button" class="btn btn-primary btn-sm" ' + atributosOrdenVentana(orden) + ' ' +
                  'onclick="confirmarDevolucionOrden(' + orden.id + ', this)">' +
            '<i class="ti ti-package-import"></i> Confirmar devolución' +
          '</button>' +
          fotosDevolucionHTML +
        '</div>' +
      '</div>';
  } else if (vecesDevuelto > 0) {
    seccionDevuelto =
      '<div style="background:var(--color-green-bg);border-radius:var(--radius-md);padding:10px 14px">' +
        '<div style="font-size:13px;color:var(--color-green-text);display:flex;align-items:center;gap:8px">' +
          '<i class="ti ti-circle-check"></i> Producto devuelto a Velox — confirmado' +
        '</div>' +
        (fotosDevolucionHTML ? '<div style="margin-top:10px">' + fotosDevolucionHTML + '</div>' : '') +
      '</div>';
  }

  /* Foto del producto: el mismo ícono de cámara que el modal de nueva
     orden (pages/pedidos.html). Sin foto no se muestra nada. Al tocarlo
     se abre el visor (js/visor-imagen.js); la imagen se pide recién ahí. */
  var seccionFotoProducto = '';
  if (orden.foto_producto_url) {
    seccionFotoProducto =
      '<div style="display:flex;align-items:center;gap:12px;background:var(--color-bg-secondary);border-radius:var(--radius-md);padding:10px 12px;margin-bottom:12px">' +
        '<button type="button" id="btn-ver-foto-orden-update"' + atributosVisor(orden.foto_producto_url, 'Foto del producto · #' + orden.codigo) + ' title="Ver la foto del producto" ' +
                'style="position:relative;background:var(--color-bg-primary);border:1px solid var(--color-border-secondary);border-radius:var(--radius-md);width:46px;height:46px;flex-shrink:0;cursor:pointer;font-size:21px;color:var(--color-green)">' +
          '<i class="ti ti-camera"></i>' +
          '<span style="position:absolute;top:-5px;right:-5px;width:15px;height:15px;border-radius:50%;background:var(--color-green);border:2px solid var(--color-bg-secondary)"></span>' +
        '</button>' +
        '<div style="font-size:12px;font-weight:600;color:var(--color-text-secondary)">Foto del producto — toca la cámara para verla</div>' +
      '</div>';
  }

  overlay.innerHTML =
    '<div data-visor-grupo style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:24px;width:480px;max-width:95vw;box-shadow:0 8px 32px rgba(0,0,0,0.18);margin:auto">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">' +
        '<span style="font-size:15px;font-weight:500">Actualizar orden #' + orden.codigo + '</span>' +
        '<button onclick="cerrarActualizarEstadoOrden()" style="background:none;border:none;cursor:pointer;font-size:18px;color:var(--color-text-secondary)"><i class="ti ti-x"></i></button>' +
      '</div>' +
      /* Origen (dónde se recogió): lo cambia la oficina; el moto lo ve
         bloqueado (el servidor igual ignora lo que mande) */
      '<div style="margin-bottom:14px">' +
        '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Origen <span style="color:var(--color-text-tertiary)">(dónde se recogió)</span></label>' +
        origenBotonesHTML('f-orden-origen-update', orden.origen, _esSesionMotorizado()) +
      '</div>' +
      seccionFotoProducto +
      seccionFotosOrden +
      '<div style="display:flex;flex-direction:column;gap:14px">' +

        '<div>' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Tienda cliente</label>' +
          '<input id="f-orden-tienda-update" class="search-box" style="width:100%" placeholder="Escribe para buscar tienda..." value="' + (orden.tienda||'').replace(/"/g,'&quot;') + '" />' +
        '</div>' +

        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Nombre destinatario</label>' +
            '<input id="f-orden-dest-update" class="search-box" style="width:100%" maxlength="100" value="' + (orden.dest_nombre||'') + '" />' +
          '</div>' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Distrito</label>' +
            '<input id="f-orden-distrito-update" class="search-box" style="width:100%" placeholder="Escribe para buscar distrito..." value="' + (orden.distrito||'').replace(/"/g,'&quot;') + '" />' +
          '</div>' +
        '</div>' +

        '<div>' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Dirección de entrega</label>' +
          '<input id="f-orden-direccion-update" class="search-box" style="width:100%" maxlength="200" value="' + (orden.dest_direccion||'') + '" />' +
        '</div>' +

        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Teléfono</label>' +
            '<input id="f-orden-telefono-update" class="search-box" style="width:100%" placeholder="Ej: 987654321" maxlength="9" inputmode="numeric" ' +
              'oninput="this.value=this.value.replace(/[^0-9]/g,\'\')" value="' + (orden.dest_telefono||'') + '" />' +
          '</div>' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Teléfono adicional</label>' +
            '<input id="f-orden-telefono2-update" class="search-box" style="width:100%" placeholder="Si hay otro" maxlength="9" inputmode="numeric" ' +
              'oninput="this.value=this.value.replace(/[^0-9]/g,\'\')" value="' + (orden.dest_telefono_2||'') + '" />' +
          '</div>' +
        '</div>' +

        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Estado</label>' +
            '<select id="f-orden-estado-update" class="filter-select" style="width:100%">' +
              _ESTADOS_ORDEN.filter(function(e){
                return e.value !== 'anulado' || _esSesionAdmin() || orden.estado === 'anulado';
              }).map(function(e){
                return '<option value="' + e.value + '"' + (e.value===orden.estado?' selected':'') + '>' + e.label + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Método de pago</label>' +
            '<select id="f-orden-metodo-update" class="filter-select" style="width:100%" onchange="onMetodoPagoChangeUpdate()">' +
              _METODOS_PAGO.map(function(m){
                return '<option value="' + m.value + '"' + (m.value===(orden.metodo_pago||'sin-cobro')?' selected':'') + '>' + m.label + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
        '</div>' +

        '<div>' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">' +
            'Medio de pago <span style="font-weight:400;color:var(--color-text-tertiary)">(cómo se recibió la plata — distinto del "Método de pago" de arriba)</span>' +
          '</label>' +
          '<select id="f-orden-medio-pago-update" class="filter-select" style="width:100%" onchange="onMedioPagoChangeUpdate()">' +
            '<option value="">Sin definir</option>' +
            _MEDIOS_PAGO.map(function(mp){
              return '<option value="' + mp.value + '"' + (mp.value===orden.medio_pago?' selected':'') + '>' + mp.label + '</option>';
            }).join('') +
          '</select>' +
          '<div id="f-orden-evidencia-wrap-update" style="display:none;margin-top:8px;background:var(--color-amber-bg);border-radius:var(--radius-md);padding:10px 12px">' +
            '<div style="font-size:12px;color:var(--color-amber-text);font-weight:600;margin-bottom:6px">' +
              '<i class="ti ti-camera"></i> Este medio de pago requiere evidencia (foto)' +
            '</div>' +
            '<input id="f-orden-evidencia-update" type="file" accept="image/jpeg,image/png,image/webp" onchange="onSeleccionarEvidenciaUpdate(this)" style="font-size:12px" />' +
            '<div id="f-orden-evidencia-status-update" style="font-size:11px;color:var(--color-text-secondary);margin-top:6px"></div>' +
          '</div>' +
        '</div>' +

        '<div id="bloque-condicion-especial-update">' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:6px">Condiciones especiales</label>' +
          '<div style="display:flex;align-items:center;gap:10px">' +
            '<label class="toggle-switch">' +
              '<input type="checkbox" id="f-orden-tiene-condicion-update" onchange="onToggleCondicionUpdate()"' + (orden.condicionEspecial ? ' checked' : '') + ' />' +
              '<span class="toggle-slider"></span>' +
            '</label>' +
            '<select id="f-orden-condicion-update" class="filter-select" style="flex:1"' + (orden.condicionEspecial ? '' : ' disabled') + '>' +
              '<option value="">Ninguna</option>' +
              _CONDICIONES_ESPECIALES.map(function(c){
                return '<option value="' + c.value + '"' + (c.value===orden.condicionEspecial?' selected':'') + '>' + c.label + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
        '</div>' +

        /* Solo para motorizado, y solo si la orden ya tiene una condición
           especial (Cambio/Recojo/Escoge talla) — ver confirmarRecibidoCondicionEspecial() */
        '<div id="bloque-recibido-update" style="display:none;background:var(--color-amber-bg);border-radius:var(--radius-md);padding:12px 14px">' +
          '<div style="font-size:13px;font-weight:600;color:var(--color-amber-text);margin-bottom:4px">' +
            '<i class="ti ti-package-import"></i> Esta orden tiene una condición especial' +
          '</div>' +
          '<div style="font-size:11px;color:var(--color-text-secondary);margin-bottom:10px">' +
            'Antes de guardar, confirma que ya recibiste el producto de vuelta del cliente.' +
          '</div>' +
          '<button type="button" id="btn-recibido-update" class="btn btn-primary btn-sm" onclick="confirmarRecibidoCondicionEspecial()">' +
            '<i class="ti ti-check"></i> Recibido' +
          '</button>' +
          '<div id="f-orden-recibido-status-update" style="font-size:12px;color:var(--color-green-text);margin-top:8px;display:none">' +
            '<i class="ti ti-circle-check"></i> Confirmado' +
          '</div>' +
        '</div>' +

        '<div id="bloque-prepago-update">' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:6px">Pago del delivery en oficina</label>' +
          '<div style="display:flex;align-items:center;gap:10px">' +
            '<label class="toggle-switch">' +
              '<input type="checkbox" id="f-orden-prepagado-update" onchange="onTogglePrepagadoUpdate()"' + (orden.pago_velox === 'PAGADO' ? ' checked' : '') + ' />' +
              '<span class="toggle-slider"></span>' +
            '</label>' +
            '<span id="f-orden-prepagado-update-label" style="font-size:13px;font-weight:500">' +
              (orden.pago_velox === 'PAGADO' ? 'Pre pagado' : 'Post pago') +
            '</span>' +
            '<select id="f-orden-prepagado-metodo-update" class="filter-select" style="flex:1"' + (orden.pago_velox === 'PAGADO' ? '' : ' disabled') + '>' +
              '<option value="">¿Cómo?</option>' +
              '<option value="efectivo"' + (orden.pago_velox_metodo==='efectivo'?' selected':'') + '>Efectivo</option>' +
              '<option value="yape"' + (orden.pago_velox_metodo==='yape'?' selected':'') + '>Yape</option>' +
            '</select>' +
          '</div>' +
          comprobantePrepagoHTML('comp-prepago-update', _urlsComprobantePrepago(orden), orden.pago_velox === 'PAGADO') +
        '</div>' +

        contadorDevueltoHTML +
        seccionDevuelto +

        '<div style="font-size:12px;color:var(--color-text-secondary);font-weight:600;margin-top:4px">Montos (S/)</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Por cobrar</label>' +
            '<input id="f-orden-cobrado-update" type="number" step="0.01" min="0" class="search-box" style="width:100%;background:var(--color-green-bg)" value="' + (orden.monto_cobrado||0) + '" oninput="_recalcularValorProductoUpdate()" />' +
          '</div>' +
          '<div id="celda-producto-update">' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Valor producto <span style="font-weight:400;color:var(--color-text-tertiary)">(automático)</span></label>' +
            '<input id="f-orden-producto-update" type="number" step="0.01" min="0" class="search-box" style="width:100%;background:var(--color-bg-secondary)" value="' + (orden.monto_producto||0) + '" readonly />' +
          '</div>' +
        '</div>' +
        '<div id="fila-delivery-update" style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Delivery base</label>' +
            '<input id="f-orden-delivery-update" type="number" step="0.01" min="0" class="search-box" style="width:100%" value="' + (orden.delivery_base||0) + '" oninput="_recalcularValorProductoUpdate()" />' +
          '</div>' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Adicional</label>' +
            '<input id="f-orden-adicional-update" type="number" step="0.01" min="0" class="search-box" style="width:100%" value="' + (orden.monto_adicional||0) + '" oninput="_recalcularValorProductoUpdate()" />' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Pago moto base</label>' +
            '<input id="f-orden-pagomoto-update" type="number" step="0.01" min="0" class="search-box" style="width:100%" value="' + (orden.pago_moto_base||0) + '" />' +
          '</div>' +
          '<div>' +
            '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Pago moto adicional</label>' +
            '<input id="f-orden-pagomotoad-update" type="number" step="0.01" min="0" class="search-box" style="width:100%" value="' + (orden.pago_moto_adicional||0) + '" />' +
          '</div>' +
        '</div>' +

        '<div>' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Motorizado asignado <span style="font-weight:400;color:var(--color-text-tertiary)">(opcional)</span></label>' +
          '<input id="f-orden-motorizado-update" class="search-box" style="width:100%" placeholder="Escribe para buscar motorizado..." value="' + (orden.motorizado || (orden.no_salio ? NOMBRE_ALMACEN_NO_SALIO : '')).replace(/"/g,'&quot;') + '" />' +
        '</div>' +

        /* Día de reparto: el que manda en Pedidos, Motorizados y la Caja.
           Con motorizado, el que ya tiene; sin motorizado, hoy (es el
           día que tomaría al asignarla), salvo una cobrable sin moto: la suya
           (al reparar el moto no se mueve de día). Solo gestores (ver más abajo). */
        '<div id="bloque-fecha-reparto-update">' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Fecha de reparto <span style="font-weight:400;color:var(--color-text-tertiary)">(creada el ' + _fechaDisplayM(orden.fecha) + ')</span></label>' +
          '<input id="f-orden-fecha-reparto-update" type="date" class="search-box" style="width:100%" min="' + orden.fecha + '" value="' + ((orden.motorizado || ['entregado', 'ausente', 'devolucion'].indexOf(orden.estado) !== -1) ? (orden.fecha_reparto || orden.fecha) : _hoy()) + '" />' +
        '</div>' +

        '<div>' +
          '<label style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">Observaciones</label>' +
          _campoObservacionesUpdate(orden.observaciones) +
        '</div>' +

        '<div id="orden-estado-error" style="display:none;color:#A32D2D;font-size:12px;padding:8px 12px;background:#FCEBEB;border-radius:var(--radius-md)"></div>' +

        /* Conflicto de edición simultánea — ver _patchOrdenConVersion()
           y guardarActualizarEstadoOrden(). Nada de lo que estaba en
           este formulario se llegó a guardar cuando esto aparece. */
        '<div id="orden-conflicto-update" style="display:none;background:var(--color-amber-bg);border-radius:var(--radius-md);padding:12px 14px">' +
          '<div style="font-size:13px;font-weight:600;color:var(--color-amber-text);margin-bottom:6px">' +
            '<i class="ti ti-alert-triangle"></i> Esta orden cambió mientras la editabas' +
          '</div>' +
          '<div style="font-size:11px;color:var(--color-text-secondary);margin-bottom:10px">' +
            'Otro usuario guardó cambios en esta misma orden hace un momento. Para no pisar lo suyo, nada de lo que escribiste acá se guardó todavía.' +
          '</div>' +
          '<button type="button" class="btn btn-primary btn-sm" onclick="recargarOrdenPorConflicto()">' +
            '<i class="ti ti-refresh"></i> Ver los datos actuales' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:20px">' +
        '<button class="btn btn-sm" onclick="cerrarActualizarEstadoOrden()">Cancelar</button>' +
        '<button class="btn btn-primary btn-sm" id="btn-guardar-orden-update" onclick="guardarActualizarEstadoOrden()"><i class="ti ti-check"></i> Guardar</button>' +
      '</div>' +
    '</div>';

  /* El modal se reconstruye entero cada vez que se abre, así que los
     comboboxes se inician de nuevo en cada apertura (ver js/combobox.js) */
  _distritosCatalogoUpdate = distritos;

  /* Solo tiendas activas, más la que la orden ya tiene aunque se haya
     desactivado (así una orden vieja se puede seguir guardando; el
     servidor solo rechaza pasarla a otra tienda inactiva) */
  initComboBuscable('f-orden-tienda-update', function() {
    return tiendas.filter(function(t) { return t.activa || t.nombre === orden.tienda; })
      .map(function(t) { return { value: t.nombre, label: t.nombre + (t.activa ? '' : ' (inactiva)') }; });
  });

  /* Solo motos activos, más el que la orden ya tiene aunque esté dado de
     baja (si no, el combo lo borra al tocar el campo y la orden quedaba
     sin moto). Una cobrable SIN moto los lista a todos: el que hizo el
     viaje puede estar inactivo hoy (el servidor lo acepta para reparar) */
  var _reparaSinMoto = !orden.motorizado && ['entregado', 'ausente', 'devolucion'].indexOf(orden.estado) !== -1;
  /* Primera opción: "ALMACÉN · No salió" (D-047), no es un moto */
  initComboBuscable('f-orden-motorizado-update', function() {
    return [{ value: NOMBRE_ALMACEN_NO_SALIO, label: NOMBRE_ALMACEN_NO_SALIO }].concat(
      motorizados.filter(function(m){ return m.activo || m.nombre === orden.motorizado || _reparaSinMoto; }).map(function(m) {
        return { value: m.nombre, label: m.nombre + (m.zona ? ' — ' + m.zona : '') + (m.activo ? '' : ' (inactivo)') };
      }));
  });

  initComboBuscable('f-orden-distrito-update', function() {
    /* Solo distritos activos: el comodín "SIN DEFINIR" del flujo rápido
       no debe poder elegirse a mano */
    return distritos.filter(function(d){ return d.activo; })
      .map(function(d) { return { value: d.distrito, label: d.distrito }; });
  }, function(valor) { onDistritoChangeUpdate(valor); });

  /* Recalcula de una por si el valor guardado había quedado desactualizado,
     y bloquea "Cobrado" si el método ya venía en "Sin cobro" */
  onMetodoPagoChangeUpdate();

  /* Evidencia: se resetea en cada apertura del modal — si la orden ya
     tenía una foto subida de antes, se avisa pero no hace falta volver
     a tomarla (ver PATCH /medio-pago en el servidor) */
  _medioPagoEvidenciaBlob = null;
  _medioPagoEvidenciaEnCola = false;
  _medioPagoTeniaEvidenciaPrevia = !!orden.evidencia_url;
  onMedioPagoChangeUpdate();
  var statusEvidencia = document.getElementById('f-orden-evidencia-status-update');
  if (statusEvidencia && orden.evidencia_url) {
    statusEvidencia.innerHTML = '<i class="ti ti-circle-check" style="color:var(--color-green)"></i> Ya tiene evidencia subida — ' +
      '<a href="' + _escFoto(orden.evidencia_url) + '"' + atributosVisor(orden.evidencia_url, 'Foto del pago · #' + orden.codigo) + '>ver foto</a>. Elige otro archivo solo si quieres reemplazarla.';
  } else if (statusEvidencia && orden.evidencia_pendiente) {
    /* Se guardó el medio de pago pero la foto todavía no llegó al
       servidor (sigue en la cola de algún teléfono) */
    statusEvidencia.innerHTML = '<i class="ti ti-clock" style="color:var(--color-amber)"></i> Evidencia pendiente de subir.';
  }
  _revisarEvidenciaEnCola(orden.id);
  _ordenActualizarEraPrepago = orden.pago_velox === 'PAGADO';
  pintarComprobantePrepago('comp-prepago-update');
  revisarComprobantePrepagoEnCola('comp-prepago-update', orden.id);

  /* Orden anulada: solo el admin la cambia a otro estado */
  _ordenActualizarEstadoOriginal = orden.estado;
  if (orden.estado === 'anulado') {
    var conflicto = document.getElementById('orden-conflicto-update');
    if (conflicto) {
      conflicto.insertAdjacentHTML('beforebegin',
        '<div style="background:var(--color-bg-secondary);border-radius:var(--radius-md);padding:12px 14px;font-size:12px;color:var(--color-text-secondary)">' +
          '<strong style="color:var(--color-text-primary)"><i class="ti ti-ban"></i> Orden anulada.</strong> Cuenta cero en todas las cajas. ' +
          (_esSesionAdmin()
            ? 'Para volver atrás, elige otro estado y guarda.'
            : 'Solo un administrador puede cambiarla.') +
        '</div>');
    }
    if (!_esSesionAdmin()) {
      var btnGuardar = document.getElementById('btn-guardar-orden-update');
      if (btnGuardar) btnGuardar.disabled = true;
    }
  }

  /* Un motorizado ve estos campos, pero no los puede tocar — quedan
     en gris. La protección REAL está en el servidor (/completo y
     /estado ignoran estos valores si vienen de un motorizado, y
     /asignar directamente no se llama — ver guardarActualizarEstadoOrden);
     esto es solo para que no puedan ni intentarlo desde la pantalla. */
  _ordenActualizarRecibidoRequerido  = false;
  _ordenActualizarRecibidoConfirmado = false;

  if (_esSesionMotorizado()) {
    ['f-orden-metodo-update', 'f-orden-cobrado-update', 'f-orden-adicional-update',
     'f-orden-pagomotoad-update', 'f-orden-motorizado-update',
     'f-orden-delivery-update', 'f-orden-pagomoto-update',
     'f-orden-tiene-condicion-update', 'f-orden-condicion-update'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.disabled = true;
    });

    /* Lo que paga la tienda (delivery, adicional) y el valor del producto
       no le llegan del servidor (recortar-por-rol.js): se esconden, no se
       muestran en 0. Los campos quedan en la página (vacíos) porque el
       guardado los lee; el servidor ignora los montos del motorizado. */
    ['celda-producto-update', 'fila-delivery-update'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    /* No debe ver "Pago del delivery en oficina" — se oculta entero,
       no solo se bloquea (a diferencia de los campos de arriba) */
    var bloquePrepago = document.getElementById('bloque-prepago-update');
    if (bloquePrepago) bloquePrepago.style.display = 'none';
    var bloqueFechaReparto = document.getElementById('bloque-fecha-reparto-update');
    if (bloqueFechaReparto) bloqueFechaReparto.style.display = 'none';

    /* Si la orden ya tiene una condición especial, no puede guardar
       nada de esta orden sin antes confirmar "Recibido". Si ya tomó la
       foto del cambio en su vista de entregas (js/entregas-moto.js),
       esa foto es la constancia y no hace falta. */
    var tieneFotoCambio = fotosOrden.some(function(f) { return f.tipo === 'foto_cambio'; });
    if (orden.condicionEspecial && !tieneFotoCambio) {
      _ordenActualizarRecibidoRequerido = true;
      var bloqueRecibido = document.getElementById('bloque-recibido-update');
      if (bloqueRecibido) bloqueRecibido.style.display = 'block';
      var btnGuardar = document.getElementById('btn-guardar-orden-update');
      if (btnGuardar) btnGuardar.disabled = true;
    }
  }
}

/* El motorizado confirma que ya tiene en mano el producto que el
   cliente le devolvió/entregó (condición especial: Cambio/Recojo/
   Escoge talla) — recién ahí se habilita "Guardar". Es un chequeo
   de esta sesión del modal, se vuelve a pedir cada vez que se abre. */
window.confirmarRecibidoCondicionEspecial = function() {
  _ordenActualizarRecibidoConfirmado = true;

  var btn = document.getElementById('btn-recibido-update');
  if (btn) { btn.disabled = true; btn.style.display = 'none'; }
  var status = document.getElementById('f-orden-recibido-status-update');
  if (status) status.style.display = 'block';

  var btnGuardar = document.getElementById('btn-guardar-orden-update');
  if (btnGuardar) btnGuardar.disabled = false;
};

/* "Sin cobro" bloquea y limpia "Cobrado" — no tiene sentido que el
   motorizado reporte un monto cobrado si el método dice que no cobró
   nada (sería un error de gestión, ver el pedido del usuario). */
window.onMetodoPagoChangeUpdate = function() {
  var sel   = document.getElementById('f-orden-metodo-update');
  var fCobr = document.getElementById('f-orden-cobrado-update');
  if (!sel || !fCobr) return;
  var esSinCobro = sel.value === 'sin-cobro';
  fCobr.disabled = esSinCobro;
  if (esSinCobro) fCobr.value = '0';
  _recalcularValorProductoUpdate();
};

/* Muestra el bloque de "adjuntar evidencia" solo cuando el medio de
   pago elegido la exige (pago-tienda / pago-empresa — ver _MEDIOS_PAGO) */
window.onMedioPagoChangeUpdate = function() {
  var sel  = document.getElementById('f-orden-medio-pago-update');
  var wrap = document.getElementById('f-orden-evidencia-wrap-update');
  if (!sel || !wrap) return;
  var medio = _MEDIOS_PAGO.find(function(m) { return m.value === sel.value; });
  wrap.style.display = (medio && medio.evidencia) ? 'block' : 'none';
};

/* Comprime la foto en el navegador antes de subirla (ver DECISIONES.md
   D-003: ~1280px de ancho, calidad 0.7 — sin esto, cualquier proveedor
   de almacenamiento sale caro con el volumen de fotos del negocio). */
function _comprimirImagenEvidencia(file) {
  /* La compresión vive en js/utils.js (comprimirImagenJPEG), compartida
     con la foto del producto de js/pedidos.js */
  return comprimirImagenJPEG(file, 1280, 0.7);
}

/* Al elegir un archivo: solo comprime y lo deja en memoria. No usa la
   red: la subida la hace la cola de fotos recién cuando la orden se
   guardó bien (ver guardarActualizarEstadoOrden), así funciona aunque
   en este momento no haya señal. */
window.onSeleccionarEvidenciaUpdate = async function(inputEl) {
  var statusEl = document.getElementById('f-orden-evidencia-status-update');
  var file = inputEl.files && inputEl.files[0];
  if (!file || !_ordenActualizarId) return;

  _medioPagoEvidenciaBlob = null;
  if (statusEl) statusEl.innerHTML = '<i class="ti ti-loader"></i> Procesando la foto...';

  try {
    _medioPagoEvidenciaBlob = await _comprimirImagenEvidencia(file);
    if (statusEl) statusEl.innerHTML = '<i class="ti ti-circle-check" style="color:var(--color-green)"></i> Foto lista — se sube en segundo plano al guardar';
  } catch (err) {
    if (statusEl) statusEl.innerHTML = '<span style="color:#A32D2D">' + (err.message || 'No se pudo procesar la foto') + '</span>';
    inputEl.value = '';
  }
};

/* ¿Ya hay una evidencia de esta orden en la cola de ESTE teléfono? Si
   la hay, no se vuelve a pedir la foto para guardar y se avisa. */
async function _revisarEvidenciaEnCola(ordenId) {
  if (typeof obtenerColaFotos !== 'function') return;
  try {
    var cola = await obtenerColaFotos();
    var enCola = cola.some(function(it) {
      return it.ordenId === parseInt(ordenId, 10) && it.tipo === 'evidencia_medio_pago' && it.estado === 'pendiente';
    });
    /* El modal pudo cerrarse o cambiar de orden mientras se leía la cola */
    if (!enCola || _ordenActualizarId != ordenId) return;

    _medioPagoEvidenciaEnCola = true;
    var statusEl = document.getElementById('f-orden-evidencia-status-update');
    if (statusEl && !_medioPagoTeniaEvidenciaPrevia && !_medioPagoEvidenciaBlob) {
      statusEl.innerHTML = '<i class="ti ti-cloud-upload" style="color:var(--color-amber)"></i> La evidencia está en la cola de este teléfono: se sube sola cuando haya señal.';
    }
  } catch (err) {
    console.error('Evidencia en cola:', err);
  }
}

/* Valor producto = lo que se cobró de más sobre el delivery (con su
   adicional) — es lo que se le debe devolver a la tienda. Se recalcula
   solo, no se escribe a mano (ver D-005 y el pedido del usuario). */
window._recalcularValorProductoUpdate = function() {
  var fDeliv = document.getElementById('f-orden-delivery-update');
  var fAdic  = document.getElementById('f-orden-adicional-update');
  var fCobr  = document.getElementById('f-orden-cobrado-update');
  var fProd  = document.getElementById('f-orden-producto-update');
  if (!fDeliv || !fAdic || !fCobr || !fProd) return;

  var delivery  = parseFloat(fDeliv.value) || 0;
  var adicional = parseFloat(fAdic.value)  || 0;
  var cobrado   = parseFloat(fCobr.value)  || 0;
  var producto  = cobrado - (delivery + adicional);

  fProd.value = (producto > 0 ? producto : 0).toFixed(2);
};

/* Habilita el select de condición especial solo si el interruptor está prendido */
window.onToggleCondicionUpdate = function() {
  var chk = document.getElementById('f-orden-tiene-condicion-update');
  var sel = document.getElementById('f-orden-condicion-update');
  if (!chk || !sel) return;
  sel.disabled = !chk.checked;
  if (!chk.checked) sel.value = '';
};

/* Actualiza la etiqueta "Post pago" / "Pre pagado" y habilita el
   select de Efectivo/Yape solo si el interruptor está prendido */
window.onTogglePrepagadoUpdate = function() {
  var chk = document.getElementById('f-orden-prepagado-update');
  var lbl = document.getElementById('f-orden-prepagado-update-label');
  var sel = document.getElementById('f-orden-prepagado-metodo-update');
  if (!chk || !lbl) return;
  lbl.textContent = chk.checked ? 'Pre pagado' : 'Post pago';
  if (sel) {
    sel.disabled = !chk.checked;
    if (!chk.checked) sel.value = '';
  }
  mostrarComprobantePrepago('comp-prepago-update', chk.checked);
};

/* Comprobantes del prepago que la orden ya tiene (orden.fotos de GET /:id) */
function _urlsComprobantePrepago(orden) {
  return (orden.fotos || []).filter(function(f) { return f.tipo === 'comprobante_prepago' && f.url; })
    .map(function(f) { return f.url; });
}

/* ── Fotos de la orden en "Actualizar orden" ──
   Vienen de GET /ordenes/:id (orden.fotos, ya filtradas por rol). Cada
   foto es un botón; la imagen se pide recién al tocarlo, para no gastar
   datos al abrir el modal. Se abren en el visor (js/visor-imagen.js),
   con flechas entre todas las fotos del modal (data-visor-grupo). */
var _MAX_FOTOS_DEVOLUCION = 5;

/* Observaciones en "Actualizar orden". Gestor: edita el texto completo.
   Motorizado: lo que ya está, de solo lectura, y abajo un campo para
   AGREGAR (se suma al guardar, firmado: " // ALEX 14/11 15:20: …").
   El servidor (/completo) ignora el texto completo si viene de un moto. */
function _campoObservacionesUpdate(texto) {
  if (!_esSesionMotorizado()) {
    return '<textarea id="f-orden-obs-update" class="search-box" rows="2" maxlength="4000" ' +
      'style="width:100%;resize:vertical;font-family:inherit;padding:8px 12px;line-height:1.4">' + _escFoto(texto) + '</textarea>';
  }
  return (texto
      ? '<div style="background:var(--color-bg-secondary);border-radius:var(--radius-md);padding:8px 10px;font-size:13px;' +
          'white-space:pre-wrap;overflow-wrap:anywhere;margin-bottom:6px">' + _escFoto(texto) + '</div>'
      : '<div style="font-size:12px;color:var(--color-text-secondary);margin-bottom:6px">Sin observaciones.</div>') +
    '<input id="f-orden-obs-agregar-update" class="search-box" style="width:100%" maxlength="300" ' +
      'placeholder="Agregar observación (se suma al guardar)" />';
}

function _escFoto(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/* Botón de una foto: cámara + etiqueta, y la fecha en el title.
   titulo = "Foto de entrega"; en el visor, + " · #C-1412" */
function _botonFotoOrden(f, etiqueta, titulo, codigo) {
  var cuando = f.subido_en ? f.subido_en.slice(8, 10) + '/' + f.subido_en.slice(5, 7) + ' ' + f.subido_en.slice(11, 16) : '';
  return '<button type="button" class="btn btn-sm"' + atributosVisor(f.url, titulo + (codigo ? ' · #' + codigo : '')) + ' ' +
           'title="' + _escFoto(titulo + (cuando ? ' — ' + cuando : '')) + '" ' +
           'style="padding:4px 8px;font-size:12px;background:var(--color-bg-primary)">' +
           '<i class="ti ti-camera"></i> ' + _escFoto(etiqueta) +
         '</button>';
}

/* Devolución: una por cada vez que el producto volvió a la oficina
   (hasta MAX_FOTOS_DEVOLUCION en el servidor) y la de la entrega a la
   tienda. Va en la zona amarilla / verde de la devolución. */
function _fotosDevolucionHTML(fotos, codigo) {
  if (!Array.isArray(fotos) || !fotos.length) return '';

  var vueltas = 0;
  var botones = fotos.map(function(f) {
    var esTienda = f.tipo === 'foto_devolucion_tienda';
    var etiqueta = esTienda ? 'Tienda' : String(++vueltas);
    return _botonFotoOrden(f, etiqueta, esTienda ? 'Foto de la entrega a la tienda' : 'Foto de la devolución ' + etiqueta, codigo);
  }).join('');

  return '<div data-fotos-seccion style="flex:1;min-width:160px">' +
      '<div style="font-size:11px;color:var(--color-text-secondary);margin-bottom:4px">' +
        'Fotos de devolución (' + vueltas + '/' + _MAX_FOTOS_DEVOLUCION + ')' +
      '</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap">' + botones + '</div>' +
    '</div>';
}

/* TODAS las fotos de la orden (ordenes_fotos, por tipo), en el orden
   del flujo: producto → lo que toma el motorizado al cerrarla
   (js/entregas-moto.js) → devoluciones de la oficina. Un grupo por tipo,
   solo si ese tipo tiene fotos. Un tipo que no esté en esta lista sale
   igual, en "Otras", para que ninguna foto quede escondida. Las que este
   rol no puede ver ya no vienen del servidor (GET /ordenes/:id). */
/* titulo = el del visor (js/visor-imagen.js), + " · #C-1412" */
/* columna = dónde va su ícono en las tablas de órdenes de Clientes /
   Tiendas y Gestión / Motorizado (iconosFotosOrdenColumna, abajo):
   'codigo', 'estado' o 'cobrado'. Un tipo sin columna va en el Código. */
var _GRUPOS_FOTOS_ORDEN = [
  { tipo: 'foto_producto',          label: 'Producto',          titulo: 'Foto del producto',              columna: 'codigo' },
  { tipo: 'foto_entrega',           label: 'Entrega',           titulo: 'Foto de entrega',                columna: 'estado' },
  { tipo: 'foto_cambio',            label: 'Cambio',            titulo: 'Foto del cambio',                columna: 'estado' },
  { tipo: 'evidencia_medio_pago',   label: 'Pago',              titulo: 'Foto del pago',                  columna: 'cobrado' },
  { tipo: 'foto_reprogramado',      label: 'Reprogramado',      titulo: 'Foto de reprogramado',           columna: 'estado' },
  { tipo: 'foto_ausente',           label: 'Ausente',           titulo: 'Foto de ausente',                columna: 'estado' },
  { tipo: 'foto_cancelado',         label: 'Cancelado',         titulo: 'Foto de cancelado',              columna: 'estado' },
  { tipo: 'foto_no_entregado',      label: 'No entregado',      titulo: 'Foto de no entregado',           columna: 'estado' },
  { tipo: 'foto_devolucion',        label: 'Devolución',        titulo: 'Foto de devolución',             columna: 'estado' },
  { tipo: 'foto_devolucion_tienda', label: 'Devolución tienda', titulo: 'Foto de la entrega a la tienda', columna: 'estado' },
  { tipo: 'comprobante_prepago',     label: 'Comprobante prepago', titulo: 'Comprobante del prepago',        columna: 'cobrado' },
  { tipo: 'comprobante_pago_tienda', label: 'Pago a la tienda',    titulo: 'Comprobante del pago a la tienda', columna: 'cobrado' },
  { tipo: 'comprobante_pago_moto',   label: 'Pago al motorizado',  titulo: 'Comprobante del pago al motorizado', columna: 'cobrado' },
];

/* En la columna Estado, primero la foto del estado en que está la orden
   (una entregada que antes fue reprogramada abre en la de la entrega) */
var _FOTOS_DEL_ESTADO = {
  'entregado':    ['foto_entrega', 'foto_cambio'],
  'ausente':      ['foto_ausente'],
  'reprogramado': ['foto_reprogramado'],
  'cancelado':    ['foto_cancelado'],
  'no-entregado': ['foto_no_entregado'],
  'devolucion':   ['foto_devolucion_tienda', 'foto_devolucion'],
};

/* Ícono azul de cámara de una columna de la fila (o.fotos = [{tipo, url}],
   de GET /tiendas/:id/ordenes y GET /motorizados/:id/ordenes; el servidor
   manda solo las de órdenes que ese rol ve). Sin fotos de esa columna,
   ''. Con varias, un solo ícono con el número y las demás como nodos
   ocultos: la fila lleva data-visor-grupo, así el visor
   (js/visor-imagen.js) pasa con las flechas por TODAS las fotos de la
   orden, en el orden de las columnas. */
function iconosFotosOrdenColumna(o, columna) {
  var fotos = Array.isArray(o.fotos) ? o.fotos
    : (o.foto_producto_url ? [{ tipo: 'foto_producto', url: o.foto_producto_url }] : []);
  var grupo = {};
  _GRUPOS_FOTOS_ORDEN.forEach(function(g) { grupo[g.tipo] = g; });
  var orden = _GRUPOS_FOTOS_ORDEN.map(function(g) { return g.tipo; });
  var primero = columna === 'estado' ? (_FOTOS_DEL_ESTADO[o.estado] || []) : [];
  var rango = function(tipo) {
    var i = primero.indexOf(tipo);
    if (i !== -1) return i - 100;
    var j = orden.indexOf(tipo);
    return j === -1 ? 99 : j;
  };
  var deCol = fotos
    .filter(function(f) { return f && f.url && ((grupo[f.tipo] && grupo[f.tipo].columna) || 'codigo') === columna; })
    .map(function(f, i) { return { f: f, i: i }; })
    .sort(function(a, b) { return rango(a.f.tipo) - rango(b.f.tipo) || a.i - b.i; })
    .map(function(x) { return x.f; });
  if (!deCol.length) return '';

  var codigo = o.codigo ? ' · #' + o.codigo : '';
  var titulo = function(f) { return ((grupo[f.tipo] && grupo[f.tipo].titulo) || 'Foto') + codigo; };
  var nombres = [];
  deCol.forEach(function(f) {
    var n = (grupo[f.tipo] && grupo[f.tipo].label) || 'Otra';
    if (nombres.indexOf(n) === -1) nombres.push(n);
  });
  var primera = deCol[0];
  return ' <a href="' + _escFoto(primera.url) + '"' + atributosVisor(primera.url, titulo(primera)) +
      ' title="' + _escFoto((deCol.length > 1 ? deCol.length + ' fotos: ' : 'Foto: ') + nombres.join(', ')) + '"' +
      ' style="color:var(--color-blue);text-decoration:none;white-space:nowrap"><i class="ti ti-camera"></i>' +
      (deCol.length > 1 ? '<sup style="font-size:9px;font-weight:600">' + deCol.length + '</sup>' : '') +
    '</a>' +
    deCol.slice(1).map(function(f) { return '<span hidden' + atributosVisor(f.url, titulo(f)) + '></span>'; }).join('');
}

function _grupoFotosOrdenHTML(label, deEste, codigo, titulo) {
  return '<div class="fotos-orden-grupo">' +
      '<span class="fotos-orden-grupo-label">' + _escFoto(label) + '</span>' +
      deEste.map(function(f, i) {
        return _botonFotoOrden(f, deEste.length > 1 ? String(i + 1) : 'Ver', titulo || 'Foto', codigo);
      }).join('') +
    '</div>';
}

function _seccionFotosOrdenHTML(fotos, motivo, codigo) {
  var conocidos = _GRUPOS_FOTOS_ORDEN.map(function(g) { return g.tipo; });
  var grupos = _GRUPOS_FOTOS_ORDEN.map(function(g) {
    var deEste = fotos.filter(function(f) { return f.tipo === g.tipo; });
    return deEste.length ? _grupoFotosOrdenHTML(g.label, deEste, codigo, g.titulo) : '';
  }).join('');
  var otras = fotos.filter(function(f) { return conocidos.indexOf(f.tipo) === -1; });
  if (otras.length) grupos += _grupoFotosOrdenHTML('Otras', otras, codigo, 'Foto');
  if (!grupos && !motivo) return '';

  return '<div data-fotos-seccion style="background:var(--color-bg-secondary);border-radius:var(--radius-md);padding:10px 12px;margin-bottom:12px;display:flex;flex-direction:column;gap:6px">' +
      '<div style="font-size:12px;font-weight:600;color:var(--color-text-secondary)">Fotos de la orden</div>' +
      grupos +
      (motivo ? '<div style="font-size:12px;color:var(--color-text-secondary)">Motivo del último intento: <strong style="color:var(--color-text-primary)">' + _escFoto(motivo) + '</strong></div>' : '') +
    '</div>';
}

/* Hasta cuántos días después de hoy puede ser la nueva salida de un
   "Devuelto" (el mismo número que DIAS_NUEVA_SALIDA_ADELANTE del servidor) */
var _DIAS_NUEVA_SALIDA_ADELANTE = 30;

/* ── Confirmar que el motorizado devolvió el producto — acción aparte,
   separada del botón "Guardar" porque dispara un cambio importante
   (cambia el estado, o crea una orden nueva) ──
   Abre la ventana "Devuelto" (abrirVentanaConfirmar, js/utils.js) con la
   fecha de la nueva salida y manda PATCH /devolver. Ya no hay foto acá:
   la de devolución la saca el almacén al marcar "Recibido". */
/**
 * @param {number} [ordenId] - Si no se pasa, usa la orden abierta en el modal.
 * @param {HTMLElement} [btnEl] - Botón que disparó la acción: trae los datos
 *        de la orden (atributosOrdenVentana) y recibe el foco al cerrar.
 */
window.confirmarDevolucionOrden = function(ordenId, btnEl) {
  ordenId = ordenId || _ordenActualizarId;
  if (!ordenId) return;
  /* Botón BLANCO "Devuelto" (Pendiente devolución y "Actualizar orden"):
     ya NO pide foto (la saca el almacén al recibir el paquete, página
     Almacén). Si la orden vuelve a salir pide la fecha de la nueva salida
     (sugiere el día siguiente a su reparto, nunca antes de hoy) y queda
     "pendiente de recepción" en el almacén; recién cuando almacén la
     recibe y libera su salida vuelve a Asignación (PATCH /devolver). */
  var d = (btnEl && btnEl.dataset) || {};
  var vuelve = d.estado !== 'cancelado' && !d.condicion;
  var conMoto = !!d.moto;
  var sugerida = fechaSalidaSiguienteLima(d.fechaReparto).fecha;

  var info = '<strong>#' + escHTML(d.codigo) + '</strong>' + (d.cliente ? ' · ' + escHTML(d.cliente) : '') +
    '<div>' + (conMoto
      ? 'Lo trae <strong>' + escHTML(d.moto) + '</strong>: almacén lo va a esperar como <strong>pendiente de recepción</strong>.'
      : 'El paquete ya está en la oficina.') + '</div>' +
    (d.estado === 'ausente' ? '<div style="font-size:12px;margin-top:4px">A esta orden ya se le cobró el viaje: se crea la orden de reintento para la nueva salida.</div>' : '');
  var cuerpo = vuelve
    ? '<label style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--color-text-secondary)">' +
        'Fecha de la nueva salida' +
        '<input type="date" class="search-box devuelto-fecha" style="width:auto" value="' + sugerida + '" min="' + hoyLima(0) + '" max="' + hoyLima(_DIAS_NUEVA_SALIDA_ADELANTE) + '" />' +
      '</label>' +
      '<div style="font-size:12px;color:var(--color-text-tertiary);margin-top:8px">Hasta que almacén lo reciba y libere su salida, no aparece en Asignación.</div>'
    : '<div>No vuelve a salir: cuando almacén lo reciba, queda para devolverlo a la tienda (página "Devolución Tienda").</div>';

  abrirVentanaConfirmar({
    titulo: 'Devuelto: vuelve al almacén',
    icono: 'ti-package-import',
    botonOrigen: btnEl,
    infoHTML: info,
    cuerpoHTML: cuerpo,
    textoConfirmar: 'Aceptar',
    onConfirmar: async function(ventana) {
      var fecha = '';
      if (vuelve) {
        var inp = ventana.querySelector('.devuelto-fecha');
        fecha = inp ? inp.value : '';
        if (!fecha) return { error: 'Elegí la fecha de la nueva salida.' };
      }
      var r = await fetch(API + '/ordenes/' + ordenId + '/devolver', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(vuelve ? { fechaReparto: fecha } : {}),
      });
      var data = await r.json().catch(function() { return {}; });
      if (!r.ok && r.status !== 409) return { error: data.error || 'No se pudo procesar la devolución.' };

      if (_ordenActualizarId == ordenId) cerrarActualizarEstadoOrden();
      if (typeof renderPedidos === 'function') renderPedidos();
      if (typeof _recargarTablaPendienteDevolucion === 'function') _recargarTablaPendienteDevolucion();
      if (typeof _recargarTablaDevolucionTienda === 'function') _recargarTablaDevolucionTienda();
      if (typeof _refrescarCajaActual === 'function') _refrescarCajaActual();
      if (!r.ok) return { cerrar: true, aviso: data.error || 'La orden ya cambió' };
      /* Un servidor sin reiniciar (de antes de las etapas del almacén)
         contesta sin "etapa" y manda la orden directo a Asignación */
      if (!('etapa' in data)) {
        return { cerrar: true, aviso: 'Ojo: el servidor no está actualizado (hay que reiniciarlo). La orden fue a Asignación sin pasar por el almacén.' };
      }

      var cod = '#' + (d.codigo || '');
      var aviso = !vuelve
        ? cod + ': almacén espera el paquete para devolverlo a la tienda'
        : data.duplicada
        ? cod + ': se creó la orden de reintento #' + data.nuevoCodigo + ', sale el ' + fechaCortaDia(data.fechaReparto) +
          (data.etapa === 'por_recibir' ? ' (almacén espera el paquete)' : '')
        : data.etapa === 'por_recibir'
        ? cod + ': almacén espera el paquete de ' + d.moto + '; sale el ' + fechaCortaDia(data.fechaReparto)
        : cod + ': en almacén, sale el ' + fechaCortaDia(data.fechaReparto) + ' (falta liberar su salida)';
      return { cerrar: true, aviso: aviso };
    },
  });
};

/* Catálogo de distritos vigente para el combobox del modal "Actualizar
   orden" — se refresca cada vez que _renderModalActualizarOrden corre */
var _distritosCatalogoUpdate = [];

window.onDistritoChangeUpdate = function(distritoSeleccionado) {
  var fDeliv    = document.getElementById('f-orden-delivery-update');
  var fPagoMoto = document.getElementById('f-orden-pagomoto-update');

  var d = _distritosCatalogoUpdate.find(function(x) { return x.distrito === distritoSeleccionado; });
  /* El motorizado recibe los distritos sin precios (GET /tarifas): sus
     montos están bloqueados y los recalcula el servidor */
  if (!d || d.precio_delivery == null) return;

  if (fDeliv)    fDeliv.value    = parseFloat(d.precio_delivery).toFixed(2);
  if (fPagoMoto) fPagoMoto.value = parseFloat(d.pago_motorizado || 0).toFixed(2);
};

window.cerrarActualizarEstadoOrden = function() {
  var overlay = document.getElementById('orden-estado-modal-overlay');
  if (overlay) overlay.style.display = 'none';
  _ordenActualizarId = null;
};

/* PATCH con control de versión (ver server/routes/ordenes.js). Manda
   siempre _ordenActualizarVersion, y si el guardado sale bien, la
   actualiza con la que devuelve el servidor — así el siguiente PATCH
   de esta misma sesión de guardado encadena sobre la versión recién
   escrita (que es propia, no un conflicto real).
   Si el servidor responde 409 (alguien más guardó primero), tira un
   error con `conflicto: true` y la orden fresca adjunta, para que
   guardarActualizarEstadoOrden() lo muestre en vez de un error genérico. */
async function _patchOrdenConVersion(url, body) {
  var cuerpo = Object.assign({}, body, { ifVersion: _ordenActualizarVersion });
  var r = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  var data = await r.json().catch(function() { return {}; });

  /* Observaciones: el moto sumó una nota mientras el gestor las editaba
     (/completo no las pisó). Lleva el texto actual para mostrarlo. */
  if (r.status === 409 && data.obsConflicto) {
    var errObs = new Error(data.error || 'El motorizado agregó una nota mientras editabas.');
    errObs.obsConflicto = true;
    errObs.observaciones = data.observaciones || '';
    throw errObs;
  }
  if (r.status === 409) {
    var errConflicto = new Error(data.error || 'Esta orden fue modificada por otro usuario mientras la editabas.');
    errConflicto.conflicto = true;
    throw errConflicto;
  }
  if (!r.ok) throw new Error(data.error || 'No se pudo guardar el cambio.');

  if (data.version) _ordenActualizarVersion = data.version;
  return data;
}

/* Botón "Ver los datos actuales" del aviso de conflicto — recarga la
   orden entera desde cero (descarta el borrador que había en el
   formulario, a propósito: es lo que el usuario elige al apretarlo). */
window.recargarOrdenPorConflicto = function() {
  if (_ordenActualizarId) abrirActualizarEstadoOrden(_ordenActualizarId);
};

window.guardarActualizarEstadoOrden = async function() {
  var tienda      = document.getElementById('f-orden-tienda-update').value;
  var dest        = document.getElementById('f-orden-dest-update').value.trim();
  var distrito    = document.getElementById('f-orden-distrito-update').value;
  var motorizado  = document.getElementById('f-orden-motorizado-update').value;
  var fechaReparto = document.getElementById('f-orden-fecha-reparto-update').value;
  var direccion   = document.getElementById('f-orden-direccion-update').value.trim();
  var telefono    = document.getElementById('f-orden-telefono-update').value.trim();
  var telefono2   = document.getElementById('f-orden-telefono2-update').value.trim();
  var estado      = document.getElementById('f-orden-estado-update').value;
  var tieneCondicion    = document.getElementById('f-orden-tiene-condicion-update').checked;
  var condicionEspecial = tieneCondicion ? document.getElementById('f-orden-condicion-update').value : '';
  var prepagado   = document.getElementById('f-orden-prepagado-update').checked ? 'pre-pagado' : 'post-pago';
  var prepagadoMetodo = prepagado === 'pre-pagado' ? document.getElementById('f-orden-prepagado-metodo-update').value : '';
  var metodoPago  = document.getElementById('f-orden-metodo-update').value;
  var medioPago   = document.getElementById('f-orden-medio-pago-update').value;
  var delivery    = document.getElementById('f-orden-delivery-update').value;
  var adicional   = document.getElementById('f-orden-adicional-update').value;
  var cobrado     = document.getElementById('f-orden-cobrado-update').value;
  var producto    = document.getElementById('f-orden-producto-update').value;
  var pagoMoto    = document.getElementById('f-orden-pagomoto-update').value;
  var pagoMotoAd  = document.getElementById('f-orden-pagomotoad-update').value;
  /* Gestor: el texto completo (f-orden-obs-update). Motorizado: solo su
     nota nueva (f-orden-obs-agregar-update); el servidor la suma al final */
  var obsEl       = document.getElementById('f-orden-obs-update');
  var obs         = obsEl ? obsEl.value.trim() : '';
  var obsAgregarEl = document.getElementById('f-orden-obs-agregar-update');
  var obsAgregar  = obsAgregarEl ? obsAgregarEl.value.trim() : '';
  var errEl       = document.getElementById('orden-estado-error');

  /* Anular no pide ningún dato */
  if (estado === 'anulado') return _guardarAnulacionOrden(errEl);

  if (!tienda || !distrito) {
    errEl.textContent = 'Tienda y distrito son obligatorios: elige uno de la lista.';
    errEl.style.display = 'block';
    return;
  }

  if (estado === 'en-proceso' && _ordenActualizarBloqueaEnProceso) {
    errEl.textContent = 'Esta orden necesita que confirmes la devolución del producto antes de pasarla a "En proceso" (usá el botón "Confirmar devolución" de arriba).';
    errEl.style.display = 'block';
    return;
  }

  var validaciones = [
    validarTexto(dest, { obligatorio: true, min: 2, max: 100, nombreCampo: 'El nombre del destinatario' }),
    validarTelefono(telefono),
    validarTelefono(telefono2),
    validarTexto(direccion, { min: 5, max: 200, nombreCampo: 'La dirección' }),
    validarTexto(obs, { max: 4000, nombreCampo: 'Las observaciones' }),
    validarTexto(obsAgregar, { max: 300, nombreCampo: 'La observación que agregás' }),
  ];
  if (!ejecutarValidaciones(validaciones, errEl)) return;

  var medioRequiereEvidencia = _MEDIOS_PAGO.some(function(m) { return m.value === medioPago && m.evidencia; });
  /* Basta con que la foto esté TOMADA (en memoria, ya subida o en la cola
     de este teléfono): no hace falta que haya subido para poder guardar */
  if (medioRequiereEvidencia && !_medioPagoEvidenciaBlob && !_medioPagoTeniaEvidenciaPrevia && !_medioPagoEvidenciaEnCola) {
    errEl.textContent = 'Este medio de pago requiere adjuntar una foto de evidencia antes de guardar.';
    errEl.style.display = 'block';
    return;
  }

  /* Comprobante del prepago: obligatorio al MARCAR el prepago. Un
     prepago de antes sin comprobante se puede guardar igual (dice "Falta
     el comprobante" y se le puede sumar). */
  if (prepagado === 'pre-pagado' && !_ordenActualizarEraPrepago && !_esSesionMotorizado() &&
      !tieneComprobantePrepago('comp-prepago-update')) {
    errEl.textContent = 'Para marcar el delivery como pre pagado, tomá o subí la foto del comprobante.';
    errEl.style.display = 'block';
    return;
  }

  if (_ordenActualizarRecibidoRequerido && !_ordenActualizarRecibidoConfirmado) {
    errEl.textContent = 'Confirma "Recibido" antes de guardar esta orden.';
    errEl.style.display = 'block';
    return;
  }

  /* Entregado / ausente / devolución suman en la Caja del moto: sin moto
     no se le paga el viaje y el cuadre no cierra. El servidor también lo
     frena (/asignar y /estado); acá se avisa ANTES de mandar nada, así el
     guardado no queda a medias. El moto que se cierra solo ya es él mismo. */
  /* "ALMACÉN · No salió" (D-047): solo En proceso (no contestó, se
     reprograma) o Cancelado (canceló antes de salir). El servidor también
     lo frena; acá se avisa antes de mandar nada */
  var aAlmacen = !_esSesionMotorizado() && motorizado === NOMBRE_ALMACEN_NO_SALIO;
  if (aAlmacen && ['en-proceso', 'cancelado'].indexOf(estado) === -1) {
    errEl.textContent = '"' + NOMBRE_ALMACEN_NO_SALIO + '" es para órdenes que no salieron a reparto: el estado tiene que ser En proceso o Cancelado. ' +
      'Si sí salió, elige el motorizado que la llevó.';
    errEl.style.display = 'block';
    return;
  }
  if (!_esSesionMotorizado() && ['entregado', 'ausente', 'devolucion'].indexOf(estado) !== -1 && !motorizado) {
    errEl.textContent = 'Para dejarla en este estado, elige en "Motorizado asignado" el motorizado que hizo el viaje (cobra por él).';
    errEl.style.display = 'block';
    return;
  }

  try {
    /* /asignar va PRIMERO: si rechaza la fecha de reparto (fuera de
       rango, o un día ya pagado en la Caja) no se guarda nada a medias.
       Un motorizado no puede reasignar (el campo queda bloqueado en
       pantalla) — directamente no se manda este PATCH: el servidor
       igual lo rechazaría (una orden que ya tiene motorizado no se
       puede "autoasignar" de nuevo), así evitamos ese error confuso. */
    /* "ALMACÉN · No salió" va DESPUÉS del estado (abajo): dónde queda el
       paquete depende de si sigue En proceso o ya está Cancelada */
    if (!_esSesionMotorizado() && !aAlmacen) {
      var cuerpoAsignar = { motorizado: motorizado || null };
      if (motorizado && fechaReparto) cuerpoAsignar.fechaReparto = fechaReparto;
      await _patchOrdenConVersion(API + '/ordenes/' + _ordenActualizarId + '/asignar', cuerpoAsignar);
    }

    await _patchOrdenConVersion(API + '/ordenes/' + _ordenActualizarId + '/completo', {
      tienda: tienda, dest: dest, distrito: distrito, direccion: direccion,
      origen: _esSesionMotorizado() ? undefined : origenElegido('f-orden-origen-update'),
      telefDest: telefono, telefDest2: telefono2,
      delivery: delivery, montoAdicional: adicional, montoCobrado: cobrado, montoProducto: producto,
      pagoMotoBase: pagoMoto, pagoMotoAdic: pagoMotoAd,
      pagoVelox: prepagado, pagoVeloxMetodo: prepagadoMetodo,
      obs: obs, obsOriginal: _ordenActualizarObsOriginal, obsAgregar: obsAgregar,
    });

    await _patchOrdenConVersion(API + '/ordenes/' + _ordenActualizarId + '/estado', {
      estado: estado, metodoPago: metodoPago, condicionEspecial: condicionEspecial,
    });

    if (aAlmacen) await _patchOrdenConVersion(API + '/ordenes/' + _ordenActualizarId + '/asignar', { almacen: true });

    await _patchOrdenConVersion(API + '/ordenes/' + _ordenActualizarId + '/medio-pago', {
      medioPago: medioPago || null,
    });

    /* Recién con la orden guardada, la evidencia pasa a la cola: así no
       queda subida una foto de un medio de pago que no se guardó. La
       cola la guarda en el teléfono y la sube con reintentos. */
    var avisoEvidencia = '';
    /* Solo si el medio guardado la pide: si se eligió una foto con Pago
       tienda y después se pasó a Yape / Efectivo motorizado, se descarta */
    if (_medioPagoEvidenciaBlob && !medioRequiereEvidencia) _medioPagoEvidenciaBlob = null;
    if (_medioPagoEvidenciaBlob) {
      try {
        var enCola = await encolarFoto(_ordenActualizarId, 'evidencia_medio_pago', _medioPagoEvidenciaBlob, _ordenActualizarCodigo);
        _medioPagoEvidenciaBlob = null;
        avisoEvidencia = enCola.persistente
          ? ' · la evidencia se sube en segundo plano'
          : ' · la evidencia no se pudo guardar en el teléfono: no cierres Velox hasta que suba';
      } catch (errFoto) {
        avisoEvidencia = ' · la orden se guardó, pero la evidencia no: ' + (errFoto.message || 'error al procesarla');
      }
    }

    /* El comprobante del prepago, igual: a la cola recién con la orden
       guardada, y solo si quedó como pre pagada */
    if (prepagado === 'pre-pagado' && !_esSesionMotorizado()) {
      avisoEvidencia += await encolarComprobantePrepago('comp-prepago-update', _ordenActualizarId, _ordenActualizarCodigo);
    }

    /* Guardar = revisada: los avisos de "Notificaciones" de esta orden se
       cierran para todos los gestores (js/notificaciones.js). Sin await:
       la orden ya está guardada y no espera a esto. Antes de cerrar el
       modal, que borra _ordenActualizarId. */
    if (typeof marcarAvisosOrdenRevisados === 'function') marcarAvisosOrdenRevisados(_ordenActualizarId);

    cerrarActualizarEstadoOrden();
    if (typeof showNotif === 'function') showNotif('Orden actualizada correctamente' + avisoEvidencia, avisoEvidencia ? 5000 : 2500);

    _refrescarTrasGuardarOrden();

  } catch (err) {
    _mostrarErrorGuardarOrden(err, errEl);
  }
};

/* Refrescar la vista actual, sea cual sea la página donde se abrió el modal.
   Cada función ya se cuida sola si su página no está en pantalla. */
function _refrescarTrasGuardarOrden() {
  if (typeof renderPedidos === 'function') renderPedidos();
  if (typeof _recargarTablaPendienteDevolucion === 'function') _recargarTablaPendienteDevolucion();
  if (typeof _recargarTablaDevolucionTienda === 'function') _recargarTablaDevolucionTienda();
  if (typeof _refrescarCajaActual === 'function') _refrescarCajaActual();
  if (typeof refrescarGestionMotos === 'function') refrescarGestionMotos();
}

function _mostrarErrorGuardarOrden(err, errEl) {
  /* Observaciones en conflicto: el campo pasa a mostrar el texto ACTUAL
     (con la nota del moto) para revisarlo, y lo que había escrito el
     gestor queda en el aviso para que lo vuelva a sumar si quiere.
     Lo que se guarde ahora se compara contra este texto nuevo. */
  if (err.obsConflicto) {
    var campoObs = document.getElementById('f-orden-obs-update');
    var escrito = campoObs ? campoObs.value : '';
    _ordenActualizarObsOriginal = err.observaciones;
    if (campoObs) {
      campoObs.value = err.observaciones;
      campoObs.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (errEl) {
      errEl.innerHTML = '<b>' + _escFoto(err.message) + '</b> Las observaciones ahora muestran el texto actual: revisalo y volvé a guardar.' +
        (escrito ? '<br><span style="color:var(--color-text-secondary)">Lo que habías escrito:</span> ' + _escFoto(escrito) : '');
      errEl.style.display = 'block';
    }
    return;
  }
  /* Conflicto de edición simultánea: NINGUNO de los PATCH que todavía
     no corrieron se manda (el que falló cortó la cadena con el throw)
     — nada se guarda a medias. Se avisa en vez de pisar lo que el otro
     usuario ya guardó. */
  if (err.conflicto) {
    var banner = document.getElementById('orden-conflicto-update');
    if (banner) banner.style.display = 'block';
    if (errEl) errEl.style.display = 'none';
    return;
  }
  /* fetch tira TypeError cuando no hay red: el mensaje del navegador
     ("Failed to fetch") no le dice nada a alguien en la calle */
  var mensaje = (err instanceof TypeError)
    ? 'Sin conexión: no se pudo guardar. Lo que cargaste (y la foto) sigue acá; vuelve a guardar cuando haya señal.'
    : (err.message || 'Error al actualizar la orden.');
  if (errEl) { errEl.textContent = mensaje; errEl.style.display = 'block'; }
}

/* Solo se manda el estado: el resto del formulario no se guarda, para
   no obligar a llenar nada y para que la orden quede tal como estaba. */
async function _guardarAnulacionOrden(errEl) {
  if (_ordenActualizarEstadoOriginal !== 'anulado' &&
      !confirm('¿Anular la orden #' + _ordenActualizarCodigo + '?\n\n' +
               'Cuenta cero en todas las cajas y sale de Asignación y de la vista del motorizado. ' +
               'Si su día ya estaba pagado, queda "Difiere de lo pagado" y el recupero es manual.\n\n' +
               'Solo se guarda el estado: los otros cambios de esta ventana no.')) return;
  try {
    await _patchOrdenConVersion(API + '/ordenes/' + _ordenActualizarId + '/estado', { estado: 'anulado' });
    _medioPagoEvidenciaBlob = null;
    cerrarActualizarEstadoOrden();
    if (typeof showNotif === 'function') showNotif('Orden anulada');
    _refrescarTrasGuardarOrden();
  } catch (err) {
    _mostrarErrorGuardarOrden(err, errEl);
  }
}
