/* ============================================================
   routes/almacen.js — Libro "ALMACÉN" (solo lectura; admin y operador)

   · GET /                       → los paquetes que hoy están en el
                                   almacén o con un motorizado (uno por
                                   paquete) + los días de alerta.
   · GET /paquetes/:id/historial → las órdenes del paquete y todos sus
                                   movimientos (quién, cuándo, de dónde
                                   a dónde).
   La custodia la escriben las rutas de órdenes con
   sincronizarCustodia (server/almacen.js); acá no se escribe nada.
   ============================================================ */

const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');
const { requireAuth, requireRol } = require('../middleware/auth');
const { DIAS_ALERTA_ALMACEN } = require('../almacen');
const { ahoraLima } = require('../avisos');

router.use(requireAuth, requireRol('admin', 'operador'));

/* Fechas de Lima como texto: un DATETIME2 pasado por JS se correría a UTC */
const SQL_FECHA_HORA = (col) => `CONVERT(varchar(16), ${col}, 120)`;

router.get('/', async (req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request()
      .input('hoy', sql.Date, ahoraLima().slice(0, 10))
      .query(`
        SELECT x.* FROM (
          SELECT o.id, o.id_paquete, o.codigo, o.estado, o.custodia, o.custodia_motivo AS motivo,
                 ${SQL_FECHA_HORA('o.custodia_desde')} AS desde,
                 DATEDIFF(day, CAST(o.custodia_desde AS date), @hoy) AS dias,
                 o.dest_nombre AS destinatario, d.nombre AS distrito,
                 t.id AS id_tienda, t.nombre AS tienda,
                 CASE WHEN o.custodia = 'moto' THEN o.id_motorizado END AS id_motorizado,
                 CASE WHEN o.custodia = 'moto' THEN m.nombre END AS motorizado,
                 /* El primer código del paquete (el de la orden original,
                    si esta es un reintento de ausente) */
                 CASE WHEN o.id_paquete <> o.id THEN (SELECT codigo FROM ordenes p WHERE p.id = o.id_paquete) END AS codigo_original,
                 ROW_NUMBER() OVER (PARTITION BY o.id_paquete ORDER BY o.id DESC) AS rn
          FROM ordenes o
          JOIN tiendas t ON t.id = o.id_tienda
          LEFT JOIN distritos d ON d.id = o.id_distrito
          LEFT JOIN motorizados m ON m.id = o.id_motorizado
          WHERE o.custodia IN ('almacen', 'moto')
        ) x
        WHERE x.rn = 1
        ORDER BY CASE WHEN x.desde IS NULL THEN 1 ELSE 0 END, x.desde, x.id
      `);
    const paquetes = r.recordset.map(({ rn, ...p }) => p);
    res.json({ dias_alerta: DIAS_ALERTA_ALMACEN, hoy: ahoraLima().slice(0, 10), paquetes });
  } catch (err) {
    console.error('GET /almacen:', err.message);
    res.status(500).json({ error: 'Error al leer el almacén' });
  }
});

router.get('/paquetes/:id/historial', async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Paquete no válido' });
    const pool = await getPool();
    const r = await pool.request()
      .input('p', sql.BigInt, req.params.id)
      .query(`
        SELECT o.id, o.codigo, o.estado, o.custodia, o.custodia_motivo AS motivo,
               CONVERT(varchar(10), o.fecha, 23) AS fecha, t.nombre AS tienda, o.dest_nombre AS destinatario
        FROM ordenes o JOIN tiendas t ON t.id = o.id_tienda
        WHERE o.id_paquete = @p ORDER BY o.id;

        SELECT mv.id, mv.id_orden, o.codigo, ${SQL_FECHA_HORA('mv.creado_en')} AS creado_en,
               mv.tipo, mv.de, mv.a, mv.motivo, m.nombre AS motorizado,
               ISNULL(u.nombre, mv.usuario_nombre) AS usuario, mv.nota
        FROM almacen_movimientos mv
        JOIN ordenes o ON o.id = mv.id_orden
        LEFT JOIN motorizados m ON m.id = mv.id_motorizado
        LEFT JOIN usuarios u ON u.id = mv.id_usuario
        WHERE mv.id_paquete = @p ORDER BY mv.id;
      `);
    if (!r.recordsets[0].length) return res.status(404).json({ error: 'Paquete no encontrado' });
    res.json({ ordenes: r.recordsets[0], movimientos: r.recordsets[1] });
  } catch (err) {
    console.error('GET /almacen/paquetes/:id/historial:', err.message);
    res.status(500).json({ error: 'Error al leer el historial del paquete' });
  }
});

module.exports = router;
