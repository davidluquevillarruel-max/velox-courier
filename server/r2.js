/* ============================================================
   server/r2.js — Cloudflare R2 (evidencia fotográfica)
   Ver DECISIONES.md D-003. El servidor NUNCA toca el archivo:
   solo emite una URL firmada (presigned PUT) para que el celular
   suba la foto directo a R2, y guarda la URL final en la BD.

   Variables de entorno necesarias (server/.env, NO commitear):
     R2_ACCOUNT_ID        — Account ID de Cloudflare
     R2_ACCESS_KEY_ID     — Access Key ID del token R2
     R2_SECRET_ACCESS_KEY — Secret Access Key del token R2
     R2_BUCKET            — nombre del bucket (ej: velox-evidencias)
     R2_PUBLIC_URL         — base pública para LEER las fotos
                             (dominio propio conectado al bucket,
                             o la URL r2.dev si la habilitaste)

   Mientras esas variables no estén configuradas, r2Habilitado()
   devuelve false y las rutas que dependen de esto responden con
   un error claro en vez de romper el servidor — este módulo es
   opcional hasta que se complete el setup (ver DECISIONES.md D-003).
   ============================================================ */

const { S3Client, PutObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const crypto = require('crypto');

function r2Habilitado() {
  return !!(
    process.env.R2_ACCOUNT_ID &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    process.env.R2_BUCKET &&
    process.env.R2_PUBLIC_URL
  );
}

let cliente = null;
function getCliente() {
  if (!cliente) {
    cliente = new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId:     process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    });
  }
  return cliente;
}

/* Extensión permitida según el tipo de archivo que sube el navegador
   (siempre imágenes — evidencia fotográfica) */
const TIPOS_PERMITIDOS = {
  'image/jpeg': 'jpg',
  'image/png':  'png',
  'image/webp': 'webp',
};

/* Carpetas del bucket, una por clase de foto */
const CARPETAS = ['productos', 'evidencias', 'devoluciones', 'devoluciones-tienda', 'entregas', 'cambios', 'intentos', 'comprobantes'];

/* Genera una URL firmada de subida (PUT) válida por 5 minutos, y la
   URL pública final donde va a quedar la foto una vez subida.
   ordenId se usa para armar una ruta legible dentro del bucket, y
   carpeta separa los tipos de foto (ver CARPETAS: 'evidencias' para
   el medio de pago, 'productos' para la foto que se toma al crear la
   orden, 'devoluciones' y 'devoluciones-tienda' para las fotos de
   devolución, 'entregas', 'cambios' e 'intentos' para las que toma el
   motorizado al cerrar la orden). Una carpeta desconocida cae en
   'evidencias'.
   Si viene idSubida (la cola de fotos del celular), el nombre del
   archivo sale de ese id: así cada reintento de la misma foto pisa
   el mismo objeto en vez de dejar copias huérfanas en el bucket. */
async function generarUrlSubidaEvidencia(ordenId, contentType, carpeta, idSubida) {
  const ext = TIPOS_PERMITIDOS[contentType];
  if (!ext) {
    throw new Error('Tipo de imagen no permitido (usa JPEG, PNG o WEBP)');
  }

  const prefijo = CARPETAS.includes(carpeta) ? carpeta : 'evidencias';
  return firmarSubida(`${prefijo}/orden-${parseInt(ordenId, 10)}`, contentType, ext, idSubida);
}

/* Foto del pago de "Marcar pagado" en la Caja: no es de una orden sino
   de una liquidación, en su propia carpeta: pagos-tienda/ (Caja Tienda)
   o pagos-moto/ (Caja de motorizados), liquidacion-<id>/. Mismo PUT
   firmado. */
const CARPETA_PAGOS_TIENDA = 'pagos-tienda';
const CARPETA_PAGOS_MOTO = 'pagos-moto';
async function generarUrlSubidaLiquidacion(carpeta, idLiquidacion, contentType, idSubida) {
  const ext = TIPOS_PERMITIDOS[contentType];
  if (!ext) {
    throw new Error('Tipo de imagen no permitido (usa JPEG, PNG o WEBP)');
  }
  return firmarSubida(`${carpeta}/liquidacion-${parseInt(idLiquidacion, 10)}`, contentType, ext, idSubida);
}
const generarUrlSubidaPagoTienda = (id, contentType, idSubida) =>
  generarUrlSubidaLiquidacion(CARPETA_PAGOS_TIENDA, id, contentType, idSubida);
const generarUrlSubidaPagoMoto = (id, contentType, idSubida) =>
  generarUrlSubidaLiquidacion(CARPETA_PAGOS_MOTO, id, contentType, idSubida);

/* Archivos de una factura (Caja → Facturas, solo admin): PDF o imagen,
   en facturas/tienda-<id>/factura-<id>/. El tamaño va firmado
   (ContentLength): R2 rechaza un archivo distinto del declarado, y el
   declarado no puede pasar de MAX_BYTES_FACTURA. */
const CARPETA_FACTURAS = 'facturas';
const TIPOS_FACTURA = { ...TIPOS_PERMITIDOS, 'application/pdf': 'pdf' };
const MAX_BYTES_FACTURA = 10 * 1024 * 1024;
async function generarUrlSubidaFactura(idTienda, idFactura, contentType, idSubida, tamano) {
  const ext = TIPOS_FACTURA[contentType];
  if (!ext) throw new Error('Tipo de archivo no permitido (usa PDF, JPEG, PNG o WEBP)');
  const bytes = parseInt(tamano, 10);
  if (!(bytes > 0) || bytes > MAX_BYTES_FACTURA) throw new Error('El archivo tiene que pesar hasta 10 MB');
  return firmarSubida(`${CARPETA_FACTURAS}/tienda-${parseInt(idTienda, 10)}/factura-${parseInt(idFactura, 10)}`,
    contentType, ext, idSubida, bytes);
}

/* PUT firmado (5 min) para carpeta/<idSubida o aleatorio>.<ext>
   (bytes: opcional, el tamaño exacto que se va a subir) */
async function firmarSubida(carpeta, contentType, ext, idSubida, bytes) {
  const base = idSubida || `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const nombreArchivo = `${carpeta}/${base}.${ext}`;

  const comando = new PutObjectCommand({
    Bucket: process.env.R2_BUCKET,
    Key: nombreArchivo,
    ContentType: contentType,
    ...(bytes ? { ContentLength: bytes } : {}),
  });

  const uploadUrl = await getSignedUrl(getCliente(), comando, { expiresIn: 300 });
  const publicUrl = `${process.env.R2_PUBLIC_URL.replace(/\/$/, '')}/${nombreArchivo}`;

  return { uploadUrl, publicUrl };
}

/* ── Reportes del día en imagen (PNG): tienda (D-017) y motorizado ──
   No son fotos: los dibuja el navegador (js/reporte-tienda.js,
   js/reporte-moto.js) y se suben con el mismo PUT firmado. El nombre
   es FIJO por quién + fecha, así "Generar de nuevo" pisa el mismo
   archivo y la URL no cambia, pero lleva una firma HMAC para que no
   se pueda adivinar la URL de otro cambiando el número. No se guarda
   nada en la BD: la URL se vuelve a calcular y "cuándo" sale del
   LastModified de R2.
   Cache-Control no-cache: al regenerar, el navegador no muestra la
   vieja (el CORS del bucket permite el encabezado cache-control).
   El texto que entra al HMAC de cada tipo no se puede cambiar: si
   cambia, cambian las URLs de los reportes ya mandados. */
const CACHE_REPORTE = 'no-cache, max-age=0';
const TIPOS_REPORTE = {
  tienda: { etiqueta: 'velox-reporte-tienda', ruta: (id, fecha, firma) => `reportes/tienda-${id}/${fecha}-${firma}.png` },
  moto:   { etiqueta: 'velox-reporte-moto',   ruta: (id, fecha, firma) => `reportes-moto/${id}-${fecha}-${firma}.png` },
};

function claveReporte(tipo, idQuien, fecha) {
  const cfg = TIPOS_REPORTE[tipo];
  if (!cfg) throw new Error('Tipo de reporte desconocido: ' + tipo);
  const secreto = process.env.JWT_SECRET;
  if (!secreto) throw new Error('Falta JWT_SECRET para firmar el nombre del reporte');
  const id = parseInt(idQuien, 10);
  const firma = crypto.createHmac('sha256', secreto)
    .update(`${cfg.etiqueta}|${id}|${fecha}`).digest('hex').slice(0, 16);
  return cfg.ruta(id, fecha, firma);
}

function urlPublicaDe(clave) {
  return `${process.env.R2_PUBLIC_URL.replace(/\/$/, '')}/${clave}`;
}

/* PUT firmado (5 min) del reporte. El navegador tiene que mandar
   exactamente estos dos encabezados. */
async function generarUrlSubidaReporte(tipo, idQuien, fecha) {
  const clave = claveReporte(tipo, idQuien, fecha);
  const comando = new PutObjectCommand({
    Bucket: process.env.R2_BUCKET,
    Key: clave,
    ContentType: 'image/png',
    CacheControl: CACHE_REPORTE,
  });
  const uploadUrl = await getSignedUrl(getCliente(), comando, { expiresIn: 300 });
  return { uploadUrl, publicUrl: urlPublicaDe(clave), headers: { 'Content-Type': 'image/png', 'Cache-Control': CACHE_REPORTE } };
}

/* { url, generado_en } si el reporte ya existe en R2; null si no
   existe o no se pudo consultar (no es motivo para cortar nada) */
async function infoReporte(tipo, idQuien, fecha) {
  const clave = claveReporte(tipo, idQuien, fecha);
  try {
    const r = await getCliente().send(new HeadObjectCommand({ Bucket: process.env.R2_BUCKET, Key: clave }));
    return { url: urlPublicaDe(clave), generado_en: r.LastModified ? r.LastModified.toISOString() : null };
  } catch (err) {
    const status = err && err.$metadata && err.$metadata.httpStatusCode;
    if (status !== 404) console.warn('R2 HEAD reporte:', err.name || err.message);
    return null;
  }
}

/* true si la URL es una foto de NUESTRO bucket y de ESA orden. Evita
   que un cliente registre como evidencia una URL cualquiera. */
function esUrlDeOrden(url, ordenId) {
  if (!r2Habilitado() || typeof url !== 'string') return false;
  const base = process.env.R2_PUBLIC_URL.replace(/\/$/, '');
  const id   = parseInt(ordenId, 10);
  return CARPETAS.some((c) => url.startsWith(`${base}/${c}/orden-${id}/`));
}

/* Lo mismo para la foto de una liquidación */
function esUrlDeLiquidacion(carpeta, url, idLiquidacion) {
  if (!r2Habilitado() || typeof url !== 'string') return false;
  const base = process.env.R2_PUBLIC_URL.replace(/\/$/, '');
  return url.startsWith(`${base}/${carpeta}/liquidacion-${parseInt(idLiquidacion, 10)}/`);
}
const esUrlDePagoTienda = (url, id) => esUrlDeLiquidacion(CARPETA_PAGOS_TIENDA, url, id);
const esUrlDePagoMoto = (url, id) => esUrlDeLiquidacion(CARPETA_PAGOS_MOTO, url, id);

/* Lo mismo para un archivo de una factura */
function esUrlDeFactura(url, idTienda, idFactura) {
  if (!r2Habilitado() || typeof url !== 'string') return false;
  const base = process.env.R2_PUBLIC_URL.replace(/\/$/, '');
  return url.startsWith(`${base}/${CARPETA_FACTURAS}/tienda-${parseInt(idTienda, 10)}/factura-${parseInt(idFactura, 10)}/`);
}

module.exports = {
  generarUrlSubidaReporte, infoReporte,
  r2Habilitado, generarUrlSubidaEvidencia, esUrlDeOrden, TIPOS_PERMITIDOS,
  generarUrlSubidaPagoTienda, esUrlDePagoTienda,
  generarUrlSubidaPagoMoto, esUrlDePagoMoto,
  generarUrlSubidaFactura, esUrlDeFactura, TIPOS_FACTURA, MAX_BYTES_FACTURA,
};
