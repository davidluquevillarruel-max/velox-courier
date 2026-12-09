/* ============================================================
   routes/motorizados.js
   Protegido: requiere sesión. Escritura solo para gestores.
   Un motorizado solo ve su registro y sus órdenes; la tienda, nada.
   ============================================================ */
const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');
const { requireAuth, requireRol } = require('../middleware/auth');
const {
  calcularOrdenCaja, aSoles, SQL_PAGO_ORDEN_VIGENTE, SQL_COLS_PAGO_ORDEN, pagoOrdenParaPantalla, sinColsPagoOrden,
} = require('../caja-motor');
const { sqlFotosDeOrdenes, agruparFotos } = require('../fotos-ordenes');
const { revisionCajaDe } = require('../caja-revision');

router.use(requireAuth);
const GESTORES = ['admin', 'operador'];

/* GET /api/motorizados — cualquier usuario autenticado puede leer el catálogo */
router.get('/', async (req, res) => {
  try {
    /* Alcance por rol (datos personales: DNI, placa, Yape, teléfono):
       · tienda: ninguno (no le corresponde ver a los motorizados; su
         pantalla Evidencias recibe la lista vacía y no se rompe);
       · motorizado: SOLO su propio registro. Los compañeros, para
         reasignar, salen de /companeros (solo id y nombre);
       · gestores y visor: todos, como siempre. */
    if (req.usuario.rol === 'tienda') return res.json([]);
    const pool    = await getPool();
    const request = pool.request();
    let filtro = '';
    if (req.usuario.rol === 'motorizado') {
      request.input('yo', sql.Int, req.usuario.id_motorizado || -1);
      filtro = 'WHERE m.id = @yo';
    }
    const result = await request.query(`
      SELECT m.id, m.nombre, m.iniciales, m.telefono, m.yape, m.dni, m.placa,
             m.color_avatar, m.activo, m.referencia,
             CONVERT(varchar,m.fecha_ingreso,23) AS fecha_ingreso,
             z.nombre AS zona
      FROM motorizados m
      LEFT JOIN zonas z ON z.id = m.id_zona
      ${filtro}
      ORDER BY m.nombre
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /motorizados:', err.message);
    res.status(500).json({ error: 'Error al listar motorizados' });
  }
});

/* GET /api/motorizados/companeros — a quién se le puede pasar una orden
   (ventana "Reasignar", js/reasignaciones.js): los activos, SOLO id y
   nombre. Al motorizado no se lo incluye a él mismo. Gestores y moto. */
router.get('/companeros', requireRol(...GESTORES, 'motorizado'), async (req, res) => {
  try {
    const pool    = await getPool();
    const request = pool.request();
    let filtro = '';
    if (req.usuario.rol === 'motorizado') {
      request.input('yo', sql.Int, req.usuario.id_motorizado || -1);
      filtro = 'AND id <> @yo';
    }
    const result = await request.query(`
      SELECT id, nombre FROM motorizados WHERE activo = 1 ${filtro} ORDER BY nombre`);
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /motorizados/companeros:', err.message);
    res.status(500).json({ error: 'Error al listar motorizados' });
  }
});

/* Busca el id de la zona por nombre. Sin zona → null (permitido).
   Una zona que no existe devuelve undefined: antes se guardaba vacía
   sin avisar (pasó con "Norte" y "Este" sueltos, que en la BD son una
   sola zona "Norte/Este"), y el motorizado quedaba fuera del
   autoasignar de su zona. */
async function idDeZona(pool, zona) {
  if (!zona) return null;
  const z = await pool.request()
    .input('zona', sql.NVarChar, zona)
    .query(`SELECT id FROM zonas WHERE nombre = @zona`);
  return z.recordset.length > 0 ? z.recordset[0].id : undefined;
}

/* POST /api/motorizados — solo gestores */
router.post('/', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool = await getPool();
    const m    = req.body;
    const id_zona = await idDeZona(pool, m.zona);
    if (id_zona === undefined) return res.status(400).json({ error: 'Zona no válida' });
    const r = await pool.request()
      .input('nombre',    sql.NVarChar, m.nombre)
      .input('iniciales', sql.NVarChar, m.iniciales || m.nombre.substring(0,2).toUpperCase())
      .input('id_zona',   sql.Int,      id_zona)
      .input('telefono',  sql.NVarChar, m.telefono || '')
      .input('yape',      sql.NVarChar, m.yape || m.telefono || '')
      .input('dni',       sql.NVarChar, m.dni || '')
      .input('placa',     sql.NVarChar, m.placa || '')
      .input('referencia',sql.NVarChar, m.referencia || '')
      .input('color',     sql.NVarChar, m.color || 'av-blue')
      .input('activo',    sql.Bit,      m.activo !== false ? 1 : 0)
      .query(`
        INSERT INTO motorizados (nombre,iniciales,id_zona,telefono,yape,dni,placa,referencia,color_avatar,activo)
        VALUES (@nombre,@iniciales,@id_zona,@telefono,@yape,@dni,@placa,@referencia,@color,@activo);
        SELECT SCOPE_IDENTITY() AS id;
      `);
    res.status(201).json({ id: r.recordset[0].id });
  } catch (err) {
    console.error('POST /motorizados:', err.message);
    res.status(500).json({ error: 'Error al crear el motorizado' });
  }
});

/* PUT /api/motorizados/:id — solo gestores */
router.put('/:id', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool = await getPool();
    const m    = req.body;
    const id_zona = await idDeZona(pool, m.zona);
    if (id_zona === undefined) return res.status(400).json({ error: 'Zona no válida' });
    await pool.request()
      .input('id',        sql.Int,      req.params.id)
      .input('nombre',    sql.NVarChar, m.nombre)
      .input('iniciales', sql.NVarChar, m.iniciales)
      .input('id_zona',   sql.Int,      id_zona)
      .input('telefono',  sql.NVarChar, m.telefono || '')
      .input('yape',      sql.NVarChar, m.yape || m.telefono || '')
      .input('dni',       sql.NVarChar, m.dni || '')
      .input('placa',     sql.NVarChar, m.placa || '')
      .input('referencia',sql.NVarChar, m.referencia || '')
      .input('color',     sql.NVarChar, m.color || 'av-blue')
      .input('activo',    sql.Bit,      m.activo !== false ? 1 : 0)
      .query(`
        UPDATE motorizados
        SET nombre=@nombre, iniciales=@iniciales, id_zona=@id_zona,
            telefono=@telefono, yape=@yape, dni=@dni, placa=@placa,
            referencia=@referencia, color_avatar=@color, activo=@activo
        WHERE id=@id
      `);
    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /motorizados/:id:', err.message);
    res.status(500).json({ error: 'Error al actualizar el motorizado' });
  }
});

/* DELETE /api/motorizados/:id — solo gestores */
router.delete('/:id', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`UPDATE motorizados SET activo = 0 WHERE id = @id`);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /motorizados/:id:', err.message);
    res.status(500).json({ error: 'Error al desactivar el motorizado' });
  }
});

/* DELETE /api/motorizados/:id/permanente — solo admin */
router.delete('/:id/permanente', requireRol('admin'), async (req, res) => {
  try {
    const pool = await getPool();
    const checkOrdenes = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT COUNT(*) AS total FROM ordenes WHERE id_motorizado = @id`);
    if (checkOrdenes.recordset[0].total > 0) {
      return res.status(400).json({
        error: `No se puede eliminar: este motorizado tiene ${checkOrdenes.recordset[0].total} orden(es) registrada(s). Usa la opción de desactivar en su lugar.`
      });
    }
    /* Un moto que solo RECIBIÓ pedidos de reasignación (y los rechazó)
       no tiene órdenes, pero las filas de reasignaciones lo referencian:
       sin esto, el DELETE daría un 500 por la FK */
    const checkReasig = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT COUNT(*) AS total FROM reasignaciones WHERE id_motorizado_de = @id OR id_motorizado_para = @id`);
    if (checkReasig.recordset[0].total > 0) {
      return res.status(400).json({
        error: `No se puede eliminar: este motorizado tiene ${checkReasig.recordset[0].total} pedido(s) de reasignación registrado(s). Usa la opción de desactivar en su lugar.`
      });
    }
    /* Si tiene que traer un paquete al almacén ("por_recibir") */
    const checkDevuelve = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT COUNT(*) AS total FROM ordenes WHERE id_motorizado_devuelve = @id`);
    if (checkDevuelve.recordset[0].total > 0) {
      return res.status(400).json({
        error: `No se puede eliminar: este motorizado tiene que devolver ${checkDevuelve.recordset[0].total} paquete(s) al almacén. Usa la opción de desactivar en su lugar.`
      });
    }
    /* Si tuvo paquetes, figura en el historial del almacén */
    const checkAlmacen = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT COUNT(*) AS total FROM almacen_movimientos WHERE id_motorizado = @id`);
    if (checkAlmacen.recordset[0].total > 0) {
      return res.status(400).json({
        error: `No se puede eliminar: este motorizado figura en ${checkAlmacen.recordset[0].total} movimiento(s) del almacén. Usa la opción de desactivar en su lugar.`
      });
    }
    const checkUsuario = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT COUNT(*) AS total FROM usuarios WHERE id_motorizado = @id`);
    if (checkUsuario.recordset[0].total > 0) {
      return res.status(400).json({
        error: `No se puede eliminar: este motorizado tiene un usuario de acceso vinculado. Elimina primero ese usuario en la página "Usuarios".`
      });
    }
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`DELETE FROM motorizados WHERE id = @id`);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /motorizados/:id/permanente:', err.message);
    res.status(500).json({ error: 'Error al eliminar el motorizado' });
  }
});

/* GET /api/motorizados/:id/ordenes — motorizado solo ve las suyas */
router.get('/:id/ordenes', async (req, res) => {
  try {
    /* La tienda no: serían órdenes (y clientes) de otras tiendas */
    if (req.usuario.rol === 'tienda') {
      return res.status(403).json({ error: 'Acceso denegado para este rol' });
    }
    if (req.usuario.rol === 'motorizado' &&
        req.usuario.id_motorizado !== parseInt(req.params.id, 10)) {
      return res.status(403).json({ error: 'No puedes ver las órdenes de otro motorizado' });
    }

    const pool  = await getPool();
    const fecha = req.query.fecha;
    /* El día de trabajo del motorizado es la fecha de reparto
       (ordenes.fecha_reparto = fecha_asignacion o, si no tiene, la de
       creación; ver velox_agregar_fecha_reparto.sql). "fecha" sigue
       siendo la de creación, como dato histórico. */
    /* Un período (desde + hasta, la vista agrupada del detalle de
       "Gestión / Motorizado"); si no, un día ("fecha") o todo */
    const FECHA_OK = /^\d{4}-\d{2}-\d{2}$/;
    const desde = FECHA_OK.test(req.query.desde || '') ? req.query.desde : '';
    const hasta = FECHA_OK.test(req.query.hasta || '') ? req.query.hasta : '';
    const porRango = !!(desde && hasta);
    let where = `o.id_motorizado = @id AND o.estado <> 'anulado'`;
    if (porRango) where += ` AND o.fecha_reparto BETWEEN @desde AND @hasta`;
    else if (fecha) where += ` AND o.fecha_reparto = @fecha`;
    let query = `
      SELECT o.id, o.codigo, CONVERT(varchar,o.fecha,23) AS fecha,
             CONVERT(varchar, o.fecha_reparto, 23) AS fecha_trabajo,
             t.nombre AS tienda, d.nombre AS distrito,
             o.dest_nombre, o.dest_telefono, o.dest_telefono_2, o.estado, o.metodo_pago,
             o.medio_pago, o.pago_velox, o.pago_velox_metodo, o.id_motorizado,
             o.delivery_total, o.monto_cobrado, o.monto_producto,
             o.pago_moto_total, o.monto_adicional, o.producto_especial,
             /* Mismo cálculo que SELECT_ORDEN en routes/ordenes.js */
             CASE WHEN o.medio_pago IN ('pago-tienda', 'pago-empresa')
                   AND NOT EXISTS (SELECT 1 FROM ordenes_fotos WHERE id_orden = o.id AND tipo = 'evidencia_medio_pago')
                  THEN 1 ELSE 0 END AS evidencia_pendiente,
             ${SQL_COLS_PAGO_ORDEN('pm')},
             CONVERT(varchar, cm.fecha_pago, 23) AS dia_fecha_pago
      FROM ordenes o
      JOIN tiendas   t ON t.id = o.id_tienda
      JOIN distritos d ON d.id = o.id_distrito
      LEFT JOIN caja_pagos_motorizados cm
             ON cm.id_motorizado = o.id_motorizado AND cm.fecha_dia = o.fecha_reparto AND cm.pagado = 1
      OUTER APPLY (${SQL_PAGO_ORDEN_VIGENTE('moto')}) pm
      WHERE ${where}
    `;
    /* Por día (el más reciente arriba) y, dentro del día, la última
       asignada arriba (asignada_en, hora de Lima). Las que no tienen
       hora (anteriores a la columna) van al final del día, por id. */
    query += ` ORDER BY o.fecha_reparto DESC, o.asignada_en DESC, o.id DESC`;
    /* El motorizado: siempre el id del token (arriba ya se frenó otro id) */
    const idMoto = req.usuario.rol === 'motorizado' ? req.usuario.id_motorizado : parseInt(req.params.id, 10);
    /* Los mismos parámetros para las órdenes y para sus fotos */
    const nuevoRequest = () => {
      const r = pool.request().input('id', sql.Int, idMoto);
      if (porRango) r.input('desde', sql.Date, desde).input('hasta', sql.Date, hasta);
      else if (fecha) r.input('fecha', sql.Date, fecha);
      return r;
    };
    /* Todas las fotos de estas órdenes, en UNA consulta y con el mismo
       WHERE (server/fotos-ordenes.js) */
    const [result, fotos, rv] = await Promise.all([
      nuevoRequest().query(query),
      nuevoRequest().query(sqlFotosDeOrdenes(where, req.usuario.rol)),
      /* Autogestión de la Caja (D-041): pagos en revisión, rechazos y ajustes */
      revisionCajaDe(pool, 'moto', idMoto),
    ]);
    const fotosDe = agruparFotos(fotos.recordset);
    /* La plata de cada orden sale del motor de la Caja (calcularOrdenCaja),
       la misma cuenta que Caja → Motorizados. Antes el navegador tomaba el
       "por cobrar" de toda orden entregada o ausente como si el moto lo
       hubiera cobrado (también un ausente, un Pago tienda o un Pago Velox).
       caja.* va en soles:
         en_mano (efectivo + yape) = lo que el moto tuvo en la mano
         pago_moto = su delivery (entregado / ausente / devolución)
         saldo_moto = en_mano − pago_moto: > 0 le debe a Velox, < 0 Velox le debe */
    res.json(result.recordset.map(o => {
      const c = calcularOrdenCaja(o);
      const pagoOrden = pagoOrdenParaPantalla(o, 'pm');
      const { dia_fecha_pago, ...fila } = sinColsPagoOrden(o, 'pm');
      return {
        ...fila,
        fotos: fotosDe.get(Number(o.id)) || [],
        caja: {
          cobrable: c.cobrable,
          delivery: aSoles(c.delivery),
          en_mano_efectivo: aSoles(c.en_mano_efectivo),
          en_mano_yape: aSoles(c.en_mano_yape),
          en_mano: aSoles(c.en_mano_moto),
          directo_velox: aSoles(c.directo_velox),
          pago_moto: aSoles(c.pago_moto),
          saldo_moto: aSoles(c.saldo_moto),
          medio_por_definir: c.medio_por_definir,
          /* Se pagó sola con el moto (botón NO / SÍ de Caja → Motorizados):
             { fecha_pago, saldo, foto_url, foto_pendiente }. Solo el lado
             moto: el de la tienda no le llega. */
          pago_orden: pagoOrden,
          /* La liquidó su día ("Marcar pagado" de Caja → Motorizados), si
             no se pagó sola: la fecha del pago, como en Mi cuenta */
          fecha_pago: pagoOrden ? null : (dia_fecha_pago || null),
          /* D-041: el pago de esta orden en revisión ({saldo, subido_en}) o su
             último rechazo ({motivo, en}); y su día: el pago del día en
             revisión y el AJUSTE (> 0 el moto le debe a Velox) */
          ...rv.orden(o.id),
          dia_caja: rv.dia(o.fecha_trabajo),
        },
      };
    }));
  } catch (err) {
    console.error('GET /motorizados/:id/ordenes:', err.message);
    res.status(500).json({ error: 'Error al listar las órdenes del motorizado' });
  }
});

module.exports = router;
