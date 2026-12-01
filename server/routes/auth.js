/* ============================================================
   routes/auth.js — Autenticación con usuarios + roles
   Contraseñas con PBKDF2 nativo de Node (server/password.js).
   Sesión por JWT en cookie httpOnly (ver middleware/auth.js).
   ============================================================ */
const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');
const {
  requireAuth,
  requireRol,
  emitirCookieSesion,
  limpiarCookieSesion,
} = require('../middleware/auth');
/* Hash, verificación y la regla de contraseña nueva: un solo lugar,
   compartido con scripts/reset-admin.js */
const { verifyPassword, hashPassword, errorPasswordNueva } = require('../password');
const { ahoraLima } = require('../avisos');

/* ════════════════════════════════════════════
   FRENO A FUERZA BRUTA (CLAUDE.md, "Cambiar contraseña")
   Al llegar al tope → 10 minutos sin poder probar (aunque después pongan
   la contraseña correcta):
   · POR CORREO: 5 fallos SEGUIDOS. Un login bueno de ese correo borra la
     racha; una racha sin fallos por 10 minutos se olvida sola. Cuenta
     también la contraseña actual mal puesta en "Cambiar contraseña".
   · POR IP: 20 fallos en 10 minutos (contados desde el primero), más
     alto porque en la oficina varios usuarios comparten el wifi (misma
     IP): uno que se equivoca 5 veces no tiene que bloquear a todos. Un
     login bueno NO lo borra: si no, alguien con su propia cuenta podría
     ir "limpiando" el contador entre intento e intento contra otras.
   En memoria: se reinicia con el proceso, alcanza para una espera de
   minutos. Ojo: alguien puede bloquear el correo de otro 10 minutos a
   propósito (aceptado por el usuario).
════════════════════════════════════════════ */
const MAX_FALLOS_CORREO = 5;
const MAX_FALLOS_IP     = 20;
const ESPERA_MS         = 10 * 60 * 1000;   /* la espera y la ventana de la IP */
const MAX_REGISTROS     = 20000;            /* tope de memoria */
const fallos = new Map();                   /* clave → { n, desde, ultimo, hasta } */
const esClaveIp = (clave) => clave.startsWith('ip:');

/* Ya no cuenta: correo sin fallos hace 10 min; IP con la ventana vencida */
function registroVencido(clave, r, ahora) {
  return esClaveIp(clave) ? ahora - r.desde > ESPERA_MS : ahora - r.ultimo > ESPERA_MS;
}

/* La IP del cliente. Detrás de Nginx llega en X-Forwarded-For; se toma
   la ÚLTIMA, la que agregó Nginx: las anteriores las puede inventar el
   que hace el pedido (y así esquivar el freno por IP). */
function ipDe(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : (req.ip || 'desconocida');
}
const claveIp     = (ip) => 'ip:' + ip;
const claveCorreo = (correo) => 'correo:' + String(correo || '').trim().toLowerCase();

/* Milisegundos que faltan para poder probar de nuevo (0 = puede) */
function esperaRestante(clave) {
  const r = fallos.get(clave);
  if (!r) return 0;
  const ahora = Date.now();
  if (r.hasta) {
    if (r.hasta > ahora) return r.hasta - ahora;
    fallos.delete(clave);                  /* ya esperó: arranca de cero */
  } else if (registroVencido(clave, r, ahora)) {
    fallos.delete(clave);                  /* racha / ventana vieja */
  }
  return 0;
}

function sumarFallo(clave) {
  const ahora = Date.now();
  let r = fallos.get(clave);
  if (!r || r.hasta || registroVencido(clave, r, ahora)) r = { n: 0, desde: ahora };
  r.n++;
  r.ultimo = ahora;
  if (r.n >= (esClaveIp(clave) ? MAX_FALLOS_IP : MAX_FALLOS_CORREO)) r.hasta = ahora + ESPERA_MS;
  fallos.set(clave, r);
  if (fallos.size > MAX_REGISTROS) {       /* limpia lo vencido */
    for (const [k, v] of fallos) {
      if ((v.hasta && v.hasta <= ahora) || (!v.hasta && registroVencido(k, v, ahora))) fallos.delete(k);
    }
  }
}

function mensajeEspera(ms) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  return `Demasiados intentos fallidos. Probá de nuevo en ${min} minuto${min === 1 ? '' : 's'}.`;
}

/* Guarda la contraseña nueva y cierra TODAS las sesiones de ese usuario
   (sube token_version). Devuelve la versión nueva y la fecha del cambio
   (hora de Lima, 'YYYY-MM-DD HH:mm'). */
async function guardarPasswordNueva(pool, idUsuario, password) {
  await pool.request()
    .input('id',    sql.Int,        idUsuario)
    .input('hash',  sql.NVarChar,   hashPassword(password))
    .input('ahora', sql.VarChar(19), ahoraLima())
    .query(`UPDATE usuarios
            SET password_hash = @hash,
                token_version = token_version + 1,
                password_cambiado_en = CONVERT(datetime2(0), @ahora, 120)
            WHERE id = @id`);
  const r = await pool.request()
    .input('id', sql.Int, idUsuario)
    .query(`SELECT token_version, CONVERT(varchar(16), password_cambiado_en, 120) AS password_cambiado_en
            FROM usuarios WHERE id = @id`);
  return r.recordset[0];
}

/* ── POST /api/auth/login ─────────────────── */
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ ok: false, error: 'Email y contraseña requeridos' });
    }
    const kIp = claveIp(ipDe(req));
    const kCorreo = claveCorreo(email);
    const espera = Math.max(esperaRestante(kIp), esperaRestante(kCorreo));
    if (espera) {
      return res.status(429).json({ ok: false, error: mensajeEspera(espera) });
    }

    const pool = await getPool();
    const result = await pool.request()
      .input('email', sql.NVarChar, email.trim().toLowerCase())
      .query(`SELECT id, nombre, email, password_hash, rol, activo, id_motorizado, id_tienda, token_version
              FROM usuarios WHERE LOWER(email) = @email`);

    const user = result.recordset[0];
    if (!user || !user.activo || !verifyPassword(password, user.password_hash)) {
      /* Cuenta igual si el correo no existe: así no se distingue uno
         que existe de uno que no */
      sumarFallo(kIp);
      sumarFallo(kCorreo);
      return res.status(401).json({ ok: false, error: 'Usuario o contraseña incorrectos' });
    }

    /* Solo la racha del correo: la de la IP sigue su ventana de 10 min
       (ver FRENO A FUERZA BRUTA, arriba) */
    fallos.delete(kCorreo);

    /* Actualizar último acceso */
    await pool.request()
      .input('id', sql.Int, user.id)
      .query('UPDATE usuarios SET ultimo_acceso = GETDATE() WHERE id = @id');

    /* Sesión: cookie httpOnly firmada */
    emitirCookieSesion(res, user);

    res.json({
      ok: true,
      usuario: {
        id: user.id, nombre: user.nombre, email: user.email,
        rol: user.rol, id_motorizado: user.id_motorizado, id_tienda: user.id_tienda
      }
    });
  } catch (err) {
    console.error('POST /auth/login:', err.message);
    res.status(500).json({ ok: false, error: 'Error al iniciar sesión' });
  }
});

/* ── POST /api/auth/logout ────────────────── */
router.post('/logout', (req, res) => {
  limpiarCookieSesion(res);
  res.json({ ok: true });
});

/* ── GET /api/auth/me — Quién soy (según la cookie) ── */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request()
      .input('id', sql.Int, req.usuario.id)
      .query('SELECT CONVERT(varchar(16), password_cambiado_en, 120) AS password_cambiado_en FROM usuarios WHERE id = @id');
    const { token_version, ...usuario } = req.usuario;
    res.json({ ok: true, usuario: { ...usuario, password_cambiado_en: r.recordset[0] ? r.recordset[0].password_cambiado_en : null } });
  } catch (err) {
    console.error('GET /auth/me:', err.message);
    res.status(500).json({ ok: false, error: 'Error al leer la sesión' });
  }
});

/* ── POST /api/auth/mi-password — Cambiar MI contraseña (todos los roles) ──
   Body: { passwordActual, password, passwordRepetida }. Siempre pide la
   actual (también al admin). Cierra todas las OTRAS sesiones de este
   usuario y a esta le da una cookie nueva, así sigue abierta (CLAUDE.md, "Cambiar contraseña").
   Los errores van con 400, no 401: el navegador trata un 401 como
   sesión caída y manda al login (js/utils.js). */
router.post('/mi-password', requireAuth, async (req, res) => {
  try {
    const { passwordActual, password, passwordRepetida } = req.body || {};
    const kCorreo = claveCorreo(req.usuario.email);
    const espera = esperaRestante(kCorreo);
    if (espera) return res.status(429).json({ ok: false, error: mensajeEspera(espera) });

    if (!passwordActual) return res.status(400).json({ ok: false, error: 'Ingresá tu contraseña actual.' });
    const pool = await getPool();
    const r = await pool.request()
      .input('id', sql.Int, req.usuario.id)
      .query('SELECT password_hash FROM usuarios WHERE id = @id');
    const guardada = r.recordset[0] && r.recordset[0].password_hash;
    if (!verifyPassword(String(passwordActual), guardada)) {
      sumarFallo(kCorreo);
      return res.status(400).json({ ok: false, error: 'La contraseña actual no es correcta.' });
    }
    fallos.delete(kCorreo);

    const error = errorPasswordNueva(password);
    if (error) return res.status(400).json({ ok: false, error });
    if (password !== passwordRepetida) {
      return res.status(400).json({ ok: false, error: 'La contraseña nueva y la repetida no coinciden.' });
    }
    if (verifyPassword(password, guardada)) {
      return res.status(400).json({ ok: false, error: 'La contraseña nueva tiene que ser distinta de la actual.' });
    }

    const nuevo = await guardarPasswordNueva(pool, req.usuario.id, password);
    /* Esta sesión sigue: cookie nueva con la versión nueva */
    emitirCookieSesion(res, { id: req.usuario.id, token_version: nuevo.token_version });
    res.json({ ok: true, password_cambiado_en: nuevo.password_cambiado_en });
  } catch (err) {
    console.error('POST /auth/mi-password:', err.message);
    res.status(500).json({ ok: false, error: 'Error al cambiar la contraseña' });
  }
});

/* ── GET /api/auth/usuarios — Listar usuarios ──
   Admin ve todos. Motorizado y tienda ven SOLO el suyo.
   El filtro se hace aquí, no en el navegador. */
router.get('/usuarios', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const esAdmin = req.usuario.rol === 'admin';

    const request = pool.request();
    let filtro = '';
    if (!esAdmin) {
      request.input('yo', sql.Int, req.usuario.id);
      filtro = 'WHERE u.id = @yo';
    }

    const result = await request.query(`
      SELECT u.id, u.nombre, u.email, u.rol, u.activo,
             CONVERT(varchar,u.ultimo_acceso,20) AS ultimo_acceso,
             CONVERT(varchar(16), u.password_cambiado_en, 120) AS password_cambiado_en,
             u.id_motorizado, m.nombre AS motorizado_nombre,
             u.id_tienda, t.nombre AS tienda_nombre
      FROM usuarios u
      LEFT JOIN motorizados m ON m.id = u.id_motorizado
      LEFT JOIN tiendas t ON t.id = u.id_tienda
      ${filtro}
      ORDER BY u.rol, u.nombre
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /auth/usuarios:', err.message);
    res.status(500).json({ error: 'Error al listar usuarios' });
  }
});

/* ── GET /api/auth/motorizados-libres — solo admin ── */
router.get('/motorizados-libres', requireAuth, requireRol('admin'), async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT m.id, m.nombre
      FROM motorizados m
      WHERE m.activo = 1
        AND NOT EXISTS (SELECT 1 FROM usuarios u WHERE u.id_motorizado = m.id)
      ORDER BY m.nombre
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /auth/motorizados-libres:', err.message);
    res.status(500).json({ error: 'Error al listar motorizados' });
  }
});

/* ── GET /api/auth/tiendas-libres — solo admin ──
   Tiendas activas sin usuario de acceso (para "Crear accesos" en el
   catálogo de tiendas). Sin la tienda comodín de la ráfaga. */
router.get('/tiendas-libres', requireAuth, requireRol('admin'), async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT t.id, t.nombre
      FROM tiendas t
      WHERE t.activa = 1 AND t.nombre <> 'SIN DEFINIR'
        AND NOT EXISTS (SELECT 1 FROM usuarios u WHERE u.id_tienda = t.id)
      ORDER BY t.nombre
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /auth/tiendas-libres:', err.message);
    res.status(500).json({ error: 'Error al listar tiendas' });
  }
});

/* ── POST /api/auth/usuarios — Crear usuario (solo admin) ── */
router.post('/usuarios', requireAuth, requireRol('admin'), async (req, res) => {
  try {
    const { nombre, email, password, rol, id_motorizado } = req.body;

    if (!nombre || !email || !password || !rol) {
      return res.status(400).json({ error: 'Nombre, email, contraseña y rol son obligatorios' });
    }
    const ROLES_VALIDOS = ['admin', 'operador', 'visor', 'motorizado', 'tienda', 'almacenero'];
    if (!ROLES_VALIDOS.includes(rol)) {
      return res.status(400).json({ error: 'Rol no válido' });
    }
    if (!/^[^\s@]+@velox\.pe$/i.test(email)) {
      return res.status(400).json({ error: 'El correo debe tener el formato nombre@velox.pe' });
    }
    const errorPwd = errorPasswordNueva(password);
    if (errorPwd) return res.status(400).json({ error: errorPwd });
    if (rol === 'motorizado' && !id_motorizado) {
      return res.status(400).json({ error: 'Debes vincular este usuario a un motorizado' });
    }
    if (rol === 'tienda' && !req.body.id_tienda) {
      return res.status(400).json({ error: 'Debes vincular este usuario a una tienda' });
    }

    const pool = await getPool();

    const existe = await pool.request()
      .input('email', sql.NVarChar, email.trim().toLowerCase())
      .query('SELECT id FROM usuarios WHERE LOWER(email) = @email');
    if (existe.recordset.length > 0) {
      return res.status(400).json({ error: 'Ya existe un usuario con ese correo' });
    }

    if (rol === 'motorizado') {
      const yaVinculado = await pool.request()
        .input('idm', sql.Int, id_motorizado)
        .query('SELECT id FROM usuarios WHERE id_motorizado = @idm');
      if (yaVinculado.recordset.length > 0) {
        return res.status(400).json({ error: 'Ese motorizado ya tiene un usuario vinculado' });
      }
    }

    /* Un usuario por tienda, igual que por motorizado */
    if (rol === 'tienda') {
      const t = await pool.request()
        .input('idt', sql.Int, req.body.id_tienda)
        .query(`SELECT nombre,
                       (SELECT COUNT(*) FROM usuarios WHERE id_tienda = @idt) AS usuarios
                FROM tiendas WHERE id = @idt`);
      const fila = t.recordset[0];
      if (!fila || fila.nombre === 'SIN DEFINIR') {
        return res.status(400).json({ error: 'Tienda no válida' });
      }
      if (fila.usuarios > 0) {
        return res.status(400).json({ error: 'Esa tienda ya tiene un usuario vinculado' });
      }
    }

    const hash = hashPassword(password);
    const id_tienda = req.body.id_tienda || null;

    await pool.request()
      .input('nombre',    sql.NVarChar, nombre)
      .input('email',     sql.NVarChar, email.trim().toLowerCase())
      .input('hash',      sql.NVarChar, hash)
      .input('rol',       sql.NVarChar, rol)
      .input('idm',       sql.Int,      rol === 'motorizado' ? id_motorizado : null)
      .input('id_tienda', sql.Int,      rol === 'tienda' ? id_tienda : null)
      .query(`
        INSERT INTO usuarios (nombre, email, password_hash, rol, activo, id_motorizado, id_tienda)
        VALUES (@nombre, @email, @hash, @rol, 1, @idm, @id_tienda)
      `);

    res.json({ ok: true });
  } catch (err) {
    console.error('POST /auth/usuarios:', err.message);
    res.status(500).json({ error: 'Error al crear el usuario' });
  }
});

/* ── PATCH /api/auth/usuarios/:id/estado — solo admin ── */
router.patch('/usuarios/:id/estado', requireAuth, requireRol('admin'), async (req, res) => {
  try {
    const { activo } = req.body;
    const id = parseInt(req.params.id, 10);

    /* No permitir que el admin se desactive a sí mismo */
    if (id === req.usuario.id && !activo) {
      return res.status(400).json({ error: 'No puedes desactivar tu propio usuario' });
    }

    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .input('activo', sql.Bit, activo ? 1 : 0)
      .query('UPDATE usuarios SET activo = @activo WHERE id = @id');
    res.json({ ok: true });
  } catch (err) {
    console.error('PATCH /auth/usuarios/:id/estado:', err.message);
    res.status(500).json({ error: 'Error al actualizar el estado' });
  }
});

/* ── DELETE /api/auth/usuarios/:id/permanente — solo admin ── */
router.delete('/usuarios/:id/permanente', requireAuth, requireRol('admin'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (id === req.usuario.id) {
      return res.status(400).json({ error: 'No puedes eliminar tu propio usuario' });
    }

    const pool = await getPool();
    const userRes = await pool.request()
      .input('id', sql.Int, id)
      .query(`SELECT rol FROM usuarios WHERE id = @id`);

    if (userRes.recordset.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    if (userRes.recordset[0].rol === 'admin') {
      const countAdmins = await pool.request()
        .query(`SELECT COUNT(*) AS total FROM usuarios WHERE rol = 'admin' AND activo = 1`);
      if (countAdmins.recordset[0].total <= 1) {
        return res.status(400).json({ error: 'No puedes eliminar el único administrador del sistema.' });
      }
    }

    await pool.request()
      .input('id', sql.Int, id)
      .query(`DELETE FROM usuarios WHERE id = @id`);

    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /auth/usuarios/:id/permanente:', err.message);
    res.status(500).json({ error: 'Error al eliminar el usuario' });
  }
});

/* ── PATCH /api/auth/usuarios/:id/password ──
   · Admin, la de OTRO usuario: la resetea sin pedir la actual ("Resetear
     contraseña" de Tiendas / Usuarios, "Cambiar contraseña" de Usuarios).
   · La PROPIA (cualquier rol, admin incluido): pide la actual, como
     POST /mi-password (pantallas viejas sin recargar).
   En los dos casos: la regla nueva, distinta de la que tenía, y se
   cierran TODAS las sesiones de ese usuario (CLAUDE.md, "Cambiar contraseña"); si es la propia,
   esta sesión recibe una cookie nueva y sigue abierta. */
router.patch('/usuarios/:id/password', requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ error: 'Usuario no válido' });
    const { password, passwordActual } = req.body || {};
    const esAdmin  = req.usuario.rol === 'admin';
    const esElMio  = id === req.usuario.id;

    if (!esAdmin && !esElMio) {
      return res.status(403).json({ error: 'Solo puedes cambiar tu propia contraseña' });
    }
    const kCorreo = claveCorreo(req.usuario.email);
    if (esElMio) {
      const espera = esperaRestante(kCorreo);
      if (espera) return res.status(429).json({ error: mensajeEspera(espera) });
    }

    const pool = await getPool();
    const r = await pool.request()
      .input('id', sql.Int, id)
      .query('SELECT password_hash FROM usuarios WHERE id = @id');
    if (!r.recordset[0]) return res.status(404).json({ error: 'Usuario no encontrado' });
    const guardada = r.recordset[0].password_hash;

    /* La propia: verificar la actual. 400 y no 401: el navegador trata
       cualquier 401 como sesión caída y manda al login (js/utils.js) */
    if (esElMio) {
      if (!passwordActual) {
        return res.status(400).json({ error: 'Debes ingresar tu contraseña actual' });
      }
      if (!verifyPassword(String(passwordActual), guardada)) {
        sumarFallo(kCorreo);
        return res.status(400).json({ error: 'La contraseña actual no es correcta' });
      }
      fallos.delete(kCorreo);
    }

    const errorPwd = errorPasswordNueva(password);
    if (errorPwd) return res.status(400).json({ error: errorPwd });
    if (verifyPassword(password, guardada)) {
      return res.status(400).json({ error: 'La contraseña nueva tiene que ser distinta de la actual.' });
    }

    const nuevo = await guardarPasswordNueva(pool, id, password);
    if (esElMio) emitirCookieSesion(res, { id, token_version: nuevo.token_version });
    res.json({ ok: true, password_cambiado_en: nuevo.password_cambiado_en });
  } catch (err) {
    console.error('PATCH /auth/usuarios/:id/password:', err.message);
    res.status(500).json({ error: 'Error al cambiar la contraseña' });
  }
});

module.exports = router;
