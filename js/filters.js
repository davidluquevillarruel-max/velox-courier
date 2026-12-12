/* ============================================================
   filters.js — Filtros combinados de tablas de órdenes
   Una sola función genérica (filtrarTablaOrdenes) sirve para las
   3 tablas que muestran órdenes (Todos los pedidos, Pendiente
   devolución, Devolución Tienda) — cada página solo le dice qué
   filtros tiene y en qué columna está cada dato. Todos los
   filtros activos se combinan con "Y": cada uno recorta sobre lo
   que dejaron los demás, en vez de pisarse entre sí.
   ============================================================ */

/**
 * @param {object} cfg
 * @param {string} cfg.tableId   - id de la <table> a filtrar
 * @param {number} cfg.minCols   - mínimo de <td> para considerar
 *        que es una fila real (si tiene menos, es la fila de
 *        "sin resultados" y se deja tal cual)
 * @param {object} cfg.cols      - índice (0-based) de cada columna
 *        que esta tabla tenga: tienda, motorizado, estado,
 *        condicion, devuelto, subestado
 * @param {string} [cfg.idTexto]      - input de búsqueda libre
 * @param {string} [cfg.idTienda]     - combobox de tienda
 * @param {string} [cfg.idMoto]       - combobox de motorizado
 * @param {string} [cfg.idEstado]     - select de estado
 * @param {string} [cfg.idOrigen]     - select de origen (mira data-origen)
 * @param {string} [cfg.idCondicion]  - checkbox "con condición especial"
 * @param {string} [cfg.idPendiente]  - checkbox "pendientes de devolución"
 * @param {string} [cfg.idSubestado]  - select de sub-estado
 * @param {string} [cfg.idSinAsignar] - chip "Sin asignar" (activo =
 *        aria-pressed="true"); mira el data-sin-asignar de cada fila
 * @param {string} [cfg.idCuentaSinAsignar] - dónde va la cuenta del
 *        chip: las sin asignar que pasan TODOS los demás filtros (lo que
 *        se vería al prenderlo)
 */
function filtrarTablaOrdenes(cfg) {
  var val = function(id) { var el = document.getElementById(id); return el ? el.value : ''; };
  var chk = function(id) { var el = document.getElementById(id); return el ? el.checked : false; };

  var texto      = cfg.idTexto     ? val(cfg.idTexto).toLowerCase().trim() : '';
  var tienda     = cfg.idTienda    ? val(cfg.idTienda).trim() : '';
  var motorizado = cfg.idMoto      ? val(cfg.idMoto).trim()   : '';
  var estado     = cfg.idEstado    ? val(cfg.idEstado) : '';
  var origen     = cfg.idOrigen    ? val(cfg.idOrigen) : '';
  var subestado  = cfg.idSubestado ? val(cfg.idSubestado) : '';
  var soloCondicion  = cfg.idCondicion ? chk(cfg.idCondicion) : false;
  var soloPendientes = cfg.idPendiente ? chk(cfg.idPendiente) : false;
  var chipSinAsignar = cfg.idSinAsignar ? document.getElementById(cfg.idSinAsignar) : null;
  var soloSinAsignar = !!chipSinAsignar && chipSinAsignar.getAttribute('aria-pressed') === 'true';
  var cuentaSinAsignar = 0;

  var cols = cfg.cols || {};
  var rows = document.querySelectorAll('#' + cfg.tableId + ' tbody tr');

  rows.forEach(function(row) {
    var celdas = row.querySelectorAll('td');
    if (celdas.length < (cfg.minCols || 1)) { row.style.display = ''; return; } /* fila de "sin resultados" */

    var checks = [!texto || row.textContent.toLowerCase().includes(texto)];

    /* Tienda y motorizado: el nombre exacto que trae la fila
       (data-tienda / data-motorizado, ver _filaOrdenPedido) y, si no lo
       trae, el texto de la celda. Así una orden de ráfaga "Por completar"
       (la celda dice "VELOX ⚡ Por completar") sigue saliendo al filtrar
       por VELOX (9/12). */
    var dato = function(atributo, col) {
      var v = row.getAttribute(atributo);
      return v != null ? v : celdas[col].textContent.trim();
    };
    if (cols.tienda != null)
      checks.push(!tienda || dato('data-tienda', cols.tienda) === tienda);
    if (cols.motorizado != null)
      checks.push(!motorizado || dato('data-motorizado', cols.motorizado) === motorizado);
    if (cols.estado != null)
      checks.push(!estado || celdas[cols.estado].textContent.trim() === estado);
    if (origen) checks.push(row.getAttribute('data-origen') === origen);
    if (cols.condicion != null)
      checks.push(!soloCondicion || celdas[cols.condicion].textContent.trim() !== '—');
    if (cols.devuelto != null)
      checks.push(!soloPendientes || celdas[cols.devuelto].querySelector('button') !== null);
    if (cols.subestado != null) {
      var etiqueta = { 'en-almacen': 'En almacén', 'devuelto': 'Devuelto',
                       'por-recibir': 'Por recibir', 'por-liberar': 'Por liberar' }[subestado] || '';
      checks.push(!subestado || celdas[cols.subestado].textContent.trim() === etiqueta);
    }

    var pasaLosDemas = checks.indexOf(false) === -1;
    var esSinAsignar = row.getAttribute('data-sin-asignar') === '1';
    if (pasaLosDemas && esSinAsignar) cuentaSinAsignar++;

    row.style.display = pasaLosDemas && (!soloSinAsignar || esSinAsignar) ? '' : 'none';
  });

  if (chipSinAsignar) chipSinAsignar.classList.toggle('active', soloSinAsignar);
  if (cfg.idCuentaSinAsignar) {
    var elCuenta = document.getElementById(cfg.idCuentaSinAsignar);
    if (elCuenta) elCuenta.textContent = cuentaSinAsignar;
  }
}

/* Chip "Sin asignar" de "Todos los pedidos": prende / apaga */
function alternarFiltroSinAsignar() {
  var chip = document.getElementById('f-filtro-sin-asignar');
  if (!chip) return;
  chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
  filtrarTablaPedidos();
}

/* "Todos los pedidos" — la tabla con más columnas y filtros */
function filtrarTablaPedidos() {
  filtrarTablaOrdenes({
    tableId: 'tabla-pedidos-main',
    minCols: 9,
    cols: { tienda: 1, motorizado: 5, estado: 6, condicion: 7, devuelto: 8, subestado: 9 },
    idTexto: 'f-buscar-pedidos',
    idTienda: 'f-filtro-tienda-pedidos',
    idMoto: 'f-filtro-motorizado-pedidos',
    idEstado: 'f-filtro-estado-pedidos',
    idOrigen: 'f-filtro-origen-pedidos',
    idCondicion: 'f-filtro-condicion-especial',
    idPendiente: 'f-filtro-pendiente-devolucion',
    idSubestado: 'f-filtro-subestado-pedidos',
    idSinAsignar: 'f-filtro-sin-asignar',
    idCuentaSinAsignar: 'lbl-total-sin-asignar',
  });
}

/* "Pendiente devolución" — misma tabla que "Todos los pedidos" (mismas
   columnas), solo con los filtros de búsqueda, tienda y motorizado */
function filtrarTablaPendienteDevolucion() {
  filtrarTablaOrdenes({
    tableId: 'tabla-pendiente-devolucion',
    minCols: 9,
    cols: { tienda: 1, motorizado: 5 },
    idTexto: 'f-buscar-pendiente-devolucion',
    idTienda: 'f-filtro-tienda-pendiente-devolucion',
    idMoto: 'f-filtro-motorizado-pendiente-devolucion',
  });
}

/* "Devolución Tienda" — tabla propia, más chica (ver js/devolucion-tienda.js) */
function filtrarTablaDevolucionTienda() {
  filtrarTablaOrdenes({
    tableId: 'tabla-devolucion-tienda',
    minCols: 5,
    cols: { tienda: 1, motorizado: 4 },
    idTexto: 'f-buscar-devolucion-tienda',
    idTienda: 'f-filtro-tienda-devolucion-tienda',
    idMoto: 'f-filtro-motorizado-devolucion-tienda',
  });
}

/* ============================================================
   Filtros de la tabla de órdenes de un DETALLE (11/12)
   Gestión / Motorizado (Tienda, Distrito, Destinatario) y Clientes /
   Tiendas (Motorizado, Distrito, Destinatario). Filtran SOLO las filas
   de la tabla: los cuadros y el resumen siguen con el total del día /
   período (así coinciden con la Caja y el reporte).
   · Cada fila trae su dato en data-fod-<campo> (ver
     _renderTablaOrdenesDetalle y _filaOrdenDetalle).
   · Tienda / Motorizado / Distrito: combobox buscable (combobox.js) con
     lo que aparece en las órdenes mostradas. Destinatario: texto, sin
     importar mayúsculas ni acentos.
   · El estado vive acá (no en el HTML): se mantiene al cambiar de
     pestaña de día y al repintar. Se limpia al abrir otro dueño.
   ============================================================ */
var _FOD = {};   /* clave → { duenio, valores: { campo: texto }, cfg } */
var _FOD_TITULOS = { tienda: 'Tienda', moto: 'Motorizado', distrito: 'Distrito', dest: 'Destinatario' };

function _fodNorm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/* La barra: campos = ['tienda', 'distrito', 'dest'] (en ese orden) */
function filtroOrdenesDetalleHTML(clave, campos) {
  return '<div class="fod-barra" id="fod-' + clave + '">' +
      campos.map(function(c) {
        var id = 'fod-' + clave + '-' + c;
        return '<div class="fod-campo">' +
          (c === 'dest'
            ? '<i class="ti ti-search search-icon"></i><input type="search" id="' + id + '" class="search-box" placeholder="Buscar destinatario…" aria-label="Destinatario" ' +
                'autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" oninput="aplicarFiltroOrdenesDetalle(\'' + clave + '\')" />'
            : '<i class="ti ti-filter search-icon"></i><input type="text" id="' + id + '" class="search-box" placeholder="' + _FOD_TITULOS[c] + '…" aria-label="' + _FOD_TITULOS[c] + '" />') +
        '</div>';
      }).join('') +
      '<button type="button" class="btn btn-sm fod-limpiar" onclick="limpiarFiltroOrdenesDetalle(\'' + clave + '\')"><i class="ti ti-x"></i> Limpiar</button>' +
      '<div class="fod-cuenta" id="fod-' + clave + '-cuenta" aria-live="polite"></div>' +
    '</div>';
}

/* Después de pintar la barra y la tabla.
   cfg = { campos, duenio (id de la tienda / el moto: si cambia, se
   limpia), filas: function() → las <tr> que se cuentan y de donde salen
   las opciones (las visibles: el día activo), todas: function() → las
   <tr> que se filtran (todas las pestañas, así se mantiene al cambiar) } */
function iniciarFiltroOrdenesDetalle(clave, cfg) {
  var st = _FOD[clave];
  if (!st || st.duenio !== String(cfg.duenio)) {
    st = _FOD[clave] = { duenio: String(cfg.duenio), valores: {} };
  }
  st.cfg = cfg;
  st.combos = {};
  cfg.campos.forEach(function(c) {
    var id = 'fod-' + clave + '-' + c;
    if (c === 'dest') {
      var inp = document.getElementById(id);
      if (inp) inp.value = st.valores[c] || '';
      return;
    }
    var combo = initComboBuscable(id, function() { return _fodOpciones(clave, c); }, function(v) {
      st.valores[c] = v || '';
      aplicarFiltroOrdenesDetalle(clave);
    });
    if (combo) { combo.setValor(st.valores[c] || ''); st.combos[c] = combo; }
  });
  aplicarFiltroOrdenesDetalle(clave);
}

/* Las opciones: los valores distintos de las filas mostradas (más el
   elegido, aunque ese día no esté) */
function _fodOpciones(clave, campo) {
  var st = _FOD[clave];
  if (!st) return [];
  var vistos = {};
  Array.prototype.forEach.call(st.cfg.filas(), function(tr) {
    var v = tr.getAttribute('data-fod-' + campo);
    if (v) vistos[v] = true;
  });
  if (st.valores[campo]) vistos[st.valores[campo]] = true;
  return Object.keys(vistos).sort(function(a, b) { return a.localeCompare(b, 'es'); })
    .map(function(v) { return { value: v, label: escHTML(v) }; });
}

window.aplicarFiltroOrdenesDetalle = function(clave) {
  var st = _FOD[clave];
  if (!st || !st.cfg) return;
  var inpDest = document.getElementById('fod-' + clave + '-dest');
  if (inpDest) st.valores.dest = inpDest.value;
  var v = st.valores;
  var dest = _fodNorm(v.dest);
  var pasa = function(tr) {
    return st.cfg.campos.every(function(c) {
      if (c === 'dest') return !dest || _fodNorm(tr.getAttribute('data-fod-dest')).indexOf(dest) !== -1;
      return !v[c] || tr.getAttribute('data-fod-' + c) === v[c];
    });
  };
  Array.prototype.forEach.call(st.cfg.todas(), function(tr) { tr.style.display = pasa(tr) ? '' : 'none'; });
  var filas = st.cfg.filas(), total = filas.length, n = 0;
  Array.prototype.forEach.call(filas, function(tr) { if (pasa(tr)) n++; });
  var hay = st.cfg.campos.some(function(c) { return c === 'dest' ? !!dest : !!v[c]; });
  var cuenta = document.getElementById('fod-' + clave + '-cuenta');
  if (cuenta) {
    cuenta.innerHTML = hay
      ? 'Mostrando <strong>' + n + '</strong> de ' + total + (total === 1 ? ' orden' : ' órdenes') +
        (n ? '' : ' · <span class="fod-ninguna">ninguna coincide</span>')
      : '';
  }
  var barra = document.getElementById('fod-' + clave);
  if (barra) barra.classList.toggle('fod-activa', hay);
};

window.limpiarFiltroOrdenesDetalle = function(clave) {
  var st = _FOD[clave];
  if (!st) return;
  st.valores = {};
  (st.cfg ? st.cfg.campos : []).forEach(function(c) {
    if (st.combos && st.combos[c]) st.combos[c].limpiar();   /* el combobox guarda su valor válido */
    var inp = document.getElementById('fod-' + clave + '-' + c);
    if (inp) inp.value = '';
  });
  aplicarFiltroOrdenesDetalle(clave);
};
