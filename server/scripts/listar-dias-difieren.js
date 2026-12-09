/* ============================================================
   server/scripts/listar-dias-difieren.js
   Autogestión de la Caja (D-041). SOLO LECTURA: no escribe nada.

   Lista los días YA PAGADOS cuya plata de hoy difiere de lo que se
   guardó al pagarlos (el "Difiere de lo pagado" de la Caja). Con la
   autogestión, cada uno de esos días pasa a ser un AJUSTE con monto
   (> 0 la tienda / el moto le debe a Velox; < 0 Velox le debe) y, la
   primera vez que se toque una orden de esa tienda / ese moto, aparece
   el aviso a los gestores (y al dueño si tiene que pagar).

   Correrlo en producción ANTES de aplicar
   velox_agregar_caja_autogestion.sql, para saber qué ajustes van a
   aparecer. Funciona con el esquema viejo (sin las columnas estado /
   tipo ni caja_liquidaciones_dias) y con el nuevo: si la migración ya
   está, descuenta los ajustes aprobados y salta los días en revisión,
   igual que estadoDias (server/caja-revision.js).

   La cuenta es la misma que la de la Caja: por día cerrado (pagado con
   su día, o todas sus órdenes pagadas solas),
     AJUSTE = lo que dan HOY sus órdenes − lo guardado en el día
              − lo guardado en cada orden pagada sola − ajustes aprobados
   La plata de cada orden sale de calcularOrdenCaja (caja-motor.js).

   Uso (desde server/):
     node scripts/listar-dias-difieren.js
   ============================================================ */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { getPool } = require('../db');
const { ESTADOS_COBRABLES, aCentimos, aSoles, calcularOrdenCaja } = require('../caja-motor');

const LADOS = {
  tienda: {
    titulo: 'TIENDAS', duenio: 'la tienda', aDuenio: 'a la tienda', tablaDuenio: 'tiendas',
    colDuenio: 'id_tienda', tablaPagos: 'caja_pagos_tiendas', colDia: 'fecha_ciclo',
    colsSaldo: ['monto_cobrar', 'monto_devolver'],
    duenioDe: o => o.id_tienda, nombreDe: o => o.tienda,
    saldo: c => c.saldo_tienda,
  },
  moto: {
    titulo: 'MOTOS', duenio: 'el moto', aDuenio: 'al moto', tablaDuenio: 'motorizados',
    colDuenio: 'id_motorizado', tablaPagos: 'caja_pagos_motorizados', colDia: 'fecha_dia',
    colsSaldo: ['monto_cobrado', 'monto_a_pagar'],
    duenioDe: o => o.id_motorizado, nombreDe: o => o.motorizado,
    saldo: c => c.saldo_moto,
  },
};

(async () => {
  const pool = await getPool();
  const esq = (await pool.request().query(`
    SELECT CASE WHEN COL_LENGTH('caja_pagos_ordenes', 'estado') IS NULL THEN 0 ELSE 1 END AS estado_po,
           CASE WHEN OBJECT_ID('caja_liquidaciones_dias') IS NULL THEN 0 ELSE 1 END AS liq_dias
  `)).recordset[0];
  const nuevo = !!(esq.estado_po && esq.liq_dias);
  console.log(nuevo
    ? 'Esquema NUEVO (la migración de la autogestión ya está): se descuentan los ajustes aprobados y se saltan los días en revisión.'
    : 'Esquema VIEJO (antes de velox_agregar_caja_autogestion.sql).');

  /* El pago vigente de una orden sola, por lado (con el esquema nuevo,
     solo el aprobado; el pendiente se lee aparte) */
  const vigente = lado => `
    SELECT TOP 1 p.saldo FROM caja_pagos_ordenes p
    WHERE p.id_orden = o.id AND p.lado = '${lado}' AND p.anulado_en IS NULL
      ${nuevo ? "AND p.estado = 'aprobado'" : ''}`;
  const revision = lado => nuevo
    ? `(SELECT COUNT(*) FROM caja_pagos_ordenes p WHERE p.id_orden = o.id AND p.lado = '${lado}' AND p.estado = 'pendiente')`
    : '0';

  const ordenes = (await pool.request().query(`
    SELECT o.id, o.id_tienda, t.nombre AS tienda, o.id_motorizado, m.nombre AS motorizado,
           CONVERT(varchar, o.fecha_reparto, 23) AS fecha,
           o.estado, o.metodo_pago, o.medio_pago, o.pago_velox, o.pago_velox_metodo,
           o.delivery_total, o.pago_moto_total, o.monto_cobrado,
           CASE WHEN EXISTS (SELECT 1 FROM caja_pagos_tiendas c WHERE c.id_tienda = o.id_tienda
                             AND c.fecha_ciclo = o.fecha_reparto AND c.pagado = 1) THEN 1 ELSE 0 END AS dia_t,
           CASE WHEN EXISTS (SELECT 1 FROM caja_pagos_motorizados c WHERE c.id_motorizado = o.id_motorizado
                             AND c.fecha_dia = o.fecha_reparto AND c.pagado = 1) THEN 1 ELSE 0 END AS dia_m,
           pt.saldo AS po_t, pm.saldo AS po_m,
           ${revision('tienda')} AS rev_t, ${revision('moto')} AS rev_m
    FROM ordenes o
    JOIN tiendas t ON t.id = o.id_tienda
    LEFT JOIN motorizados m ON m.id = o.id_motorizado
    OUTER APPLY (${vigente('tienda')}) pt
    OUTER APPLY (${vigente('moto')}) pm
    WHERE o.estado IN (${ESTADOS_COBRABLES.map(e => `'${e}'`).join(',')})
  `)).recordset;

  let hayAlguno = false;
  for (const [lado, cfg] of Object.entries(LADOS)) {
    const dias = new Map();   // 'id|fecha' → estado del día
    const de = (id, nombre, fecha) => {
      const k = `${id}|${fecha}`;
      if (!dias.has(k)) {
        dias.set(k, { id, nombre, fecha, vivo: 0, guardado_dia: null, guardado_ordenes: 0, ordenes_pagadas: 0,
                      pendientes: 0, en_revision: 0, ajustes: 0 });
      }
      return dias.get(k);
    };
    for (const o of ordenes) {
      const id = cfg.duenioDe(o);
      if (!id) continue;                       /* el lado moto: solo órdenes con moto */
      const d = de(id, cfg.nombreDe(o), o.fecha);
      d.vivo += cfg.saldo(calcularOrdenCaja(o));
      const po = lado === 'tienda' ? o.po_t : o.po_m;
      if (po !== null && po !== undefined) { d.guardado_ordenes += aCentimos(po); d.ordenes_pagadas++; }
      else if (!(lado === 'tienda' ? o.dia_t : o.dia_m)) d.pendientes++;
      d.en_revision += Number(lado === 'tienda' ? o.rev_t : o.rev_m) || 0;
    }

    /* Lo guardado al pagar el día. Un día pagado que hoy no tiene órdenes
       cobrables (ej. se cancelaron) también cuenta: da 0 y difiere. */
    const [c1, c2] = cfg.colsSaldo;
    const pag = (await pool.request().query(`
      SELECT p.${cfg.colDuenio} AS id, d.nombre, CONVERT(varchar, p.${cfg.colDia}, 23) AS fecha, p.${c1} AS s1, p.${c2} AS s2
      FROM ${cfg.tablaPagos} p JOIN ${cfg.tablaDuenio} d ON d.id = p.${cfg.colDuenio}
      WHERE p.pagado = 1
    `)).recordset;
    for (const p of pag) {
      de(p.id, p.nombre, p.fecha).guardado_dia = aCentimos(p.s1) - aCentimos(p.s2);
    }

    /* Esquema nuevo: ajustes aprobados y vigentes, y días en revisión */
    if (nuevo) {
      const ld = (await pool.request().input('lado', lado).query(`
        SELECT ${cfg.colDuenio} AS id, CONVERT(varchar, fecha_dia, 23) AS fecha, tipo, estado, saldo, vigente
        FROM caja_liquidaciones_dias WHERE lado = @lado
      `)).recordset;
      for (const x of ld) {
        const d = dias.get(`${x.id}|${x.fecha}`);
        if (!d) continue;
        if (x.estado === 'pendiente') d.en_revision++;
        else if (x.estado === 'aprobada' && x.tipo === 'ajuste' && x.vigente) d.ajustes += aCentimos(x.saldo);
      }
    }

    const lista = [];
    for (const d of dias.values()) {
      const cerrado = d.guardado_dia !== null || (d.pendientes === 0 && d.ordenes_pagadas > 0);
      if (!cerrado || d.en_revision) continue;
      const ajuste = d.vivo - (d.guardado_dia || 0) - d.guardado_ordenes - d.ajustes;
      if (ajuste === 0) continue;
      lista.push({
        [lado === 'tienda' ? 'tienda' : 'moto']: d.nombre, id: d.id, dia: d.fecha,
        hoy_da: aSoles(d.vivo).toFixed(2),
        guardado: aSoles((d.guardado_dia || 0) + d.guardado_ordenes + d.ajustes).toFixed(2),
        ajuste: aSoles(ajuste).toFixed(2),
        quien_debe: ajuste > 0 ? `${cfg.duenio} a Velox` : `Velox ${cfg.aDuenio}`,
        aviso_al_duenio: ajuste > 0 ? 'sí' : 'no',
      });
    }
    lista.sort((a, b) => (a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : a.id - b.id));
    console.log(`\n${cfg.titulo}: ${lista.length} ${lista.length === 1 ? 'día con AJUSTE' : 'días con AJUSTE'}`);
    if (lista.length) {
      hayAlguno = true;
      console.table(lista);
      const nos = lista.filter(x => Number(x.ajuste) > 0).reduce((a, x) => a + aCentimos(x.ajuste), 0);
      const les = lista.filter(x => Number(x.ajuste) < 0).reduce((a, x) => a + aCentimos(x.ajuste), 0);
      console.log(`  Le deben a Velox: S/ ${aSoles(nos).toFixed(2)} · Velox les debe: S/ ${aSoles(-les).toFixed(2)}`);
    }
  }
  console.log(hayAlguno
    ? '\nCada día de la lista va a aparecer como AJUSTE en la Caja (y su aviso, la primera vez que se toque una orden de ese dueño).\n'
    : '\nNingún día pagado difiere: no va a aparecer ningún ajuste.\n');
  await pool.close();
})().catch(e => { console.error(e.message); process.exit(1); });
