/* ============================================================
   server/fotos-ordenes.js — las fotos de una lista de órdenes

   Para las tablas de órdenes de Clientes / Tiendas
   (GET /tiendas/:id/ordenes) y de Gestión / Motorizado
   (GET /motorizados/:id/ordenes): cada orden lleva
   fotos = [{ tipo, url }], en el orden en que se subieron.

   UNA sola consulta por pantalla, con el MISMO WHERE que la consulta
   de las órdenes (y los mismos parámetros, que salen del token): una
   tienda o un moto nunca recibe fotos de órdenes que no puede ver.
   Regla (25/11): si ves la orden, ves todas sus fotos (todos los
   tipos de ordenes_fotos), para todos los roles.
   Excepción (4/12, pago orden por orden): los comprobantes de plata
   no cruzan entre la tienda y el moto (con ellos se calcularía el
   margen de Velox, como en recortar-por-rol.js):
   · la tienda no ve el comprobante del pago al moto;
   · el moto no ve ni el del prepago ni el del pago a la tienda.
   El almacenero (9/12) no ve plata: ninguna foto de pago ni comprobante
   (sí las del producto, la entrega, los intentos y las devoluciones).
   Un solo lugar: TIPOS_FOTO_OCULTOS / sqlTiposOcultos / fotoVisiblePara.
   ============================================================ */

const TIPOS_FOTO_OCULTOS = {
  tienda:     ['comprobante_pago_moto'],
  motorizado: ['comprobante_prepago', 'comprobante_pago_tienda'],
  almacenero: ['evidencia_medio_pago', 'comprobante_prepago', 'comprobante_pago_tienda', 'comprobante_pago_moto'],
};

/* ' AND f.tipo NOT IN (...)' para el rol (constantes, sin parámetros) */
function sqlTiposOcultos(rol, alias = 'f') {
  const t = TIPOS_FOTO_OCULTOS[rol];
  if (!t || !t.length) return '';
  return ` AND ${alias}.tipo NOT IN (${t.map(x => `'${x}'`).join(',')})`;
}

function fotoVisiblePara(rol, tipo) {
  return !(TIPOS_FOTO_OCULTOS[rol] || []).includes(tipo);
}

/* whereOrdenes: el WHERE de la consulta de las órdenes, con alias "o"
   (ej. "o.id_tienda = @id AND o.estado <> 'anulado' AND …") */
function sqlFotosDeOrdenes(whereOrdenes, rol) {
  return `
    SELECT f.id_orden, f.tipo, f.url
    FROM ordenes_fotos f
    JOIN ordenes o ON o.id = f.id_orden
    WHERE ${whereOrdenes} AND f.url <> ''${sqlTiposOcultos(rol)}
    ORDER BY f.id_orden, f.subido_en, f.id`;
}

/* recordset de sqlFotosDeOrdenes → Map(id_orden → [{ tipo, url }]) */
function agruparFotos(recordset) {
  const porOrden = new Map();
  recordset.forEach((f) => {
    const id = Number(f.id_orden);
    if (!porOrden.has(id)) porOrden.set(id, []);
    porOrden.get(id).push({ tipo: f.tipo, url: f.url });
  });
  return porOrden;
}

module.exports = { sqlFotosDeOrdenes, agruparFotos, sqlTiposOcultos, fotoVisiblePara, TIPOS_FOTO_OCULTOS };
