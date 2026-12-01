/* ============================================================
   almacen.js — Página "Almacén" (libro de custodia; admin y operador)

   Muestra, de GET /api/almacen, los paquetes que hoy están en el
   almacén o con un motorizado (uno por paquete: un ausente y su
   reintento son el mismo). El servidor decide dónde está cada uno
   (server/almacen.js); acá solo se filtra y se pinta.
   · Cuadros: en almacén, con motorizados y "más de N días" (N lo manda
     el servidor: DIAS_ALERTA_ALMACEN). Tocarlos filtra la tabla.
   · Tabla con filtros locales (no se comparten entre usuarios).
   · "Paquetes por motorizado": lo que tiene cada moto, con sus días; los
     "Sin ingreso" resaltados.
   · Historial de un paquete: GET /api/almacen/paquetes/:id/historial.
   Refresco cada 8 s; si nada cambió, no se repinta.
   ============================================================ */

var _almDatos = null;          /* { dias_alerta, hoy, paquetes } */
var _almFirma = null;
var _almSoloViejos = false;

var _ALM_MOTIVOS = {
  sin_asignar:           'Sin asignar',
  asignado:              'En reparto',
  reprogramado:          'Reprogramado',
  no_entregado:          'No entregado',
  ausente:               'Ausente',
  cancelado:             'Cancelado',
  cambio:                'Cambio',
  recojo:                'Recojo',
  escoge_talla:          'Escoge talla',
  sin_ingreso:           'Sin ingreso',
  ausente_sin_reintento: 'Ausente sin reintento (revisar)',
  devuelto:              'Devuelto',
  recojo_pendiente:      'Recojo por hacer',
};
var _ALM_LUGAR = { almacen: 'Almacén', moto: 'Motorizado', cliente: 'Cliente', tienda: 'Tienda',
                   traspasada: 'Pasó al reintento', sin_paquete: 'Sin paquete', anulada: 'Anulada' };
var _ALM_TIPO = { carga_inicial: 'Estado al instalar', entrada: 'Entrada', salida: 'Salida',
                  cambio_moto: 'Cambio de motorizado', sin_ingreso: 'Sin ingreso', traspaso: 'Traspaso',
                  correccion: 'Corrección' };

function _almEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function _almNorm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
function _almMotivo(m) { return _ALM_MOTIVOS[m] || (m ? m.replace(/_/g, ' ') : '—'); }
/* 'YYYY-MM-DD HH:mm' → 'dd/mm HH:mm' */
function _almFecha(f) {
  if (!f) return '';
  var p = f.split(' '), d = p[0].split('-');
  return d[2] + '/' + d[1] + (p[1] ? ' ' + p[1] : '');
}
function _almEsViejo(p) {
  return p.dias != null && p.dias > _almDatos.dias_alerta;
}

function _almBadgeMotivo(m) {
  var clase = m === 'sin_ingreso' ? 'alm-motivo-sin-ingreso'
    : (m === 'ausente_sin_reintento' ? 'alm-motivo-revisar' : '');
  return '<span class="alm-motivo ' + clase + '">' + _almEsc(_almMotivo(m)) + '</span>';
}
function _almDias(p) {
  if (p.dias == null) {
    return '<span style="color:var(--color-text-tertiary)" title="Estaba así al instalar el almacén: no se sabe desde cuándo">sin dato</span>';
  }
  var txt = p.dias + (p.dias === 1 ? ' día' : ' días');
  return _almEsViejo(p) ? '<strong style="color:var(--color-red-text)">' + txt + '</strong>' : txt;
}

window.initAlmacen = async function() {
  _almDatos = null;
  _almFirma = null;
  _almSoloViejos = false;
  var tbody = document.getElementById('tbody-almacen');
  if (tbody) tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--color-text-tertiary)"><i class="ti ti-loader"></i> Cargando...</td></tr>';
  await _recargarAlmacen(true);
  if (typeof iniciarRefrescoAutomatico === 'function') iniciarRefrescoAutomatico('tbody-almacen', _recargarAlmacen);
};

async function _recargarAlmacen(inicial) {
  try {
    var r = await fetch(API + '/almacen');
    if (!r.ok) throw new Error('No se pudo leer el almacén');
    var datos = await r.json();
    var firma = JSON.stringify(datos);
    if (firma === _almFirma) return;              /* nada cambió: no se toca la pantalla */
    _almFirma = firma;
    _almDatos = datos;
    _almOpcionesFiltros();
    pintarAlmacen();
  } catch (err) {
    if (inicial === true) {
      var tbody = document.getElementById('tbody-almacen');
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--color-red-text)">Error al cargar el almacén.</td></tr>';
    }
  }
}

/* Motivos y tiendas que hay hoy (conserva lo elegido) */
function _almOpcionesFiltros() {
  var paqs = _almDatos.paquetes;
  var llenar = function(id, valores, etiqueta, primera) {
    var sel = document.getElementById(id);
    if (!sel) return;
    var actual = sel.value;
    sel.innerHTML = '<option value="">' + primera + '</option>' + valores.map(function(v) {
      return '<option value="' + _almEsc(v) + '">' + _almEsc(etiqueta(v)) + '</option>';
    }).join('');
    if (actual && valores.indexOf(actual) >= 0) sel.value = actual;
  };
  var motivos = [], tiendas = [];
  paqs.forEach(function(p) {
    if (p.motivo && motivos.indexOf(p.motivo) < 0) motivos.push(p.motivo);
    if (p.tienda && tiendas.indexOf(p.tienda) < 0) tiendas.push(p.tienda);
  });
  motivos.sort(function(a, b) { return _almMotivo(a).localeCompare(_almMotivo(b)); });
  tiendas.sort(function(a, b) { return a.localeCompare(b); });
  llenar('f-motivo-almacen', motivos, _almMotivo, 'Todos los motivos');
  llenar('f-tienda-almacen', tiendas, function(t) { return t; }, 'Todas las tiendas');

  var n = _almDatos.dias_alerta;
  var chip = document.getElementById('f-viejos-almacen');
  if (chip) chip.textContent = 'Más de ' + n + ' días';
  var lab = document.getElementById('kpi-alm-viejos-label');
  if (lab) lab.textContent = 'Más de ' + n + ' días';
}

function _almFiltrados() {
  var q = _almNorm((document.getElementById('f-buscar-almacen') || {}).value).trim().split(/\s+/).filter(Boolean);
  var donde = (document.getElementById('f-donde-almacen') || {}).value || '';
  var motivo = (document.getElementById('f-motivo-almacen') || {}).value || '';
  var tienda = (document.getElementById('f-tienda-almacen') || {}).value || '';
  return _almDatos.paquetes.filter(function(p) {
    if (donde && p.custodia !== donde) return false;
    if (motivo && p.motivo !== motivo) return false;
    if (tienda && p.tienda !== tienda) return false;
    if (_almSoloViejos && !_almEsViejo(p)) return false;
    if (q.length) {
      var texto = _almNorm([p.codigo, p.codigo_original, p.destinatario, p.distrito, p.tienda, p.motorizado, _almMotivo(p.motivo)].join(' '));
      return q.every(function(w) { return texto.indexOf(w) >= 0; });
    }
    return true;
  });
}

window.pintarAlmacen = function() {
  if (!_almDatos) return;
  var paqs = _almDatos.paquetes;

  /* Cuadros: siempre el total (no dependen de los filtros) */
  var set = function(id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };
  set('kpi-alm-almacen', paqs.filter(function(p) { return p.custodia === 'almacen'; }).length);
  set('kpi-alm-moto', paqs.filter(function(p) { return p.custodia === 'moto'; }).length);
  set('kpi-alm-viejos', paqs.filter(_almEsViejo).length);

  var chip = document.getElementById('f-viejos-almacen');
  if (chip) { chip.classList.toggle('active', _almSoloViejos); chip.setAttribute('aria-pressed', _almSoloViejos ? 'true' : 'false'); }

  var lista = _almFiltrados();
  set('total-almacen', lista.length + (lista.length === 1 ? ' paquete' : ' paquetes'));
  var tbody = document.getElementById('tbody-almacen');
  if (tbody) {
    tbody.innerHTML = lista.length ? lista.map(_almFila).join('') :
      '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--color-text-tertiary)">' +
      (paqs.length ? 'Ningún paquete con esos filtros.' : 'No hay paquetes en el almacén ni con los motorizados.') + '</td></tr>';
  }
  _almPintarPorMoto();
};

function _almFila(p) {
  var codigo = '<strong>#' + _almEsc(p.codigo) + '</strong>' +
    (p.codigo_original ? '<div style="font-size:11px;color:var(--color-text-tertiary)">reintento de #' + _almEsc(p.codigo_original) + '</div>' : '');
  var donde = p.custodia === 'moto'
    ? '<span class="alm-lugar alm-lugar-moto"><i class="ti ti-motorbike" aria-hidden="true"></i> ' + _almEsc(p.motorizado) + '</span>'
    : '<span class="alm-lugar"><i class="ti ti-building-warehouse" aria-hidden="true"></i> Almacén</span>';
  return '<tr' + (_almEsViejo(p) ? ' class="alm-viejo"' : '') + '>' +
    '<td>' + codigo + '</td>' +
    '<td>' + _almEsc(p.tienda) + '</td>' +
    '<td>' + _almEsc(p.destinatario || '—') + '</td>' +
    '<td>' + _almEsc(p.distrito || '—') + '</td>' +
    '<td>' + _almBadgeMotivo(p.motivo) + '</td>' +
    '<td>' + donde + '</td>' +
    '<td style="white-space:nowrap">' + (p.desde ? _almFecha(p.desde) : '<span style="color:var(--color-text-tertiary)">sin dato</span>') + '</td>' +
    '<td style="white-space:nowrap">' + _almDias(p) + '</td>' +
    '<td><button class="btn btn-sm" onclick="abrirHistorialPaquete(' + Number(p.id_paquete) + ')"><i class="ti ti-history"></i> Historial</button></td>' +
  '</tr>';
}

/* Lo que tiene cada motorizado (no depende de los filtros de la tabla) */
function _almPintarPorMoto() {
  var cont = document.getElementById('alm-por-moto');
  if (!cont) return;
  var grupos = {};
  _almDatos.paquetes.forEach(function(p) {
    if (p.custodia !== 'moto') return;
    var k = p.motorizado || '—';
    (grupos[k] = grupos[k] || []).push(p);
  });
  var nombres = Object.keys(grupos).sort(function(a, b) { return grupos[b].length - grupos[a].length || a.localeCompare(b); });
  if (!nombres.length) {
    cont.innerHTML = '<div style="color:var(--color-text-tertiary);font-size:13px">Ningún motorizado tiene paquetes.</div>';
    return;
  }
  cont.innerHTML = nombres.map(function(n) {
    var ps = grupos[n].slice().sort(function(a, b) { return (b.dias == null ? -1 : b.dias) - (a.dias == null ? -1 : a.dias); });
    var sinIng = ps.filter(function(p) { return p.motivo === 'sin_ingreso'; }).length;
    var viejos = ps.filter(_almEsViejo).length;
    return '<div class="alm-moto">' +
      '<div class="alm-moto-cab"><strong>' + _almEsc(n) + '</strong> · ' + ps.length + (ps.length === 1 ? ' paquete' : ' paquetes') +
        (sinIng ? ' <span class="alm-motivo alm-motivo-sin-ingreso">' + sinIng + ' sin ingreso</span>' : '') +
        (viejos ? ' <span class="alm-motivo alm-motivo-revisar">' + viejos + ' de más de ' + _almDatos.dias_alerta + ' días</span>' : '') +
      '</div>' +
      '<div class="alm-moto-lista">' + ps.map(function(p) {
        return '<button type="button" class="alm-paq' + (p.motivo === 'sin_ingreso' ? ' alm-paq-sin-ingreso' : '') + (_almEsViejo(p) ? ' alm-paq-viejo' : '') + '" ' +
          'onclick="abrirHistorialPaquete(' + Number(p.id_paquete) + ')" title="Ver el historial">' +
          '<strong>#' + _almEsc(p.codigo) + '</strong> · ' + _almEsc(_almMotivo(p.motivo)) + ' · ' +
          (p.dias == null ? 'sin dato' : p.dias + (p.dias === 1 ? ' día' : ' días')) +
        '</button>';
      }).join('') + '</div>' +
    '</div>';
  }).join('');
}

window.filtroRapidoAlmacen = function(que) {
  var donde = document.getElementById('f-donde-almacen');
  if (que === 'viejos') {
    _almSoloViejos = true;
    if (donde) donde.value = '';
  } else {
    _almSoloViejos = false;
    if (donde) donde.value = que;
  }
  pintarAlmacen();
};

window.alternarViejosAlmacen = function() {
  _almSoloViejos = !_almSoloViejos;
  pintarAlmacen();
};

/* ── Historial de un paquete (ventana; Esc, afuera o atrás la cierran) ── */
var _almHistEl = null, _almHistHistorial = false;

window.abrirHistorialPaquete = async function(idPaquete) {
  if (_almHistEl) return;
  var el = document.createElement('div');
  el.id = 'alm-historial';
  el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.40);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  el.innerHTML =
    '<div role="dialog" aria-modal="true" aria-labelledby="alm-hist-titulo" ' +
         'style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:20px;width:560px;max-width:100%;max-height:85vh;overflow-y:auto;box-shadow:var(--shadow-lg)">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px">' +
        '<span id="alm-hist-titulo" style="font-size:16px;font-weight:600"><i class="ti ti-history" aria-hidden="true"></i> Historial del paquete</span>' +
        '<button type="button" id="alm-hist-cerrar" aria-label="Cerrar" style="background:none;border:none;cursor:pointer;font-size:20px;color:var(--color-text-secondary);line-height:1"><i class="ti ti-x"></i></button>' +
      '</div>' +
      '<div id="alm-hist-cuerpo" style="font-size:13px;color:var(--color-text-tertiary)"><i class="ti ti-loader"></i> Cargando...</div>' +
    '</div>';
  document.body.appendChild(el);
  _almHistEl = el;
  el.addEventListener('click', function(e) { if (e.target === el) _cerrarHistorialPaquete(false); });
  document.addEventListener('keydown', _teclaHistorialPaquete, true);
  try { history.pushState({ historialPaquete: true }, ''); _almHistHistorial = true; } catch (e) {}
  var btnCerrar = document.getElementById('alm-hist-cerrar');
  btnCerrar.onclick = function() { _cerrarHistorialPaquete(false); };
  btnCerrar.focus();

  var cuerpo = document.getElementById('alm-hist-cuerpo');
  try {
    var r = await fetch(API + '/almacen/paquetes/' + idPaquete + '/historial');
    var d = await r.json();
    if (!r.ok) throw new Error(d.error || 'No se pudo leer el historial');
    if (cuerpo && document.body.contains(cuerpo)) cuerpo.outerHTML = _almHistorialHTML(d);
  } catch (err) {
    if (cuerpo && document.body.contains(cuerpo)) {
      cuerpo.style.color = 'var(--color-red-text)';
      cuerpo.textContent = err.message;
    }
  }
};

function _almHistorialHTML(d) {
  var ordenes = d.ordenes.map(function(o) {
    return '<div><strong>#' + _almEsc(o.codigo) + '</strong> · ' + _almEsc(o.tienda) + ' · ' + _almEsc(o.destinatario || '—') +
      ' <span style="color:var(--color-text-tertiary)">(' + _almEsc(_ALM_LUGAR[o.custodia] || o.custodia || '—') + ')</span></div>';
  }).join('');
  var movs = d.movimientos.length ? d.movimientos.map(function(m) {
    var trayecto = (m.de ? _ALM_LUGAR[m.de] || m.de : 'Nuevo') + ' → ' + (_ALM_LUGAR[m.a] || m.a);
    var detalle = [];
    if (m.motorizado) detalle.push('<i class="ti ti-motorbike" aria-hidden="true"></i> ' + _almEsc(m.motorizado));
    if (m.motivo) detalle.push(_almEsc(_almMotivo(m.motivo)));
    if (m.nota) detalle.push(_almEsc(m.nota));
    return '<li class="alm-mov' + (m.tipo === 'sin_ingreso' ? ' alm-mov-sin-ingreso' : '') + '">' +
      '<div class="alm-mov-cab"><strong>' + _almEsc(_ALM_TIPO[m.tipo] || m.tipo) + '</strong> · ' + _almEsc(trayecto) +
        '<span class="alm-mov-fecha">' + _almEsc(_almFecha(m.creado_en)) + '</span></div>' +
      '<div class="alm-mov-det">#' + _almEsc(m.codigo) + (detalle.length ? ' · ' + detalle.join(' · ') : '') +
        ' · ' + (m.usuario ? 'por ' + _almEsc(m.usuario) : 'sistema') + '</div>' +
    '</li>';
  }).join('') : '<li style="color:var(--color-text-tertiary)">Sin movimientos.</li>';
  return '<div style="font-size:13px;line-height:1.6;background:var(--color-bg-secondary);padding:8px 12px;border-radius:var(--radius-md);margin-bottom:12px">' + ordenes + '</div>' +
    '<ol class="alm-movs">' + movs + '</ol>';
}

function _cerrarHistorialPaquete(porAtras) {
  if (!_almHistEl) return;
  _almHistEl.remove();
  _almHistEl = null;
  document.removeEventListener('keydown', _teclaHistorialPaquete, true);
  if (_almHistHistorial) {
    _almHistHistorial = false;
    if (!porAtras) history.back();
  }
}

function _teclaHistorialPaquete(e) {
  if (e.key === 'Escape' && _almHistEl) {
    e.preventDefault();
    e.stopPropagation();
    _cerrarHistorialPaquete(false);
  }
}

window.addEventListener('popstate', function() {
  if (_almHistEl) { _almHistHistorial = false; _cerrarHistorialPaquete(true); }
});
