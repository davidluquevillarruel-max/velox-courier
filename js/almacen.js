/* ============================================================
   almacen.js — Página "Almacén": listas de tareas del almacén
   (admin y operador; el almacenero en la parte 4)

   Todo sale de GET /api/almacen (un renglón por paquete: un ausente y su
   reintento son el mismo). Dónde está cada paquete y en qué etapa lo
   decide el servidor (server/almacen.js); acá se agrupa y se pinta.
   · Cuadros: por recibir (con las atrasadas), por liberar (las de hoy),
     en almacén y con motorizados. Tocarlos lleva a su lista.
   · Pestañas (la elegida se recuerda en este navegador):
     - Por recibir: "Recibido" = ingreso físico. Pide la foto de devolución
       (hasta MAX 5 por orden) y la manda a la cola recién con la
       respuesta bien (regla de fotos). PATCH /ordenes/:id/recibir.
     - Salidas por fecha: lo que vuelve a salir, por día; "Liberar" (una)
       y "Liberar todas" (las ya recibidas del día) → Asignación.
     - Salieron con motorizado: GET /api/almacen/salidas?fecha=.
     - Sin ingreso: las que la oficina dejó con el moto (botón amarillo).
     - Historial de inventario: todos los paquetes, filtros, por moto e historial.
   · Cada pedido con sus fotos (9/12): la de REGISTRO (foto_producto, al
     entrar a Velox) y la de RECEPCIÓN (foto_devolucion, al tocar
     "Recibido") como miniaturas, y las demás en el visor con las flechas.
     El servidor manda solo las que el rol ve (el almacenero, ninguna de
     plata: TIPOS_FOTO_OCULTOS en server/fotos-ordenes.js).
   · Cada pestaña con sus filtros (buscador, motorizado o tienda, y la
     fecha que le toca: _ALM_FECHA_TAB), combinables; el contador de la
     pestaña cuenta lo filtrado. Los filtros viven en el HTML (no se
     repintan), así el refresco no los borra.
   Refresco cada 8 s; si nada cambió, no se repinta.
   ============================================================ */

var _almDatos = null;          /* { dias_alerta, dias_espera_recepcion, hoy, paquetes } */
var _almFirma = null;
var _almSoloViejos = false;
var _almTab = 'recibir';
var _almRefresco = null;
var _ALM_TABS = ['recibir', 'salidas', 'en-almacen', 'salieron', 'tienda', 'sin-ingreso', 'inventario'];
var _ALM_MAX_FOTOS_DEVOLUCION = 5;   /* igual que MAX_FOTOS_DEVOLUCION del servidor */
/* Foto de "Recibido" que no se pudo confirmar (sin señal): el reintento
   no obliga a sacarla de nuevo. Solo la de la última orden que falló. */
var _almFotoPendiente = null;       /* { id, blob } */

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
  no_salio:              'No salió (ALMACÉN)',
};
var _ALM_LUGAR = { almacen: 'Almacén', moto: 'Motorizado', cliente: 'Cliente', tienda: 'Tienda',
                   traspasada: 'Pasó al reintento', sin_paquete: 'Sin paquete', anulada: 'Anulada' };
var _ALM_TIPO = { carga_inicial: 'Estado al instalar', entrada: 'Entrada', salida: 'Salida',
                  cambio_moto: 'Cambio de motorizado', sin_ingreso: 'Sin ingreso', traspaso: 'Traspaso',
                  correccion: 'Corrección', por_recibir: 'Devuelto: por recibir', recepcion: 'Recibido',
                  liberacion: 'Salida liberada', para_tienda: 'Para la tienda' };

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
/* Día de salida para mostrar: "hoy", "mañana" o "mié 03/12" */
function _almDia(f) {
  if (!f) return '';
  var hoy = _almDatos ? _almDatos.hoy : hoyLima(0);
  if (f === hoy) return 'hoy, ' + fechaCortaDia(f);
  if (f === hoyLima(1)) return 'mañana, ' + fechaCortaDia(f);
  return fechaCortaDia(f);
}
function _almEsViejo(p) {
  return p.dias != null && p.dias > _almDatos.dias_alerta;
}
function _almPorRecibir() { return _almDatos.paquetes.filter(function(p) { return p.etapa === 'por_recibir'; }); }
function _almPorLiberar() { return _almDatos.paquetes.filter(function(p) { return p.etapa === 'por_liberar'; }); }
/* Recibido y para devolver a la tienda: en almacén, sin etapa, cancelado
   o con condición especial (al devolverlo pasa a "tienda" y sale) */
function _almParaTienda() {
  return _almDatos.paquetes.filter(function(p) {
    return p.custodia === 'almacen' && !p.etapa && (p.estado === 'cancelado' || p.condicion_especial);
  });
}
/* "En almacén" (12/12): lo que Velox tiene físicamente AHORA = custodia
   "almacen" (la decide el servidor, server/almacen.js): recibido y
   esperando su salida (por liberar), liberado sin moto todavía, para la
   tienda, nuevo sin asignar, "No salió". NO: con el moto, "Por recibir"
   (custodia moto hasta "Recibido"), devuelto a la tienda, entregado.
   Es la MISMA cuenta que el cuadro "En almacén" (_almPintarKpis). */
function _almEnAlmacen() {
  return _almDatos.paquetes.filter(function(p) { return p.custodia === 'almacen'; });
}
function _almSinIngreso() {
  return _almDatos.paquetes.filter(function(p) { return p.custodia === 'moto' && p.motivo === 'sin_ingreso'; });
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

/* ════════════════════════════════════════════
   FOTOS de cada pedido (p.fotos = [{ tipo, url }], de todas las órdenes
   del paquete, en el orden en que se subieron)
════════════════════════════════════════════ */
var _ALM_FOTO_CLAVE = { foto_producto: 'Foto de registro', foto_devolucion: 'Foto de recepción' };

function _almTituloFoto(f, codigo) {
  var g = (typeof _GRUPOS_FOTOS_ORDEN !== 'undefined' ? _GRUPOS_FOTOS_ORDEN : [])
    .filter(function(x) { return x.tipo === f.tipo; })[0];
  return (_ALM_FOTO_CLAVE[f.tipo] || (g && g.titulo) || 'Foto') + ' · #' + codigo;
}

/* Miniaturas de registro y de recepción (la última) + una cámara azul con
   las demás. Todo en un data-visor-grupo: el visor pasa con las flechas
   por todas las fotos del pedido, primero las dos clave. Sin fotos, ''. */
function _almFotosHTML(p) {
  var fotos = (p.fotos || []).filter(function(f) { return f && f.url; });
  if (!fotos.length) return '';
  var registro = fotos.filter(function(f) { return f.tipo === 'foto_producto'; })[0];
  var recepciones = fotos.filter(function(f) { return f.tipo === 'foto_devolucion'; });
  var recepcion = recepciones[recepciones.length - 1];
  var orden = (typeof _GRUPOS_FOTOS_ORDEN !== 'undefined' ? _GRUPOS_FOTOS_ORDEN : []).map(function(g) { return g.tipo; });
  var rango = function(tipo) { var i = orden.indexOf(tipo); return i === -1 ? 99 : i; };
  var resto = fotos
    .map(function(f, i) { return { f: f, i: i }; })
    .filter(function(x) { return x.f !== registro && x.f !== recepcion; })
    .sort(function(a, b) { return rango(a.f.tipo) - rango(b.f.tipo) || a.i - b.i; })
    .map(function(x) { return x.f; });
  var codigo = p.codigo || '';
  var mini = function(f, etiqueta) {
    return '<button type="button" class="alm-foto"' + atributosVisor(f.url, _almTituloFoto(f, codigo)) +
      ' title="' + _almEsc(_ALM_FOTO_CLAVE[f.tipo]) + '" aria-label="' + _almEsc(_ALM_FOTO_CLAVE[f.tipo] + ' de #' + codigo) + '">' +
      '<img src="' + _almEsc(f.url) + '" alt="" loading="lazy" />' +
      '<span class="alm-foto-etq">' + etiqueta + '</span></button>';
  };
  var mas = '';
  if (resto.length) {
    mas = '<button type="button" class="alm-foto-mas"' + atributosVisor(resto[0].url, _almTituloFoto(resto[0], codigo)) +
        ' title="' + resto.length + (resto.length === 1 ? ' foto más' : ' fotos más') + '" aria-label="Ver ' + resto.length +
        (resto.length === 1 ? ' foto más' : ' fotos más') + ' de #' + _almEsc(codigo) + '">' +
        '<i class="ti ti-camera" aria-hidden="true"></i>' + (resto.length > 1 ? '<sup>' + resto.length + '</sup>' : '') + '</button>' +
      resto.slice(1).map(function(f) { return '<span hidden' + atributosVisor(f.url, _almTituloFoto(f, codigo)) + '></span>'; }).join('');
  }
  return '<div class="alm-fotos" data-visor-grupo>' +
    (registro ? mini(registro, 'Registro') : '') + (recepcion ? mini(recepcion, 'Recepción') : '') + mas + '</div>';
}

/* ════════════════════════════════════════════
   FILTROS por pestaña: f-alm-q-<tab>, f-alm-moto-<tab> (en "Para la
   tienda", f-alm-tienda-tienda) y f-alm-fecha-<tab>. En "Salieron" la
   fecha es el día que se pide al servidor (f-alm-salieron); en el
   historial de inventario el buscador es el de siempre (f-buscar-almacen).
════════════════════════════════════════════ */
var _ALM_FECHA_TAB = {
  recibir:       function(p) { return (p.etapa_desde || '').slice(0, 10); },   /* devuelto el */
  salidas:       function(p) { return p.fecha_salida || ''; },                 /* sale el */
  tienda:        function(p) { return (p.desde || '').slice(0, 10); },         /* recibido el */
  'sin-ingreso': function(p) { return p.fecha_salida || ''; },                 /* sale el */
  inventario:    function(p) { return (p.desde || '').slice(0, 10); },         /* desde el */
};

function _almValor(id) { var el = document.getElementById(id); return el ? el.value : ''; }
function _almIdBuscar(tab) { return tab === 'inventario' ? 'f-buscar-almacen' : 'f-alm-q-' + tab; }

function _almPasaFiltros(tab, p) {
  var q = _almNorm(_almValor(_almIdBuscar(tab))).trim().split(/\s+/).filter(Boolean);
  var moto = _almValor('f-alm-moto-' + tab);
  var tienda = _almValor('f-alm-tienda-' + tab);
  var fecha = _almValor('f-alm-fecha-' + tab);
  if (moto && (p.motorizado || '') !== moto) return false;
  if (tienda && (p.tienda || '') !== tienda) return false;
  if (fecha && _ALM_FECHA_TAB[tab] && _ALM_FECHA_TAB[tab](p) !== fecha) return false;
  if (q.length) {
    var tel = [p.telefono, p.telefono_2].map(function(x) { return String(x || '').replace(/\D/g, ''); }).join(' ');
    var texto = _almNorm([p.codigo, p.codigo_original, p.destinatario, p.tienda, p.distrito, p.telefono, p.telefono_2,
                          tel, p.motorizado, _almMotivo(p.motivo)].join(' '));
    return q.every(function(w) { return texto.indexOf(w) >= 0; });
  }
  return true;
}

function _almHayFiltro(tab) {
  return !!(_almValor(_almIdBuscar(tab)).trim() || _almValor('f-alm-moto-' + tab) ||
            _almValor('f-alm-tienda-' + tab) || _almValor('f-alm-fecha-' + tab) ||
            _almValor('f-alm-motivo-' + tab) || _almValor('f-alm-dias-' + tab));
}

/* Contador de la pestaña: "(n)" o, con filtros, "(n de total)" */
function _almContador(tab, n, total) {
  var el = document.getElementById('alm-n-' + tab);
  if (!el) return;
  el.textContent = !total ? '' : (n === total ? '(' + n + ')' : '(' + n + ' de ' + total + ')');
}

/* Llena un <select> con los valores de hoy; lo elegido se conserva aunque
   ya no esté en la lista (así el refresco de 8 s no borra un filtro) */
function _almLlenarSelect(id, valores, etiqueta, primera) {
  var sel = document.getElementById(id);
  if (!sel) return;
  var actual = sel.value;
  var lista = valores.slice();
  if (actual && lista.indexOf(actual) < 0) lista.push(actual);
  var html = '<option value="">' + _almEsc(primera) + '</option>' + lista.map(function(v) {
    return '<option value="' + _almEsc(v) + '">' + _almEsc(etiqueta(v)) + '</option>';
  }).join('');
  if (sel.getAttribute('data-html') === html) return;   /* nada cambió: no se toca (el menú abierto sigue abierto) */
  sel.setAttribute('data-html', html);
  sel.innerHTML = html;
  sel.value = actual;
}
function _almUnicos(lista, campo) {
  var v = [];
  lista.forEach(function(p) { if (p[campo] && v.indexOf(p[campo]) < 0) v.push(p[campo]); });
  return v.sort(function(a, b) { return a.localeCompare(b); });
}
function _almMotosSelect(tab, lista) {
  _almLlenarSelect('f-alm-moto-' + tab, _almUnicos(lista, 'motorizado'), function(v) { return v; }, 'Todos los motorizados');
}

var _ALM_PINTAR_TAB = {
  recibir:       function() { _almPintarRecibir(); },
  salidas:       function() { _almPintarSalidas(); },
  salieron:      function() { _almPintarSalieron(); },
  'en-almacen':  function() { _almPintarEnAlmacen(); },
  tienda:        function() { _almPintarTienda(); },
  'sin-ingreso': function() { _almPintarSinIngreso(); },
  inventario:    function() { pintarAlmacen(); },
};

window.filtrarAlmacen = function(tab) {
  if (_ALM_PINTAR_TAB[tab] && (_almDatos || tab === 'salieron')) _ALM_PINTAR_TAB[tab]();
};

window.limpiarFiltrosAlmacen = function(tab) {
  [_almIdBuscar(tab), 'f-alm-moto-' + tab, 'f-alm-tienda-' + tab, 'f-alm-fecha-' + tab,
   'f-alm-motivo-' + tab, 'f-alm-dias-' + tab].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  if (tab === 'inventario') {
    _almSoloViejos = false;
    ['f-donde-almacen', 'f-motivo-almacen', 'f-tienda-almacen'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.value = '';
    });
  }
  filtrarAlmacen(tab);
};

/* Mensaje de lista vacía: con filtros, que se note que es por ellos */
function _almVacio(tab, sinNada) {
  return '<div class="alm-vacio">' + (_almHayFiltro(tab) ? 'Ningún pedido con esos filtros.' : sinNada) + '</div>';
}

window.initAlmacen = async function() {
  _almDatos = null;
  _almFirma = null;
  _almSoloViejos = false;
  try { var t = localStorage.getItem('velox_almacen_tab'); if (_ALM_TABS.indexOf(t) >= 0) _almTab = t; } catch (e) {}
  var fs = document.getElementById('f-alm-salieron');
  if (fs) fs.value = hoyLima(0);
  _almMostrarTab();
  var cont = document.getElementById('alm-recibir');
  if (cont) cont.innerHTML = '<div class="alm-vacio"><i class="ti ti-loader"></i> Cargando...</div>';
  await _recargarAlmacen(true);
  /* Volver a entrar a la página (al almacenero todo lo trae acá) no suma
     otro refresco: se corta el anterior */
  if (_almRefresco) clearInterval(_almRefresco);
  if (typeof iniciarRefrescoAutomatico === 'function') _almRefresco = iniciarRefrescoAutomatico('tbody-almacen', _recargarAlmacen);
};

async function _recargarAlmacen(inicial) {
  try {
    var r = await fetch(API + '/almacen');
    if (!r.ok) throw new Error('No se pudo leer el almacén');
    var datos = await r.json();
    var firma = JSON.stringify(datos);
    if (_almTab === 'salieron') cargarSalieronAlmacen();
    if (firma === _almFirma) return;              /* nada cambió: no se toca la pantalla */
    _almFirma = firma;
    _almDatos = datos;
    _almOpcionesFiltros();
    _almPintarTodo();
  } catch (err) {
    if (inicial === true) {
      var cont = document.getElementById('alm-recibir');
      if (cont) cont.innerHTML = '<div class="alm-vacio" style="color:var(--color-red-text)">Error al cargar el almacén.</div>';
    }
  }
}

function _almPintarTodo() {
  _almPintarKpis();
  _almPintarRecibir();
  _almPintarSalidas();
  _almPintarEnAlmacen();
  _almPintarSinIngreso();
  _almPintarTienda();
  pintarAlmacen();
}

/* Para repintar desde otro archivo (ej. "Devuelto a la tienda",
   js/devolucion-tienda.js) sin esperar el refresco de 8 s */
window.refrescarAlmacen = function() {
  if (!document.getElementById('tbody-almacen')) return;
  _almFirma = null;
  _recargarAlmacen();
};

/* ── Pestañas ── */
function _almMostrarTab() {
  document.querySelectorAll('.alm-tab').forEach(function(b) {
    var activa = b.getAttribute('data-tab') === _almTab;
    b.classList.toggle('active', activa);
    b.setAttribute('aria-selected', activa ? 'true' : 'false');
    /* En el celular la barra se desliza: la pestaña elegida, a la vista */
    if (activa && b.parentElement) {
      var barra = b.parentElement;
      var rb = barra.getBoundingClientRect(), rt = b.getBoundingClientRect();
      if (rt.left < rb.left || rt.right > rb.right) barra.scrollLeft += rt.left - rb.left - 16;
    }
  });
  document.querySelectorAll('.alm-panel').forEach(function(p) {
    p.style.display = p.getAttribute('data-panel') === _almTab ? '' : 'none';
  });
}

window.cambiarTabAlmacen = function(tab) {
  if (_ALM_TABS.indexOf(tab) < 0) return;
  _almTab = tab;
  try { localStorage.setItem('velox_almacen_tab', tab); } catch (e) {}
  _almMostrarTab();
  if (tab === 'salieron') cargarSalieronAlmacen();
};

/* ── Cuadros ── */
function _almPintarKpis() {
  var set = function(id, v) { var el = document.getElementById(id); if (el) el.innerHTML = v; };
  var paqs = _almDatos.paquetes;
  var recibir = _almPorRecibir(), liberar = _almPorLiberar(), sinIng = _almSinIngreso();
  var atrasadas = recibir.filter(function(p) { return p.alerta === 'atrasada'; }).length;
  var liberarHoy = liberar.filter(function(p) { return p.fecha_salida && p.fecha_salida <= _almDatos.hoy; }).length;
  var conMoto = paqs.filter(function(p) { return p.custodia === 'moto' && p.etapa !== 'por_recibir'; }).length;
  set('kpi-alm-recibir', recibir.length);
  set('kpi-alm-recibir-nota', atrasadas ? '<span class="alm-alerta-roja">' + atrasadas + (atrasadas === 1 ? ' atrasada' : ' atrasadas') + '</span>' : '');
  set('kpi-alm-liberar', liberar.length);
  set('kpi-alm-liberar-nota', liberarHoy ? liberarHoy + ' salen hoy' : '');
  set('kpi-alm-almacen', _almEnAlmacen().length);   /* = el total de la pestaña "En almacén" */
  set('kpi-alm-almacen-nota', liberar.length ? 'incluye ' + liberar.length + ' por liberar' : '');
  set('kpi-alm-moto', conMoto);
  set('kpi-alm-moto-nota', sinIng.length ? sinIng.length + ' sin ingreso' : '');
  /* Los contadores de las pestañas los pone cada lista (cuentan lo filtrado) */
}

/* ════════════════════════════════════════════
   HISTORIAL DE INVENTARIO — todos los paquetes (en almacén y con motos)
════════════════════════════════════════════ */
/* Motivos y tiendas que hay hoy (conserva lo elegido) */
function _almOpcionesFiltros() {
  var paqs = _almDatos.paquetes;
  var llenar = _almLlenarSelect;
  /* Motorizados de cada pestaña (los que aparecen en esa lista) */
  _almMotosSelect('recibir', _almPorRecibir());
  _almMotosSelect('salidas', _almPorRecibir().concat(_almPorLiberar()).filter(function(p) { return p.fecha_salida; }));
  _almMotosSelect('sin-ingreso', _almSinIngreso());
  _almMotosSelect('inventario', paqs);
  _almLlenarSelect('f-alm-tienda-tienda', _almUnicos(_almParaTienda(), 'tienda'), function(v) { return v; }, 'Todas las tiendas');
  /* "En almacén": tiendas y motivos de lo que hay hoy en el almacén */
  var enAlm = _almEnAlmacen();
  _almLlenarSelect('f-alm-tienda-en-almacen', _almUnicos(enAlm, 'tienda'), function(v) { return v; }, 'Todas las tiendas');
  var motivosAlm = [];
  enAlm.forEach(function(p) { var k = _almMotivoEnAlmacen(p); if (motivosAlm.indexOf(k) < 0) motivosAlm.push(k); });
  motivosAlm.sort(function(a, b) { return _almTextoMotivoEnAlmacen(a).localeCompare(_almTextoMotivoEnAlmacen(b)); });
  _almLlenarSelect('f-alm-motivo-en-almacen', motivosAlm, _almTextoMotivoEnAlmacen, 'Todos los motivos');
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
}

function _almFiltrados() {
  var donde = (document.getElementById('f-donde-almacen') || {}).value || '';
  var motivo = (document.getElementById('f-motivo-almacen') || {}).value || '';
  var tienda = (document.getElementById('f-tienda-almacen') || {}).value || '';
  return _almDatos.paquetes.filter(function(p) {
    if (donde && p.custodia !== donde) return false;
    if (motivo && p.motivo !== motivo) return false;
    if (tienda && p.tienda !== tienda) return false;
    if (_almSoloViejos && !_almEsViejo(p)) return false;
    return _almPasaFiltros('inventario', p);   /* buscador, motorizado y fecha */
  });
}

window.pintarAlmacen = function() {
  if (!_almDatos) return;
  var paqs = _almDatos.paquetes;

  var set = function(id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };

  var chip = document.getElementById('f-viejos-almacen');
  if (chip) { chip.classList.toggle('active', _almSoloViejos); chip.setAttribute('aria-pressed', _almSoloViejos ? 'true' : 'false'); }

  var lista = _almFiltrados();
  set('total-almacen', lista.length + (lista.length === 1 ? ' paquete' : ' paquetes'));
  _almContador('inventario', lista.length, paqs.length);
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
    (p.codigo_original ? '<div style="font-size:11px;color:var(--color-text-tertiary)">reintento de #' + _almEsc(p.codigo_original) + '</div>' : '') +
    _almFotosHTML(p);
  var donde = (p.custodia === 'moto'
    ? '<span class="alm-lugar alm-lugar-moto"><i class="ti ti-motorbike" aria-hidden="true"></i> ' + _almEsc(p.motorizado) + '</span>'
    : '<span class="alm-lugar"><i class="ti ti-building-warehouse" aria-hidden="true"></i> Almacén</span>') +
    (p.etapa === 'por_recibir' ? '<div><span class="alm-motivo alm-motivo-ambar">Por recibir</span></div>'
      : p.etapa === 'por_liberar' ? '<div><span class="alm-motivo alm-motivo-violeta">Por liberar</span></div>' : '');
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
  cambiarTabAlmacen('inventario');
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

/* ════════════════════════════════════════════
   POR RECIBIR — lo que se marcó "Devuelto" y tiene que volver
   Primero las atrasadas (su salida ya llegó y no volvió), después las
   demoradas (más de N días esperando), después por antigüedad.
════════════════════════════════════════════ */
var _ALM_ORDEN_ALERTA = { atrasada: 0, demora: 1 };

/* Título de un renglón de tarea: "#C-x · cliente" y, si es un reintento,
   debajo "reintento de #C-y" (así el nombre no queda partido) */
function _almTituloLinea(p) {
  return '<strong>#' + _almEsc(p.codigo) + '</strong> · ' + _almEsc(p.destinatario || '—') +
    (p.codigo_original ? '<div class="alm-sub">reintento de #' + _almEsc(p.codigo_original) + '</div>' : '');
}
function _almCodigoHTML(p) {
  return '<strong>#' + _almEsc(p.codigo) + '</strong>' +
    (p.codigo_original ? '<div class="alm-sub">reintento de #' + _almEsc(p.codigo_original) + '</div>' : '');
}

function _almPintarRecibir() {
  var cont = document.getElementById('alm-recibir');
  if (!cont) return;
  var todas = _almPorRecibir();
  var lista = todas.filter(function(p) { return _almPasaFiltros('recibir', p); });
  _almContador('recibir', lista.length, todas.length);
  lista.sort(function(a, b) {
    var ka = _ALM_ORDEN_ALERTA[a.alerta] != null ? _ALM_ORDEN_ALERTA[a.alerta] : 2;
    var kb = _ALM_ORDEN_ALERTA[b.alerta] != null ? _ALM_ORDEN_ALERTA[b.alerta] : 2;
    return ka - kb || String(a.etapa_desde).localeCompare(String(b.etapa_desde));
  });
  cont.innerHTML = lista.length ? lista.map(function(p) {
    var espera = p.dias_etapa == null ? '' : p.dias_etapa === 0 ? 'desde hoy ' + _almEsc((p.etapa_desde || '').slice(11, 16))
      : 'hace ' + p.dias_etapa + (p.dias_etapa === 1 ? ' día' : ' días');
    var alerta = p.alerta === 'atrasada'
      ? ' <span class="alm-alerta-roja">Atrasada: salía ' + _almEsc(_almDia(p.fecha_salida)) + '</span>'
      : p.alerta === 'demora' ? ' <span class="alm-alerta-ambar">Esperando ' + p.dias_etapa + ' días</span>' : '';
    return '<div class="alm-linea alm-linea-tarea' + (p.alerta === 'atrasada' ? ' alm-linea-roja' : p.alerta === 'demora' ? ' alm-linea-ambar' : '') + '">' +
      _almFotosHTML(p) +
      '<div class="alm-linea-datos">' +
        _almTituloLinea(p) +
        '<div class="alm-sub">' + _almEsc(p.tienda) + (p.distrito ? ' · ' + _almEsc(p.distrito) : '') + '</div>' +
        '<div class="alm-linea-info"><i class="ti ti-motorbike" aria-hidden="true"></i> Lo trae <strong>' + _almEsc(p.motorizado || '—') + '</strong>' +
          (espera ? ' · ' + espera : '') + ' · ' +
          (p.fecha_salida ? 'sale ' + _almEsc(_almDia(p.fecha_salida)) : 'para devolver a la tienda') + alerta + '</div>' +
      '</div>' +
      '<div class="alm-linea-accion"><button type="button" class="btn btn-sm btn-primary" data-codigo="' + _almEsc(p.codigo) + '" ' +
        'data-fotos="' + (parseInt(p.fotos_devolucion_total, 10) || 0) + '" onclick="recibirPaqueteAlmacen(' + Number(p.id) + ', this)">' +
        '<i class="ti ti-package-import"></i> Recibido</button></div>' +
    '</div>';
  }).join('') : _almVacio('recibir', 'No hay nada por recibir.');
}

/* "Recibido": foto de devolución (la saca el almacén; tope 5) → PATCH
   /recibir → recién con la respuesta bien, la foto a la cola. */
window.recibirPaqueteAlmacen = async function(id, btn) {
  var codigo = (btn && btn.getAttribute('data-codigo')) || '';
  var fotos = parseInt(btn && btn.getAttribute('data-fotos'), 10) || 0;
  var foto = null;
  if (fotos >= _ALM_MAX_FOTOS_DEVOLUCION) {
    var seguir = await new Promise(function(resolve) {
      var abierta = abrirVentanaConfirmar({
        titulo: 'Recibido', icono: 'ti-package-import', botonOrigen: btn,
        infoHTML: '<strong>#' + _almEsc(codigo) + '</strong>',
        cuerpoHTML: 'Esta orden ya tiene ' + _ALM_MAX_FOTOS_DEVOLUCION + ' fotos de devolución: se marca recibida sin foto.',
        textoConfirmar: 'Marcar recibido',
        onConfirmar: async function() { resolve(true); return { cerrar: true }; },
        onCancelar: function() { resolve(false); },
      });
      if (!abierta) resolve(false);
    });
    if (!seguir) return;
  } else if (_almFotoPendiente && _almFotoPendiente.id === id) {
    foto = _almFotoPendiente.blob;
  } else {
    foto = await pedirFoto({ titulo: 'Foto de la devolución — #' + codigo, textoOk: 'Usar foto y marcar recibido' });
    if (!foto) return;
  }

  if (btn) btn.disabled = true;
  try {
    var r = await fetch(API + '/ordenes/' + id + '/recibir', { method: 'PATCH' });
    var d = await r.json().catch(function() { return {}; });
    if (r.status === 409) {
      _almFotoPendiente = null;
      showNotif(d.error || 'Esta orden ya cambió', 5000);
    } else if (!r.ok) {
      throw new Error(d.error || 'No se pudo registrar la recepción');
    } else {
      _almFotoPendiente = null;
      if (foto) {
        try { await encolarFoto(id, 'foto_devolucion', foto, codigo); }
        catch (e) { showNotif('Quedó recibido, pero no se pudo guardar la foto en este dispositivo.', 5000); }
      }
      showNotif('#' + codigo + ' recibido' + (d.etapa === 'por_liberar' ? ': falta liberar su salida' : ': queda para devolverlo a la tienda'), 4000);
    }
    _almFirma = null;
    await _recargarAlmacen();
  } catch (err) {
    if (foto) _almFotoPendiente = { id: id, blob: foto };
    if (btn) btn.disabled = false;
    showNotif((err && err.message) || 'Sin conexión: no se guardó nada.', 5000);
  }
};

/* ════════════════════════════════════════════
   SALIDAS POR FECHA — lo que vuelve a salir, por día de su nueva salida
════════════════════════════════════════════ */
function _almPintarSalidas() {
  var cont = document.getElementById('alm-salidas');
  if (!cont) return;
  var lista = _almPorRecibir().concat(_almPorLiberar()).filter(function(p) { return p.fecha_salida; });
  var filtradas = lista.filter(function(p) { return _almPasaFiltros('salidas', p); });
  _almContador('salidas', filtradas.length, lista.length);
  if (!filtradas.length) {
    cont.innerHTML = _almVacio('salidas', 'No hay salidas pendientes.');
    return;
  }
  var dias = {};
  lista.forEach(function(p) { (dias[p.fecha_salida] = dias[p.fecha_salida] || []).push(p); });
  cont.innerHTML = Object.keys(dias).sort().filter(function(f) {
    return dias[f].some(function(p) { return filtradas.indexOf(p) >= 0; });
  }).map(function(f) {
    var ps = dias[f].sort(function(a, b) { return String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true }); });
    var visibles = ps.filter(function(p) { return filtradas.indexOf(p) >= 0; });
    var listas = ps.filter(function(p) { return p.etapa === 'por_liberar'; });
    var faltan = ps.length - listas.length;
    var pasado = f < _almDatos.hoy;
    /* Una salida se libera recién el día que sale (el servidor lo vuelve
       a revisar): antes, la orden se ve con el botón apagado */
    var llego = f <= _almDatos.hoy;
    var saleEl = 'Sale el ' + _almEsc(fechaCortaDia(f));
    return '<div class="alm-dia' + (pasado ? ' alm-dia-pasado' : '') + '">' +
      '<div class="alm-dia-cab">' +
        '<div><strong>' + _almEsc(_almDia(f)) + '</strong>' + (pasado ? ' <span class="alm-alerta-roja">ya pasó</span>' : '') +
          '<div class="alm-sub">' + ps.length + (ps.length === 1 ? ' orden' : ' órdenes') +
            (listas.length ? ' · ' + listas.length + (llego ? ' para liberar' : (listas.length === 1 ? ' ya recibida' : ' ya recibidas')) : '') +
            (faltan ? ' · <span style="color:var(--color-amber-text)">' + faltan + ' sin recibir</span>' : '') +
            (visibles.length < ps.length ? ' · <span class="alm-filtrado">mostrando ' + visibles.length + ' con los filtros</span>' : '') + '</div></div>' +
        (listas.length ? '<button type="button" class="btn btn-sm"' +
          (llego ? ' onclick="liberarDiaAlmacen(\'' + f + '\', ' + listas.length + ', this)"'
                 : ' disabled title="' + saleEl + ': se libera ese día"') + '>' +
          '<i class="ti ti-truck-delivery"></i> Liberar todas (' + listas.length + ')</button>' : '') +
      '</div>' +
      visibles.map(function(p) {
        /* Ya recibida: "Devolver a tienda" (no vuelve a salir) al lado de Liberar */
        var aTienda = '<button type="button" class="btn btn-sm" onclick="paraTiendaAlmacen(' + Number(p.id) + ', this)">' +
          '<i class="ti ti-building-store" aria-hidden="true"></i> Devolver a tienda</button>';
        /* Cualquiera (también "Falta recibir" y un día que ya pasó): otro día de salida */
        var cambiar = '<button type="button" class="btn btn-sm" onclick="cambiarFechaSalidaAlmacen(' + Number(p.id) + ', this)">' +
          '<i class="ti ti-calendar-event" aria-hidden="true"></i> Cambiar fecha de salida</button>';
        var accion = cambiar + (p.etapa !== 'por_liberar'
          ? '<span class="alm-motivo alm-motivo-ambar" title="Lo trae ' + _almEsc(p.motorizado) + '">Falta recibir</span>'
          : llego
          ? aTienda + '<button type="button" class="btn btn-sm btn-primary" onclick="liberarSalidaAlmacen(' + Number(p.id) + ', this)">Liberar</button>'
          : aTienda + '<button type="button" class="btn btn-sm btn-primary" disabled title="Se libera ese día">Liberar</button>');
        return '<div class="alm-linea alm-linea-dos">' + _almFotosHTML(p) +
          '<div class="alm-linea-datos">' + _almTituloLinea(p) + '<div class="alm-sub">' +
            _almEsc(p.distrito || '—') + ' · ' + _almEsc(p.tienda) +
            (p.etapa !== 'por_liberar' && p.motorizado ? ' · lo trae ' + _almEsc(p.motorizado) : '') + '</div>' +
            /* El día de salida en cada orden (no solo en el título del bloque) */
            '<div class="alm-sale-linea' + (pasado ? ' alm-sale-pasado' : '') + '"><i class="ti ti-calendar-event" aria-hidden="true"></i> ' +
              saleEl + (pasado ? ' (ya pasó)' : '') + '</div></div>' +
          '<div class="alm-linea-accion">' + accion + '</div>' +
        '</div>';
      }).join('') +
    '</div>';
  }).join('');
}

window.liberarSalidaAlmacen = async function(id, btn) {
  if (btn) btn.disabled = true;
  try {
    var r = await fetch(API + '/ordenes/' + id + '/liberar', { method: 'PATCH' });
    var d = await r.json().catch(function() { return {}; });
    showNotif(r.ok ? 'Salida liberada: ya está en Asignación' : (d.error || 'No se pudo liberar'), 4000);
  } catch (e) {
    showNotif('Sin conexión: no se liberó.', 4000);
  }
  _almFirma = null;
  await _recargarAlmacen();
};

/* "Devolver a tienda" (D-047): la orden ya recibida no vuelve a salir.
   El servidor dice qué pasa con la plata (GET /para-tienda); al confirmar
   queda Cancelada y pasa a "Para la tienda". */
function _almTextoPlataParaTienda(i) {
  var soles = function(n) { return n != null ? ' (S/ ' + Number(n).toFixed(2) + ')' : ''; };
  if (i.cobra) {
    return 'Salió a reparto y ese viaje no se cobró: al devolverla, <strong>se le cobrará el delivery a la tienda' +
      soles(i.cobro_delivery) + '</strong> y <strong>se le pagará el viaje a ' +
      (i.moto ? _almEsc(i.moto) : 'el motorizado que la llevó') + soles(i.pago_viaje) + '</strong>.';
  }
  if (i.motivo === 'ausente') {
    return '<strong>No se cobra:</strong> el viaje ya se cobró en el ausente original (ni a la tienda ni otro viaje al motorizado).';
  }
  return '<strong>No se cobra:</strong> no salió a reparto (no se le cobra a la tienda ni se le paga a ningún motorizado).';
}

window.paraTiendaAlmacen = async function(id, btn) {
  var info;
  try {
    var r = await fetch(API + '/ordenes/' + id + '/para-tienda');
    info = await r.json().catch(function() { return {}; });
    if (!r.ok) {
      showNotif(info.error || 'No se pudo leer la orden', 4000);
      _almFirma = null;
      _recargarAlmacen();
      return;
    }
  } catch (e) {
    showNotif('Sin conexión: no se hizo nada.', 4000);
    return;
  }
  abrirVentanaConfirmar({
    titulo: '¿Está seguro de pasar esta orden a \'Para la tienda\'?',
    icono: 'ti-building-store', botonOrigen: btn,
    infoHTML: '<strong>#' + _almEsc(info.codigo) + '</strong>',
    cuerpoHTML: 'Sale de "Salidas por fecha", queda <strong>Cancelada</strong> y pasa a "Para la tienda".' +
      '<div style="margin-top:8px">' + _almTextoPlataParaTienda(info) + '</div>',
    textoConfirmar: 'Confirmar',
    onConfirmar: async function() {
      var r2 = await fetch(API + '/ordenes/' + id + '/para-tienda', { method: 'PATCH' });
      var d = await r2.json().catch(function() { return {}; });
      if (!r2.ok) return { error: d.error || 'No se pudo pasar a "Para la tienda".' };
      _almFirma = null;
      _recargarAlmacen();
      return { cerrar: true, aviso: '#' + d.codigo + ' pasó a "Para la tienda" (cancelada)' };
    },
  });
};

/* "Cambiar fecha de salida" (11/12): la tienda acordó otro día con el
   cliente. Entre hoy y hoy + 30 (lo revisa el servidor, como el "Devuelto"). */
window.cambiarFechaSalidaAlmacen = function(id, btn) {
  var p = _almDatos.paquetes.find(function(x) { return String(x.id) === String(id); });
  if (!p) return;
  var hoy = hoyLima(0);
  var dias = typeof _DIAS_NUEVA_SALIDA_ADELANTE === 'number' ? _DIAS_NUEVA_SALIDA_ADELANTE : 30;
  var sugerida = p.fecha_salida && p.fecha_salida >= hoy ? p.fecha_salida : hoy;
  abrirVentanaConfirmar({
    titulo: 'Cambiar fecha de salida', icono: 'ti-calendar-event', botonOrigen: btn,
    infoHTML: '<strong>#' + _almEsc(p.codigo) + '</strong>' +
      (p.fecha_salida ? ' · salida actual: ' + _almEsc(fechaCortaDia(p.fecha_salida)) + (p.fecha_salida < hoy ? ' (ya pasó)' : '') : ''),
    cuerpoHTML: '<label style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--color-text-secondary)">' +
        'Nueva fecha de salida' +
        '<input type="date" class="search-box alm-nueva-fecha" style="width:auto" value="' + sugerida + '" min="' + hoy + '" max="' + hoyLima(dias) + '" />' +
      '</label>' +
      '<div style="font-size:12px;color:var(--color-text-tertiary);margin-top:8px">Pasa al bloque de ese día y se libera recién ese día. La plata no cambia.</div>',
    textoConfirmar: 'Cambiar fecha',
    onConfirmar: async function(ventana) {
      var inp = ventana.querySelector('.alm-nueva-fecha');
      var fecha = inp ? inp.value : '';
      if (!fecha) return { error: 'Elegí la nueva fecha de salida.' };
      var r = await fetch(API + '/ordenes/' + id + '/fecha-salida', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fecha: fecha }),
      });
      var d = await r.json().catch(function() { return {}; });
      if (!r.ok) return { error: d.error || 'No se pudo cambiar la fecha.' };
      _almFirma = null;
      _recargarAlmacen();
      return { cerrar: true, aviso: d.sinCambios ? 'La fecha ya era esa: no cambió nada.'
        : '#' + d.codigo + ' sale el ' + fechaCortaDia(d.fecha) };
    },
  });
};

window.liberarDiaAlmacen = function(fecha, n, btn) {
  abrirVentanaConfirmar({
    titulo: 'Liberar las salidas del día', icono: 'ti-truck-delivery', botonOrigen: btn,
    infoHTML: '<strong>' + _almEsc(_almDia(fecha)) + '</strong>',
    cuerpoHTML: 'Vas a liberar ' + n + (n === 1 ? ' orden ya recibida' : ' órdenes ya recibidas') +
      ': pasan a Asignación. Las que todavía no volvieron quedan esperando.',
    textoConfirmar: 'Liberar ' + n,
    onConfirmar: async function() {
      var r = await fetch(API + '/ordenes/liberar-dia', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fecha: fecha }),
      });
      var d = await r.json().catch(function() { return {}; });
      if (!r.ok) return { error: d.error };
      _almFirma = null;
      _recargarAlmacen();
      return { cerrar: true, aviso: d.liberadas + (d.liberadas === 1 ? ' salida liberada' : ' salidas liberadas') + ': ya están en Asignación' };
    },
  });
};

/* ════════════════════════════════════════════
   SALIERON CON MOTORIZADO — quién se llevó qué y cuándo (un día)
════════════════════════════════════════════ */
var _almSalieronFirma = null;
var _almSalieron = null;   /* { fecha, salidas } de la última lectura */

window.cargarSalieronAlmacen = async function() {
  var cont = document.getElementById('alm-salieron');
  var inp = document.getElementById('f-alm-salieron');
  if (!cont) return;
  var fecha = (inp && inp.value) || hoyLima(0);
  try {
    var r = await fetch(API + '/almacen/salidas?fecha=' + encodeURIComponent(fecha));
    var d = await r.json();
    if (!r.ok) throw new Error(d.error);
    var firma = fecha + JSON.stringify(d.salidas);
    if (firma === _almSalieronFirma) return;
    _almSalieronFirma = firma;
    _almSalieron = { fecha: fecha, salidas: d.salidas };
    _almMotosSelect('salieron', d.salidas);
    _almPintarSalieron();
  } catch (e) {
    _almSalieronFirma = null;
    _almSalieron = null;
    _almContador('salieron', 0, 0);
    cont.innerHTML = '<div class="alm-vacio" style="color:var(--color-red-text)">No se pudieron leer las salidas.</div>';
  }
};

function _almPintarSalieron() {
  var cont = document.getElementById('alm-salieron');
  if (!cont || !_almSalieron) return;
  var fecha = _almSalieron.fecha;
  var todas = _almSalieron.salidas;
  var lista = todas.filter(function(s) { return _almPasaFiltros('salieron', s); });
  _almContador('salieron', lista.length, todas.length);
  if (!lista.length) {
    cont.innerHTML = _almVacio('salieron', 'Ningún paquete salió con un motorizado ' + (fecha === hoyLima(0) ? 'hoy' : 'el ' + _almEsc(fechaCortaDia(fecha))) + '.');
    return;
  }
  var motos = {};
  lista.forEach(function(s) { (motos[s.motorizado || '—'] = motos[s.motorizado || '—'] || []).push(s); });
  cont.innerHTML = Object.keys(motos).sort().map(function(m) {
    var ss = motos[m];
    return '<div class="alm-dia">' +
      '<div class="alm-dia-cab"><div><strong><i class="ti ti-motorbike" aria-hidden="true"></i> ' + _almEsc(m) + '</strong>' +
        '<div class="alm-sub">' + ss.length + (ss.length === 1 ? ' paquete' : ' paquetes') + '</div></div></div>' +
      ss.map(function(s) {
        return '<div class="alm-linea">' + _almFotosHTML(s) +
          '<div class="alm-linea-datos"><strong>#' + _almEsc(s.codigo) + '</strong> · ' + _almEsc(s.destinatario || '—') +
            '<div class="alm-sub">' + _almEsc(s.distrito || '—') + ' · ' + _almEsc(s.tienda) + (s.usuario ? ' · asignó ' + _almEsc(s.usuario) : '') + '</div></div>' +
          '<div class="alm-linea-accion alm-hora">' + _almEsc((s.creado_en || '').slice(11, 16)) + '</div>' +
        '</div>';
      }).join('') +
    '</div>';
  }).join('');
}

/* ════════════════════════════════════════════
   PARA LA TIENDA — lo recibido que vuelve a la tienda
   "Devuelto a la tienda" es el mismo de la página Devolución Tienda
   (confirmarDevolucionTienda: foto de la entrega → PATCH /devolver-tienda
   → la foto a la cola).
════════════════════════════════════════════ */
var _ALM_CONDICION = { cambio: 'Cambio', recojo: 'Recojo', 'escoge-talla': 'Escoge talla' };

function _almPintarTienda() {
  var cont = document.getElementById('alm-tienda');
  if (!cont) return;
  var todas = _almParaTienda();
  var lista = todas.filter(function(p) { return _almPasaFiltros('tienda', p); })
    .sort(function(a, b) { return String(a.desde).localeCompare(String(b.desde)); });
  _almContador('tienda', lista.length, todas.length);
  cont.innerHTML = lista.length ? lista.map(function(p) {
    var motivo = p.condicion_especial ? (_ALM_CONDICION[p.condicion_especial] || p.condicion_especial) : 'Cancelado';
    return '<div class="alm-linea alm-linea-tarea">' + _almFotosHTML(p) +
      '<div class="alm-linea-datos">' + _almTituloLinea(p) +
        '<div class="alm-sub">' + _almEsc(p.tienda) + (p.distrito ? ' · ' + _almEsc(p.distrito) : '') + '</div>' +
        '<div class="alm-linea-info"><span class="alm-motivo">' + _almEsc(motivo) + '</span>' +
          (p.desde ? ' · en almacén desde ' + _almEsc(_almFecha(p.desde)) : '') + '</div>' +
      '</div>' +
      '<div class="alm-linea-accion alm-acciones">' +
        /* Solo CANCELADO sin condición especial: el cliente quiso reprogramar */
        (p.estado === 'cancelado' && !p.condicion_especial
          ? '<button type="button" class="btn btn-sm" onclick="reprogramarSalidaAlmacen(' + Number(p.id) + ', this)">' +
              '<i class="ti ti-calendar-repeat" aria-hidden="true"></i> Reprogramar salida</button>'
          : '') +
        '<button type="button" class="btn btn-sm btn-primary" data-codigo="' + _almEsc(p.codigo) + '" ' +
        'onclick="confirmarDevolucionTienda(' + Number(p.id) + ', this)"><i class="ti ti-building-store"></i> Devuelto a la tienda</button></div>' +
    '</div>';
  }).join('') : _almVacio('tienda', 'No hay nada para devolver a la tienda.');
}

/* "Reprogramar salida" (14/12): una cancelada de "Para la tienda" que el
   cliente quiso reprogramar. Vuelve a En proceso, ya recibida, y sale en
   "Salidas por fecha" el día elegido (hoy a hoy + 30; lo revisa el
   servidor). "No salió" se conserva hasta que se le asigne un moto. */
window.reprogramarSalidaAlmacen = function(id, btn) {
  var p = _almDatos.paquetes.find(function(x) { return String(x.id) === String(id); });
  if (!p) return;
  var hoy = hoyLima(0);
  var dias = typeof _DIAS_NUEVA_SALIDA_ADELANTE === 'number' ? _DIAS_NUEVA_SALIDA_ADELANTE : 30;
  abrirVentanaConfirmar({
    titulo: 'Reprogramar salida', icono: 'ti-calendar-repeat', botonOrigen: btn,
    infoHTML: '<strong>#' + _almEsc(p.codigo) + '</strong> · ' + _almEsc(p.tienda) + ' · Cancelado',
    cuerpoHTML: '<label style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--color-text-secondary)">' +
        'Fecha de salida' +
        '<input type="date" class="search-box alm-nueva-fecha" style="width:auto" value="' + hoy + '" min="' + hoy + '" max="' + hoyLima(dias) + '" />' +
      '</label>' +
      '<div style="font-size:13px;margin-top:10px">Sale de "Para la tienda", vuelve a <strong>En proceso</strong> y pasa a ' +
        '"Salidas por fecha" ese día, ya recibida (se libera ese día).</div>' +
      '<div style="font-size:12px;color:var(--color-text-tertiary);margin-top:6px">La plata no cambia: ni una cancelada ni una en proceso se cobran.</div>',
    textoConfirmar: 'Reprogramar',
    onConfirmar: async function(ventana) {
      var inp = ventana.querySelector('.alm-nueva-fecha');
      var fecha = inp ? inp.value : '';
      if (!fecha) return { error: 'Elegí la fecha de salida.' };
      var r = await fetch(API + '/ordenes/' + id + '/reprogramar-salida', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fecha: fecha }),
      });
      var d = await r.json().catch(function() { return {}; });
      if (!r.ok) return { error: d.error || 'No se pudo reprogramar.' };
      _almFirma = null;
      _recargarAlmacen();
      return { cerrar: true, aviso: '#' + d.codigo + ' reprogramada: sale el ' + fechaCortaDia(d.fecha) + ' (en "Salidas por fecha")' };
    },
  });
};

/* "Cambiar origen" (14/12) en "En almacén": muestra los otros dos orígenes.
   Es el mismo dato de la orden (Todos los pedidos, Actualizar orden). */
window.cambiarOrigenAlmacen = function(id, btn) {
  var p = _almDatos.paquetes.find(function(x) { return String(x.id) === String(id); });
  if (!p) return;
  var otros = _ORIGENES.filter(function(o) { return o !== p.origen; });
  abrirVentanaConfirmar({
    titulo: 'Cambiar origen', icono: 'ti-map-pin', botonOrigen: btn,
    infoHTML: '<strong>#' + _almEsc(p.codigo) + '</strong> · origen actual: ' + origenEtiquetaHTML(p.origen || '—'),
    cuerpoHTML: '<div style="font-size:13px;color:var(--color-text-secondary);margin-bottom:8px">Nuevo origen (dónde se recogió):</div>' +
      origenBotonesHTML('alm-origen-nuevo', null, false, otros) +
      '<div style="font-size:12px;color:var(--color-text-tertiary);margin-top:10px">Pasa al grupo del nuevo origen. Solo informativo: la plata no cambia.</div>',
    textoConfirmar: 'Cambiar origen',
    onConfirmar: async function(ventana) {
      var marcado = ventana.querySelector('input[name="alm-origen-nuevo"]:checked');
      if (!marcado) return { error: 'Elegí el nuevo origen.' };
      var r = await fetch(API + '/ordenes/' + id + '/origen', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origen: marcado.value }),
      });
      var d = await r.json().catch(function() { return {}; });
      if (!r.ok) return { error: d.error || 'No se pudo cambiar el origen.' };
      _almFirma = null;
      _recargarAlmacen();
      return { cerrar: true, aviso: d.sinCambios ? 'El origen ya era ese: no cambió nada.'
        : '#' + d.codigo + ': origen ' + (d.origenAntes || '—') + ' → ' + d.origen };
    },
  });
};

/* ════════════════════════════════════════════
   EN ALMACÉN (12/12) — lo que Velox tiene físicamente ahora
   (_almEnAlmacen), en tres grupos por ORIGEN (dónde se recogió:
   GAMARRA / LIMA / OFICINA), cada uno con su total arriba. Filtros:
   buscador, tienda, motivo (_almMotivoEnAlmacen) y días en almacén.
════════════════════════════════════════════ */
var _ALM_MOTIVO_EN_ALMACEN = {
  por_liberar: 'Recibido · espera su salida',
  liberada:    'Liberado · espera motorizado',
  para_tienda: 'Para la tienda',
  sin_asignar: 'Nuevo · sin asignar',
};
/* Por qué está en el almacén, mirando la etapa (no solo el motivo del libro) */
function _almMotivoEnAlmacen(p) {
  if (p.etapa === 'por_liberar') return 'por_liberar';
  if (p.custodia === 'almacen' && !p.etapa && (p.estado === 'cancelado' || p.condicion_especial)) return 'para_tienda';   /* = _almParaTienda */
  if (p.estado === 'en-proceso' && ['reprogramado', 'devuelto', 'ausente', 'no_entregado'].indexOf(p.motivo) >= 0) return 'liberada';
  return p.motivo || 'sin_asignar';
}
function _almTextoMotivoEnAlmacen(k) { return _ALM_MOTIVO_EN_ALMACEN[k] || _almMotivo(k); }
/* Rango de "Días en almacén" (desde que entró a esta custodia) */
function _almRangoDias(p) {
  if (p.dias == null) return 'sin';
  if (p.dias <= 0) return 'hoy';
  return p.dias <= _almDatos.dias_alerta ? '1-3' : 'mas';
}

function _almPintarEnAlmacen() {
  var cont = document.getElementById('alm-en-almacen');
  var tot = document.getElementById('alm-en-almacen-totales');
  if (!cont) return;
  var todas = _almEnAlmacen();
  var motivo = _almValor('f-alm-motivo-en-almacen');
  var dias = _almValor('f-alm-dias-en-almacen');
  var lista = todas.filter(function(p) {
    if (motivo && _almMotivoEnAlmacen(p) !== motivo) return false;
    if (dias && _almRangoDias(p) !== dias) return false;
    return _almPasaFiltros('en-almacen', p);
  }).sort(function(a, b) {
    /* Lo más viejo primero; los "sin dato" al final */
    if (!a.desde !== !b.desde) return a.desde ? -1 : 1;
    return String(a.desde || '').localeCompare(String(b.desde || '')) || a.id - b.id;
  });
  _almContador('en-almacen', lista.length, todas.length);

  /* Grupos: los tres de siempre (aunque estén en 0) y, si apareciera otro
     origen en la base, al final */
  var grupos = (typeof _ORIGENES !== 'undefined' ? _ORIGENES : ['GAMARRA', 'LIMA', 'OFICINA']).slice();
  todas.forEach(function(p) { var o = p.origen || 'SIN ORIGEN'; if (grupos.indexOf(o) < 0) grupos.push(o); });
  var deGrupo = function(arr, g) { return arr.filter(function(p) { return (p.origen || 'SIN ORIGEN') === g; }); };
  var hayFiltro = _almHayFiltro('en-almacen');

  if (tot) {
    tot.innerHTML = grupos.map(function(g) {
      var n = deGrupo(lista, g).length, total = deGrupo(todas, g).length;
      return '<button type="button" class="alm-origen-total" onclick="irGrupoEnAlmacen(\'' + _almEsc(g) + '\')" ' +
        'title="Ir al grupo ' + _almEsc(g) + '">' + origenEtiquetaHTML(g) +
        ' <strong>' + (hayFiltro && n !== total ? n + ' de ' + total : total) + '</strong></button>';
    }).join('') +
    '<span class="alm-origen-total alm-origen-total-suma">Total <strong>' +
      (hayFiltro && lista.length !== todas.length ? lista.length + ' de ' + todas.length : todas.length) + '</strong></span>';
  }

  if (!todas.length) { cont.innerHTML = _almVacio('en-almacen', 'No hay paquetes en el almacén.'); return; }
  if (!lista.length) { cont.innerHTML = _almVacio('en-almacen', 'No hay paquetes en el almacén.'); return; }

  cont.innerHTML = grupos.map(function(g) {
    var delGrupo = deGrupo(lista, g);
    if (!delGrupo.length && hayFiltro) return '';
    return '<div class="alm-dia alm-grupo-origen" id="alm-grupo-' + _almEsc(g.toLowerCase().replace(/[^a-z]/g, '')) + '">' +
      '<div class="alm-dia-cab"><span>' + origenEtiquetaHTML(g) + '</span>' +
        '<strong>' + delGrupo.length + (delGrupo.length === 1 ? ' paquete' : ' paquetes') + '</strong></div>' +
      (delGrupo.length ? delGrupo.map(function(p) {
        var k = _almMotivoEnAlmacen(p);
        var clase = k === 'por_liberar' ? ' alm-motivo-violeta' : k === 'para_tienda' ? ' alm-motivo-ambar' : '';
        return '<div class="alm-linea alm-linea-tarea' + (_almEsViejo(p) ? ' alm-linea-ambar' : '') + '">' +
          _almFotosHTML(p) +
          '<div class="alm-linea-datos">' + _almTituloLinea(p) +
            '<div class="alm-sub">' + _almEsc(p.tienda) + (p.distrito ? ' · ' + _almEsc(p.distrito) : '') + '</div>' +
            '<div class="alm-linea-info"><span class="alm-motivo' + clase + '">' + _almEsc(_almTextoMotivoEnAlmacen(k)) + '</span>' +
              (p.dias === 0 ? ' · entró hoy' : ' · en almacén: ' + _almDias(p)) +
              (k === 'por_liberar' && p.fecha_salida ? ' · sale ' + _almEsc(_almDia(p.fecha_salida)) : '') + '</div>' +
          '</div>' +
          '<div class="alm-linea-accion alm-acciones">' +
            '<button type="button" class="btn btn-sm" onclick="cambiarOrigenAlmacen(' + Number(p.id) + ', this)">' +
              '<i class="ti ti-map-pin" aria-hidden="true"></i> Cambiar origen</button>' +
            '<button type="button" class="btn btn-sm" onclick="abrirHistorialPaquete(' + Number(p.id_paquete) + ')">' +
              '<i class="ti ti-history"></i> Historial</button></div>' +
        '</div>';
      }).join('') : '<div class="alm-sub" style="padding:4px 10px 6px">Nada en el almacén de ' + _almEsc(g) + '.</div>') +
    '</div>';
  }).join('');
}

/* Tocar un total de arriba lleva a su grupo */
window.irGrupoEnAlmacen = function(g) {
  var el = document.getElementById('alm-grupo-' + String(g).toLowerCase().replace(/[^a-z]/g, ''));
  /* Sin "smooth": con 30+ paquetes el salto es largo y se cortaba en el celular */
  if (el) el.scrollIntoView({ block: 'start' });
};

/* ════════════════════════════════════════════
   SIN INGRESO — reprogramación especial (botón amarillo)
════════════════════════════════════════════ */
function _almPintarSinIngreso() {
  var cont = document.getElementById('alm-sin-ingreso');
  if (!cont) return;
  var todas = _almSinIngreso();
  var lista = todas.filter(function(p) { return _almPasaFiltros('sin-ingreso', p); })
    .sort(function(a, b) { return String(a.fecha_salida).localeCompare(String(b.fecha_salida)); });
  _almContador('sin-ingreso', lista.length, todas.length);
  cont.innerHTML = lista.length ? lista.map(function(p) {
    return '<div class="alm-linea alm-linea-tarea">' + _almFotosHTML(p) +
      '<div class="alm-linea-datos">' +
        _almTituloLinea(p) +
        '<div class="alm-sub">' + _almEsc(p.tienda) + (p.distrito ? ' · ' + _almEsc(p.distrito) : '') + '</div>' +
        '<div class="alm-linea-info"><i class="ti ti-motorbike" aria-hidden="true"></i> Lo tiene <strong>' + _almEsc(p.motorizado || '—') + '</strong>' +
          (p.fecha_salida ? ' · sale ' + _almEsc(_almDia(p.fecha_salida)) : '') +
          (p.sin_ingreso_en ? ' · aprobado ' + _almEsc(_almFecha(p.sin_ingreso_en)) + (p.sin_ingreso_por ? ' por ' + _almEsc(p.sin_ingreso_por) : '') : '') +
        '</div>' +
      '</div>' +
      '<div class="alm-linea-accion"><button class="btn btn-sm" onclick="abrirHistorialPaquete(' + Number(p.id_paquete) + ')"><i class="ti ti-history"></i> Historial</button></div>' +
    '</div>';
  }).join('') : _almVacio('sin-ingreso', 'No hay paquetes sin ingreso.');
}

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
