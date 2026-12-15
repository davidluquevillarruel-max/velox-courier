/* ============================================================
   utils.js — Funciones utilitarias globales
   CourierAdmin · Sistema de gestión interna
   ============================================================ */

/* "ALMACÉN · No salió" (D-047): la opción de los selectores de moto
   (Asignación y Actualizar orden) para una orden que NO salió a reparto.
   No es un moto: el servidor la guarda como ordenes.no_salio, sin moto
   (PATCH /asignar con { almacen: true }). */
var NOMBRE_ALMACEN_NO_SALIO = 'ALMACÉN · No salió';

/* Celda y nombre del moto de una orden en las tablas: el moto, la marca
   "No salió" o "Sin asignar". El nombre es el que usan los filtros
   (data-motorizado, ver js/filters.js) */
function nombreMotoOrden(o) {
  return o.motorizado || (o.no_salio ? NOMBRE_ALMACEN_NO_SALIO : 'Sin asignar');
}
function celdaMotoOrden(o) {
  if (o.motorizado) return escHTML(o.motorizado);
  if (o.no_salio) {
    return '<span class="badge reprogramado" title="Volvió al almacén sin salir a reparto: no cobra delivery ni paga moto">' +
      '<i class="ti ti-building-warehouse" aria-hidden="true"></i> No salió</span>';
  }
  return '<span style="color:var(--color-text-tertiary)">Sin asignar</span>';
}

/**
 * Muestra la fecha actual en el footer del sidebar.
 */
/* ============================================================
   AUTENTICACIÓN POR COOKIE — interceptor global de fetch
   Pegar este bloque al INICIO de utils.js (después de la cabecera).

   Hace tres cosas, para TODAS las llamadas fetch del sistema, sin
   tener que tocar cada archivo:
     1. Envía siempre la cookie de sesión (credentials: 'include').
     2. Si el servidor responde 401 (sesión caída/inválida),
        limpia la sesión local y manda al login.
     3. Evita bucles: no redirige si ya estamos en login.html.
   ============================================================ */
(function() {
  var _fetch = window.fetch;

  window.fetch = function(url, options) {
    options = options || {};
    /* Adjuntar la cookie en cada petición al mismo origen */
    if (options.credentials === undefined) {
      options.credentials = 'include';
    }

    return _fetch(url, options).then(function(res) {
      /* Sesión expirada o no autenticado → volver al login */
      if (res.status === 401) {
        var enLogin = window.location.pathname.indexOf('login.html') !== -1;
        if (!enLogin) {
          localStorage.removeItem('velox_usuario');
          /* Si la sesión se cerró porque la contraseña cambió en otro
             equipo (CLAUDE.md, "Cambiar contraseña"), el login lo explica (?motivo=password) */
          res.clone().json().catch(function() { return {}; }).then(function(b) {
            window.location.href = 'login.html' + (b && b.sesionCerrada ? '?motivo=password' : '');
          });
        }
      }
      return res;
    });
  };

  /* Cerrar sesión: borra la cookie en el servidor y limpia local */
  window.cerrarSesion = async function() {
    try {
      await _fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch (e) { /* ignorar: igual limpiamos y salimos */ }
    localStorage.removeItem('velox_usuario');
    window.location.href = 'login.html';
  };
})();



(function initFecha() {
  const hoy = new Date();
  const el = document.getElementById('fecha-hoy');
  if (el) {
    el.textContent = hoy.toLocaleDateString('es-PE', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }
})();

/**
 * Muestra una notificación flotante temporal.
 * @param {string} msg - Texto a mostrar
 * @param {number} duracion - Milisegundos antes de ocultarse (default: 2500)
 */
function showNotif(msg, duracion = 2500) {
  const n = document.getElementById('notif');
  if (!n) return;
  n.textContent = msg;
  n.style.display = 'block';
  clearTimeout(n._timer);
  n._timer = setTimeout(() => { n.style.display = 'none'; }, duracion);
}

/* ============================================================
   FECHAS DE LIMA (para mostrar; las que mandan las calcula el servidor)
   ============================================================ */
/* 'YYYY-MM-DD' de hoy en Lima, o `dias` después */
function hoyLima(dias) {
  var d = new Date(Date.now() + (dias || 0) * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(d);
}
/* 'YYYY-MM-DD' → 'mié 03/12' */
function fechaCortaDia(f) {
  if (!f) return '';
  var p = String(f).slice(0, 10).split('-');
  var dia = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay()];
  return dia + ' ' + p[2] + '/' + p[1];
}
/* La misma regla que fechaSalidaSiguiente del servidor (routes/ordenes.js):
   el día siguiente a su reparto, nunca antes de hoy. Solo para mostrarla
   en la ventana: la que se guarda la calcula el servidor. */
function fechaSalidaSiguienteLima(fechaReparto) {
  var hoy = hoyLima(0);
  if (!fechaReparto) return { fecha: hoy, ajustada: false };
  var p = String(fechaReparto).slice(0, 10).split('-');
  var sig = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + 1)).toISOString().slice(0, 10);
  return sig < hoy ? { fecha: hoy, ajustada: true } : { fecha: sig, ajustada: false };
}

function escHTML(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* Datos de la orden en el botón que abre una ventana de devolución
   (Pendiente devolución y "Actualizar orden"): la ventana los lee de ahí */
function atributosOrdenVentana(o) {
  return 'data-codigo="' + escHTML(o.codigo) + '" data-cliente="' + escHTML(o.dest_nombre) + '" ' +
    'data-moto="' + escHTML(o.motorizado || '') + '" data-estado="' + escHTML(o.estado) + '" ' +
    'data-condicion="' + escHTML(o.condicionEspecial || '') + '" ' +
    'data-fecha-reparto="' + escHTML(o.fecha_reparto || o.fecha_asignacion || o.fecha || '') + '"';
}

/* ============================================================
   VENTANA DE CONFIRMACIÓN DEL SISTEMA (no confirm())
   La usan "Sin ingreso" y "Devuelto" (Pendiente devolución, "Actualizar
   orden"). El mismo comportamiento que la de Autoasignar:
   · Cancelar es el azul y queda con el foco: Enter cancela.
   · Cancelar, Esc, tocar afuera o el botón atrás del celular (entrada
     propia en el historial) cierran sin hacer nada.
   · Mientras corre onConfirmar, todo desactivado y Esc / afuera no
     cierran: un doble toque manda una sola vez.
   opciones: { titulo, icono, infoHTML, cuerpoHTML, textoConfirmar,
     claseConfirmar, textoEnCurso, botonOrigen,
     onConfirmar(ventana) → Promise<{ cerrar, aviso } | { error }>,
     onCancelar() opcional: se llama si se cierra SIN confirmar }
   onConfirmar decide: { cerrar: true, aviso } cierra y avisa; { error }
   deja la ventana abierta con el error en rojo.
   ============================================================ */
var _ventanaConf = null;

function abrirVentanaConfirmar(op) {
  if (_ventanaConf) return null;
  var el = document.createElement('div');
  el.className = 'ventana-conf-overlay';
  el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.40);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  el.innerHTML =
    '<div role="alertdialog" aria-modal="true" aria-labelledby="ventana-conf-titulo" ' +
         'style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:24px;width:440px;max-width:100%;max-height:90vh;overflow-y:auto;box-shadow:var(--shadow-lg)">' +
      '<div id="ventana-conf-titulo" style="font-size:16px;font-weight:600;margin-bottom:10px">' +
        (op.icono ? '<i class="ti ' + op.icono + '" aria-hidden="true"></i> ' : '') + escHTML(op.titulo) + '</div>' +
      (op.infoHTML ? '<div style="font-size:13px;color:var(--color-text-secondary);background:var(--color-bg-secondary);padding:8px 12px;border-radius:var(--radius-md);margin-bottom:12px">' + op.infoHTML + '</div>' : '') +
      '<div class="ventana-conf-cuerpo" style="font-size:14px;line-height:1.5">' + (op.cuerpoHTML || '') + '</div>' +
      '<div class="ventana-conf-error" role="alert" style="display:none;font-size:13px;color:var(--color-red-text);margin-top:10px"></div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:18px">' +
        '<button type="button" class="btn ' + (op.claseConfirmar || '') + ' ventana-conf-ok">' + escHTML(op.textoConfirmar || 'Confirmar') + '</button>' +
        '<button type="button" class="btn btn-primary ventana-conf-cancelar">Cancelar</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(el);

  var estado = { el: el, ejecutando: false, historial: false, origen: op.botonOrigen || null };
  _ventanaConf = estado;
  var btnOk = el.querySelector('.ventana-conf-ok');
  var btnCancelar = el.querySelector('.ventana-conf-cancelar');
  var errEl = el.querySelector('.ventana-conf-error');

  function cerrar(porAtras) {
    if (_ventanaConf !== estado) return;
    if (!estado.confirmado && typeof op.onCancelar === 'function') {
      try { op.onCancelar(); } catch (e) { /* no frena el cierre */ }
    }
    el.remove();
    _ventanaConf = null;
    document.removeEventListener('keydown', tecla, true);
    if (estado.historial) {
      estado.historial = false;
      if (!porAtras) history.back();
    }
    if (estado.origen && document.body.contains(estado.origen)) estado.origen.focus();
  }
  function tecla(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!estado.ejecutando) cerrar(false);
    }
  }
  estado.cerrarPorAtras = function() {
    estado.historial = false;
    if (!estado.ejecutando) cerrar(true);
  };

  el.addEventListener('click', function(e) { if (e.target === el && !estado.ejecutando) cerrar(false); });
  document.addEventListener('keydown', tecla, true);
  try { history.pushState({ ventanaConfirmar: true }, ''); estado.historial = true; } catch (e) {}

  btnCancelar.onclick = function() { if (!estado.ejecutando) cerrar(false); };
  btnOk.onclick = async function() {
    if (estado.ejecutando) return;                 /* doble toque */
    estado.ejecutando = true;
    errEl.style.display = 'none';
    var campos = el.querySelectorAll('input, select, textarea, button');
    campos.forEach(function(c) { c.disabled = true; });
    var textoOk = btnOk.innerHTML;
    btnOk.innerHTML = '<i class="ti ti-loader"></i> ' + escHTML(op.textoEnCurso || 'Guardando…');
    var res;
    try { res = await op.onConfirmar(el); }
    catch (err) { res = { error: 'Sin conexión: no se guardó nada. Probá de nuevo.' }; }
    estado.ejecutando = false;
    if (res && res.cerrar) {
      estado.confirmado = true;
      cerrar(false);
      if (res.aviso && typeof showNotif === 'function') showNotif(res.aviso, 5000);
      return;
    }
    campos.forEach(function(c) { c.disabled = false; });
    btnOk.innerHTML = textoOk;
    errEl.textContent = (res && res.error) || 'No se pudo guardar. Probá de nuevo.';
    errEl.style.display = 'block';
    btnCancelar.focus();
  };
  btnCancelar.focus();
  return el;
}

window.addEventListener('popstate', function() {
  if (_ventanaConf) _ventanaConf.cerrarPorAtras();
});

/* ============================================================
   COMPRESIÓN DE IMÁGENES EN EL NAVEGADOR
   Requisito no negociable del módulo de fotos (DECISIONES.md
   D-003): sin comprimir antes de subir, el almacenamiento sale
   caro con el volumen de fotos del negocio. ~1280px de ancho y
   calidad 0.7 deja archivos de ~250 KB.
   La usan la evidencia del medio de pago (js/motorizados.js) y la
   foto del producto al crear la orden (js/pedidos.js).
   ============================================================ */
function comprimirImagenJPEG(file, maxAncho, calidad) {
  maxAncho = maxAncho || 1280;
  calidad  = calidad  || 0.7;

  return new Promise(function(resolve, reject) {
    var img = new Image();
    var url = URL.createObjectURL(file);

    img.onload = function() {
      URL.revokeObjectURL(url);
      var escala = img.width > maxAncho ? maxAncho / img.width : 1;
      var canvas = document.createElement('canvas');
      canvas.width  = Math.round(img.width  * escala);
      canvas.height = Math.round(img.height * escala);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(function(blob) {
        if (blob) resolve(blob); else reject(new Error('No se pudo procesar la imagen'));
      }, 'image/jpeg', calidad);
    };

    img.onerror = function() {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer el archivo como imagen'));
    };

    img.src = url;
  });
}

/* ============================================================
   REFRESCO AUTOMÁTICO COMPARTIDO
   Varios usuarios con su propio login trabajan sobre la misma
   base al mismo tiempo — esto hace que los cambios de uno
   aparezcan solos en la pantalla de los demás, sin que nadie
   tenga que recargar. Nunca reemplaza la página entera: cada
   callback repinta solo su tabla (su <tbody>), así que un modal
   abierto (ej. "Actualizar orden") no se ve afectado — vive en
   su propio overlay, aparte del <tbody> que se repinta.

   Se autolimpia: para cuando `elementoGuardia` deja de existir
   en el DOM (o sea, cuando se navegó a otra página — showPage
   reemplaza #main-content). No hace falta acordarse de pararlo.
   ============================================================ */
/* ════════════════════════════════════════════
   REFRESCO SIN REPINTAR LO QUE NO CAMBIÓ (14/12)
   · pintarSiCambio(el, html): pone el html en el elemento SOLO si cambió
     desde su último pintado. Si nada cambió, la tabla no se toca: no se
     pierden el scroll, el foco, un botón a punto de tocarse ni los filtros
     (que esconden filas, no las borran). Si otra parte del código reemplazó
     el contenido ("Cargando…", un error), vuelve a pintar aunque el html sea
     el mismo: se compara también el primer nodo que dejó este pintado.
     Devuelve true si pintó (para reaplicar filtros solo entonces).
   · textoSiCambio(el, texto): lo mismo para un texto (cuadros, contadores).
   Lo usan Todos los pedidos, Clientes / Tiendas y los chips de Gestión /
   Motorizado; Almacén, la Caja, Pendiente devolución, Devolución Tienda y
   Mis entregas ya comparaban con su propia firma.
════════════════════════════════════════════ */
function pintarSiCambio(el, html) {
  if (!el) return false;
  if (el._pscHtml === html && el._pscPrimero === el.firstChild) return false;
  el.innerHTML = html;
  el._pscHtml = html;
  el._pscPrimero = el.firstChild;
  return true;
}
function textoSiCambio(el, texto) {
  if (!el) return false;
  var v = String(texto == null ? '' : texto);
  if (el.textContent === v) return false;
  el.textContent = v;
  return true;
}

/* ════════════════════════════════════════════
   REFRESCOS AUTOMÁTICOS (15/12, incidente de rendimiento del 14→15/12)
   · UNO por pantalla: se guardan por su elemento guardia; si la pantalla
     vuelve a arrancar el suyo (salir y volver a entrar antes de 8 s, o
     re-iniciar la misma pantalla), el anterior se para. Antes quedaban los
     dos vivos y cada uno pedía la lista.
   · UNA petición en curso: si la vuelta anterior todavía no terminó (servidor
     lento), esta se salta en vez de sumar otra petición encima.
   · Pestaña oculta: no pide nada. Al volver a la pestaña, refresca al
     instante y sigue con su intervalo.
   El callback tiene que devolver la promesa de su carga (si no, la regla de
   "una en curso" no puede esperarla).
════════════════════════════════════════════ */
var _refrescosActivos = {};   /* elementoGuardia → { id, callback, enCurso } */

function iniciarRefrescoAutomatico(elementoGuardia, callback, intervalMs) {
  intervalMs = intervalMs || 8000;
  var previo = _refrescosActivos[elementoGuardia];
  if (previo) clearInterval(previo.id);
  var r = { id: null, callback: callback, enCurso: false };
  r.id = setInterval(function() { _correrRefresco(elementoGuardia, r); }, intervalMs);
  _refrescosActivos[elementoGuardia] = r;
  return r.id;
}

async function _correrRefresco(guardia, r) {
  if (_refrescosActivos[guardia] !== r) { clearInterval(r.id); return; }   /* lo reemplazó otro */
  if (!document.getElementById(guardia)) {                                /* se fue de la pantalla */
    clearInterval(r.id);
    delete _refrescosActivos[guardia];
    return;
  }
  if (document.hidden || r.enCurso) return;
  r.enCurso = true;
  try { await r.callback(); } catch (err) { console.error('Error en refresco automático:', err); }
  finally { r.enCurso = false; }
}

document.addEventListener('visibilitychange', function() {
  if (document.hidden) return;
  Object.keys(_refrescosActivos).forEach(function(g) { _correrRefresco(g, _refrescosActivos[g]); });
});

/* ════════════════════════════════════════════
   ORIGEN de la orden (12/12): dónde se recogió el paquete. Solo
   informativo. La misma lista que ORIGENES del servidor
   (server/routes/ordenes.js); GAMARRA por defecto.
   · origenBotonesHTML(nombre, valor, bloqueado): los 3 botones (radios
     con name = nombre), para Nueva orden, la ráfaga y Actualizar orden.
   · origenElegido(nombre): el elegido ('GAMARRA' si no hay ninguno).
   · origenEtiquetaHTML(origen): la etiqueta de color para las listas.
════════════════════════════════════════════ */
var _ORIGENES = ['GAMARRA', 'LIMA', 'OFICINA'];
var _ORIGEN_POR_DEFECTO = 'GAMARRA';
var _ORIGEN_AYUDA = {
  GAMARRA: 'Se recogió en Gamarra',
  LIMA:    'Se recogió en otro lugar de Lima (no Gamarra)',
  OFICINA: 'La tienda lo dejó en la oficina',
};

/* opciones (opcional): solo esos orígenes, sin ninguno marcado si valor no
   está entre ellos (Almacén → "Cambiar origen" muestra los otros dos) */
function origenBotonesHTML(nombre, valor, bloqueado, opciones) {
  var lista = Array.isArray(opciones) ? opciones : _ORIGENES;
  var actual = lista.indexOf(valor) >= 0 ? valor : (Array.isArray(opciones) ? null : _ORIGEN_POR_DEFECTO);
  return '<div class="origen-sel" role="radiogroup" aria-label="Origen">' +
    lista.map(function(o) {
      return '<label class="origen-op origen-' + o.toLowerCase() + '" title="' + _ORIGEN_AYUDA[o] + '">' +
        '<input type="radio" name="' + nombre + '" value="' + o + '"' + (o === actual ? ' checked' : '') +
          (bloqueado ? ' disabled' : '') + ' />' +
        '<span>' + o + '</span></label>';
    }).join('') +
  '</div>';
}

function origenElegido(nombre) {
  var el = document.querySelector('input[name="' + nombre + '"]:checked');
  return el ? el.value : _ORIGEN_POR_DEFECTO;
}

function origenEtiquetaHTML(origen) {
  if (!origen) return '';
  var o = String(origen).toUpperCase();
  return '<span class="origen-tag origen-' + o.toLowerCase().replace(/[^a-z]/g, '') + '" title="' +
    (_ORIGEN_AYUDA[o] || 'Origen') + '">' + escHTML(o) + '</span>';
}
