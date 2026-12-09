/* ============================================================
   server/routes/facturas.js — Caja → Facturas (SOLO admin)
   Montado en /api/caja/facturas (server.js, antes de /api/caja).
   La lógica (semanas, montos, aviso de cambio) está en caja-facturas.js.

   GET  /                      ?desde=&hasta= | ?todos=1  semanas tienda × semana
   GET  /semana                ?id_tienda=&desde=(lunes)   órdenes de una semana
   POST /                      { id_tienda, desde, numero, fecha_emision, archivos, monto }
                               crea la factura; los archivos los sube después la cola
   POST /:id/deshacer          { motivo }  la anula (la fila queda)
   Archivos (las mismas tres rutas de la cola de fotos que el pago de la Caja):
   POST /:id/evidencia/presigned  { contentType, idSubida, tamano }
   POST /:id/foto/registrar       { url, idSubida }
   POST /:id/foto/local?idSubida= (MODO PRUEBA, sin R2: el body es el archivo)
   GET  /:id/foto/:fotoId         sirve el archivo local (modo prueba)
   ============================================================ */
const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');
const { requireAuth, requireRol } = require('../middleware/auth');
const { r2Habilitado, generarUrlSubidaFactura, esUrlDeFactura, TIPOS_FACTURA, MAX_BYTES_FACTURA } = require('../r2');
const { guardarFoto, rutaArchivo, existeFoto } = require('../almacenamiento-local');
const { aCentimos, aSoles } = require('../caja-motor');
const { ahoraLima } = require('../avisos');
const {
  esFecha, lunesDe, sumarDias, hoyLima, semanaCerrada,
  ordenesFacturables, semanasFacturas, semanaParaPantalla, revisarFacturasTienda,
} = require('../caja-facturas');

router.use(requireAuth);
router.use(requireRol('admin'));

const MAX_ARCHIVOS = 3;
const PREFIJO_LOCAL = 'factura';
const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function leerIdSubida(valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  return (typeof valor === 'string' && REGEX_UUID.test(valor)) ? valor.toLowerCase() : false;
}
/* El tipo del archivo sale de la extensión de su URL */
function tipoDeUrl(url) {
  const ext = String(url).split('?')[0].split('.').pop().toLowerCase();
  const tipo = Object.keys(TIPOS_FACTURA).find(t => TIPOS_FACTURA[t] === ext);
  return tipo || 'image/jpeg';
}

/* GET / — las semanas del período */
router.get('/', async (req, res) => {
  try {
    const todos = req.query.todos === '1';
    const { desde, hasta } = req.query;
    if (!todos && (!esFecha(desde) || !esFecha(hasta) || desde > hasta)) {
      return res.status(400).json({ error: 'Período no válido' });
    }
    const pool = await getPool();
    const r = await semanasFacturas(pool, todos ? {} : { desde, hasta });
    const semanas = r.semanas.map(semanaParaPantalla);
    let pendiente = 0, facturado = 0;
    for (const f of r.semanas) {
      if (f.estado === 'pendiente') pendiente += f.monto;
      if (f.factura) facturado += f.factura.monto;
    }
    res.json({
      desde: r.desde, hasta: r.hasta, hoy: r.hoy, semanas,
      totales: {
        semanas_pendientes: r.semanas.filter(f => f.estado === 'pendiente').length,
        monto_pendiente: aSoles(pendiente),
        semanas_facturadas: r.semanas.filter(f => f.factura).length,
        monto_facturado: aSoles(facturado),
        con_cambio: r.semanas.filter(f => f.factura && f.cambio).length,
      },
    });
  } catch (err) {
    console.error('GET /caja/facturas:', err.message);
    res.status(500).json({ error: 'Error al obtener las facturas' });
  }
});

/* GET /semana — las órdenes de una tienda en una semana */
router.get('/semana', async (req, res) => {
  try {
    const idTienda = parseInt(req.query.id_tienda, 10);
    const desde = req.query.desde;
    if (!idTienda || !esFecha(desde) || lunesDe(desde) !== desde) {
      return res.status(400).json({ error: 'Semana no válida' });
    }
    const pool = await getPool();
    const ordenes = await ordenesFacturables(pool, { desde, hasta: sumarDias(desde, 6), idTienda, soloConFactura: false });
    const r = await semanasFacturas(pool, { desde, hasta: desde, idTienda });
    const fila = r.semanas.find(f => f.id_tienda === idTienda && f.desde === desde) || null;
    res.json({
      semana: fila ? semanaParaPantalla(fila) : null,
      ordenes: ordenes.map(o => ({
        id: o.id, codigo: o.codigo, fecha: o.fecha, estado: o.estado, cliente: o.dest_nombre || '',
        delivery_base: Number(o.delivery_base) || 0, monto_adicional: Number(o.monto_adicional) || 0,
        delivery: aSoles(o.delivery), prepago: o.es_prepago,
      })),
    });
  } catch (err) {
    console.error('GET /caja/facturas/semana:', err.message);
    res.status(500).json({ error: 'Error al obtener las órdenes de la semana' });
  }
});

/* POST / — "Subir factura": crea la factura de una semana cerrada */
router.post('/', async (req, res) => {
  try {
    const b = req.body || {};
    const idTienda = parseInt(b.id_tienda, 10);
    const desde = b.desde;
    const numero = typeof b.numero === 'string' ? b.numero.trim() : '';
    const archivos = parseInt(b.archivos, 10);
    if (!idTienda || !esFecha(desde) || lunesDe(desde) !== desde) {
      return res.status(400).json({ error: 'Semana no válida' });
    }
    if (!numero || numero.length > 40) {
      return res.status(400).json({ error: 'Poné el número de factura (hasta 40 caracteres).' });
    }
    const hoy = hoyLima();
    if (!esFecha(b.fecha_emision) || b.fecha_emision > hoy) {
      return res.status(400).json({ error: 'La fecha de emisión no es válida (no puede ser futura).' });
    }
    if (!(archivos >= 1 && archivos <= MAX_ARCHIVOS)) {
      return res.status(400).json({ error: `Subí entre 1 y ${MAX_ARCHIVOS} archivos de la factura.` });
    }
    if (!semanaCerrada(desde, hoy)) {
      return res.status(400).json({ error: 'Solo se factura una semana ya cerrada (después de su domingo).' });
    }

    const pool = await getPool();
    const t = await pool.request().input('id', sql.Int, idTienda)
      .query('SELECT nombre, factura FROM tiendas WHERE id = @id');
    if (!t.recordset.length) return res.status(404).json({ error: 'Tienda no encontrada' });
    if (!t.recordset[0].factura) return res.status(400).json({ error: 'Esa tienda no tiene Factura = SÍ.' });

    const ordenes = await ordenesFacturables(pool, { desde, hasta: sumarDias(desde, 6), idTienda, soloConFactura: false });
    const monto = ordenes.reduce((s, o) => s + o.delivery, 0);
    if (!monto) return res.status(400).json({ error: 'Esa semana no tiene servicio para facturar.' });
    /* El monto que vio el admin tiene que ser el de ahora */
    if (b.monto === undefined || aCentimos(b.monto) !== monto) {
      return res.status(409).json({ error: `El monto de la semana cambió: ahora es S/ ${(monto / 100).toFixed(2)}.`,
        montoCambio: true, monto: aSoles(monto) });
    }

    let id;
    try {
      const r = await pool.request()
        .input('id_tienda', sql.Int, idTienda)
        .input('desde', sql.Date, desde)
        .input('hasta', sql.Date, sumarDias(desde, 6))
        .input('numero', sql.NVarChar(40), numero)
        .input('fecha_emision', sql.Date, b.fecha_emision)
        .input('monto', sql.Decimal(10, 2), aSoles(monto))
        .input('ordenes', sql.Int, ordenes.length)
        .input('archivos', sql.TinyInt, archivos)
        .input('id_usuario', sql.Int, req.usuario.id)
        .input('usuario', sql.NVarChar(100), (req.usuario.nombre || '').slice(0, 100))
        .input('ahora', sql.VarChar(19), ahoraLima())
        .query(`
          INSERT INTO caja_facturas (id_tienda, semana_desde, semana_hasta, numero, fecha_emision, monto, ordenes,
                                     archivos, id_usuario, usuario_nombre, creada_en)
          OUTPUT CAST(INSERTED.id AS varchar(20)) AS id
          VALUES (@id_tienda, @desde, @hasta, @numero, @fecha_emision, @monto, @ordenes, @archivos, @id_usuario,
                  @usuario, CONVERT(datetime2(0), @ahora, 120))
        `);
      id = r.recordset[0].id;
    } catch (err) {
      if (err.number === 2601 || err.number === 2627) {
        return res.status(409).json({ error: 'Esa semana ya está facturada.' });
      }
      throw err;
    }
    res.status(201).json({ ok: true, id, monto: aSoles(monto), ordenes: ordenes.length });
  } catch (err) {
    console.error('POST /caja/facturas:', err.message);
    res.status(500).json({ error: 'Error al guardar la factura' });
  }
});

/* POST /:id/deshacer — la semana vuelve a "Pendiente de factura" */
router.post('/:id/deshacer', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const motivo = typeof (req.body || {}).motivo === 'string' ? req.body.motivo.trim() : '';
    if (!id) return res.status(400).json({ error: 'Factura no válida' });
    if (motivo.length < 3 || motivo.length > 300) {
      return res.status(400).json({ error: 'Escribí el motivo (de 3 a 300 caracteres).' });
    }
    const pool = await getPool();
    const r = await pool.request()
      .input('id', sql.BigInt, id)
      .input('id_usuario', sql.Int, req.usuario.id)
      .input('por', sql.NVarChar(100), (req.usuario.nombre || '').slice(0, 100))
      .input('motivo', sql.NVarChar(300), motivo)
      .input('ahora', sql.VarChar(19), ahoraLima())
      .query(`
        UPDATE caja_facturas
        SET anulada_en = CONVERT(datetime2(0), @ahora, 120), id_usuario_anula = @id_usuario,
            anulada_por = @por, motivo_anula = @motivo
        WHERE id = @id AND anulada_en IS NULL;
        SELECT @@ROWCOUNT AS filas, (SELECT id_tienda FROM caja_facturas WHERE id = @id) AS id_tienda;
      `);
    const fila = r.recordset[0];
    if (!fila.filas) {
      return res.status(fila.id_tienda ? 409 : 404).json({ error: fila.id_tienda ? 'Esa factura ya estaba deshecha.' : 'Factura no encontrada' });
    }
    /* Cierra su aviso de cambio, si tenía */
    revisarFacturasTienda(pool, fila.id_tienda).catch(err => console.error('revisarFacturasTienda:', err.message));
    res.json({ ok: true });
  } catch (err) {
    console.error('POST /caja/facturas/:id/deshacer:', err.message);
    res.status(500).json({ error: 'Error al deshacer la factura' });
  }
});

/* ── Archivos de la factura (la cola, como las fotos del pago) ──── */
async function leerFactura(req, res, pool) {
  const id = parseInt(req.params.id, 10);
  if (!id) { res.status(400).json({ error: 'Factura no válida' }); return null; }
  const r = await pool.request().input('id', sql.BigInt, id)
    .query('SELECT id_tienda, archivos FROM caja_facturas WHERE id = @id');
  if (!r.recordset.length) { res.status(404).json({ error: 'Factura no encontrada' }); return null; }
  return { id, id_tienda: r.recordset[0].id_tienda, archivos: r.recordset[0].archivos };
}
async function archivoPorIdSubida(pool, idSubida) {
  if (!idSubida) return null;
  const r = await pool.request().input('id_subida', sql.UniqueIdentifier, idSubida)
    .query(`SELECT id, CAST(id_factura AS varchar(20)) AS id_factura, url
            FROM caja_facturas_archivos WHERE id_subida = @id_subida`);
  return r.recordset[0] || null;
}
async function lleno(pool, f) {
  const r = await pool.request().input('id', sql.BigInt, f.id)
    .query('SELECT COUNT(*) AS total FROM caja_facturas_archivos WHERE id_factura = @id');
  return r.recordset[0].total >= Math.min(f.archivos, MAX_ARCHIVOS);
}
async function registrar(pool, id, url, tipo, idSubida) {
  try {
    const r = await pool.request()
      .input('id', sql.BigInt, id).input('url', sql.NVarChar(500), url)
      .input('tipo', sql.NVarChar(40), tipo).input('id_subida', sql.UniqueIdentifier, idSubida || null)
      .query(`INSERT INTO caja_facturas_archivos (id_factura, url, tipo, id_subida)
              OUTPUT INSERTED.id VALUES (@id, @url, @tipo, @id_subida)`);
    return { archivoId: r.recordset[0].id, nueva: true };
  } catch (err) {
    if (idSubida && (err.number === 2601 || err.number === 2627)) {
      const existente = await archivoPorIdSubida(pool, idSubida);
      if (existente) return { archivoId: existente.id, nueva: false, existente };
    }
    throw err;
  }
}
const MSG_LLENO = 'Esta factura ya tiene todos sus archivos';
const MSG_OTRA = 'Ese identificador de subida ya se usó para otro archivo';

router.post('/:id/evidencia/presigned', async (req, res) => {
  try {
    const pool = await getPool();
    const f = await leerFactura(req, res, pool);
    if (!f) return;
    if (!r2Habilitado()) return res.status(503).json({ error: 'El almacenamiento de archivos todavía no está configurado.' });
    const idSubida = leerIdSubida(req.body.idSubida);
    if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });
    if (!(await archivoPorIdSubida(pool, idSubida)) && await lleno(pool, f)) {
      return res.status(409).json({ error: MSG_LLENO });
    }
    const { uploadUrl, publicUrl } = await generarUrlSubidaFactura(f.id_tienda, f.id, req.body.contentType, idSubida, req.body.tamano);
    res.json({ uploadUrl, publicUrl });
  } catch (err) {
    console.error('POST /caja/facturas/:id/evidencia/presigned:', err.message);
    res.status(400).json({ error: err.message || 'Error al generar la URL de subida' });
  }
});

router.post('/:id/foto/registrar', async (req, res) => {
  try {
    const pool = await getPool();
    const f = await leerFactura(req, res, pool);
    if (!f) return;
    const idSubida = leerIdSubida(req.body.idSubida);
    if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });
    const { url } = req.body;
    if (!url || typeof url !== 'string' || url.length > 500 || !esUrlDeFactura(url, f.id_tienda, f.id)) {
      return res.status(400).json({ error: 'URL de archivo no válida' });
    }
    const previa = await archivoPorIdSubida(pool, idSubida);
    if (previa) {
      if (previa.id_factura !== String(f.id)) return res.status(409).json({ error: MSG_OTRA });
      return res.json({ ok: true, fotoId: previa.id, url: previa.url, repetida: true });
    }
    if (await lleno(pool, f)) return res.status(409).json({ error: MSG_LLENO });
    const reg = await registrar(pool, f.id, url, tipoDeUrl(url), idSubida);
    if (!reg.nueva) {
      if (reg.existente.id_factura !== String(f.id)) return res.status(409).json({ error: MSG_OTRA });
      return res.json({ ok: true, fotoId: reg.archivoId, url: reg.existente.url, repetida: true });
    }
    res.status(201).json({ ok: true, fotoId: reg.archivoId, url });
  } catch (err) {
    console.error('POST /caja/facturas/:id/foto/registrar:', err.message);
    res.status(500).json({ error: 'Error al registrar el archivo' });
  }
});

/* MODO PRUEBA (sin R2): el archivo al disco local */
router.post('/:id/foto/local',
  express.raw({ type: ['image/jpeg', 'application/pdf'], limit: MAX_BYTES_FACTURA }),
  async (req, res) => {
    try {
      const pool = await getPool();
      if (r2Habilitado()) return res.status(409).json({ error: 'R2 ya está configurado: el archivo debe subirse a R2.' });
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'No llegó ningún archivo (PDF o JPEG).' });
      }
      const f = await leerFactura(req, res, pool);
      if (!f) return;
      const idSubida = leerIdSubida(req.query.idSubida);
      if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });
      const tipo = req.headers['content-type'] === 'application/pdf' ? 'application/pdf' : 'image/jpeg';
      const urlLocal = archivoId => `/api/caja/facturas/${f.id}/foto/${archivoId}`;
      let reg;
      const previa = await archivoPorIdSubida(pool, idSubida);
      if (previa) reg = { archivoId: previa.id, nueva: false, existente: previa };
      else {
        if (await lleno(pool, f)) return res.status(409).json({ error: MSG_LLENO });
        reg = await registrar(pool, f.id, '', tipo, idSubida);
      }
      if (!reg.nueva) {
        if (reg.existente.id_factura !== String(f.id)) return res.status(409).json({ error: MSG_OTRA });
        if (existeFoto(f.id, reg.archivoId, PREFIJO_LOCAL) && reg.existente.url) {
          return res.json({ ok: true, fotoId: reg.archivoId, url: reg.existente.url, modo: 'local', repetida: true });
        }
      }
      try {
        await guardarFoto(f.id, reg.archivoId, req.body, PREFIJO_LOCAL);
      } catch (errDisco) {
        if (reg.nueva) {
          await pool.request().input('id', sql.BigInt, reg.archivoId).query('DELETE FROM caja_facturas_archivos WHERE id = @id');
        }
        throw errDisco;
      }
      await pool.request().input('id', sql.BigInt, reg.archivoId).input('url', sql.NVarChar(500), urlLocal(reg.archivoId))
        .query('UPDATE caja_facturas_archivos SET url = @url WHERE id = @id');
      res.status(reg.nueva ? 201 : 200).json({ ok: true, fotoId: reg.archivoId, url: urlLocal(reg.archivoId), modo: 'local' });
    } catch (err) {
      console.error('POST /caja/facturas/:id/foto/local:', err.message);
      res.status(500).json({ error: 'Error al guardar el archivo' });
    }
  }
);

router.get('/:id/foto/:fotoId', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const archivoId = parseInt(req.params.fotoId, 10);
    if (!id || !archivoId) return res.status(400).json({ error: 'Identificador no válido' });
    const pool = await getPool();
    const r = await pool.request().input('id', sql.BigInt, archivoId).input('id_factura', sql.BigInt, id)
      .query('SELECT tipo FROM caja_facturas_archivos WHERE id = @id AND id_factura = @id_factura');
    if (!r.recordset.length || !existeFoto(id, archivoId, PREFIJO_LOCAL)) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }
    /* El nombre en disco termina en .jpg: el tipo real va de la BD */
    res.type(r.recordset[0].tipo);
    res.sendFile(rutaArchivo(id, archivoId, PREFIJO_LOCAL));
  } catch (err) {
    console.error('GET /caja/facturas/:id/foto/:fotoId:', err.message);
    res.status(500).json({ error: 'Error al obtener el archivo' });
  }
});

module.exports = router;
