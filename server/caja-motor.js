/* ============================================================
   server/caja-motor.js
   Motor de la Caja: la ÚNICA definición de cuánta plata mueve una
   orden. Caja Tienda, Motorizados, Liquidez y Caja real leen de acá.

   No sabe nada de sesiones ni de roles: quien lo llama decide qué
   órdenes pide (idTienda / idMotorizado salen de la sesión o del
   filtro de un gestor, según la ruta).

   Reglas por orden, en su fecha_reparto:
   · Cobrable = entregado / ausente / devolucion. El resto no suma.
     Una orden anulada cuenta cero en todas las cajas, prepago incluido.
   · delivery = delivery_total.
   · retenido = monto_cobrado SOLO si se entregó en contraentrega y la
     plata la tiene Velox: efectivo o Yape al moto (en_mano_moto) o
     Pago Velox (directo_velox). Con "Pago tienda" o medio por definir,
     0. Ausente y devolución no retienen.
   · pago_moto = pago_moto_total si es cobrable y tiene motorizado.
   · saldo_tienda: postpago = delivery − retenido;
     prepago (pago_velox = 'PAGADO') = − retenido.
     > 0 la tienda nos debe · < 0 le debemos.
   · saldo_moto = en_mano_moto − pago_moto.
     > 0 el moto nos debe · < 0 le debemos.
   · vias = cómo pagó el cliente: efectivo moto → efectivo, Yape moto
     → yape, Pago Velox → deposito; el prepago según su método
     (sin método → prepago_sin_metodo). Pago tienda no cuenta.

   Todo en céntimos (enteros) para que las sumas no arrastren errores
   de coma flotante; aSoles() los pasa a soles al responder.
   ============================================================ */
const { sql } = require('./db');

const ESTADOS_COBRABLES   = ['entregado', 'ausente', 'devolucion'];
const ESTADO_ANULADO      = 'anulado';
const MEDIO_DIRECTO_VELOX = 'pago-empresa';
const VIA_DE_MEDIO = { 'efectivo-motorizado': 'efectivo', 'yape-motorizado': 'yape', 'pago-empresa': 'deposito' };
const VIA_DE_PREPAGO = { efectivo: 'efectivo', yape: 'yape' };

/* Qué estados suman en cada Caja. Hoy son los mismos: en los tres
   hubo viaje, se le cobra a la tienda y se le paga al moto. */
const sumaEnCajaTienda = estado => ESTADOS_COBRABLES.includes(estado);
const sumaEnCajaMoto   = estado => ESTADOS_COBRABLES.includes(estado);

const aCentimos = v => Math.round((Number(v) || 0) * 100);
const aSoles = c => c / 100;

/* Toda la plata de una orden. Una orden no cobrable da todo en 0. */
function calcularOrdenCaja(o) {
  const cobrable   = ESTADOS_COBRABLES.includes(o.estado);
  const es_prepago = o.pago_velox === 'PAGADO';
  const delivery   = cobrable ? aCentimos(o.delivery_total) : 0;
  const pago_moto  = (cobrable && o.id_motorizado) ? aCentimos(o.pago_moto_total) : 0;

  const cobrado = (o.estado === 'entregado' && o.metodo_pago === 'contraentrega')
    ? aCentimos(o.monto_cobrado) : 0;
  const en_mano_efectivo = o.medio_pago === 'efectivo-motorizado' ? cobrado : 0;
  const en_mano_yape     = o.medio_pago === 'yape-motorizado' ? cobrado : 0;
  const en_mano_moto  = en_mano_efectivo + en_mano_yape;
  const directo_velox = o.medio_pago === MEDIO_DIRECTO_VELOX ? cobrado : 0;
  const retenido = en_mano_moto + directo_velox;
  const prepago  = es_prepago ? delivery : 0;

  const vias = { efectivo: 0, yape: 0, deposito: 0, prepago_sin_metodo: 0 };
  if (retenido) vias[VIA_DE_MEDIO[o.medio_pago]] += retenido;
  if (prepago)  vias[VIA_DE_PREPAGO[o.pago_velox_metodo] || 'prepago_sin_metodo'] += prepago;

  return {
    cobrable, es_prepago, delivery, retenido,
    en_mano_moto, en_mano_efectivo, en_mano_yape, directo_velox, pago_moto, prepago,
    medio_por_definir: o.estado === 'entregado' && o.metodo_pago === 'contraentrega' && !o.medio_pago,
    saldo_tienda: (es_prepago ? 0 : delivery) - retenido,
    saldo_moto: en_mano_moto - pago_moto,
    vias,
  };
}

/* Filtro de fechas de la Caja. Solo "desde" = ese único día; solo
   "hasta" = hasta ese día; nada = todo. */
function filtroFecha(request, desde, hasta, columna = 'o.fecha_reparto') {
  if (desde) request.input('desde', sql.Date, desde);
  if (hasta) request.input('hasta', sql.Date, hasta);
  if (desde && hasta) return `AND ${columna} BETWEEN @desde AND @hasta`;
  if (desde)          return `AND ${columna} = @desde`;
  if (hasta)          return `AND ${columna} <= @hasta`;
  return '';
}

/* Pago orden por orden (caja_pagos_ordenes): el vigente de un lado,
   con la URL de su comprobante (ordenes_fotos por id_subida; NULL
   mientras la foto está en la cola del celular que la tomó). */
const TIPO_COMPROBANTE_PREPAGO     = 'comprobante_prepago';
const TIPO_COMPROBANTE_PAGO_TIENDA = 'comprobante_pago_tienda';
const TIPO_COMPROBANTE_PAGO_MOTO   = 'comprobante_pago_moto';
const SQL_PAGO_ORDEN_VIGENTE = (lado) => `
      SELECT TOP 1 p.id, p.saldo, CONVERT(varchar, p.fecha_pago, 23) AS fecha_pago, p.usuario_nombre,
             CONVERT(varchar(16), p.creado_en, 120) AS creado_en, p.id_subida_foto,
             (SELECT TOP 1 f.url FROM ordenes_fotos f WHERE f.id_subida = p.id_subida_foto AND f.url <> '') AS foto_url
      FROM caja_pagos_ordenes p
      WHERE p.id_orden = o.id AND p.lado = '${lado}' AND p.anulado_en IS NULL AND p.estado = 'aprobado'`;

/* El pago de una orden que subió la tienda / el moto y todavía no se
   aprobó (estado 'pendiente', velox_agregar_caja_autogestion.sql). NO
   cuenta como pagado: la orden sigue pendiente en toda la Caja, pero no
   se puede volver a pagar (ni sola ni con su día) hasta que se revise. */
const SQL_PAGO_ORDEN_REVISION = (lado) => `
      SELECT TOP 1 p.id, p.saldo, CONVERT(varchar, p.fecha_pago, 23) AS fecha_pago, p.usuario_nombre,
             CONVERT(varchar(16), p.creado_en, 120) AS creado_en, p.id_subida_foto,
             (SELECT TOP 1 f.url FROM ordenes_fotos f WHERE f.id_subida = p.id_subida_foto AND f.url <> '') AS foto_url
      FROM caja_pagos_ordenes p
      WHERE p.id_orden = o.id AND p.lado = '${lado}' AND p.anulado_en IS NULL AND p.estado = 'pendiente'`;

/* El ÚLTIMO pago de la orden y ese lado, solo si fue RECHAZADO (D-041):
   el motivo se ve en la orden misma hasta que se vuelva a pagar (un pago
   nuevo, en revisión o aprobado, lo tapa porque pasa a ser el último). */
const SQL_PAGO_ORDEN_RECHAZO = (lado) => `
      SELECT x.motivo_anulacion AS motivo, x.revisado_por, CONVERT(varchar(16), x.revisado_en, 120) AS revisado_en
      FROM (SELECT TOP 1 p.estado, p.motivo_anulacion, p.revisado_por, p.revisado_en
            FROM caja_pagos_ordenes p WHERE p.id_orden = o.id AND p.lado = '${lado}'
            ORDER BY p.id DESC) x
      WHERE x.estado = 'rechazado'`;

function pagoOrdenDeFila(o, pre) {
  if (!o[pre + '_id']) return null;
  return {
    id: Number(o[pre + '_id']),
    saldo: aCentimos(o[pre + '_saldo']),
    fecha_pago: o[pre + '_fecha_pago'],
    usuario: o[pre + '_usuario'] || '',
    creado_en: o[pre + '_creado_en'],
    foto_url: o[pre + '_foto_url'] || null,
    foto_pendiente: !!o[pre + '_subida'] && !o[pre + '_foto_url'],
  };
}

/* Las columnas de ese pago para un SELECT que hace
   OUTER APPLY (SQL_PAGO_ORDEN_VIGENTE(lado)) <pre> (pre = 'pt' / 'pm') */
const SQL_COLS_PAGO_ORDEN = (pre) =>
  `${pre}.id AS ${pre}_id, ${pre}.saldo AS ${pre}_saldo, ${pre}.fecha_pago AS ${pre}_fecha_pago, ` +
  `${pre}.usuario_nombre AS ${pre}_usuario, ${pre}.creado_en AS ${pre}_creado_en, ` +
  `${pre}.id_subida_foto AS ${pre}_subida, ${pre}.foto_url AS ${pre}_foto_url`;

/* Para las pantallas de la tienda y del moto (Mi cuenta, Gestión,
   reportes, WhatsApp): solo lo que se muestra, en soles. null = no se
   pagó sola. */
function pagoOrdenParaPantalla(o, pre) {
  const p = pagoOrdenDeFila(o, pre);
  if (!p) return null;
  return { fecha_pago: p.fecha_pago, saldo: aSoles(p.saldo), foto_url: p.foto_url, foto_pendiente: p.foto_pendiente };
}

/* Saca las columnas <pre>_* de una fila (para no mandarlas al navegador) */
function sinColsPagoOrden(o, pre) {
  const r = {};
  for (const k of Object.keys(o)) if (!k.startsWith(pre + '_')) r[k] = o[k];
  return r;
}

/* Órdenes cobrables del período, cada una con su cálculo (calc) y
   cómo quedó pagada, para la tienda y para el motorizado. Una orden
   queda pagada de UNA sola forma (nunca dos veces):
   · pago_orden / pago_orden_moto: se pagó sola (botón NO / SÍ del
     detalle, tabla caja_pagos_ordenes, ver velox_agregar_pago_por_orden.sql):
     { id, saldo (céntimos, el guardado), fecha_pago, usuario, creado_en,
       foto_url, foto_pendiente }. Manda sobre el día.
   · dia_pagado / dia_pagado_moto: la cubre la liquidación de su día
     ("Marcar pagado") y NO se pagó sola. dia_pagado_raw / _moto_raw:
     el día está liquidado, se haya pagado sola o no.
   · pagado_tienda / pagado_moto: cualquiera de las dos.
   · pago_orden_revision / pago_orden_moto_revision: el pago que subió la
     tienda / el moto y espera que lo apruebe un gestor (no es pagado).
   · pago_orden_rechazo / pago_orden_moto_rechazo: { motivo, por, en } del
     último pago rechazado, mientras la orden siga sin pagar.
   dia_moto_sin_liquidacion = día del moto pagado antes de las
   liquidaciones: su monto guardado salió de la regla vieja, que sumaba
   toda la plata cobrada.
   comprobante_prepago_url: la última foto del comprobante del prepago. */
async function ordenesCaja(pool, { desde, hasta, idTienda, idMotorizado, idOrden } = {}) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta);
  let filtros = '';
  if (idOrden) {
    request.input('id_orden', sql.BigInt, idOrden);
    filtros += ' AND o.id = @id_orden';
  }
  if (idTienda) {
    request.input('id_tienda', sql.Int, idTienda);
    filtros += ' AND o.id_tienda = @id_tienda';
  }
  if (idMotorizado) {
    request.input('id_motorizado', sql.Int, idMotorizado);
    filtros += ' AND o.id_motorizado = @id_motorizado';
  }
  const r = await request.query(`
    SELECT o.id, o.codigo, o.id_tienda, t.nombre AS tienda, t.ciclo_pago,
           o.id_motorizado, m.nombre AS motorizado,
           CONVERT(varchar, o.fecha_reparto, 23) AS fecha,
           o.estado, o.metodo_pago, o.medio_pago, o.pago_velox, o.pago_velox_metodo,
           o.delivery_total, o.pago_moto_total, o.monto_cobrado, o.dest_nombre,
           ISNULL(cp.pagado, 0) AS dia_pagado,
           CONVERT(varchar, cp.fecha_pago, 23) AS fecha_pago,
           ISNULL(cm.pagado, 0) AS dia_pagado_moto,
           CONVERT(varchar, cm.fecha_pago, 23) AS fecha_pago_moto,
           CASE WHEN cm.pagado = 1 AND cm.id_liquidacion IS NULL THEN 1 ELSE 0 END AS dia_moto_sin_liquidacion,
           ${SQL_COLS_PAGO_ORDEN('pt')},
           ${SQL_COLS_PAGO_ORDEN('pm')},
           ${SQL_COLS_PAGO_ORDEN('rt')},
           ${SQL_COLS_PAGO_ORDEN('rm')},
           jt.motivo AS jt_motivo, jt.revisado_por AS jt_por, jt.revisado_en AS jt_en,
           jm.motivo AS jm_motivo, jm.revisado_por AS jm_por, jm.revisado_en AS jm_en,
           (SELECT TOP 1 f.url FROM ordenes_fotos f
            WHERE f.id_orden = o.id AND f.tipo = '${TIPO_COMPROBANTE_PREPAGO}' AND f.url <> ''
            ORDER BY f.subido_en DESC, f.id DESC) AS comprobante_prepago_url
    FROM ordenes o
    JOIN tiendas t ON t.id = o.id_tienda
    LEFT JOIN motorizados m ON m.id = o.id_motorizado
    LEFT JOIN caja_pagos_motorizados cm
           ON cm.id_motorizado = o.id_motorizado AND cm.fecha_dia = o.fecha_reparto
    OUTER APPLY (SELECT TOP 1 c.pagado, c.fecha_pago FROM caja_pagos_tiendas c
                 WHERE c.id_tienda = o.id_tienda AND c.fecha_ciclo = o.fecha_reparto
                 ORDER BY c.pagado DESC) cp
    OUTER APPLY (${SQL_PAGO_ORDEN_VIGENTE('tienda')}) pt
    OUTER APPLY (${SQL_PAGO_ORDEN_VIGENTE('moto')}) pm
    OUTER APPLY (${SQL_PAGO_ORDEN_REVISION('tienda')}) rt
    OUTER APPLY (${SQL_PAGO_ORDEN_REVISION('moto')}) rm
    OUTER APPLY (${SQL_PAGO_ORDEN_RECHAZO('tienda')}) jt
    OUTER APPLY (${SQL_PAGO_ORDEN_RECHAZO('moto')}) jm
    WHERE o.estado IN (${ESTADOS_COBRABLES.map(e => `'${e}'`).join(',')})
      ${fFecha} ${filtros}
    ORDER BY t.nombre, o.fecha_reparto DESC, o.id DESC
  `);
  return r.recordset.map(o => {
    const pago_orden      = pagoOrdenDeFila(o, 'pt');
    const pago_orden_moto = pagoOrdenDeFila(o, 'pm');
    const dia_pagado      = !!o.dia_pagado && !pago_orden;
    const dia_pagado_moto = !!o.dia_pagado_moto && !pago_orden_moto;
    const limpia = { ...o };
    for (const k of Object.keys(limpia)) if (/^[prj][tm]_/.test(k)) delete limpia[k];
    return {
      ...limpia,
      dia_pagado_raw: !!o.dia_pagado, dia_pagado_moto_raw: !!o.dia_pagado_moto,
      dia_pagado, dia_pagado_moto,
      pago_orden, pago_orden_moto,
      pago_orden_revision: pagoOrdenDeFila(o, 'rt'),
      pago_orden_moto_revision: pagoOrdenDeFila(o, 'rm'),
      /* El último rechazo de la orden, mientras siga sin pagar */
      pago_orden_rechazo: (!o.jt_motivo || dia_pagado || pago_orden) ? null
        : { motivo: o.jt_motivo, por: o.jt_por || '', en: o.jt_en },
      pago_orden_moto_rechazo: (!o.jm_motivo || dia_pagado_moto || pago_orden_moto) ? null
        : { motivo: o.jm_motivo, por: o.jm_por || '', en: o.jm_en },
      pagado_tienda: dia_pagado || !!pago_orden,
      pagado_moto: dia_pagado_moto || !!pago_orden_moto,
      dia_moto_sin_liquidacion: !!o.dia_moto_sin_liquidacion,
      calc: calcularOrdenCaja(o),
    };
  });
}

/* Órdenes prepagadas del período, de CUALQUIER estado, por su fecha de
   reparto. Es para la Caja real: esa plata ya entró en la oficina
   aunque la orden siga en proceso o se haya cancelado (la Caja Tienda
   no le devuelve el prepago de una cancelada). Cada una con su monto
   en céntimos, su vía y si es cobrable: las no cobrables van en línea
   aparte, fuera del cuadre. Las anuladas no entran: su reembolso es manual. */
async function ordenesPrepagadas(pool, { desde, hasta } = {}) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta);
  const r = await request.query(`
    SELECT o.id, o.estado, o.delivery_total, o.pago_velox_metodo
    FROM ordenes o
    WHERE o.pago_velox = 'PAGADO' AND o.estado <> '${ESTADO_ANULADO}' ${fFecha}
  `);
  return r.recordset.map(o => ({
    id: o.id,
    monto: aCentimos(o.delivery_total),
    via: VIA_DE_PREPAGO[o.pago_velox_metodo] || 'prepago_sin_metodo',
    cobrable: ESTADOS_COBRABLES.includes(o.estado),
  }));
}

/* Control de cuadre, sobre órdenes de ordenesCaja():
     saldo motos + saldo tiendas + Pago Velox + prepagos
       = delivery − pago a motos
   Orden por orden siempre cierra, así que no prueba el cálculo: detecta
   lo que se pierde al armar cada caja. Acá el saldo de motos solo suma
   órdenes con motorizado, igual que su caja; una entregada sin moto con
   plata en mano descuadra y aparece en sin_motorizado. Es en vivo: los
   montos ya pagados (guardados) no entran. */
function cuadreCaja(ordenes) {
  const t = { saldo_motos: 0, saldo_tiendas: 0, pago_velox: 0, prepagos: 0, delivery: 0, pago_motos: 0 };
  const sin_motorizado = [];
  for (const o of ordenes) {
    const c = o.calc;
    if (o.id_motorizado) t.saldo_motos += c.saldo_moto;
    else if (c.cobrable) sin_motorizado.push({ id: o.id, codigo: o.codigo, estado: o.estado, fecha: o.fecha });
    t.saldo_tiendas += c.saldo_tienda;
    t.pago_velox    += c.directo_velox;
    t.prepagos      += c.prepago;
    t.delivery      += c.delivery;
    t.pago_motos    += c.pago_moto;
  }
  const izquierda = t.saldo_motos + t.saldo_tiendas + t.pago_velox + t.prepagos;
  const derecha   = t.delivery - t.pago_motos;
  return {
    ok: izquierda === derecha,
    diferencia: aSoles(izquierda - derecha),
    saldo_motos: aSoles(t.saldo_motos), saldo_tiendas: aSoles(t.saldo_tiendas),
    pago_velox: aSoles(t.pago_velox), prepagos: aSoles(t.prepagos),
    izquierda: aSoles(izquierda),
    delivery: aSoles(t.delivery), pago_motos: aSoles(t.pago_motos),
    derecha: aSoles(derecha),
    sin_motorizado,
  };
}

module.exports = {
  ESTADOS_COBRABLES, ESTADO_ANULADO, sumaEnCajaTienda, sumaEnCajaMoto,
  aCentimos, aSoles,
  calcularOrdenCaja, filtroFecha, ordenesCaja, ordenesPrepagadas, cuadreCaja,
  TIPO_COMPROBANTE_PREPAGO, TIPO_COMPROBANTE_PAGO_TIENDA, TIPO_COMPROBANTE_PAGO_MOTO,
  SQL_PAGO_ORDEN_VIGENTE, SQL_PAGO_ORDEN_REVISION, SQL_PAGO_ORDEN_RECHAZO, SQL_COLS_PAGO_ORDEN, pagoOrdenDeFila, pagoOrdenParaPantalla, sinColsPagoOrden,
};
