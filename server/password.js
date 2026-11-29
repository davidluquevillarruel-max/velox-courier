/* ============================================================
   server/password.js — contraseñas: hash, verificación y reglas

   Lo usan routes/auth.js (login, cambiar / resetear contraseña, crear
   usuario) y scripts/reset-admin.js, así todos guardan y validan igual.

   hashPassword / verifyPassword se movieron SIN CAMBIOS desde
   routes/auth.js (PBKDF2, sha512, 100 000 vueltas, sal de 16 bytes,
   "salt:hash" en hex): no tocar, o dejan de andar las contraseñas que
   ya están guardadas.
   ============================================================ */
const crypto = require('crypto');

/* Verificar contraseña contra hash almacenado "salt:hash" */
function verifyPassword(password, stored) {
  if (!stored || stored.indexOf(':') === -1) return false;
  const [salt, hash] = stored.split(':');
  const hashVerify = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return hash === hashVerify;
}

/* Generar hash nuevo "salt:hash" para guardar en la BD */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return salt + ':' + hash;
}

/* ── Regla única de contraseña nueva (25/11/2026) ──
   Al cambiar la propia, al resetear la de otro, al crear un usuario y
   en scripts/reset-admin.js. La misma regla, con los mismos textos, en
   js/validators.js (validarPasswordFuerte): la pantalla avisa antes,
   pero el que manda es el servidor.
   · 10 caracteres o más (y 128 como máximo: el PBKDF2 de una
     contraseña enorme gastaría CPU de balde)
   · al menos una letra y al menos un número
   · nunca "velox2026", con cualquier mezcla de mayúsculas y minúsculas
     (pedido del usuario: es una base conocida, ver CLAUDE.md, "Cambiar contraseña")
   Devuelve el mensaje de error, o null si está bien. */
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;

function errorPasswordNueva(password) {
  if (typeof password !== 'string' || !password) return 'La contraseña nueva es obligatoria.';
  if (password.length < PASSWORD_MIN) return `La contraseña debe tener al menos ${PASSWORD_MIN} caracteres.`;
  if (password.length > PASSWORD_MAX) return `La contraseña puede tener hasta ${PASSWORD_MAX} caracteres.`;
  if (!/\p{L}/u.test(password)) return 'La contraseña debe tener al menos una letra.';
  if (!/[0-9]/.test(password)) return 'La contraseña debe tener al menos un número.';
  if (/velox2026/i.test(password)) {
    return 'La contraseña no puede contener "velox2026" (en mayúsculas ni minúsculas): es una contraseña conocida. Elegí otra.';
  }
  return null;
}

module.exports = { verifyPassword, hashPassword, errorPasswordNueva, PASSWORD_MIN, PASSWORD_MAX };
