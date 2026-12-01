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
      return typeof _calificaDevolucion === 'function' && _calificaDevolucion(o.estado, o.condicionEspecial, o.devuelto);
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
   SIN INGRESO — el paquete se queda con el motorizado
   La oficina aprueba que el paquete NO entre al almacén: la orden sale
   de esta lista (como con "Devuelto"), pero sigue con el mismo moto
   para el día elegido (mañana por defecto). Lo decide y lo registra el
   servidor (PATCH /ordenes/:id/sin-ingreso, quién y cuándo, en el libro
   ALMACÉN); acá solo se pregunta.
   Solo reprogramado, no entregado y ausente (sin devolver), con moto y
   sin condición especial: un cancelado o un cambio / recojo / escoge
   talla tiene que volver a la tienda. El servidor lo vuelve a revisar.
════════════════════════════════════════════ */
var _SIN_INGRESO_DIAS_ADELANTE = 7;    /* igual que DIAS_REPARTO_ADELANTE del servidor */
var _sinIngEl = null, _sinIngEjecutando = false, _sinIngHistorial = false, _sinIngBoton = null;

function _sinIngHoyLima(dias) {
  var d = new Date(Date.now() + (dias || 0) * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(d);
}

function _sinIngEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _sinIngPermitido(o) {
  if (!o || !o.motorizado || o.condicionEspecial) return false;
  return o.estado === 'reprogramado' || o.estado === 'no-entregado' || (o.estado === 'ausente' && !o.devuelto);
}

function _celdaSinIngreso(o) {
  if (!_sinIngPermitido(o)) {
    var motivo = !o.motorizado ? 'Sin motorizado'
      : (o.condicionEspecial || o.estado === 'cancelado') ? 'Tiene que volver a la tienda: confirmala con "Devuelto"' : '';
    return '<span style="color:var(--color-text-tertiary)"' + (motivo ? ' title="' + _sinIngEsc(motivo) + '"' : '') + '>—</span>';
  }
  return '<button class="btn btn-sm btn-sin-ingreso" style="padding:4px 8px" ' +
    'title="El paquete se queda con ' + _sinIngEsc(o.motorizado) + ', sin entrar al almacén" ' +
    'data-codigo="' + _sinIngEsc(o.codigo) + '" data-cliente="' + _sinIngEsc(o.dest_nombre) + '" ' +
    'data-moto="' + _sinIngEsc(o.motorizado) + '" data-estado="' + _sinIngEsc(o.estado) + '" ' +
    'onclick="abrirSinIngreso(' + o.id + ', this)"><i class="ti ti-motorbike"></i> Confirmar</button>';
}

window.abrirSinIngreso = function(ordenId, btn) {
  if (_sinIngEl) return;
  _sinIngBoton = btn || null;
  var d = (btn && btn.dataset) || {};
  var manana = _sinIngHoyLima(1), hoy = _sinIngHoyLima(0), max = _sinIngHoyLima(_SIN_INGRESO_DIAS_ADELANTE);
  var detalleAusente = d.estado === 'ausente'
    ? '<div style="font-size:12px;margin-top:4px">Se crea la orden de reintento, ya asignada a ' + _sinIngEsc(d.moto) + '.</div>'
    : '';

  var el = document.createElement('div');
  el.id = 'confirmar-sin-ingreso';
  el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.40);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  el.innerHTML =
    '<div role="alertdialog" aria-modal="true" aria-labelledby="sin-ing-titulo" aria-describedby="sin-ing-texto" ' +
         'style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:24px;width:440px;max-width:100%;box-shadow:var(--shadow-lg)">' +
      '<div id="sin-ing-titulo" style="font-size:16px;font-weight:600;margin-bottom:10px">' +
        '<i class="ti ti-motorbike" aria-hidden="true"></i> Sin ingreso a almacén</div>' +
      '<div style="font-size:13px;color:var(--color-text-secondary);background:var(--color-bg-secondary);padding:8px 12px;border-radius:var(--radius-md);margin-bottom:12px">' +
        '<strong>#' + _sinIngEsc(d.codigo) + '</strong>' + (d.cliente ? ' · ' + _sinIngEsc(d.cliente) : '') +
        '<div>El paquete se queda con <strong>' + _sinIngEsc(d.moto) + '</strong>.</div>' + detalleAusente +
      '</div>' +
      '<div id="sin-ing-texto" style="font-size:14px;line-height:1.5;margin-bottom:14px">' +
        'Estás aprobando un pedido sin ingreso a almacén. ¿Confirmás?</div>' +
      '<label style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--color-text-secondary)">' +
        'Fecha de reparto' +
        '<input type="date" id="sin-ing-fecha" class="search-box" style="width:auto" value="' + manana + '" min="' + hoy + '" max="' + max + '" />' +
      '</label>' +
      '<div id="sin-ing-error" role="alert" style="display:none;font-size:13px;color:var(--color-red-text);margin-top:10px"></div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:18px">' +
        '<button type="button" class="btn btn-sin-ingreso" id="sin-ing-confirmar">Confirmar</button>' +
        '<button type="button" class="btn btn-primary" id="sin-ing-cancelar">Cancelar</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(el);
  _sinIngEl = el;
  _sinIngEjecutando = false;

  /* Tocar afuera (el fondo, no la tarjeta) = cancelar */
  el.addEventListener('click', function(e) {
    if (e.target === el && !_sinIngEjecutando) _cerrarSinIngreso(false);
  });
  document.addEventListener('keydown', _teclaSinIngreso, true);
  /* Botón atrás del celular: entrada propia en el historial (como el visor) */
  try { history.pushState({ confirmarSinIngreso: true }, ''); _sinIngHistorial = true; } catch (e) {}

  var btnCancelar = document.getElementById('sin-ing-cancelar');
  var btnConfirmar = document.getElementById('sin-ing-confirmar');
  btnCancelar.onclick = function() { if (!_sinIngEjecutando) _cerrarSinIngreso(false); };
  btnConfirmar.onclick = function() { _confirmarSinIngreso(ordenId); };
  btnCancelar.focus();
};

async function _confirmarSinIngreso(ordenId) {
  if (_sinIngEjecutando || !_sinIngEl) return;      /* doble toque */
  var inp = document.getElementById('sin-ing-fecha');
  var err = document.getElementById('sin-ing-error');
  var btnCancelar = document.getElementById('sin-ing-cancelar');
  var btnConfirmar = document.getElementById('sin-ing-confirmar');
  var fecha = inp ? inp.value : '';
  err.style.display = 'none';
  if (!fecha) {
    err.textContent = 'Elegí la fecha de reparto.';
    err.style.display = 'block';
    return;
  }

  _sinIngEjecutando = true;
  btnConfirmar.disabled = true;
  btnCancelar.disabled = true;
  inp.disabled = true;
  btnConfirmar.innerHTML = '<i class="ti ti-loader"></i> Guardando…';
  var cerrar = false, aviso = '';
  try {
    var r = await fetch(API + '/ordenes/' + ordenId + '/sin-ingreso', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fechaReparto: fecha }),
    });
    var datos = {};
    try { datos = await r.json(); } catch (e) {}
    if (r.ok) {
      cerrar = true;
      aviso = '#' + datos.codigo + ': queda con ' + datos.motorizado + ' para el ' +
        fecha.split('-').reverse().slice(0, 2).join('/') + ' (sin ingreso a almacén)';
    } else if (r.status === 409 || (r.status === 400 && /ya no está pendiente/.test(datos.error || ''))) {
      /* Otro usuario ya la movió: se cierra y se repinta la lista */
      cerrar = true;
      aviso = datos.error || 'La orden ya cambió';
    } else {
      err.textContent = datos.error || 'No se pudo guardar. Probá de nuevo.';
      err.style.display = 'block';
    }
  } catch (e) {
    err.textContent = 'Sin conexión: no se guardó nada. Probá de nuevo.';
    err.style.display = 'block';
  }
  _sinIngEjecutando = false;
  if (cerrar) {
    _cerrarSinIngreso(false);
    if (typeof showNotif === 'function') showNotif(aviso, 5000);
    if (typeof _recargarTablaPendienteDevolucion === 'function') _recargarTablaPendienteDevolucion();
  } else if (_sinIngEl) {
    btnConfirmar.disabled = false;
    btnCancelar.disabled = false;
    inp.disabled = false;
    btnConfirmar.textContent = 'Confirmar';
    btnCancelar.focus();
  }
}

function _cerrarSinIngreso(porAtras) {
  if (!_sinIngEl) return;
  _sinIngEl.remove();
  _sinIngEl = null;
  document.removeEventListener('keydown', _teclaSinIngreso, true);
  if (_sinIngHistorial) {
    _sinIngHistorial = false;
    if (!porAtras) history.back();          /* saca la entrada que agregamos */
  }
  if (_sinIngBoton && document.body.contains(_sinIngBoton)) _sinIngBoton.focus();
  _sinIngBoton = null;
}

function _teclaSinIngreso(e) {
  if (e.key === 'Escape' && _sinIngEl) {
    e.preventDefault();
    e.stopPropagation();
    if (!_sinIngEjecutando) _cerrarSinIngreso(false);
  }
}

window.addEventListener('popstate', function() {
  if (_sinIngEl) {
    _sinIngHistorial = false;
    if (!_sinIngEjecutando) _cerrarSinIngreso(true);
  }
});
