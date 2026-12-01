/* ============================================================
   scripts/sincronizar-custodia.js — Órdenes SIN custodia (libro ALMACÉN)

   Las rutas y el importador de Excel registran la custodia solos
   (server/almacen.js, sincronizarCustodia). Esto es para lo que entra
   por SQL directo y no pasa por ahí: datos_prueba_cajas.sql, los .sql
   viejos de carga, un INSERT a mano.

   Uso (desde server/):
     node scripts/sincronizar-custodia.js            → solo lista, no escribe
     node scripts/sincronizar-custodia.js --aplicar  → les registra la
         custodia con la MISMA regla que las rutas, todas en UNA
         transacción (todo o nada), con un movimiento "Registrada por
         sincronizar-custodia.js" si quedan en almacén o con un moto.

   Usa la conexión de server/.env (db.js). Si el UPDATE se hiciera por
   sqlcmd haría falta -I; por acá (mssql) no.
   ============================================================ */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { getPool, sql } = require('../db');
const { enTransaccion, sincronizarCustodia } = require('../almacen');

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  const pool = await getPool();
  const r = await pool.request().query(`
    SELECT o.id, o.codigo, o.estado, m.nombre AS motorizado
    FROM ordenes o LEFT JOIN motorizados m ON m.id = o.id_motorizado
    WHERE o.custodia IS NULL OR o.id_paquete IS NULL
    ORDER BY o.id`);
  const filas = r.recordset;
  if (!filas.length) {
    console.log('✅ Todas las órdenes tienen custodia: no hay nada que hacer.');
    return;
  }
  console.log(`Órdenes sin custodia: ${filas.length}`);
  filas.slice(0, 30).forEach((o) => console.log(`   ${o.codigo} · ${o.estado}${o.motorizado ? ' · ' + o.motorizado : ''}`));
  if (filas.length > 30) console.log(`   … y ${filas.length - 30} más`);
  if (!aplicar) {
    console.log('\n(solo lista: con --aplicar les registra la custodia)');
    return;
  }

  /* Las originales antes que sus reintentos (id ascendente): así el
     reintento hereda el id_paquete de la original */
  await enTransaccion(pool, async (tx) => {
    for (const o of filas) {
      await sincronizarCustodia(tx, [o.id], { nota: 'Registrada por sincronizar-custodia.js' });
    }
  });
  const resumen = await pool.request().query(`
    SELECT o.custodia, COUNT(*) AS n FROM ordenes o
    WHERE o.id IN (${filas.map((o) => Number(o.id)).join(',')})
    GROUP BY o.custodia ORDER BY o.custodia`);
  console.log('\n✅ Custodia registrada:');
  resumen.recordset.forEach((x) => console.log(`   ${x.custodia}: ${x.n}`));
}

main()
  .then(() => process.exit(0))
  .catch((err) => { console.error('\n❌', err.message, '\n   (no se guardó nada)'); process.exit(1); });
