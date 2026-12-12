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
const { DIAS_ALERTA_ALMACEN, DIAS_ESPERA_RECEPCION, ETAPA_POR_RECIBIR } = require('../almacen');
const { ahoraLima } = require('../avisos');
const { sqlTiposOcultos } = require('../fotos-ordenes');

/* Gestores y el almacenero (que solo llega a esto: lista blanca en requireAuth) */
const ROLES_ALMACEN = ['admin', 'operador', 'almacenero'];

router.use(requireAuth, requireRol(...ROLES_ALMACEN));

/* Fechas de Lima como texto: un DATETIME2 pasado por JS se correría a UTC */
const SQL_FECHA_HORA = (col) => `CONVERT(varchar(16), ${col}, 120)`;

/* Las fotos de cada paquete (9/12): las de TODAS sus órdenes (la foto de
   registro es de la orden original; la de recepción, de la que volvió),
   en el orden en que se subieron, sin las que ese rol no ve (el
   almacenero, ninguna de plata: TIPOS_FOTO_OCULTOS). "paquetes" es una
   subconsulta con los id_paquete de la lista (sin datos del cliente).
   → Map(id_paquete → [{ tipo, url }]) */
async function fotosDePaquetes(request, paquetes, rol) {
  const r = await request.query(`
    SELECT o.id_paquete, f.tipo, f.url
    FROM ordenes_fotos f
    JOIN ordenes o ON o.id = f.id_orden
    WHERE f.url <> '' AND o.id_paquete IN (${paquetes})${sqlTiposOcultos(rol)}
    ORDER BY o.id_paquete, f.subido_en, f.id`);
  const porPaquete = new Map();
  r.recordset.forEach((f) => {
    const k = String(f.id_paquete);
    if (!porPaquete.has(k)) porPaquete.set(k, []);
    porPaquete.get(k).push({ tipo: f.tipo, url: f.url });
  });
  return porPaquete;
}

router.get('/', async (req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request()
      .input('hoy', sql.Date, ahoraLima().slice(0, 10))
      .query(`
        SELECT x.* FROM (
          SELECT o.id, o.id_paquete, o.codigo, o.estado, o.condicion_especial, o.custodia, o.custodia_motivo AS motivo,
                 ${SQL_FECHA_HORA('o.custodia_desde')} AS desde,
                 DATEDIFF(day, CAST(o.custodia_desde AS date), @hoy) AS dias,
                 o.dest_nombre AS destinatario, o.dest_telefono AS telefono, o.dest_telefono_2 AS telefono_2,
                 d.nombre AS distrito,
                 t.id AS id_tienda, t.nombre AS tienda,
                 /* Dónde se recogió (GAMARRA / LIMA / OFICINA): la pestaña
                    "En almacén" agrupa por esto */
                 og.nombre AS origen,
                 /* Con el moto: el asignado, o el que tiene que traerlo ("por_recibir") */
                 CASE WHEN o.custodia = 'moto' THEN COALESCE(o.id_motorizado, o.id_motorizado_devuelve) END AS id_motorizado,
                 CASE WHEN o.custodia = 'moto' THEN m.nombre END AS motorizado,
                 /* Etapa de almacén, desde cuándo y la fecha de la salida */
                 o.almacen_etapa AS etapa,
                 ${SQL_FECHA_HORA('o.almacen_etapa_desde')} AS etapa_desde,
                 DATEDIFF(day, CAST(o.almacen_etapa_desde AS date), @hoy) AS dias_etapa,
                 CASE WHEN o.estado = 'en-proceso' THEN CONVERT(varchar(10), o.fecha_reparto, 23) END AS fecha_salida,
                 /* Alerta de "por recibir": roja si su salida ya llegó o pasó y
                    no volvió; ámbar si espera más de DIAS_ESPERA_RECEPCION días */
                 CASE WHEN o.almacen_etapa = '${ETAPA_POR_RECIBIR}' AND o.estado = 'en-proceso' AND o.fecha_reparto <= @hoy THEN 'atrasada'
                      WHEN o.almacen_etapa = '${ETAPA_POR_RECIBIR}'
                           AND DATEDIFF(day, CAST(o.almacen_etapa_desde AS date), @hoy) > ${DIAS_ESPERA_RECEPCION} THEN 'demora'
                 END AS alerta,
                 /* Fotos de devolución ya registradas: "Recibido" no pide otra
                    con MAX_FOTOS_DEVOLUCION (5) */
                 (SELECT COUNT(*) FROM ordenes_fotos f WHERE f.id_orden = o.id AND f.tipo = 'foto_devolucion') AS fotos_devolucion_total,
                 /* "Sin ingreso": cuándo y quién lo aprobó (su movimiento) */
                 si.creado_en AS sin_ingreso_en, si.usuario AS sin_ingreso_por,
                 /* El primer código del paquete (el de la orden original,
                    si esta es un reintento de ausente) */
                 CASE WHEN o.id_paquete <> o.id THEN (SELECT codigo FROM ordenes p WHERE p.id = o.id_paquete) END AS codigo_original,
                 ROW_NUMBER() OVER (PARTITION BY o.id_paquete ORDER BY o.id DESC) AS rn
          FROM ordenes o
          JOIN tiendas t ON t.id = o.id_tienda
          LEFT JOIN distritos d ON d.id = o.id_distrito
          LEFT JOIN origenes og ON og.id = o.id_origen
          LEFT JOIN motorizados m ON m.id = COALESCE(o.id_motorizado, o.id_motorizado_devuelve)
          OUTER APPLY (SELECT TOP 1 ${SQL_FECHA_HORA('mv.creado_en')} AS creado_en, ISNULL(u.nombre, mv.usuario_nombre) AS usuario
                       FROM almacen_movimientos mv LEFT JOIN usuarios u ON u.id = mv.id_usuario
                       WHERE mv.id_orden = o.id AND mv.tipo = 'sin_ingreso' AND o.custodia_motivo = 'sin_ingreso'
                       ORDER BY mv.id DESC) si
          WHERE o.custodia IN ('almacen', 'moto')
        ) x
        WHERE x.rn = 1
        ORDER BY CASE WHEN x.desde IS NULL THEN 1 ELSE 0 END, x.desde, x.id
      `);
    const fotos = await fotosDePaquetes(pool.request(), `SELECT id_paquete FROM ordenes WHERE custodia IN ('almacen', 'moto')`, req.usuario.rol);
    const paquetes = r.recordset.map(({ rn, ...p }) => ({ ...p, fotos: fotos.get(String(p.id_paquete)) || [] }));
    res.json({ dias_alerta: DIAS_ALERTA_ALMACEN, dias_espera_recepcion: DIAS_ESPERA_RECEPCION,
               hoy: ahoraLima().slice(0, 10), paquetes });
  } catch (err) {
    console.error('GET /almacen:', err.message);
    res.status(500).json({ error: 'Error al leer el almacén' });
  }
});

/* ── GET /api/almacen/salidas?fecha=YYYY-MM-DD ───────────────
   "Salieron con motorizado": cada vez que un paquete pasó del almacén a
   un moto (asignarla, o que el moto se la asigne) ese día, con la hora,
   el moto y quién lo hizo. Sin fecha, hoy. */
router.get('/salidas', async (req, res) => {
  try {
    const hoy = ahoraLima().slice(0, 10);
    const fecha = typeof req.query.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha) ? req.query.fecha : hoy;
    const pool = await getPool();
    const r = await pool.request()
      .input('f', sql.Date, fecha)
      .query(`
        SELECT mv.id, mv.id_paquete, o.codigo, ${SQL_FECHA_HORA('mv.creado_en')} AS creado_en,
               mv.id_motorizado, m.nombre AS motorizado, ISNULL(u.nombre, mv.usuario_nombre) AS usuario,
               mv.motivo, o.dest_nombre AS destinatario, o.dest_telefono AS telefono, o.dest_telefono_2 AS telefono_2,
               d.nombre AS distrito, t.nombre AS tienda,
               o.custodia AS custodia_actual
        FROM almacen_movimientos mv
        JOIN ordenes o ON o.id = mv.id_orden
        JOIN tiendas t ON t.id = o.id_tienda
        LEFT JOIN distritos d ON d.id = o.id_distrito
        LEFT JOIN motorizados m ON m.id = mv.id_motorizado
        LEFT JOIN usuarios u ON u.id = mv.id_usuario
        WHERE mv.de = 'almacen' AND mv.a = 'moto'
          AND mv.creado_en >= @f AND mv.creado_en < DATEADD(day, 1, CAST(@f AS datetime2))
        ORDER BY m.nombre, mv.creado_en`);
    const fotos = await fotosDePaquetes(pool.request().input('f', sql.Date, fecha), `
      SELECT mv.id_paquete FROM almacen_movimientos mv
      WHERE mv.de = 'almacen' AND mv.a = 'moto'
        AND mv.creado_en >= @f AND mv.creado_en < DATEADD(day, 1, CAST(@f AS datetime2))`, req.usuario.rol);
    res.json({ fecha, salidas: r.recordset.map((s) => ({ ...s, fotos: fotos.get(String(s.id_paquete)) || [] })) });
  } catch (err) {
    console.error('GET /almacen/salidas:', err.message);
    res.status(500).json({ error: 'Error al leer las salidas' });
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
