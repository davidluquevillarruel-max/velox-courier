/* ============================================================
   freno-login.js — Freno a intentos de contraseña (fuerza bruta)
   Un solo freno para todo lo que pide una contraseña: el login,
   "Cambiar contraseña" y la confirmación de los pagos de la Caja
   (Caja → Tiendas: SÍ de un día, "días seleccionados" y "toda la
   deuda"). Movido sin cambios de routes/auth.js.
   ============================================================ */
const { verifyPassword } = require('./password');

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

/* Un login / contraseña buena borra la racha del correo */
function limpiarFallos(clave) { fallos.delete(clave); }

/* La contraseña del usuario de la sesión para confirmar una acción
   (pagos de la Caja). Con la regla del freno: si está frenado → 429;
   mal → suma un fallo al correo y a la IP y responde 400 (no 401: el
   navegador trataría un 401 como sesión caída). Bien → borra la racha
   del correo. Devuelve null si está bien, o { status, error }. */
async function revisarPasswordConfirmacion(pool, sql, req, password) {
  const kIp = claveIp(ipDe(req));
  const kCorreo = claveCorreo(req.usuario.email);
  const espera = Math.max(esperaRestante(kIp), esperaRestante(kCorreo));
  if (espera) return { status: 429, error: mensajeEspera(espera) };
  if (!password) return { status: 400, error: 'Ingresá tu contraseña para confirmar el pago.' };
  const r = await pool.request()
    .input('id', sql.Int, req.usuario.id)
    .query('SELECT password_hash FROM usuarios WHERE id = @id');
  const guardada = r.recordset[0] && r.recordset[0].password_hash;
  if (!verifyPassword(String(password), guardada)) {
    sumarFallo(kIp);
    sumarFallo(kCorreo);
    return { status: 400, error: 'La contraseña no es correcta.', passwordIncorrecta: true };
  }
  limpiarFallos(kCorreo);
  return null;
}

module.exports = {
  ipDe, claveIp, claveCorreo, esperaRestante, sumarFallo, limpiarFallos, mensajeEspera,
  revisarPasswordConfirmacion, MAX_FALLOS_CORREO, MAX_FALLOS_IP,
};
