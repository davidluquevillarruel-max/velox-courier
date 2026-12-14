/* ============================================================
   server/middleware/auth.js
   Autenticación por JWT en cookie httpOnly + autorización por rol.

   - El token guarda el id del usuario y la versión de sus sesiones
     (tv = usuarios.token_version al emitirlo). Cambiar o resetear la
     contraseña sube esa versión en la BD: todo token viejo queda
     afuera en su próximo pedido, en cualquier equipo (CLAUDE.md, "Cambiar contraseña").
   - Los datos (rol, id_tienda, id_motorizado, activo) se leen de la
     BD en CADA petición: así, desactivar un usuario lo deja fuera
     al instante, sin esperar a que expire el token.
   ============================================================ */

const jwt = require('jsonwebtoken');
const { getPool, sql } = require('../db');

const COOKIE_NAME = 'velox_token';
const DURACION    = '12h';   // vida del token
const MAX_AGE_MS  = 12 * 60 * 60 * 1000;

function getSecret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) {
    throw new Error('JWT_SECRET no está definido en .env (o es demasiado corto)');
  }
  return s;
}

/* ── Crea el token y lo deja en una cookie httpOnly ──
   usuario.token_version: la versión actual de la BD (0 si no viene) */
function emitirCookieSesion(res, usuario) {
  const token = jwt.sign({ uid: usuario.id, tv: usuario.token_version || 0 }, getSecret(), { expiresIn: DURACION });

  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,                                  // el JS del navegador NO puede leerla
    secure:   process.env.NODE_ENV === 'production', // solo por HTTPS en producción
    sameSite: 'lax',                                 // frena CSRF básico
    maxAge:   MAX_AGE_MS,
    path:     '/',
  });
}

/* ── Borra la cookie (logout) ── */
function limpiarCookieSesion(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

/* ── Exige sesión válida. Deja el usuario en req.usuario ── */
/* ── Rol "almacenero": las únicas rutas que puede usar ──
   Ver su sesión, cambiar su contraseña y salir; leer el almacén; recibir,
   liberar, cambiar la fecha de salida, pasar a "Para la tienda" y devolver a la tienda; y subir fotos (la ruta de la foto solo
   le acepta las de devolución, ver puedeSubirFoto en routes/ordenes.js). */
const RUTAS_ALMACENERO = [
  ['GET',   /^\/api\/auth\/me$/],
  ['POST',  /^\/api\/auth\/logout$/],
  ['POST',  /^\/api\/auth\/mi-password$/],
  ['GET',   /^\/api\/almacen$/],
  ['GET',   /^\/api\/almacen\/salidas$/],
  ['GET',   /^\/api\/almacen\/paquetes\/\d+\/historial$/],
  ['PATCH', /^\/api\/ordenes\/\d+\/(recibir|liberar|devolver-tienda|para-tienda|fecha-salida|origen|reprogramar-salida)$/],
  ['GET',   /^\/api\/ordenes\/\d+\/para-tienda$/],
  ['POST',  /^\/api\/ordenes\/liberar-dia$/],
  ['POST',  /^\/api\/ordenes\/\d+\/(evidencia\/presigned|foto\/registrar|foto\/local)$/],
];
function rutaPermitidaAlmacenero(req) {
  const ruta = String(req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
  return RUTAS_ALMACENERO.some(([metodo, re]) => metodo === req.method && re.test(ruta));
}

async function requireAuth(req, res, next) {
  try {
    const token = req.cookies && req.cookies[COOKIE_NAME];
    if (!token) {
      return res.status(401).json({ error: 'No autenticado' });
    }

    let payload;
    try {
      payload = jwt.verify(token, getSecret());
    } catch (e) {
      limpiarCookieSesion(res);
      return res.status(401).json({ error: 'Sesión inválida o expirada' });
    }

    const pool = await getPool();
    const r = await pool.request()
      .input('id', sql.Int, payload.uid)
      .query(`SELECT id, nombre, email, rol, activo, id_motorizado, id_tienda, token_version
              FROM usuarios WHERE id = @id`);

    const u = r.recordset[0];
    if (!u || !u.activo) {
      limpiarCookieSesion(res);
      return res.status(401).json({ error: 'Usuario inactivo o inexistente' });
    }
    /* La contraseña cambió (o la reseteó el admin) después de abrir esta
       sesión. Un token de antes de la migración no trae "tv": vale 0. */
    if ((payload.tv || 0) !== (u.token_version || 0)) {
      limpiarCookieSesion(res);
      return res.status(401).json({ error: 'Tu contraseña cambió: volvé a iniciar sesión.', sesionCerrada: true });
    }

    req.usuario = {
      id:            u.id,
      nombre:        u.nombre,
      email:         u.email,
      rol:           u.rol,
      id_motorizado: u.id_motorizado,
      id_tienda:     u.id_tienda,
      token_version: u.token_version || 0,
    };
    /* El almacenero solo llega a lo del almacén: lista blanca (toda ruta
       nueva queda cerrada para él). Hace falta acá y no en cada ruta
       porque filtroPorRol trata a un rol desconocido como a un gestor. */
    if (u.rol === 'almacenero' && !rutaPermitidaAlmacenero(req)) {
      return res.status(403).json({ error: 'El almacenero solo tiene acceso al almacén.' });
    }
    next();
  } catch (err) {
    console.error('requireAuth:', err.message);
    res.status(500).json({ error: 'Error de autenticación' });
  }
}

/* ── Exige uno de los roles indicados. Usar SIEMPRE después de requireAuth ──
   Ej: router.post('/', requireAuth, requireRol('admin','operador'), handler) */
function requireRol(...roles) {
  return function (req, res, next) {
    if (!req.usuario) {
      return res.status(401).json({ error: 'No autenticado' });
    }
    if (!roles.includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción' });
    }
    next();
  };
}

module.exports = {
  requireAuth,
  requireRol,
  emitirCookieSesion,
  limpiarCookieSesion,
  COOKIE_NAME,
};
