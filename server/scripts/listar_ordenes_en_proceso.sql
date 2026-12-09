/* ════════════════════════════════════════════════════════════
   listar_ordenes_en_proceso.sql — SOLO LECTURA (no cambia nada)
   Las órdenes que la Caja cuenta como "en proceso" y que por eso no
   dejan pagar un día ("N órdenes en proceso: se paga cuando se
   cierren"). Usa exactamente la misma regla que el servidor
   (diasEnProceso en server/routes/caja.js):
     · estado = 'en-proceso'
     · día = fecha_reparto (el mismo de la Caja y de Todos los pedidos)
     · Caja → Tiendas: de esa tienda y CON moto asignado
     · Caja → Motorizados: de ese moto
   Como la lista del día en la Caja solo trae las órdenes cerradas
   (entregado / ausente / devolución), estas NO aparecen ahí.

   Cómo correrlo (en el servidor, desde la carpeta de este archivo):
     sqlcmd -S localhost -d velox_courier -U velox_app -I -f 65001 -W -s "|" -i listar_ordenes_en_proceso.sql
   (pide la contraseña). Cambiar @tienda / @moto abajo; NULL = todas / todos.
   ════════════════════════════════════════════════════════════ */
SET NOCOUNT ON;

DECLARE @tienda NVARCHAR(100) = NULL;   /* ej. N'VELOX' */
DECLARE @moto   NVARCHAR(100) = NULL;   /* ej. N'ALEX'  */
DECLARE @hoy    DATE = CAST(SYSDATETIMEOFFSET() AT TIME ZONE 'SA Pacific Standard Time' AS DATE);

/* 1) Cada orden en proceso de un día ya pasado, con lo que ayuda a
      entender por qué sigue abierta */
SELECT
  t.nombre                                   AS tienda,
  CONVERT(varchar(10), o.fecha_reparto, 103) AS dia_caja,
  o.codigo,
  o.estado,
  ISNULL(m.nombre, '(sin moto)')             AS moto,
  CONVERT(varchar(10), o.fecha, 103)         AS creada,
  CONVERT(varchar(10), o.fecha_asignacion, 103) AS asignada_para,
  CASE WHEN o.datos_pendientes = 1 THEN 'SI' ELSE '' END AS por_completar_rafaga,
  ISNULL(p.codigo + ' (' + p.estado + ', ' + CONVERT(varchar(5), p.fecha_reparto, 103) + ')', '') AS reintento_de,
  ISNULL(o.condicion_especial, '')           AS condicion,
  ISNULL(o.custodia, '')                     AS custodia,
  ISNULL(o.almacen_etapa, '')                AS almacen
FROM ordenes o
JOIN tiendas t           ON t.id = o.id_tienda
LEFT JOIN motorizados m  ON m.id = o.id_motorizado
LEFT JOIN ordenes p      ON p.id = o.reprogramado_de
WHERE o.estado = 'en-proceso'
  AND o.id_motorizado IS NOT NULL
  AND o.fecha_reparto < @hoy
  AND (@tienda IS NULL OR t.nombre = @tienda)
  AND (@moto   IS NULL OR m.nombre = @moto)
ORDER BY t.nombre, o.fecha_reparto, o.codigo;

/* 2) Resumen por tienda y día: cuántas cerradas muestra la Caja y
      cuántas en proceso la traban (el "N órdenes en proceso") */
SELECT
  t.nombre                                   AS tienda,
  CONVERT(varchar(10), o.fecha_reparto, 103) AS dia_caja,
  SUM(CASE WHEN o.estado IN ('entregado', 'ausente', 'devolucion') THEN 1 ELSE 0 END) AS en_la_caja,
  SUM(CASE WHEN o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL THEN 1 ELSE 0 END) AS en_proceso,
  SUM(CASE WHEN o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL AND o.datos_pendientes = 1 THEN 1 ELSE 0 END) AS de_esas_por_completar,
  SUM(CASE WHEN o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL AND o.reprogramado_de IS NOT NULL THEN 1 ELSE 0 END) AS de_esas_reintentos
FROM ordenes o
JOIN tiendas t ON t.id = o.id_tienda
WHERE o.fecha_reparto < @hoy
  AND (@tienda IS NULL OR t.nombre = @tienda)
GROUP BY t.nombre, o.fecha_reparto
HAVING SUM(CASE WHEN o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL THEN 1 ELSE 0 END) > 0
ORDER BY t.nombre, o.fecha_reparto;
