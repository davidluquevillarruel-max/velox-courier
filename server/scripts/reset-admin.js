/* ============================================================
   server/scripts/reset-admin.js — poner una contraseña nueva por SSH

   Para cuando el admin (o cualquier usuario) se olvidó la contraseña.
   NO hay clave maestra ni recuperación desde la web: esto se corre en
   el servidor, por SSH, y solo quien entra al servidor puede usarlo.

     cd /ruta/de/velox/server
     node scripts/reset-admin.js correo@velox.pe

   Pide la contraseña nueva dos veces SIN mostrarla (ni asteriscos),
   aplica la misma regla que el sistema (server/password.js: 10+
   caracteres, letra y número, nada de "velox2026", distinta de la
   actual), la guarda con el mismo hash que el login y CIERRA TODAS las
   sesiones de ese usuario (sube usuarios.token_version, CLAUDE.md "Cambiar contraseña"). No
   cambia el rol, el estado ni nada más. Si el usuario está desactivado
   lo avisa, pero no lo reactiva.

   Sin terminal (entrada por tubería, para pruebas) lee las dos líneas
   de la entrada estándar.
   ============================================================ */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { getPool, sql } = require('../db');
const { hashPassword, verifyPassword, errorPasswordNueva } = require('../password');
const { ahoraLima } = require('../avisos');

/* Lee una línea sin mostrar lo que se escribe (terminal en modo crudo) */
function leerOculto(pregunta) {
  return new Promise((resolve, reject) => {
    const entrada = process.stdin;
    process.stdout.write(pregunta);
    if (!entrada.isTTY) {
      /* Sin terminal: una línea de la entrada estándar */
      leerLineaSinTerminal().then(resolve, reject);
      return;
    }
    let texto = '';
    entrada.setRawMode(true);
    entrada.resume();
    entrada.setEncoding('utf8');
    const alTeclear = (trozo) => {
      for (const c of trozo) {
        if (c === '\r' || c === '\n') {
          entrada.setRawMode(false);
          entrada.pause();
          entrada.removeListener('data', alTeclear);
          process.stdout.write('\n');
          resolve(texto);
          return;
        }
        if (c === '\u0003') {                     /* Ctrl+C */
          entrada.setRawMode(false);
          process.stdout.write('\nCancelado: no se cambió nada.\n');
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') texto = texto.slice(0, -1);   /* borrar */
        else if (c >= ' ') texto += c;
      }
    };
    entrada.on('data', alTeclear);
  });
}

let _lineasSinTerminal = null;
function leerLineaSinTerminal() {
  if (!_lineasSinTerminal) {
    _lineasSinTerminal = new Promise((resolve) => {
      let todo = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (t) => { todo += t; });
      process.stdin.on('end', () => resolve(todo.split(/\r?\n/)));
    });
  }
  return _lineasSinTerminal.then((lineas) => {
    process.stdout.write('\n');
    return lineas.length ? lineas.shift() : '';
  });
}

(async () => {
  const correo = String(process.argv[2] || '').trim().toLowerCase();
  if (!correo || !correo.includes('@')) {
    console.error('Uso: node scripts/reset-admin.js correo@velox.pe');
    process.exit(1);
  }

  const pool = await getPool();
  const r = await pool.request()
    .input('email', sql.NVarChar, correo)
    .query('SELECT id, nombre, rol, activo, password_hash FROM usuarios WHERE LOWER(email) = @email');
  const u = r.recordset[0];
  if (!u) {
    console.error(`No hay ningún usuario con el correo ${correo}. No se cambió nada.`);
    process.exit(1);
  }
  console.log(`Usuario: ${u.nombre} (${u.rol})${u.activo ? '' : ' — OJO: está DESACTIVADO, seguirá sin poder entrar'}`);

  const nueva = await leerOculto('Contraseña nueva: ');
  const error = errorPasswordNueva(nueva);
  if (error) { console.error(error + ' No se cambió nada.'); process.exit(1); }
  const repetida = await leerOculto('Repetí la contraseña nueva: ');
  if (nueva !== repetida) { console.error('Las dos no coinciden. No se cambió nada.'); process.exit(1); }
  if (verifyPassword(nueva, u.password_hash)) {
    console.error('La contraseña nueva tiene que ser distinta de la actual. No se cambió nada.');
    process.exit(1);
  }

  await pool.request()
    .input('id',    sql.Int,         u.id)
    .input('hash',  sql.NVarChar,    hashPassword(nueva))
    .input('ahora', sql.VarChar(19), ahoraLima())
    .query(`UPDATE usuarios
            SET password_hash = @hash,
                token_version = token_version + 1,
                password_cambiado_en = CONVERT(datetime2(0), @ahora, 120)
            WHERE id = @id`);
  console.log(`Listo: contraseña cambiada para ${correo}. Se cerraron todas sus sesiones abiertas.`);
  process.exit(0);
})().catch((err) => {
  console.error('Error: ' + err.message + '. No se cambió nada.');
  process.exit(1);
});
