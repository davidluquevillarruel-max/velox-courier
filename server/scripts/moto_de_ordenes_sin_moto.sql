/* ============================================================
   server/scripts/moto_de_ordenes_sin_moto.sql — SOLO LECTURA

   Órdenes COBRABLES (entregado / ausente / devolución) que no tienen
   motorizado (las que el cuadre lista como "Cobrables sin motorizado"),
   y todo lo que el sistema guardó de quién las tuvo, para corregirlas a
   mano. No escribe nada: solo SELECT.

   Uso, en el servidor, parado en esta carpeta (con -I y -f 65001):
     sqlcmd -S <servidor> -U <usuario> -I -f 65001 -W -s "|" -i moto_de_ordenes_sin_moto.sql

   Salen 5 tablas:
     1. Una fila por orden: plata que mueve, el moto SUGERIDO (el mismo
        criterio que usa el servidor, motoConocidoDeOrden) y si el día de
        ese moto o la orden ya están pagados.
     2. Libro del almacén de esas órdenes (todos los movimientos, en orden).
     3. Reasignaciones de esas órdenes.
     4. Notificaciones de esas órdenes (autor = quien escribió / resolvió).
     5. Total: cuánto explica cada parte de la diferencia del cuadre.
   ============================================================ */
SET NOCOUNT ON;

DECLARE @sin_moto TABLE (id BIGINT PRIMARY KEY);
INSERT INTO @sin_moto (id)
SELECT id FROM ordenes
WHERE estado IN ('entregado', 'ausente', 'devolucion') AND id_motorizado IS NULL;

/* Todas las pistas de moto de cada orden, con su fecha */
DECLARE @pistas TABLE (id_orden BIGINT, id_moto INT, cuando DATETIME2(0), fuente NVARCHAR(40));
INSERT INTO @pistas
SELECT o.id, o.id_motorizado_devuelve, '9999-12-31', N'lo tiene que traer'
  FROM ordenes o JOIN @sin_moto s ON s.id = o.id WHERE o.id_motorizado_devuelve IS NOT NULL
UNION ALL
SELECT a.id_orden, a.id_motorizado, a.creado_en, N'libro: ' + a.tipo
  FROM almacen_movimientos a JOIN @sin_moto s ON s.id = a.id_orden WHERE a.id_motorizado IS NOT NULL
UNION ALL
SELECT r.id_orden, r.id_motorizado_para, ISNULL(r.respondida_en, r.creada_en), N'reasignación aceptada'
  FROM reasignaciones r JOIN @sin_moto s ON s.id = r.id_orden WHERE r.estado = 'aceptada';

/* ── 1. Una fila por orden ── */
SELECT
  o.codigo,
  o.estado,
  CONVERT(varchar(10), o.fecha_reparto, 23)                         AS fecha_reparto,
  o.metodo_pago, o.medio_pago,
  /* Lo que cobró el moto y hoy no aparece en ninguna Caja (= lo que le falta al cuadre) */
  CASE WHEN o.estado = 'entregado' AND o.metodo_pago = 'contraentrega'
            AND o.medio_pago IN ('efectivo-motorizado', 'yape-motorizado')
       THEN o.monto_cobrado ELSE 0 END                               AS en_mano_moto,
  o.pago_moto_total                                                  AS pago_moto_que_falta,
  o.devuelto, o.devuelto_tienda, o.almacen_etapa, o.custodia,
  orig.codigo                                                        AS reintento_de,
  morig.nombre                                                       AS moto_de_la_original,
  sug.id_moto                                                        AS id_moto_sugerido,
  msug.nombre                                                        AS moto_sugerido,
  sug.fuente                                                         AS sugerido_por,
  CONVERT(varchar(16), NULLIF(sug.cuando, '9999-12-31'), 120)        AS sugerido_cuando,
  (SELECT COUNT(DISTINCT p.id_moto) FROM @pistas p WHERE p.id_orden = o.id) AS motos_distintos_en_pistas,
  /* Si se le pone ese moto: ¿su día ya está pagado? (lo pagado no cambia: aparece como AJUSTE) */
  CASE WHEN EXISTS (SELECT 1 FROM caja_pagos_motorizados cm
                    WHERE cm.id_motorizado = sug.id_moto AND cm.fecha_dia = o.fecha_reparto AND cm.pagado = 1)
       THEN 'SI' ELSE 'no' END                                       AS dia_moto_pagado,
  CASE WHEN EXISTS (SELECT 1 FROM caja_pagos_tiendas ct
                    WHERE ct.id_tienda = o.id_tienda AND ct.fecha_ciclo = o.fecha_reparto AND ct.pagado = 1)
       THEN 'SI' ELSE 'no' END                                       AS dia_tienda_pagado,
  CASE WHEN EXISTS (SELECT 1 FROM caja_pagos_ordenes po
                    WHERE po.id_orden = o.id AND po.anulado_en IS NULL)
       THEN 'SI' ELSE 'no' END                                       AS orden_pagada_sola,
  t.nombre                                                           AS tienda,
  o.id
FROM ordenes o
JOIN @sin_moto s ON s.id = o.id
JOIN tiendas t ON t.id = o.id_tienda
LEFT JOIN ordenes orig      ON orig.id = o.reprogramado_de
LEFT JOIN motorizados morig ON morig.id = orig.id_motorizado
OUTER APPLY (SELECT TOP 1 p.id_moto, p.cuando, p.fuente FROM @pistas p
             WHERE p.id_orden = o.id ORDER BY p.cuando DESC) sug
LEFT JOIN motorizados msug  ON msug.id = sug.id_moto
ORDER BY o.fecha_reparto, o.codigo;

/* ── 2. Libro del almacén ── */
SELECT o.codigo, CONVERT(varchar(16), a.creado_en, 120) AS cuando, a.tipo, a.de, a.a,
       m.nombre AS moto, a.usuario_nombre AS quien, a.motivo, a.nota
FROM almacen_movimientos a
JOIN @sin_moto s ON s.id = a.id_orden
JOIN ordenes o ON o.id = a.id_orden
LEFT JOIN motorizados m ON m.id = a.id_motorizado
ORDER BY o.codigo, a.creado_en, a.id;

/* ── 3. Reasignaciones ── */
SELECT o.codigo, r.estado, mde.nombre AS de_moto, mpara.nombre AS para_moto,
       CONVERT(varchar(16), r.creada_en, 120) AS creada, CONVERT(varchar(16), r.respondida_en, 120) AS respondida
FROM reasignaciones r
JOIN @sin_moto s ON s.id = r.id_orden
JOIN ordenes o ON o.id = r.id_orden
LEFT JOIN motorizados mde   ON mde.id = r.id_motorizado_de
LEFT JOIN motorizados mpara ON mpara.id = r.id_motorizado_para
ORDER BY o.codigo, r.creada_en;

/* ── 4. Notificaciones (autor: el moto que escribió una observación, etc.) ── */
SELECT o.codigo, n.tipo, n.autor, CONVERT(varchar(16), n.creada_en, 120) AS creada, LEFT(n.detalle, 120) AS detalle
FROM notificaciones n
JOIN @sin_moto s ON s.id = n.id_orden
JOIN ordenes o ON o.id = n.id_orden
ORDER BY o.codigo, n.creada_en;

/* ── 5. Cuánto explican de la diferencia del cuadre ── */
SELECT
  COUNT(*)                                                           AS ordenes_sin_moto,
  -SUM(CASE WHEN o.estado = 'entregado' AND o.metodo_pago = 'contraentrega'
                 AND o.medio_pago IN ('efectivo-motorizado', 'yape-motorizado')
            THEN o.monto_cobrado ELSE 0 END)                         AS diferencia_que_explican,
  SUM(o.pago_moto_total)                                             AS pago_a_motos_que_falta
FROM ordenes o JOIN @sin_moto s ON s.id = o.id;
