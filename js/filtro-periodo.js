/* ============================================================
   filtro-periodo.js — Filtro de períodos compartido
   La barra "Últimos 7 días · Por semana · Semana pasada · Por mes ·
   Mes pasado · desde–hasta" y las pestañas de días que aparecen debajo.
   La usan el detalle de Gestión / Motorizado (js/gestion-motos.js) y
   Caja → Tiendas / → Motorizados (js/caja.js): un solo componente, así
   los botones, los rangos y las pestañas son los mismos en las dos.

   Es solo HTML + lectura del rango: cada pantalla guarda su estado y
   pasa el nombre de su función (global) para cada acción.
   ============================================================ */

/* Rango de un botón. Semana (lunes–sábado) y mes: los MISMOS de Clientes
   (_rango…Cli en js/clientes.js): no hay otra copia del cálculo. */
function rangoFiltroPeriodo(tipo) {
  if (tipo === 'semana')        return _rangoSemanaActualCli();
  if (tipo === 'semana-pasada') return _rangoSemanaPasadaCli();
  if (tipo === 'mes')           return _rangoMesActualCli();
  if (tipo === 'mes-pasado')    return _rangoMesPasadoCli();
  return null;
}

/* El rango elegido: un botón, o 'rango' = lo escrito en desde–hasta
   (uno solo = ese día; al revés se da vuelta). null si no hay nada. */
function leerRangoFiltroPeriodo(id, tipo) {
  if (tipo !== 'rango') return rangoFiltroPeriodo(tipo);
  var d = (document.getElementById(id + '-desde') || {}).value || '';
  var h = (document.getElementById(id + '-hasta') || {}).value || '';
  if (d && !h) h = d;
  if (h && !d) d = h;
  if (!d) return null;
  if (d > h) { var x = d; d = h; h = x; }
  return { desde: d, hasta: h };
}

function _escFiltroPeriodo(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * La barra de botones.
 * @param {object} op
 * @param {string} op.id - prefijo de los ids (los campos son <id>-desde / <id>-hasta)
 * @param {string} op.modo - 'dias' (Últimos 7 días), 'periodo' o 'todos'
 * @param {string} [op.tipo] - botón activo en modo 'periodo' (semana, mes, …, 'rango')
 * @param {string} [op.desde] [op.hasta] - lo que muestran los campos en modo 'periodo'
 * @param {string} op.onDias - función global de "Últimos 7 días": onDias()
 * @param {string} op.onPeriodo - función global de los otros: onPeriodo('semana' | … | 'rango')
 * @param {string} [op.onTodos] - si viene, botón "Ver todos": onTodos()
 */
function filtroPeriodoBarraHTML(op) {
  var periodo = op.modo === 'periodo';
  var activo = function(t) { return periodo && op.tipo === t ? ' active' : ''; };
  var boton = function(t, texto) {
    return '<button type="button" class="btn btn-sm' + activo(t) + '" onclick="' + op.onPeriodo + '(\'' + t + '\')">' + texto + '</button>';
  };
  var campo = function(cual, valor) {
    return '<div class="date-filter-wrap"><i class="ti ti-calendar"></i>' +
      '<input type="date" id="' + op.id + '-' + cual + '" value="' + _escFiltroPeriodo(periodo ? valor : '') + '"' +
      ' onchange="' + op.onPeriodo + '(\'rango\')" /></div>';
  };
  return '<div class="filtro-periodo">' +
      '<button type="button" class="btn btn-sm' + (op.modo === 'dias' ? ' active' : '') + '" onclick="' + op.onDias + '()">Últimos 7 días</button>' +
      boton('semana', 'Por semana') +
      boton('semana-pasada', 'Semana pasada') +
      boton('mes', 'Por mes') +
      boton('mes-pasado', 'Mes pasado') +
      campo('desde', op.desde) +
      '<span style="font-size:12px;color:var(--color-text-secondary)">hasta</span>' +
      campo('hasta', op.hasta) +
      (op.onTodos ? '<button type="button" class="btn btn-sm' + (op.modo === 'todos' ? ' active' : '') + '" onclick="' + op.onTodos + '()">' +
        '<i class="ti ti-list"></i> Ver todos</button>' : '') +
    '</div>';
}

/**
 * Las pestañas de días (y "Todo el período" si la pantalla la quiere).
 * @param {Array<{etiqueta: string, activo: boolean, onclick: string, marca?: boolean, titulo?: string}>} items
 *   marca = ✓ verde al lado (Gestión: reporte enviado; Caja: día sin nada pendiente)
 */
function pestanasDiasHTML(items) {
  return '<div class="dias-tabs">' + items.map(function(it) {
    return '<div class="dia-tab' + (it.activo ? ' active' : '') + '" onclick="' + it.onclick + '"' +
      (it.titulo ? ' title="' + _escFiltroPeriodo(it.titulo) + '"' +
        /* Que un lector de pantalla lea la fecha primero, no solo el título */
        ' aria-label="' + _escFiltroPeriodo(it.etiqueta + ' · ' + it.titulo + (it.marca ? ' · pagado' : '')) + '"' : '') + '>' +
      _escFiltroPeriodo(it.etiqueta) +
      (it.marca ? ' <i class="ti ti-circle-check" style="color:var(--color-green)"></i>' : '') +
    '</div>';
  }).join('') + '</div>';
}
