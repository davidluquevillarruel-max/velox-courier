/* ============================================================
   server/caja-facturas.js — Facturas por tienda y semana (solo admin)

   · Solo las tiendas con tiendas.factura = 1.
   · Semana = lunes a domingo, por la FECHA DE REPARTO de cada orden
     (la misma fecha que usa la Caja).
   · Monto = el servicio de Velox: el delivery (base + adicional) de las
     órdenes cobrables (entregado / ausente / devolución), con
     calcularOrdenCaja de caja-motor.js. El prepago cuenta igual (el
     servicio se hizo); acá NO entra lo cobrado al cliente, ni lo
     retenido, ni el saldo. La plata de la Caja no cambia.
   · Solo se factura una semana YA CERRADA (su domingo ya pasó).
   · caja_facturas guarda el monto y las órdenes AL FACTURAR; si después
     el monto de esa semana cambia (se editó una orden), la pantalla lo
     muestra en ámbar (se calcula siempre en vivo) y hay un aviso
     'factura_cambio' para los admins (revisarFacturasTienda, lo llama
     revisarCajaTrasOrden de caja-revision.js después de cambiar una orden).
   Todo en céntimos; aSoles al responder.
   ============================================================ */
const { sql } = require('./db');
const { calcularOrdenCaja, aCentimos, aSoles, ESTADOS_COBRABLES } = require('./caja-motor');
const { ahoraLima } = require('./avisos');

const REGEX_FECHA = /^\d{4}-\d{2}-\d{2}$/;

/* 'YYYY-MM-DD' válida (y que sea esa misma fecha: nada de 2026-02-31) */
function esFecha(s) {
  if (typeof s !== 'string' || !REGEX_FECHA.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
function sumarDias(fecha, n) {
  const d = new Date(fecha + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/* El lunes de la semana de una fecha (getUTCDay: 0 = domingo) */
function lunesDe(fecha) {
  const dia = new Date(fecha + 'T00:00:00Z').getUTCDay();
  return sumarDias(fecha, -((dia + 6) % 7));
}
const domingoDe = fecha => sumarDias(lunesDe(fecha), 6);
const hoyLima = () => ahoraLima().slice(0, 10);
/* Cerrada = su domingo ya pasó (hoy es lunes o después) */
const semanaCerrada = (lunes, hoy = hoyLima()) => sumarDias(lunes, 6) < hoy;

const ddmm = f => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '');
const soles = c => `S/ ${(Math.abs(c) / 100).toFixed(2)}`;
const COBRABLES_SQL = ESTADOS_COBRABLES.map(e => `'${e}'`).join(',');

/* Órdenes cobrables de las tiendas con factura (o de una tienda), por
   fecha de reparto, con su delivery (céntimos) */
async function ordenesFacturables(pool, { desde, hasta, idTienda, soloConFactura = true }) {
  const q = pool.request();
  let filtro = '';
  if (desde) { q.input('desde', sql.Date, desde); filtro += ' AND o.fecha_reparto >= @desde'; }
  if (hasta) { q.input('hasta', sql.Date, hasta); filtro += ' AND o.fecha_reparto <= @hasta'; }
  if (idTienda) { q.input('id_tienda', sql.Int, idTienda); filtro += ' AND o.id_tienda = @id_tienda'; }
  if (soloConFactura) filtro += ' AND t.factura = 1';
  const r = await q.query(`
    SELECT o.id, o.codigo, o.id_tienda, t.nombre AS tienda,
           CONVERT(varchar, o.fecha_reparto, 23) AS fecha,
           o.estado, o.pago_velox, o.delivery_base, o.monto_adicional, o.delivery_total,
           o.dest_nombre
    FROM ordenes o
    JOIN tiendas t ON t.id = o.id_tienda
    WHERE o.estado IN (${COBRABLES_SQL}) AND o.fecha_reparto IS NOT NULL ${filtro}
    ORDER BY o.fecha_reparto, o.id
  `);
  return r.recordset.map(o => {
    const c = calcularOrdenCaja(o);
    return { ...o, delivery: c.delivery, es_prepago: c.es_prepago, semana: lunesDe(o.fecha) };
  });
}

/* Facturas VIGENTES (con sus archivos) de unas semanas */
async function facturasVigentes(pool, { desde, hasta, idTienda } = {}) {
  const q = pool.request();
  let filtro = '';
  if (desde) { q.input('desde', sql.Date, desde); filtro += ' AND f.semana_desde >= @desde'; }
  if (hasta) { q.input('hasta', sql.Date, hasta); filtro += ' AND f.semana_desde <= @hasta'; }
  if (idTienda) { q.input('id_tienda', sql.Int, idTienda); filtro += ' AND f.id_tienda = @id_tienda'; }
  const r = await q.query(`
    SELECT CAST(f.id AS varchar(20)) AS id, f.id_tienda, t.nombre AS tienda, t.factura AS tienda_factura,
           CONVERT(varchar, f.semana_desde, 23) AS desde, CONVERT(varchar, f.semana_hasta, 23) AS hasta,
           f.numero, CONVERT(varchar, f.fecha_emision, 23) AS fecha_emision, f.monto, f.ordenes, f.archivos,
           f.usuario_nombre, CONVERT(varchar(16), f.creada_en, 120) AS creada_en
    FROM caja_facturas f
    JOIN tiendas t ON t.id = f.id_tienda
    WHERE f.anulada_en IS NULL ${filtro}
  `);
  const facturas = r.recordset.map(f => ({ ...f, monto: aCentimos(f.monto), archivos_esperados: f.archivos, archivos: [] }));
  if (facturas.length) {
    const ar = await pool.request().query(`
      SELECT CAST(a.id AS varchar(20)) AS id, CAST(a.id_factura AS varchar(20)) AS id_factura, a.url, a.tipo
      FROM caja_facturas_archivos a
      WHERE a.url <> '' AND a.id_factura IN (${facturas.map(f => parseInt(f.id, 10)).join(',')})
      ORDER BY a.id  -- a.id (BIGINT), no el alias id (texto: "100" quedaría antes que "99")
    `);
    const porId = new Map(facturas.map(f => [f.id, f]));
    for (const a of ar.recordset) {
      const f = porId.get(a.id_factura);
      if (f) f.archivos.push({ id: a.id, url: a.url, tipo: a.tipo });
    }
  }
  return facturas;
}

/* Las semanas (tienda × semana) de un período: toda semana que toca el
   período, entera de lunes a domingo. Sale si tiene delivery o factura. */
async function semanasFacturas(pool, { desde, hasta, idTienda } = {}) {
  const hoy = hoyLima();
  const d = desde ? lunesDe(desde) : null;
  const h = hasta ? domingoDe(hasta) : null;
  const ordenes = await ordenesFacturables(pool, { desde: d, hasta: h, idTienda });
  const facturas = await facturasVigentes(pool, { desde: d, hasta: h ? lunesDe(h) : null, idTienda });

  const filas = new Map();   /* 'idTienda|lunes' → fila */
  const fila = (id, tienda, lunes) => {
    const k = `${id}|${lunes}`;
    if (!filas.has(k)) {
      filas.set(k, { id_tienda: id, tienda, desde: lunes, hasta: sumarDias(lunes, 6),
        ordenes: 0, prepagos: 0, monto: 0, factura: null });
    }
    return filas.get(k);
  };
  for (const o of ordenes) {
    const f = fila(o.id_tienda, o.tienda, o.semana);
    f.ordenes++;
    f.monto += o.delivery;
    if (o.es_prepago) f.prepagos++;
  }
  for (const fa of facturas) {
    /* Una tienda a la que le sacaron la factura no sale en la pestaña */
    if (!fa.tienda_factura) continue;
    fila(fa.id_tienda, fa.tienda, fa.desde).factura = fa;
  }

  const lista = [];
  for (const f of filas.values()) {
    if (!f.factura && f.monto === 0) continue;
    f.cerrada = semanaCerrada(f.desde, hoy);
    f.estado = f.factura ? 'facturada' : (f.cerrada ? 'pendiente' : 'en_curso');
    /* Diferencia con lo facturado (> 0: hoy es más que lo facturado) */
    f.cambio = f.factura ? f.monto - f.factura.monto : 0;
    lista.push(f);
  }
  lista.sort((a, b) => (a.desde < b.desde ? 1 : a.desde > b.desde ? -1 : a.tienda.localeCompare(b.tienda)));
  return { desde: d, hasta: h, hoy, semanas: lista };
}

/* Para responder: céntimos → soles */
function semanaParaPantalla(f) {
  return {
    ...f,
    monto: aSoles(f.monto),
    cambio: aSoles(f.cambio),
    factura: f.factura ? {
      id: f.factura.id, numero: f.factura.numero, fecha_emision: f.factura.fecha_emision,
      monto: aSoles(f.factura.monto), ordenes: f.factura.ordenes,
      archivos: f.factura.archivos, archivos_esperados: f.factura.archivos_esperados,
      usuario_nombre: f.factura.usuario_nombre, creada_en: f.factura.creada_en,
    } : null,
  };
}

/* ════════════════════════════════════════════════════════════
   AVISO "el monto cambió después de facturar" (caja_avisos,
   tipo 'factura_cambio', para 'admins'). Uno abierto por tienda y
   semana (fecha_dia = el lunes); monto = hoy − facturado. Se actualiza
   si cambia otra vez, se cierra solo si vuelve a dar lo facturado o se
   deshace la factura, y el admin lo cierra con "Entendido". Si un admin
   ya lo cerró con esa misma diferencia, no se vuelve a avisar.
   ════════════════════════════════════════════════════════════ */
function textoCambio(tienda, f, hoyMonto) {
  return `Factura ${f.numero} de ${tienda} (semana del ${ddmm(f.desde)} al ${ddmm(f.hasta)}): ` +
    `el monto cambió después de facturar. Facturado ${soles(f.monto)}, hoy ${soles(hoyMonto)}`;
}

async function revisarFacturasTienda(pool, idTienda) {
  const facturas = await facturasVigentes(pool, { idTienda });
  const r = await pool.request().input('id', sql.Int, idTienda).query(`
    SELECT id, CAST(id_factura AS varchar(20)) AS id_factura, CONVERT(varchar, fecha_dia, 23) AS fecha,
           monto, revisada_en, id_usuario_revisa
    FROM caja_avisos
    WHERE tipo = 'factura_cambio' AND id_tienda = @id
    ORDER BY id DESC
  `);
  const ultimo = new Map();   /* id_factura → el aviso más nuevo */
  const abiertos = [];
  for (const a of r.recordset) {
    if (!ultimo.has(a.id_factura)) ultimo.set(a.id_factura, a);
    if (!a.revisada_en) abiertos.push(a);
  }
  const ahora = ahoraLima();
  const cerrar = id => pool.request().input('id', sql.BigInt, id).input('ahora', sql.VarChar(19), ahora)
    .query(`UPDATE caja_avisos SET revisada_en = CONVERT(datetime2(0), @ahora, 120) WHERE id = @id AND revisada_en IS NULL`);

  /* Los abiertos de facturas que ya no están vigentes (se deshicieron) */
  const vigentes = new Set(facturas.map(f => f.id));
  for (const a of abiertos) if (!vigentes.has(a.id_factura)) await cerrar(a.id);
  if (!facturas.length) return;

  const desde = facturas.reduce((m, f) => (f.desde < m ? f.desde : m), facturas[0].desde);
  const hasta = facturas.reduce((m, f) => (f.hasta > m ? f.hasta : m), facturas[0].hasta);
  const ordenes = await ordenesFacturables(pool, { desde, hasta, idTienda, soloConFactura: false });
  const montoSemana = new Map();
  for (const o of ordenes) montoSemana.set(o.semana, (montoSemana.get(o.semana) || 0) + o.delivery);

  for (const f of facturas) {
    const hoyMonto = montoSemana.get(f.desde) || 0;
    const dif = hoyMonto - f.monto;
    const a = ultimo.get(f.id);
    if (!dif) {
      if (a && !a.revisada_en) await cerrar(a.id);
      continue;
    }
    const detalle = textoCambio(f.tienda, f, hoyMonto);
    if (a && !a.revisada_en) {
      if (aCentimos(a.monto) !== dif) {
        await pool.request().input('id', sql.BigInt, a.id).input('monto', sql.Decimal(10, 2), aSoles(dif))
          .input('detalle', sql.NVarChar(300), detalle.slice(0, 300)).input('ahora', sql.VarChar(19), ahora)
          .query(`UPDATE caja_avisos SET monto = @monto, detalle = @detalle, creada_en = CONVERT(datetime2(0), @ahora, 120)
                  WHERE id = @id AND revisada_en IS NULL`);
      }
      continue;
    }
    /* Un admin ya lo cerró ("Entendido") con esta misma diferencia. Si se
       cerró solo (volvió a dar lo facturado), un cambio nuevo sí avisa. */
    if (a && a.id_usuario_revisa && aCentimos(a.monto) === dif) continue;
    try {
      await pool.request()
        .input('id_tienda', sql.Int, idTienda).input('fecha', sql.Date, f.desde)
        .input('id_factura', sql.BigInt, parseInt(f.id, 10)).input('monto', sql.Decimal(10, 2), aSoles(dif))
        .input('autor', sql.NVarChar(100), f.tienda.slice(0, 100)).input('detalle', sql.NVarChar(300), detalle.slice(0, 300))
        .input('ahora', sql.VarChar(19), ahora)
        .query(`
          INSERT INTO caja_avisos (tipo, para, lado, id_tienda, fecha_dia, id_factura, monto, autor, detalle, creada_en)
          VALUES ('factura_cambio', 'admins', 'tienda', @id_tienda, @fecha, @id_factura, @monto, @autor, @detalle,
                  CONVERT(datetime2(0), @ahora, 120))
        `);
    } catch (err) {
      /* Otra revisión al mismo tiempo ya lo creó (índice único) */
      if (err.number !== 2601 && err.number !== 2627) throw err;
    }
  }
}

/* Después de cambiar una orden: revisa las facturas de cada tienda
   afectada. Nunca hace fallar lo que lo llamó (solo log). */
async function revisarFacturasCaja(pool, idsTienda) {
  for (const id of new Set((idsTienda || []).map(x => parseInt(x, 10)).filter(Boolean))) {
    try { await revisarFacturasTienda(pool, id); }
    catch (err) { console.error(`revisarFacturasCaja(${id}):`, err.message); }
  }
}

module.exports = {
  esFecha, sumarDias, lunesDe, domingoDe, hoyLima, semanaCerrada,
  ordenesFacturables, facturasVigentes, semanasFacturas, semanaParaPantalla,
  revisarFacturasTienda, revisarFacturasCaja,
};
