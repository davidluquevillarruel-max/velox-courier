/* ============================================================
   server/almacen.js — Libro "ALMACÉN": dónde está cada paquete

   Un paquete está siempre en UN lugar (ordenes.custodia):
     almacen · moto · cliente · tienda · traspasada · sin_paquete · anulada
   (ver velox_agregar_almacen.sql). Un paquete = ordenes.id_paquete: la
   orden de reintento de un ausente hereda el de la original, y la
   original queda "traspasada" (se le sigue cobrando a la tienda, pero
   ya no cuenta como paquete). El libro cuenta paquetes distintos.

   REGLA ÚNICA: la custodia NO se escribe a mano en cada ruta. Cada
   ruta que cambia una orden (crear, asignar, resolver, estado,
   devolver, devolver a tienda, reasignación aceptada, sin ingreso)
   llama a sincronizarCustodia() DENTRO de su misma transacción
   (enTransaccion): se recalcula la custodia desde el estado de la
   orden con SQL_CUSTODIA_CALCULADA y, si cambió de manos, se escribe
   el movimiento. Si algo falla, no se guarda ni el cambio de la orden
   ni el del almacén.

   SQL_CUSTODIA_CALCULADA es la misma regla que la carga inicial de la
   migración: si se cambia una, se cambia la otra.
   ============================================================ */

const { sql } = require('./db');
const { ahoraLima } = require('./avisos');

/* Días con los que un paquete pasa a "más de N días" en la página */
const DIAS_ALERTA_ALMACEN = 3;

/* ETAPAS (velox_agregar_almacen_etapas.sql, columna ordenes.almacen_etapa):
     por_recibir · se tocó "Devuelto": almacén espera el paquete, que sigue
                   con el moto que lo tiene que traer (id_motorizado_devuelve)
     por_liberar · almacén lo recibió; sale a Asignación recién al liberarlo
     NULL        · libre (lo de siempre)
   La etapa va ENCIMA de la custodia: SQL_CUSTODIA_CALCULADA no la mira
   (es la misma regla de la carga inicial) y sincronizarCustodia la aplica. */
const ETAPA_POR_RECIBIR = 'por_recibir';
const ETAPA_POR_LIBERAR = 'por_liberar';
/* Órdenes NUEVAS: true = también pasan por "liberar salida" antes de
   Asignación. Hoy no (decisión del usuario, 2/12): solo las reprogramadas. */
const LIBERAR_ORDENES_NUEVAS = false;
/* Días esperando la recepción con los que el paquete sale en ámbar
   (en rojo si ya llegó su fecha de salida y no se recibió) */
const DIAS_ESPERA_RECEPCION = 1;

/* Custodias que están "en el libro" (las demás ya salieron) */
const CUSTODIAS_ACTIVAS = ['almacen', 'moto'];

/* Custodia y motivo que corresponden al estado ACTUAL de la orden `o`.
   Para un CROSS APPLY: devuelve las columnas custodia y motivo. */
const SQL_CUSTODIA_CALCULADA = `
  SELECT
    CASE WHEN c0.custodia = 'moto' AND o.id_motorizado IS NULL THEN 'almacen' ELSE c0.custodia END AS custodia,
    c0.motivo
  FROM (SELECT
    CASE
      WHEN o.estado = 'anulado' THEN 'anulada'
      WHEN o.estado = 'devolucion' OR o.devuelto_tienda = 1 THEN 'tienda'
      WHEN o.estado = 'ausente' AND o.devuelto > 0
           AND EXISTS (SELECT 1 FROM ordenes c WHERE c.reprogramado_de = o.id) THEN 'traspasada'
      WHEN o.estado = 'ausente' AND o.devuelto > 0 THEN 'almacen'
      WHEN o.estado IN ('reprogramado', 'no-entregado') THEN 'moto'
      WHEN o.estado IN ('ausente', 'cancelado') AND o.devuelto = 0 THEN 'moto'
      WHEN o.estado = 'cancelado' THEN 'almacen'
      WHEN o.estado = 'entregado' AND o.condicion_especial IN ('cambio','recojo','escoge-talla')
           THEN CASE WHEN o.devuelto = 0 THEN 'moto' ELSE 'almacen' END
      WHEN o.estado = 'entregado' THEN 'cliente'
      WHEN o.estado = 'en-proceso' AND o.condicion_especial = 'recojo' THEN 'sin_paquete'
      WHEN o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL THEN 'moto'
      WHEN o.estado = 'en-proceso' THEN 'almacen'
      ELSE NULL END AS custodia,
    CASE
      WHEN o.estado IN ('anulado', 'devolucion') OR o.devuelto_tienda = 1 THEN NULL
      /* "ALMACÉN · No salió" (D-047): sin moto, en el almacén */
      WHEN o.no_salio = 1 THEN 'no_salio'
      WHEN o.estado = 'ausente' AND o.devuelto > 0
           AND NOT EXISTS (SELECT 1 FROM ordenes c WHERE c.reprogramado_de = o.id) THEN 'ausente_sin_reintento'
      WHEN o.estado = 'ausente' THEN CASE WHEN o.devuelto = 0 THEN 'ausente' ELSE NULL END
      WHEN o.estado = 'reprogramado' THEN 'reprogramado'
      WHEN o.estado = 'no-entregado' THEN 'no_entregado'
      WHEN o.estado = 'cancelado' THEN 'cancelado'
      WHEN o.estado = 'entregado' AND o.condicion_especial IS NOT NULL THEN REPLACE(o.condicion_especial, '-', '_')
      WHEN o.estado = 'entregado' THEN NULL
      WHEN o.estado = 'en-proceso' AND o.condicion_especial = 'recojo' THEN 'recojo_pendiente'
      WHEN o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL THEN 'asignado'
      WHEN o.estado = 'en-proceso' AND o.reprogramado_de IS NOT NULL AND o.devuelto = 0 THEN 'ausente'
      WHEN o.estado = 'en-proceso' AND o.devuelto > 0 THEN 'devuelto'
      WHEN o.estado = 'en-proceso' THEN 'sin_asignar'
      ELSE NULL END AS motivo
  ) c0`;

/* Corre fn(tx) en una transacción: commit si sale bien, rollback si
   tira error (y lo vuelve a tirar). Lo que devuelve fn, lo devuelve. */
async function enTransaccion(pool, fn) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const r = await fn(tx);
    await tx.commit();
    return r;
  } catch (err) {
    try { await tx.rollback(); } catch (e) { /* ya se deshizo */ }
    throw err;
  }
}

/* Recalcula la custodia de las órdenes `ids` (ya con su cambio hecho,
   dentro de la transacción `tx`) y escribe el movimiento si el paquete
   cambió de manos. opciones:
     idUsuario · quién hizo el cambio (NULL = sistema)
     tipo      · forzar el tipo de movimiento (ej. 'sin_ingreso'): se
                 escribe aunque la custodia no cambie
     motivo    · forzar el motivo (ej. 'sin_ingreso')
     nota      · texto corto para el historial
   Casos que resuelve acá y no en cada ruta:
   · Orden nueva: id_paquete = el de la original si es un reintento
     (reprogramado_de), si no el propio id.
   · Reintento de un ausente: el paquete viene de donde estaba la
     original (de, moto y desde); la original pasa a "traspasada" sin
     movimiento propio (el movimiento queda en el reintento).
   · Cambio de motorizado sin cambio de custodia (moto → moto): se
     compara con el moto del último movimiento → 'cambio_moto'.
   · "Sin ingreso": el motivo se mantiene mientras la orden siga en
     reparto con un moto; el motivo genérico "devuelto" no pisa a
     reprogramado / no entregado (se sabe por el motivo anterior). */
async function sincronizarCustodia(tx, ids, opciones = {}) {
  const lista = (Array.isArray(ids) ? ids : [ids])
    .map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!lista.length) return;
  const { idUsuario = null, tipo = null, motivo = null, nota = null } = opciones;
  const unicos = [...new Set(lista)];

  /* De a 500: un INSERT ... VALUES admite hasta 1000 filas */
  for (let i = 0; i < unicos.length; i += 500) {
    const tanda = unicos.slice(i, i + 500);
    await new sql.Request(tx)
      .input('ahoraT', sql.VarChar(19),   ahoraLima())
      .input('usr',    sql.Int,           idUsuario)
      .input('tipo',   sql.NVarChar(16),  tipo)
      .input('motivoF', sql.NVarChar(24), motivo)
      .input('nota',   sql.NVarChar(200), nota)
      .query(`
      DECLARE @ahora DATETIME2(0) = CONVERT(datetime2(0), @ahoraT, 120);
      DECLARE @ids TABLE (id BIGINT PRIMARY KEY);
      /* Ids ya validados como enteros arriba (sin STRING_SPLIT: pide
         nivel de compatibilidad 130 y no sabemos el de producción) */
      INSERT INTO @ids VALUES ${tanda.map((n) => '(' + n + ')').join(', ')};

      /* Paquete de las órdenes nuevas */
      UPDATE o SET id_paquete = ISNULL(p.id_paquete, o.id)
      FROM ordenes o JOIN @ids i ON i.id = o.id
      LEFT JOIN ordenes p ON p.id = o.reprogramado_de
      WHERE o.id_paquete IS NULL;

      DECLARE @c TABLE (
        id BIGINT PRIMARY KEY, id_paquete BIGINT, reprog BIGINT,
        de NVARCHAR(12), a NVARCHAR(12), motivo NVARCHAR(24),
        moto_antes INT, moto INT, desde DATETIME2(0));
      INSERT INTO @c
      SELECT o.id, o.id_paquete, o.reprogramado_de, o.custodia,
             /* "Por recibir": físicamente lo sigue teniendo el moto */
             CASE WHEN o.almacen_etapa = '${ETAPA_POR_RECIBIR}' AND x.custodia IN ('almacen', 'moto')
                  THEN 'moto' ELSE x.custodia END,
             CASE
               /* El motivo forzado es del que tiene el paquete, no de una
                  original que acaba de quedar "traspasada" */
               WHEN @motivoF IS NOT NULL AND x.custodia <> 'traspasada' THEN @motivoF
               WHEN o.custodia_motivo = 'sin_ingreso' AND x.custodia = 'moto' AND o.estado = 'en-proceso' THEN 'sin_ingreso'
               WHEN x.motivo = 'devuelto' AND o.custodia_motivo IN ('reprogramado', 'no_entregado') THEN o.custodia_motivo
               ELSE x.motivo END,
             (SELECT TOP 1 m.id_motorizado FROM almacen_movimientos m WHERE m.id_orden = o.id ORDER BY m.id DESC),
             COALESCE(o.id_motorizado,
                      CASE WHEN o.almacen_etapa = '${ETAPA_POR_RECIBIR}' THEN o.id_motorizado_devuelve END),
             o.custodia_desde
      FROM ordenes o JOIN @ids i ON i.id = o.id
      CROSS APPLY (${SQL_CUSTODIA_CALCULADA}) x;

      /* Reintento de un ausente recién creado: viene de la original */
      UPDATE c SET de = co.de, moto_antes = co.moto_antes, desde = co.desde
      FROM @c c JOIN @c co ON co.id = c.reprog
      WHERE c.de IS NULL;

      INSERT INTO almacen_movimientos (id_paquete, id_orden, creado_en, tipo, de, a, motivo, id_motorizado, id_usuario, usuario_nombre, nota)
      SELECT c.id_paquete, c.id, @ahora,
             ISNULL(@tipo, CASE
               /* Volver de algo cerrado (desanular, corregir un estado a
                  mano) no es un movimiento normal: queda como corrección */
               WHEN c.de IN ('cliente', 'tienda', 'anulada', 'traspasada') THEN 'correccion'
               WHEN c.a = 'almacen' THEN 'entrada'
               WHEN c.a = 'moto' AND c.de = 'moto' THEN 'cambio_moto'
               WHEN c.a = 'moto' AND c.de = 'almacen' THEN 'salida'
               WHEN c.a = 'moto' AND (c.de IS NULL OR c.de = 'sin_paquete') THEN 'entrada'
               WHEN c.de IN ('almacen', 'moto') THEN 'salida'
               ELSE 'correccion' END),
             c.de, c.a, c.motivo,
             CASE WHEN c.a = 'moto' THEN c.moto WHEN c.de = 'moto' THEN c.moto_antes END,
             @usr, (SELECT nombre FROM usuarios WHERE id = @usr),
             /* "Antes con X" solo si de verdad cambió de moto (un "sin
                ingreso" sigue con el mismo y no lleva nota) */
             ISNULL(@nota, CASE WHEN c.a = 'moto' AND c.de = 'moto' AND c.moto_antes IS NOT NULL
                                     AND c.moto_antes <> ISNULL(c.moto, -1)
                                THEN N'Antes con ' + (SELECT nombre FROM motorizados WHERE id = c.moto_antes) END)
      FROM @c c
      WHERE c.a <> 'traspasada'
        AND (@tipo IS NOT NULL
             OR (ISNULL(c.de, '') <> c.a AND (c.a IN ('almacen', 'moto') OR c.de IN ('almacen', 'moto')))
             OR (c.a = 'moto' AND c.de = 'moto' AND ISNULL(c.moto_antes, -1) <> ISNULL(c.moto, -1)));

      UPDATE o SET
        custodia = c.a,
        custodia_motivo = c.motivo,
        custodia_desde = CASE
          WHEN ISNULL(c.de, '') <> c.a
            OR (c.a = 'moto' AND ISNULL(c.moto_antes, -1) <> ISNULL(c.moto, -1)) THEN @ahora
          ELSE c.desde END
      FROM ordenes o JOIN @c c ON c.id = o.id
      WHERE ISNULL(o.custodia, '') <> ISNULL(c.a, '')
         OR ISNULL(o.custodia_motivo, '') <> ISNULL(c.motivo, '')
         OR ISNULL(o.custodia_desde, '19000101') <> ISNULL(CASE
              WHEN ISNULL(c.de, '') <> c.a
                OR (c.a = 'moto' AND ISNULL(c.moto_antes, -1) <> ISNULL(c.moto, -1)) THEN @ahora
              ELSE c.desde END, '19000101');

      /* Una orden que salió del libro (entregada, devuelta a la tienda,
         anulada, traspasada) ya no tiene etapa de almacén */
      UPDATE o SET almacen_etapa = NULL, almacen_etapa_desde = NULL, id_motorizado_devuelve = NULL
      FROM ordenes o JOIN @c c ON c.id = o.id
      WHERE o.almacen_etapa IS NOT NULL AND c.a NOT IN ('almacen', 'moto');
    `);
  }
}

module.exports = {
  DIAS_ALERTA_ALMACEN,
  ETAPA_POR_RECIBIR,
  ETAPA_POR_LIBERAR,
  LIBERAR_ORDENES_NUEVAS,
  DIAS_ESPERA_RECEPCION,
  CUSTODIAS_ACTIVAS,
  SQL_CUSTODIA_CALCULADA,
  enTransaccion,
  sincronizarCustodia,
};
