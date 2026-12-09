/* ============================================================
   reporte-tienda.js — "Generar reporte" en Clientes / Tiendas
   Arma el reporte del día de una tienda como IMAGEN (PNG) y le da
   una URL pública para mandarla. Solo admin (el servidor lo exige).

   1. GET /api/caja/tiendas/:id/reporte?fecha=  → datos del día, con la
      plata calculada por el mismo motor que la Caja (caja-motor.js).
   2. Se dibuja a mano en un <canvas> (sin librerías, nada en el
      servidor): dibujarReporteTienda().
   3. POST /api/caja/tiendas/:id/reporte/subida → PUT firmado a R2 con
      un nombre FIJO por tienda + fecha (firmado con HMAC, no se puede
      adivinar): "Generar de nuevo" pisa el mismo archivo y la URL no
      cambia. Va con Cache-Control no-cache.

   La paleta va acá y no en variables CSS: el canvas no las lee, y la
   imagen tiene que salir igual con el tema claro o el oscuro.
   ============================================================ */

/* El ancho de cada imagen va con su dibujo: _REP_ANCHO_TIENDA (acá) y
   _REP_ANCHO_MOTO (js/reporte-moto.js), los dos de 1200 px desde el 30/11 */
var _REP_MARGEN = 48;
var _REP_FUENTE = '"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif';

var _REP_COLOR = {
  fondo: '#f4f6fb', tarjeta: '#ffffff', borde: '#e3e7ef',
  marca: '#1d3f8f', marcaTexto: '#ffffff', marcaSuave: '#b9c8ee',
  texto: '#1b2333', tenue: '#6b7487', linea: '#eef1f6',
  verde: '#15803d', verdeFondo: '#e3f5e9',
  ambar: '#b45309', ambarFondo: '#fdf0dc',
  gris: '#6b7487', grisFondo: '#eef1f6',
};

/* estado → [etiqueta, color del texto, fondo del badge] */
var _REP_ESTADOS = {
  'entregado':    ['Entregado',    '#15803d', '#e3f5e9'],
  'ausente':      ['Ausente',      '#b45309', '#fdf0dc'],
  'devolucion':   ['Devolución',   '#7c3aed', '#efe7fd'],
  'reprogramado': ['Reprogramado', '#1d4ed8', '#e4ecfd'],
  'no-entregado': ['No entregado', '#b91c1c', '#fde6e6'],
  'cancelado':    ['Cancelado',    '#4b5563', '#eceef2'],
  'en-proceso':   ['En proceso',   '#0e7490', '#e0f4f8'],
};

var _REP_MEDIOS = {
  'yape-motorizado': 'Yape', 'efectivo-motorizado': 'Efectivo',
  'pago-tienda': 'Pago tienda', 'pago-empresa': 'Pago Velox',
};

/* ── utilidades ─────────────────────────────────────────── */

function _repSoles(n) {
  return 'S/ ' + Math.abs(Number(n) || 0).toFixed(2);
}

/* 'YYYY-MM-DD' → 'lunes 10 de noviembre de 2026' */
function _repFechaLarga(yyyymmdd) {
  var p = String(yyyymmdd).split('-');
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12));
  try {
    return d.toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  } catch (e) {
    return p[2] + '/' + p[1] + '/' + p[0];
  }
}

function _repDiaMes(yyyymmdd) {
  var p = String(yyyymmdd || '').split('-');
  return p.length === 3 ? p[2] + '/' + p[1] : String(yyyymmdd || '');
}

/* Fecha y hora de Lima: 'dd/mm/yyyy hh:mm' */
function _repAhoraLima(fecha) {
  var f = fecha || new Date();
  try {
    var partes = new Intl.DateTimeFormat('es-PE', {
      timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(f);
    var v = {};
    partes.forEach(function(x) { v[x.type] = x.value; });
    return v.day + '/' + v.month + '/' + v.year + ' ' + v.hour + ':' + v.minute;
  } catch (e) {
    return f.toLocaleString();
  }
}

/* Método en dos líneas: [principal, detalle] (el detalle puede ir vacío) */
function _repMetodo(p) {
  var principal = p.metodo_pago === 'sin-cobro' ? 'Sin cobro' : 'Contraentrega';
  var detalle = [];
  if (p.metodo_pago !== 'sin-cobro' && _REP_MEDIOS[p.medio_pago]) detalle.push(_REP_MEDIOS[p.medio_pago]);
  if (p.prepago) detalle.push('Delivery prepagado');
  return [principal, detalle.join(' · ')];
}

/* Texto recortado con "…" para que entre en el ancho */
function _repRecortar(ctx, texto, ancho) {
  texto = String(texto == null ? '' : texto);
  if (ctx.measureText(texto).width <= ancho) return texto;
  while (texto.length > 1 && ctx.measureText(texto + '…').width > ancho) texto = texto.slice(0, -1);
  return texto + '…';
}

function _repRect(ctx, x, y, w, h, r, color) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function _repTexto(ctx, texto, x, y, tam, color, peso, alinear) {
  ctx.font = (peso || 400) + ' ' + tam + 'px ' + _REP_FUENTE;
  ctx.fillStyle = color;
  ctx.textAlign = alinear || 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(texto, x, y);
}

/* saldo → [color, fondo, leyenda] (> 0 la tienda nos debe, < 0 le debemos) */
/* Autogestión de la Caja (D-041, parte 4): las líneas de abajo de los
   totales con el pago en revisión y el AJUSTE pendiente del día (del
   servidor: datos.caja_dia y pago_revision de cada pedido; resumenRevisionCaja
   de js/caja.js). lado = 'tienda' | 'moto'. → [{ izq, der, color }] */
function _repLineasCaja(datos, lado) {
  if (typeof resumenRevisionCaja !== 'function' || !datos.caja_dia) return [];
  var r = resumenRevisionCaja([datos.caja_dia], (datos.pedidos || []).map(function(p) { return p.pago_revision; }));
  var c = _REP_COLOR, lineas = [];
  if (r.nRevision) {
    lineas.push({ izq: 'Pago en revisión' + (r.subidoEn ? ' (subido el ' + _repDiaMes(String(r.subidoEn).slice(0, 10)) + ')' : ''),
                  der: _repSoles(r.revision), color: c.ambar });
  }
  if (Math.abs(r.ajuste) >= 0.005) {
    lineas.push({ izq: r.ajuste > 0 ? (lado === 'moto' ? 'AJUSTE PENDIENTE: LE DEBÉS A VELOX' : 'AJUSTE PENDIENTE: LA TIENDA NOS DEBE')
                                    : (lado === 'moto' ? 'AJUSTE PENDIENTE: VELOX TE DEBE' : 'AJUSTE PENDIENTE: LE DEBEMOS A LA TIENDA'),
                  der: _repSoles(r.ajuste), color: c.ambar });
  }
  return lineas;
}

/* Alto extra de la tarjeta de totales para esas líneas (cada una 48 px;
   sin "Ya pagado orden por orden" arriba, también el espacio de arranque) */
function _repAltoLineasCaja(lineas, conPagadas) {
  if (!lineas.length) return 0;
  return conPagadas ? lineas.length * 48 : 46 + (lineas.length - 1) * 48 + 30;
}

function _repDibujarLineasCaja(ctx, lineas, M, ancho, py) {
  lineas.forEach(function(l) {
    _repTexto(ctx, l.izq, M + 28, py, 22, l.color, 800);
    _repTexto(ctx, l.der, M + ancho - 28, py, 26, l.color, 800, 'right');
    py += 48;
  });
}

function _repTonoSaldo(saldo) {
  var c = _REP_COLOR;
  if (saldo > 0.004)  return [c.verde, c.verdeFondo, 'nos debe'];
  if (saldo < -0.004) return [c.ambar, c.ambarFondo, 'le debemos'];
  return [c.gris, c.grisFondo, ''];
}

/* ── dibujo ─────────────────────────────────────────────── */

/* El de la tienda es más ancho (1200, no 1080) y con filas más altas
   porque lleva Delivery y Cobrado antes del Saldo (30/11): así se ve de
   dónde sale el saldo de cada orden. El del moto tiene los suyos
   (_REP_ANCHO_MOTO, _REP_ALTO_FILA_MOTO en js/reporte-moto.js). */
var _REP_ANCHO_TIENDA = 1200;
var _REP_ALTO_FILA_TIENDA = 84;

/* "lo tiene la tienda", "sin cobro"… debajo del Cobrado */
function _repNotaCobrado(p) {
  if (parseFloat(p.retenido) > 0) return [_REP_MEDIOS[p.medio_pago] || '', null];
  if (!p.cobrable || p.estado !== 'entregado' || p.metodo_pago !== 'contraentrega') return ['', null];
  if (p.medio_pago === 'pago-tienda') return ['lo tiene la tienda', null];
  if (p.medio_por_definir) return ['medio por definir', _REP_COLOR.ambar];
  return ['', null];
}

/* Dibuja el reporte en un canvas nuevo y lo devuelve. datos = la
   respuesta de GET /caja/tiendas/:id/reporte. */
function dibujarReporteTienda(datos, generadoEn) {
  var c = _REP_COLOR, M = _REP_MARGEN, W = _REP_ANCHO_TIENDA, ancho = W - 2 * M;
  var pedidos = datos.pedidos || [];
  var r = datos.resumen || {};
  var tot = datos.totales || {};
  /* Delivery que entra en el saldo (sin los prepagados) y el ya pagado
     en oficina: los dos vienen del servidor (motor de la Caja). Un
     servidor sin esos campos (viejo) → todo el delivery. */
  var deliveryPorCobrar = tot.delivery_por_cobrar != null ? tot.delivery_por_cobrar : tot.delivery;
  var deliveryPrepagado = parseFloat(tot.delivery_prepagado) || 0;

  var altoHeader = 210, altoLiq = datos.liquidado ? 84 : 0, altoResumen = 190;
  var extras = [['Reprogramados', r.reprogramados], ['No entregados', r.no_entregados],
                ['Cancelados', r.cancelados], ['En proceso', r.en_proceso]].filter(function(x) { return x[1] > 0; });
  if (extras.length) altoResumen += 36;
  var altoLista = 70 + Math.max(pedidos.length, 1) * _REP_ALTO_FILA_TIENDA + 16;
  /* Órdenes pagadas una por una (botón NO / SÍ de la Caja): debajo del
     saldo, lo ya pagado y lo PENDIENTE del día */
  var nPagadas = parseInt(tot.ordenes_pagadas, 10) || 0;
  var altoTotales = 340 + (deliveryPrepagado > 0 ? 44 : 0) + (nPagadas ? 110 : 0), altoPie = 80;
  var lineasCaja = _repLineasCaja(datos, 'tienda');
  altoTotales += _repAltoLineasCaja(lineasCaja, nPagadas);
  var H = altoHeader + altoLiq + altoResumen + altoLista + altoTotales + altoPie + 3 * 24;

  var canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = c.fondo;
  ctx.fillRect(0, 0, W, H);

  /* Header */
  ctx.fillStyle = c.marca;
  ctx.fillRect(0, 0, W, altoHeader);
  ctx.save();
  ctx.font = '700 22px ' + _REP_FUENTE;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
  ctx.fillStyle = c.marcaSuave;
  ctx.fillText('VELOX COURIER', M, 62);
  ctx.restore();
  _repTexto(ctx, 'Reporte del día', W - M, 62, 22, c.marcaSuave, 600, 'right');
  ctx.font = '700 46px ' + _REP_FUENTE;
  _repTexto(ctx, _repRecortar(ctx, datos.tienda && datos.tienda.nombre, ancho), M, 128, 46, c.marcaTexto, 700);
  var fl = _repFechaLarga(datos.fecha);
  _repTexto(ctx, fl.charAt(0).toUpperCase() + fl.slice(1), M, 172, 26, c.marcaTexto, 400);
  var y = altoHeader + 24;

  /* Día liquidado */
  if (datos.liquidado) {
    _repRect(ctx, M, y, ancho, altoLiq - 16, 14, c.verdeFondo);
    var liq = 'Día liquidado el ' + _repDiaMes(datos.liquidado.fecha_pago);
    if (datos.liquidado.difiere) liq += '  ·  se pagó ' + (datos.liquidado.saldo_pagado < 0 ? '− ' : '') + _repSoles(datos.liquidado.saldo_pagado);
    _repTexto(ctx, '✓  ' + liq, M + 24, y + 44, 26, c.verde, 600);
    y += altoLiq;
  }

  /* Resumen: pedidos, entregados, ausentes (+ devoluciones si hay) */
  var cajas = [['Pedidos', r.pedidos, c.marca], ['Entregados', r.entregados, c.verde], ['Ausentes', r.ausentes, c.ambar]];
  if (r.devoluciones > 0) cajas.push(['Devoluciones', r.devoluciones, '#7c3aed']);
  var sep = 20, anchoCaja = (ancho - sep * (cajas.length - 1)) / cajas.length;
  cajas.forEach(function(k, i) {
    var x = M + i * (anchoCaja + sep);
    _repRect(ctx, x, y, anchoCaja, 150, 18, c.tarjeta);
    _repTexto(ctx, String(k[1] || 0), x + anchoCaja / 2, y + 88, 60, k[2], 700, 'center');
    _repTexto(ctx, k[0], x + anchoCaja / 2, y + 128, 24, c.tenue, 500, 'center');
  });
  y += 150;
  if (extras.length) {
    _repTexto(ctx, extras.map(function(x) { return x[0] + ': ' + x[1]; }).join('   ·   '), M + 4, y + 34, 22, c.tenue, 500);
    y += 36;
  }
  y += 40;

  /* Lista de pedidos: Delivery − Cobrado = Saldo en cada fila (los tres
     del motor de la Caja; acá no se calcula nada). El estado va con el
     método debajo, en chico, para dejar lugar a los montos. */
  _repRect(ctx, M, y, ancho, altoLista, 18, c.tarjeta);
  /* Medido (30/11) con "S/ 1000.00" en Delivery y Cobrado y "− S/ 1000.00"
     en Saldo: quedan ≥ 26 px entre columnas, también con "S/ 1000.00 de
     descuento" y "lo tiene la tienda" debajo */
  var col = { cliente: M + 24, estado: M + 396, delivery: M + 765, cobrado: M + 905, saldo: M + ancho - 24 };
  var anchoCliente = col.estado - col.cliente - 24, anchoEstado = col.delivery - 150 - col.estado;
  _repTexto(ctx, 'CLIENTE', col.cliente, y + 44, 18, c.tenue, 700);
  _repTexto(ctx, 'ESTADO', col.estado, y + 44, 18, c.tenue, 700);
  _repTexto(ctx, 'DELIVERY', col.delivery, y + 44, 18, c.tenue, 700, 'right');
  _repTexto(ctx, 'COBRADO', col.cobrado, y + 44, 18, c.tenue, 700, 'right');
  _repTexto(ctx, 'SALDO', col.saldo, y + 44, 18, c.tenue, 700, 'right');
  var fy = y + 70;

  if (!pedidos.length) {
    _repTexto(ctx, 'No hay pedidos para este día.', M + ancho / 2, fy + 46, 24, c.tenue, 500, 'center');
  }
  pedidos.forEach(function(p, i) {
    var top = fy + i * _REP_ALTO_FILA_TIENDA;
    ctx.fillStyle = c.linea;
    ctx.fillRect(M + 20, top, ancho - 40, 2);
    var arriba = top + 42, abajo = top + 70;   /* las dos líneas de cada celda */

    /* Cliente: nombre y, debajo, código · distrito */
    ctx.font = '600 24px ' + _REP_FUENTE;
    _repTexto(ctx, _repRecortar(ctx, p.dest_nombre || '—', anchoCliente), col.cliente, arriba, 24, c.texto, 600);
    ctx.font = '400 17px ' + _REP_FUENTE;
    _repTexto(ctx, _repRecortar(ctx, '#' + (p.codigo || '') + '  ·  ' + (p.distrito || '—'), anchoCliente), col.cliente, abajo, 17, c.tenue, 400);

    /* Estado (etiqueta) y método debajo */
    var e = _REP_ESTADOS[p.estado] || [p.estado, c.gris, c.grisFondo];
    ctx.font = '700 17px ' + _REP_FUENTE;
    var anchoBadge = ctx.measureText(e[0]).width + 26;
    _repRect(ctx, col.estado, top + 16, anchoBadge, 32, 16, e[2]);
    _repTexto(ctx, e[0], col.estado + 13, top + 38, 17, e[1], 700);
    ctx.font = '400 16px ' + _REP_FUENTE;
    _repTexto(ctx, _repRecortar(ctx, _repMetodo(p)[0], anchoEstado), col.estado, abajo, 16, c.tenue, 400);

    /* Delivery: el monto (con el adicional debajo) o "Pagado" si es prepago */
    var adic = parseFloat(p.adicional) || 0;
    if (!p.cobrable) {
      _repTexto(ctx, '—', col.delivery, arriba, 22, c.tenue, 600, 'right');
    } else if (p.prepago) {
      _repTexto(ctx, 'Pagado', col.delivery, arriba, 22, c.verde, 700, 'right');
      _repTexto(ctx, _repSoles(p.delivery) + ' prepago', col.delivery, abajo, 15, c.tenue, 500, 'right');
    } else {
      _repTexto(ctx, _repSoles(p.delivery), col.delivery, arriba, 22, c.texto, 700, 'right');
      /* Adicional > 0: "+S/ 2.00 adicional"; < 0 (rebaja pactada): "S/ 3.00 de descuento" */
      if (adic > 0.004) {
        _repTexto(ctx, '+' + _repSoles(adic) + ' adicional', col.delivery, abajo, 15, c.ambar, 600, 'right');
      } else if (adic < -0.004) {
        _repTexto(ctx, _repSoles(adic) + ' de descuento', col.delivery, abajo, 15, c.tenue, 600, 'right');
      }
    }

    /* Cobrado: lo que tiene Velox (con el medio debajo) o "—" con su nota */
    var nota = _repNotaCobrado(p);
    if (parseFloat(p.retenido) > 0) {
      _repTexto(ctx, _repSoles(p.retenido), col.cobrado, arriba, 22, c.texto, 700, 'right');
    } else {
      _repTexto(ctx, '—', col.cobrado, arriba, 22, c.tenue, 600, 'right');
    }
    if (nota[0]) _repTexto(ctx, nota[0], col.cobrado, abajo, 15, nota[1] || c.tenue, 500, 'right');

    /* Saldo = Delivery − Cobrado */
    var t = _repTonoSaldo(p.saldo);
    _repTexto(ctx, (p.saldo < -0.004 ? '− ' : '') + _repSoles(p.saldo), col.saldo, arriba, 23, t[0], 700, 'right');
    if (p.pagado_orden) _repTexto(ctx, '✔ pagado ' + _repDiaMes(p.pagado_orden.fecha_pago), col.saldo, abajo, 16, c.verde, 700, 'right');
    else if (p.pago_revision) _repTexto(ctx, '⏳ en revisión', col.saldo, abajo, 16, c.ambar, 700, 'right');
    else if (t[2]) _repTexto(ctx, t[2], col.saldo, abajo, 16, t[0], 500, 'right');
  });
  y += altoLista + 24;

  /* Totales: son las sumas de las columnas de arriba. Delivery cobrable
     − Cobrado = Saldo del día. El delivery ya pagado en oficina se
     muestra aparte: no entra en el saldo. */
  _repRect(ctx, M, y, ancho, altoTotales - 24, 18, c.tarjeta);
  var ty = y + 52;
  _repTexto(ctx, 'Delivery cobrable', M + 28, ty, 24, c.tenue, 500);
  _repTexto(ctx, _repSoles(deliveryPorCobrar), M + ancho - 28, ty, 26, c.texto, 700, 'right');
  if (deliveryPrepagado > 0) {
    ty += 44;
    _repTexto(ctx, 'Delivery ya pagado por adelantado (no entra en el saldo)', M + 28, ty, 21, c.tenue, 500);
    _repTexto(ctx, _repSoles(deliveryPrepagado), M + ancho - 28, ty, 22, c.tenue, 600, 'right');
  }
  ty += 44;
  _repTexto(ctx, '− Cobrado al cliente (lo tiene Velox)', M + 28, ty, 24, c.tenue, 500);
  _repTexto(ctx, '− ' + _repSoles(tot.retenido), M + ancho - 28, ty, 26, c.texto, 700, 'right');

  var ts = _repTonoSaldo(tot.saldo);
  var by = ty + 32;
  _repRect(ctx, M + 20, by, ancho - 40, 128, 16, ts[1]);
  _repTexto(ctx, 'SALDO DEL DÍA  =  DELIVERY − COBRADO', M + 48, by + 44, 22, ts[0], 700);
  var leyenda = tot.saldo > 0.004 ? 'La tienda nos debe' : tot.saldo < -0.004 ? 'Le debemos a la tienda' : 'Saldo en cero';
  _repTexto(ctx, leyenda, M + 48, by + 88, 26, ts[0], 500);
  _repTexto(ctx, _repSoles(tot.saldo), M + ancho - 48, by + 96, 64, ts[0], 800, 'right');
  if (nPagadas) {
    var py = by + 128 + 46;
    var pag = parseFloat(tot.pagado_por_orden) || 0, pend = parseFloat(tot.pendiente) || 0;
    _repTexto(ctx, 'Ya pagado orden por orden (' + nPagadas + (nPagadas === 1 ? ' orden)' : ' órdenes)'), M + 28, py, 22, c.verde, 600);
    _repTexto(ctx, (pag > 0.004 ? 'nos pagaste ' : pag < -0.004 ? 'te pagamos ' : '') + _repSoles(pag), M + ancho - 28, py, 24, c.verde, 700, 'right');
    py += 48;
    var tp = _repTonoSaldo(pend);
    _repTexto(ctx, pend > 0.004 ? 'PENDIENTE: LA TIENDA NOS DEBE' : pend < -0.004 ? 'PENDIENTE: LE DEBEMOS A LA TIENDA' : 'PENDIENTE DEL DÍA',
      M + 28, py, 24, tp[0], 800);
    _repTexto(ctx, _repSoles(pend), M + ancho - 28, py, 30, tp[0], 800, 'right');
  }
  _repDibujarLineasCaja(ctx, lineasCaja, M, ancho, nPagadas ? by + 128 + 46 + 96 : by + 128 + 46);
  y += altoTotales;

  /* Pie */
  _repTexto(ctx, 'Generado el ' + _repAhoraLima(generadoEn) + '  ·  Velox Courier', W / 2, H - 36, 20, c.tenue, 400, 'center');

  return canvas;
}

/* ── botones y subida (compartidos por todos los reportes) ──
   Cada tipo de reporte se registra con la base de su ruta en la API
   y su función de dibujo. El del motorizado se registra en
   js/reporte-moto.js. Las rutas son <api><id>/reporte y
   <api><id>/reporte/subida. */
var _REP_TIPOS = {
  tienda: { api: '/caja/tiendas/', dibujar: function(d, t) { return dibujarReporteTienda(d, t); } },
};

function _repEsAdmin() {
  try { return (JSON.parse(localStorage.getItem('velox_usuario')) || {}).rol === 'admin'; }
  catch (e) { return false; }
}

function _repEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

/* HTML de los botones "Generar reporte dd/mm" / "Ver imagen" / "Copiar".
   Solo admin: para el resto devuelve ''. Al pintarse, pregunta si ya
   hay un reporte de ese día para mostrar su URL y "Copiar".
   Con diferido = true no pregunta sola: lo hace hidratarReportes(raiz)
   cuando el HTML ya está en la página. Es para las listas que arman su
   HTML cada pocos segundos y solo lo pintan si cambió (la Caja): así no
   se consulta a R2 en cada refresco. */
function _repBotonesHTML(tipo, idQuien, fecha, diferido, nombre, soloVer) {
  if (!_REP_TIPOS[tipo] || !idQuien || !fecha) return '';
  /* soloVer: solo "Ver imagen" si ya existe (el motorizado, su propio
     reporte; quién puede leerlo lo decide el servidor). Si no, admin. */
  if (!soloVer && !_repEsAdmin()) return '';
  var id = 'rep-' + tipo + '-' + idQuien + '-' + fecha;
  if (!diferido) setTimeout(function() { _repConsultarExistente(id); }, 0);
  if (soloVer) {
    return '<span id="' + id + '" class="reporte-tienda" data-tipo="' + _repEsc(tipo) + '" data-id="' + _repEsc(idQuien) + '" data-fecha="' + _repEsc(fecha) + '" ' +
        'data-nombre="' + _repEsc(nombre || '') + '" ' + (diferido ? 'data-rep-pendiente="1" ' : '') +
        'style="display:inline-flex;align-items:center;gap:6px">' +
        '<a data-rep="link" class="btn btn-sm" style="display:none"></a>' +
      '</span>';
  }
  return '<span id="' + id + '" class="reporte-tienda" data-tipo="' + _repEsc(tipo) + '" data-id="' + _repEsc(idQuien) + '" data-fecha="' + _repEsc(fecha) + '" ' +
      'data-nombre="' + _repEsc(nombre || '') + '" ' +
      (diferido ? 'data-rep-pendiente="1" ' : '') +
      'style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">' +
      '<button type="button" class="btn btn-sm" data-rep="generar" onclick="generarReporteTienda(this)" ' +
        'title="Crea una imagen del reporte del ' + _repEsc(_repDiaMes(fecha)) + ' y le da una URL para mandar">' +
        '<i class="ti ti-photo"></i> <span data-rep="texto">Generar reporte ' + _repEsc(_repDiaMes(fecha)) + '</span></button>' +
      /* "Ver imagen": abre el visor (js/visor-imagen.js); Ctrl+clic, otra pestaña */
      '<a data-rep="link" style="display:none;font-size:12px"></a>' +
      '<button type="button" class="btn btn-sm" data-rep="copiar" onclick="copiarUrlReporte(this)" style="display:none" title="Copiar la URL de la imagen">' +
        '<i class="ti ti-copy"></i> Copiar</button>' +
    '</span>';
}

/* Detalle de una tienda (js/clientes.js) */
window.botonesReporteTiendaHTML = function(idTienda, fecha, nombre) {
  return _repBotonesHTML('tienda', idTienda, fecha, false, nombre);
};

/* Pregunta por los botones diferidos que ya están pintados dentro de raiz */
window.hidratarReportes = function(raiz) {
  if (!raiz) return;
  raiz.querySelectorAll('.reporte-tienda[data-rep-pendiente]').forEach(function(cont) {
    cont.removeAttribute('data-rep-pendiente');
    _repConsultarExistente(cont.id);
  });
};

/* Base de las rutas del reporte del contenedor: '/api/caja/tiendas/15' */
function _repRutaBase(cont) {
  var cfg = _REP_TIPOS[cont.getAttribute('data-tipo')];
  return cfg ? API + cfg.api + cont.getAttribute('data-id') : null;
}

function _repMostrarUrl(cont, url, generadoEn) {
  var link = cont.querySelector('[data-rep="link"]');
  var copiar = cont.querySelector('[data-rep="copiar"]');
  var texto = cont.querySelector('[data-rep="texto"]');
  cont.setAttribute('data-url', url);
  if (link) {
    link.href = url;
    var nombre = cont.getAttribute('data-nombre');
    link.setAttribute('data-visor-url', url);
    link.setAttribute('data-visor-titulo', 'Reporte' + (nombre ? ' · ' + nombre : '') + ' · ' + _repDiaMes(cont.getAttribute('data-fecha')));
    link.textContent = 'Ver imagen' + (generadoEn ? ' (' + _repAhoraLima(new Date(generadoEn)).slice(-5) + ')' : '');
    link.style.display = '';
  }
  if (copiar) { copiar.style.display = ''; copiar.innerHTML = '<i class="ti ti-copy"></i> Copiar'; }
  if (texto) texto.textContent = 'Generar de nuevo';
}

async function _repConsultarExistente(id) {
  var cont = document.getElementById(id);
  var base = cont && _repRutaBase(cont);
  if (!base) return;
  try {
    var r = await fetch(base + '/reporte?fecha=' + cont.getAttribute('data-fecha'));
    if (!r.ok) return;
    var d = await r.json();
    if (d.reporte && d.reporte.url) _repMostrarUrl(cont, d.reporte.url, d.reporte.generado_en);
  } catch (e) { /* sin señal: queda solo "Generar reporte" */ }
}

function _repCanvasABlob(canvas) {
  return new Promise(function(resolve, reject) {
    canvas.toBlob(function(b) { b ? resolve(b) : reject(new Error('No se pudo armar la imagen')); }, 'image/png');
  });
}

var _repGenerando = false;

/* Arma la imagen del día y la sube a R2 (siempre el mismo archivo para
   ese tipo, id y día). La usan el botón "Generar reporte" y el WhatsApp
   de "Gestión / Motorizado" (que la genera si todavía no existe).
   datos: el JSON de /reporte si ya se trajo (si no, lo pide).
   → { url, generadoEn }. Tira Error con un mensaje para mostrar. */
async function _repGenerarYSubir(tipo, idQuien, fecha, datos) {
  var cfg = _REP_TIPOS[tipo];
  if (!cfg) throw new Error('Tipo de reporte desconocido');
  var base = API + cfg.api + idQuien;
  var blob = null;
  try {
    if (!datos) {
      var r = await fetch(base + '/reporte?fecha=' + fecha);
      datos = await r.json().catch(function() { return {}; });
      if (!r.ok) throw new Error(datos.error || 'No se pudieron traer los datos del día');
    }

    var ahora = new Date();
    blob = await _repCanvasABlob(cfg.dibujar(datos, ahora));

    var s = await fetch(base + '/reporte/subida', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fecha: fecha }),
    });
    var subida = await s.json().catch(function() { return {}; });
    if (!s.ok) throw new Error(subida.error || 'No se pudo preparar la subida');

    var put = await fetch(subida.uploadUrl, { method: 'PUT', headers: subida.headers, body: blob, credentials: 'omit' });
    if (!put.ok) throw new Error('R2 rechazó la imagen (HTTP ' + put.status + ')');
    return { url: subida.publicUrl, generadoEn: ahora.toISOString() };
  } catch (err) {
    /* Un PUT bloqueado por CORS llega como TypeError sin status */
    if (err instanceof TypeError && blob) {
      throw new Error('No se pudo subir la imagen a R2 (revisá que el CORS del bucket permita cache-control)');
    }
    throw err;
  }
}

/* Si hay botones de ese reporte pintados en la pantalla, que muestren
   la URL nueva (p. ej. después de generarlo desde el WhatsApp) */
function _repAvisarGenerado(tipo, idQuien, fecha, url, generadoEn) {
  var cont = document.getElementById('rep-' + tipo + '-' + idQuien + '-' + fecha);
  if (cont) _repMostrarUrl(cont, url, generadoEn);
}

window.generarReporteTienda = async function(btn) {
  var cont = btn && btn.closest('.reporte-tienda');
  if (!cont || _repGenerando) return;
  var tipo = cont.getAttribute('data-tipo');
  if (!_REP_TIPOS[tipo] || !_repRutaBase(cont)) return;
  var fecha = cont.getAttribute('data-fecha');
  var htmlBtn = btn.innerHTML;
  _repGenerando = true;
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader"></i> Generando...';

  try {
    var hecho = await _repGenerarYSubir(tipo, cont.getAttribute('data-id'), fecha);
    _repMostrarUrl(cont, hecho.url, hecho.generadoEn);
    if (typeof showNotif === 'function') showNotif('Reporte listo: copiá la URL con "Copiar"', 3500);
  } catch (err) {
    console.error('Reporte de tienda:', err);
    var msg = err && err.message ? err.message : 'Error';
    if (typeof showNotif === 'function') showNotif('No se generó el reporte: ' + msg, 7000);
  } finally {
    _repGenerando = false;
    btn.disabled = false;
    if (btn.innerHTML.indexOf('Generando') !== -1) btn.innerHTML = htmlBtn;
    if (cont.getAttribute('data-url')) {
      var t = btn.querySelector('[data-rep="texto"]');
      if (t) t.textContent = 'Generar de nuevo';
    }
  }
};

window.copiarUrlReporte = async function(btn) {
  var cont = btn && btn.closest('.reporte-tienda');
  var url = cont && cont.getAttribute('data-url');
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
  } catch (err) {
    /* Sin permiso de portapapeles (http por IP): a la antigua, como en js/accesos.js */
    var ta = document.createElement('textarea');
    ta.value = url;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* nada más que hacer */ }
    ta.remove();
  }
  btn.innerHTML = '<i class="ti ti-check"></i> Copiado';
};
