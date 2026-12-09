/* ============================================================
   caja-revision.js — Autogestión de la Caja (D-041):
   pagos EN REVISIÓN, AJUSTES por día y los avisos de la Caja.
   Tablas de velox_agregar_caja_autogestion.sql.

   · La tienda / el moto paga lo que le debe a Velox desde su Caja: la
     liquidación nace "pendiente" y sus días quedan RESERVADOS en
     caja_liquidaciones_dias (índice único: un solo pago en revisión por
     lado, dueño y día). caja_pagos_tiendas / _motorizados NO se tocan
     hasta que un admin u operador lo aprueba: así nada de lo que lee
     "pagado" (Caja real, Mi cuenta, Gestión, el cuadre) ve un pago a
     medias. Un pago de UNA orden en revisión es caja_pagos_ordenes con
     estado 'pendiente' (caja-motor.js: pago_orden_revision).
   · AJUSTE de un día cerrado (pagado con su día, o todas sus órdenes
     pagadas solas) = lo que dan HOY sus órdenes − lo que se guardó (el
     día + cada orden pagada sola) − los ajustes ya aprobados. > 0 la
     tienda / el moto le debe a Velox; < 0 Velox le debe. Lo pagado no
     cambia: la diferencia se paga aparte, como un "pago de ajuste" del
     día (liquidación tipo 'ajuste'). Es el "Difiere" de antes, con
     monto y forma de pagarlo.
   · Un día en revisión no tiene ajuste (al revisarlo se resuelve) y no
     se paga por ningún otro camino hasta que se apruebe o rechace.

   Todo en céntimos (enteros), como caja-motor.js.
   ============================================================ */
const { sql } = require('./db');
const { ordenesCaja, aCentimos, aSoles } = require('./caja-motor');
const { ahoraLima } = require('./avisos');

/* Por lado: de dónde salen las órdenes y dónde se guarda lo pagado */
const LADO_REV = {
  tienda: {
    ordenes: (pool, id) => ordenesCaja(pool, { idTienda: id }),
    saldo: o => o.calc.saldo_tienda,
    pagoOrden: o => o.pago_orden,
    revOrden: o => o.pago_orden_revision,
    diaPagado: o => o.dia_pagado,
    tablaPagos: 'caja_pagos_tiendas', colDia: 'fecha_ciclo',
    colsSaldo: ['monto_cobrar', 'monto_devolver'],
    tablaLiq: 'caja_liquidaciones_tiendas', tablaFotosLiq: 'caja_liquidaciones_tiendas_fotos',
    colDuenio: 'id_tienda', tablaDuenio: 'tiendas',
  },
  moto: {
    ordenes: async (pool, id) => (await ordenesCaja(pool, { idMotorizado: id })).filter(o => o.id_motorizado),
    saldo: o => o.calc.saldo_moto,
    pagoOrden: o => o.pago_orden_moto,
    revOrden: o => o.pago_orden_moto_revision,
    diaPagado: o => o.dia_pagado_moto,
    tablaPagos: 'caja_pagos_motorizados', colDia: 'fecha_dia',
    colsSaldo: ['monto_cobrado', 'monto_a_pagar'],
    tablaLiq: 'caja_liquidaciones_motorizados', tablaFotosLiq: 'caja_liquidaciones_motorizados_fotos',
    colDuenio: 'id_motorizado', tablaDuenio: 'motorizados',
  },
};

/* El rol dueño de cada lado (la tienda paga su lado, el moto el suyo) */
const ROL_DE_LADO = { tienda: 'tienda', moto: 'motorizado' };
const LADO_DE_ROL = { tienda: 'tienda', motorizado: 'moto' };

function ddmm(f) { return f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : ''; }
function rangoTexto(desde, hasta) {
  if (!desde) return '';
  return desde === hasta || !hasta ? `del ${ddmm(desde)}` : `del ${ddmm(desde)} al ${ddmm(hasta)}`;
}
function soles(c) { return 'S/ ' + aSoles(Math.abs(c)).toFixed(2); }

/* Las filas de caja_liquidaciones_dias de un dueño, con su liquidación.
   Devuelve por día: la que está en revisión, el último rechazo y la
   suma de los ajustes aprobados y vigentes. */
/* id = null: de todos los dueños del lado; la clave es 'idDueño|fecha' */
async function liquidacionesDiasDe(pool, lado, id) {
  const cfg = LADO_REV[lado];
  const r = await pool.request().input('lado', sql.NVarChar, lado).input('id', sql.Int, id).query(`
    SELECT d.id, d.${cfg.colDuenio} AS duenio, CONVERT(varchar, d.fecha_dia, 23) AS fecha, d.tipo, d.estado, d.saldo, d.vigente,
           CAST(d.id_liquidacion AS varchar(20)) AS id_liquidacion,
           CONVERT(varchar(16), l.creado_en, 120) AS subido_en, l.usuario_nombre, l.origen,
           l.motivo_rechazo, l.revisada_por, CONVERT(varchar(16), l.revisada_en, 120) AS revisada_en,
           l.fotos_declaradas,
           (SELECT COUNT(*) FROM ${cfg.tablaFotosLiq} f WHERE f.id_liquidacion = l.id AND f.url <> '') AS fotos_subidas,
           (SELECT STRING_AGG(f.url, '|') WITHIN GROUP (ORDER BY f.id) FROM ${cfg.tablaFotosLiq} f
            WHERE f.id_liquidacion = l.id AND f.url <> '') AS fotos_urls
    FROM caja_liquidaciones_dias d
    JOIN ${cfg.tablaLiq} l ON l.id = d.id_liquidacion
    WHERE d.lado = @lado AND (@id IS NULL OR d.${cfg.colDuenio} = @id)
    ORDER BY d.id
  `);
  const m = new Map();
  const de = f => {
    if (!m.has(f)) m.set(f, { revision: null, rechazo: null, ajustes: 0, ajustes_aprobados: 0 });
    return m.get(f);
  };
  for (const d of r.recordset) {
    const x = de(id == null ? `${d.duenio}|${d.fecha}` : d.fecha);
    const saldo = aCentimos(d.saldo);
    if (d.estado === 'pendiente') {
      x.revision = {
        id_liquidacion: d.id_liquidacion, tipo: d.tipo, saldo, subido_en: d.subido_en,
        usuario: d.usuario_nombre || '', origen: d.origen,
        fotos: d.fotos_urls ? String(d.fotos_urls).split('|') : [],
        fotos_pendientes: Math.max(0, (d.fotos_declaradas || 0) - d.fotos_subidas),
      };
    } else if (d.estado === 'rechazada') {
      x.rechazo = {
        id_liquidacion: d.id_liquidacion, tipo: d.tipo, saldo, motivo: d.motivo_rechazo || '',
        revisada_por: d.revisada_por || '', revisada_en: d.revisada_en, subido_en: d.subido_en,
      };
    } else if (d.tipo === 'ajuste' && d.vigente) {
      x.ajustes += saldo;
      x.ajustes_aprobados++;
      x.rechazo = null;    /* lo último que pasó ese día ya no es el rechazo */
    } else if (d.tipo === 'dias' && d.vigente) {
      x.rechazo = null;
    }
  }
  return m;
}

/* Los días pagados (con su día) de un dueño: Map fecha → saldo guardado
   (id = null: de todos, con clave 'idDueño|fecha') */
async function diasGuardados(pool, lado, id) {
  const cfg = LADO_REV[lado];
  const [c1, c2] = cfg.colsSaldo;
  const r = await pool.request().input('id', sql.Int, id).query(`
    SELECT ${cfg.colDuenio} AS duenio, CONVERT(varchar, ${cfg.colDia}, 23) AS fecha, ${c1} AS s1, ${c2} AS s2
    FROM ${cfg.tablaPagos} WHERE (@id IS NULL OR ${cfg.colDuenio} = @id) AND pagado = 1
  `);
  return new Map(r.recordset.map(d => [id == null ? `${d.duenio}|${d.fecha}` : d.fecha, aCentimos(d.s1) - aCentimos(d.s2)]));
}

/* El estado de revisión y el ajuste de CADA día de un dueño (todas las
   fechas). ordenes = las de ordenesCaja de ese dueño (si ya se tienen,
   se pasan para no leerlas dos veces). Map fecha → {
     vivo, guardado_dia (null = el día no se pagó con su día),
     guardado_ordenes, ordenes_pagadas, pendientes,
     revision (el pago del día en revisión o null), rechazo,
     ordenes_en_revision, monto_ordenes_en_revision,
     ajustes (aprobados), ajuste }  — montos en céntimos. */
async function estadoDias(pool, lado, id, ordenes) {
  const cfg = LADO_REV[lado];
  const [lista, guardados, liqDias] = await Promise.all([
    ordenes ? Promise.resolve(ordenes) : cfg.ordenes(pool, id),
    diasGuardados(pool, lado, id),
    liquidacionesDiasDe(pool, lado, id),
  ]);
  return armarEstadoDias(cfg, lista, guardados, liqDias, o => o.fecha);
}

/* Lo mismo para TODOS los dueños de un lado de una vez (la lista de
   Caja → Tiendas / → Motorizados): Map 'idDueño|fecha' → { … }. Solo
   los días de las órdenes que se pasan (las del período) y los días
   guardados / en revisión del período (desde / hasta, '' = todos). */
async function estadoDiasTodos(pool, lado, ordenes, { desde = '', hasta = '' } = {}) {
  const cfg = LADO_REV[lado];
  const [guardados, liqDias] = await Promise.all([diasGuardados(pool, lado, null), liquidacionesDiasDe(pool, lado, null)]);
  const enPeriodo = k => { const f = k.slice(k.indexOf('|') + 1); return (!desde || f >= desde) && (!hasta || f <= hasta); };
  const filtrar = m => new Map([...m].filter(([k]) => enPeriodo(k)));
  const idDe = o => (lado === 'moto' ? o.id_motorizado : o.id_tienda);
  return armarEstadoDias(cfg, ordenes.filter(o => idDe(o)), filtrar(guardados), filtrar(liqDias), o => `${idDe(o)}|${o.fecha}`);
}

function armarEstadoDias(cfg, lista, guardados, liqDias, clave) {
  const m = new Map();
  const de = f => {
    if (!m.has(f)) {
      m.set(f, { vivo: 0, guardado_dia: null, guardado_ordenes: 0, ordenes_pagadas: 0, pendientes: 0, pendiente_abs: 0,
                 revision: null, rechazo: null, ordenes_en_revision: 0, monto_ordenes_en_revision: 0,
                 ajustes: 0, ajustes_aprobados: 0, ajuste: 0 });
    }
    return m.get(f);
  };
  for (const o of lista) {
    const d = de(clave(o));
    d.vivo += cfg.saldo(o);
    const po = cfg.pagoOrden(o);
    if (po) { d.guardado_ordenes += po.saldo; d.ordenes_pagadas++; }
    else if (!cfg.diaPagado(o)) { d.pendientes++; d.pendiente_abs += Math.abs(cfg.saldo(o)); }
    const rev = cfg.revOrden(o);
    if (rev) { d.ordenes_en_revision++; d.monto_ordenes_en_revision += rev.saldo; }
  }
  for (const [f, s] of guardados) de(f).guardado_dia = s;
  for (const [f, x] of liqDias) {
    const d = de(f);
    d.revision = x.revision; d.rechazo = x.rechazo;
    d.ajustes = x.ajustes; d.ajustes_aprobados = x.ajustes_aprobados;
  }
  for (const d of m.values()) {
    /* Cerrado = pagado con su día, o sin nada pendiente y con al menos
       una orden pagada sola. En revisión: sin ajuste hasta revisarlo. */
    const cerrado = d.guardado_dia !== null || (d.pendientes === 0 && d.ordenes_pagadas > 0);
    if (cerrado && !d.revision && !d.ordenes_en_revision) {
      d.ajuste = d.vivo - (d.guardado_dia || 0) - d.guardado_ordenes - d.ajustes;
    }
  }
  return m;
}

/* En qué pestaña va un día de la Caja (9/12) y si es "SÍ · sin saldo".
   e = lo de estadoDias de ese día; enProceso = cuántas órdenes en proceso
   tiene (las que traban el día).
   · sin_saldo: le quedan órdenes sin pagar pero TODAS con saldo 0 (nada
     que cobrar ni devolver), sin órdenes en proceso (todavía puede
     cambiar) y sin nada en revisión. No se paga: cuenta como pagado.
   · en_pendientes: un pago en revisión (del día o de una orden), un
     AJUSTE, u órdenes sin pagar que no son "sin saldo" (incluye el día
     trabado por órdenes en proceso).
   · en_pagados: el día está cerrado (pagado con su día, o todas sus
     órdenes pagadas solas) o es sin saldo. Un día pagado con AJUSTE va
     en las dos (está en SÍ y tiene algo por pagar). */
function claseDia(e, enProceso) {
  e = e || {};
  const pendientes = e.pendientes || 0;
  const sinSaldo = pendientes > 0 && (e.pendiente_abs || 0) === 0 && !enProceso
    && !e.revision && !e.ordenes_en_revision;
  const cerrado = (e.guardado_dia !== null && e.guardado_dia !== undefined) || (pendientes === 0 && (e.ordenes_pagadas || 0) > 0);
  const enPendientes = !!e.revision || (e.ordenes_en_revision || 0) > 0 || (e.ajuste || 0) !== 0
    || (pendientes > 0 && !sinSaldo);
  return { en_pendientes: enPendientes, en_pagados: cerrado || sinSaldo, sin_saldo: sinSaldo };
}

/* Para la pantalla (soles) */
function revisionParaPantalla(rev) {
  if (!rev) return null;
  return {
    id_liquidacion: rev.id_liquidacion, tipo: rev.tipo, monto: aSoles(rev.saldo),
    subido_en: rev.subido_en, usuario: rev.usuario, fotos: rev.fotos || [], fotos_pendientes: rev.fotos_pendientes,
  };
}
function rechazoParaPantalla(r) {
  if (!r) return null;
  return {
    tipo: r.tipo, monto: aSoles(r.saldo), motivo: r.motivo,
    revisada_por: r.revisada_por, revisada_en: r.revisada_en, subido_en: r.subido_en,
  };
}

/* ── Para las pantallas de la tienda y del moto (D-041, parte 4): Mi
   cuenta, Gestión / Motorizado, los reportes en imagen y el WhatsApp ──
   revisionCajaDe(pool, lado, id) lee UNA vez las órdenes del dueño y el
   estado de sus días, y devuelve:
   · dia(fecha) → { revision: { tipo, monto, subido_en } | null (el pago
     del día o de su ajuste en revisión), ajuste (soles, > 0 le debe a
     Velox, < 0 Velox le debe), ordenes_en_revision, monto_ordenes_en_revision }
   · orden(id)  → { pago_revision: { saldo, subido_en } | null,
                    pago_rechazo: { motivo, en } | null } (su lado) */
const DIA_VACIO = { revision: null, ajuste: 0, ordenes_en_revision: 0, monto_ordenes_en_revision: 0 };
async function revisionCajaDe(pool, lado, id) {
  const cfg = LADO_REV[lado];
  const ordenes = await cfg.ordenes(pool, id);
  const estado = await estadoDias(pool, lado, id, ordenes);
  const porId = new Map(ordenes.map(o => [Number(o.id), o]));
  return {
    dia(fecha) {
      const e = estado.get(fecha);
      if (!e) return DIA_VACIO;
      return {
        revision: e.revision ? { tipo: e.revision.tipo, monto: aSoles(e.revision.saldo), subido_en: e.revision.subido_en } : null,
        ajuste: aSoles(e.ajuste || 0),
        ordenes_en_revision: e.ordenes_en_revision,
        monto_ordenes_en_revision: aSoles(e.monto_ordenes_en_revision),
      };
    },
    orden(idOrden) {
      const o = porId.get(Number(idOrden));
      if (!o) return { pago_revision: null, pago_rechazo: null };
      const rev = cfg.revOrden(o);
      const rech = lado === 'moto' ? o.pago_orden_moto_rechazo : o.pago_orden_rechazo;
      return {
        pago_revision: rev ? { saldo: aSoles(rev.saldo), subido_en: rev.creado_en } : null,
        pago_rechazo: (rech && !rev) ? { motivo: rech.motivo, en: rech.en } : null,
      };
    },
  };
}

/* ════════════════════════════════════════════════════════════
   AVISOS DE LA CAJA (tabla caja_avisos)
   para = 'gestores' (los ven admin y operador) o 'duenio' (la tienda /
   el moto de ese lado y ese id). Tipos:
   · pago_en_revision (gestores): se cierra al aprobar o rechazar.
   · pago_aprobado / pago_rechazado (dueño): los cierra él ("Entendido").
   · ajuste (gestores siempre; dueño solo si tiene que pagarlo): uno
     abierto por día; se actualiza si cambia el monto y se cierra solo
     cuando el ajuste vuelve a 0 o entra en revisión.
   ════════════════════════════════════════════════════════════ */
async function crearAviso(conn, a) {
  const req = (conn instanceof sql.Transaction ? new sql.Request(conn) : conn.request())
    .input('tipo', sql.NVarChar, a.tipo)
    .input('para', sql.NVarChar, a.para)
    .input('lado', sql.NVarChar, a.lado)
    .input('id_tienda', sql.Int, a.lado === 'tienda' ? a.id : null)
    .input('id_moto', sql.Int, a.lado === 'moto' ? a.id : null)
    .input('fecha', sql.Date, a.fecha || null)
    .input('id_liq', sql.BigInt, a.id_liquidacion || null)
    .input('id_po', sql.BigInt, a.id_pago_orden || null)
    .input('monto', sql.Decimal(10, 2), a.monto === undefined || a.monto === null ? null : aSoles(a.monto))
    .input('autor', sql.NVarChar(100), (a.autor || '').slice(0, 100) || null)
    .input('detalle', sql.NVarChar(300), (a.detalle || '').slice(0, 300) || null)
    .input('ahora', sql.VarChar(19), ahoraLima());
  await req.query(`
    INSERT INTO caja_avisos (tipo, para, lado, id_tienda, id_motorizado, fecha_dia, id_liquidacion, id_pago_orden,
                             monto, autor, detalle, creada_en)
    VALUES (@tipo, @para, @lado, @id_tienda, @id_moto, @fecha, @id_liq, @id_po, @monto, @autor, @detalle,
            CONVERT(datetime2(0), @ahora, 120))
  `);
}

/* Cierra los avisos "en revisión" de una liquidación o de un pago de orden */
async function cerrarAvisosRevision(conn, { id_liquidacion, id_pago_orden, lado }, idUsuario) {
  const req = (conn instanceof sql.Transaction ? new sql.Request(conn) : conn.request())
    .input('lado', sql.NVarChar, lado)
    .input('id_liq', sql.BigInt, id_liquidacion || null)
    .input('id_po', sql.BigInt, id_pago_orden || null)
    .input('id_usuario', sql.Int, idUsuario || null)
    .input('ahora', sql.VarChar(19), ahoraLima());
  await req.query(`
    UPDATE caja_avisos SET revisada_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_revisa = @id_usuario
    WHERE tipo = 'pago_en_revision' AND revisada_en IS NULL AND lado = @lado
      AND ((@id_liq IS NOT NULL AND id_liquidacion = @id_liq) OR (@id_po IS NOT NULL AND id_pago_orden = @id_po))
  `);
}

function textoAjuste(lado, para, nombre, fecha, ajuste) {
  if (para === 'duenio') {
    return ajuste > 0
      ? `Ajuste del ${ddmm(fecha)}: tenés que pagarle a Velox ${soles(ajuste)}`
      : `Ajuste del ${ddmm(fecha)}: Velox te debe ${soles(ajuste)}`;
  }
  const quien = lado === 'moto' ? 'el moto' : 'la tienda';
  return ajuste > 0
    ? `Ajuste del ${ddmm(fecha)} de ${nombre}: ${quien} nos debe ${soles(ajuste)}`
    : `Ajuste del ${ddmm(fecha)} de ${nombre}: le debemos ${soles(ajuste)}`;
}

/* Vuelve a mirar los ajustes de un dueño y deja sus avisos al día */
async function revisarAjustesDe(pool, lado, id) {
  const cfg = LADO_REV[lado];
  const nombreQ = await pool.request().input('id', sql.Int, id)
    .query(`SELECT nombre FROM ${cfg.tablaDuenio} WHERE id = @id`);
  if (!nombreQ.recordset.length) return;
  const nombre = nombreQ.recordset[0].nombre;
  const estado = await estadoDias(pool, lado, id);

  /* Lo que tiene que haber: (para|fecha) → ajuste */
  const deseado = new Map();
  for (const [fecha, d] of estado) {
    if (!d.ajuste) continue;
    deseado.set(`gestores|${fecha}`, d.ajuste);
    if (d.ajuste > 0) deseado.set(`duenio|${fecha}`, d.ajuste);
  }

  const r = await pool.request().input('lado', sql.NVarChar, lado).input('id', sql.Int, id).query(`
    SELECT id, para, CONVERT(varchar, fecha_dia, 23) AS fecha, monto, revisada_en
    FROM caja_avisos
    WHERE tipo = 'ajuste' AND lado = @lado AND ${cfg.colDuenio} = @id
    ORDER BY id DESC
  `);
  const ultimo = new Map();      /* (para|fecha) → el aviso más nuevo */
  for (const a of r.recordset) {
    const k = `${a.para}|${a.fecha}`;
    if (!ultimo.has(k)) ultimo.set(k, a);
  }
  const ahora = ahoraLima();
  for (const [k, a] of ultimo) {
    if (a.revisada_en || deseado.has(k)) continue;
    await pool.request().input('id', sql.BigInt, a.id).input('ahora', sql.VarChar(19), ahora)
      .query(`UPDATE caja_avisos SET revisada_en = CONVERT(datetime2(0), @ahora, 120) WHERE id = @id AND revisada_en IS NULL`);
  }
  for (const [k, ajuste] of deseado) {
    const [para, fecha] = k.split('|');
    const a = ultimo.get(k);
    const detalle = textoAjuste(lado, para, nombre, fecha, ajuste);
    if (a && !a.revisada_en) {
      if (aCentimos(a.monto) !== ajuste) {
        await pool.request().input('id', sql.BigInt, a.id)
          .input('monto', sql.Decimal(10, 2), aSoles(ajuste)).input('detalle', sql.NVarChar(300), detalle)
          .input('ahora', sql.VarChar(19), ahora)
          .query(`UPDATE caja_avisos SET monto = @monto, detalle = @detalle, creada_en = CONVERT(datetime2(0), @ahora, 120)
                  WHERE id = @id AND revisada_en IS NULL`);
      }
      continue;
    }
    /* Ya lo vieron con este mismo monto: no se vuelve a avisar */
    if (a && aCentimos(a.monto) === ajuste) continue;
    try {
      await crearAviso(pool, { tipo: 'ajuste', para, lado, id, fecha, monto: ajuste, detalle, autor: nombre });
    } catch (err) {
      /* Otra revisión al mismo tiempo ya lo creó (índice único) */
      if (err.number !== 2601 && err.number !== 2627) throw err;
    }
  }
}

/* Después de cambiar una orden o un pago: revisa los ajustes de cada
   dueño afectado. Nunca hace fallar lo que lo llamó (solo log). */
async function revisarAjustesCaja(pool, duenios) {
  const vistos = new Set();
  for (const { lado, id } of duenios || []) {
    const n = parseInt(id, 10);
    if (!n || !LADO_REV[lado] || vistos.has(`${lado}|${n}`)) continue;
    vistos.add(`${lado}|${n}`);
    try { await revisarAjustesDe(pool, lado, n); }
    catch (err) { console.error(`revisarAjustesCaja(${lado} ${n}):`, err.message); }
  }
}

/* La tienda y el moto de una orden (para revisar sus ajustes antes y
   después de un cambio) */
async function dueniosDeOrden(pool, idOrden) {
  const r = await pool.request().input('id', sql.BigInt, idOrden)
    .query('SELECT id_tienda, id_motorizado FROM ordenes WHERE id = @id');
  const o = r.recordset[0];
  if (!o) return [];
  const l = [{ lado: 'tienda', id: o.id_tienda }];
  if (o.id_motorizado) l.push({ lado: 'moto', id: o.id_motorizado });
  return l;
}

/* Middleware para las rutas de órdenes que pueden mover plata de un día
   ya pagado: lee la tienda y el moto ANTES y, si la respuesta salió bien,
   revisa los ajustes de los de antes y los de después. */
/* caja-facturas.js no requiere este archivo: no hay ciclo */
const { revisarFacturasCaja } = require('./caja-facturas');

function revisarCajaTrasOrden(getPool) {
  return (req, res, next) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return next();
    getPool()
      .then(pool => dueniosDeOrden(pool, id).then(antes => {
        res.on('finish', () => {
          if (res.statusCode >= 400) return;
          dueniosDeOrden(pool, id)
            .then(async despues => {
              const todos = [...antes, ...despues];
              await revisarAjustesCaja(pool, todos);
              /* Facturas: "el monto cambió después de facturar" (aviso a los admins) */
              await revisarFacturasCaja(pool, todos.filter(d => d.lado === 'tienda').map(d => d.id));
            })
            .catch(err => console.error('revisarCajaTrasOrden:', err.message));
        });
      }))
      .catch(err => console.error('revisarCajaTrasOrden (antes):', err.message))
      .finally(() => next());
  };
}

module.exports = {
  LADO_REV, ROL_DE_LADO, LADO_DE_ROL, ddmm, rangoTexto, soles,
  estadoDias, estadoDiasTodos, claseDia, revisionParaPantalla, rechazoParaPantalla, revisionCajaDe,
  crearAviso, cerrarAvisosRevision, revisarAjustesCaja, dueniosDeOrden, revisarCajaTrasOrden,
};
