/* ============================================================
   pendiente-devolucion.js — Página "Pendiente devolución"
   Reutiliza _calificaDevolucion (js/motorizados.js) y
   _filaOrdenPedido (js/pedidos.js): esta página no filtra ni
   arma las filas por su cuenta, así no queda una segunda copia
   de esa lógica que se pueda desincronizar de "Todos los pedidos".

   initPendienteDevolucion() — entrada desde el menú: arma los
   comboboxes de filtro (una sola vez) y carga la tabla.
   _recargarTablaPendienteDevolucion() — solo recarga los datos;
   la usan las confirmaciones de devolución para refrescar esta
   página en vivo sin volver a armar los comboboxes (si no,
   quedarían duplicados en cada refresco).

   Refresco suave (como "Todos los pedidos"): el "Cargando..." y el
   mensaje de error solo se ven en la carga inicial. Después se traen
   los datos y recién ahí se cambian las filas, de una vez; si nada
   cambió, la tabla no se toca (no se mueve el scroll ni lo que se
   está por tocar), y si falla la red queda como estaba.
   ============================================================ */

var _ultimoHtmlPendienteDevolucion = null;

window.initPendienteDevolucion = async function() {
  if (typeof _cargarCatalogos === 'function') await _cargarCatalogos();
  _initFiltrosPendienteDevolucion();
  await _recargarTablaPendienteDevolucion({ inicial: true });

  if (typeof iniciarRefrescoAutomatico === 'function') {
    iniciarRefrescoAutomatico('tbody-pendiente-devolucion', _recargarTablaPendienteDevolucion);
  }
};

function _initFiltrosPendienteDevolucion() {
  if (typeof initComboBuscable !== 'function') return;

  initComboBuscable('f-filtro-tienda-pendiente-devolucion', function() {
    return typeof opcionesFiltroTiendas === 'function' ? opcionesFiltroTiendas('chk-inactivos-pendiente-devolucion') : [];
  }, function() { filtrarTablaPendienteDevolucion(); });

  initComboBuscable('f-filtro-motorizado-pendiente-devolucion', function() {
    return typeof opcionesFiltroMotorizados === 'function' ? opcionesFiltroMotorizados('chk-inactivos-pendiente-devolucion') : [];
  }, function() { filtrarTablaPendienteDevolucion(); });
}

/**
 * @param {{inicial: boolean}} [opciones] - inicial = entrada a la
 *   página: muestra "Cargando..." y, si falla, el error. Sin esto
 *   (refresco automático, después de confirmar) no se ve nada de eso.
 */
window._recargarTablaPendienteDevolucion = async function(opciones) {
  var inicial = !!(opciones && opciones.inicial);
  var tbody = document.getElementById('tbody-pendiente-devolucion');
  if (!tbody) return;

  if (inicial) {
    _ultimoHtmlPendienteDevolucion = null;
    tbody.innerHTML = '<tr><td colspan="16" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">' +
      '<i class="ti ti-loader"></i> Cargando...</td></tr>';
  }

  var html;
  try {
    var r = await fetch('/api/ordenes');
    if (!r.ok) throw new Error('No se pudieron cargar las órdenes');
    var ordenes = await r.json();

    var filtradas = ordenes.filter(function(o) {
      return typeof _calificaDevolucion === 'function' && _calificaDevolucion(o.estado, o.condicionEspecial, o.devuelto, o.no_salio);
    });

    var elTotal = document.getElementById('total-pendiente-devolucion');
    if (elTotal) elTotal.textContent = filtradas.length + (filtradas.length === 1 ? ' orden' : ' órdenes');

    if (filtradas.length === 0) {
      html =
        '<tr><td colspan="16" style="padding:0;border:none">' +
          '<div class="empty-state">' +
            '<div class="empty-state-icon"><i class="ti ti-circle-check"></i></div>' +
            '<div class="empty-state-title">No hay nada pendiente</div>' +
            '<div class="empty-state-sub">Ninguna orden necesita confirmar devolución ni tiene condición especial en este momento.</div>' +
          '</div>' +
        '</td></tr>';
    } else {
      html = filtradas.map(function(o) { return _filaOrdenPedido(o, { sinIngreso: true }); }).join('');
    }
  } catch (err) {
    if (inicial) {
      tbody.innerHTML = '<tr><td colspan="16" style="text-align:center;padding:24px;color:#A32D2D">Error al cargar las órdenes.</td></tr>';
    }
    return;
  }

  /* Nada cambió desde el último pintado: no se toca la tabla */
  if (html === _ultimoHtmlPendienteDevolucion) return;
  _ultimoHtmlPendienteDevolucion = html;
  tbody.innerHTML = html;

  if (typeof filtrarTablaPendienteDevolucion === 'function') filtrarTablaPendienteDevolucion();
};

/* ════════════════════════════════════════════
   SIN INGRESO — botón AMARILLO: el paquete se queda con el motorizado
   La oficina aprueba que el paquete NO entre al almacén: la orden sale de
   esta lista y sigue con el mismo moto. Sin foto ni fecha para elegir:
   sale el día siguiente a su reparto, nunca antes de hoy (lo calcula el
   servidor, PATCH /ordenes/:id/sin-ingreso; la ventana lo muestra con
   fechaSalidaSiguienteLima, la misma regla). Queda en el libro ALMACÉN
   (quién y cuándo) y en la tabla "Sin ingreso" de la página Almacén.
   Solo reprogramado, no entregado y ausente (sin devolver), con moto y
   sin condición especial: un cancelado o un cambio / recojo / escoge
   talla tiene que volver a la tienda. El servidor lo vuelve a revisar.
════════════════════════════════════════════ */
function _sinIngPermitido(o) {
  if (!o || !o.motorizado || o.condicionEspecial) return false;
  return o.estado === 'reprogramado' || o.estado === 'no-entregado' || (o.estado === 'ausente' && !o.devuelto);
}

function _celdaSinIngreso(o) {
  if (!_sinIngPermitido(o)) {
    var motivo = !o.motorizado ? 'Sin motorizado'
      : (o.condicionEspecial || o.estado === 'cancelado') ? 'Tiene que volver a la tienda: confirmala con "Devuelto"' : '';
    return '<span style="color:var(--color-text-tertiary)"' + (motivo ? ' title="' + escHTML(motivo) + '"' : '') + '>—</span>';
  }
  return '<button class="btn btn-sm btn-sin-ingreso" style="padding:4px 8px" ' +
    'title="El paquete se queda con ' + escHTML(o.motorizado) + ', sin entrar al almacén" ' +
    atributosOrdenVentana(o) + ' onclick="abrirSinIngreso(' + o.id + ', this)"><i class="ti ti-motorbike"></i> Confirmar</button>';
}

/* Texto de la nueva fecha de entrega (también lo usa "Devuelto") */
function _textoFechaSalida(fechaReparto) {
  var f = fechaSalidaSiguienteLima(fechaReparto);
  if (!f.ajustada) {
    return 'Nueva fecha de entrega: <strong>' + fechaCortaDia(f.fecha) + '</strong>' +
      (fechaReparto ? ' (salió el ' + fechaCortaDia(fechaReparto) + ').' : '.');
  }
  return '<span style="color:var(--color-amber-text)">Nueva fecha de entrega: <strong>hoy, ' + fechaCortaDia(f.fecha) + '</strong>. ' +
    'Salió el ' + fechaCortaDia(fechaReparto) + ' y el día siguiente ya pasó, así que sale hoy.</span>';
}

window.abrirSinIngreso = function(ordenId, btn) {
  var d = (btn && btn.dataset) || {};
  abrirVentanaConfirmar({
    titulo: 'Sin ingreso a almacén',
    icono: 'ti-motorbike',
    botonOrigen: btn,
    infoHTML: '<strong>#' + escHTML(d.codigo) + '</strong>' + (d.cliente ? ' · ' + escHTML(d.cliente) : '') +
      '<div>El paquete se queda con <strong>' + escHTML(d.moto) + '</strong>.</div>' +
      (d.estado === 'ausente' ? '<div style="font-size:12px;margin-top:4px">Se crea la orden de reintento, ya asignada a ' + escHTML(d.moto) + '.</div>' : ''),
    cuerpoHTML: '<div style="margin-bottom:10px">Estás aprobando un pedido sin ingreso a almacén. ¿Confirmás?</div>' +
      '<div style="font-size:13px">' + _textoFechaSalida(d.fechaReparto) + '</div>',
    textoConfirmar: 'Confirmar',
    claseConfirmar: 'btn-sin-ingreso',
    onConfirmar: async function() {
      var r = await fetch(API + '/ordenes/' + ordenId + '/sin-ingreso', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      var datos = await r.json().catch(function() { return {}; });
      if (r.ok) {
        _recargarTablaPendienteDevolucion();
        return { cerrar: true, aviso: '#' + datos.codigo + ': queda con ' + datos.motorizado + ' para el ' +
          fechaCortaDia(datos.fechaReparto) + ' (sin ingreso a almacén)' };
      }
      if (r.status === 409 || (r.status === 400 && /ya no está pendiente/.test(datos.error || ''))) {
        _recargarTablaPendienteDevolucion();
        return { cerrar: true, aviso: datos.error || 'La orden ya cambió' };
      }
      return { error: datos.error };
    },
  });
};
