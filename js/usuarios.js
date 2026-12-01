/* ============================================================
   usuarios.js — Gestión de usuarios del sistema (solo admin)
   Conectado a /api/auth/usuarios y /api/auth/motorizados-libres
   ============================================================ */

var _USUARIOS_CACHE = [];
var _MOTOS_LIBRES_CACHE = [];
var _comboMotoUsuario = null; /* combobox buscable de js/combobox.js */

var _ROLES_LABEL = {
  admin:      'Administrador',
  operador:   'Operador',
  visor:      'Visor',
  motorizado: 'Motorizado',
  tienda:     'Tienda',
  almacenero: 'Almacenero',
};

/* ════════════════════════════════════════════
   INIT
════════════════════════════════════════════ */
window.initUsuarios = function() {
  _renderTablaUsuarios();
  _comboMotoUsuario = initComboBuscable('f-usuario-motorizado', function() {
    return _MOTOS_LIBRES_CACHE.map(function(m) {
      return { value: String(m.id), label: m.nombre };
    });
  });
};

/* ════════════════════════════════════════════
   TABLA DE USUARIOS
════════════════════════════════════════════ */
async function _renderTablaUsuarios() {
  var tbody = document.getElementById('tbody-usuarios');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:20px;color:var(--color-text-tertiary)"><i class="ti ti-loader"></i> Cargando...</td></tr>';

  var sesion = _obtenerSesionUsuarios();
  /* Motorizado y tienda solo ven su propio usuario (para cambiar su
     contraseña); el resto de la página es del admin */
  var esPropio = sesion && (sesion.rol === 'motorizado' || sesion.rol === 'tienda');

  try {
    var r = await fetch(API + '/auth/usuarios');
    _USUARIOS_CACHE = await r.json();
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:20px;color:#A32D2D">Error al cargar usuarios</td></tr>';
    return;
  }

  var filtroRol = (document.getElementById('f-rol-usuarios') || {}).value || '';
  var texto     = ((document.getElementById('f-buscar-usuarios') || {}).value || '').toLowerCase().trim();
  var usuariosVisibles = esPropio
    ? _USUARIOS_CACHE.filter(function(u){ return u.email === sesion.email; })
    : _USUARIOS_CACHE.filter(function(u) {
        if (filtroRol && u.rol !== filtroRol) return false;
        if (texto && (u.nombre + ' ' + u.email + ' ' + (u.tienda_nombre || '') + ' ' + (u.motorizado_nombre || '')).toLowerCase().indexOf(texto) === -1) return false;
        return true;
      });

  /* Botones y filtros: solo para el admin */
  ['barra-acciones-usuarios', 'filtros-usuarios'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.style.display = esPropio ? 'none' : 'flex';
  });

  if (usuariosVisibles.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:20px;color:var(--color-text-tertiary)">Sin usuarios registrados</td></tr>';
    return;
  }

  tbody.innerHTML = usuariosVisibles.map(function(u) {
    var estadoBadge = u.activo
      ? '<span class="badge entregado">Activo</span>'
      : '<span style="background:#F0F0F0;color:#777;padding:3px 9px;border-radius:20px;font-size:11px">Inactivo</span>';

    var vinculo = u.motorizado_nombre
      ? '<span style="font-size:12px"><i class="ti ti-motorbike"></i> ' + u.motorizado_nombre + '</span>'
      : u.tienda_nombre
        ? '<span style="font-size:12px"><i class="ti ti-building-store"></i> ' + u.tienda_nombre + '</span>'
        : '<span style="font-size:12px;color:var(--color-text-tertiary)">—</span>';

    var acciones = esPropio
      ? '<button class="btn btn-sm" onclick="abrirCambiarPassword(' + u.id + ')"><i class="ti ti-key"></i> Cambiar contraseña</button>'
      : '<div style="display:flex;gap:4px">' +
          '<button class="btn btn-sm" onclick="toggleEstadoUsuario(' + u.id + ',' + (u.activo ? 'false' : 'true') + ')">' +
            (u.activo ? '<i class="ti ti-lock"></i> Desactivar' : '<i class="ti ti-lock-open"></i> Activar') +
          '</button>' +
          (u.rol === 'tienda' || u.rol === 'motorizado'
            ? '<button class="btn btn-sm" onclick="resetearPasswordUsuario(' + u.id + ')" title="Poner una contraseña nueva, aleatoria"><i class="ti ti-key"></i> Resetear contraseña</button>'
            : '') +
          '<button class="btn btn-sm" onclick="abrirEliminarUsuarioFisico(' + u.id + ',&quot;' + u.nombre + '&quot;)" style="color:#A32D2D;border-color:#F09595"><i class="ti ti-trash"></i></button>' +
        '</div>';

    return '<tr>' +
      '<td><strong>' + u.nombre + '</strong></td>' +
      '<td style="font-size:12px">' + u.email + '</td>' +
      '<td>' + (_ROLES_LABEL[u.rol] || u.rol) + '</td>' +
      '<td>' + vinculo + '</td>' +
      '<td style="font-size:12px;color:var(--color-text-secondary)">' + (u.ultimo_acceso || 'Nunca') +
        '<div style="font-size:11px;color:var(--color-text-tertiary);margin-top:2px" title="Contraseña cambiada por última vez">' +
          '<i class="ti ti-key"></i> ' + _fechaPasswordUsr(u.password_cambiado_en) + '</div></td>' +
      '<td>' + estadoBadge + '</td>' +
      '<td>' + acciones + '</td>' +
    '</tr>';
  }).join('');
}

window.filtrarUsuarios = function() { _renderTablaUsuarios(); };

/* Usuarios para los motorizados activos que no tienen (js/accesos.js) */
window.crearAccesosMotorizados = function() {
  abrirCrearAccesos('motorizado', null, _renderTablaUsuarios);
};

/* Contraseña nueva y aleatoria (js/accesos.js), solo para usuarios de
   tienda y motorizado: de a uno, o en masa (si el filtro de rol está
   en Tienda o Motorizado, la lista trae solo ese rol) */
window.resetearPasswordUsuario = function(id) {
  abrirResetearAccesos({ roles: ['tienda', 'motorizado'], idUsuario: id });
};

window.resetearPasswordsMasivo = function() {
  var rol = (document.getElementById('f-rol-usuarios') || {}).value;
  abrirResetearAccesos({ roles: rol === 'tienda' || rol === 'motorizado' ? [rol] : ['tienda', 'motorizado'] });
};

window.abrirEliminarUsuarioFisico = function(id, nombre) {
  abrirConfirmarEliminacionFisica(nombre, API + '/auth/usuarios/' + id + '/permanente', function() {
    _renderTablaUsuarios();
  });
};

window.toggleEstadoUsuario = async function(id, nuevoEstado) {
  try {
    await fetch(API + '/auth/usuarios/' + id + '/estado', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activo: nuevoEstado }),
    });
    _renderTablaUsuarios();
    if (typeof showNotif === 'function') showNotif('Usuario actualizado');
  } catch (err) {
    if (typeof showNotif === 'function') showNotif('Error al actualizar usuario');
  }
};

/* ════════════════════════════════════════════
   MODAL — Agregar usuario
════════════════════════════════════════════ */
window.abrirModalUsuario = async function() {
  document.getElementById('f-usuario-nombre').value = '';
  document.getElementById('f-usuario-email-prefijo').value = '';
  document.getElementById('f-usuario-rol').value = 'motorizado';
  document.getElementById('f-usuario-password').value = '';
  var errEl = document.getElementById('usuario-modal-error');
  if (errEl) errEl.style.display = 'none';

  await _cargarMotorizadosLibres();
  onCambioRolUsuario();

  document.getElementById('usuario-modal-overlay').style.display = 'flex';
};

window.cerrarModalUsuario = function() {
  document.getElementById('usuario-modal-overlay').style.display = 'none';
};

/* Muestra/oculta el selector de "vincular con motorizado" según el rol elegido */
window.onCambioRolUsuario = function() {
  var rol  = document.getElementById('f-usuario-rol').value;
  var wrap = document.getElementById('wrap-vincular-motorizado');
  if (wrap) wrap.style.display = (rol === 'motorizado') ? 'block' : 'none';
};

async function _cargarMotorizadosLibres() {
  var input = document.getElementById('f-usuario-motorizado');
  var avisoSinLibres = document.getElementById('sin-motorizados-libres');
  if (_comboMotoUsuario) _comboMotoUsuario.limpiar();
  if (input) input.placeholder = 'Cargando...';

  try {
    var r = await fetch(API + '/auth/motorizados-libres');
    _MOTOS_LIBRES_CACHE = await r.json();
  } catch (err) {
    _MOTOS_LIBRES_CACHE = [];
  }

  var hayLibres = _MOTOS_LIBRES_CACHE.length > 0;
  if (avisoSinLibres) avisoSinLibres.style.display = hayLibres ? 'none' : 'block';
  if (input) input.placeholder = hayLibres ? 'Escribe para buscar motorizado...' : 'No hay motorizados libres';
}

window.guardarUsuario = async function() {
  var nombre        = document.getElementById('f-usuario-nombre').value.trim();
  var emailPrefijo  = document.getElementById('f-usuario-email-prefijo').value.trim();
  var rol           = document.getElementById('f-usuario-rol').value;
  var idMotorizado  = document.getElementById('f-usuario-motorizado').value;
  var password      = document.getElementById('f-usuario-password').value;
  var errEl         = document.getElementById('usuario-modal-error');

  var email = emailPrefijo ? (emailPrefijo.toLowerCase() + '@velox.pe') : '';

  var validaciones = [
    validarTexto(nombre, { obligatorio: true, min: 2, max: 100, nombreCampo: 'El nombre' }),
    validarEmailVelox(email, { obligatorio: true }),
    validarPasswordFuerte(password, { obligatorio: true }),
  ];
  if (!ejecutarValidaciones(validaciones, errEl)) return;

  if (rol === 'motorizado' && !idMotorizado) {
    errEl.textContent = 'Selecciona a qué motorizado se vincula este usuario.';
    errEl.style.display = 'block';
    return;
  }

  try {
    var r = await fetch(API + '/auth/usuarios', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nombre: nombre,
        email: email,
        password: password,
        rol: rol,
        id_motorizado: rol === 'motorizado' ? idMotorizado : null,
      }),
    });
    var data = await r.json();

    if (!r.ok) {
      errEl.textContent = data.error || 'No se pudo crear el usuario.';
      errEl.style.display = 'block';
      return;
    }

    cerrarModalUsuario();
    _renderTablaUsuarios();
    if (typeof showNotif === 'function') showNotif('Usuario creado correctamente: ' + email);

  } catch (err) {
    errEl.textContent = 'Error de conexión al crear el usuario.';
    errEl.style.display = 'block';
  }
};

function _obtenerSesionUsuarios() {
  var raw = localStorage.getItem('velox_usuario');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch(e) { return null; }
}

window.cerrarPwdModal = function() { var o=document.getElementById('pwd-modal-overlay'); if(o) o.remove(); };

/* 'YYYY-MM-DD HH:mm' (hora de Lima, del servidor) → 'dd/mm/aaaa hh:mm' */
function _fechaPasswordUsr(txt) {
  if (!txt) return 'sin registro';
  var m = String(txt).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? m[3] + '/' + m[2] + '/' + m[1] + ' ' + m[4] + ':' + m[5] : String(txt);
}

function _escUsr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* Ventana de contraseña. propia = cambiar la MÍA (pide la actual, POST
   /auth/mi-password); si no, el admin pone la de otro usuario (sin la
   actual, PATCH /auth/usuarios/:id/password). En los dos casos el
   servidor cierra las otras sesiones de ese usuario (CLAUDE.md, "Cambiar contraseña"). */
function _abrirVentanaPassword(opciones) {
  cerrarPwdModal();
  var propia = !!opciones.propia;
  var campo = function(id, etiqueta, auto, ayuda) {
    return '<div><label for="' + id + '" style="font-size:12px;color:var(--color-text-secondary);display:block;margin-bottom:4px">' + etiqueta + '</label>' +
      '<input id="' + id + '" type="password" class="search-box" style="width:100%" autocomplete="' + auto + '" />' +
      (ayuda ? '<div style="font-size:11px;color:var(--color-text-tertiary);margin-top:4px">' + ayuda + '</div>' : '') + '</div>';
  };
  var overlay = document.createElement('div');
  overlay.id = 'pwd-modal-overlay';
  overlay.style.cssText = 'display:flex;position:fixed;inset:0;background:rgba(0,0,0,0.35);z-index:1000;align-items:center;justify-content:center;padding:16px';
  overlay.innerHTML =
    '<div role="dialog" aria-modal="true" aria-labelledby="pwd-modal-titulo" style="background:var(--color-bg-primary);border-radius:var(--radius-lg);padding:24px;width:400px;max-width:100%;box-shadow:0 8px 32px rgba(0,0,0,0.18)">' +
      '<div id="pwd-modal-titulo" style="font-size:15px;font-weight:500;margin-bottom:4px"><i class="ti ti-key"></i> ' +
        (propia ? 'Cambiar mi contraseña' : 'Cambiar contraseña de ' + _escUsr(opciones.nombre || 'usuario')) + '</div>' +
      '<div id="pwd-ultimo-cambio" style="font-size:12px;color:var(--color-text-secondary);margin-bottom:16px">' +
        'Contraseña cambiada por última vez: ' + _escUsr(_fechaPasswordUsr(opciones.ultimoCambio)) + '</div>' +
      '<div style="display:flex;flex-direction:column;gap:12px">' +
        (propia ? campo('f-actual-pwd', 'Contraseña actual', 'current-password') : '') +
        campo('f-nueva-pwd', 'Nueva contraseña', 'new-password', 'Mínimo 10 caracteres, con al menos una letra y un número.') +
        campo('f-confirm-pwd', 'Repetir la nueva contraseña', 'new-password') +
        '<div style="font-size:11px;color:var(--color-text-secondary)"><i class="ti ti-info-circle"></i> ' +
          (propia ? 'Se van a cerrar tus sesiones en los demás equipos. Esta sigue abierta.'
                  : 'Se van a cerrar todas las sesiones abiertas de este usuario.') + '</div>' +
        '<div id="pwd-error" role="alert" style="display:none;color:#A32D2D;font-size:12px;padding:8px 12px;background:#FCEBEB;border-radius:var(--radius-md)"></div>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">' +
        '<button class="btn btn-sm" onclick="cerrarPwdModal()">Cancelar</button>' +
        '<button class="btn btn-primary btn-sm" id="btn-guardar-pwd"><i class="ti ti-check"></i> Guardar</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  var primero = document.getElementById(propia ? 'f-actual-pwd' : 'f-nueva-pwd');
  if (primero) primero.focus();

  /* La fecha del último cambio, de la base (la lista puede estar vieja) */
  if (propia) {
    fetch(API + '/auth/me').then(function(r) { return r.ok ? r.json() : null; }).then(function(d) {
      var el = document.getElementById('pwd-ultimo-cambio');
      if (el && d && d.usuario) el.textContent = 'Contraseña cambiada por última vez: ' + _fechaPasswordUsr(d.usuario.password_cambiado_en);
    }).catch(function() {});
  }

  var btn = document.getElementById('btn-guardar-pwd');
  btn.onclick = async function() {
    var actual   = propia ? document.getElementById('f-actual-pwd').value : '';
    var nueva    = document.getElementById('f-nueva-pwd').value;
    var confirma = document.getElementById('f-confirm-pwd').value;
    var errEl    = document.getElementById('pwd-error');
    errEl.style.display = 'none';
    if (propia && !actual) { errEl.textContent = 'Ingresá tu contraseña actual.'; errEl.style.display = 'block'; return; }
    if (!ejecutarValidaciones([validarPasswordFuerte(nueva, { obligatorio: true })], errEl)) return;
    if (nueva !== confirma) { errEl.textContent = 'La contraseña nueva y la repetida no coinciden.'; errEl.style.display = 'block'; return; }
    if (propia && nueva === actual) { errEl.textContent = 'La contraseña nueva tiene que ser distinta de la actual.'; errEl.style.display = 'block'; return; }

    btn.disabled = true;
    try {
      var r = propia
        ? await fetch(API + '/auth/mi-password', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passwordActual: actual, password: nueva, passwordRepetida: confirma }),
          })
        : await fetch(API + '/auth/usuarios/' + opciones.userId + '/password', {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: nueva }),
          });
      var data = await r.json().catch(function() { return {}; });
      if (r.ok && data.ok) {
        cerrarPwdModal();
        if (typeof showNotif === 'function') {
          showNotif(propia ? 'Contraseña cambiada. Se cerraron tus sesiones en los demás equipos.'
                           : 'Contraseña cambiada. Se cerraron las sesiones de ese usuario.');
        }
        if (document.getElementById('tbody-usuarios')) _renderTablaUsuarios();
      } else {
        errEl.textContent = data.error || 'No se pudo cambiar la contraseña.';
        errEl.style.display = 'block';
      }
    } catch (e) {
      errEl.textContent = 'Error de conexión.';
      errEl.style.display = 'block';
    }
    btn.disabled = false;
  };
}

/* Botón 🔑 del pie del menú (index.html): cualquier rol, la propia */
window.abrirMiPassword = function() {
  _abrirVentanaPassword({ propia: true });
};

/* Desde la página Usuarios: la propia → la ventana de arriba; la de
   otro (solo admin) → sin pedir la actual */
window.abrirCambiarPassword = function(userId) {
  var sesion = _obtenerSesionUsuarios();
  if (!sesion || sesion.id == userId) { abrirMiPassword(); return; }
  var u = _USUARIOS_CACHE.find(function(x) { return x.id == userId; }) || {};
  _abrirVentanaPassword({ propia: false, userId: userId, nombre: u.nombre, ultimoCambio: u.password_cambiado_en });
};
