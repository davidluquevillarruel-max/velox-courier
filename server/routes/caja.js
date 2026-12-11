/* ============================================================
   routes/caja.js
   Protegido: el módulo de caja es para gestores (admin / operador).
   La tienda y el motorizado entran solo a SU Caja (autogestión, D-041:
   ver, y pagar lo que le deben a Velox, que queda EN REVISIÓN) y el
   moto a SU día de "Gestión / Motorizado" (ver soloGestoresOMotoPropio).

   El "día" de la caja es la FECHA DE REPARTO (ordenes.fecha_reparto,
   ver velox_agregar_fecha_reparto.sql), no la de creación: entrega
   del día = cobro del día. En las respuestas, "fecha" es ese día; las
   marcas de pagado (caja_pagos_tiendas.fecha_ciclo /
   caja_pagos_motorizados.fecha_dia) también lo son.
   ============================================================ */
const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');
const { requireAuth, requireRol } = require('../middleware/auth');
const {
  r2Habilitado, generarUrlSubidaPagoTienda, esUrlDePagoTienda,
  generarUrlSubidaPagoMoto, esUrlDePagoMoto,
  generarUrlSubidaReporte, infoReporte,
} = require('../r2');
const { guardarFoto, rutaArchivo, existeFoto } = require('../almacenamiento-local');
const {
  aCentimos, aSoles, filtroFecha, ordenesCaja, ordenesPrepagadas, cuadreCaja,
  calcularOrdenCaja, ESTADO_ANULADO, ESTADOS_COBRABLES,
  SQL_PAGO_ORDEN_VIGENTE, SQL_COLS_PAGO_ORDEN, pagoOrdenParaPantalla,
} = require('../caja-motor');
const { ahoraLima } = require('../avisos');
/* La contraseña que confirma un pago de tienda: el mismo freno del login */
const { revisarPasswordConfirmacion } = require('../freno-login');
/* Autogestión: pagos en revisión, ajustes por día y avisos de la Caja */
const {
  LADO_DE_ROL, ddmm: ddmmRev, rangoTexto, soles: solesTexto,
  estadoDias, estadoDiasTodos, claseDia, revisionParaPantalla, rechazoParaPantalla, revisionCajaDe,
  crearAviso, cerrarAvisosRevision, revisarAjustesCaja, dueniosDeOrden,
} = require('../caja-revision');

/* Caja maneja dinero: admin y operador. La tienda y el motorizado
   entran SOLO a las rutas de su propia Caja (autogestión, D-041) y el
   moto además a su día / reporte de Gestión. Lista blanca por rol: una
   ruta nueva queda cerrada para ellos salvo que se sume acá a
   propósito. Con :id en la ruta, tiene que ser el SUYO (el del token);
   las rutas sin :id del dueño (pagar, pagar una orden, fotos de una
   liquidación) lo vuelven a revisar adentro con el del token. */
const RUTAS_DUENIO = {
  motorizado: [
    { m: 'GET',  re: /^\/motorizados\/(\d+)\/(dias|reporte|por-dia|detalle)$/ },
    { m: 'POST', re: /^\/motorizados\/(pagar|ajuste\/pagar)$/ },
    { m: 'POST', re: /^\/motorizados\/liquidaciones\/\d+\/(evidencia\/presigned|foto\/registrar|foto\/local)$/ },
    { m: 'GET',  re: /^\/motorizados\/liquidaciones\/\d+\/foto\/\d+$/ },
    { m: 'POST', re: /^\/ordenes\/\d+\/pagar$/ },
    { m: 'GET',  re: /^\/avisos$/ },
    { m: 'POST', re: /^\/avisos\/\d+\/visto$/ },
  ],
  tienda: [
    { m: 'GET',  re: /^\/tiendas\/(\d+)\/(por-dia|detalle)$/ },
    { m: 'POST', re: /^\/tiendas\/(pagar|ajuste\/pagar)$/ },
    { m: 'POST', re: /^\/tiendas\/liquidaciones\/\d+\/(evidencia\/presigned|foto\/registrar|foto\/local)$/ },
    { m: 'GET',  re: /^\/tiendas\/liquidaciones\/\d+\/foto\/\d+$/ },
    { m: 'POST', re: /^\/ordenes\/\d+\/pagar$/ },
    { m: 'GET',  re: /^\/avisos$/ },
    { m: 'POST', re: /^\/avisos\/\d+\/visto$/ },
  ],
};

/* El id de la tienda / el moto de la sesión (0 si el rol no es dueño) */
function idDuenioSesion(req) {
  const u = req.usuario;
  if (u.rol === 'tienda') return u.id_tienda || 0;
  if (u.rol === 'motorizado') return u.id_motorizado || 0;
  return 0;
}
const esDuenio = req => req.usuario.rol === 'tienda' || req.usuario.rol === 'motorizado';
const esGestor = req => req.usuario.rol === 'admin' || req.usuario.rol === 'operador';

function soloGestoresOMotoPropio(req, res, next) {
  if (esGestor(req)) return next();
  const reglas = RUTAS_DUENIO[req.usuario.rol];
  const propio = idDuenioSesion(req);
  if (reglas && propio) {
    for (const r of reglas) {
      if (r.m !== req.method) continue;
      const m = r.re.exec(req.path);
      if (!m) continue;
      /* La primera captura numérica de las de GET con :id es el dueño */
      if (r.m === 'GET' && /^\d+$/.test(m[1] || '') && parseInt(m[1], 10) !== propio) {
        return res.status(403).json({ error: req.usuario.rol === 'tienda'
          ? 'No puedes ver la Caja de otra tienda' : 'No puedes ver la gestión de otro motorizado' });
      }
      return next();
    }
  }
  return res.status(403).json({ error: 'Acceso denegado para este rol' });
}

/* El id del moto de la ruta: para el motorizado, SIEMPRE el del token
   (la regla de arriba ya frena otro id: esto es el doble seguro) */
function idMotoDeRuta(req) {
  if (req.usuario.rol === 'motorizado') return req.usuario.id_motorizado;
  return parseInt(req.params.id, 10);
}
/* Lo mismo para cualquier ruta de un dueño: la tienda / el moto usan
   SIEMPRE el suyo; un gestor, el que manda (valor) */
function idDuenioDe(req, valor) {
  if (esDuenio(req)) return idDuenioSesion(req);
  return parseInt(valor, 10) || 0;
}

/* El motorizado ve solo la fecha en que se liquidó su día: el monto
   guardado y el "difiere" son controles internos de Velox */
function liquidadoParaRol(req, liquidado) {
  if (!liquidado || req.usuario.rol !== 'motorizado') return liquidado;
  return { fecha_pago: liquidado.fecha_pago };
}

router.use(requireAuth);
router.use(soloGestoresOMotoPropio);

/* ════════════════════════════════════════════════════════════
   CAJA TIENDA
   La plata de cada orden la calcula server/caja-motor.js.
   "Pagado" sigue siendo por tienda y por día
   (caja_pagos_tiendas.fecha_ciclo = fecha de reparto).
   Pendiente = en vivo, con el motor. Día pagado = el saldo que se
   guardó al pagar (monto_cobrar − monto_devolver): no se recalcula.
   Si lo que da hoy no coincide, se avisa "Difiere de lo pagado".
   Delivery, retenido y el detalle por pedido van siempre en vivo,
   porque lo guardado es por día y solo tiene el saldo.
   ════════════════════════════════════════════════════════════ */

/* Fecha de hoy en Lima ('YYYY-MM-DD'), como hoyEnLima() de
   routes/ordenes.js: GETDATE() del servidor (UTC) daba el día
   siguiente después de las 19:00 de Lima. */
function hoyEnLima() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
}

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

/* Días pagados del período (de una tienda o de todas), con el saldo
   guardado en céntimos. Trae también los días que hoy ya no tienen
   órdenes cobrables: lo pagado no desaparece. */
async function diasPagadosTienda(pool, { desde, hasta, idTienda }) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta, 'cp.fecha_ciclo');
  let fTienda = '';
  if (idTienda) {
    request.input('id_tienda', sql.Int, idTienda);
    fTienda = 'AND cp.id_tienda = @id_tienda';
  }
  const r = await request.query(`
    SELECT cp.id_tienda, t.nombre AS tienda, t.ciclo_pago,
           CONVERT(varchar, cp.fecha_ciclo, 23) AS fecha,
           CONVERT(varchar, cp.fecha_pago, 23) AS fecha_pago,
           cp.monto_cobrar, cp.monto_devolver
    FROM caja_pagos_tiendas cp
    JOIN tiendas t ON t.id = cp.id_tienda
    WHERE cp.pagado = 1 ${fFecha} ${fTienda}
    ORDER BY cp.fecha_ciclo DESC
  `);
  return r.recordset.map(d => ({ ...d, saldo: aCentimos(d.monto_cobrar) - aCentimos(d.monto_devolver) }));
}

/* Lo que da hoy cada día pagado, para compararlo con lo guardado:
   Map 'idTienda|fecha' → céntimos */
function saldoVivoPorDia(ordenes) {
  const m = new Map();
  for (const o of ordenes) {
    if (!o.dia_pagado) continue;
    const k = `${o.id_tienda}|${o.fecha}`;
    m.set(k, (m.get(k) || 0) + o.calc.saldo_tienda);
  }
  return m;
}

/* Pendientes (ni su día liquidado ni pagada sola, por defecto) /
   pagados / todos. campo: de quién es el "pagado" (pagado_tienda o
   pagado_moto, ver ordenesCaja en caja-motor.js). */
function filtrarPorPago(ordenes, estado, campo = 'pagado_tienda') {
  if (estado === 'todos')   return ordenes;
  if (estado === 'pagados') return ordenes.filter(o => o[campo]);
  return ordenes.filter(o => !o[campo]);
}

/* Lo que suma una orden al saldo de la lista: pendiente → en vivo;
   pagada sola → lo que se guardó al pagarla; cubierta por su día → 0
   (ese saldo lo suma el día, con lo guardado). */
function saldoListaTienda(o) {
  if (o.pago_orden) return o.pago_orden.saldo;
  return o.dia_pagado ? 0 : o.calc.saldo_tienda;
}
function saldoListaMoto(o) {
  if (o.pago_orden_moto) return o.pago_orden_moto.saldo;
  return o.dia_pagado_moto ? 0 : o.calc.saldo_moto;
}

/* Cómo quedó pagada una orden, para el detalle (botón NO / SÍ):
   { forma: 'orden' | 'dia' | null, fecha_pago, usuario, foto_url,
     foto_pendiente, saldo_pagado, difiere } */
function pagoParaDetalle(o, lado) {
  const po = lado === 'moto' ? o.pago_orden_moto : o.pago_orden;
  if (po) {
    const vivo = lado === 'moto' ? o.calc.saldo_moto : o.calc.saldo_tienda;
    return {
      forma: 'orden', fecha_pago: po.fecha_pago, usuario: po.usuario, creado_en: po.creado_en,
      foto_url: po.foto_url, foto_pendiente: po.foto_pendiente,
      saldo_pagado: aSoles(po.saldo), difiere: vivo !== po.saldo,
    };
  }
  const dia = lado === 'moto' ? o.dia_pagado_moto : o.dia_pagado;
  if (dia) return { forma: 'dia', fecha_pago: lado === 'moto' ? o.fecha_pago_moto : o.fecha_pago };
  return { forma: null };
}

/* El pago de la orden que subió la tienda / el moto y espera revisión
   (ÁMBAR en el detalle), o null */
function revisionParaDetalle(o, lado) {
  const r = lado === 'moto' ? o.pago_orden_moto_revision : o.pago_orden_revision;
  if (!r) return null;
  return {
    id_pago_orden: String(r.id), saldo: aSoles(r.saldo), subido_en: r.creado_en, usuario: r.usuario,
    foto_url: r.foto_url, foto_pendiente: r.foto_pendiente,
  };
}

function leerFiltros(q) {
  const desde = FECHA_RE.test(q.desde || '') ? q.desde : '';
  const hasta = FECHA_RE.test(q.hasta || '') ? q.hasta : '';
  const estado = ['pendientes', 'pagados', 'todos'].includes(q.estado) ? q.estado : 'pendientes';
  return { desde, hasta, estado, sentido: leerSentido(q.sentido) };
}

/* Filtro "Por cobrar / Por pagar / Ambos" de Caja → Tiendas / →
   Motorizados (11/12): 'cobrar' = nos deben (saldo > 0, verde), 'pagar'
   = les debemos (saldo < 0, ámbar), '' = ambos */
function leerSentido(v) { return v === 'cobrar' || v === 'pagar' ? v : ''; }
function sentidoDe(centimos) { return centimos > 0 ? 'cobrar' : centimos < 0 ? 'pagar' : ''; }

/* GET /api/caja/tiendas?desde=&hasta=&estado=pendientes|pagados|todos
   Resumen por tienda del período + KPIs. Los KPIs miran siempre lo
   PENDIENTE del período (lo que falta liquidar), sea cual sea el
   filtro de la lista. */
/* GET /api/caja/dias?lado=tienda|moto&desde=&hasta=&id=
   Las pestañas de días del filtro de períodos de Caja → Tiendas / →
   Motorizados (js/filtro-periodo.js): los días del rango que tienen
   órdenes en la Caja (las mismas de ordenesCaja; en motos, solo las que
   tienen moto). Sin desde: los últimos 7 días con órdenes hasta "hasta"
   (hoy si no viene), como en Gestión / Motorizado.
   Cada día: pedidos y pendiente = queda alguna orden CON saldo sin pagar
   (ni sola ni con su día). id = una tienda / un moto (el detalle); sin
   id, todas / todos. Solo lee: no cambia nada. Admin y operador (el moto
   no está en RUTAS_LECTURA_MOTO). */
router.get('/dias', async (req, res) => {
  try {
    const lado = req.query.lado === 'moto' ? 'moto' : 'tienda';
    const id = parseInt(req.query.id, 10) || null;
    const hasta = FECHA_RE.test(req.query.hasta || '') ? req.query.hasta : hoyEnLima();
    let desde = FECHA_RE.test(req.query.desde || '') ? req.query.desde : '';
    const pool = await getPool();
    if (!desde) {
      const r = pool.request().input('hasta', sql.Date, hasta);
      let filtro = lado === 'moto' ? ' AND o.id_motorizado IS NOT NULL' : '';
      if (id) {
        r.input('id', sql.Int, id);
        filtro += lado === 'moto' ? ' AND o.id_motorizado = @id' : ' AND o.id_tienda = @id';
      }
      const q = await r.query(`
        SELECT CONVERT(varchar, MIN(dia), 23) AS desde FROM (
          SELECT DISTINCT TOP 7 o.fecha_reparto AS dia FROM ordenes o
          WHERE o.estado IN (${ESTADOS_COBRABLES.map(e => `'${e}'`).join(',')})
            AND o.fecha_reparto <= @hasta ${filtro}
          ORDER BY o.fecha_reparto DESC) x`);
      desde = (q.recordset[0] && q.recordset[0].desde) || '';
      if (!desde) return res.json({ lado, desde: '', hasta, dias: [] });
    }
    const ordenes = await ordenesCaja(pool, lado === 'moto'
      ? { desde, hasta, idMotorizado: id || undefined }
      : { desde, hasta, idTienda: id || undefined });
    const porDia = new Map();
    for (const o of ordenes) {
      if (lado === 'moto' && !o.id_motorizado) continue;
      if (!porDia.has(o.fecha)) porDia.set(o.fecha, { fecha: o.fecha, pedidos: 0, pendiente: false });
      const d = porDia.get(o.fecha);
      d.pedidos++;
      const pagada = lado === 'moto' ? o.pagado_moto : o.pagado_tienda;
      const saldo = lado === 'moto' ? o.calc.saldo_moto : o.calc.saldo_tienda;
      if (!pagada && saldo !== 0) d.pendiente = true;
    }
    const dias = [...porDia.values()].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
    res.json({ lado, desde, hasta, dias });
  } catch (err) {
    console.error('GET /caja/dias:', err.message);
    res.status(500).json({ error: 'Error al armar los días de la Caja' });
  }
});

router.get('/tiendas', async (req, res) => {
  try {
    const pool = await getPool();
    const { desde, hasta, estado, sentido } = leerFiltros(req.query);
    const ordenes = await ordenesCaja(pool, { desde, hasta });
    const diasPagados = await diasPagadosTienda(pool, { desde, hasta });
    /* La pestaña de cada día (Pendientes / Pagados, 9/12): la misma regla
       que el detalle por días. Una orden sin pagar de un día SIN SALDO
       cuenta como pagada. */
    const clases = await clasesDiasLista(pool, 'tienda', ordenes, { desde, hasta });
    const claseDe = (id, fecha) => clases.get(`${id}|${fecha}`) || SIN_CLASE;
    const pagadaPestana = o => o.pagado_tienda || claseDe(o.id_tienda, o.fecha).sin_saldo;

    const porTienda = new Map();
    const tiendaDe = (id, tienda, ciclo_pago) => {
      if (!porTienda.has(id)) {
        porTienda.set(id, {
          id, tienda, ciclo_pago,
          pedidos: 0, delivery: 0, retenido: 0, saldo: 0,
          saldo_pendiente: 0, dias_pendientes: new Set(), dias_pagados: new Set(), dias_pagables: new Set(),
          ajuste: 0, dias_difieren: 0, ultimo_pago: null, visible: false,
        });
      }
      return porTienda.get(id);
    };
    for (const o of ordenes) {
      const t = tiendaDe(o.id_tienda, o.tienda, o.ciclo_pago);
      if (!o.pagado_tienda) t.saldo_pendiente += o.calc.saldo_tienda;
      if (o.pago_orden && (!t.ultimo_pago || o.pago_orden.fecha_pago > t.ultimo_pago)) t.ultimo_pago = o.pago_orden.fecha_pago;
    }
    /* Días: pendientes (NO, en revisión, AJUSTE), pagados (SÍ, sin saldo) */
    const nombres = new Map(ordenes.map(o => [o.id_tienda, o]));
    for (const d of diasPagados) if (!nombres.has(d.id_tienda)) nombres.set(d.id_tienda, d);
    for (const [k, c] of clases) {
      const id = parseInt(k, 10), fecha = k.slice(k.indexOf('|') + 1);
      const ref = nombres.get(id);
      if (!ref) continue;
      const t = tiendaDe(id, ref.tienda, ref.ciclo_pago);
      if (c.en_pendientes) t.dias_pendientes.add(fecha);
      if (c.en_pagados) t.dias_pagados.add(fecha);
      if (c.pagable) t.dias_pagables.add(fecha);
      t.ajuste += c.ajuste;
    }
    const filtroPestana = o => estado === 'todos' || (estado === 'pagados') === pagadaPestana(o);
    for (const o of ordenes.filter(filtroPestana)) {
      const t = porTienda.get(o.id_tienda);
      t.visible = true;
      t.pedidos  += 1;
      t.delivery += o.calc.delivery;
      t.retenido += o.calc.retenido;
      t.saldo    += saldoListaTienda(o);
    }
    /* Días pagados: el saldo es el guardado */
    const vivo = saldoVivoPorDia(ordenes);
    for (const d of diasPagados) {
      const t = tiendaDe(d.id_tienda, d.tienda, d.ciclo_pago);
      t.dias_pagados.add(d.fecha);
      if (d.fecha_pago && (!t.ultimo_pago || d.fecha_pago > t.ultimo_pago)) t.ultimo_pago = d.fecha_pago;
      if (estado === 'pendientes') continue;
      t.visible = true;
      t.saldo += d.saldo;
      if ((vivo.get(`${d.id_tienda}|${d.fecha}`) || 0) !== d.saldo) t.dias_difieren++;
    }
    /* Pendientes: la tienda sale si le queda algún día pendiente (también
       solo un AJUSTE o un pago en revisión), con el ajuste en su saldo.
       Pagados: solo si tiene algún día en SÍ. */
    for (const t of porTienda.values()) {
      if (estado === 'pendientes') {
        t.visible = t.dias_pendientes.size > 0;
        t.saldo += t.ajuste;
      } else if (estado === 'pagados') {
        t.visible = t.dias_pagados.size > 0;
      }
    }

    /* Con "Por cobrar" / "Por pagar", los indicadores miran solo esas tiendas */
    let porCobrar = 0, porDevolver = 0, alDia = 0, conSaldo = 0;
    for (const t of porTienda.values()) {
      if (sentido && sentidoDe(t.saldo_pendiente) !== sentido) continue;
      if (t.saldo_pendiente > 0)      { porCobrar   += t.saldo_pendiente; conSaldo++; }
      else if (t.saldo_pendiente < 0) { porDevolver -= t.saldo_pendiente; conSaldo++; }
      else alDia++;
    }

    const tiendas = [...porTienda.values()].filter(t => t.visible).map(t => ({
      id: t.id, tienda: t.tienda, ciclo_pago: t.ciclo_pago,
      pedidos: t.pedidos,
      delivery: aSoles(t.delivery), retenido: aSoles(t.retenido), saldo: aSoles(t.saldo),
      saldo_pendiente: aSoles(t.saldo_pendiente),
      dias_pendientes: t.dias_pendientes.size, dias_pagados: t.dias_pagados.size,
      dias_pagables: t.dias_pagables.size,
      dias_difieren: t.dias_difieren,
      estado: t.dias_pendientes.size ? 'pendiente' : 'pagado',
      /* Por cobrar / Por pagar: el signo del saldo que muestra la fila (el
         de la pestaña); la pantalla filtra y cuenta con esto */
      sentido: sentidoDe(t.saldo),
      ultimo_pago: t.ultimo_pago,
    }));

    res.json({
      kpis: {
        por_cobrar: aSoles(porCobrar), por_devolver: aSoles(porDevolver),
        posicion_neta: aSoles(porCobrar - porDevolver),
        al_dia: alDia, con_saldo: conSaldo, sentido,
      },
      tiendas,
    });
  } catch (err) {
    console.error('GET /caja/tiendas:', err.message);
    res.status(500).json({ error: 'Error al obtener la caja de tiendas' });
  }
});

/* GET /api/caja/tiendas/:id/detalle?desde=&hasta=&estado=
   Detalle por pedido de una tienda (mismo filtro que el resumen) +
   totales al pie. pago = PAGADO si el delivery ya se pagó: por
   adelantado en oficina (prepago) o porque su día ya se liquidó. */
router.get('/tiendas/:id/detalle', async (req, res) => {
  try {
    const idTienda = idDuenioDe(req, req.params.id);
    if (!idTienda) return res.status(400).json({ error: 'Tienda no válida' });
    const pool = await getPool();
    const { desde, hasta, estado } = leerFiltros(req.query);
    const todas = await ordenesCaja(pool, { desde, hasta, idTienda });
    const ordenes = filtrarPorPago(todas, estado);

    const tot = { delivery: 0, retenido: 0, saldo: 0 };
    const pedidos = ordenes.map(o => {
      tot.delivery += o.calc.delivery;
      tot.retenido += o.calc.retenido;
      tot.saldo    += saldoListaTienda(o);
      return {
        id: o.id, codigo: o.codigo, fecha: o.fecha, estado: o.estado,
        dest_nombre: o.dest_nombre, metodo_pago: o.metodo_pago, medio_pago: o.medio_pago,
        delivery: aSoles(o.calc.delivery), retenido: aSoles(o.calc.retenido), saldo: aSoles(o.calc.saldo_tienda),
        pago_oficina: o.calc.es_prepago ? 'pre' : 'post',
        comprobante_prepago_url: o.calc.es_prepago ? (o.comprobante_prepago_url || null) : null,
        /* PAGADO = el saldo de esta orden ya se saldó (sola o con su día) */
        pago: o.pagado_tienda ? 'PAGADO' : 'pendiente',
        pago_detalle: pagoParaDetalle(o, 'tienda'),
        pago_revision: revisionParaDetalle(o, 'tienda'),
        pago_rechazo: rechazoOrdenParaDetalle(o, 'tienda'),
        dia_pagado: o.dia_pagado, fecha_pago: o.fecha_pago,
      };
    });

    /* Días pagados: el saldo de los totales es el guardado, y se avisa
       cuáles ya no coinciden con lo que dan hoy sus pedidos */
    const vivo = saldoVivoPorDia(todas);
    let dias_pagados = [];
    if (estado !== 'pendientes') {
      dias_pagados = (await diasPagadosTienda(pool, { desde, hasta, idTienda })).map(d => {
        const hoy = vivo.get(`${idTienda}|${d.fecha}`) || 0;
        tot.saldo += d.saldo;
        return {
          fecha: d.fecha, fecha_pago: d.fecha_pago,
          saldo_pagado: aSoles(d.saldo), saldo_hoy: aSoles(hoy), difiere: hoy !== d.saldo,
        };
      });
    }

    res.json({
      pedidos,
      dias_pagados,
      totales: {
        pedidos: pedidos.length,
        delivery: aSoles(tot.delivery), retenido: aSoles(tot.retenido), saldo: aSoles(tot.saldo),
      },
      /* "Pagados" / "Todos": los pagos registrados, con sus fotos */
      /* liq=0: el día desplegado del detalle por días no los usa */
      liquidaciones: (estado === 'pendientes' || req.query.liq === '0') ? [] : await liquidacionesDeTienda(pool, idTienda, desde, hasta),
    });
  } catch (err) {
    console.error('GET /caja/tiendas/:id/detalle:', err.message);
    res.status(500).json({ error: 'Error al obtener el detalle de la tienda' });
  }
});

/* ════════════════════════════════════════════════════════════
   DETALLE POR DÍAS de una tienda / un moto (Caja → Tiendas y →
   Motorizados, el ojito)
   Una fila por día: lo que da el día, lo que ya se pagó orden por orden
   y lo PENDIENTE (solo lo que falta). Todo con el motor (ordenesCaja /
   calcularOrdenCaja): el navegador no calcula plata.
   Una sola lógica para los dos lados: LADOS_DIA dice, por lado, de
   dónde salen las órdenes, qué columnas suma cada día, cómo se acumula
   lo que se paga y en qué tablas se guarda. El resto es igual.
   ════════════════════════════════════════════════════════════ */
const LADOS_DIA = {
  tienda: {
    lado: 'tienda',
    nombre: 'la tienda',
    ordenes: (pool, id, f) => ordenesCaja(pool, { ...f, idTienda: id }),
    /* en proceso con moto: una sin asignar todavía no tiene día (al
       asignarla, su fecha_reparto se mueve) */
    sqlDeOrden: 'o.id_tienda = @id AND o.id_motorizado IS NOT NULL',
    pagada: o => o.pagado_tienda,
    pagoOrden: o => o.pago_orden,
    revOrden: o => o.pago_orden_revision,
    diaPagado: o => o.dia_pagado,
    saldo: o => o.calc.saldo_tienda,
    columnas: { delivery: o => o.calc.delivery, retenido: o => o.calc.retenido },
    /* lo que guarda caja_pagos_tiendas por día */
    nuevoDia: () => ({ cobrar: 0, devolver: 0 }),
    acumular: (d, o) => {
      if (o.calc.saldo_tienda > 0) d.cobrar += o.calc.saldo_tienda;
      else d.devolver -= o.calc.saldo_tienda;
    },
    tablaPagos: 'caja_pagos_tiendas', colDuenio: 'id_tienda', colDia: 'fecha_ciclo',
    colsSaldo: ['monto_cobrar', 'monto_devolver'],           /* saldo = 1ª − 2ª */
    tablaLiq: 'caja_liquidaciones_tiendas', tablaFotosLiq: 'caja_liquidaciones_tiendas_fotos',
  },
  moto: {
    lado: 'moto',
    nombre: 'el motorizado',
    ordenes: (pool, id, f) => ordenesDeMotos(pool, { ...f, idMotorizado: id }),
    sqlDeOrden: 'o.id_motorizado = @id',
    pagada: o => o.pagado_moto,
    pagoOrden: o => o.pago_orden_moto,
    revOrden: o => o.pago_orden_moto_revision,
    diaPagado: o => o.dia_pagado_moto,
    saldo: o => o.calc.saldo_moto,
    columnas: { efectivo: o => o.calc.en_mano_efectivo, yape: o => o.calc.en_mano_yape, pago: o => o.calc.pago_moto },
    /* lo que guarda caja_pagos_motorizados por día (y la liquidación) */
    nuevoDia: () => ({ entregas: 0, a_pagar: 0, cobrado: 0, efectivo: 0, yape: 0 }),
    acumular: (d, o) => {
      if (o.estado === 'entregado') d.entregas++;
      d.a_pagar  += o.calc.pago_moto;
      d.cobrado  += o.calc.en_mano_moto;
      d.efectivo += o.calc.en_mano_efectivo;
      d.yape     += o.calc.en_mano_yape;
    },
    tablaPagos: 'caja_pagos_motorizados', colDuenio: 'id_motorizado', colDia: 'fecha_dia',
    colsSaldo: ['monto_cobrado', 'monto_a_pagar'],
    tablaLiq: 'caja_liquidaciones_motorizados', tablaFotosLiq: 'caja_liquidaciones_motorizados_fotos',
  },
};

/* Días con órdenes EN PROCESO de una tienda / un moto: no se liquidan
   (cuando la orden se cierre, su plata cambiaría un día ya pagado).
   El día es el mismo que usa la Caja y Todos los pedidos (fecha_reparto)
   y el estado el mismo que se ve en pantalla (ordenes.estado). Como la
   lista del día en la Caja solo trae las órdenes cerradas, la que está en
   proceso no se ve ahí: por eso va CUÁL es (código, moto, tienda, estado,
   "Por completar"), para el aviso. Map fecha → [órdenes]. */
async function diasEnProceso(pool, cfg, id, { desde, hasta } = {}) {
  const request = pool.request().input('id', sql.Int, id);
  const fFecha = filtroFecha(request, desde, hasta);
  const r = await request.query(`
    SELECT o.id, o.codigo, CONVERT(varchar, o.fecha_reparto, 23) AS fecha, o.estado,
           t.nombre AS tienda, m.nombre AS motorizado, o.datos_pendientes
    FROM ordenes o
    JOIN tiendas t ON t.id = o.id_tienda
    LEFT JOIN motorizados m ON m.id = o.id_motorizado
    WHERE o.estado = 'en-proceso' AND ${cfg.sqlDeOrden} ${fFecha}
    ORDER BY o.fecha_reparto, o.id
  `);
  const m = new Map();
  for (const o of r.recordset) {
    if (!m.has(o.fecha)) m.set(o.fecha, []);
    m.get(o.fecha).push({ id: String(o.id), codigo: o.codigo, fecha: o.fecha, estado: o.estado,
      tienda: o.tienda, motorizado: o.motorizado || null, por_completar: !!o.datos_pendientes });
  }
  return m;
}

/* Órdenes en proceso (con moto) por dueño y día del período, para las
   listas: Map 'idDueño|fecha' → cuántas */
async function enProcesoPorDuenio(pool, lado, { desde, hasta } = {}) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta);
  const col = lado === 'moto' ? 'o.id_motorizado' : 'o.id_tienda';
  const r = await request.query(`
    SELECT ${col} AS duenio, CONVERT(varchar, o.fecha_reparto, 23) AS fecha, COUNT(*) AS n
    FROM ordenes o
    WHERE o.estado = 'en-proceso' AND o.id_motorizado IS NOT NULL ${fFecha}
    GROUP BY ${col}, o.fecha_reparto
  `);
  return new Map(r.recordset.map(d => [`${d.duenio}|${d.fecha}`, d.n]));
}

/* La pestaña de cada día de todos los dueños de un lado (la lista de
   Caja → Tiendas / → Motorizados), con la misma regla que el detalle
   (claseDia): Map 'idDueño|fecha' → { en_pendientes, en_pagados,
   sin_saldo, pagable (se puede "Marcar pagado"), ajuste (céntimos) } */
async function clasesDiasLista(pool, lado, ordenes, { desde, hasta }) {
  const [est, ep] = await Promise.all([
    estadoDiasTodos(pool, lado, ordenes, { desde, hasta }),
    enProcesoPorDuenio(pool, lado, { desde, hasta }),
  ]);
  const m = new Map();
  for (const [k, e] of est) {
    const n = ep.get(k) || 0;
    const c = claseDia(e, n);
    m.set(k, {
      ...c, ajuste: e.ajuste || 0,
      pagable: e.pendiente_abs > 0 && !n && !e.revision && !e.ordenes_en_revision,
    });
  }
  return m;
}
const SIN_CLASE = { en_pendientes: false, en_pagados: true, sin_saldo: false, pagable: false, ajuste: 0 };

/* Lo pagable de las órdenes pendientes: agrupa por día con lo que
   guarda cada lado, separa los días con órdenes en proceso y los que
   están EN REVISIÓN (un pago del día o de alguna de sus órdenes que
   subió la tienda / el moto y espera aprobación) y suma el neto. Lo
   usan el detalle por días (el monto de los botones) y los POST /pagar
   (para pagarlo): el monto de la ventana y el que se guarda salen de la
   MISMA cuenta.
   opts.revision = Set de fechas con un pago del día en revisión.
   opts.sentido = 'cobrar': solo los días en que le deben a Velox (la
   tienda / el moto siempre: lo que Velox les debe lo paga un gestor; y el
   filtro "Por cobrar") · 'pagar': solo los días en que Velox les debe
   ("Por pagar") · '': todos. */
function pagableDias(cfg, pendientes, enProceso, opts = {}) {
  const revision = opts.revision || new Set();
  const excluidos = new Map();     /* fecha → [órdenes en proceso] */
  const enRevision = new Set();
  const grupos = new Map();        /* fecha → órdenes */
  for (const o of pendientes) {
    if (enProceso.has(o.fecha)) { excluidos.set(o.fecha, enProceso.get(o.fecha)); continue; }
    if (revision.has(o.fecha) || cfg.revOrden(o)) { enRevision.add(o.fecha); continue; }
    if (!grupos.has(o.fecha)) grupos.set(o.fecha, []);
    grupos.get(o.fecha).push(o);
  }
  /* Un día con una orden en revisión no se paga entero hasta revisarla */
  for (const f of enRevision) grupos.delete(f);

  const porDia = new Map();
  const saldos = new Map();        /* fecha → saldo del día (céntimos) */
  let neto = 0;
  const ids = [];
  for (const [fecha, lista] of grupos) {
    /* Día SIN SALDO (todas sus órdenes en 0, 9/12): no se paga ni se
       guarda; la Caja lo muestra como "SÍ · sin saldo" */
    if (!lista.some(o => cfg.saldo(o) !== 0)) continue;
    const saldoDia = lista.reduce((a, o) => a + cfg.saldo(o), 0);
    if (opts.sentido === 'cobrar' && saldoDia <= 0) continue;
    if (opts.sentido === 'pagar' && saldoDia >= 0) continue;
    const d = cfg.nuevoDia();
    for (const o of lista) { cfg.acumular(d, o); ids.push(o.id); }
    porDia.set(fecha, d);
    saldos.set(fecha, saldoDia);
    neto += saldoDia;
  }
  return { porDia, saldos, excluidos, enRevision, neto, ids };
}

/* Para la pantalla: monto (soles), días y los días que quedan afuera */
function resumenPagable(pg) {
  const fechas = [...pg.porDia.keys()].sort();
  return {
    monto: aSoles(pg.neto), dias: pg.porDia.size,
    desde: fechas[0] || null, hasta: fechas.length ? fechas[fechas.length - 1] : null,
    /* ordenes = cuántas (como siempre) y lista = cuáles */
    dias_en_proceso: [...pg.excluidos.entries()].sort().map(([fecha, lista]) => ({ fecha, ordenes: lista.length, lista })),
    dias_en_revision: [...pg.enRevision].sort(),
  };
}

/* Las fechas con un pago del DÍA en revisión de un dueño */
async function fechasEnRevision(pool, lado, id) {
  const r = await pool.request().input('lado', sql.NVarChar, lado).input('id', sql.Int, id).query(`
    SELECT CONVERT(varchar, fecha_dia, 23) AS fecha FROM caja_liquidaciones_dias
    WHERE lado = @lado AND estado = 'pendiente' AND ${lado === 'moto' ? 'id_motorizado' : 'id_tienda'} = @id
  `);
  return new Set(r.recordset.map(x => x.fecha));
}

/* El sentido de un pago: la tienda / el moto solo lo que le debe a Velox;
   un gestor, el filtro "Por cobrar / Por pagar" (o todo) */
function sentidoPago(req, v) { return esDuenio(req) ? 'cobrar' : leerSentido(v); }

/* La parte común de "Marcar pagado" (tiendas y motos): contraseña,
   pendientes, días en proceso o en revisión y el monto que vio quien
   confirma. Si algo no va, responde y devuelve null; si no, lo pagable.
   La tienda / el moto solo paga los días en que le debe a Velox. */
async function prepararPagoDias(req, res, pool, cfg, id, { desde, hasta }) {
  /* La contraseña de quien paga (la revisa el servidor; los fallos
     cuentan para el freno del login: 5 seguidos → 10 minutos) */
  const malPassword = await revisarPasswordConfirmacion(pool, sql, req, req.body.password);
  if (malPassword) { res.status(malPassword.status).json(malPassword); return null; }

  const pendientes = filtrarPorPago(await cfg.ordenes(pool, id, { desde, hasta }), 'pendientes',
    cfg === LADOS_DIA.moto ? 'pagado_moto' : 'pagado_tienda');
  if (!pendientes.length) {
    res.status(400).json({ error: esDuenio(req)
      ? 'No tenés días pendientes en el período.'
      : `${cfg.nombre.charAt(0).toUpperCase() + cfg.nombre.slice(1)} no tiene días pendientes en el período.` });
    return null;
  }
  const sentido = sentidoPago(req, req.body.sentido);
  const pg = pagableDias(cfg, pendientes, await diasEnProceso(pool, cfg, id, { desde, hasta }), {
    revision: await fechasEnRevision(pool, cfg.lado, id), sentido,
  });
  if (!pg.porDia.size) {
    const r = resumenPagable(pg);
    let error = 'Los días pendientes tienen órdenes en proceso: se pagan cuando se cierren.';
    if (!r.dias_en_proceso.length && !r.dias_en_revision.length && !esDuenio(req)) {
      error = sentido
        ? `No hay días ${sentido === 'cobrar' ? 'por cobrar' : 'por pagar'} para pagar en el período.`
        : 'No hay nada para pagar en el período: los días que quedan no tienen saldo.';
    } else if (!r.dias_en_proceso.length && r.dias_en_revision.length) {
      error = 'Los días pendientes tienen un pago en revisión: se resuelven cuando lo aprueben o lo rechacen.';
    } else if (!r.dias_en_proceso.length && esDuenio(req)) {
      error = 'No le debés nada a Velox en el período: lo que Velox te debe te lo paga la oficina.';
    }
    res.status(400).json({ error, dias_en_proceso: r.dias_en_proceso, dias_en_revision: r.dias_en_revision });
    return null;
  }
  /* Si el monto cambió en el medio (alguien pagó una orden, se editó
     otra), no se paga otra cosa sin avisar */
  if (req.body.monto !== undefined && req.body.monto !== null && req.body.monto !== '') {
    if (!Number.isFinite(Number(req.body.monto))) { res.status(400).json({ error: 'Monto no válido.' }); return null; }
    if (aCentimos(req.body.monto) !== pg.neto) {
      res.status(409).json({
        error: `El monto cambió mientras confirmabas: ahora es S/ ${aSoles(pg.neto).toFixed(2)}. Revisá y volvé a intentar.`,
        montoCambio: true, pagable: resumenPagable(pg),
      });
      return null;
    }
  }
  return pg;
}

/* Los días pagados en el rango, con su liquidación (quién y las fotos
   del comprobante). Map fecha → datos. */
async function liquidadosPorDia(pool, cfg, id, desde, hasta) {
  const request = pool.request().input('id', sql.Int, id);
  const fFecha = filtroFecha(request, desde, hasta, `cp.${cfg.colDia}`);
  const [c1, c2] = cfg.colsSaldo;
  const r = await request.query(`
    SELECT CONVERT(varchar, cp.${cfg.colDia}, 23) AS fecha,
           CONVERT(varchar, cp.fecha_pago, 23) AS fecha_pago,
           cp.${c1} AS s1, cp.${c2} AS s2, cp.id_liquidacion,
           l.fotos_declaradas, u.nombre AS usuario
    FROM ${cfg.tablaPagos} cp
    LEFT JOIN ${cfg.tablaLiq} l ON l.id = cp.id_liquidacion
    LEFT JOIN usuarios u ON u.id = l.id_usuario
    WHERE cp.${cfg.colDuenio} = @id AND cp.pagado = 1 ${fFecha}
  `);
  const ids = [...new Set(r.recordset.filter(d => d.id_liquidacion).map(d => parseInt(d.id_liquidacion, 10)))];
  let fotos = [];
  const pagos = new Map();   /* id_liquidacion → { dias, desde, hasta, total } */
  if (ids.length) {
    fotos = (await pool.request().query(`
      SELECT id_liquidacion, url FROM ${cfg.tablaFotosLiq}
      WHERE id_liquidacion IN (${ids.join(',')}) AND url <> '' ORDER BY id
    `)).recordset;
    /* El pago entero (la misma foto sale en cada día que cubrió): sus
       días pagados (primero y último) y el monto total de la liquidación */
    const pl = (await pool.request().query(`
      SELECT l.id, l.${c1} AS s1, l.${c2} AS s2, x.dias,
             CONVERT(varchar, x.desde, 23) AS desde, CONVERT(varchar, x.hasta, 23) AS hasta
      FROM ${cfg.tablaLiq} l
      CROSS APPLY (SELECT COUNT(*) AS dias, MIN(p.${cfg.colDia}) AS desde, MAX(p.${cfg.colDia}) AS hasta
                   FROM ${cfg.tablaPagos} p WHERE p.id_liquidacion = l.id AND p.pagado = 1) x
      WHERE l.id IN (${ids.join(',')})
    `)).recordset;
    for (const p of pl) {
      pagos.set(String(p.id), { dias: p.dias, desde: p.desde, hasta: p.hasta, total: aCentimos(p.s1) - aCentimos(p.s2) });
    }
  }
  const m = new Map();
  for (const d of r.recordset) {
    const suyas = d.id_liquidacion ? fotos.filter(f => String(f.id_liquidacion) === String(d.id_liquidacion)).map(f => f.url) : [];
    const pago = d.id_liquidacion ? pagos.get(String(d.id_liquidacion)) : null;
    m.set(d.fecha, {
      fecha_pago: d.fecha_pago, usuario: d.usuario || null,
      id_liquidacion: d.id_liquidacion ? String(d.id_liquidacion) : null,
      saldo: aCentimos(d.s1) - aCentimos(d.s2),
      fotos: suyas,
      fotos_pendientes: Math.max(0, (d.fotos_declaradas || 0) - suyas.length),
      /* Solo si el pago cubrió más de un día */
      pago_varios: pago && pago.dias > 1 ? pago : null,
    });
  }
  return m;
}

/* Sin desde: el primer día de los últimos 7 con órdenes en la Caja
   hasta "hasta" (como GET /caja/dias). '' si no tiene. */
async function desdeUltimos7(pool, cfg, id, hasta) {
  const sqlDuenio = cfg === LADOS_DIA.moto ? 'o.id_motorizado = @id' : 'o.id_tienda = @id';
  const q = await pool.request().input('hasta', sql.Date, hasta).input('id', sql.Int, id).query(`
    SELECT CONVERT(varchar, MIN(dia), 23) AS desde FROM (
      SELECT DISTINCT TOP 7 o.fecha_reparto AS dia FROM ordenes o
      WHERE o.estado IN (${ESTADOS_COBRABLES.map(e => `'${e}'`).join(',')})
        AND o.fecha_reparto <= @hasta AND ${sqlDuenio}
      ORDER BY o.fecha_reparto DESC) x`);
  return (q.recordset[0] && q.recordset[0].desde) || '';
}

/* GET /api/caja/tiendas/:id/por-dia  y  /api/caja/motorizados/:id/por-dia
   ?desde=&hasta=  (o ?todos=1). Sin desde: los últimos 7 días con
   órdenes (hasta "hasta", hoy si no viene). todos=1: todas las fechas
   (la pantalla pagina de a 15). Cada día: pedidos, las columnas del lado
   (tienda: delivery, retenido · moto: efectivo, yape, pago), saldo (en
   vivo), pagado_por_orden (lo guardado de las que se pagaron solas),
   pendiente (el saldo de las que faltan), en_proceso, estado (pendiente
   / pagado / por_orden / sin_saldo) y, si se liquidó, liquidado
   { fecha_pago, usuario, fotos, saldo_pagado, difiere }.
   pagable = lo que paga el AMARILLO (los días del rango) y deuda = el
   AZUL (cualquier fecha), sin los días con órdenes en proceso. Solo
   lee. Admin y operador (el moto no está en RUTAS_LECTURA_MOTO). */
function rutaPorDia(cfg) {
  return async (req, res) => {
    try {
      /* La tienda / el moto: siempre el suyo (el middleware ya frenó otro id) */
      const id = idDuenioDe(req, req.params.id);
      if (!id) return res.status(400).json({ error: 'Id no válido' });
      const pool = await getPool();
      const todos = req.query.todos === '1';
      const sentido = sentidoPago(req, req.query.sentido);
      let desde = '', hasta = '';
      if (!todos) {
        hasta = FECHA_RE.test(req.query.hasta || '') ? req.query.hasta : '';
        desde = FECHA_RE.test(req.query.desde || '') ? req.query.desde : '';
        if (!desde) {
          hasta = hasta || hoyEnLima();
          desde = await desdeUltimos7(pool, cfg, id, hasta);
        } else if (!hasta) hasta = desde;
        if (desde && hasta && desde > hasta) { const x = desde; desde = hasta; hasta = x; }
      }

      /* Todo el dueño (para la deuda); el rango sale de acá mismo */
      const [todas, enProcesoTodo] = await Promise.all([cfg.ordenes(pool, id, {}), diasEnProceso(pool, cfg, id)]);
      /* Revisión, rechazos y ajustes de cada día (caja-revision.js) */
      const est = await estadoDias(pool, cfg.lado, id, todas);
      const revision = new Set([...est].filter(([, d]) => d.revision).map(([f]) => f));
      const enRango = f => todos || (desde && f >= desde && f <= hasta);
      const ordenes = todas.filter(o => enRango(o.fecha));
      const liquidados = (todos || desde)
        ? await liquidadosPorDia(pool, cfg, id, todos ? '' : desde, todos ? '' : hasta)
        : new Map();

      const cols = Object.keys(cfg.columnas);
      const porDia = new Map();
      const diaDe = (fecha) => {
        if (!porDia.has(fecha)) {
          const d = { fecha, pedidos: 0, saldo: 0, pagado_por_orden: 0, ordenes_pagadas: 0,
                      pendiente: 0, ordenes_pendientes: 0, vivo_dia: 0 };
          cols.forEach(c => { d[c] = 0; });
          porDia.set(fecha, d);
        }
        return porDia.get(fecha);
      };
      for (const o of ordenes) {
        const d = diaDe(o.fecha);
        d.pedidos++;
        cols.forEach(c => { d[c] += cfg.columnas[c](o); });
        d.saldo += cfg.saldo(o);
        const po = cfg.pagoOrden(o);
        if (po) { d.pagado_por_orden += po.saldo; d.ordenes_pagadas++; }
        else if (cfg.diaPagado(o)) d.vivo_dia += cfg.saldo(o);
        else { d.pendiente += cfg.saldo(o); d.ordenes_pendientes++; }
      }
      for (const fecha of liquidados.keys()) diaDe(fecha);   /* un día pagado que hoy ya no tiene órdenes */
      for (const [fecha, e] of est) {                         /* en revisión o con ajuste, sin órdenes hoy */
        if ((e.revision || e.ajuste) && enRango(fecha)) diaDe(fecha);
      }

      const dias = [...porDia.values()].sort((a, b) => (a.fecha < b.fecha ? 1 : -1)).map(d => {
        const liq = liquidados.get(d.fecha) || null;
        const e = est.get(d.fecha) || {};
        /* Pendientes / Pagados y "SÍ · sin saldo" (9/12) */
        const clase = claseDia(e, (enProcesoTodo.get(d.fecha) || []).length);
        const fila = {
          fecha: d.fecha, pedidos: d.pedidos, saldo: aSoles(d.saldo),
          pagado_por_orden: aSoles(d.pagado_por_orden), ordenes_pagadas: d.ordenes_pagadas,
          pendiente: aSoles(d.pendiente), ordenes_pendientes: d.ordenes_pendientes,
          en_proceso: (enProcesoTodo.get(d.fecha) || []).length,
          en_proceso_ordenes: enProcesoTodo.get(d.fecha) || [],
          /* revision = un pago del día (o de su ajuste) que subió la tienda
             / el moto y espera aprobación: el día queda en ÁMBAR */
          estado: e.revision && e.revision.tipo === 'dias' ? 'revision'
            : liq ? 'pagado' : clase.sin_saldo ? 'sin_saldo'
            : d.ordenes_pendientes ? 'pendiente' : d.ordenes_pagadas ? 'por_orden' : 'sin_saldo',
          en_pendientes: clase.en_pendientes,
          en_pagados: clase.en_pagados,
          liquidado: liq ? {
            fecha_pago: liq.fecha_pago, usuario: liq.usuario, fotos: liq.fotos,
            fotos_pendientes: liq.fotos_pendientes, saldo_pagado: aSoles(liq.saldo),
            difiere: !!e.ajuste,
            /* Pago de varios días: la foto es la misma en cada uno ("Foto
               referencial del dd/mm al dd/mm · pago total S/ x") */
            pago_varios: liq.pago_varios ? {
              dias: liq.pago_varios.dias, desde: liq.pago_varios.desde, hasta: liq.pago_varios.hasta,
              total: aSoles(liq.pago_varios.total),
            } : null,
          } : null,
          revision: revisionParaPantalla(e.revision),
          rechazo: e.revision ? null : rechazoParaPantalla(e.rechazo),
          ordenes_en_revision: e.ordenes_en_revision || 0,
          monto_en_revision: aSoles(e.monto_ordenes_en_revision || 0),
          /* AJUSTE (día cerrado que cambió después): > 0 nos debe, < 0 le
             debemos. 0 si no hay o si el día está en revisión. */
          ajuste: aSoles(e.ajuste || 0),
          ajustes_pagados: e.ajustes_aprobados || 0,
          /* Por cobrar / Por pagar: en Pendientes, lo que falta (con el
             ajuste); si no, lo pagado (el día o sus órdenes) */
          sentido: sentidoDe(clase.en_pendientes ? d.pendiente + (e.ajuste || 0)
            : liq ? liq.saldo : d.pagado_por_orden),
        };
        cols.forEach(c => { fila[c] = aSoles(d[c]); });
        return fila;
      });

      const pendientes = todas.filter(o => !cfg.pagada(o));
      const opts = { revision, sentido };
      res.json({
        desde, hasta, todos, sentido,
        dias,
        pagable: resumenPagable(pagableDias(cfg, pendientes.filter(o => enRango(o.fecha)), enProcesoTodo, opts)),
        deuda: resumenPagable(pagableDias(cfg, pendientes, enProcesoTodo, opts)),
      });
    } catch (err) {
      console.error('GET /caja/.../por-dia:', err.message);
      res.status(500).json({ error: 'Error al armar los días' });
    }
  };
}
router.get('/tiendas/:id/por-dia', rutaPorDia(LADOS_DIA.tienda));
router.get('/motorizados/:id/por-dia', rutaPorDia(LADOS_DIA.moto));

/* ════════════════════════════════════════════════════════════
   REPORTE DEL DÍA DE UNA TIENDA (imagen, en Clientes / Tiendas)
   Solo admin. El navegador lo dibuja (js/reporte-tienda.js) con estos
   datos y lo sube a R2 con el PUT firmado de abajo. La plata sale del
   mismo motor que la Caja (calcularOrdenCaja), así el saldo coincide.
   A diferencia de ordenesCaja(), trae TODOS los pedidos del día (menos
   los anulados): los no cobrables, como un reprogramado, van con 0.
   ════════════════════════════════════════════════════════════ */

/* Tienda + fecha válidas del pedido, o responde el error y da null */
async function leerTiendaYFecha(req, res, pool, fechaCruda) {
  const idTienda = parseInt(req.params.id, 10);
  const fecha = FECHA_RE.test(fechaCruda || '') ? fechaCruda : '';
  if (!idTienda) { res.status(400).json({ error: 'Tienda no válida' }); return null; }
  if (!fecha)    { res.status(400).json({ error: 'Fecha no válida (YYYY-MM-DD)' }); return null; }
  const t = await pool.request().input('id', sql.Int, idTienda)
    .query('SELECT id, nombre FROM tiendas WHERE id = @id');
  if (!t.recordset.length) { res.status(404).json({ error: 'Tienda no encontrada' }); return null; }
  return { idTienda, fecha, tienda: t.recordset[0].nombre };
}

/* GET /api/caja/tiendas/:id/reporte?fecha=YYYY-MM-DD
   Admin y operador (el WhatsApp del reporte en Clientes / Tiendas lo
   usa, igual que el de motos); generar la imagen (/reporte/subida)
   sigue siendo solo admin. La tienda no llega acá (403 del router). */
router.get('/tiendas/:id/reporte', async (req, res) => {
  try {
    const pool = await getPool();
    const base = await leerTiendaYFecha(req, res, pool, req.query.fecha);
    if (!base) return;
    const { idTienda, fecha, tienda } = base;

    const r = await pool.request()
      .input('id_tienda', sql.Int, idTienda)
      .input('fecha', sql.Date, fecha)
      .query(`
        SELECT o.id, o.codigo, o.estado, o.metodo_pago, o.medio_pago, o.pago_velox, o.pago_velox_metodo,
               o.delivery_total, o.monto_adicional, o.pago_moto_total, o.monto_cobrado, o.id_motorizado,
               o.dest_nombre, d.nombre AS distrito,
               ${SQL_COLS_PAGO_ORDEN('pt')}
        FROM ordenes o
        LEFT JOIN distritos d ON d.id = o.id_distrito
        OUTER APPLY (${SQL_PAGO_ORDEN_VIGENTE('tienda')}) pt
        WHERE o.id_tienda = @id_tienda AND o.fecha_reparto = @fecha AND o.estado <> '${ESTADO_ANULADO}'
        ORDER BY o.id`);
    /* D-041: pagos en revisión, rechazos y el AJUSTE del día */
    const rv = await revisionCajaDe(pool, 'tienda', idTienda);

    /* delivery = todo el delivery cobrable (como Caja → Tienda);
       delivery_por_cobrar = el que entra en el saldo (sin los prepagados) y
       delivery_prepagado = el que la tienda ya pagó en oficina. Así, en la
       imagen y en el WhatsApp, Delivery − Cobrado = Saldo fila por fila y
       en los totales, con la cuenta del motor (calcularOrdenCaja). */
    /* pagado_por_orden = lo que se pagó orden por orden (lo guardado al
       pagar, botón NO / SÍ de la Caja); pendiente = el saldo de las que NO
       se pagaron solas (lo que queda para "Marcar pagado" del día) */
    const tot = { delivery: 0, delivery_por_cobrar: 0, delivery_prepagado: 0, retenido: 0, saldo: 0,
                  pagado_por_orden: 0, pendiente: 0, ordenes_pagadas: 0 };
    const resumen = { pedidos: 0, entregados: 0, ausentes: 0, devoluciones: 0,
                      reprogramados: 0, no_entregados: 0, cancelados: 0, en_proceso: 0 };
    const CLAVE_RESUMEN = { 'entregado': 'entregados', 'ausente': 'ausentes', 'devolucion': 'devoluciones',
                            'reprogramado': 'reprogramados', 'no-entregado': 'no_entregados',
                            'cancelado': 'cancelados', 'en-proceso': 'en_proceso' };
    const pedidos = r.recordset.map((o) => {
      const c = calcularOrdenCaja(o);
      tot.delivery += c.delivery; tot.retenido += c.retenido; tot.saldo += c.saldo_tienda;
      tot.delivery_prepagado += c.prepago;
      tot.delivery_por_cobrar += c.delivery - c.prepago;
      const pagadoOrden = pagoOrdenParaPantalla(o, 'pt');
      if (pagadoOrden) { tot.pagado_por_orden += aCentimos(pagadoOrden.saldo); tot.ordenes_pagadas++; }
      else tot.pendiente += c.saldo_tienda;
      resumen.pedidos++;
      if (CLAVE_RESUMEN[o.estado]) resumen[CLAVE_RESUMEN[o.estado]]++;
      return {
        codigo: o.codigo, dest_nombre: o.dest_nombre, distrito: o.distrito,
        estado: o.estado, metodo_pago: o.metodo_pago, medio_pago: o.medio_pago,
        prepago: c.es_prepago, cobrable: c.cobrable, medio_por_definir: c.medio_por_definir,
        delivery: aSoles(c.delivery), retenido: aSoles(c.retenido), saldo: aSoles(c.saldo_tienda),
        /* La parte "adicional" de ese delivery (delivery_total = base +
           adicional), solo para mostrarla; los no cobrables, 0 */
        adicional: c.cobrable ? aSoles(aCentimos(o.monto_adicional)) : 0,
        /* Pagada sola: { fecha_pago, saldo (el pagado), foto_url, foto_pendiente } */
        pagado_orden: pagadoOrden,
        /* D-041: pagada desde la Caja de la tienda y esperando a la oficina */
        pago_revision: pagadoOrden ? null : rv.orden(o.id).pago_revision,
      };
    });

    /* Día ya liquidado ("Marcar pagado"): se muestra el saldo igual, con
       la marca; saldo_pagado es lo que se guardó al pagar */
    const pagado = await pool.request()
      .input('id_tienda', sql.Int, idTienda)
      .input('fecha', sql.Date, fecha)
      .query(`SELECT TOP 1 CONVERT(varchar, fecha_pago, 23) AS fecha_pago, monto_cobrar, monto_devolver
              FROM caja_pagos_tiendas
              WHERE id_tienda = @id_tienda AND fecha_ciclo = @fecha AND pagado = 1`);
    const p = pagado.recordset[0];
    const liquidado = p ? {
      fecha_pago: p.fecha_pago,
      saldo_pagado: aSoles(aCentimos(p.monto_cobrar) - aCentimos(p.monto_devolver)),
      /* El día guarda solo lo que no se pagó orden por orden */
      difiere: aCentimos(p.monto_cobrar) - aCentimos(p.monto_devolver) !== tot.pendiente,
    } : null;

    res.json({
      tienda: { id: idTienda, nombre: tienda },
      fecha,
      resumen,
      pedidos,
      totales: {
        delivery: aSoles(tot.delivery), retenido: aSoles(tot.retenido), saldo: aSoles(tot.saldo),
        delivery_por_cobrar: aSoles(tot.delivery_por_cobrar), delivery_prepagado: aSoles(tot.delivery_prepagado),
        pagado_por_orden: aSoles(tot.pagado_por_orden), pendiente: aSoles(tot.pendiente),
        ordenes_pagadas: tot.ordenes_pagadas,
      },
      liquidado,
      /* D-041: el pago del día en revisión y el AJUSTE (> 0 la tienda le debe a Velox) */
      caja_dia: rv.dia(fecha),
      r2: r2Habilitado(),
      reporte: r2Habilitado() ? await infoReporte('tienda', idTienda, fecha) : null,
    });
  } catch (err) {
    console.error('GET /caja/tiendas/:id/reporte:', err.message);
    res.status(500).json({ error: 'Error al armar el reporte de la tienda' });
  }
});

/* POST /api/caja/tiendas/:id/reporte/subida { fecha } → PUT firmado a
   reportes/tienda-<id>/<fecha>-<firma>.png (siempre el mismo archivo
   para esa tienda y fecha: regenerar lo pisa) */
router.post('/tiendas/:id/reporte/subida', requireRol('admin'), async (req, res) => {
  try {
    if (!r2Habilitado()) {
      return res.status(503).json({ error: 'El almacenamiento de imágenes (R2) no está configurado.' });
    }
    const pool = await getPool();
    const base = await leerTiendaYFecha(req, res, pool, req.body && req.body.fecha);
    if (!base) return;
    res.json(await generarUrlSubidaReporte('tienda', base.idTienda, base.fecha));
  } catch (err) {
    console.error('POST /caja/tiendas/:id/reporte/subida:', err.message);
    res.status(500).json({ error: 'No se pudo preparar la subida del reporte' });
  }
});

/* ════════════════════════════════════════════════════════════
   REPORTE DEL DÍA DE UN MOTORIZADO (imagen) + "GESTIÓN / MOTORIZADO"
   Los datos del día los leen admin y operador (la página "Gestión /
   Motorizado" los muestra); generar la imagen es solo admin, igual que
   el de tienda (D-017). Lo dibuja
   js/reporte-moto.js. Regla: el moto entrega TODO lo que pasó por sus
   manos (efectivo + Yape) y Velox le paga su delivery aparte; Pago
   Velox y Pago tienda no pasan por él. Neto = saldo_moto del motor.
   ════════════════════════════════════════════════════════════ */

async function leerMotoYFecha(req, res, pool, fechaCruda) {
  const idMoto = idMotoDeRuta(req);
  const fecha = FECHA_RE.test(fechaCruda || '') ? fechaCruda : '';
  if (!idMoto) { res.status(400).json({ error: 'Motorizado no válido' }); return null; }
  if (!fecha)  { res.status(400).json({ error: 'Fecha no válida (YYYY-MM-DD)' }); return null; }
  const m = await pool.request().input('id', sql.Int, idMoto)
    .query('SELECT id, nombre FROM motorizados WHERE id = @id');
  if (!m.recordset.length) { res.status(404).json({ error: 'Motorizado no encontrado' }); return null; }
  return { idMoto, fecha, motorizado: m.recordset[0].nombre };
}

/* El día de UN moto: pedidos, resumen por estado y totales, todo con
   calcularOrdenCaja(). ÚNICA cuenta del día de un moto: la usan el
   reporte en imagen (detalle de "Gestión / Motorizado") y la lista de
   esa página, así no pueden dar distinto. `pagado` = su fila de
   caja_pagos_motorizados de ese día, si ya se liquidó. */
function armarDiaMoto(ordenes, pagado, rv) {
  /* pagado_por_orden / pendiente / ordenes_pagadas: como en el reporte de
     la tienda, con el lado moto (botón NO / SÍ de Caja → Motorizados) */
  const tot = { efectivo: 0, yape: 0, pago_moto: 0, saldo: 0, pagado_por_orden: 0, pendiente: 0, ordenes_pagadas: 0 };
  const resumen = { pedidos: 0, entregados: 0, ausentes: 0, devoluciones: 0,
                    reprogramados: 0, no_entregados: 0, cancelados: 0, en_proceso: 0 };
  const CLAVE_RESUMEN = { 'entregado': 'entregados', 'ausente': 'ausentes', 'devolucion': 'devoluciones',
                          'reprogramado': 'reprogramados', 'no-entregado': 'no_entregados',
                          'cancelado': 'cancelados', 'en-proceso': 'en_proceso' };
  const pedidos = ordenes.map((o) => {
    const c = calcularOrdenCaja(o);
    tot.efectivo += c.en_mano_efectivo; tot.yape += c.en_mano_yape;
    tot.pago_moto += c.pago_moto; tot.saldo += c.saldo_moto;
    const pagadoOrden = pagoOrdenParaPantalla(o, 'pm');
    if (pagadoOrden) { tot.pagado_por_orden += aCentimos(pagadoOrden.saldo); tot.ordenes_pagadas++; }
    else tot.pendiente += c.saldo_moto;
    resumen.pedidos++;
    if (CLAVE_RESUMEN[o.estado]) resumen[CLAVE_RESUMEN[o.estado]]++;
    return {
      codigo: o.codigo, dest_nombre: o.dest_nombre, distrito: o.distrito, tienda: o.tienda,
      estado: o.estado, metodo_pago: o.metodo_pago, medio_pago: o.medio_pago,
      efectivo: aSoles(c.en_mano_efectivo), yape: aSoles(c.en_mano_yape),
      directo_velox: aSoles(c.directo_velox), pago_moto: aSoles(c.pago_moto),
      /* "Tu pago" del reporte: pago_moto (= pago_moto_total = base +
         adicional, del motor) y, para mostrarla, la parte adicional; solo
         en las que le generan pago (cobrable: si no, "—"). Nada del
         delivery de la tienda (D-027). */
      cobrable: c.cobrable,
      pago_adicional: (c.cobrable && o.id_motorizado) ? aSoles(aCentimos(o.pago_moto_adicional)) : 0,
      /* Pagada sola (lado moto): { fecha_pago, saldo, foto_url, foto_pendiente } */
      pagado_orden: pagadoOrden,
      /* D-041: pagada desde la Caja del moto y esperando a la oficina */
      pago_revision: (rv && !pagadoOrden) ? rv.orden(o.id).pago_revision : null,
    };
  });
  const liquidado = pagado ? {
    fecha_pago: pagado.fecha_pago,
    saldo_pagado: aSoles(pagado.saldo),
    /* El día guarda solo lo que no se pagó orden por orden */
    difiere: pagado.saldo !== tot.pendiente,
  } : null;
  return {
    resumen,
    pedidos,
    totales: {
      efectivo: aSoles(tot.efectivo), yape: aSoles(tot.yape),
      a_entregar: aSoles(tot.efectivo + tot.yape),
      pago_moto: aSoles(tot.pago_moto),
      neto: aSoles(tot.saldo),          /* > 0 entrega a Velox después de su pago; < 0 Velox le paga */
      pagado_por_orden: aSoles(tot.pagado_por_orden),
      pendiente: aSoles(tot.pendiente),
      ordenes_pagadas: tot.ordenes_pagadas,
    },
    liquidado,
  };
}

/* ── Varios días ("Gestión / Motorizado") ──
   Un período NO tiene cuenta propia: es la suma de sus días, y cada día
   sale de armarDiaMoto (lo mismo que el reporte de ese día y que la
   Caja). Así un período también cuadra con Caja → Motorizados. */

/* Órdenes de un período (sin anuladas), con su día de reparto (o.dia).
   Sin desde ni hasta: todas. Solo desde: ese día. */
async function ordenesMotosPeriodo(pool, { desde, hasta, idMoto } = {}) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta);
  let fMoto = 'AND o.id_motorizado IS NOT NULL';
  if (idMoto) {
    request.input('id_motorizado', sql.Int, idMoto);
    fMoto = 'AND o.id_motorizado = @id_motorizado';
  }
  const r = await request.query(`
    SELECT o.id, o.codigo, o.estado, o.metodo_pago, o.medio_pago, o.pago_velox, o.pago_velox_metodo,
           o.delivery_total, o.pago_moto_total, o.pago_moto_adicional, o.monto_cobrado, o.id_motorizado,
           o.dest_nombre, d.nombre AS distrito, t.nombre AS tienda,
           CONVERT(varchar, o.fecha_reparto, 23) AS dia,
           ${SQL_COLS_PAGO_ORDEN('pm')}
    FROM ordenes o
    LEFT JOIN distritos d ON d.id = o.id_distrito
    LEFT JOIN tiendas t ON t.id = o.id_tienda
    OUTER APPLY (${SQL_PAGO_ORDEN_VIGENTE('moto')}) pm
    WHERE o.estado <> '${ESTADO_ANULADO}' ${fFecha} ${fMoto}
    ORDER BY o.id`);
  return r.recordset;
}

/* Agrupa por moto y por día, y arma cada día con armarDiaMoto.
   → Map idMoto → [{ fecha, resumen, totales, liquidado }] (día más nuevo primero) */
function diasPorMoto(ordenes, pagados, rv) {
  const pagadoDe = new Map(pagados.map(p => [`${p.id_motorizado}|${p.fecha}`, p]));
  const grupos = new Map();
  for (const o of ordenes) {
    const k = `${o.id_motorizado}|${o.dia}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(o);
  }
  const porMoto = new Map();
  for (const [k, ords] of grupos) {
    const [idMoto, fecha] = k.split('|');
    const dia = armarDiaMoto(ords, pagadoDe.get(k));
    const id = Number(idMoto);
    if (!porMoto.has(id)) porMoto.set(id, []);
    const d = { fecha, resumen: dia.resumen, totales: dia.totales, liquidado: dia.liquidado };
    /* D-041 (solo el detalle de UN moto, que trae rv): revisión y ajuste del día */
    if (rv) d.caja_dia = rv.dia(fecha);
    porMoto.get(id).push(d);
  }
  for (const dias of porMoto.values()) dias.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  return porMoto;
}

/* Suma de días (en céntimos). liquidado: cuántos de esos días ya se
   pagaron y si alguno difiere de lo pagado. */
function sumarDiasMoto(dias) {
  const resumen = {};
  const cent = { efectivo: 0, yape: 0, a_entregar: 0, pago_moto: 0, neto: 0, pagado_por_orden: 0, pendiente: 0 };
  let liquidados = 0, difiere = false;
  for (const d of dias) {
    for (const [k, v] of Object.entries(d.resumen)) resumen[k] = (resumen[k] || 0) + v;
    for (const k of Object.keys(cent)) cent[k] += aCentimos(d.totales[k]);
    if (d.liquidado) { liquidados++; if (d.liquidado.difiere) difiere = true; }
  }
  const totales = {};
  for (const k of Object.keys(cent)) totales[k] = aSoles(cent[k]);
  totales.ordenes_pagadas = dias.reduce((n, d) => n + (d.totales.ordenes_pagadas || 0), 0);
  const suma = { resumen, totales, dias: dias.length, dias_liquidados: liquidados, difiere };
  /* D-041: los días con algo en revisión y la suma de los ajustes */
  if (dias.some(d => d.caja_dia)) {
    let ajuste = 0, enRevision = 0;
    for (const d of dias) {
      if (!d.caja_dia) continue;
      ajuste += aCentimos(d.caja_dia.ajuste);
      if (d.caja_dia.revision || d.caja_dia.ordenes_en_revision) enRevision++;
    }
    suma.ajuste = aSoles(ajuste);
    suma.dias_en_revision = enRevision;
  }
  return suma;
}

function leerPeriodo(q) {
  /* "fecha" = un solo día (la primera versión de la página) */
  const desde = FECHA_RE.test(q.desde || q.fecha || '') ? (q.desde || q.fecha) : '';
  const hasta = FECHA_RE.test(q.hasta || '') ? q.hasta : (q.fecha ? q.fecha : '');
  return { desde, hasta };
}

/* GET /api/caja/motorizados/gestion?desde=&hasta=   (o ?fecha=)
   "Gestión / Motorizado": cada moto con órdenes en el período, con la
   suma de sus días (cada día = armarDiaMoto). Sin fechas: todo.
   Admin y operador. */
router.get('/motorizados/gestion', async (req, res) => {
  try {
    const { desde, hasta } = leerPeriodo(req.query);
    const pool = await getPool();
    const [ordenes, pagados, motos] = await Promise.all([
      ordenesMotosPeriodo(pool, { desde, hasta }),
      diasPagadosMoto(pool, { desde, hasta }),
      pool.request().query('SELECT id, nombre, iniciales, color_avatar, telefono, activo FROM motorizados'),
    ]);
    const porMoto = diasPorMoto(ordenes, pagados);
    const datosMoto = new Map(motos.recordset.map(m => [m.id, m]));
    const lista = [...porMoto.entries()].map(([idMoto, dias]) => {
      const m = datosMoto.get(idMoto) || {};
      const suma = sumarDiasMoto(dias);
      return {
        id: idMoto, nombre: m.nombre || '—', iniciales: m.iniciales || '', color_avatar: m.color_avatar || 'av-blue',
        telefono: m.telefono || '', activo: !!m.activo,
        resumen: suma.resumen, totales: suma.totales,
        dias: suma.dias, dias_liquidados: suma.dias_liquidados, difiere: suma.difiere,
        /* Un solo día: el mismo objeto que el reporte (para la marca "Liquidado") */
        liquidado: dias.length === 1 ? dias[0].liquidado : null,
      };
    }).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    res.json({ desde, hasta, fecha: desde && desde === (hasta || desde) ? desde : '', motorizados: lista });
  } catch (err) {
    console.error('GET /caja/motorizados/gestion:', err.message);
    res.status(500).json({ error: 'Error al armar la gestión de los motorizados' });
  }
});

/* GET /api/caja/motorizados/:id/dias?hasta=&desde=
   Historial por día de un moto (detalle de "Gestión / Motorizado"):
   · con desde y hasta: todos los días con órdenes de ese período;
   · sin desde: los últimos 7 días con órdenes hasta "hasta" (hoy si
     no viene), como las pestañas del detalle de una tienda.
   Cada día = armarDiaMoto; "periodo" = su suma. */
router.get('/motorizados/:id/dias', async (req, res) => {
  try {
    const idMoto = idMotoDeRuta(req);
    if (!idMoto) return res.status(400).json({ error: 'Motorizado no válido' });
    const hasta = FECHA_RE.test(req.query.hasta || '') ? req.query.hasta : hoyEnLima();
    let desde = FECHA_RE.test(req.query.desde || '') ? req.query.desde : '';
    const pool = await getPool();
    if (!desde) {
      const r = await pool.request().input('id', sql.Int, idMoto).input('hasta', sql.Date, hasta).query(`
        SELECT CONVERT(varchar, MIN(dia), 23) AS desde FROM (
          SELECT DISTINCT TOP 7 o.fecha_reparto AS dia FROM ordenes o
          WHERE o.id_motorizado = @id AND o.fecha_reparto <= @hasta AND o.estado <> '${ESTADO_ANULADO}'
          ORDER BY o.fecha_reparto DESC) x`);
      const d = r.recordset[0] && r.recordset[0].desde;
      if (!d) return res.json({ desde: '', hasta, dias: [], periodo: sumarDiasMoto([]) });
      desde = d;
    }
    const [ordenes, pagados, rv] = await Promise.all([
      ordenesMotosPeriodo(pool, { desde, hasta, idMoto }),
      diasPagadosMoto(pool, { desde, hasta, idMotorizado: idMoto }),
      revisionCajaDe(pool, 'moto', idMoto),
    ]);
    const dias = diasPorMoto(ordenes, pagados, rv).get(idMoto) || [];
    const periodo = sumarDiasMoto(dias);
    if (req.usuario.rol === 'motorizado') {
      dias.forEach(d => { d.liquidado = liquidadoParaRol(req, d.liquidado); });
      delete periodo.difiere;
    }
    res.json({ desde, hasta, dias, periodo });
  } catch (err) {
    console.error('GET /caja/motorizados/:id/dias:', err.message);
    res.status(500).json({ error: 'Error al armar el historial del motorizado' });
  }
});

/* GET /api/caja/motorizados/:id/reporte?fecha=YYYY-MM-DD
   Admin, operador y el propio motorizado ("Ver imagen" de su día);
   generar la imagen (/reporte/subida) sigue siendo solo admin. */
router.get('/motorizados/:id/reporte', async (req, res) => {
  try {
    const pool = await getPool();
    const base = await leerMotoYFecha(req, res, pool, req.query.fecha);
    if (!base) return;
    const { idMoto, fecha, motorizado } = base;

    const [ordenes, pagados, rv] = await Promise.all([
      ordenesMotosPeriodo(pool, { desde: fecha, idMoto }),
      diasPagadosMoto(pool, { desde: fecha, idMotorizado: idMoto }),
      revisionCajaDe(pool, 'moto', idMoto),
    ]);
    const dia = armarDiaMoto(ordenes, pagados[0], rv);

    res.json({
      motorizado: { id: idMoto, nombre: motorizado },
      fecha,
      resumen: dia.resumen,
      pedidos: dia.pedidos,
      totales: dia.totales,
      liquidado: liquidadoParaRol(req, dia.liquidado),
      /* D-041: el pago del día en revisión y el AJUSTE (> 0 el moto le debe a Velox) */
      caja_dia: rv.dia(fecha),
      r2: r2Habilitado(),
      reporte: r2Habilitado() ? await infoReporte('moto', idMoto, fecha) : null,
    });
  } catch (err) {
    console.error('GET /caja/motorizados/:id/reporte:', err.message);
    res.status(500).json({ error: 'Error al armar el reporte del motorizado' });
  }
});

/* POST /api/caja/motorizados/:id/reporte/subida { fecha } → PUT firmado a
   reportes-moto/<id>-<fecha>-<firma>.png */
router.post('/motorizados/:id/reporte/subida', requireRol('admin'), async (req, res) => {
  try {
    if (!r2Habilitado()) {
      return res.status(503).json({ error: 'El almacenamiento de imágenes (R2) no está configurado.' });
    }
    const pool = await getPool();
    const base = await leerMotoYFecha(req, res, pool, req.body && req.body.fecha);
    if (!base) return;
    res.json(await generarUrlSubidaReporte('moto', base.idMoto, base.fecha));
  } catch (err) {
    console.error('POST /caja/motorizados/:id/reporte/subida:', err.message);
    res.status(500).json({ error: 'No se pudo preparar la subida del reporte' });
  }
});

/* Liquidaciones ("Marcar pagado") de una tienda que tocan algún día
   del período, con sus fotos. Los días pagados antes de que existieran
   las liquidaciones (id_liquidacion NULL) no aparecen acá. */
async function liquidacionesDeTienda(pool, idTienda, desde, hasta) {
  const request = pool.request().input('id_tienda', sql.Int, idTienda);
  const filtro = filtroFecha(request, desde, hasta, 'cp.fecha_ciclo');
  const r = await request.query(`
    SELECT l.id, CONVERT(varchar, l.fecha_pago, 23) AS fecha_pago, l.dias,
           l.monto_cobrar, l.monto_devolver, l.fotos_declaradas, u.nombre AS usuario,
           (SELECT CONVERT(varchar, MIN(x.fecha_ciclo), 23) FROM caja_pagos_tiendas x WHERE x.id_liquidacion = l.id) AS primer_dia,
           (SELECT CONVERT(varchar, MAX(x.fecha_ciclo), 23) FROM caja_pagos_tiendas x WHERE x.id_liquidacion = l.id) AS ultimo_dia,
           (SELECT COUNT(*) FROM caja_pagos_tiendas_anulaciones a WHERE a.id_liquidacion = l.id) AS dias_deshechos
    FROM caja_liquidaciones_tiendas l
    LEFT JOIN usuarios u ON u.id = l.id_usuario
    WHERE l.id_tienda = @id_tienda
      AND (EXISTS (SELECT 1 FROM caja_pagos_tiendas cp WHERE cp.id_liquidacion = l.id ${filtro})
        OR EXISTS (SELECT 1 FROM caja_pagos_tiendas_anulaciones cp WHERE cp.id_liquidacion = l.id ${filtro}))
    ORDER BY l.id DESC
  `);
  const liqs = r.recordset;
  if (!liqs.length) return [];

  const fotos = await pool.request().query(`
    SELECT id, id_liquidacion, url FROM caja_liquidaciones_tiendas_fotos
    WHERE id_liquidacion IN (${liqs.map(l => parseInt(l.id, 10)).join(',')}) AND url <> ''
    ORDER BY id
  `);
  return liqs.map(l => {
    const cobrar = Number(l.monto_cobrar), devolver = Number(l.monto_devolver);
    return {
      id: l.id, fecha_pago: l.fecha_pago, dias: l.dias, usuario: l.usuario,
      primer_dia: l.primer_dia, ultimo_dia: l.ultimo_dia, dias_deshechos: l.dias_deshechos,
      monto_cobrar: cobrar, monto_devolver: devolver, neto: Math.round((cobrar - devolver) * 100) / 100,
      fotos_declaradas: l.fotos_declaradas,
      fotos: fotos.recordset.filter(f => String(f.id_liquidacion) === String(l.id)).map(f => ({ id: f.id, url: f.url })),
    };
  });
}

const MAX_FOTOS_PAGO = 5;

/* POST /api/caja/tiendas/pagar: ver PAGO DE DÍAS, más abajo (rutaPagarDias). */

/* POST /api/caja/tiendas/dias/deshacer      { id_tienda, fecha, motivo }
   POST /api/caja/motorizados/dias/deshacer  { id_motorizado, fecha, motivo }
   Solo admin. El día vuelve a pendiente: su fila (caja_pagos_tiendas /
   caja_pagos_motorizados) queda en pagado = 0, sin fecha ni liquidación
   (volver a pagarlo es el camino de siempre) y lo que tenía se copia a
   la tabla de anulaciones con quién, cuándo y por qué. Las órdenes
   pagadas solas siguen pagadas; la liquidación y sus fotos no se
   borran; Caja real deja de contar el día.
   En motos, la anulación guarda además cuánto del día era efectivo y
   cuánto Yape: Caja real saca las vías de la liquidación y las resta. */
const DESHACER_DIA = {
  tienda: {
    campoId: 'id_tienda', tabla: 'caja_pagos_tiendas', colDuenio: 'id_tienda', colDia: 'fecha_ciclo',
    cols: 'id, id_liquidacion, monto_cobrar, monto_devolver, fecha_pago',
    copiar: `INSERT INTO caja_pagos_tiendas_anulaciones
               (id_tienda, fecha_ciclo, id_liquidacion, monto_cobrar, monto_devolver, fecha_pago,
                anulado_en, id_usuario_anula, anulado_por, motivo)
             VALUES (@id, @fecha, @id_liq, @m1, @m2, @fecha_pago,
                CONVERT(datetime2(0), @ahora, 120), @id_usuario, @nombre, @motivo);`,
    limpiar: 'pagado = 0, fecha_pago = NULL, id_liquidacion = NULL, monto_cobrar = 0, monto_devolver = 0',
    montos: dia => [dia.monto_cobrar, dia.monto_devolver],
    extra: async () => ({}),
  },
  moto: {
    campoId: 'id_motorizado', tabla: 'caja_pagos_motorizados', colDuenio: 'id_motorizado', colDia: 'fecha_dia',
    cols: 'id, id_liquidacion, total_entregas, monto_cobrado, monto_a_pagar, fecha_pago',
    copiar: `INSERT INTO caja_pagos_motorizados_anulaciones
               (id_motorizado, fecha_dia, id_liquidacion, total_entregas, monto_cobrado, monto_a_pagar,
                monto_efectivo, monto_yape, fecha_pago, anulado_en, id_usuario_anula, anulado_por, motivo)
             VALUES (@id, @fecha, @id_liq, @entregas, @m1, @m2,
                @efectivo, @yape, @fecha_pago, CONVERT(datetime2(0), @ahora, 120), @id_usuario, @nombre, @motivo);`,
    limpiar: 'pagado = 0, fecha_pago = NULL, id_liquidacion = NULL, total_entregas = 0, monto_cobrado = 0, monto_a_pagar = 0',
    montos: dia => [dia.monto_cobrado, dia.monto_a_pagar],
    /* Lo cobrado del día, partido en efectivo y Yape con las órdenes que
       cubría el día (lo guardado es solo el total: el Yape es el resto,
       así efectivo + Yape = lo guardado aunque se haya editado algo) */
    extra: async (pool, id, fecha, dia) => {
      let efectivo = 0;
      for (const o of await ordenesDeMotos(pool, { desde: fecha, hasta: fecha, idMotorizado: id })) {
        if (o.dia_pagado_moto) efectivo += o.calc.en_mano_efectivo;
      }
      const cobrado = aCentimos(dia.monto_cobrado);
      efectivo = Math.min(Math.max(efectivo, 0), Math.max(cobrado, 0));
      return { entregas: dia.total_entregas || 0, efectivo: aSoles(efectivo), yape: aSoles(cobrado - efectivo) };
    },
  },
};

/* Lo aprobado de un día que se deshace deja de contar (vigente = 0): sus
   ajustes (y con todo = true, también la fila del día). Dentro de la
   transacción. */
async function anularAjustesDia(tx, lado, id, fecha, todo = false) {
  if (!id || !fecha) return;
  await new sql.Request(tx)
    .input('lado', sql.NVarChar, lado).input('id', sql.Int, id).input('fecha', sql.Date, fecha)
    .query(`UPDATE caja_liquidaciones_dias SET vigente = 0
            WHERE lado = @lado AND ${lado === 'moto' ? 'id_motorizado' : 'id_tienda'} = @id AND fecha_dia = @fecha
              AND estado = 'aprobada' AND vigente = 1 ${todo ? '' : "AND tipo = 'ajuste'"}`);
}

function rutaDeshacerDia(lado) {
  const cfg = DESHACER_DIA[lado];
  return async (req, res) => {
    const id = parseInt(req.body[cfg.campoId], 10);
    const fecha = FECHA_RE.test(req.body.fecha || '') ? req.body.fecha : '';
    const motivo = String(req.body.motivo || '').trim();
    if (!id || !fecha) return res.status(400).json({ error: 'Falta a quién o el día.' });
    if (motivo.length < 3 || motivo.length > MAX_MOTIVO_DESHACER) {
      return res.status(400).json({ error: `Escribí el motivo (de 3 a ${MAX_MOTIVO_DESHACER} caracteres).` });
    }
    let tx;
    try {
      const pool = await getPool();
      tx = new sql.Transaction(pool);
      await tx.begin();
      const r = await new sql.Request(tx)
        .input('id', sql.Int, id)
        .input('fecha', sql.Date, fecha)
        .query(`SELECT ${cfg.cols} FROM ${cfg.tabla} WITH (UPDLOCK, HOLDLOCK)
                WHERE ${cfg.colDuenio} = @id AND ${cfg.colDia} = @fecha AND pagado = 1`);
      const dia = r.recordset[0];
      if (!dia) {
        await tx.rollback(); tx = null;
        return res.status(409).json({ error: 'Ese día no está pagado (quizás otro usuario ya lo deshizo).' });
      }
      if (await diaEnRevisionEnTx(tx, lado, id, fecha)) {
        await tx.rollback(); tx = null;
        return res.status(409).json({ error: 'Ese día tiene un pago en revisión: aprobalo o rechazalo antes de deshacerlo.' });
      }
      const [m1, m2] = cfg.montos(dia);
      const extra = await cfg.extra(pool, id, fecha, dia);
      const q = new sql.Request(tx)
        .input('id', sql.Int, id)
        .input('fecha', sql.Date, fecha)
        .input('id_liq', sql.BigInt, dia.id_liquidacion)
        .input('m1', sql.Decimal(10, 2), m1)
        .input('m2', sql.Decimal(10, 2), m2)
        .input('fecha_pago', sql.DateTime2(0), dia.fecha_pago)
        .input('ahora', sql.VarChar(19), ahoraLima())
        .input('id_usuario', sql.Int, req.usuario.id)
        .input('nombre', sql.NVarChar(100), req.usuario.nombre || null)
        .input('motivo', sql.NVarChar(300), motivo);
      if (lado === 'moto') {
        q.input('entregas', sql.Int, extra.entregas)
         .input('efectivo', sql.Decimal(10, 2), extra.efectivo)
         .input('yape', sql.Decimal(10, 2), extra.yape);
      }
      await q.query(`${cfg.copiar}
        UPDATE ${cfg.tabla} SET ${cfg.limpiar} WHERE id = ${parseInt(dia.id, 10)};`);
      /* Lo aprobado de ese día (el día y sus ajustes) deja de contar */
      await anularAjustesDia(tx, lado, id, fecha, true);
      await tx.commit();
      res.json({ ok: true, fecha });
      revisarAjustesCaja(pool, [{ lado, id }]);
    } catch (err) {
      if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
      console.error(`POST /caja/${lado}/dias/deshacer:`, err.message);
      res.status(500).json({ error: 'Error al deshacer el pago del día' });
    }
  };
}
router.post('/tiendas/dias/deshacer', requireRol('admin'), rutaDeshacerDia('tienda'));
router.post('/motorizados/dias/deshacer', requireRol('admin'), rutaDeshacerDia('moto'));

/* ════════════════════════════════════════════════════════════
   FOTOS DEL PAGO (liquidaciones)
   Las mismas tres rutas de la cola de fotos que las de una orden,
   colgadas de la liquidación. Una definición por tipo de liquidación;
   Caja Tienda (D-011) y Caja de motorizados (D-012) usan el mismo código:
   · R2 activo → /evidencia/presigned + PUT directo a R2 + /foto/registrar.
   · MODO PRUEBA → /foto/local (disco) y GET /foto/:fotoId la sirve.
   Reintentos sin duplicar por idSubida (índice único filtrado).
   Tope: MAX_FOTOS_PAGO por liquidación.
   Los nombres de tabla salen solo de estas constantes, nunca del pedido.
   ════════════════════════════════════════════════════════════ */
const LIQ_TIENDA = {
  ruta: '/tiendas/liquidaciones',
  tabla: 'caja_liquidaciones_tiendas',
  tablaFotos: 'caja_liquidaciones_tiendas_fotos',
  generarUrl: generarUrlSubidaPagoTienda,
  esUrl: esUrlDePagoTienda,
  prefijoLocal: 'liquidacion',
  colDuenio: 'id_tienda',
};
const LIQ_MOTO = {
  ruta: '/motorizados/liquidaciones',
  tabla: 'caja_liquidaciones_motorizados',
  tablaFotos: 'caja_liquidaciones_motorizados_fotos',
  generarUrl: generarUrlSubidaPagoMoto,
  esUrl: esUrlDePagoMoto,
  prefijoLocal: 'liquidacion-moto',
  colDuenio: 'id_motorizado',
};

const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* null = no vino · false = vino mal · string = UUID en minúsculas
   (como leerIdSubida de routes/ordenes.js) */
function leerIdSubida(valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  return (typeof valor === 'string' && REGEX_UUID.test(valor)) ? valor.toLowerCase() : false;
}

function rutasFotosLiquidacion(cfg) {
  const { ruta, tabla, tablaFotos, prefijoLocal } = cfg;

  async function fotoPorIdSubida(pool, idSubida) {
    if (!idSubida) return null;
    const r = await pool.request()
      .input('id_subida', sql.UniqueIdentifier, idSubida)
      .query(`SELECT id, CAST(id_liquidacion AS VARCHAR(20)) AS id_liquidacion, url
              FROM ${tablaFotos} WHERE id_subida = @id_subida`);
    return r.recordset[0] || null;
  }

  async function tope(pool, id) {
    const r = await pool.request()
      .input('id', sql.BigInt, id)
      .query(`SELECT COUNT(*) AS total FROM ${tablaFotos} WHERE id_liquidacion = @id`);
    return r.recordset[0].total >= MAX_FOTOS_PAGO;
  }

  /* Inserta la foto; si otro reintento con el mismo idSubida ganó la
     carrera, devuelve esa */
  async function registrar(pool, id, url, idSubida) {
    try {
      const r = await pool.request()
        .input('id_liq',    sql.BigInt,           id)
        .input('url',       sql.NVarChar,         url)
        .input('id_subida', sql.UniqueIdentifier, idSubida || null)
        .query(`INSERT INTO ${tablaFotos} (id_liquidacion, url, id_subida)
                OUTPUT INSERTED.id VALUES (@id_liq, @url, @id_subida)`);
      return { fotoId: r.recordset[0].id, nueva: true };
    } catch (err) {
      if (idSubida && (err.number === 2601 || err.number === 2627)) {
        const existente = await fotoPorIdSubida(pool, idSubida);
        if (existente) return { fotoId: existente.id, nueva: false, existente };
      }
      throw err;
    }
  }

  /* Valida :id y que la liquidación exista; responde y devuelve null si no.
     La tienda / el moto: solo una liquidación SUYA, y para subir, solo la
     que ellos mismos subieron (la de su pago en revisión; si ya se revisó,
     la foto que estaba en la cola igual termina de subir). */
  async function leerLiquidacion(req, res, pool) {
    const id = parseInt(req.params.id, 10);
    if (!id) { res.status(400).json({ error: 'Liquidación no válida' }); return null; }
    const r = await pool.request()
      .input('id', sql.BigInt, id)
      .query(`SELECT TOP 1 ${cfg.colDuenio} AS id_duenio, origen FROM ${tabla} WHERE id = @id`);
    if (!r.recordset.length) { res.status(404).json({ error: 'Liquidación no encontrada' }); return null; }
    if (esDuenio(req)) {
      const l = r.recordset[0];
      const suya = l.id_duenio === idDuenioSesion(req);
      const subidaPorEl = l.origen === (req.usuario.rol === 'tienda' ? 'tienda' : 'moto');
      if (!suya || (req.method !== 'GET' && !subidaPorEl)) {
        res.status(403).json({ error: 'Ese pago no es tuyo' }); return null;
      }
    }
    return id;
  }

  /* POST .../:id/evidencia/presigned  Body: { contentType, idSubida } */
  router.post(`${ruta}/:id/evidencia/presigned`, async (req, res) => {
    try {
      const pool = await getPool();
      const id = await leerLiquidacion(req, res, pool);
      if (!id) return;
      if (!r2Habilitado()) {
        return res.status(503).json({ error: 'El almacenamiento de fotos todavía no está configurado.' });
      }
      const idSubida = leerIdSubida(req.body.idSubida);
      if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });

      /* Un reintento de una foto ya registrada no rebota contra el tope */
      if (!(await fotoPorIdSubida(pool, idSubida)) && await tope(pool, id)) {
        return res.status(409).json({ error: `Este pago ya tiene ${MAX_FOTOS_PAGO} fotos` });
      }
      const { uploadUrl, publicUrl } = await cfg.generarUrl(id, req.body.contentType, idSubida);
      res.json({ uploadUrl, publicUrl });
    } catch (err) {
      console.error(`POST /caja${ruta}/:id/evidencia/presigned:`, err.message);
      res.status(400).json({ error: err.message || 'Error al generar la URL de subida' });
    }
  });

  /* POST .../:id/foto/registrar  Body: { url, idSubida } — URL ya subida a R2 */
  router.post(`${ruta}/:id/foto/registrar`, async (req, res) => {
    try {
      const pool = await getPool();
      const id = await leerLiquidacion(req, res, pool);
      if (!id) return;
      const idSubida = leerIdSubida(req.body.idSubida);
      if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });
      const { url } = req.body;
      if (!url || typeof url !== 'string' || url.length > 500 || !cfg.esUrl(url, id)) {
        return res.status(400).json({ error: 'URL de foto no válida' });
      }

      const previa = await fotoPorIdSubida(pool, idSubida);
      if (previa) {
        if (previa.id_liquidacion !== String(id)) {
          return res.status(409).json({ error: 'Ese identificador de subida ya se usó para otra foto' });
        }
        return res.json({ ok: true, fotoId: previa.id, url: previa.url, repetida: true });
      }
      if (await tope(pool, id)) {
        return res.status(409).json({ error: `Este pago ya tiene ${MAX_FOTOS_PAGO} fotos` });
      }

      const reg = await registrar(pool, id, url, idSubida);
      if (!reg.nueva) {
        if (reg.existente.id_liquidacion !== String(id)) {
          return res.status(409).json({ error: 'Ese identificador de subida ya se usó para otra foto' });
        }
        return res.json({ ok: true, fotoId: reg.fotoId, url: reg.existente.url, repetida: true });
      }
      res.status(201).json({ ok: true, fotoId: reg.fotoId, url });
    } catch (err) {
      console.error(`POST /caja${ruta}/:id/foto/registrar:`, err.message);
      res.status(500).json({ error: 'Error al registrar la foto' });
    }
  });

  /* POST .../:id/foto/local?idSubida= — MODO PRUEBA (solo sin R2). El body es el JPEG. */
  router.post(`${ruta}/:id/foto/local`,
    express.raw({ type: 'image/jpeg', limit: '6mb' }),
    async (req, res) => {
      try {
        const pool = await getPool();
        if (r2Habilitado()) {
          return res.status(409).json({ error: 'R2 ya está configurado: la foto debe subirse a R2, no al disco local.' });
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'No llegó ninguna imagen (se espera un JPEG).' });
        }
        const id = await leerLiquidacion(req, res, pool);
        if (!id) return;
        const idSubida = leerIdSubida(req.query.idSubida);
        if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });

        const urlLocal = fotoId => `/api/caja${ruta}/${id}/foto/${fotoId}`;
        let reg;
        const previa = await fotoPorIdSubida(pool, idSubida);
        if (previa) {
          reg = { fotoId: previa.id, nueva: false, existente: previa };
        } else {
          if (await tope(pool, id)) {
            return res.status(409).json({ error: `Este pago ya tiene ${MAX_FOTOS_PAGO} fotos` });
          }
          reg = await registrar(pool, id, '', idSubida);
        }
        if (!reg.nueva) {
          if (reg.existente.id_liquidacion !== String(id)) {
            return res.status(409).json({ error: 'Ese identificador de subida ya se usó para otra foto' });
          }
          if (existeFoto(id, reg.fotoId, prefijoLocal) && reg.existente.url) {
            return res.json({ ok: true, fotoId: reg.fotoId, url: reg.existente.url, modo: 'local', repetida: true });
          }
        }

        try {
          await guardarFoto(id, reg.fotoId, req.body, prefijoLocal);
        } catch (errDisco) {
          if (reg.nueva) {
            await pool.request().input('id', sql.BigInt, reg.fotoId)
              .query(`DELETE FROM ${tablaFotos} WHERE id = @id`);
          }
          throw errDisco;
        }
        await pool.request()
          .input('id',  sql.BigInt,   reg.fotoId)
          .input('url', sql.NVarChar, urlLocal(reg.fotoId))
          .query(`UPDATE ${tablaFotos} SET url = @url WHERE id = @id`);

        res.status(reg.nueva ? 201 : 200).json({ ok: true, fotoId: reg.fotoId, url: urlLocal(reg.fotoId), modo: 'local' });
      } catch (err) {
        console.error(`POST /caja${ruta}/:id/foto/local:`, err.message);
        res.status(500).json({ error: 'Error al guardar la foto' });
      }
    }
  );

  /* GET .../:id/foto/:fotoId — sirve la foto local (modo prueba), con
     sesión de gestor (todo /caja lo exige) */
  router.get(`${ruta}/:id/foto/:fotoId`, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const fotoId = parseInt(req.params.fotoId, 10);
      if (!id || !fotoId) return res.status(400).json({ error: 'Identificador no válido' });
      const pool = await getPool();
      if (esDuenio(req) && !(await leerLiquidacion(req, res, pool))) return;
      const r = await pool.request()
        .input('id', sql.BigInt, fotoId).input('id_liq', sql.BigInt, id)
        .query(`SELECT TOP 1 1 AS x FROM ${tablaFotos} WHERE id = @id AND id_liquidacion = @id_liq`);
      if (!r.recordset.length || !existeFoto(id, fotoId, prefijoLocal)) {
        return res.status(404).json({ error: 'Foto no encontrada' });
      }
      res.sendFile(rutaArchivo(id, fotoId, prefijoLocal));
    } catch (err) {
      console.error(`GET /caja${ruta}/:id/foto/:fotoId:`, err.message);
      res.status(500).json({ error: 'Error al obtener la foto' });
    }
  });
}
rutasFotosLiquidacion(LIQ_TIENDA);
rutasFotosLiquidacion(LIQ_MOTO);

/* ════════════════════════════════════════════════════════════
   LIQUIDEZ DIARIA
   Teórica y en vivo, con el motor, por fecha de reparto: qué dejó cada
   día si todo se liquidara. No representa pagos: lo ya pagado no se
   congela acá, eso es la Caja real.
   Las vías son cómo pagó el cliente (y el prepago, según su método):
   cuentan aunque el moto todavía no haya rendido. Lo que las tiendas le
   pagan a Velox al liquidar no se cuenta, sería doble conteo.
   GET /api/caja/liquidez?desde=&hasta= (solo "desde" = ese día)
   ════════════════════════════════════════════════════════════ */
router.get('/liquidez', async (req, res) => {
  try {
    const pool = await getPool();
    const { desde, hasta } = leerFiltros(req.query);
    const ordenes = await ordenesCaja(pool, { desde, hasta });

    const nuevo = () => ({
      pedidos: 0, delivery: 0, pago_motos: 0, retenido: 0,
      efectivo: 0, yape: 0, deposito: 0, prepago_sin_metodo: 0,
    });
    const sumar = (a, c) => {
      a.pedidos    += 1;
      a.delivery   += c.delivery;
      a.pago_motos += c.pago_moto;
      a.retenido   += c.retenido;
      for (const k of Object.keys(c.vias)) a[k] += c.vias[k];
    };
    const enSoles = a => ({
      pedidos: a.pedidos,
      delivery: aSoles(a.delivery), pago_motos: aSoles(a.pago_motos),
      ganancia: aSoles(a.delivery - a.pago_motos), retenido: aSoles(a.retenido),
      efectivo: aSoles(a.efectivo), yape: aSoles(a.yape), deposito: aSoles(a.deposito),
      prepago_sin_metodo: aSoles(a.prepago_sin_metodo),
    });

    const porDia = new Map();
    const total = nuevo();
    for (const o of ordenes) {
      if (!porDia.has(o.fecha)) porDia.set(o.fecha, nuevo());
      sumar(porDia.get(o.fecha), o.calc);
      sumar(total, o.calc);
    }

    res.json({
      dias: [...porDia.keys()].sort().reverse().map(fecha => ({ fecha, ...enSoles(porDia.get(fecha)) })),
      totales: enSoles(total),
      cuadre: cuadreCaja(ordenes),
    });
  } catch (err) {
    console.error('GET /caja/liquidez:', err.message);
    res.status(500).json({ error: 'Error al obtener la liquidez' });
  }
});

/* ════════════════════════════════════════════════════════════
   CAJA REAL (Velox)
   Plata que YA cambió de mano. Lo liquidado va por su FECHA DE PAGO y
   con los montos guardados; Pago Velox y prepagos no tienen otra fecha
   que la de reparto.
   · Días del moto pagados antes de las liquidaciones: su monto_cobrado
     salió de la regla vieja, que sumaba toda la plata cobrada, Pago
     Velox incluido. Por eso ese Pago Velox no se vuelve a sumar por
     pedido, y sus vías quedan "sin desglose".
   · Prepagos de órdenes no cobrables: línea aparte, fuera del cuadre.
   · Lo que las tiendas pagan al liquidar entra al neto de tiendas pero
     no a las vías.
   GET /api/caja/real?desde=&hasta= (solo "desde" = ese día)
   ════════════════════════════════════════════════════════════ */
router.get('/real', async (req, res) => {
  try {
    const pool = await getPool();
    const { desde, hasta } = leerFiltros(req.query);

    const reqT = pool.request();
    const fT = filtroFecha(reqT, desde, hasta, 'CAST(ISNULL(cp.fecha_pago, cp.fecha_ciclo) AS DATE)');
    const t = (await reqT.query(`
      SELECT ISNULL(SUM(cp.monto_cobrar), 0) AS cobrar, ISNULL(SUM(cp.monto_devolver), 0) AS devolver
      FROM caja_pagos_tiendas cp WHERE cp.pagado = 1 ${fT}
    `)).recordset[0];

    const reqM = pool.request();
    const fM = filtroFecha(reqM, desde, hasta, 'CAST(ISNULL(cm.fecha_pago, cm.fecha_dia) AS DATE)');
    const m = (await reqM.query(`
      SELECT ISNULL(SUM(cm.monto_cobrado), 0) AS cobrado, ISNULL(SUM(cm.monto_a_pagar), 0) AS a_pagar,
             ISNULL(SUM(CASE WHEN cm.id_liquidacion IS NULL THEN cm.monto_cobrado ELSE 0 END), 0) AS sin_desglose
      FROM caja_pagos_motorizados cm WHERE cm.pagado = 1 ${fM}
    `)).recordset[0];

    const reqL = pool.request();
    const fL = filtroFecha(reqL, desde, hasta, 'l.fecha_pago');
    /* Las vías salen de la liquidación; un día deshecho resta lo suyo en
       la misma fecha de pago (caja_pagos_motorizados_anulaciones) */
    const l = (await reqL.query(`
      SELECT ISNULL(SUM(l.monto_efectivo), 0)
               - ISNULL((SELECT SUM(a.monto_efectivo) FROM caja_pagos_motorizados_anulaciones a
                         JOIN caja_liquidaciones_motorizados l ON l.id = a.id_liquidacion
                         WHERE l.estado = 'aprobada' ${fL}), 0) AS efectivo,
             ISNULL(SUM(l.monto_yape), 0)
               - ISNULL((SELECT SUM(a.monto_yape) FROM caja_pagos_motorizados_anulaciones a
                         JOIN caja_liquidaciones_motorizados l ON l.id = a.id_liquidacion
                         WHERE l.estado = 'aprobada' ${fL}), 0) AS yape
      FROM caja_liquidaciones_motorizados l WHERE l.estado = 'aprobada' ${fL}
    `)).recordset[0];

    /* AJUSTES aprobados y vigentes (caja-revision.js), por la fecha de pago
       de su liquidación. Los del moto no tienen vías: "sin desglose". */
    const ajustes = { tienda: 0, moto: 0 };
    for (const [lado, tablaLiq] of [['tienda', 'caja_liquidaciones_tiendas'], ['moto', 'caja_liquidaciones_motorizados']]) {
      const reqA = pool.request().input('lado', sql.NVarChar, lado);
      const fA = filtroFecha(reqA, desde, hasta, 'l.fecha_pago');
      const a = (await reqA.query(`
        SELECT ISNULL(SUM(d.saldo), 0) AS saldo
        FROM caja_liquidaciones_dias d JOIN ${tablaLiq} l ON l.id = d.id_liquidacion
        WHERE d.lado = @lado AND d.tipo = 'ajuste' AND d.estado = 'aprobada' AND d.vigente = 1 ${fA}
      `)).recordset[0];
      ajustes[lado] = aCentimos(a.saldo);
    }

    /* Pagos orden por orden (caja_pagos_ordenes), por su fecha de pago
       y con lo guardado, igual que los días */
    const reqO = pool.request();
    const fO = filtroFecha(reqO, desde, hasta, 'p.fecha_pago');
    const po = (await reqO.query(`
      SELECT ISNULL(SUM(CASE WHEN p.lado = 'tienda' THEN p.saldo ELSE 0 END), 0) AS tiendas,
             ISNULL(SUM(CASE WHEN p.lado = 'moto' THEN p.en_mano_efectivo ELSE 0 END), 0) AS efectivo,
             ISNULL(SUM(CASE WHEN p.lado = 'moto' THEN p.en_mano_yape ELSE 0 END), 0) AS yape,
             ISNULL(SUM(CASE WHEN p.lado = 'moto' THEN p.pago_moto ELSE 0 END), 0) AS a_pagar
      FROM caja_pagos_ordenes p WHERE p.anulado_en IS NULL AND p.estado = 'aprobado' ${fO}
    `)).recordset[0];

    let pagoVelox = 0;
    for (const o of await ordenesCaja(pool, { desde, hasta })) {
      if (!o.dia_moto_sin_liquidacion) pagoVelox += o.calc.directo_velox;
    }

    let prepagos = 0, prepagosAparte = 0;
    const vias = {
      efectivo: aCentimos(l.efectivo) + aCentimos(po.efectivo), yape: aCentimos(l.yape) + aCentimos(po.yape),
      deposito: pagoVelox, prepago_sin_metodo: 0,
    };
    for (const p of await ordenesPrepagadas(pool, { desde, hasta })) {
      if (p.cobrable) prepagos += p.monto;
      else prepagosAparte += p.monto;
      vias[p.via] += p.monto;
    }

    const netoTiendas = aCentimos(t.cobrar) - aCentimos(t.devolver) + aCentimos(po.tiendas) + ajustes.tienda;
    const netoMotos   = aCentimos(m.cobrado) - aCentimos(m.a_pagar)
      + aCentimos(po.efectivo) + aCentimos(po.yape) - aCentimos(po.a_pagar) + ajustes.moto;
    const sinDesglose = aCentimos(m.sin_desglose) + ajustes.moto;
    res.json({
      neto_motorizados: aSoles(netoMotos),
      neto_tiendas: aSoles(netoTiendas),
      pago_velox: aSoles(pagoVelox),
      prepagos: aSoles(prepagos),
      prepagos_no_cobrables: aSoles(prepagosAparte),
      caja_real: aSoles(netoMotos + netoTiendas + pagoVelox + prepagos + prepagosAparte),
      ajustes_tiendas: aSoles(ajustes.tienda),
      ajustes_motorizados: aSoles(ajustes.moto),
      vias: {
        efectivo: aSoles(vias.efectivo), yape: aSoles(vias.yape), deposito: aSoles(vias.deposito),
        prepago_sin_metodo: aSoles(vias.prepago_sin_metodo),
        sin_desglose: aSoles(sinDesglose),
        total: aSoles(vias.efectivo + vias.yape + vias.deposito + vias.prepago_sin_metodo + sinDesglose),
      },
    });
  } catch (err) {
    console.error('GET /caja/real:', err.message);
    res.status(500).json({ error: 'Error al calcular la caja real' });
  }
});

/* ════════════════════════════════════════════════════════════
   CAJA DE MOTORIZADOS
   Mismo patrón que Caja Tienda. Saldo del moto = plata que pasó por
   sus manos (efectivo + Yape) − su pago por los viajes; Pago Velox y
   Pago tienda no suman. > 0 nos debe · < 0 le debemos.
   "Pagado" es por moto y por día (caja_pagos_motorizados.fecha_dia =
   fecha de reparto). Pendiente = en vivo, con el motor. Día pagado =
   el saldo guardado (monto_cobrado − monto_a_pagar).
   Un día con órdenes en proceso no se puede liquidar: si se liquidara,
   el moto ya no podría cerrarlas (ver bloqueoPorResolverEnDiaPagado).
   ════════════════════════════════════════════════════════════ */
async function diasPagadosMoto(pool, { desde, hasta, idMotorizado }) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta, 'cm.fecha_dia');
  let fMoto = '';
  if (idMotorizado) {
    request.input('id_motorizado', sql.Int, idMotorizado);
    fMoto = 'AND cm.id_motorizado = @id_motorizado';
  }
  const r = await request.query(`
    SELECT cm.id_motorizado, m.nombre AS motorizado,
           CONVERT(varchar, cm.fecha_dia, 23) AS fecha,
           CONVERT(varchar, cm.fecha_pago, 23) AS fecha_pago,
           cm.monto_cobrado, cm.monto_a_pagar
    FROM caja_pagos_motorizados cm
    JOIN motorizados m ON m.id = cm.id_motorizado
    WHERE cm.pagado = 1 ${fFecha} ${fMoto}
    ORDER BY cm.fecha_dia DESC
  `);
  return r.recordset.map(d => ({ ...d, saldo: aCentimos(d.monto_cobrado) - aCentimos(d.monto_a_pagar) }));
}

/* Días con órdenes en proceso: Set 'idMoto|fecha' */
async function diasAbiertosMoto(pool, { desde, hasta, idMotorizado }) {
  const request = pool.request();
  const fFecha = filtroFecha(request, desde, hasta);
  let fMoto = 'AND o.id_motorizado IS NOT NULL';
  if (idMotorizado) {
    request.input('id_motorizado', sql.Int, idMotorizado);
    fMoto = 'AND o.id_motorizado = @id_motorizado';
  }
  const r = await request.query(`
    SELECT DISTINCT o.id_motorizado, CONVERT(varchar, o.fecha_reparto, 23) AS fecha
    FROM ordenes o
    WHERE o.estado = 'en-proceso' ${fFecha} ${fMoto}
  `);
  return new Set(r.recordset.map(d => `${d.id_motorizado}|${d.fecha}`));
}

const ordenesDeMotos = async (pool, filtros) =>
  (await ordenesCaja(pool, filtros)).filter(o => o.id_motorizado);

function saldoVivoMotoPorDia(ordenes) {
  const m = new Map();
  for (const o of ordenes) {
    if (!o.dia_pagado_moto) continue;
    const k = `${o.id_motorizado}|${o.fecha}`;
    m.set(k, (m.get(k) || 0) + o.calc.saldo_moto);
  }
  return m;
}

/* GET /api/caja/motorizados?desde=&hasta=&estado=pendientes|pagados|todos
   Resumen por moto + KPIs (siempre sobre lo pendiente del período). */
router.get('/motorizados', async (req, res) => {
  try {
    const pool = await getPool();
    const { desde, hasta, estado, sentido } = leerFiltros(req.query);
    const ordenes = await ordenesDeMotos(pool, { desde, hasta });
    const pagados = await diasPagadosMoto(pool, { desde, hasta });
    const abiertos = await diasAbiertosMoto(pool, { desde, hasta });
    /* La pestaña de cada día (9/12), como en tiendas */
    const clases = await clasesDiasLista(pool, 'moto', ordenes, { desde, hasta });
    const claseDe = (id, fecha) => clases.get(`${id}|${fecha}`) || SIN_CLASE;
    const pagadaPestana = o => o.pagado_moto || claseDe(o.id_motorizado, o.fecha).sin_saldo;

    const porMoto = new Map();
    const motoDe = (id, motorizado) => {
      if (!porMoto.has(id)) {
        porMoto.set(id, {
          id, motorizado,
          pedidos: 0, efectivo: 0, yape: 0, pago: 0, saldo: 0,
          saldo_pendiente: 0, saldo_liquidable: 0,
          dias_pendientes: new Set(), dias_abiertos: new Set(), dias_pagados: new Set(), dias_pagables: new Set(),
          ajuste: 0, dias_difieren: 0, medios_por_definir: 0, ultimo_pago: null, visible: false,
        });
      }
      return porMoto.get(id);
    };
    for (const o of ordenes) {
      const t = motoDe(o.id_motorizado, o.motorizado);
      if (o.pago_orden_moto && (!t.ultimo_pago || o.pago_orden_moto.fecha_pago > t.ultimo_pago)) t.ultimo_pago = o.pago_orden_moto.fecha_pago;
      if (!o.pagado_moto) {
        t.saldo_pendiente += o.calc.saldo_moto;
        if (abiertos.has(`${o.id_motorizado}|${o.fecha}`)) t.dias_abiertos.add(o.fecha);
        else t.saldo_liquidable += o.calc.saldo_moto;
      }
    }
    /* Días: pendientes (NO, en revisión, AJUSTE), pagados (SÍ, sin saldo) */
    const nombres = new Map(ordenes.map(o => [o.id_motorizado, o.motorizado]));
    for (const d of pagados) if (!nombres.has(d.id_motorizado)) nombres.set(d.id_motorizado, d.motorizado);
    for (const [k, c] of clases) {
      const id = parseInt(k, 10), fecha = k.slice(k.indexOf('|') + 1);
      if (!nombres.has(id)) continue;
      const t = motoDe(id, nombres.get(id));
      if (c.en_pendientes) t.dias_pendientes.add(fecha);
      if (c.en_pagados) t.dias_pagados.add(fecha);
      if (c.pagable) t.dias_pagables.add(fecha);
      t.ajuste += c.ajuste;
    }
    const filtroPestana = o => estado === 'todos' || (estado === 'pagados') === pagadaPestana(o);
    for (const o of ordenes.filter(filtroPestana)) {
      const t = porMoto.get(o.id_motorizado);
      t.visible = true;
      t.pedidos  += 1;
      t.efectivo += o.calc.en_mano_efectivo;
      t.yape     += o.calc.en_mano_yape;
      t.pago     += o.calc.pago_moto;
      if (o.calc.medio_por_definir) t.medios_por_definir++;
      t.saldo += saldoListaMoto(o);
    }
    const vivo = saldoVivoMotoPorDia(ordenes);
    for (const d of pagados) {
      const t = motoDe(d.id_motorizado, d.motorizado);
      t.dias_pagados.add(d.fecha);
      if (d.fecha_pago && (!t.ultimo_pago || d.fecha_pago > t.ultimo_pago)) t.ultimo_pago = d.fecha_pago;
      if (estado === 'pendientes') continue;
      t.visible = true;
      t.saldo += d.saldo;
      if ((vivo.get(`${d.id_motorizado}|${d.fecha}`) || 0) !== d.saldo) t.dias_difieren++;
    }
    for (const t of porMoto.values()) {
      if (estado === 'pendientes') {
        t.visible = t.dias_pendientes.size > 0;
        t.saldo += t.ajuste;
      } else if (estado === 'pagados') {
        t.visible = t.dias_pagados.size > 0;
      }
    }

    /* Con "Por cobrar" / "Por pagar", los indicadores miran solo esos motos */
    let porCobrar = 0, porPagar = 0, alDia = 0, conSaldo = 0;
    for (const t of porMoto.values()) {
      if (sentido && sentidoDe(t.saldo_pendiente) !== sentido) continue;
      if (t.saldo_pendiente > 0)      { porCobrar += t.saldo_pendiente; conSaldo++; }
      else if (t.saldo_pendiente < 0) { porPagar  -= t.saldo_pendiente; conSaldo++; }
      else alDia++;
    }

    res.json({
      kpis: {
        por_cobrar: aSoles(porCobrar), por_pagar: aSoles(porPagar),
        posicion_neta: aSoles(porCobrar - porPagar),
        al_dia: alDia, con_saldo: conSaldo, sentido,
      },
      motorizados: [...porMoto.values()].filter(t => t.visible).map(t => ({
        id: t.id, motorizado: t.motorizado, pedidos: t.pedidos,
        efectivo: aSoles(t.efectivo), yape: aSoles(t.yape), pago: aSoles(t.pago), saldo: aSoles(t.saldo),
        saldo_pendiente: aSoles(t.saldo_pendiente), saldo_liquidable: aSoles(t.saldo_liquidable),
        dias_pendientes: t.dias_pendientes.size, dias_abiertos: t.dias_abiertos.size,
        /* los que se pueden "Marcar pagado" (con saldo, sin órdenes en proceso ni revisión) */
        dias_liquidables: t.dias_pagables.size,
        dias_pagados: t.dias_pagados.size, dias_difieren: t.dias_difieren,
        medios_por_definir: t.medios_por_definir,
        estado: t.dias_pendientes.size ? 'pendiente' : 'pagado',
        ultimo_pago: t.ultimo_pago,
        sentido: sentidoDe(t.saldo),
      })),
    });
  } catch (err) {
    console.error('GET /caja/motorizados:', err.message);
    res.status(500).json({ error: 'Error al obtener la caja de motorizados' });
  }
});

/* Pagos registrados de un moto que tocan algún día del período, con
   sus fotos. Los días pagados antes de esto no tienen liquidación. */
async function liquidacionesDeMoto(pool, idMoto, desde, hasta) {
  const request = pool.request().input('id_moto', sql.Int, idMoto);
  const filtro = filtroFecha(request, desde, hasta, 'cm.fecha_dia');
  const r = await request.query(`
    SELECT l.id, CONVERT(varchar, l.fecha_pago, 23) AS fecha_pago, l.dias,
           l.monto_cobrado, l.monto_a_pagar, l.monto_efectivo, l.monto_yape,
           l.fotos_declaradas, u.nombre AS usuario,
           (SELECT CONVERT(varchar, MIN(x.fecha_dia), 23) FROM caja_pagos_motorizados x WHERE x.id_liquidacion = l.id) AS primer_dia,
           (SELECT CONVERT(varchar, MAX(x.fecha_dia), 23) FROM caja_pagos_motorizados x WHERE x.id_liquidacion = l.id) AS ultimo_dia
    FROM caja_liquidaciones_motorizados l
    LEFT JOIN usuarios u ON u.id = l.id_usuario
    WHERE l.id_motorizado = @id_moto
      AND EXISTS (SELECT 1 FROM caja_pagos_motorizados cm WHERE cm.id_liquidacion = l.id ${filtro})
    ORDER BY l.id DESC
  `);
  const liqs = r.recordset;
  if (!liqs.length) return [];
  const fotos = await pool.request().query(`
    SELECT id, id_liquidacion, url FROM caja_liquidaciones_motorizados_fotos
    WHERE id_liquidacion IN (${liqs.map(l => parseInt(l.id, 10)).join(',')}) AND url <> ''
    ORDER BY id
  `);
  return liqs.map(l => ({
    id: l.id, fecha_pago: l.fecha_pago, dias: l.dias, usuario: l.usuario,
    primer_dia: l.primer_dia, ultimo_dia: l.ultimo_dia,
    monto_efectivo: Number(l.monto_efectivo), monto_yape: Number(l.monto_yape),
    monto_a_pagar: Number(l.monto_a_pagar),
    neto: aSoles(aCentimos(l.monto_cobrado) - aCentimos(l.monto_a_pagar)),
    fotos_declaradas: l.fotos_declaradas,
    fotos: fotos.recordset.filter(f => String(f.id_liquidacion) === String(l.id)).map(f => ({ id: f.id, url: f.url })),
  }));
}

/* GET /api/caja/motorizados/:id/detalle?desde=&hasta=&estado=
   Por pedido, con los totales al pie. */
router.get('/motorizados/:id/detalle', async (req, res) => {
  try {
    const idMoto = idDuenioDe(req, req.params.id);
    if (!idMoto) return res.status(400).json({ error: 'Motorizado no válido' });
    const pool = await getPool();
    const { desde, hasta, estado } = leerFiltros(req.query);
    const todas = await ordenesDeMotos(pool, { desde, hasta, idMotorizado: idMoto });
    const ordenes = filtrarPorPago(todas, estado, 'pagado_moto');

    const tot = { efectivo: 0, yape: 0, pago: 0, saldo: 0 };
    const pedidos = ordenes.map(o => {
      const c = o.calc;
      tot.efectivo += c.en_mano_efectivo;
      tot.yape     += c.en_mano_yape;
      tot.pago     += c.pago_moto;
      tot.saldo    += saldoListaMoto(o);
      return {
        id: o.id, codigo: o.codigo, fecha: o.fecha, estado: o.estado, tienda: o.tienda,
        dest_nombre: o.dest_nombre, metodo_pago: o.metodo_pago, medio_pago: o.medio_pago,
        cobrado: (o.estado === 'entregado' && o.metodo_pago === 'contraentrega') ? Number(o.monto_cobrado) : 0,
        en_mano: aSoles(c.en_mano_moto), pago_moto: aSoles(c.pago_moto), saldo: aSoles(c.saldo_moto),
        pago: o.pagado_moto ? 'PAGADO' : 'pendiente',
        pago_detalle: pagoParaDetalle(o, 'moto'),
        pago_revision: revisionParaDetalle(o, 'moto'),
        pago_rechazo: rechazoOrdenParaDetalle(o, 'moto'),
        dia_pagado: o.dia_pagado_moto, fecha_pago: o.fecha_pago_moto,
      };
    });

    const vivo = saldoVivoMotoPorDia(todas);
    let dias_pagados = [];
    if (estado !== 'pendientes') {
      dias_pagados = (await diasPagadosMoto(pool, { desde, hasta, idMotorizado: idMoto })).map(d => {
        const hoy = vivo.get(`${idMoto}|${d.fecha}`) || 0;
        tot.saldo += d.saldo;
        return {
          fecha: d.fecha, fecha_pago: d.fecha_pago,
          saldo_pagado: aSoles(d.saldo), saldo_hoy: aSoles(hoy), difiere: hoy !== d.saldo,
        };
      });
    }
    const abiertos = await diasAbiertosMoto(pool, { desde, hasta, idMotorizado: idMoto });
    const pendientes = new Set(todas.filter(o => !o.pagado_moto).map(o => o.fecha));

    res.json({
      pedidos,
      dias_pagados,
      dias_abiertos: [...pendientes].filter(f => abiertos.has(`${idMoto}|${f}`)).sort(),
      totales: {
        pedidos: pedidos.length,
        efectivo: aSoles(tot.efectivo), yape: aSoles(tot.yape), pago: aSoles(tot.pago), saldo: aSoles(tot.saldo),
      },
      liquidaciones: (estado === 'pendientes' || req.query.liq === '0') ? [] : await liquidacionesDeMoto(pool, idMoto, desde, hasta),
    });
  } catch (err) {
    console.error('GET /caja/motorizados/:id/detalle:', err.message);
    res.status(500).json({ error: 'Error al obtener el detalle del motorizado' });
  }
});

/* ════════════════════════════════════════════════════════════
   PAGO DE DÍAS: "Marcar pagado" (un día, el período o toda la deuda) y
   el pago de un AJUSTE, para tiendas y motos (D-039, D-040, D-041).
   · Un gestor (admin / operador) paga con SU contraseña → el día queda
     pagado (SÍ) en el momento, como siempre.
   · La tienda / el moto paga lo que le debe a Velox con SU contraseña →
     la liquidación nace "pendiente" (EN REVISIÓN) y sus días quedan
     reservados en caja_liquidaciones_dias; caja_pagos_* recién se
     escribe cuando un gestor la aprueba (POST /revision/aprobar), con lo
     que pagaron. Si el día cambió en el medio, la diferencia queda como
     AJUSTE (caja-revision.js).
   Cada liquidación nueva guarda sus días (caja_liquidaciones_dias) con
   lo que se guarda en el día. PAGO_DIAS dice, por lado, qué columnas son.
   ════════════════════════════════════════════════════════════ */
const PAGO_DIAS = {
  tienda: {
    cfg: () => LADOS_DIA.tienda, campoId: 'id_tienda', falta: 'Falta la tienda',
    /* lo que se guarda de un día: [columna, 'dec' (céntimos) | 'int', valor] */
    diaCols: d => [['monto_cobrar', 'dec', d.cobrar], ['monto_devolver', 'dec', d.devolver]],
    liqCols: ['monto_cobrar', 'monto_devolver'],
    pagosCols: ['monto_cobrar', 'monto_devolver'],
    /* un ajuste del día: > 0 se cobra, < 0 se devuelve */
    diaDeAjuste: a => ({ cobrar: Math.max(a, 0), devolver: Math.max(-a, 0) }),
    yaPagado: 'Otro usuario acaba de marcar pagado un día de esta tienda. Revisa y vuelve a intentar.',
  },
  moto: {
    cfg: () => LADOS_DIA.moto, campoId: 'id_motorizado', falta: 'Falta el motorizado',
    diaCols: d => [
      ['total_entregas', 'int', d.entregas], ['monto_cobrado', 'dec', d.cobrado], ['monto_a_pagar', 'dec', d.a_pagar],
      ['monto_efectivo', 'dec', d.efectivo], ['monto_yape', 'dec', d.yape],
    ],
    liqCols: ['monto_cobrado', 'monto_a_pagar', 'monto_efectivo', 'monto_yape'],
    pagosCols: ['total_entregas', 'monto_a_pagar', 'monto_cobrado'],
    /* El ajuste del moto no tiene vías: va a Caja real "sin desglose" */
    diaDeAjuste: a => ({ entregas: 0, cobrado: Math.max(a, 0), a_pagar: Math.max(-a, 0), efectivo: 0, yape: 0 }),
    yaPagado: 'Otro usuario acaba de marcar pagado un día de este motorizado. Revisa y vuelve a intentar.',
  },
};

function tipoSqlCol(t) { return t === 'int' ? sql.Int : sql.Decimal(10, 2); }
function valorCol(t, v) { return t === 'int' ? (v || 0) : aSoles(v || 0); }

/* Crea la liquidación y sus días (dentro de la transacción). porDia =
   Map fecha → lo que se guarda del día; saldos = Map fecha → saldo. */
async function insertarLiquidacion(tx, lado, { id, desde, hasta, porDia, saldos, tipo, estado, origen, fotos, req, hoy }) {
  const P = PAGO_DIAS[lado];
  const cfg = P.cfg();
  const tot = {};
  for (const d of porDia.values()) {
    for (const [col, t, v] of P.diaCols(d)) if (P.liqCols.includes(col)) tot[col] = { t, v: ((tot[col] && tot[col].v) || 0) + (v || 0) };
  }
  const q = new sql.Request(tx)
    .input('id', sql.Int, id)
    .input('desde', sql.Date, desde || null)
    .input('hasta', sql.Date, hasta || null)
    .input('dias', sql.Int, porDia.size)
    .input('hoy', sql.Date, hoy)
    .input('fotos', sql.Int, fotos)
    .input('id_usuario', sql.Int, req.usuario.id)
    .input('usuario', sql.NVarChar(100), (req.usuario.nombre || '').slice(0, 100) || null)
    .input('estado', sql.NVarChar, estado)
    .input('origen', sql.NVarChar, origen)
    .input('tipo', sql.NVarChar, tipo);
  P.liqCols.forEach((col, i) => q.input(`l${i}`, sql.Decimal(10, 2), aSoles((tot[col] && tot[col].v) || 0)));
  const r = await q.query(`
    INSERT INTO ${cfg.tablaLiq}
      (${cfg.colDuenio}, desde, hasta, dias, ${P.liqCols.join(', ')}, fecha_pago, fotos_declaradas, id_usuario,
       estado, origen, tipo, usuario_nombre)
    OUTPUT INSERTED.id
    VALUES (@id, @desde, @hasta, @dias, ${P.liqCols.map((_, i) => `@l${i}`).join(', ')}, @hoy, @fotos, @id_usuario,
            @estado, @origen, @tipo, @usuario)
  `);
  const idLiq = r.recordset[0].id;
  for (const [fecha, d] of porDia) {
    const cols = P.diaCols(d);
    const qd = new sql.Request(tx)
      .input('lado', sql.NVarChar, lado).input('id_liq', sql.BigInt, idLiq)
      .input('id_tienda', sql.Int, lado === 'tienda' ? id : null)
      .input('id_moto', sql.Int, lado === 'moto' ? id : null)
      .input('fecha', sql.Date, fecha).input('tipo', sql.NVarChar, tipo).input('estado', sql.NVarChar, estado)
      .input('saldo', sql.Decimal(10, 2), aSoles(saldos.get(fecha) || 0));
    cols.forEach(([, t, v], i) => qd.input(`c${i}`, tipoSqlCol(t), valorCol(t, v)));
    await qd.query(`
      INSERT INTO caja_liquidaciones_dias
        (lado, id_liquidacion, id_tienda, id_motorizado, fecha_dia, tipo, estado, saldo, ${cols.map(c => c[0]).join(', ')})
      VALUES (@lado, @id_liq, @id_tienda, @id_moto, @fecha, @tipo, @estado, @saldo, ${cols.map((_, i) => `@c${i}`).join(', ')})
    `);
  }
  return idLiq;
}

/* Marca el día pagado en caja_pagos_* (como siempre). valores = {col:
   valor} con las columnas de pagosCols. 0 = el día ya estaba pagado. */
async function guardarDiaEnPagos(tx, lado, id, fecha, valores, hoy, idLiq) {
  const P = PAGO_DIAS[lado];
  const cfg = P.cfg();
  const tipos = Object.fromEntries(P.diaCols({}).map(([c, t]) => [c, t]));
  const q = new sql.Request(tx)
    .input('id', sql.Int, id).input('fecha', sql.Date, fecha)
    .input('hoy', sql.Date, hoy).input('id_liq', sql.BigInt, idLiq);
  P.pagosCols.forEach((col, i) => q.input(`p${i}`, tipoSqlCol(tipos[col]), valores[col] === undefined ? 0 : valores[col]));
  const sets = P.pagosCols.map((c, i) => `${c} = @p${i}`).join(', ');
  const r = await q.query(`
    IF EXISTS (SELECT 1 FROM ${cfg.tablaPagos} WITH (UPDLOCK, HOLDLOCK)
               WHERE ${cfg.colDuenio} = @id AND ${cfg.colDia} = @fecha)
    BEGIN
      UPDATE ${cfg.tablaPagos}
      SET pagado = 1, fecha_pago = @hoy, id_liquidacion = @id_liq, ${sets}
      WHERE ${cfg.colDuenio} = @id AND ${cfg.colDia} = @fecha AND pagado = 0;
      SELECT @@ROWCOUNT AS filas;
    END
    ELSE
    BEGIN
      INSERT INTO ${cfg.tablaPagos} (${cfg.colDuenio}, ${cfg.colDia}, ${P.pagosCols.join(', ')}, pagado, fecha_pago, id_liquidacion)
      VALUES (@id, @fecha, ${P.pagosCols.map((_, i) => `@p${i}`).join(', ')}, 1, @hoy, @id_liq);
      SELECT 1 AS filas;
    END
  `);
  return r.recordset[0].filas;
}

/* ¿Ese día tiene un pago en revisión? (con bloqueo, en la transacción) */
async function diaEnRevisionEnTx(tx, lado, id, fecha) {
  const r = await new sql.Request(tx)
    .input('lado', sql.NVarChar, lado).input('id', sql.Int, id).input('fecha', sql.Date, fecha)
    .query(`SELECT TOP 1 1 AS x FROM caja_liquidaciones_dias WITH (UPDLOCK, HOLDLOCK)
            WHERE lado = @lado AND ${lado === 'moto' ? 'id_motorizado' : 'id_tienda'} = @id
              AND fecha_dia = @fecha AND estado = 'pendiente'`);
  return r.recordset.length > 0;
}

/* Lo que se guarda de cada día de pg (el de pagableDias), como {col: valor} */
function valoresDia(lado, d) {
  const o = {};
  for (const [c, t, v] of PAGO_DIAS[lado].diaCols(d)) o[c] = valorCol(t, v);
  return o;
}

const origenDe = req => (req.usuario.rol === 'tienda' ? 'tienda' : req.usuario.rol === 'motorizado' ? 'moto' : 'gestor');
function leerFotosPago(req, res) {
  const fotos = Number(req.body.fotos);
  if (!Number.isInteger(fotos) || fotos < 1 || fotos > MAX_FOTOS_PAGO) {
    res.status(400).json({ error: `Falta la foto del pago (de 1 a ${MAX_FOTOS_PAGO}).` });
    return 0;
  }
  return fotos;
}

/* POST /api/caja/tiendas/pagar      { id_tienda, desde?, hasta?, fotos, password, monto? }
   POST /api/caja/motorizados/pagar  { id_motorizado, ... }
   Sin rango = toda la deuda. La tienda / el moto: su id sale del token y
   solo paga los días en que le debe a Velox (queda en revisión).
   Responde { ok, id_liquidacion, dias, monto, fecha_pago, en_revision,
   dias_en_proceso, dias_en_revision }: con id_liquidacion la pantalla
   encola las fotos (1 a 5) en /…/liquidaciones/:id/… */
function rutaPagarDias(lado) {
  return async (req, res) => {
    const P = PAGO_DIAS[lado];
    const cfg = P.cfg();
    const id = idDuenioDe(req, req.body[P.campoId]);
    if (!id) return res.status(400).json({ error: P.falta });
    const { desde, hasta } = leerFiltros(req.body);
    const fotos = leerFotosPago(req, res);
    if (!fotos) return;
    const duenio = esDuenio(req);

    let tx;
    try {
      const pool = await getPool();
      /* Contraseña, pendientes sin los días en proceso / en revisión y el
         monto que se vio (prepararPagoDias) */
      const pg = await prepararPagoDias(req, res, pool, cfg, id, { desde, hasta });
      if (!pg) return;
      const hoy = hoyEnLima();
      const resumen = resumenPagable(pg);

      tx = new sql.Transaction(pool);
      await tx.begin();
      const idLiq = await insertarLiquidacion(tx, lado, {
        id, desde, hasta, porDia: pg.porDia, saldos: pg.saldos, tipo: 'dias',
        estado: duenio ? 'pendiente' : 'aprobada', origen: origenDe(req), fotos, req, hoy,
      });
      for (const [fecha, d] of pg.porDia) {
        if (duenio) {
          /* Queda reservado (el índice único frena otro pago en revisión del
             mismo día); que no se haya pagado mientras tanto */
          if (await diaLiquidadoEnTx(tx, lado, id, fecha)) { const e = new Error('ya'); e.yaPagado = true; throw e; }
        } else {
          if (await diaEnRevisionEnTx(tx, lado, id, fecha)) { const e = new Error('rev'); e.enRevision = true; throw e; }
          /* Si otro usuario liquidó este día mientras tanto, se deshace todo */
          if (!(await guardarDiaEnPagos(tx, lado, id, fecha, valoresDia(lado, d), hoy, idLiq))) {
            const e = new Error('ya'); e.yaPagado = true; throw e;
          }
        }
      }
      await sinPagosPorOrdenNuevos(tx, pg.ids, lado);
      if (duenio) {
        await crearAviso(tx, {
          tipo: 'pago_en_revision', para: 'gestores', lado, id,
          fecha: resumen.desde === resumen.hasta ? resumen.desde : null, id_liquidacion: idLiq, monto: pg.neto,
          autor: req.usuario.nombre || '',
          detalle: `${req.usuario.nombre || (lado === 'moto' ? 'El moto' : 'La tienda')} subió un pago de ${solesTexto(pg.neto)} ${rangoTexto(resumen.desde, resumen.hasta)}`,
        });
      }
      await tx.commit();
      res.json({
        ok: true, dias: pg.porDia.size, dias_excluidos: resumen.dias_en_proceso.length, fecha_pago: hoy,
        id_liquidacion: idLiq, monto: aSoles(pg.neto), en_revision: duenio,
        dias_en_proceso: resumen.dias_en_proceso, dias_en_revision: resumen.dias_en_revision,
      });
    } catch (err) {
      if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
      if (err.pagoOrdenNuevo) return res.status(409).json({ error: err.message });
      if (err.enRevision || (duenio && (err.number === 2601 || err.number === 2627))) {
        return res.status(409).json({ error: 'Mientras tanto se subió un pago de uno de esos días: está en revisión. Revisá y volvé a intentar.' });
      }
      if (err.yaPagado || err.number === 2601 || err.number === 2627) {
        return res.status(409).json({ error: P.yaPagado });
      }
      console.error(`POST /caja/${lado}/pagar:`, err.message);
      res.status(500).json({ error: 'Error al registrar el pago' });
    }
  };
}
router.post('/tiendas/pagar', rutaPagarDias('tienda'));
router.post('/motorizados/pagar', rutaPagarDias('moto'));

/* POST /api/caja/tiendas/ajuste/pagar      { id_tienda, fecha, fotos, password, monto? }
   POST /api/caja/motorizados/ajuste/pagar  { id_motorizado, ... }
   Paga el AJUSTE de un día (caja-revision.js): una liquidación tipo
   'ajuste' de ese día. Gestor: cualquier signo, queda aprobada. La tienda
   / el moto: solo un ajuste a favor de Velox (> 0), queda en revisión. */
function rutaPagarAjuste(lado) {
  return async (req, res) => {
    const P = PAGO_DIAS[lado];
    const id = idDuenioDe(req, req.body[P.campoId]);
    if (!id) return res.status(400).json({ error: P.falta });
    const fecha = FECHA_RE.test(req.body.fecha || '') ? req.body.fecha : '';
    if (!fecha) return res.status(400).json({ error: 'Falta el día del ajuste.' });
    const fotos = leerFotosPago(req, res);
    if (!fotos) return;
    const duenio = esDuenio(req);

    let tx;
    try {
      const pool = await getPool();
      const malPassword = await revisarPasswordConfirmacion(pool, sql, req, req.body.password);
      if (malPassword) return res.status(malPassword.status).json(malPassword);

      const e = (await estadoDias(pool, lado, id)).get(fecha);
      if (e && e.revision) return res.status(409).json({ error: 'Ese día tiene un pago en revisión: se resuelve cuando lo aprueben o lo rechacen.' });
      const ajuste = (e && e.ajuste) || 0;
      if (!ajuste) return res.status(400).json({ error: `El ${ddmm(fecha)} no tiene ajuste para pagar.` });
      if (duenio && ajuste < 0) {
        return res.status(400).json({ error: 'Ese ajuste es a tu favor: te lo paga la oficina.' });
      }
      if (req.body.monto !== undefined && req.body.monto !== null && req.body.monto !== '') {
        if (!Number.isFinite(Number(req.body.monto))) return res.status(400).json({ error: 'Monto no válido.' });
        if (aCentimos(req.body.monto) !== ajuste) {
          return res.status(409).json({
            error: `El ajuste cambió mientras confirmabas: ahora es S/ ${aSoles(ajuste).toFixed(2)}. Revisá y volvé a intentar.`,
            montoCambio: true, ajuste: aSoles(ajuste),
          });
        }
      }

      const hoy = hoyEnLima();
      tx = new sql.Transaction(pool);
      await tx.begin();
      if (await diaEnRevisionEnTx(tx, lado, id, fecha)) { const er = new Error('rev'); er.enRevision = true; throw er; }
      const idLiq = await insertarLiquidacion(tx, lado, {
        id, desde: fecha, hasta: fecha,
        porDia: new Map([[fecha, P.diaDeAjuste(ajuste)]]), saldos: new Map([[fecha, ajuste]]),
        tipo: 'ajuste', estado: duenio ? 'pendiente' : 'aprobada', origen: origenDe(req), fotos, req, hoy,
      });
      if (duenio) {
        await crearAviso(tx, {
          tipo: 'pago_en_revision', para: 'gestores', lado, id, fecha, id_liquidacion: idLiq, monto: ajuste,
          autor: req.usuario.nombre || '',
          detalle: `${req.usuario.nombre || (lado === 'moto' ? 'El moto' : 'La tienda')} subió el pago del ajuste del ${ddmm(fecha)}: ${solesTexto(ajuste)}`,
        });
      }
      await tx.commit();
      res.json({ ok: true, id_liquidacion: idLiq, fecha, monto: aSoles(ajuste), fecha_pago: hoy, en_revision: duenio });
      revisarAjustesCaja(pool, [{ lado, id }]);
    } catch (err) {
      if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
      if (err.enRevision || err.number === 2601 || err.number === 2627) {
        return res.status(409).json({ error: 'Mientras tanto se subió un pago de ese día: está en revisión.' });
      }
      console.error(`POST /caja/${lado}/ajuste/pagar:`, err.message);
      res.status(500).json({ error: 'Error al registrar el pago del ajuste' });
    }
  };
}
router.post('/tiendas/ajuste/pagar', rutaPagarAjuste('tienda'));
router.post('/motorizados/ajuste/pagar', rutaPagarAjuste('moto'));

/* ════════════════════════════════════════════════════════════
   PAGO ORDEN POR ORDEN (botón NO / SÍ del detalle)
   Tabla caja_pagos_ordenes (velox_agregar_pago_por_orden.sql). Una
   orden queda pagada de UNA sola forma, por lado (tienda / moto):
   · sola: con su comprobante (foto obligatoria, por la cola de fotos:
     el celular manda el idSubida acá y después encola la foto con ese
     mismo id, tipo comprobante_pago_tienda / comprobante_pago_moto);
   · o con su día ("Marcar pagado"), que salta las ya pagadas solas.
   Pagar una orden de un día ya liquidado → 400. Una orden con saldo 0
   no tiene nada que pagar → 400. El índice único filtrado frena dos
   pagos vigentes a la vez (409).
   Deshacer: solo admin, con motivo; la fila queda (historial). No se
   deshace si su día ya se liquidó: la orden quedaría "pendiente"
   dentro de un día pagado.
   ════════════════════════════════════════════════════════════ */
const LADOS_PAGO_ORDEN = ['tienda', 'moto'];
const MAX_MOTIVO_DESHACER = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ddmm = f => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '');

/* Dentro de la transacción de "Marcar pagado": si mientras tanto se
   pagó sola alguna de las órdenes que se están liquidando, se deshace
   todo (si no, esa orden se pagaría dos veces). Los ids vienen de la
   base (números), no del pedido. */
async function sinPagosPorOrdenNuevos(tx, ids, lado) {
  for (let i = 0; i < ids.length; i += 1000) {
    const tanda = ids.slice(i, i + 1000).map(n => parseInt(n, 10)).filter(n => n > 0);
    if (!tanda.length) continue;
    const r = await new sql.Request(tx).input('lado', sql.NVarChar, lado).query(`
      SELECT TOP 1 o.codigo FROM caja_pagos_ordenes p WITH (UPDLOCK, HOLDLOCK)
      JOIN ordenes o ON o.id = p.id_orden
      WHERE p.id_orden IN (${tanda.join(',')}) AND p.lado = @lado AND p.anulado_en IS NULL
    `);
    if (r.recordset.length) {
      const e = new Error(`Mientras tanto se pagó sola la orden #${r.recordset[0].codigo}. Volvé a abrir el detalle y marcá pagado otra vez.`);
      e.pagoOrdenNuevo = true;
      throw e;
    }
  }
}

/* ¿El día de esta tienda / moto ya está liquidado? (con bloqueo, dentro
   de una transacción). Devuelve la fecha de pago o null. */
async function diaLiquidadoEnTx(tx, lado, idDuenio, fecha) {
  if (!idDuenio || !fecha) return null;
  const q = lado === 'moto'
    ? `SELECT TOP 1 CONVERT(varchar, fecha_pago, 23) AS fecha_pago FROM caja_pagos_motorizados WITH (UPDLOCK, HOLDLOCK)
       WHERE id_motorizado = @id AND fecha_dia = @fecha AND pagado = 1`
    : `SELECT TOP 1 CONVERT(varchar, fecha_pago, 23) AS fecha_pago FROM caja_pagos_tiendas WITH (UPDLOCK, HOLDLOCK)
       WHERE id_tienda = @id AND fecha_ciclo = @fecha AND pagado = 1`;
  const r = await new sql.Request(tx).input('id', sql.Int, idDuenio).input('fecha', sql.Date, fecha).query(q);
  return r.recordset.length ? (r.recordset[0].fecha_pago || fecha) : null;
}

/* POST /api/caja/ordenes/:id/pagar  { lado: 'tienda' | 'moto', idSubida, password? }
   Admin y operador (como "Marcar pagado"): queda pagada (SÍ).
   La tienda / el moto (autogestión, D-041): solo una orden SUYA, de su
   lado, que le debe a Velox (saldo > 0), con SU contraseña: queda EN
   REVISIÓN hasta que un gestor la apruebe. idSubida = el id con que el
   celular va a encolar la foto del comprobante (obligatoria). */
router.post('/ordenes/:id/pagar', async (req, res) => {
  const idOrden = parseInt(req.params.id, 10);
  const duenio = esDuenio(req);
  /* El dueño paga SU lado, diga lo que diga el pedido */
  const lado = duenio ? LADO_DE_ROL[req.usuario.rol] : (req.body && req.body.lado);
  const idSubida = req.body && req.body.idSubida;
  if (!idOrden) return res.status(400).json({ error: 'Orden no válida' });
  if (!LADOS_PAGO_ORDEN.includes(lado)) return res.status(400).json({ error: 'Falta a quién se paga (tienda o moto)' });
  if (typeof idSubida !== 'string' || !UUID_RE.test(idSubida)) {
    return res.status(400).json({ error: 'Falta la foto del comprobante.' });
  }
  const esMoto = lado === 'moto';

  let tx;
  try {
    const pool = await getPool();
    if (duenio) {
      const malPassword = await revisarPasswordConfirmacion(pool, sql, req, req.body.password);
      if (malPassword) return res.status(malPassword.status).json(malPassword);
    }
    const [o] = await ordenesCaja(pool, { idOrden });
    if (duenio) {
      const suya = o && (esMoto ? o.id_motorizado === idDuenioSesion(req) : o.id_tienda === idDuenioSesion(req));
      if (!suya) return res.status(403).json({ error: 'Esa orden no es tuya (o no suma en la Caja).' });
    }
    if (!o) return res.status(400).json({ error: 'Esta orden no suma en la Caja (no está entregada, ausente ni devuelta).' });
    if (esMoto && !o.id_motorizado) return res.status(400).json({ error: 'Esta orden no tiene motorizado.' });

    const ya = esMoto ? o.pago_orden_moto : o.pago_orden;
    if (ya) {
      return res.status(409).json({ error: `Esta orden ya se pagó el ${ddmm(ya.fecha_pago)}${ya.usuario ? ' (' + ya.usuario + ')' : ''}.` });
    }
    const enRev = esMoto ? o.pago_orden_moto_revision : o.pago_orden_revision;
    if (enRev) {
      return res.status(409).json({ error: `Esta orden tiene un pago en revisión (subido el ${ddmm(enRev.fecha_pago)}${enRev.usuario ? ' por ' + enRev.usuario : ''}).` });
    }
    if (esMoto ? o.dia_pagado_moto_raw : o.dia_pagado_raw) {
      const fp = esMoto ? o.fecha_pago_moto : o.fecha_pago;
      return res.status(400).json({ error: `Su día (${ddmm(o.fecha)}) ya se liquidó con "Marcar pagado" el ${ddmm(fp)}.` });
    }
    const c = o.calc;
    const saldo = esMoto ? c.saldo_moto : c.saldo_tienda;
    if (!saldo) return res.status(400).json({ error: 'Esta orden no tiene saldo: no hay nada que pagar.' });
    if (duenio && saldo < 0) {
      return res.status(400).json({ error: 'Esta orden es a tu favor: Velox te la paga desde la oficina.' });
    }
    if (esMoto) {
      const abiertos = await diasAbiertosMoto(pool, { desde: o.fecha, idMotorizado: o.id_motorizado });
      if (abiertos.size) {
        return res.status(400).json({ error: `El día ${ddmm(o.fecha)} del motorizado tiene órdenes en proceso: hay que cerrarlas antes de pagar.` });
      }
    }

    const hoy = hoyEnLima();
    tx = new sql.Transaction(pool);
    await tx.begin();
    const fpDia = await diaLiquidadoEnTx(tx, lado, esMoto ? o.id_motorizado : o.id_tienda, o.fecha);
    if (fpDia) {
      await tx.rollback(); tx = null;
      return res.status(400).json({ error: `Su día (${ddmm(o.fecha)}) ya se liquidó con "Marcar pagado" el ${ddmm(fpDia)}.` });
    }
    const idDuenioOrden = esMoto ? o.id_motorizado : o.id_tienda;
    if (await diaEnRevisionEnTx(tx, lado, idDuenioOrden, o.fecha)) {
      await tx.rollback(); tx = null;
      return res.status(400).json({ error: `El día ${ddmm(o.fecha)} tiene un pago en revisión: se resuelve cuando lo aprueben o lo rechacen.` });
    }
    const r = await new sql.Request(tx)
      .input('id_orden',  sql.BigInt,           idOrden)
      .input('lado',      sql.NVarChar,         lado)
      .input('id_tienda', sql.Int,              o.id_tienda)
      .input('id_moto',   sql.Int,              o.id_motorizado || null)
      .input('fecha',     sql.Date,             o.fecha)
      .input('saldo',     sql.Decimal(10,2),    aSoles(saldo))
      .input('delivery',  sql.Decimal(10,2),    aSoles(c.delivery))
      .input('retenido',  sql.Decimal(10,2),    aSoles(c.retenido))
      .input('efectivo',  sql.Decimal(10,2),    aSoles(esMoto ? c.en_mano_efectivo : 0))
      .input('yape',      sql.Decimal(10,2),    aSoles(esMoto ? c.en_mano_yape : 0))
      .input('pago_moto', sql.Decimal(10,2),    aSoles(esMoto ? c.pago_moto : 0))
      .input('hoy',       sql.Date,             hoy)
      .input('ahora',     sql.NVarChar,         ahoraLima())
      .input('id_usuario', sql.Int,             req.usuario.id)
      .input('usuario',   sql.NVarChar,         req.usuario.nombre || '')
      .input('id_subida', sql.UniqueIdentifier, idSubida.toLowerCase())
      .input('estado',    sql.NVarChar,         duenio ? 'pendiente' : 'aprobado')
      .input('origen',    sql.NVarChar,         duenio ? lado : 'gestor')
      .query(`
        INSERT INTO caja_pagos_ordenes
          (id_orden, lado, id_tienda, id_motorizado, fecha_ciclo, saldo, delivery, retenido,
           en_mano_efectivo, en_mano_yape, pago_moto, fecha_pago, creado_en, id_usuario, usuario_nombre, id_subida_foto,
           estado, origen)
        OUTPUT INSERTED.id
        VALUES (@id_orden, @lado, @id_tienda, @id_moto, @fecha, @saldo, @delivery, @retenido,
                @efectivo, @yape, @pago_moto, @hoy, CONVERT(datetime2(0), @ahora, 120), @id_usuario, @usuario, @id_subida,
                @estado, @origen)
      `);
    const idPago = Number(r.recordset[0].id);
    if (duenio) {
      await crearAviso(tx, {
        tipo: 'pago_en_revision', para: 'gestores', lado, id: idDuenioOrden, fecha: o.fecha, id_pago_orden: idPago,
        monto: saldo, autor: req.usuario.nombre || '',
        detalle: `${req.usuario.nombre || (esMoto ? 'El moto' : 'La tienda')} subió el pago de la orden #${o.codigo}: ${solesTexto(saldo)}`,
      });
    }
    await tx.commit();
    res.json({
      ok: true, id: idPago, lado, codigo: o.codigo,
      saldo: aSoles(saldo), fecha_pago: hoy, usuario: req.usuario.nombre || '',
      en_revision: duenio,
    });
    if (!duenio) revisarAjustesCaja(pool, [{ lado, id: idDuenioOrden }]);
  } catch (err) {
    if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
    if (err.number === 2601 || err.number === 2627) {
      return res.status(409).json({ error: 'Otro usuario acaba de pagar esta orden.' });
    }
    console.error('POST /caja/ordenes/:id/pagar:', err.message);
    res.status(500).json({ error: 'Error al registrar el pago de la orden' });
  }
});

/* POST /api/caja/ordenes/:id/deshacer-pago  { lado, motivo }  — solo admin */
router.post('/ordenes/:id/deshacer-pago', requireRol('admin'), async (req, res) => {
  const idOrden = parseInt(req.params.id, 10);
  const lado = req.body && req.body.lado;
  const motivo = String((req.body && req.body.motivo) || '').trim().replace(/\s+/g, ' ');
  if (!idOrden) return res.status(400).json({ error: 'Orden no válida' });
  if (!LADOS_PAGO_ORDEN.includes(lado)) return res.status(400).json({ error: 'Falta a quién se pagó (tienda o moto)' });
  if (motivo.length < 3) return res.status(400).json({ error: 'Escribí el motivo para deshacer el pago.' });
  if (motivo.length > MAX_MOTIVO_DESHACER) {
    return res.status(400).json({ error: `El motivo puede tener hasta ${MAX_MOTIVO_DESHACER} caracteres.` });
  }
  const esMoto = lado === 'moto';

  let tx;
  try {
    const pool = await getPool();
    tx = new sql.Transaction(pool);
    await tx.begin();
    const p = (await new sql.Request(tx)
      .input('id_orden', sql.BigInt, idOrden).input('lado', sql.NVarChar, lado)
      .query(`
        SELECT p.id, p.id_tienda, p.id_motorizado, CONVERT(varchar, p.fecha_ciclo, 23) AS fecha_ciclo,
               o.id_tienda AS o_tienda, o.id_motorizado AS o_moto, CONVERT(varchar, o.fecha_reparto, 23) AS o_fecha
        FROM caja_pagos_ordenes p WITH (UPDLOCK, HOLDLOCK)
        JOIN ordenes o ON o.id = p.id_orden
        WHERE p.id_orden = @id_orden AND p.lado = @lado AND p.anulado_en IS NULL AND p.estado = 'aprobado'
      `)).recordset[0];
    if (!p) {
      await tx.rollback(); tx = null;
      return res.status(409).json({ error: 'Esta orden no tiene un pago vigente para deshacer.' });
    }
    /* El día en que se pagó y el día en que está hoy la orden */
    const candidatos = esMoto
      ? [[p.id_motorizado, p.fecha_ciclo], [p.o_moto, p.o_fecha]]
      : [[p.id_tienda, p.fecha_ciclo], [p.o_tienda, p.o_fecha]];
    for (const [id, fecha] of candidatos) {
      const fp = await diaLiquidadoEnTx(tx, lado, id, fecha);
      if (fp) {
        await tx.rollback(); tx = null;
        return res.status(400).json({
          error: `No se puede deshacer: el día ${ddmm(fecha)} ya se liquidó con "Marcar pagado" (el ${ddmm(fp)}).`,
        });
      }
    }
    await new sql.Request(tx)
      .input('id', sql.BigInt, p.id)
      .input('ahora', sql.NVarChar, ahoraLima())
      .input('id_usuario', sql.Int, req.usuario.id)
      .input('usuario', sql.NVarChar, req.usuario.nombre || '')
      .input('motivo', sql.NVarChar, motivo)
      .query(`
        UPDATE caja_pagos_ordenes
        SET anulado_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_anula = @id_usuario,
            anulado_por = @usuario, motivo_anulacion = @motivo
        WHERE id = @id AND anulado_en IS NULL
      `);
    /* El día vuelve a tener algo pendiente: sus ajustes dejan de contar
       (si se vuelve a cerrar, el ajuste se calcula de nuevo) */
    for (const [id, fecha] of candidatos) await anularAjustesDia(tx, lado, id, fecha);
    await tx.commit();
    res.json({ ok: true });
    revisarAjustesCaja(pool, candidatos.map(([id]) => ({ lado, id })));
  } catch (err) {
    if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
    console.error('POST /caja/ordenes/:id/deshacer-pago:', err.message);
    res.status(500).json({ error: 'Error al deshacer el pago' });
  }
});

/* GET /api/caja/ordenes/:id/pagos — historial de pagos de la orden
   (vigentes y deshechos), para "Actualizar orden". Admin y operador. */
router.get('/ordenes/:id/pagos', async (req, res) => {
  const idOrden = parseInt(req.params.id, 10);
  if (!idOrden) return res.status(400).json({ error: 'Orden no válida' });
  try {
    const pool = await getPool();
    const r = await pool.request().input('id', sql.BigInt, idOrden).query(`
      SELECT p.id, p.lado, p.saldo, CONVERT(varchar, p.fecha_ciclo, 23) AS fecha_ciclo,
             CONVERT(varchar, p.fecha_pago, 23) AS fecha_pago, CONVERT(varchar(16), p.creado_en, 120) AS creado_en,
             p.usuario_nombre AS usuario,
             (SELECT TOP 1 f.url FROM ordenes_fotos f WHERE f.id_subida = p.id_subida_foto AND f.url <> '') AS foto_url,
             CONVERT(varchar(16), p.anulado_en, 120) AS anulado_en, p.anulado_por, p.motivo_anulacion,
             p.estado, p.origen, p.revisado_por, CONVERT(varchar(16), p.revisado_en, 120) AS revisado_en
      FROM caja_pagos_ordenes p
      WHERE p.id_orden = @id
      ORDER BY p.creado_en, p.id
    `);
    res.json(r.recordset.map(x => ({ ...x, saldo: Number(x.saldo) })));
  } catch (err) {
    console.error('GET /caja/ordenes/:id/pagos:', err.message);
    res.status(500).json({ error: 'Error al obtener los pagos de la orden' });
  }
});

/* ════════════════════════════════════════════════════════════
   REVISIÓN de los pagos que suben la tienda y el moto (D-041)
   Admin y operador. Aprobar → SÍ con lo que pagaron (si el día cambió
   en el medio, la diferencia queda como ajuste). Rechazar (con motivo,
   que ve la tienda / el moto) → el día o la orden vuelve a NO.
   ════════════════════════════════════════════════════════════ */
const TABLA_LIQ = { tienda: 'caja_liquidaciones_tiendas', moto: 'caja_liquidaciones_motorizados' };
const TABLA_FOTOS_LIQ = { tienda: 'caja_liquidaciones_tiendas_fotos', moto: 'caja_liquidaciones_motorizados_fotos' };
const COL_DUENIO = { tienda: 'id_tienda', moto: 'id_motorizado' };
const TABLA_DUENIO = { tienda: 'tiendas', moto: 'motorizados' };

/* GET /api/caja/revision — lo que espera aprobación, de los dos lados:
   liquidaciones (días o ajustes) y pagos de una orden */
router.get('/revision', requireRol('admin', 'operador'), async (req, res) => {
  try {
    const pool = await getPool();
    const liqs = [];
    for (const lado of ['tienda', 'moto']) {
      const r = await pool.request().input('lado', sql.NVarChar, lado).query(`
        SELECT CAST(l.id AS varchar(20)) AS id, l.${COL_DUENIO[lado]} AS id_duenio, x.nombre, l.tipo, l.dias,
               l.usuario_nombre AS usuario, CONVERT(varchar(16), l.creado_en, 120) AS subido_en, l.fotos_declaradas,
               (SELECT SUM(d.saldo) FROM caja_liquidaciones_dias d WHERE d.lado = @lado AND d.id_liquidacion = l.id) AS monto,
               (SELECT CONVERT(varchar, MIN(d.fecha_dia), 23) FROM caja_liquidaciones_dias d WHERE d.lado = @lado AND d.id_liquidacion = l.id) AS desde,
               (SELECT CONVERT(varchar, MAX(d.fecha_dia), 23) FROM caja_liquidaciones_dias d WHERE d.lado = @lado AND d.id_liquidacion = l.id) AS hasta
        FROM ${TABLA_LIQ[lado]} l JOIN ${TABLA_DUENIO[lado]} x ON x.id = l.${COL_DUENIO[lado]}
        WHERE l.estado = 'pendiente'
        ORDER BY l.id
      `);
      for (const l of r.recordset) {
        const f = await pool.request().input('id', sql.BigInt, l.id)
          .query(`SELECT url FROM ${TABLA_FOTOS_LIQ[lado]} WHERE id_liquidacion = @id AND url <> '' ORDER BY id`);
        liqs.push({
          lado, id_liquidacion: l.id, id_duenio: l.id_duenio, nombre: l.nombre, tipo: l.tipo, dias: l.dias,
          desde: l.desde, hasta: l.hasta, monto: Number(l.monto || 0), usuario: l.usuario, subido_en: l.subido_en,
          fotos: f.recordset.map(x => x.url),
          fotos_pendientes: Math.max(0, (l.fotos_declaradas || 0) - f.recordset.length),
        });
      }
    }
    const o = await pool.request().query(`
      SELECT p.id, p.lado, p.id_orden, o.codigo, o.dest_nombre, p.id_tienda, t.nombre AS tienda,
             p.id_motorizado, m.nombre AS motorizado, CONVERT(varchar, p.fecha_ciclo, 23) AS fecha,
             p.saldo, p.usuario_nombre AS usuario, CONVERT(varchar(16), p.creado_en, 120) AS subido_en,
             p.id_subida_foto,
             (SELECT TOP 1 f.url FROM ordenes_fotos f WHERE f.id_subida = p.id_subida_foto AND f.url <> '') AS foto_url
      FROM caja_pagos_ordenes p
      JOIN ordenes o ON o.id = p.id_orden
      JOIN tiendas t ON t.id = p.id_tienda
      LEFT JOIN motorizados m ON m.id = p.id_motorizado
      WHERE p.estado = 'pendiente' AND p.anulado_en IS NULL
      ORDER BY p.id
    `);
    res.json({
      liquidaciones: liqs,
      ordenes: o.recordset.map(p => ({
        id_pago_orden: String(p.id), lado: p.lado, id_orden: p.id_orden, codigo: p.codigo, dest_nombre: p.dest_nombre,
        id_duenio: p.lado === 'moto' ? p.id_motorizado : p.id_tienda,
        nombre: p.lado === 'moto' ? p.motorizado : p.tienda,
        fecha: p.fecha, monto: Number(p.saldo), usuario: p.usuario, subido_en: p.subido_en,
        foto_url: p.foto_url || null, foto_pendiente: !!p.id_subida_foto && !p.foto_url,
      })),
    });
  } catch (err) {
    console.error('GET /caja/revision:', err.message);
    res.status(500).json({ error: 'Error al obtener los pagos en revisión' });
  }
});

/* Lee lo que se revisa: { lado, id_liquidacion } o { lado, id_pago_orden } */
/* El rechazo de la orden (motivo y quién), si hoy sigue sin pagar ni en revisión, o null */
function rechazoOrdenParaDetalle(o, lado) {
  const r = lado === 'moto' ? o.pago_orden_moto_rechazo : o.pago_orden_rechazo;
  if (!r || (lado === 'moto' ? o.pago_orden_moto_revision : o.pago_orden_revision)) return null;
  return { motivo: r.motivo, por: r.por, en: r.en };
}

function leerRevision(req, res) {
  const lado = req.body && req.body.lado;
  if (!['tienda', 'moto'].includes(lado)) { res.status(400).json({ error: 'Falta el lado (tienda o moto).' }); return null; }
  const idLiq = parseInt(req.body.id_liquidacion, 10) || 0;
  const idPo = parseInt(req.body.id_pago_orden, 10) || 0;
  if (!idLiq === !idPo) { res.status(400).json({ error: 'Falta qué pago se revisa.' }); return null; }
  return { lado, idLiq, idPo };
}

function textoPagoDuenio(lado, tipo, monto, desde, hasta, codigo) {
  if (codigo) return `tu pago de la orden #${codigo} (${solesTexto(monto)})`;
  if (tipo === 'ajuste') return `tu pago del ajuste del ${ddmm(desde)} (${solesTexto(monto)})`;
  return `tu pago de ${solesTexto(monto)} ${rangoTexto(desde, hasta)}`;
}

/* POST /api/caja/revision/aprobar  { lado, id_liquidacion | id_pago_orden, password }
   Pide la contraseña de quien aprueba, igual que pagar (decisión del 8/12);
   los fallos cuentan para el freno del login. Rechazar pide el motivo. */
router.post('/revision/aprobar', requireRol('admin', 'operador'), async (req, res) => {
  const rv = leerRevision(req, res);
  if (!rv) return;
  const { lado, idLiq, idPo } = rv;
  let tx, idDuenio = 0;
  try {
    const pool = await getPool();
    const malPassword = await revisarPasswordConfirmacion(pool, sql, req, req.body.password);
    if (malPassword) return res.status(malPassword.status).json(malPassword);
    const hoy = hoyEnLima();
    const ahora = ahoraLima();
    tx = new sql.Transaction(pool);
    await tx.begin();
    let texto;
    if (idLiq) {
      const l = (await new sql.Request(tx).input('id', sql.BigInt, idLiq).query(`
        SELECT id, ${COL_DUENIO[lado]} AS id_duenio, tipo FROM ${TABLA_LIQ[lado]} WITH (UPDLOCK, HOLDLOCK)
        WHERE id = @id AND estado = 'pendiente'`)).recordset[0];
      if (!l) { await tx.rollback(); tx = null; return res.status(409).json({ error: 'Ese pago ya se revisó (o no existe).' }); }
      idDuenio = l.id_duenio;
      const dias = (await new sql.Request(tx).input('lado', sql.NVarChar, lado).input('id', sql.BigInt, idLiq).query(`
        SELECT CONVERT(varchar, fecha_dia, 23) AS fecha, saldo, monto_cobrar, monto_devolver, total_entregas,
               monto_cobrado, monto_a_pagar
        FROM caja_liquidaciones_dias WHERE lado = @lado AND id_liquidacion = @id ORDER BY fecha_dia`)).recordset;
      if (l.tipo === 'dias') {
        /* Un día con órdenes en proceso no se liquida (el moto no podría cerrarlas) */
        const enProceso = await diasEnProceso(pool, PAGO_DIAS[lado].cfg(), idDuenio);
        const trabados = dias.filter(d => enProceso.has(d.fecha)).map(d => ddmm(d.fecha));
        if (trabados.length) {
          await tx.rollback(); tx = null;
          return res.status(400).json({ error: `Hay órdenes en proceso del ${trabados.join(', ')}: aprobalo cuando se cierren (o rechazalo).` });
        }
        for (const d of dias) {
          const valores = {};
          for (const c of PAGO_DIAS[lado].pagosCols) valores[c] = c === 'total_entregas' ? (d[c] || 0) : Number(d[c] || 0);
          if (!(await guardarDiaEnPagos(tx, lado, idDuenio, d.fecha, valores, hoy, idLiq))) {
            const e = new Error('ya'); e.yaPagado = true; throw e;
          }
        }
      }
      await new sql.Request(tx).input('id', sql.BigInt, idLiq).input('hoy', sql.Date, hoy)
        .input('ahora', sql.VarChar(19), ahora).input('id_usuario', sql.Int, req.usuario.id)
        .input('nombre', sql.NVarChar(100), req.usuario.nombre || null)
        .query(`UPDATE ${TABLA_LIQ[lado]} SET estado = 'aprobada', fecha_pago = @hoy,
                  revisada_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_revisa = @id_usuario, revisada_por = @nombre
                WHERE id = @id;`);
      await new sql.Request(tx).input('lado', sql.NVarChar, lado).input('id', sql.BigInt, idLiq)
        .query(`UPDATE caja_liquidaciones_dias SET estado = 'aprobada' WHERE lado = @lado AND id_liquidacion = @id`);
      const monto = dias.reduce((a, d) => a + aCentimos(d.saldo), 0);
      texto = textoPagoDuenio(lado, l.tipo, monto, dias[0] && dias[0].fecha, dias.length && dias[dias.length - 1].fecha);
      await cerrarAvisosRevision(tx, { lado, id_liquidacion: idLiq }, req.usuario.id);
      await crearAviso(tx, { tipo: 'pago_aprobado', para: 'duenio', lado, id: idDuenio,
        fecha: dias.length === 1 ? dias[0].fecha : null, id_liquidacion: idLiq, monto, autor: req.usuario.nombre || '',
        detalle: `Se aprobó ${texto}` });
    } else {
      const p = (await new sql.Request(tx).input('id', sql.BigInt, idPo).input('lado', sql.NVarChar, lado).query(`
        SELECT p.id, p.id_tienda, p.id_motorizado, p.saldo, CONVERT(varchar, p.fecha_ciclo, 23) AS fecha, o.codigo
        FROM caja_pagos_ordenes p WITH (UPDLOCK, HOLDLOCK) JOIN ordenes o ON o.id = p.id_orden
        WHERE p.id = @id AND p.lado = @lado AND p.estado = 'pendiente' AND p.anulado_en IS NULL`)).recordset[0];
      if (!p) { await tx.rollback(); tx = null; return res.status(409).json({ error: 'Ese pago ya se revisó (o no existe).' }); }
      idDuenio = lado === 'moto' ? p.id_motorizado : p.id_tienda;
      await new sql.Request(tx).input('id', sql.BigInt, idPo).input('hoy', sql.Date, hoy)
        .input('ahora', sql.VarChar(19), ahora).input('id_usuario', sql.Int, req.usuario.id)
        .input('nombre', sql.NVarChar(100), req.usuario.nombre || null)
        .query(`UPDATE caja_pagos_ordenes SET estado = 'aprobado', fecha_pago = @hoy,
                  revisado_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_revisa = @id_usuario, revisado_por = @nombre
                WHERE id = @id`);
      texto = textoPagoDuenio(lado, null, aCentimos(p.saldo), null, null, p.codigo);
      await cerrarAvisosRevision(tx, { lado, id_pago_orden: idPo }, req.usuario.id);
      await crearAviso(tx, { tipo: 'pago_aprobado', para: 'duenio', lado, id: idDuenio, fecha: p.fecha,
        id_pago_orden: idPo, monto: aCentimos(p.saldo), autor: req.usuario.nombre || '', detalle: `Se aprobó ${texto}` });
    }
    await tx.commit();
    res.json({ ok: true, fecha_pago: hoy });
    /* Si el día cambió mientras estaba en revisión, la diferencia es un ajuste */
    revisarAjustesCaja(pool, [{ lado, id: idDuenio }]);
  } catch (err) {
    if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
    if (err.yaPagado || err.number === 2601 || err.number === 2627) {
      return res.status(409).json({ error: 'Uno de esos días ya está pagado: rechazá este pago con el motivo.' });
    }
    console.error('POST /caja/revision/aprobar:', err.message);
    res.status(500).json({ error: 'Error al aprobar el pago' });
  }
});

/* POST /api/caja/revision/rechazar  { lado, id_liquidacion | id_pago_orden, motivo } */
router.post('/revision/rechazar', requireRol('admin', 'operador'), async (req, res) => {
  const rv = leerRevision(req, res);
  if (!rv) return;
  const { lado, idLiq, idPo } = rv;
  const motivo = String(req.body.motivo || '').trim().replace(/\s+/g, ' ');
  if (motivo.length < 3 || motivo.length > MAX_MOTIVO_DESHACER) {
    return res.status(400).json({ error: `Escribí el motivo del rechazo (de 3 a ${MAX_MOTIVO_DESHACER} caracteres): lo ve quien pagó.` });
  }
  let tx, idDuenio = 0;
  try {
    const pool = await getPool();
    const ahora = ahoraLima();
    tx = new sql.Transaction(pool);
    await tx.begin();
    const base = () => new sql.Request(tx).input('ahora', sql.VarChar(19), ahora).input('id_usuario', sql.Int, req.usuario.id)
      .input('nombre', sql.NVarChar(100), req.usuario.nombre || null).input('motivo', sql.NVarChar(300), motivo);
    if (idLiq) {
      const l = (await new sql.Request(tx).input('id', sql.BigInt, idLiq).query(`
        SELECT id, ${COL_DUENIO[lado]} AS id_duenio, tipo FROM ${TABLA_LIQ[lado]} WITH (UPDLOCK, HOLDLOCK)
        WHERE id = @id AND estado = 'pendiente'`)).recordset[0];
      if (!l) { await tx.rollback(); tx = null; return res.status(409).json({ error: 'Ese pago ya se revisó (o no existe).' }); }
      idDuenio = l.id_duenio;
      const dias = (await new sql.Request(tx).input('lado', sql.NVarChar, lado).input('id', sql.BigInt, idLiq).query(`
        SELECT CONVERT(varchar, fecha_dia, 23) AS fecha, saldo FROM caja_liquidaciones_dias
        WHERE lado = @lado AND id_liquidacion = @id ORDER BY fecha_dia`)).recordset;
      await base().input('id', sql.BigInt, idLiq).query(`
        UPDATE ${TABLA_LIQ[lado]} SET estado = 'rechazada', motivo_rechazo = @motivo,
          revisada_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_revisa = @id_usuario, revisada_por = @nombre
        WHERE id = @id`);
      await new sql.Request(tx).input('lado', sql.NVarChar, lado).input('id', sql.BigInt, idLiq)
        .query(`UPDATE caja_liquidaciones_dias SET estado = 'rechazada' WHERE lado = @lado AND id_liquidacion = @id`);
      const monto = dias.reduce((a, d) => a + aCentimos(d.saldo), 0);
      await cerrarAvisosRevision(tx, { lado, id_liquidacion: idLiq }, req.usuario.id);
      await crearAviso(tx, { tipo: 'pago_rechazado', para: 'duenio', lado, id: idDuenio,
        fecha: dias.length === 1 ? dias[0].fecha : null, id_liquidacion: idLiq, monto, autor: req.usuario.nombre || '',
        detalle: `Se rechazó ${textoPagoDuenio(lado, l.tipo, monto, dias[0] && dias[0].fecha, dias.length && dias[dias.length - 1].fecha)}: ${motivo}` });
    } else {
      const p = (await new sql.Request(tx).input('id', sql.BigInt, idPo).input('lado', sql.NVarChar, lado).query(`
        SELECT p.id, p.id_tienda, p.id_motorizado, p.saldo, CONVERT(varchar, p.fecha_ciclo, 23) AS fecha, o.codigo
        FROM caja_pagos_ordenes p WITH (UPDLOCK, HOLDLOCK) JOIN ordenes o ON o.id = p.id_orden
        WHERE p.id = @id AND p.lado = @lado AND p.estado = 'pendiente' AND p.anulado_en IS NULL`)).recordset[0];
      if (!p) { await tx.rollback(); tx = null; return res.status(409).json({ error: 'Ese pago ya se revisó (o no existe).' }); }
      idDuenio = lado === 'moto' ? p.id_motorizado : p.id_tienda;
      /* Rechazado = anulado (la fila queda, como al deshacer): libera la orden */
      await base().input('id', sql.BigInt, idPo).query(`
        UPDATE caja_pagos_ordenes SET estado = 'rechazado',
          anulado_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_anula = @id_usuario, anulado_por = @nombre,
          motivo_anulacion = @motivo,
          revisado_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_revisa = @id_usuario, revisado_por = @nombre
        WHERE id = @id`);
      await cerrarAvisosRevision(tx, { lado, id_pago_orden: idPo }, req.usuario.id);
      await crearAviso(tx, { tipo: 'pago_rechazado', para: 'duenio', lado, id: idDuenio, fecha: p.fecha,
        id_pago_orden: idPo, monto: aCentimos(p.saldo), autor: req.usuario.nombre || '',
        detalle: `Se rechazó ${textoPagoDuenio(lado, null, aCentimos(p.saldo), null, null, p.codigo)}: ${motivo}` });
    }
    await tx.commit();
    res.json({ ok: true });
    revisarAjustesCaja(pool, [{ lado, id: idDuenio }]);
  } catch (err) {
    if (tx) { try { await tx.rollback(); } catch (_) { /* ya cerrada */ } }
    console.error('POST /caja/revision/rechazar:', err.message);
    res.status(500).json({ error: 'Error al rechazar el pago' });
  }
});

/* ════════════════════════════════════════════════════════════
   AVISOS DE LA CAJA (caja_avisos, ver caja-revision.js)
   GET  /api/caja/avisos         gestores: los de los gestores; la tienda /
                                 el moto: los suyos. Solo los abiertos.
   POST /api/caja/avisos/:id/visto  la tienda / el moto cierra los suyos
                                 ("Entendido"); un gestor, los de ajuste
                                 (los de revisión se cierran al revisar).
   ════════════════════════════════════════════════════════════ */
router.get('/avisos', async (req, res) => {
  try {
    const pool = await getPool();
    const q = pool.request();
    /* El admin ve además los suyos ('admins': factura_cambio) */
    let filtro = req.usuario.rol === 'admin' ? "a.para IN ('gestores', 'admins')" : "a.para = 'gestores'";
    if (esDuenio(req)) {
      const lado = LADO_DE_ROL[req.usuario.rol];
      q.input('lado', sql.NVarChar, lado).input('id', sql.Int, idDuenioSesion(req));
      filtro = `a.para = 'duenio' AND a.lado = @lado AND a.${COL_DUENIO[lado]} = @id`;
    }
    const r = await q.query(`
      SELECT TOP 200 a.id, a.tipo, a.lado, a.id_tienda, a.id_motorizado,
             CASE WHEN a.lado = 'moto' THEN m.nombre ELSE t.nombre END AS nombre,
             CONVERT(varchar, a.fecha_dia, 23) AS fecha, CAST(a.id_liquidacion AS varchar(20)) AS id_liquidacion,
             CAST(a.id_pago_orden AS varchar(20)) AS id_pago_orden, a.monto, a.autor, a.detalle,
             CONVERT(varchar(16), a.creada_en, 120) AS creada_en,
             CAST(a.id_factura AS varchar(20)) AS id_factura
      FROM caja_avisos a
      LEFT JOIN tiendas t ON t.id = a.id_tienda
      LEFT JOIN motorizados m ON m.id = a.id_motorizado
      WHERE a.revisada_en IS NULL AND ${filtro}
      ORDER BY a.creada_en DESC, a.id DESC
    `);
    res.json(r.recordset.map(a => ({ ...a, monto: a.monto === null ? null : Number(a.monto) })));
  } catch (err) {
    console.error('GET /caja/avisos:', err.message);
    res.status(500).json({ error: 'Error al obtener los avisos de la Caja' });
  }
});

router.post('/avisos/:id/visto', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Aviso no válido' });
  try {
    const pool = await getPool();
    const q = pool.request().input('id', sql.BigInt, id)
      .input('ahora', sql.VarChar(19), ahoraLima()).input('id_usuario', sql.Int, req.usuario.id);
    let filtro = req.usuario.rol === 'admin'
      ? "((para = 'gestores' AND tipo = 'ajuste') OR (para = 'admins' AND tipo = 'factura_cambio'))"
      : "para = 'gestores' AND tipo = 'ajuste'";
    if (esDuenio(req)) {
      const lado = LADO_DE_ROL[req.usuario.rol];
      q.input('lado', sql.NVarChar, lado).input('duenio', sql.Int, idDuenioSesion(req));
      filtro = `para = 'duenio' AND lado = @lado AND ${COL_DUENIO[lado]} = @duenio`;
    }
    const r = await q.query(`
      UPDATE caja_avisos SET revisada_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_revisa = @id_usuario
      WHERE id = @id AND revisada_en IS NULL AND ${filtro};
      SELECT @@ROWCOUNT AS filas;
    `);
    if (!r.recordset[0].filas) return res.status(404).json({ error: 'Ese aviso no está (o ya lo cerraron).' });
    res.json({ ok: true });
  } catch (err) {
    console.error('POST /caja/avisos/:id/visto:', err.message);
    res.status(500).json({ error: 'Error al cerrar el aviso' });
  }
});

module.exports = router;
