/* ============================================================
   routes/ordenes.js — Endpoints de órdenes
   Protegido: requiere sesión. El alcance de los datos se decide
   con el rol de la SESIÓN, nunca con parámetros del cliente.
   ============================================================ */

const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');
const { sumaEnCajaTienda, sumaEnCajaMoto, ESTADO_ANULADO, ESTADOS_COBRABLES, calcularOrdenCaja, aSoles,
        TIPO_COMPROBANTE_PREPAGO, TIPO_COMPROBANTE_PAGO_TIENDA, TIPO_COMPROBANTE_PAGO_MOTO } = require('../caja-motor');
const { sqlTiposOcultos, fotoVisiblePara } = require('../fotos-ordenes');
const { requireAuth, requireRol } = require('../middleware/auth');
const { r2Habilitado, generarUrlSubidaEvidencia, esUrlDeOrden } = require('../r2');
const { guardarFoto, rutaArchivo, existeFoto } = require('../almacenamiento-local');
const { tipoAvisoDeOrden, registrarAvisoSiNace, registrarAvisoObservacion } = require('../avisos');
const { revisarCajaTrasOrden } = require('../caja-revision');
/* Libro ALMACÉN: todo cambio de una orden que pueda moverla de manos
   va en una transacción junto con sincronizarCustodia (server/almacen.js) */
const { enTransaccion, sincronizarCustodia, ETAPA_POR_RECIBIR, ETAPA_POR_LIBERAR,
        LIBERAR_ORDENES_NUEVAS } = require('../almacen');

/* Todas las rutas de este archivo exigen sesión */
router.use(requireAuth);

/* Caja (D-041): las rutas que pueden cambiar la plata de un día ya
   pagado (estado, medio de pago, montos, tienda, moto, fecha). Leen la
   tienda y el moto de la orden ANTES y, si el guardado salió bien,
   revisan los AJUSTES de los de antes y los de después (avisos al admin
   y a quien tenga que pagar). Nunca frenan ni hacen fallar el guardado.
   Una ruta nueva que cambie algo de eso se suma a esta lista. */
router.patch([
  '/:id/estado', '/:id/resolver', '/:id/completo', '/:id/asignar', '/:id/devolver',
  '/:id/devolver-tienda', '/:id/medio-pago', '/:id/sin-ingreso', '/:id/completar-datos', '/:id/para-tienda',
  '/:id/reprogramar-salida',
], revisarCajaTrasOrden(getPool));

/* Roles que pueden modificar datos operativos */
const GESTORES = ['admin', 'operador'];
/* Recibir, liberar salidas y devolver a la tienda: gestores y el
   almacenero (que solo llega a esas rutas: lista blanca en requireAuth) */
const ROLES_ALMACEN = [...GESTORES, 'almacenero'];

/* "Cambio" y "Recojo" no son estados de progreso de la orden, son
   condiciones especiales aparte (ver condicion_especial) */
const CONDICIONES_ESPECIALES = ['cambio', 'recojo', 'escoge-talla'];

/* "ALMACÉN · No salió" (D-047): la orden NO salió a reparto (antes de salir
   el cliente no contestó o canceló). No es un moto: es la marca
   ordenes.no_salio, sin moto. Solo desde estos estados (nunca cobrables:
   la plata da 0 por estado, sin tocar caja-motor). La base lo exige con
   chk_ordenes_no_salio (sin moto y en proceso / cancelada / anulada). Se
   vuelve a 0 solo al asignarle un moto de verdad (sale a reparto). */
const ESTADOS_NO_SALIO = ['en-proceso', 'cancelado'];

/* Cómo se pagó por adelantado en oficina (solo aplica si pago_velox = 'PAGADO') */
const PAGO_VELOX_METODOS = ['efectivo', 'yape'];

/* Medio de pago real (distinto de metodo_pago — ver
   velox_agregar_medio_pago.sql). "pago-tienda" y "pago-empresa"
   exigen evidencia fotográfica adjunta (puede llegar después, por la
   cola del celular — SELECT_ORDEN repite esta lista en SQL para
   calcular evidencia_pendiente). */
const MEDIOS_PAGO =['yape-motorizado', 'efectivo-motorizado', 'pago-tienda', 'pago-empresa'];
const MEDIOS_PAGO_CON_EVIDENCIA = ['pago-tienda', 'pago-empresa'];

/* Distrito comodín del flujo rápido con foto: la orden se crea sin
   distrito elegido y se completa después (ver
   velox_agregar_distrito_sin_definir.sql) */
const DISTRITO_SIN_DEFINIR = 'SIN DEFINIR';

/* ORIGEN de la orden: dónde se recogió el paquete (velox_agregar_origen.sql).
   Solo informativo (no toca envío ni plata). GAMARRA por defecto; LIMA =
   cualquier otro lugar de Lima; OFICINA = la tienda lo deja en la oficina.
   El navegador repite la lista en _ORIGENES (js/pedidos.js). */
const ORIGENES = ['GAMARRA', 'LIMA', 'OFICINA'];
const ORIGEN_POR_DEFECTO = 'GAMARRA';
/* El nombre válido que mandó el navegador; '' si no mandó nada; null si
   mandó uno que no es de la lista */
function origenPedido(valor) {
  if (valor == null || String(valor).trim() === '') return '';
  const v = String(valor).trim().toUpperCase();
  return ORIGENES.includes(v) ? v : null;
}

/* ────────────────────────────────────────────────────────────
   FOTO EN RÁFAGA (ver velox_agregar_rafaga.sql)
   Cada foto crea una orden sin datos, con la tienda y el distrito
   comodín. Lo que la marca como "pendiente de completar" es la
   columna datos_pendientes (nace en 1), NO la tienda comodín: la
   tienda solo ocupa el lugar porque id_tienda es NOT NULL.

   Desde que la ráfaga pide la tienda antes de la cámara, la orden
   ya nace con su tienda. Igual, "tienda distinta del comodín" es un
   chequeo FIJO (fuera de la lista): las pendientes de antes de ese
   cambio, o las que se crearon con el comodín porque la tienda ya no
   era válida, siguen pidiendo la tienda (falta_tienda en
   GET /pendientes-datos).

   CAMPOS_PENDIENTES dice qué hay que completar para que la orden
   deje de estar pendiente. Para cambiarlos:
   · Sacar un campo → quitarlo de la lista (nada más).
   · Agregar uno nuevo → sumarlo a la lista, a
     CHEQUEOS_DATOS_PENDIENTES y a PATCH /:id/completar-datos.
   La ventana "Pendiente" del frontend arma sus campos con la
   lista que devuelve GET /pendientes-datos.
──────────────────────────────────────────────────────────── */
const TIENDA_SIN_DEFINIR = 'SIN DEFINIR';
const CAMPOS_PENDIENTES = ['destinatario', 'distrito', 'cobrado'];

const tieneTiendaReal = f => !!f.tienda && f.tienda !== TIENDA_SIN_DEFINIR;

/* ASIGNABLE: una orden pendiente igual se puede asignar (y sale a la
   calle) apenas tiene tienda real y foto del producto: el motorizado
   se guía por la foto. Sigue pendiente ("Por completar", ventana
   "Pendiente") hasta que se completan sus datos, y mientras tanto no
   se puede cerrar (ver ERROR_CIERRE_PENDIENTE). Las órdenes no
   pendientes son asignables como siempre, con o sin foto.
   SQL_ASIGNABLE espera los alias o (ordenes) y t (tiendas). */
const SQL_TIENE_FOTO_PRODUCTO = `EXISTS (SELECT 1 FROM ordenes_fotos fp
  WHERE fp.id_orden = o.id AND fp.tipo = 'foto_producto' AND fp.url <> '')`;
/* ... y que el almacén no la esté esperando ni reteniendo (etapa
   por_recibir / por_liberar, ver server/almacen.js) */
const sqlAsignable = (tieneFoto) => `(o.estado <> '${ESTADO_ANULADO}' AND o.almacen_etapa IS NULL AND (o.datos_pendientes = 0 OR (t.nombre <> '${TIENDA_SIN_DEFINIR}' AND ${tieneFoto})))`;
const SQL_ASIGNABLE = sqlAsignable(SQL_TIENE_FOTO_PRODUCTO);

/* Una orden con datos pendientes no se cierra (entregado, ausente,
   cancelado, reprogramado, no entregado...): delivery, pago al moto y
   cobrado salen del distrito y del monto, que todavía faltan, y la
   Caja contaría ceros. La oficina completa los datos y recién ahí se
   puede cerrar. La usan /estado y /resolver. */
const ERROR_CIERRE_PENDIENTE = 'A esta orden todavía le faltan datos ("Por completar"): la oficina tiene que completarlos antes de cerrarla.';

/* f = fila con tienda y distrito (nombres), dest_nombre y dest_telefono */
const CHEQUEOS_DATOS_PENDIENTES = {
  tienda:       tieneTiendaReal,
  destinatario: f => !!(f.dest_nombre && f.dest_nombre.trim()),
  telefono:     f => !!(f.dest_telefono && f.dest_telefono.trim()),
  distrito:     f => !!f.distrito && f.distrito !== DISTRITO_SIN_DEFINIR,
  /* monto_cobrado es NOT NULL con 0 por defecto: en la base no se
     distingue "sin llenar" de "sin cobro" (0 es válido). Lo que lo
     hace obligatorio es PATCH /:id/completar-datos, que no guarda la
     fila sin el monto; desde "Actualizar orden" el campo siempre está
     a la vista y se guarda con el resto. */
  cobrado:      () => true,
};

/* Si la orden está pendiente y ya tiene todos los CAMPOS_PENDIENTES,
   le apaga la marca. Se llama después de cualquier guardado que
   pueda completar datos (la ventana "Pendiente" o "Actualizar
   orden"). Devuelve si la orden sigue pendiente. */
async function recalcularDatosPendientes(pool, ordenId) {
  const r = await pool.request()
    .input('id', sql.BigInt, ordenId)
    .query(`
      SELECT o.datos_pendientes, t.nombre AS tienda, d.nombre AS distrito,
             o.dest_nombre, o.dest_telefono
      FROM ordenes o
      JOIN tiendas   t ON t.id = o.id_tienda
      JOIN distritos d ON d.id = o.id_distrito
      WHERE o.id = @id
    `);
  const f = r.recordset[0];
  if (!f || !f.datos_pendientes) return false;

  const completa = tieneTiendaReal(f) && CAMPOS_PENDIENTES.every(c => CHEQUEOS_DATOS_PENDIENTES[c](f));
  if (!completa) return true;

  await pool.request()
    .input('id', sql.BigInt, ordenId)
    .query(`UPDATE ordenes SET datos_pendientes = 0 WHERE id = @id`);
  return false;
}

/* Fecha de hoy en Lima ('YYYY-MM-DD'). No se usa GETDATE(): el
   servidor de producción puede estar en UTC, y una asignación
   después de las 19:00 de Lima quedaría con el día siguiente. */
function hoyEnLima() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
}

/* Fecha y hora de ahora en Lima ('YYYY-MM-DD HH:mm:ss'), para
   ordenes.asignada_en. Va como texto y se convierte en el SQL con
   CONVERT(datetime2(0), @x, 120): un Date de JS lo guardaría en UTC. */
function ahoraEnLima() {
  const p = {};
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/* ── Observaciones: el motorizado solo AGREGA ────────────────
   Admin y operador editan el texto completo ("Actualizar orden").
   El motorizado nunca lo reemplaza: cada nota suya se suma al final,
   separada por " // " y firmada con su nombre y la hora de Lima:
     "Tocar timbre // ALEX 14/11 15:20: lo dejé con el portero"
   La columna es NVARCHAR(MAX); los topes son de sentido común. */
const MAX_NOTA_OBS  = 300;   /* cada nota que se agrega */
const MAX_OBS_TOTAL = 4000;  /* el texto completo */
const SEP_OBS = ' // ';

/* El texto de una nota en una sola línea, sin espacios de más */
function limpiarNotaObs(texto) {
  return String(texto || '').replace(/\s+/g, ' ').trim();
}

/* Arma la nota firmada; null si el texto queda vacío */
function notaObservacion(usuario, texto) {
  const limpio = limpiarNotaObs(texto);
  if (!limpio) return null;
  const [fecha, hora] = ahoraEnLima().split(' ');
  const [, mes, dia] = fecha.split('-');
  return `${usuario.nombre} ${dia}/${mes} ${hora.slice(0, 5)}: ${limpio}`;
}

/* Expresión SQL que suma @nota al final (o la deja sola si estaba vacío).
   Va dentro del UPDATE: así dos notas a la vez no se pisan. */
const SQL_OBS_MAS_NOTA = `CASE WHEN LTRIM(RTRIM(ISNULL(observaciones, N''))) = N'' THEN @nota
                              ELSE observaciones + N'${SEP_OBS}' + @nota END`;

/* 2601 / 2627 = clave duplicada; el mensaje trae el nombre del
   índice o restricción que chocó */
function esDuplicado(err, nombreIndice) {
  const numero = err && (err.number || (err.originalError && err.originalError.info && err.originalError.info.number));
  return (numero === 2601 || numero === 2627) && String(err.message || '').includes(nombreIndice);
}

/* El código sale de MAX+1: si dos personas crean una orden en el
   mismo instante pueden calcular el mismo, y uq_ordenes_codigo
   rechaza al segundo. En ese caso se recalcula y se reintenta (con
   ráfagas de 40 fotos es más probable que pase).
   insertar(codigo) hace el INSERT y devuelve el id nuevo. */
/* Órdenes nuevas sin moto: con LIBERAR_ORDENES_NUEVAS (server/almacen.js)
   esperan que el almacén libere su salida antes de Asignación. Hoy está
   apagado: van directo a Asignación. */
async function etapaOrdenNueva(tx, id) {
  if (!LIBERAR_ORDENES_NUEVAS) return;
  await new sql.Request(tx)
    .input('id', sql.BigInt, id)
    .input('ahora', sql.VarChar(19), ahoraEnLima())
    .query(`UPDATE ordenes SET almacen_etapa = '${ETAPA_POR_LIBERAR}', almacen_etapa_desde = CONVERT(datetime2(0), @ahora, 120)
            WHERE id = @id AND id_motorizado IS NULL`);
}

async function insertarConCodigoNuevo(pool, insertar) {
  for (let intento = 1; ; intento++) {
    const codRes = await pool.request().query(`
      SELECT ISNULL(MAX(CAST(SUBSTRING(codigo,3,LEN(codigo)) AS INT)),0) + 1 AS siguiente
      FROM ordenes WHERE codigo LIKE 'C-%'
    `);
    const codigo = `C-${codRes.recordset[0].siguiente}`;
    try {
      return { id: await insertar(codigo), codigo };
    } catch (err) {
      if (intento < 3 && esDuplicado(err, 'uq_ordenes_codigo')) continue;
      throw err;
    }
  }
}

/* tipo en ordenes_fotos para la foto del producto tomada al crear la
   orden (la otra es 'evidencia_medio_pago') */
const TIPO_FOTO_PRODUCTO = 'foto_producto';
const TIPO_FOTO_EVIDENCIA = 'evidencia_medio_pago';
/* Fotos de devolución: la que se toma al confirmar que el producto
   volvió a la oficina (PATCH /:id/devolver; se acumulan hasta
   MAX_FOTOS_DEVOLUCION, una por vuelta) y la que se toma al
   devolverlo a la tienda (PATCH /:id/devolver-tienda, una sola).
   Solo las suben y las ven los gestores. */
const TIPO_FOTO_DEVOLUCION = 'foto_devolucion';
const TIPO_FOTO_DEVOLUCION_TIENDA = 'foto_devolucion_tienda';
const TIPOS_FOTO_DEVOLUCION = [TIPO_FOTO_DEVOLUCION, TIPO_FOTO_DEVOLUCION_TIENDA];
/* Fotos que toma el motorizado al resolver la orden desde su vista
   (js/entregas-moto.js, PATCH /:id/resolver): la de la entrega, la
   del producto que el cliente devolvió en un cambio / condición
   especial, y la de cada intento fallido (una por situación; en "no
   entregado" hasta 3). La del pago es la evidencia_medio_pago de
   siempre. Las ven los gestores y el motorizado de la orden. */
const TIPO_FOTO_ENTREGA      = 'foto_entrega';
const TIPO_FOTO_CAMBIO       = 'foto_cambio';
const TIPOS_FOTO_INTENTO     = ['foto_reprogramado', 'foto_ausente', 'foto_cancelado', 'foto_no_entregado'];
const TIPOS_FOTO_MOTORIZADO  = [TIPO_FOTO_ENTREGA, TIPO_FOTO_CAMBIO, ...TIPOS_FOTO_INTENTO];
/* Comprobantes de plata (4/12): el del prepago (Actualizar orden / Nueva
   orden) y los del pago orden por orden de la Caja (caja_pagos_ordenes
   enlaza el suyo por id_subida). Solo los suben los gestores; quién los
   ve: TIPOS_FOTO_OCULTOS en server/fotos-ordenes.js. */
const TIPOS_FOTO_COMPROBANTE = [TIPO_COMPROBANTE_PREPAGO, TIPO_COMPROBANTE_PAGO_TIENDA, TIPO_COMPROBANTE_PAGO_MOTO];
const MAX_FOTOS_COMPROBANTE_POR_TIPO = 10;
const TIPOS_FOTO = [TIPO_FOTO_PRODUCTO, TIPO_FOTO_EVIDENCIA, ...TIPOS_FOTO_DEVOLUCION, ...TIPOS_FOTO_MOTORIZADO,
  ...TIPOS_FOTO_COMPROBANTE];
const MAX_FOTOS_DEVOLUCION = 5;
/* Tope de seguridad por tipo y por orden para las del motorizado: una
   orden puede salir varias veces (cada intento suma las suyas), esto
   solo frena un error que la llene de fotos. La pantalla pide 1 por
   situación (3 en "no entregado") en cada intento. */
const MAX_FOTOS_MOTORIZADO_POR_TIPO = 10;

/* Carpeta del bucket R2 para cada tipo (ver CARPETAS en server/r2.js) */
const CARPETA_POR_TIPO = {
  [TIPO_FOTO_PRODUCTO]:          'productos',
  [TIPO_FOTO_EVIDENCIA]:         'evidencias',
  [TIPO_FOTO_DEVOLUCION]:        'devoluciones',
  [TIPO_FOTO_DEVOLUCION_TIENDA]: 'devoluciones-tienda',
  [TIPO_FOTO_ENTREGA]:           'entregas',
  [TIPO_FOTO_CAMBIO]:            'cambios',
  ...Object.fromEntries(TIPOS_FOTO_INTENTO.map((t) => [t, 'intentos'])),
  ...Object.fromEntries(TIPOS_FOTO_COMPROBANTE.map((t) => [t, 'comprobantes'])),
};

/* Id único que el celular le pone a cada foto de la cola (ver
   velox_agregar_id_subida.sql). Opcional: si no viene, la foto se
   guarda igual, solo que un reintento podría duplicarla. Devuelve
   el UUID en minúsculas, null si no vino, o false si vino mal. */
const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function leerIdSubida(valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  return (typeof valor === 'string' && REGEX_UUID.test(valor)) ? valor.toLowerCase() : false;
}

/* ────────────────────────────────────────────────────────────
   Devuelve el filtro SQL según quién pregunta.
   · admin / operador / visor → ven todo
   · motorizado               → SOLO las suyas. Las sin asignar las ve
     únicamente en Asignación (ver filtroAsignacion).
   · tienda                   → solo las de su tienda
   El motorizado y la tienda no ven las anuladas: quedan como registro
   en "Todos los pedidos", para los gestores.
   Se aplica en el servidor: el cliente no puede saltárselo.
   Espera los alias o (ordenes) y t (tiendas), como SELECT_ORDEN.
──────────────────────────────────────────────────────────── */
function filtroPorRol(usuario, request) {
  if (usuario.rol === 'motorizado') {
    if (!usuario.id_motorizado) return { sql: 'AND 1 = 0' }; // sin vínculo: no ve nada
    request.input('scopeMoto', sql.Int, usuario.id_motorizado);
    return { sql: `AND o.id_motorizado = @scopeMoto AND o.estado <> '${ESTADO_ANULADO}'` };
  }
  if (usuario.rol === 'tienda') {
    if (!usuario.id_tienda) return { sql: 'AND 1 = 0' };
    request.input('scopeTienda', sql.Int, usuario.id_tienda);
    return { sql: `AND o.id_tienda = @scopeTienda AND o.estado <> '${ESTADO_ANULADO}'` };
  }
  return { sql: '' };
}

/* Una orden anulada solo la puede tocar el admin, también para volverla
   a otro estado. Va antes de cada ruta que modifica la orden. Las fotos
   no pasan por acá: una que ya estaba en la cola del teléfono termina
   de subir y queda como registro. */
async function soloAdminSiAnulada(req, res, next) {
  try {
    if (req.usuario.rol === 'admin') return next();
    const id = parseInt(req.params.id, 10);
    if (!id) return next();
    const pool = await getPool();
    const r = await pool.request()
      .input('id', sql.BigInt, id)
      .query('SELECT estado FROM ordenes WHERE id = @id');
    if (r.recordset[0] && r.recordset[0].estado === ESTADO_ANULADO) {
      return res.status(403).json({ error: 'Esta orden está anulada: solo un administrador puede cambiarla.', anulada: true });
    }
    next();
  } catch (err) {
    console.error('soloAdminSiAnulada:', err.message);
    res.status(500).json({ error: 'Error al revisar la orden' });
  }
}

/* Lo que ve cada rol en la pantalla Asignación: el motorizado, las suyas
   y las que no tienen a nadie asignado, para poder autoasignarse (nunca
   las de otro). De las de ráfaga con datos pendientes, solo las
   asignables (tienda real + foto, ver SQL_ASIGNABLE): las demás no
   tienen nada que repartir todavía. Los gestores, como siempre. */
function filtroAsignacion(usuario, request) {
  if (usuario.rol !== 'motorizado') return filtroPorRol(usuario, request);
  if (!usuario.id_motorizado) return { sql: 'AND 1 = 0' };
  request.input('scopeMoto', sql.Int, usuario.id_motorizado);
  /* Las "no salió" (ALMACÉN) no se autoasignan: las reasigna la oficina */
  return { sql: `AND (o.id_motorizado = @scopeMoto OR (o.id_motorizado IS NULL AND o.no_salio = 0)) AND ${SQL_ASIGNABLE}` };
}

/* Quién sube una foto a la orden: los de siempre (puedeTocarOrden) y el
   almacenero, pero él SOLO las de devolución (la que saca al recibir el
   paquete y la de la entrega a la tienda). puedeTocarOrden no lo incluye
   a propósito: con eso podría escribir cualquier cosa de la orden. */
async function puedeSubirFoto(usuario, ordenId, tipo, pool, idSubida) {
  if (usuario.rol === 'almacenero') return TIPOS_FOTO_DEVOLUCION.includes(tipo);
  /* Autogestión de la Caja (D-041): la tienda / el moto sube SOLO el
     comprobante de SU pago de una orden, con el idSubida de ese pago */
  if (usuario.rol === 'tienda' || (usuario.rol === 'motorizado' && TIPOS_FOTO_COMPROBANTE.includes(tipo))) {
    return comprobantePropio(usuario, ordenId, tipo, pool, idSubida);
  }
  return puedeTocarOrden(usuario, ordenId, pool);
}

/* ¿El comprobante es del pago de una orden que hizo esta tienda / este
   moto? (caja_pagos_ordenes con ese id_subida_foto, de su lado y suya) */
async function comprobantePropio(usuario, ordenId, tipo, pool, idSubida) {
  const esTienda = usuario.rol === 'tienda';
  if (tipo !== (esTienda ? TIPO_COMPROBANTE_PAGO_TIENDA : TIPO_COMPROBANTE_PAGO_MOTO)) return false;
  const idDuenio = esTienda ? usuario.id_tienda : usuario.id_motorizado;
  if (!idDuenio || typeof idSubida !== 'string' || !/^[0-9a-f-]{36}$/i.test(idSubida)) return false;
  const r = await pool.request()
    .input('id', sql.BigInt, ordenId).input('id_subida', sql.UniqueIdentifier, idSubida.toLowerCase())
    .input('lado', sql.NVarChar, esTienda ? 'tienda' : 'moto').input('duenio', sql.Int, idDuenio)
    .query(`SELECT TOP 1 1 AS x FROM caja_pagos_ordenes
            WHERE id_orden = @id AND id_subida_foto = @id_subida AND lado = @lado AND origen = @lado
              AND ${esTienda ? 'id_tienda' : 'id_motorizado'} = @duenio`);
  return r.recordset.length > 0;
}

/* Verifica que un motorizado solo toque órdenes suyas */
async function puedeTocarOrden(usuario, ordenId, pool) {
  if (GESTORES.includes(usuario.rol)) return true;
  if (usuario.rol !== 'motorizado' || !usuario.id_motorizado) return false;

  const r = await pool.request()
    .input('id', sql.BigInt, ordenId)
    .query('SELECT id_motorizado FROM ordenes WHERE id = @id');

  const fila = r.recordset[0];
  return !!fila && fila.id_motorizado === usuario.id_motorizado;
}

const SELECT_ORDEN = `
  SELECT
    o.id, o.codigo, CONVERT(varchar,o.fecha,23) AS fecha,
    CONVERT(varchar(20), o.row_version, 1) AS version,
    /* TIME como 'HH:mm' (pese al nombre, la hora de CREACIÓN): sin el
       CONVERT, mssql la manda como fecha ("1970-01-01T16:56:00.000Z") y
       así se veía en "Hora asig." de Pedidos y Pendiente devolución */
    CONVERT(varchar(5), o.hora_asignacion, 108) AS hora_asignacion,
    CONVERT(varchar, o.fecha_asignacion, 23) AS fecha_asignacion,
    /* Cuándo se asignó al motorizado actual, hora de Lima
       ('YYYY-MM-DD HH:mm:ss', se ordena como texto). NULL sin moto o
       asignada antes de velox_agregar_asignada_en.sql */
    CONVERT(varchar(19), o.asignada_en, 120) AS asignada_en,
    /* Día que manda (lista, motorizado, Caja): fecha_asignacion o,
       sin asignar, la de creación (ver velox_agregar_fecha_reparto.sql) */
    CONVERT(varchar, o.fecha_reparto, 23) AS fecha_reparto,
    t.nombre  AS tienda,
    ori.nombre AS origen,
    d.nombre  AS distrito,
    z.nombre  AS zona,
    m.nombre  AS motorizado,
    o.dest_nombre, o.dest_telefono, o.dest_telefono_2, o.dest_direccion,
    o.estado, o.condicion_especial AS condicionEspecial, o.devuelto, o.devuelto_tienda, o.no_salio, o.metodo_pago, o.medio_pago, o.pago_velox, o.pago_velox_metodo,
    /* Las columnas de fotos salen de "fo" (OUTER APPLY de abajo): las
       fotos de la orden se leen UNA vez, no una subconsulta por columna
       (incidente del 14→15/12: el listado de un día eran ~455.000
       lecturas, ver velox_agregar_indices_rendimiento.sql) */
    fo.evidencia_url,
    fo.foto_producto_url,
    /* Medio de pago que exige foto, pero la foto todavía no llegó
       (el motorizado guardó sin señal y sigue en la cola del celular) */
    CASE WHEN o.medio_pago IN ('pago-tienda', 'pago-empresa')
          AND ISNULL(fo.n_evidencia, 0) = 0
         THEN 1 ELSE 0 END AS evidencia_pendiente,
    /* Fotos de devolución ya registradas: con MAX_FOTOS_DEVOLUCION
       ya no se pide otra al confirmar (ver confirmarDevolucionOrden) */
    ISNULL(fo.n_devolucion, 0) AS fotos_devolucion_total,
    /* Orden de ráfaga a la que todavía le faltan datos ("Por completar") */
    o.datos_pendientes,
    /* Se puede asignar (Asignación): no pendiente, o pendiente con
       tienda real y foto (la misma regla que SQL_ASIGNABLE) */
    CAST(CASE WHEN ${sqlAsignable('fo.n_producto_con_url > 0')} THEN 1 ELSE 0 END AS BIT) AS asignable,
    o.delivery_base, o.monto_adicional, o.delivery_total,
    o.monto_cobrado, o.monto_producto,
    o.pago_moto_base, o.pago_moto_adicional, o.pago_moto_total,
    o.producto_especial, o.observaciones, o.reprogramado_de,
    /* Motivo del último intento fallido (vista del motorizado, ver
       velox_agregar_motivo_no_entrega.sql) */
    o.motivo_no_entrega,
    /* Libro ALMACÉN: etapa (por_recibir / por_liberar) y el moto que
       tiene que traer el paquete (fecha_reparto ya viene arriba) */
    o.almacen_etapa,
    (SELECT nombre FROM motorizados WHERE id = o.id_motorizado_devuelve) AS motorizado_devuelve
  FROM ordenes o
  JOIN tiendas    t   ON t.id   = o.id_tienda
  JOIN origenes   ori ON ori.id = o.id_origen
  JOIN distritos  d   ON d.id   = o.id_distrito
  JOIN zonas      z   ON z.id   = d.id_zona
  LEFT JOIN motorizados m ON m.id = o.id_motorizado
  /* Todas las fotos que usa el listado, agrupadas por orden (una fila por
     orden con fotos). La última de cada tipo (rn = 1) = el "TOP 1 ...
     ORDER BY subido_en DESC" de antes. Una orden sin fotos queda con fo.*
     en NULL: por eso los contadores van con ISNULL(…, 0) arriba. Como
     JOIN (y no una subconsulta por columna), SQL Server elige: para un
     día busca las fotos de cada orden en el índice; para "Ver todos" lee
     el índice una sola vez. */
  LEFT JOIN (
    SELECT f.id_orden,
      MAX(CASE WHEN f.tipo = 'evidencia_medio_pago' AND f.rn = 1 THEN f.url END) AS evidencia_url,
      MAX(CASE WHEN f.tipo = 'foto_producto'        AND f.rn = 1 THEN f.url END) AS foto_producto_url,
      COUNT(CASE WHEN f.tipo = 'evidencia_medio_pago' THEN 1 END)                 AS n_evidencia,
      COUNT(CASE WHEN f.tipo = 'foto_producto' AND f.url <> '' THEN 1 END)        AS n_producto_con_url,
      COUNT(CASE WHEN f.tipo = 'foto_devolucion' THEN 1 END)                      AS n_devolucion
    FROM (SELECT f0.id_orden, f0.tipo, f0.url,
                 ROW_NUMBER() OVER (PARTITION BY f0.id_orden, f0.tipo ORDER BY f0.subido_en DESC) AS rn
          FROM ordenes_fotos f0
          WHERE f0.tipo IN ('evidencia_medio_pago', 'foto_producto', 'foto_devolucion')) f
    GROUP BY f.id_orden
  ) fo ON fo.id_orden = o.id
`;

/* ────────────────────────────────────────────────────────────
   CONTROL DE CONCURRENCIA OPTIMISTA (ver velox_agregar_concurrencia.sql)
   El cliente manda la "version" (row_version en hex) que tenía la
   orden cuando la abrió. Si para cuando llega el guardado esa versión
   ya cambió (alguien más la guardó primero), el UPDATE no toca nada
   y el servidor avisa con 409 + los datos frescos, en vez de pisar
   en silencio lo que el otro usuario ya guardó.

   Es opcional: si el cliente no manda "ifVersion", estas rutas se
   comportan exactamente igual que antes (sin este chequeo) — así
   no se rompe ningún llamador existente (Asignación, autoasignar,
   confirmar devolución, etc.) que todavía no lo usa.
──────────────────────────────────────────────────────────── */
/* { id, activo } del motorizado con ese nombre, o null si no existe */
async function motorizadoPorNombre(pool, nombre) {
  const r = await pool.request()
    .input('moto', sql.NVarChar, nombre)
    .query(`SELECT id, activo FROM motorizados WHERE nombre = @moto`);
  return r.recordset[0] || null;
}

function bufferDeVersion(hex) {
  if (!hex || typeof hex !== 'string') return null;
  const limpio = (hex.startsWith('0x') || hex.startsWith('0X')) ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{16}$/.test(limpio)) return null;
  return Buffer.from(limpio, 'hex');
}

async function versionActualHex(pool, ordenId) {
  const r = await pool.request()
    .input('id', sql.BigInt, ordenId)
    .query(`SELECT CONVERT(varchar(20), row_version, 1) AS version FROM ordenes WHERE id = @id`);
  return r.recordset[0] ? r.recordset[0].version : null;
}

/* Se llama después de un UPDATE que filtró por versión y no tocó
   ninguna fila — devuelve la orden fresca para mostrar qué cambió. */
async function conflictoDeVersion(pool, ordenId) {
  const fresh = await pool.request()
    .input('id', sql.BigInt, ordenId)
    .query(`${SELECT_ORDEN} WHERE o.id = @id`);
  return fresh.recordset[0] || null;
}

/* ── GET /api/ordenes?fecha=YYYY-MM-DD ───────────────────────
   "fecha" es el día de REPARTO (fecha_reparto), no el de creación:
   una orden creada el 20 y asignada para el 21 sale el 21. */
router.get('/', async (req, res) => {
  try {
    const pool    = await getPool();
    const request = pool.request();
    const fecha   = req.query.fecha;

    let where = 'WHERE 1 = 1';
    if (fecha) {
      request.input('fecha', sql.Date, fecha);
      where += ' AND o.fecha_reparto = @fecha';
    }
    where += ' ' + filtroPorRol(req.usuario, request).sql;

    const result = await request.query(
      `${SELECT_ORDEN} ${where} ORDER BY o.fecha_reparto DESC, o.id DESC`
    );
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /ordenes:', err.message);
    res.status(500).json({ error: 'Error al listar órdenes' });
  }
});

/* ── GET /api/ordenes/para-asignacion ────────────────────────
   Lo que alimenta la pantalla Asignación (ver filtroAsignacion). La
   tienda no entra: no tiene esa pantalla. */
router.get('/para-asignacion', requireRol('admin', 'operador', 'visor', 'motorizado'), async (req, res) => {
  try {
    const pool    = await getPool();
    const request = pool.request();
    const where   = 'WHERE 1 = 1 ' + filtroAsignacion(req.usuario, request).sql;
    const result  = await request.query(
      `${SELECT_ORDEN} ${where} ORDER BY o.fecha_reparto DESC, o.asignada_en DESC, o.id DESC`
    );
    res.json(result.recordset);
  } catch (err) {
    console.error('GET /ordenes/para-asignacion:', err.message);
    res.status(500).json({ error: 'Error al listar las órdenes de asignación' });
  }
});

/* ── GET /api/ordenes/pendientes-datos (admin / operador) ────
   Órdenes de ráfaga a las que les faltan datos, de cualquier
   fecha, la más vieja primero (en el orden en que se tomaron las
   fotos). Devuelve también qué campos hay que completar, para que
   la ventana "Pendiente" los arme sin tenerlos repetidos.
   Va antes de GET /:id para que no la capture esa ruta. */
router.get('/pendientes-datos', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool   = await getPool();
    const result = await pool.request().query(
      `${SELECT_ORDEN} WHERE o.datos_pendientes = 1 AND o.estado <> '${ESTADO_ANULADO}' ORDER BY o.id`
    );
    /* falta_tienda: orden creada con la tienda comodín (ver arriba,
       chequeo fijo): solo esas filas muestran el buscador de tienda */
    const ordenes = result.recordset.map(o => ({ ...o, falta_tienda: !tieneTiendaReal(o) }));
    res.json({ campos: CAMPOS_PENDIENTES, ordenes });
  } catch (err) {
    console.error('GET /ordenes/pendientes-datos:', err.message);
    res.status(500).json({ error: 'Error al listar las órdenes pendientes' });
  }
});

/* Solo la cantidad: la consulta el botón "Pendiente" en cada
   refresco automático, sin traer las órdenes enteras */
router.get('/pendientes-datos/total', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool   = await getPool();
    const result = await pool.request().query(
      `SELECT COUNT(*) AS total FROM ordenes WHERE datos_pendientes = 1 AND estado <> '${ESTADO_ANULADO}'`
    );
    res.json({ total: result.recordset[0].total });
  } catch (err) {
    console.error('GET /ordenes/pendientes-datos/total:', err.message);
    res.status(500).json({ error: 'Error al contar las órdenes pendientes' });
  }
});

/* ── POST /api/ordenes/fotos-export ──────────────────────────
   Las fotos de varias órdenes de una vez, para las columnas de URLs
   del "Descargar Excel / CSV" de "Todos los pedidos"
   (js/exportar-pedidos.js). Body: { ids: [..] } (POST porque pueden
   ser miles y no entran en una URL). Devuelve { "<id>": [{tipo, url}] }
   en el orden en que se subieron. Regla de las fotos (25/11, igual que
   GET /:id, puedeVerFotoOrden y server/fotos-ordenes.js): si ves la
   orden, ves todas sus fotos. El alcance de órdenes sale de la sesión
   (filtroPorRol). */
/* Tope por pedido: el frontend manda de a 2000. Con express.json() el
   cuerpo no puede pasar de 100 KB (unos 14 000 ids), así que el tope
   tiene que quedar bien por debajo de eso. */
const MAX_IDS_FOTOS_EXPORT = 5000;
const IDS_POR_CONSULTA     = 1000;   /* SQL Server admite hasta 2100 parámetros */

router.post('/fotos-export', async (req, res) => {
  const ids = [...new Set((Array.isArray(req.body && req.body.ids) ? req.body.ids : [])
    .map((x) => parseInt(x, 10)).filter((x) => x > 0))];
  if (ids.length > MAX_IDS_FOTOS_EXPORT) {
    return res.status(400).json({ error: `Se pueden exportar hasta ${MAX_IDS_FOTOS_EXPORT} órdenes de una vez` });
  }
  const resultado = {};
  if (!ids.length) return res.json(resultado);

  try {
    const pool = await getPool();
    for (let i = 0; i < ids.length; i += IDS_POR_CONSULTA) {
      const tanda   = ids.slice(i, i + IDS_POR_CONSULTA);
      const request = pool.request();
      const params  = tanda.map((id, n) => { request.input('i' + n, sql.BigInt, id); return '@i' + n; });
      const r = await request.query(
        `SELECT f.id_orden, f.tipo, f.url
         FROM ordenes_fotos f
         JOIN ordenes o ON o.id = f.id_orden
         WHERE f.id_orden IN (${params.join(',')}) AND f.url <> '' ${filtroPorRol(req.usuario, request).sql}${sqlTiposOcultos(req.usuario.rol)}
         ORDER BY f.id_orden, f.subido_en, f.id`
      );
      r.recordset.forEach((f) => {
        (resultado[f.id_orden] = resultado[f.id_orden] || []).push({ tipo: f.tipo, url: f.url });
      });
    }
    res.json(resultado);
  } catch (err) {
    console.error('POST /ordenes/fotos-export:', err.message);
    res.status(500).json({ error: 'Error al traer las fotos para exportar' });
  }
});

/* ── GET /api/ordenes/:id ────────────────────────────────── */
router.get('/:id', async (req, res) => {
  try {
    const pool    = await getPool();
    const request = pool.request().input('id', sql.BigInt, req.params.id);

    let where = 'WHERE o.id = @id ' + filtroPorRol(req.usuario, request).sql;

    const result = await request.query(`${SELECT_ORDEN} ${where}`);

    if (result.recordset.length === 0) {
      return res.status(404).json({ error: 'Orden no encontrada' });
    }
    const orden = result.recordset[0];

    /* Todas las fotos de la orden, para la sección "Fotos de la orden"
       de "Actualizar orden". Regla (25/11, igual que puedeVerFotoOrden
       y server/fotos-ordenes.js): si ves la orden (filtroPorRol, arriba),
       ves todas sus fotos. */
    const fotos = await pool.request()
      .input('id', sql.BigInt, req.params.id)
      .query(`SELECT id, tipo, url, CONVERT(varchar(16), subido_en, 120) AS subido_en
              FROM ordenes_fotos f
              WHERE id_orden = @id AND url <> ''${sqlTiposOcultos(req.usuario.rol)}
              ORDER BY subido_en, id`);
    orden.fotos = fotos.recordset;
    res.json(orden);
  } catch (err) {
    console.error('GET /ordenes/:id:', err.message);
    res.status(500).json({ error: 'Error al obtener la orden' });
  }
});

/* ── POST /api/ordenes — Crear (admin / operador) ────────── */
router.post('/', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool = await getPool();
    const o    = req.body;

    /* Flujo rápido (botón de cámara): si no se eligió distrito, la
       orden se guarda con el comodín "SIN DEFINIR" y se completa
       después desde "Actualizar orden" */
    const nombreDistrito = (o.distrito && String(o.distrito).trim()) || DISTRITO_SIN_DEFINIR;

    const origen = origenPedido(o.origen);
    if (origen === null) return res.status(400).json({ error: `Origen no válido: elegí ${ORIGENES.join(', ')}.` });

    const lookups = await pool.request()
      .input('tienda',   sql.NVarChar, o.tienda)
      .input('origen',   sql.NVarChar, origen || ORIGEN_POR_DEFECTO)
      .input('distrito', sql.NVarChar, nombreDistrito)
      .query(`
        SELECT
          (SELECT id     FROM tiendas   WHERE nombre = @tienda)   AS id_tienda,
          (SELECT activa FROM tiendas   WHERE nombre = @tienda)   AS tienda_activa,
          (SELECT id     FROM origenes  WHERE nombre = @origen AND activo = 1) AS id_origen,
          (SELECT id     FROM distritos WHERE nombre = @distrito) AS id_distrito
      `);

    const { id_tienda, tienda_activa, id_origen, id_distrito } = lookups.recordset[0];

    if (!id_tienda)   return res.status(400).json({ error: `Tienda no encontrada: ${o.tienda}` });
    /* El comodín es solo para las órdenes de ráfaga (POST /rafaga) */
    if (o.tienda === TIENDA_SIN_DEFINIR) return res.status(400).json({ error: 'Elegí una tienda.' });
    /* Una tienda inactiva sigue en el catálogo (historial) pero no
       recibe órdenes nuevas */
    if (!tienda_activa) return res.status(400).json({ error: `La tienda ${o.tienda} está inactiva: reactívala en "Tiendas" para crearle órdenes.` });
    if (!id_origen)   return res.status(400).json({ error: `Falta el origen ${origen || ORIGEN_POR_DEFECTO} en la base: corré velox_agregar_origen.sql.` });
    if (!id_distrito) {
      return res.status(400).json({
        error: nombreDistrito === DISTRITO_SIN_DEFINIR
          ? 'Falta el distrito "SIN DEFINIR" en la base: corré velox_agregar_distrito_sin_definir.sql.'
          : `Distrito no encontrado: ${nombreDistrito}`
      });
    }

    if (o.condicionEspecial && !CONDICIONES_ESPECIALES.includes(o.condicionEspecial)) {
      return res.status(400).json({ error: 'Condición especial no válida' });
    }

    let id_motorizado = null;
    if (o.motorizado) {
      const moto = await motorizadoPorNombre(pool, o.motorizado);
      if (!moto) return res.status(400).json({ error: `Motorizado no encontrado: ${o.motorizado}` });
      if (!moto.activo) return res.status(400).json({ error: `El motorizado ${o.motorizado} está inactivo.` });
      id_motorizado = moto.id;
    }

    const nueva = await insertarConCodigoNuevo(pool, (codigo) => enTransaccion(pool, async (tx) => {
      const insertRes = await new sql.Request(tx)
        .input('codigo',       sql.NVarChar,      codigo)
        .input('fecha',        sql.Date,          o.fecha)
        .input('hora',         sql.NVarChar,      o.horaAsig || null)
        .input('id_tienda',    sql.Int,           id_tienda)
        .input('id_origen',    sql.Int,           id_origen)
        .input('id_distrito',  sql.Int,           id_distrito)
        .input('id_moto',      sql.Int,           id_motorizado)
        .input('dest_nombre',  sql.NVarChar,      o.dest || '')
        .input('dest_tel',     sql.NVarChar,      o.telefDest || '')
        .input('dest_tel2',    sql.NVarChar,      o.telefDest2 || '')
        .input('dest_dir',     sql.NVarChar,      o.direccion || '')
        .input('estado',       sql.NVarChar,      'en-proceso')
        .input('condicion',    sql.NVarChar,      o.condicionEspecial || null)
        .input('pago_velox',   sql.NVarChar,      o.pagoVelox === 'pre-pagado' ? 'PAGADO' : 'PENDIENTE')
        .input('pago_velox_metodo', sql.NVarChar, (o.pagoVelox === 'pre-pagado' && PAGO_VELOX_METODOS.includes(o.pagoVeloxMetodo)) ? o.pagoVeloxMetodo : null)
        .input('metodo',       sql.NVarChar,      o.metodoPago || '')
        .input('delivery',     sql.Decimal(10,2), parseFloat(o.delivery) || 0)
        .input('adicional',    sql.Decimal(10,2), parseFloat(o.montoAdicional) || 0)
        .input('cobrado',      sql.Decimal(10,2), parseFloat(o.montoCobrado) || 0)
        .input('producto',     sql.Decimal(10,2), parseFloat(o.montoProducto) || 0)
        .input('pago_moto',    sql.Decimal(10,2), parseFloat(o.pagoMotoBase) || 0)
        .input('pago_moto_ad', sql.Decimal(10,2), parseFloat(o.pagoMotoAdic) || 0)
        .input('especial',     sql.Bit,           o.productoEspecial ? 1 : 0)
        .input('obs',          sql.NVarChar,      o.obs || '')
        .input('ahora',        sql.VarChar(19),   ahoraEnLima())
        .query(`
          INSERT INTO ordenes (
            codigo, fecha, hora_asignacion,
            id_tienda, id_origen, id_distrito, id_motorizado, asignada_en,
            dest_nombre, dest_telefono, dest_telefono_2, dest_direccion,
            estado, condicion_especial, pago_velox, pago_velox_metodo, metodo_pago,
            delivery_base, monto_adicional, monto_cobrado, monto_producto,
            pago_moto_base, pago_moto_adicional,
            producto_especial, observaciones
          ) VALUES (
            @codigo, @fecha, @hora,
            @id_tienda, @id_origen, @id_distrito, @id_moto,
            /* Creada ya con motorizado = asignada ahora (orden de sus listas) */
            CASE WHEN @id_moto IS NULL THEN NULL ELSE CONVERT(datetime2(0), @ahora, 120) END,
            @dest_nombre, @dest_tel, @dest_tel2, @dest_dir,
            @estado, @condicion, @pago_velox, @pago_velox_metodo, @metodo,
            @delivery, @adicional, @cobrado, @producto,
            @pago_moto, @pago_moto_ad,
            @especial, @obs
          );
          SELECT SCOPE_IDENTITY() AS id;
        `);
      const idNuevo = insertRes.recordset[0].id;
      await etapaOrdenNueva(tx, idNuevo);
      /* Entra al almacén (o sale ya con el moto, si se creó asignada) */
      await sincronizarCustodia(tx, [idNuevo], { idUsuario: req.usuario.id });
      return idNuevo;
    }));

    res.status(201).json({ id: nueva.id, codigo: nueva.codigo });
  } catch (err) {
    console.error('POST /ordenes:', err.message);
    res.status(500).json({ error: 'Error al crear la orden' });
  }
});

/* ── POST /api/ordenes/rafaga — Foto en ráfaga (admin / operador)
   Crea una orden SIN datos para una foto tomada en serie, con la
   tienda elegida al empezar la ráfaga, distrito comodín
   "SIN DEFINIR" y datos_pendientes = 1. Si no viene tienda (fotos
   que quedaron en la cola de un celular con el flujo viejo) o la
   tienda ya no es válida (se desactivó entre la foto y la subida),
   la orden se crea igual con la tienda comodín, para no perder la
   foto: la ventana "Pendiente" pide la tienda en esas filas. La foto
   se sube después, por la cola (js/cola-fotos.js), con el id que
   devuelve esta ruta.

   No duplica: el celular manda un idCreacion (UUID) por foto. Si
   la orden ya se creó pero la respuesta se perdió por la señal, el
   reintento llega con el mismo id y se devuelve la orden que ya
   existe (200, existente: true) en vez de crear otra.

   fecha / hora son las del momento de la foto (las manda el
   celular): una foto tomada a las 23:58 que sube al otro día
   queda con la fecha en que se tomó. */
const REGEX_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const REGEX_HORA  = /^\d{2}:\d{2}$/;

async function ordenPorIdCreacion(pool, idCreacion) {
  const r = await pool.request()
    .input('idCreacion', sql.UniqueIdentifier, idCreacion)
    .query(`SELECT id, codigo FROM ordenes WHERE id_creacion = @idCreacion`);
  return r.recordset[0] || null;
}

router.post('/rafaga', requireRol(...GESTORES), async (req, res) => {
  try {
    const pool = await getPool();
    const idCreacion = (typeof req.body.idCreacion === 'string' && REGEX_UUID.test(req.body.idCreacion))
      ? req.body.idCreacion.toLowerCase() : null;
    if (!idCreacion) return res.status(400).json({ error: 'Falta el identificador de la foto (idCreacion).' });

    const fecha = REGEX_FECHA.test(req.body.fecha || '') ? req.body.fecha : null;
    const hora  = REGEX_HORA.test(req.body.hora || '')   ? req.body.hora  : null;

    const yaExiste = await ordenPorIdCreacion(pool, idCreacion);
    if (yaExiste) return res.json({ id: yaExiste.id, codigo: yaExiste.codigo, existente: true });

    const tiendaPedida = typeof req.body.tienda === 'string' ? req.body.tienda.trim() : '';
    /* Origen elegido antes de la cámara; uno no válido no frena la cola
       (la foto ya se tomó): queda GAMARRA, como la tienda con el comodín */
    let origenRafaga = origenPedido(req.body.origen);
    if (origenRafaga === null) console.warn(`POST /ordenes/rafaga: origen no válido "${req.body.origen}", se usa ${ORIGEN_POR_DEFECTO}`);
    origenRafaga = origenRafaga || ORIGEN_POR_DEFECTO;

    const lookups = await pool.request()
      .input('tienda',   sql.NVarChar, TIENDA_SIN_DEFINIR)
      .input('pedida',   sql.NVarChar, tiendaPedida)
      .input('origen',   sql.NVarChar, origenRafaga)
      .input('distrito', sql.NVarChar, DISTRITO_SIN_DEFINIR)
      .query(`
        SELECT
          (SELECT id FROM tiendas   WHERE nombre = @tienda)   AS id_comodin,
          (SELECT id FROM tiendas   WHERE nombre = @pedida AND activa = 1 AND nombre <> @tienda) AS id_pedida,
          (SELECT id FROM origenes  WHERE nombre = @origen AND activo = 1) AS id_origen,
          (SELECT id FROM distritos WHERE nombre = @distrito) AS id_distrito
      `);
    const { id_comodin, id_pedida, id_origen, id_distrito } = lookups.recordset[0];
    const id_tienda = id_pedida || id_comodin;
    if (!id_tienda)   return res.status(500).json({ error: 'Falta la tienda "SIN DEFINIR" en la base: corré velox_agregar_rafaga.sql.' });
    if (tiendaPedida && !id_pedida) {
      console.warn(`POST /ordenes/rafaga: tienda no válida "${tiendaPedida}", se usa el comodín`);
    }
    if (!id_distrito) return res.status(500).json({ error: 'Falta el distrito "SIN DEFINIR" en la base: corré velox_agregar_distrito_sin_definir.sql.' });
    if (!id_origen)   return res.status(500).json({ error: `Falta el origen ${origenRafaga} en la base: corré velox_agregar_origen.sql.` });

    try {
      const nueva = await insertarConCodigoNuevo(pool, (codigo) => enTransaccion(pool, async (tx) => {
        const insertRes = await new sql.Request(tx)
          .input('codigo',      sql.NVarChar,         codigo)
          .input('fecha',       sql.Date,             fecha)
          .input('hora',        sql.NVarChar,         hora)
          .input('id_tienda',   sql.Int,              id_tienda)
          .input('id_origen',   sql.Int,              id_origen)
          .input('id_distrito', sql.Int,              id_distrito)
          .input('idCreacion',  sql.UniqueIdentifier, idCreacion)
          .query(`
            INSERT INTO ordenes (
              codigo, fecha, hora_asignacion,
              id_tienda, id_origen, id_distrito, id_motorizado,
              dest_nombre, dest_telefono, dest_telefono_2, dest_direccion,
              estado, pago_velox, metodo_pago, observaciones,
              datos_pendientes, id_creacion
            ) VALUES (
              @codigo, ISNULL(@fecha, CAST(GETDATE() AS DATE)), @hora,
              @id_tienda, @id_origen, @id_distrito, NULL,
              '', '', '', '',
              'en-proceso', 'PENDIENTE', 'sin-cobro', '',
              1, @idCreacion
            );
            SELECT SCOPE_IDENTITY() AS id;
          `);
        const idNuevo = insertRes.recordset[0].id;
        await etapaOrdenNueva(tx, idNuevo);
        await sincronizarCustodia(tx, [idNuevo], { idUsuario: req.usuario.id });
        return idNuevo;
      }));
      res.status(201).json({ id: nueva.id, codigo: nueva.codigo });
    } catch (err) {
      /* Dos reintentos de la misma foto llegaron a la vez: el segundo
         choca con el índice único y devuelve la que creó el primero */
      if (esDuplicado(err, 'ux_ordenes_id_creacion')) {
        const creada = await ordenPorIdCreacion(pool, idCreacion);
        if (creada) return res.json({ id: creada.id, codigo: creada.codigo, existente: true });
      }
      throw err;
    }
  } catch (err) {
    console.error('POST /ordenes/rafaga:', err.message);
    res.status(500).json({ error: 'Error al crear la orden de la foto' });
  }
});

/* ── PATCH /api/ordenes/:id/completar-datos (admin / operador)
   Ventana "Pendiente": completa los datos de una orden de ráfaga
   sin tocar nada más (por eso no se usa /completo, que pisa todos
   los campos). Los CAMPOS_PENDIENTES son obligatorios; los que no
   estén en la lista se guardan solo si vienen. La tienda es
   obligatoria solo si la orden todavía tiene la tienda comodín.

   Al guardar distrito y cobrado se completa solo lo que depende de
   ellos (afecta la Caja), con las mismas reglas que el formulario:
   · Distrito → delivery y pago al motorizado con la tarifa del
     distrito (como "Nueva orden", onDistritoChange en js/pedidos.js).
   · Cobrado → método de pago: contraentrega si es > 0, sin-cobro
     si es 0.
   · Valor del producto = cobrado − (delivery + adicional), nunca
     negativo (como "Actualizar orden", _recalcularValorProductoUpdate
     en js/motorizados.js).

   Si otro usuario ya la completó (o la cambió, con ifVersion)
   responde 409 con la orden fresca. */
const COBRADO_MAXIMO = 999999.99;  /* monto_cobrado es DECIMAL(8,2) */

router.patch('/:id/completar-datos', requireRol(...GESTORES), soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const b    = req.body;
    const obligatorio = c => CAMPOS_PENDIENTES.includes(c);

    const actual = await pool.request()
      .input('id', sql.BigInt, req.params.id)
      .query(`
        SELECT t.nombre AS tienda
        FROM ordenes o
        JOIN tiendas t ON t.id = o.id_tienda
        WHERE o.id = @id
      `);
    if (!actual.recordset[0]) return res.status(404).json({ error: 'Orden no encontrada' });
    const faltaTienda = !tieneTiendaReal(actual.recordset[0]);

    const sets    = [];
    const request = pool.request().input('id', sql.BigInt, req.params.id);

    /* Tienda: tiene que existir, estar activa y no ser el comodín */
    const tienda = typeof b.tienda === 'string' ? b.tienda.trim() : '';
    if (tienda) {
      const tRes = await pool.request()
        .input('tienda', sql.NVarChar, tienda)
        .query(`SELECT id, activa FROM tiendas WHERE nombre = @tienda`);
      const t = tRes.recordset[0];
      if (!t || !t.activa || tienda === TIENDA_SIN_DEFINIR) {
        return res.status(400).json({ error: `Tienda no válida: ${tienda}` });
      }
      request.input('id_tienda', sql.Int, t.id);
      sets.push('id_tienda = @id_tienda');
    } else if (faltaTienda || obligatorio('tienda')) {
      return res.status(400).json({ error: 'La tienda es obligatoria.' });
    }

    /* Destinatario: mismo rango que el formulario (2 a 100 letras) */
    const dest = typeof b.dest === 'string' ? b.dest.trim() : '';
    if (dest) {
      if (dest.length < 2 || dest.length > 100) {
        return res.status(400).json({ error: 'El nombre del destinatario debe tener entre 2 y 100 caracteres.' });
      }
      request.input('dest_nombre', sql.NVarChar, dest);
      sets.push('dest_nombre = @dest_nombre');
    } else if (obligatorio('destinatario')) {
      return res.status(400).json({ error: 'El destinatario es obligatorio.' });
    }

    /* Teléfono: 9 dígitos, igual que js/validators.js */
    const telef = typeof b.telefDest === 'string' ? b.telefDest.replace(/[\s\-()]/g, '') : '';
    if (telef) {
      if (!/^[0-9]{9}$/.test(telef)) {
        return res.status(400).json({ error: 'El teléfono debe tener exactamente 9 dígitos.' });
      }
      request.input('dest_tel', sql.NVarChar, telef);
      sets.push('dest_telefono = @dest_tel');
    } else if (obligatorio('telefono')) {
      return res.status(400).json({ error: 'El teléfono es obligatorio.' });
    }

    /* Distrito: tiene que existir, estar activo y no ser el comodín.
       Trae la tarifa: delivery y pago al motorizado. */
    const distrito = typeof b.distrito === 'string' ? b.distrito.trim() : '';
    let deliveryNuevo = false;
    if (distrito) {
      const dRes = await pool.request()
        .input('distrito', sql.NVarChar, distrito)
        .query(`SELECT id, activo, precio_delivery, pago_motorizado FROM distritos WHERE nombre = @distrito`);
      const d = dRes.recordset[0];
      if (!d || !d.activo || distrito === DISTRITO_SIN_DEFINIR) {
        return res.status(400).json({ error: `Distrito no válido: ${distrito}` });
      }
      request
        .input('id_distrito',   sql.Int,           d.id)
        .input('delivery_base', sql.Decimal(10,2), parseFloat(d.precio_delivery) || 0)
        .input('pago_moto',     sql.Decimal(10,2), parseFloat(d.pago_motorizado) || 0);
      sets.push('id_distrito = @id_distrito', 'delivery_base = @delivery_base', 'pago_moto_base = @pago_moto');
      deliveryNuevo = true;
    } else if (obligatorio('distrito')) {
      return res.status(400).json({ error: 'El distrito es obligatorio.' });
    }

    /* Cobrado: hay que escribirlo, 0 es válido (= sin cobro) */
    const cobradoTxt = (b.cobrado === undefined || b.cobrado === null) ? '' : String(b.cobrado).trim();
    let cobradoNuevo = false;
    if (cobradoTxt !== '') {
      const cobrado = Number(cobradoTxt);
      if (!Number.isFinite(cobrado) || cobrado < 0 || cobrado > COBRADO_MAXIMO) {
        return res.status(400).json({ error: 'El monto por cobrar no es válido.' });
      }
      request
        .input('cobrado', sql.Decimal(10,2), Math.round(cobrado * 100) / 100)
        .input('metodo',  sql.NVarChar,      cobrado > 0 ? 'contraentrega' : 'sin-cobro');
      sets.push('monto_cobrado = @cobrado', 'metodo_pago = @metodo');
      cobradoNuevo = true;
    } else if (obligatorio('cobrado')) {
      return res.status(400).json({ error: 'El monto por cobrar es obligatorio (0 si no se cobra).' });
    }

    /* Valor del producto con los valores NUEVOS (en un UPDATE, las
       columnas de la derecha valen lo que tenían antes) */
    if (deliveryNuevo || cobradoNuevo) {
      const cobradoSql  = cobradoNuevo  ? '@cobrado'       : 'monto_cobrado';
      const deliverySql = deliveryNuevo ? '@delivery_base' : 'delivery_base';
      const resto = `${cobradoSql} - (${deliverySql} + monto_adicional)`;
      sets.push(`monto_producto = CASE WHEN ${resto} > 0 THEN ${resto} ELSE 0 END`);
    }

    if (sets.length === 0) return res.status(400).json({ error: 'No hay datos para guardar.' });

    const ifVersion = bufferDeVersion(b.ifVersion);
    let whereVersion = '';
    if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }

    const result = await request.query(`
      UPDATE ordenes
      SET ${sets.join(', ')}, actualizado_en = GETDATE()
      WHERE id = @id AND datos_pendientes = 1${whereVersion}
    `);
    if (result.rowsAffected[0] === 0) {
      const fresca = await conflictoDeVersion(pool, req.params.id);
      if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
      return res.status(409).json({
        error: fresca.datos_pendientes
          ? 'Esta orden fue modificada por otro usuario mientras la completabas.'
          : 'Esta orden ya fue completada por otro usuario.',
        orden: fresca,
      });
    }

    const siguePendiente = await recalcularDatosPendientes(pool, req.params.id);
    res.json({
      ok: true,
      datos_pendientes: siguePendiente ? 1 : 0,
      version: await versionActualHex(pool, req.params.id),
    });
  } catch (err) {
    console.error('PATCH /ordenes/:id/completar-datos:', err.message);
    res.status(500).json({ error: 'Error al completar los datos de la orden' });
  }
});

/* ── PATCH /api/ordenes/:id/estado ───────────────────────────
   Gestores: cualquier orden. Motorizado: solo las suyas. */
router.patch('/:id/estado', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();

    /* Anular es un override del admin: desde cualquier estado, sin pedir
       ningún dato y sin revisar días pagados (lo pagado no cambia y el
       día queda "Difiere de lo pagado"; el recupero es manual). */
    const anular = req.body.estado === ESTADO_ANULADO;
    if (anular && req.usuario.rol !== 'admin') {
      return res.status(403).json({ error: 'Solo un administrador puede anular una orden.' });
    }

    if (!(await puedeTocarOrden(req.usuario, req.params.id, pool))) {
      return res.status(403).json({ error: 'No puedes modificar esta orden' });
    }

    const ESTADOS = ['entregado','no-entregado','ausente','reprogramado','cancelado',
                     'devolucion','en-proceso', ESTADO_ANULADO];
    const { estado } = req.body;
    let { metodoPago, condicionEspecial } = req.body;
    if (!ESTADOS.includes(estado)) {
      return res.status(400).json({ error: 'Estado no válido' });
    }
    if (condicionEspecial && !CONDICIONES_ESPECIALES.includes(condicionEspecial)) {
      return res.status(400).json({ error: 'Condición especial no válida' });
    }

    /* Con datos pendientes no se cierra (ver ERROR_CIERRE_PENDIENTE).
       "Actualizar orden" manda siempre el estado: si no cambia, pasa.
       Como /completo va antes, si ese mismo guardado completó los
       datos, la marca ya se apagó y el cierre pasa. */
    const previa = await pool.request()
      .input('id', sql.BigInt, req.params.id)
      .query(`SELECT estado, datos_pendientes, id_motorizado, no_salio FROM ordenes WHERE id = @id`);
    if (!previa.recordset[0]) return res.status(404).json({ error: 'Orden no encontrada' });
    if (!anular && previa.recordset[0].datos_pendientes && estado !== 'en-proceso' && estado !== previa.recordset[0].estado) {
      return res.status(400).json({ error: ERROR_CIERRE_PENDIENTE, datosPendientes: true });
    }
    /* "No salió" (ALMACÉN): solo en proceso o cancelada. Si de verdad salió,
       primero se elige el moto que la llevó (eso apaga la marca) */
    if (!anular && previa.recordset[0].no_salio && !ESTADOS_NO_SALIO.includes(estado)) {
      return res.status(400).json({
        noSalio: true,
        error: 'Esta orden está en "ALMACÉN · No salió": solo puede quedar En proceso o Cancelada. ' +
               'Si sí salió a reparto, elige en "Motorizado asignado" el motorizado que la llevó.',
      });
    }
    /* Cobrable sin moto, no (ver motoConocidoDeOrden). Anular sí: no suma en la Caja */
    if (!anular && ESTADOS_COBRABLES.includes(estado) && !previa.recordset[0].id_motorizado) {
      const sugerido = await motoConocidoDeOrden(pool, req.params.id);
      return res.status(400).json({
        sinMotorizado: true, sugerido: sugerido ? sugerido.nombre : null,
        error: 'Para dejarla en "' + estado + '" la orden necesita el motorizado que hizo el viaje (cobra por él): ' +
               'elígelo en "Motorizado asignado"' + (sugerido ? ' (el último que la tuvo fue ' + sugerido.nombre + ')' : '') + '.',
      });
    }

    /* Un motorizado no puede cambiar el método de pago ni la condición
       especial (aunque los mande en el body) — se ignoran y se
       conserva lo que ya había. La UI ya los muestra bloqueados; esto
       es la protección real. Anular tampoco los toca: la orden queda
       como registro, tal como estaba. */
    if (req.usuario.rol === 'motorizado' || anular) {
      const actual = await pool.request()
        .input('id', sql.BigInt, req.params.id)
        .query(`SELECT metodo_pago, condicion_especial FROM ordenes WHERE id = @id`);
      if (!actual.recordset[0]) return res.status(404).json({ error: 'Orden no encontrada' });
      metodoPago        = actual.recordset[0].metodo_pago;
      condicionEspecial = actual.recordset[0].condicion_especial;
    }

    const avisoAntes = await tipoAvisoDeOrden(pool, req.params.id);
    const ifVersion = bufferDeVersion(req.body.ifVersion);
    /* El cambio de estado y el del almacén, juntos o ninguno */
    const filas = await enTransaccion(pool, async (tx) => {
      const request = new sql.Request(tx)
        .input('id',        sql.BigInt,   req.params.id)
        .input('estado',    sql.NVarChar, estado)
        .input('metodo',    sql.NVarChar, metodoPago || '')
        .input('condicion', sql.NVarChar, condicionEspecial || null);
      let whereVersion = '';
      if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }
      const result = await request.query(
        `UPDATE ordenes SET estado = @estado, metodo_pago = @metodo, condicion_especial = @condicion WHERE id = @id${whereVersion}`
      );
      if (result.rowsAffected[0] > 0) await sincronizarCustodia(tx, [req.params.id], { idUsuario: req.usuario.id });
      return result.rowsAffected[0];
    });
    if (ifVersion && filas === 0) {
      const fresca = await conflictoDeVersion(pool, req.params.id);
      if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
      return res.status(409).json({ error: 'Esta orden fue modificada por otro usuario mientras la editabas.', orden: fresca });
    }
    /* Aviso "Para revisar" de los gestores si pasó a no entregado o a
       entregado con Pago tienda (server/avisos.js) */
    await registrarAvisoSiNace(pool, req.params.id, avisoAntes);

    res.json({ ok: true, version: await versionActualHex(pool, req.params.id) });
  } catch (err) {
    console.error('PATCH /ordenes/:id/estado:', err.message);
    res.status(500).json({ error: 'Error al actualizar el estado' });
  }
});

/* ── PATCH /api/ordenes/:id/resolver ─────────────────────────
   La vista del motorizado (js/entregas-moto.js) cierra una orden en
   reparto con un solo pedido: COMPLETAR (entregado + medio de pago),
   OTROS (reprogramado / ausente / cancelado) o DETALLE (no entregado
   + motivo). Gestores, o el motorizado dueño de la orden.
   Body: { resultado, medioPago?, motivo?, ifVersion? }
   · Solo órdenes "en-proceso" y con motorizado: una orden ya resuelta
     no se resuelve dos veces (corregirla es cosa de "Actualizar orden").
   · Entregado contraentrega exige el medio de pago; sin cobro, no lleva.
   · No entregado exige el motivo; en los otros es opcional. Se guarda
     en ordenes.motivo_no_entrega (el del último intento fallido).
   · No toca montos ni condición especial (como /estado para el moto).
   · Revisa que el día no esté pagado en la Caja, como /completo.
   Las fotos NO pasan por acá: la pantalla las manda a la cola recién
   cuando esto respondió bien (regla de fotos, ver CLAUDE.md). Todo va
   en un solo UPDATE: no queda nada guardado a medias. */
const RESULTADOS_RESOLVER = ['entregado', 'reprogramado', 'ausente', 'cancelado', 'no-entregado'];

router.patch('/:id/resolver', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const ordenId = req.params.id;

    if (!(await puedeTocarOrden(req.usuario, ordenId, pool))) {
      return res.status(403).json({ error: 'No puedes modificar esta orden' });
    }

    const { resultado, medioPago } = req.body;
    const motivo = typeof req.body.motivo === 'string' ? req.body.motivo.trim() : '';
    if (!RESULTADOS_RESOLVER.includes(resultado)) {
      return res.status(400).json({ error: 'Resultado no válido' });
    }
    if (motivo.length > 300) {
      return res.status(400).json({ error: 'El motivo no puede pasar de 300 caracteres' });
    }
    if (resultado === 'no-entregado' && !motivo) {
      return res.status(400).json({ error: 'Indica el motivo por el que no se entregó' });
    }

    const r = await pool.request()
      .input('id', sql.BigInt, ordenId)
      .query(`SELECT estado, metodo_pago, id_tienda, id_motorizado, pago_velox, datos_pendientes,
                     CONVERT(varchar, fecha_reparto, 23) AS fecha_reparto
              FROM ordenes WHERE id = @id`);
    const orden = r.recordset[0];
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });

    if (orden.estado !== 'en-proceso') {
      return res.status(409).json({ error: 'Esta orden ya fue cerrada (' + orden.estado + ').', yaResuelta: true, estado: orden.estado });
    }
    if (!orden.id_motorizado) {
      return res.status(400).json({ error: 'Esta orden no tiene motorizado asignado.' });
    }
    if (orden.datos_pendientes) {
      return res.status(400).json({ error: ERROR_CIERRE_PENDIENTE, datosPendientes: true });
    }

    /* Medio de pago: solo al entregar una contraentrega */
    let medio = null;
    if (resultado === 'entregado' && orden.metodo_pago === 'contraentrega') {
      if (!MEDIOS_PAGO.includes(medioPago)) {
        return res.status(400).json({ error: 'Elige cómo se recibió el pago' });
      }
      medio = medioPago;
    }

    const bloqueo = await bloqueoPorResolverEnDiaPagado(pool, orden, resultado);
    if (bloqueo) return res.status(400).json({ error: bloqueo, diaPagado: true });

    const ifVersion = bufferDeVersion(req.body.ifVersion);
    /* El cierre y el movimiento del almacén, juntos o ninguno */
    const filas = await enTransaccion(pool, async (tx) => {
      const request = new sql.Request(tx)
        .input('id',     sql.BigInt,   ordenId)
        .input('estado', sql.NVarChar, resultado)
        .input('medio',  sql.NVarChar, medio)
        .input('motivo', sql.NVarChar, motivo || null);
      let whereVersion = '';
      if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }

      /* Entregado conserva el motivo del último intento fallido (es
         historia); los otros resultados lo pisan con el de este intento.
         El medio de pago se guarda solo si se entregó con cobro. */
      const result = await request.query(`
        UPDATE ordenes
        SET estado = @estado,
            medio_pago = CASE WHEN @estado = 'entregado' AND metodo_pago = 'contraentrega' THEN @medio ELSE medio_pago END,
            motivo_no_entrega = CASE WHEN @estado = 'entregado' THEN motivo_no_entrega ELSE @motivo END
        WHERE id = @id AND estado = 'en-proceso'${whereVersion}
      `);
      if (result.rowsAffected[0] > 0) await sincronizarCustodia(tx, [ordenId], { idUsuario: req.usuario.id });
      return result.rowsAffected[0];
    });
    if (filas === 0) {
      const fresca = await conflictoDeVersion(pool, ordenId);
      if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
      return res.status(409).json({ error: 'Esta orden fue modificada por otro usuario mientras la llenabas.', orden: fresca });
    }
    /* Estaba en reparto: no tenía aviso. Nace si quedó no entregado o
       entregado con Pago tienda (server/avisos.js) */
    await registrarAvisoSiNace(pool, ordenId, null);

    res.json({ ok: true, version: await versionActualHex(pool, ordenId) });
  } catch (err) {
    console.error('PATCH /ordenes/:id/resolver:', err.message);
    res.status(500).json({ error: 'Error al cerrar la orden' });
  }
});

/* ── PATCH /api/ordenes/:id/contacto ─────────────────────── */
router.patch('/:id/contacto', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();

    if (!(await puedeTocarOrden(req.usuario, req.params.id, pool))) {
      return res.status(403).json({ error: 'No puedes modificar esta orden' });
    }

    const { telefono, telefono2 } = req.body;
    await pool.request()
      .input('id',        sql.BigInt,   req.params.id)
      .input('telefono',  sql.NVarChar, telefono || '')
      .input('telefono2', sql.NVarChar, telefono2 || '')
      .query(`
        UPDATE ordenes
        SET dest_telefono = @telefono, dest_telefono_2 = @telefono2
        WHERE id = @id
      `);

    res.json({ ok: true });
  } catch (err) {
    console.error('PATCH /ordenes/:id/contacto:', err.message);
    res.status(500).json({ error: 'Error al actualizar el contacto' });
  }
});

/* ── PATCH /api/ordenes/:id/completo ─────────────────────────
   Gestores: cualquier orden, todos los campos. Motorizado: solo
   las suyas, y los montos de "gestión" (delivery, adicionales,
   cobrado, pago al motorizado) se ignoran pase lo que pase en el
   body — se conserva lo que ya había en la base (ver más abajo). */
/* ── POST /api/ordenes/:id/observaciones {texto} ──────────────
   Suma una nota firmada al final de las observaciones (nunca
   reemplaza). La usa la pantalla de EMPEZAR del motorizado
   (js/entregas-moto.js). Gestores, o el motorizado dueño de la orden.
   No pide ifVersion: agregar al final dentro del UPDATE no pisa a
   nadie. Sí cambia row_version, así un "Actualizar orden" abierto en
   otro lado con el texto viejo recibe 409 en vez de borrar la nota. */
router.post('/:id/observaciones', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    if (!(await puedeTocarOrden(req.usuario, req.params.id, pool))) {
      return res.status(403).json({ error: 'No puedes modificar esta orden' });
    }
    if (String(req.body.texto || '').length > MAX_NOTA_OBS) {
      return res.status(400).json({ error: `La observación no puede pasar de ${MAX_NOTA_OBS} caracteres` });
    }
    const nota = notaObservacion(req.usuario, req.body.texto);
    if (!nota) return res.status(400).json({ error: 'Escribí la observación' });

    const r = await pool.request()
      .input('id',   sql.BigInt,   req.params.id)
      .input('nota', sql.NVarChar, nota)
      .input('max',  sql.Int,      MAX_OBS_TOTAL)
      .query(`
        UPDATE ordenes
        SET observaciones = ${SQL_OBS_MAS_NOTA}, actualizado_en = GETDATE()
        WHERE id = @id
          AND LEN(ISNULL(observaciones, N'')) + ${SEP_OBS.length} + LEN(@nota) <= @max;
        /* OUTPUT no se puede usar: ordenes tiene un trigger (trg_ordenes_update) */
        DECLARE @marcadas INT = @@ROWCOUNT;
        SELECT observaciones FROM ordenes WHERE id = @id AND @marcadas > 0;
      `);
    if (!r.recordset.length) {
      return res.status(400).json({ error: 'Las observaciones de esta orden llegaron al máximo: pedile a la oficina que las resuma.' });
    }
    /* Nota de un motorizado → aviso para los gestores (las de un gestor no) */
    if (req.usuario.rol === 'motorizado') {
      await registrarAvisoObservacion(pool, req.params.id, req.usuario.nombre, limpiarNotaObs(req.body.texto));
    }
    res.json({ ok: true, observaciones: r.recordset[0].observaciones });
  } catch (err) {
    console.error('POST /ordenes/:id/observaciones:', err.message);
    res.status(500).json({ error: 'Error al agregar la observación' });
  }
});

router.patch('/:id/completo', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();

    if (!(await puedeTocarOrden(req.usuario, req.params.id, pool))) {
      return res.status(403).json({ error: 'No puedes modificar esta orden' });
    }
    const esMotorizado = req.usuario.rol === 'motorizado';

    const o = req.body;

    const lookups = await pool.request()
      .input('id',       sql.BigInt,   req.params.id)
      .input('tienda',   sql.NVarChar, o.tienda)
      .input('distrito', sql.NVarChar, o.distrito)
      .query(`
        SELECT
          (SELECT id     FROM tiendas   WHERE nombre = @tienda)   AS id_tienda,
          (SELECT activa FROM tiendas   WHERE nombre = @tienda)   AS tienda_activa,
          (SELECT id     FROM distritos WHERE nombre = @distrito) AS id_distrito,
          (SELECT id_tienda FROM ordenes WHERE id = @id)          AS id_tienda_actual
      `);

    const { id_tienda, tienda_activa, id_distrito, id_tienda_actual } = lookups.recordset[0];
    if (!id_tienda)   return res.status(400).json({ error: `Tienda no encontrada: ${o.tienda}` });
    if (!id_distrito) return res.status(400).json({ error: `Distrito no encontrado: ${o.distrito}` });

    /* Origen: lo cambia la oficina; el moto lo ve pero no lo cambia (lo
       que mande se ignora). Sin origen en el body, queda el que tenía. */
    let idOrigenNuevo = null;
    if (!esMotorizado) {
      const origen = origenPedido(o.origen);
      if (origen === null) return res.status(400).json({ error: `Origen no válido: elegí ${ORIGENES.join(', ')}.` });
      if (origen) {
        const og = await pool.request().input('n', sql.NVarChar, origen)
          .query(`SELECT id FROM origenes WHERE nombre = @n AND activo = 1`);
        if (!og.recordset[0]) return res.status(400).json({ error: `Falta el origen ${origen} en la base: corré velox_agregar_origen.sql.` });
        idOrigenNuevo = og.recordset[0].id;
      }
    }
    /* Pasar la orden a una tienda inactiva no; conservar la que ya
       tenía sí (una orden vieja de una tienda que después se
       desactivó tiene que poder seguir editándose) */
    if (!tienda_activa && id_tienda !== id_tienda_actual) {
      return res.status(400).json({ error: `La tienda ${o.tienda} está inactiva.` });
    }

    /* La tienda comodín solo puede quedar en una orden de ráfaga que
       todavía está pendiente (se guardan otros datos sin elegir la
       tienda aún); a una orden normal no se le puede poner */
    if (o.tienda === TIENDA_SIN_DEFINIR) {
      const p = await pool.request()
        .input('id', sql.BigInt, req.params.id)
        .query(`SELECT datos_pendientes FROM ordenes WHERE id = @id`);
      if (!p.recordset[0] || !p.recordset[0].datos_pendientes) {
        return res.status(400).json({ error: 'Elegí una tienda.' });
      }
    }

    let delivery  = parseFloat(o.delivery)      || 0;
    let adicional  = parseFloat(o.montoAdicional)|| 0;
    let cobrado    = parseFloat(o.montoCobrado)  || 0;
    let producto   = parseFloat(o.montoProducto) || 0;
    let pagoMoto   = parseFloat(o.pagoMotoBase)  || 0;
    let pagoMotoAd = parseFloat(o.pagoMotoAdic)  || 0;

    /* Un motorizado no puede tocar estos montos (aunque los mande en
       el body): se ignoran y se conserva lo que ya había en la base.
       La UI ya los muestra bloqueados; esto es la protección real —
       nunca confiar en lo que manda el cliente. */
    if (esMotorizado) {
      const actual = await pool.request()
        .input('id', sql.BigInt, req.params.id)
        .query(`
          SELECT delivery_base, monto_adicional, monto_cobrado, monto_producto,
                 pago_moto_base, pago_moto_adicional
          FROM ordenes WHERE id = @id
        `);
      const a = actual.recordset[0];
      if (!a) return res.status(404).json({ error: 'Orden no encontrada' });
      delivery   = a.delivery_base;
      adicional  = a.monto_adicional;
      cobrado    = a.monto_cobrado;
      producto   = a.monto_producto;
      pagoMoto   = a.pago_moto_base;
      pagoMotoAd = a.pago_moto_adicional;
    }

    const pagoVelox = o.pagoVelox === 'pre-pagado' ? 'PAGADO' : 'PENDIENTE';
    const pagoVeloxMetodo = (pagoVelox === 'PAGADO' && PAGO_VELOX_METODOS.includes(o.pagoVeloxMetodo))
      ? o.pagoVeloxMetodo : null;

    const ifVersion = bufferDeVersion(o.ifVersion);
    const request = pool.request()
      .input('id',           sql.BigInt,        req.params.id)
      .input('id_tienda',    sql.Int,           id_tienda)
      .input('id_distrito',  sql.Int,           id_distrito)
      .input('id_origen',    sql.Int,           idOrigenNuevo)
      .input('dest_nombre',  sql.NVarChar,      o.dest || '')
      .input('dest_tel',     sql.NVarChar,      o.telefDest || '')
      .input('dest_tel2',    sql.NVarChar,      o.telefDest2 || '')
      .input('dest_dir',     sql.NVarChar,      o.direccion || '')
      .input('delivery',     sql.Decimal(10,2), delivery)
      .input('adicional',    sql.Decimal(10,2), adicional)
      .input('cobrado',      sql.Decimal(10,2), cobrado)
      .input('producto',     sql.Decimal(10,2), producto)
      .input('pago_moto',    sql.Decimal(10,2), pagoMoto)
      .input('pago_moto_ad', sql.Decimal(10,2), pagoMotoAd)
      .input('pago_velox',   sql.NVarChar,      pagoVelox)
      .input('pago_velox_metodo', sql.NVarChar, pagoVeloxMetodo)
      .input('obs',          sql.NVarChar,      o.obs || '');
    let whereVersion = '';

    /* Observaciones: el gestor manda el texto completo (o.obs, como
       siempre). El motorizado NO: lo que mande en o.obs se ignora y solo
       se suma su nota nueva (o.obsAgregar) al final. */
    let setObs = 'observaciones = @obs,';
    let whereObs = '';
    let notaMoto = null;   /* texto de la nota del moto, para el aviso */
    if (esMotorizado) {
      setObs = '';
      if (String(o.obsAgregar || '').length > MAX_NOTA_OBS) {
        return res.status(400).json({ error: `La observación que agregás no puede pasar de ${MAX_NOTA_OBS} caracteres` });
      }
      const nota = notaObservacion(req.usuario, o.obsAgregar);
      if (nota) {
        const largo = await pool.request().input('id', sql.BigInt, req.params.id)
          .query(`SELECT LEN(ISNULL(observaciones, N'')) AS largo FROM ordenes WHERE id = @id`);
        if (Number(largo.recordset[0] ? largo.recordset[0].largo : 0) + SEP_OBS.length + nota.length > MAX_OBS_TOTAL) {
          return res.status(400).json({ error: 'Las observaciones de esta orden llegaron al máximo: pedile a la oficina que las resuma.' });
        }
        request.input('nota', sql.NVarChar, nota);
        setObs = `observaciones = ${SQL_OBS_MAS_NOTA},`;
        notaMoto = limpiarNotaObs(o.obsAgregar);
      }
    } else if ((o.obs || '').length > MAX_OBS_TOTAL) {
      return res.status(400).json({ error: `Las observaciones no pueden pasar de ${MAX_OBS_TOTAL} caracteres` });
    } else if (typeof o.obsOriginal === 'string') {
      /* El gestor manda también el texto que tenía al abrir el modal.
         - No lo cambió: no se toca la columna (así sobreviven las notas
           que el moto sumó mientras tanto con POST /:id/observaciones).
         - Lo cambió: se escribe SOLO si la base sigue con ese texto
           original (condición en el WHERE, ver whereObs). Si no, alguien
           agregó una nota en el medio: 409 obsConflicto, sin pisar.
         Sin obsOriginal (pantalla vieja sin recargar): como antes. */
      if ((o.obs || '').trim() === o.obsOriginal.trim()) {
        setObs = '';
      } else {
        request.input('obsOriginal', sql.NVarChar, o.obsOriginal);
        whereObs = ` AND ISNULL(observaciones, N'') = @obsOriginal`;
      }
    }
    if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }

    const result = await request.query(`
        UPDATE ordenes
        SET id_tienda           = @id_tienda,
            id_distrito         = @id_distrito,
            id_origen           = ISNULL(@id_origen, id_origen),
            dest_nombre         = @dest_nombre,
            dest_telefono       = @dest_tel,
            dest_telefono_2     = @dest_tel2,
            dest_direccion      = @dest_dir,
            delivery_base       = @delivery,
            monto_adicional     = @adicional,
            monto_cobrado       = @cobrado,
            monto_producto      = @producto,
            pago_moto_base      = @pago_moto,
            pago_moto_adicional = @pago_moto_ad,
            pago_velox          = @pago_velox,
            pago_velox_metodo   = @pago_velox_metodo,
            ${setObs}
            actualizado_en      = GETDATE()
        WHERE id = @id${whereVersion}${whereObs}
      `);
    if (whereObs && result.rowsAffected[0] === 0) {
      const actual = await pool.request().input('id', sql.BigInt, req.params.id)
        .query(`SELECT observaciones FROM ordenes WHERE id = @id`);
      if (!actual.recordset[0]) return res.status(404).json({ error: 'Orden no encontrada' });
      const obsActual = actual.recordset[0].observaciones || '';
      /* Si el texto sigue igual, el 0 vino de otra condición (ifVersion) */
      if (obsActual !== o.obsOriginal) {
        return res.status(409).json({
          error: 'El motorizado agregó una nota mientras editabas.',
          obsConflicto: true,
          observaciones: obsActual,
        });
      }
    }
    if (ifVersion && result.rowsAffected[0] === 0) {
      const fresca = await conflictoDeVersion(pool, req.params.id);
      if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
      return res.status(409).json({ error: 'Esta orden fue modificada por otro usuario mientras la editabas.', orden: fresca });
    }

    /* La nota que sumó el motorizado → aviso para los gestores */
    if (notaMoto) await registrarAvisoObservacion(pool, req.params.id, req.usuario.nombre, notaMoto);

    /* Si era una orden de ráfaga y con esto quedaron completos los
       datos, deja de estar pendiente (también desde "Actualizar orden") */
    await recalcularDatosPendientes(pool, req.params.id);

    res.json({ ok: true, version: await versionActualHex(pool, req.params.id) });
  } catch (err) {
    console.error('PATCH /ordenes/:id/completo:', err.message);
    res.status(500).json({ error: 'Error al actualizar la orden' });
  }
});

/* ────────────────────────────────────────────────────────────
   FECHA DE REPARTO (ver velox_agregar_fecha_reparto.sql)
   El día que manda para la lista, el motorizado y la Caja es
   fecha_reparto = fecha_asignacion o, sin asignar, la de creación.
──────────────────────────────────────────────────────────── */
const DIAS_REPARTO_ADELANTE = 7; /* hasta cuántos días después de hoy se puede asignar */

function sumarDias(yyyymmdd, dias) {
  const d = new Date(`${yyyymmdd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/* 'YYYY-MM-DD' → 'DD/MM/YYYY' para los mensajes */
const fechaDMY = f => f.split('-').reverse().join('/');

/* Si la orden suma plata en la Caja, cambiarla de día o de
   motorizado cambiaría el monto de un día que ya se marcó pagado.
   Los estados que suman los define server/caja-motor.js.
   antes / despues = { id_tienda, id_motorizado, fecha_reparto }.
   Devuelve el mensaje de error, o null si se puede. */
async function bloqueoPorDiaPagado(pool, orden, antes, despues) {
  const cambiaDia  = antes.fecha_reparto !== despues.fecha_reparto;
  const cambiaMoto = (antes.id_motorizado || null) !== (despues.id_motorizado || null);
  if (!cambiaDia && !cambiaMoto) return null;
  /* Reparación: una orden cobrable que quedó SIN moto recibe el que hizo
     el viaje, en el mismo día. No se frena aunque ese día ya esté pagado:
     lo pagado no cambia y la diferencia sale como AJUSTE del día del moto
     (D-041, con aviso), que es justo pagarle el viaje que le faltaba. */
  if (!antes.id_motorizado && despues.id_motorizado && !cambiaDia && sumaEnCajaMoto(orden.estado)) return null;

  if (sumaEnCajaTienda(orden.estado) && cambiaDia) {
    for (const dia of [antes.fecha_reparto, despues.fecha_reparto]) {
      const tienda = await tiendaConDiaPagado(pool, orden.id_tienda, dia);
      if (tienda) {
        return `El ${fechaDMY(dia)} ya está marcado como pagado en la Caja de la tienda ${tienda}: ` +
               'mover esta orden cambiaría el monto que ya se pagó.';
      }
    }
  }
  if (sumaEnCajaMoto(orden.estado)) {
    const pares = [];
    if (antes.id_motorizado)   pares.push([antes.id_motorizado, antes.fecha_reparto]);
    if (despues.id_motorizado) pares.push([despues.id_motorizado, despues.fecha_reparto]);
    for (const [moto, dia] of pares) {
      const motorizado = await motoConDiaPagado(pool, moto, dia);
      if (motorizado) {
        return `El ${fechaDMY(dia)} ya está marcado como pagado en la Caja del motorizado ${motorizado}: ` +
               'mover esta orden cambiaría el monto que ya se pagó.';
      }
    }
  }
  return null;
}

/* Nombre de la tienda / del motorizado si ese día ya está marcado
   pagado en su Caja, o null */
async function tiendaConDiaPagado(pool, idTienda, dia) {
  const r = await pool.request()
    .input('tienda', sql.Int, idTienda)
    .input('dia', sql.Date, dia)
    .query(`
      SELECT t.nombre FROM caja_pagos_tiendas cp JOIN tiendas t ON t.id = cp.id_tienda
      WHERE cp.id_tienda = @tienda AND cp.fecha_ciclo = @dia AND cp.pagado = 1
    `);
  return r.recordset[0] ? r.recordset[0].nombre : null;
}
async function motoConDiaPagado(pool, idMoto, dia) {
  const r = await pool.request()
    .input('moto', sql.Int, idMoto)
    .input('dia', sql.Date, dia)
    .query(`
      SELECT m.nombre FROM caja_pagos_motorizados cm JOIN motorizados m ON m.id = cm.id_motorizado
      WHERE cm.id_motorizado = @moto AND cm.fecha_dia = @dia AND cm.pagado = 1
    `);
  return r.recordset[0] ? r.recordset[0].nombre : null;
}

/* Resolver la orden (en-proceso → entregado, ausente...) cambia lo que
   suma en la Caja de su día sin moverla de día: si ese día ya está
   pagado para su tienda o su motorizado, no se puede. orden = {
   id_tienda, id_motorizado, fecha_reparto, pago_velox }. Devuelve el
   mensaje de error, o null. */
async function bloqueoPorResolverEnDiaPagado(pool, orden, estadoNuevo) {
  if (sumaEnCajaTienda(estadoNuevo)) {
    const tienda = await tiendaConDiaPagado(pool, orden.id_tienda, orden.fecha_reparto);
    if (tienda) {
      return `El ${fechaDMY(orden.fecha_reparto)} ya está marcado como pagado en la Caja de la tienda ${tienda}: ` +
             'avisa en la oficina para cerrar esta orden.';
    }
  }
  if (sumaEnCajaMoto(estadoNuevo) && orden.id_motorizado) {
    const motorizado = await motoConDiaPagado(pool, orden.id_motorizado, orden.fecha_reparto);
    if (motorizado) {
      return `El ${fechaDMY(orden.fecha_reparto)} ya está marcado como pagado en la Caja del motorizado ${motorizado}: ` +
             'avisa en la oficina para cerrar esta orden.';
    }
  }
  return null;
}

/* ── PATCH /api/ordenes/:id/asignar ──────────────────────────
   Gestores: pueden asignar cualquier orden a cualquier motorizado,
   o desasignarla (motorizado vacío), y elegir el día de reparto
   (fechaReparto, opcional).
   Motorizado: solo puede autoasignarse una orden que esté libre —
   el servidor ignora cualquier nombre que mande el cliente y usa
   el de su propia sesión. No puede desasignar ni tocar una orden
   que ya tenga motorizado (ni la de otro, ni la suya). */
router.patch('/:id/asignar', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const esGestor     = GESTORES.includes(req.usuario.rol);
    const esMotorizado = req.usuario.rol === 'motorizado';

    if (!esGestor && !esMotorizado) {
      return res.status(403).json({ error: 'No tenés permiso para asignar órdenes' });
    }

    let id_motorizado;
    let motoInactivo = false;
    /* "ALMACÉN · No salió" (ver ESTADOS_NO_SALIO): solo gestores */
    const aAlmacen = esGestor && req.body.almacen === true;

    if (esMotorizado) {
      if (!req.usuario.id_motorizado) {
        return res.status(403).json({ error: 'Tu usuario no está vinculado a un motorizado' });
      }
      if (!req.body.motorizado) {
        return res.status(403).json({ error: 'No podés desasignar una orden' });
      }

      const actual = await pool.request()
        .input('id', sql.BigInt, req.params.id)
        .query(`SELECT id_motorizado, no_salio FROM ordenes WHERE id = @id`);
      if (!actual.recordset[0]) return res.status(404).json({ error: 'Orden no encontrada' });
      if (actual.recordset[0].id_motorizado) {
        return res.status(403).json({ error: 'Esta orden ya tiene un motorizado asignado' });
      }
      if (actual.recordset[0].no_salio) {
        return res.status(403).json({ error: 'Esta orden volvió al almacén (no salió): la reasigna la oficina.' });
      }

      id_motorizado = req.usuario.id_motorizado; /* se autoasigna, no puede elegir a otro */
      const yo = await pool.request()
        .input('idm', sql.Int, id_motorizado)
        .query(`SELECT activo FROM motorizados WHERE id = @idm`);
      motoInactivo = !yo.recordset[0] || !yo.recordset[0].activo;
    } else {
      const { motorizado } = req.body;
      id_motorizado = null;
      if (motorizado && !aAlmacen) {
        /* Antes un nombre desconocido desasignaba la orden sin avisar */
        const moto = await motorizadoPorNombre(pool, motorizado);
        if (!moto) return res.status(400).json({ error: `Motorizado no encontrado: ${motorizado}` });
        id_motorizado = moto.id;
        motoInactivo = !moto.activo;
      }
    }

    const actualRes = await pool.request()
      .input('id', sql.BigInt, req.params.id)
      .query(`
        SELECT o.id_tienda, o.id_motorizado, o.estado, o.pago_velox, o.datos_pendientes, o.almacen_etapa, o.no_salio, o.custodia,
               CONVERT(varchar, o.fecha, 23)            AS fecha,
               CONVERT(varchar, o.fecha_asignacion, 23) AS fecha_asignacion,
               CONVERT(varchar, o.fecha_reparto, 23)    AS fecha_reparto,
               t.nombre AS tienda,
               CASE WHEN ${SQL_TIENE_FOTO_PRODUCTO} THEN 1 ELSE 0 END AS tiene_foto
        FROM ordenes o
        JOIN tiendas t ON t.id = o.id_tienda
        WHERE o.id = @id
      `);
    const actual = actualRes.recordset[0];
    if (!actual) return res.status(404).json({ error: 'Orden no encontrada' });

    if (aAlmacen) return marcarNoSalio(req, res, pool, actual);

    /* Una orden cobrable no queda sin moto (ver motoConocidoDeOrden):
       se puede corregir a OTRO moto, no vaciar */
    if (!id_motorizado && ESTADOS_COBRABLES.includes(actual.estado)) {
      return res.status(400).json({
        sinMotorizado: true,
        error: 'Esta orden está en "' + actual.estado + '": no puede quedar sin motorizado (es el que hizo el viaje y cobra por él). ' +
               'Si el motorizado está mal, elige el correcto.',
      });
    }

    /* El almacén manda: lo que espera recibir o liberar no sale */
    if (id_motorizado && actual.almacen_etapa === ETAPA_POR_RECIBIR) {
      return res.status(400).json({ error: 'El almacén todavía no recibió este paquete: no se puede asignar.' });
    }
    if (id_motorizado && actual.almacen_etapa === ETAPA_POR_LIBERAR) {
      return res.status(400).json({ error: 'El almacén todavía no liberó la salida de esta orden: no se puede asignar.' });
    }

    /* A un motorizado inactivo no se le asignan órdenes. Si la orden ya
       era suya (ej. solo se cambia la fecha), se deja pasar. Tampoco se
       frena la reparación de una cobrable que quedó sin moto: el viaje ya
       se hizo y el que lo hizo puede estar dado de baja hoy */
    const reparaSinMoto = !actual.id_motorizado && ESTADOS_COBRABLES.includes(actual.estado);
    if (motoInactivo && id_motorizado !== actual.id_motorizado && !reparaSinMoto) {
      return res.status(400).json({ error: 'Ese motorizado está inactivo: no se le pueden asignar órdenes.' });
    }

    /* Una orden de ráfaga con datos pendientes se puede asignar solo
       si ya tiene tienda real y foto (ver SQL_ASIGNABLE): el
       motorizado se guía por la foto. Sigue pendiente hasta que se
       completan los datos, y hasta entonces no se puede cerrar. */
    if (id_motorizado && actual.datos_pendientes) {
      if (!tieneTiendaReal(actual)) {
        return res.status(400).json({ error: 'A esta orden le falta la tienda: elígela en "Pendiente" antes de asignarla.' });
      }
      if (!actual.tiene_foto) {
        return res.status(400).json({ error: 'Esta orden todavía no tiene la foto del producto (puede estar subiendo): espera a que llegue para asignarla.' });
      }
    }

    /* fecha_asignacion = día de reparto (lo que manda para la lista,
       el motorizado y la Caja; ordenes.fecha, la de creación, no se toca):
       · Desasignar → NULL (vuelve a verse en su día de creación).
       · Gestor que manda fechaReparto → ese día, entre el de creación
         y hoy + DIAS_REPARTO_ADELANTE.
       · Si no → se conserva la que tenía; si no tenía, hoy (Lima). El
         motorizado que se autoasigna siempre cae acá (la orden está
         libre, sin fecha): hoy.
       Pasarla de un motorizado a otro ya no la mueve de día: para
       reprogramarla se elige la fecha. */
    const hoy = hoyEnLima();
    let fechaAsignacion = null;
    if (id_motorizado) {
      const pedida = esGestor && typeof req.body.fechaReparto === 'string' ? req.body.fechaReparto.trim() : '';
      if (pedida) {
        const limite = sumarDias(hoy, DIAS_REPARTO_ADELANTE);
        if (!REGEX_FECHA.test(pedida) || Number.isNaN(Date.parse(pedida))) {
          return res.status(400).json({ error: 'La fecha de reparto no es válida.' });
        }
        if (pedida < actual.fecha || pedida > limite) {
          return res.status(400).json({
            error: `La fecha de reparto tiene que estar entre el ${fechaDMY(actual.fecha)} (creación de la orden) y el ${fechaDMY(limite)}.`
          });
        }
        fechaAsignacion = pedida;
      } else {
        /* Una "no salió" (D-047) que vuelve a salir sin fecha elegida
           sale hoy, no el día que no salió */
        fechaAsignacion = actual.no_salio ? hoy : (actual.fecha_asignacion || hoy);
      }
    }

    const bloqueo = await bloqueoPorDiaPagado(pool, actual,
      { id_motorizado: actual.id_motorizado, fecha_reparto: actual.fecha_reparto },
      { id_motorizado, fecha_reparto: fechaAsignacion || actual.fecha });
    if (bloqueo) return res.status(400).json({ error: bloqueo, diaPagado: true });

    const ifVersion = bufferDeVersion(req.body.ifVersion);
    /* Asignar / desasignar / pasar a otro moto mueve el paquete: va
       en la misma transacción que el movimiento del almacén */
    const filas = await enTransaccion(pool, async (tx) => {
      const request = new sql.Request(tx)
        .input('id',    sql.BigInt, req.params.id)
        .input('moto',  sql.Int,    id_motorizado)
        .input('fasig', sql.Date,   fechaAsignacion)
        .input('ahora', sql.VarChar(19), ahoraEnLima());
      let whereVersion = '';
      if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }

      const result = await request.query(`
        UPDATE ordenes
        SET fecha_asignacion = @fasig,
            id_motorizado    = @moto,
            /* Sale a reparto con un moto de verdad: deja de ser "no salió".
               Desasignar (sin moto) la deja como estaba */
            no_salio         = CASE WHEN @moto IS NULL THEN no_salio ELSE 0 END,
            /* asignada_en (orden de las listas del motorizado, la última
               arriba): desasignar la borra; asignarla o pasarla a OTRO
               motorizado pone ahora (Lima); el mismo motorizado la
               conserva, así cambiar solo la fecha de reparto o guardar
               "Actualizar orden" no la sube al principio. (id_motorizado
               a la derecha del = es el valor de antes del UPDATE.) */
            asignada_en      = CASE
                                 WHEN @moto IS NULL THEN NULL
                                 WHEN id_motorizado = @moto THEN asignada_en
                                 ELSE CONVERT(datetime2(0), @ahora, 120)
                               END
        WHERE id = @id${whereVersion}
      `);
      if (result.rowsAffected[0] > 0) await sincronizarCustodia(tx, [req.params.id], { idUsuario: req.usuario.id });
      return result.rowsAffected[0];
    });
    if (ifVersion && filas === 0) {
      const fresca = await conflictoDeVersion(pool, req.params.id);
      if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
      return res.status(409).json({ error: 'Esta orden fue modificada por otro usuario mientras la editabas.', orden: fresca });
    }

    res.json({ ok: true, version: await versionActualHex(pool, req.params.id) });
  } catch (err) {
    console.error('PATCH /ordenes/:id/asignar:', err.message);
    res.status(500).json({ error: 'Error al asignar la orden' });
  }
});

/* Día siguiente a hoy (Lima), 'YYYY-MM-DD' */
function mananaEnLima() {
  const p = hoyEnLima().split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + 1)).toISOString().slice(0, 10);
}

/* PATCH /asignar con { almacen: true }: "ALMACÉN · No salió" (D-047).
   Sin moto y no_salio = 1. No toca plata: solo desde estados que no suman
   en la Caja (ESTADOS_NO_SALIO). Dónde queda el paquete (en la misma
   transacción, con su movimiento en el libro):
   · Lo tenía un moto (custodia "moto": se lo asignaron y salió con él):
     "Por recibir", trayéndolo ese moto, como el "Devuelto" blanco. Al
     recibirlo, la En proceso pasa a "Salidas por fecha" (sale mañana) y
     la Cancelada a "Para la tienda".
   · Nunca salió del almacén: la En proceso, directo a "Salidas por
     fecha" (sale mañana); la Cancelada, a "Para la tienda".
   · Ya era "no salió" (volver a guardar Actualizar orden): no se mueve;
     solo una Cancelada que esperaba salida pasa a "Para la tienda". */
async function marcarNoSalio(req, res, pool, actual) {
  if (!ESTADOS_NO_SALIO.includes(actual.estado)) {
    return res.status(400).json({
      noSalio: true,
      error: 'Esta orden está en "' + actual.estado + '": ya salió a reparto. "ALMACÉN · No salió" es solo para órdenes ' +
             'En proceso o Canceladas que nunca salieron.',
    });
  }
  const yaEra = !!actual.no_salio;
  if (actual.almacen_etapa === ETAPA_POR_RECIBIR && !yaEra) {
    return res.status(400).json({ error: 'El almacén todavía no recibió este paquete: primero tiene que marcarlo "Recibido".' });
  }
  const enProceso = actual.estado === 'en-proceso';
  const lotieneMoto = !yaEra && actual.custodia === 'moto' && actual.id_motorizado;
  let etapa, fecha = null, opc;
  if (yaEra) {
    etapa = actual.almacen_etapa === ETAPA_POR_RECIBIR ? ETAPA_POR_RECIBIR : (enProceso ? actual.almacen_etapa : null);
    opc = { idUsuario: req.usuario.id };
  } else if (lotieneMoto) {
    etapa = ETAPA_POR_RECIBIR;
    if (enProceso) fecha = mananaEnLima();
    opc = { idUsuario: req.usuario.id, tipo: 'por_recibir', nota: 'No salió a reparto: vuelve al almacén' };
  } else {
    etapa = enProceso ? ETAPA_POR_LIBERAR : null;
    if (enProceso && actual.almacen_etapa !== ETAPA_POR_LIBERAR) fecha = mananaEnLima();
    opc = { idUsuario: req.usuario.id, tipo: 'entrada', nota: 'No salió a reparto' };
  }
  const ifVersion = bufferDeVersion(req.body.ifVersion);
  const filas = await enTransaccion(pool, async (tx) => {
    const request = new sql.Request(tx)
      .input('id', sql.BigInt, req.params.id)
      .input('etapa', sql.NVarChar(12), etapa)
      .input('moto', sql.Int, lotieneMoto ? actual.id_motorizado : null)
      .input('fasig', sql.Date, fecha)
      .input('ahora', sql.VarChar(19), ahoraEnLima());
    let whereVersion = '';
    if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }
    const result = await request.query(`
      UPDATE ordenes SET id_motorizado = NULL, asignada_en = NULL, no_salio = 1,
        almacen_etapa = @etapa,
        almacen_etapa_desde = CASE WHEN @etapa IS NULL THEN NULL
                                   WHEN almacen_etapa = @etapa THEN almacen_etapa_desde
                                   ELSE CONVERT(datetime2(0), @ahora, 120) END,
        id_motorizado_devuelve = CASE WHEN @etapa = '${ETAPA_POR_RECIBIR}' THEN ISNULL(@moto, id_motorizado_devuelve) END,
        fecha_asignacion = ISNULL(@fasig, fecha_asignacion)
      WHERE id = @id${whereVersion}
    `);
    if (result.rowsAffected[0] > 0) await sincronizarCustodia(tx, [req.params.id], opc);
    return result.rowsAffected[0];
  });
  if (ifVersion && filas === 0) {
    const fresca = await conflictoDeVersion(pool, req.params.id);
    if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
    return res.status(409).json({ error: 'Esta orden fue modificada por otro usuario mientras la editabas.', orden: fresca });
  }
  let loTrae = null;
  if (etapa === ETAPA_POR_RECIBIR) {
    const m = await pool.request().input('id', sql.BigInt, req.params.id).query(`
      SELECT m.nombre FROM ordenes o JOIN motorizados m ON m.id = o.id_motorizado_devuelve WHERE o.id = @id`);
    loTrae = m.recordset[0] ? m.recordset[0].nombre : null;
  }
  res.json({ ok: true, noSalio: true, etapa, loTrae, saleEl: fecha, version: await versionActualHex(pool, req.params.id) });
}

/* ── Una orden cobrable conserva el moto que hizo el viaje ────
   Entregado / ausente / devolución suman en la Caja del moto: sin moto,
   el viaje no se le paga y lo que cobró en efectivo / Yape no aparece en
   ninguna Caja (el cuadre da NO CUADRA). Por eso:
   · /asignar no deja una orden cobrable sin moto (cambiarlo, sí).
   · /estado no la cierra en un estado cobrable sin moto (pide elegirlo y
     sugiere el último conocido).
   · /devolver-tienda, si la orden quedó sin moto (el "Devuelto" blanco de
     un reprogramado / no entregado lo saca a propósito), le devuelve el
     último conocido: el que trajo el paquete.
   motoConocidoDeOrden: el que la tiene que traer (id_motorizado_devuelve),
   si no el último moto del libro (almacen_movimientos) o de una
   reasignación aceptada. null si no hay ninguno. */
async function motoConocidoDeOrden(runner, idOrden) {
  const r = await new sql.Request(runner)
    .input('id', sql.BigInt, idOrden)
    .query(`
      SELECT TOP 1 m.id, m.nombre
      FROM (
        SELECT id_motorizado_devuelve AS id_moto, CAST('9999-12-31' AS datetime2(0)) AS cuando
          FROM ordenes WHERE id = @id AND id_motorizado_devuelve IS NOT NULL
        UNION ALL
        SELECT id_motorizado, creado_en FROM almacen_movimientos
          WHERE id_orden = @id AND id_motorizado IS NOT NULL
        UNION ALL
        SELECT id_motorizado_para, ISNULL(respondida_en, creada_en) FROM reasignaciones
          WHERE id_orden = @id AND estado = 'aceptada'
      ) x
      JOIN motorizados m ON m.id = x.id_moto
      ORDER BY x.cuando DESC
    `);
  return r.recordset[0] || null;
}

/* ────────────────────────────────────────────────────────────
   DEVOLUCIONES Y ETAPAS DE ALMACÉN (server/almacen.js,
   velox_agregar_almacen_etapas.sql)

   Pendiente devolución tiene dos botones:
   · BLANCO "Devuelto" (PATCH /:id/devolver {fechaReparto}): el paquete
     tiene que volver al almacén. La orden queda "por_recibir" (la trae el
     moto que la tenía, id_motorizado_devuelve) y, si vuelve a salir, con
     la fecha de la nueva salida. Almacén la recibe (PATCH /:id/recibir,
     ahí se saca la foto de devolución) y libera su salida
     (PATCH /:id/liberar o POST /liberar-dia): recién ahí aparece en
     Asignación (SQL_ASIGNABLE).
   · AMARILLO "Sin ingreso" (PATCH /:id/sin-ingreso): el paquete se
     queda con el mismo moto, para el día siguiente a su reparto.
   Todo con el movimiento del libro en la MISMA transacción.
──────────────────────────────────────────────────────────── */
/* Copia de una orden AUSENTE para reintentar la entrega (la usan
   "Devuelto" y "Sin ingreso"). Va dentro de la transacción `tx` del
   que la llama; el código C-n sale con insertarConCodigoNuevo (lee el
   siguiente con `pool` y reintenta si otro lo tomó a la vez).
   · Devuelto: sin motorizado, con la fecha de la nueva salida (después
     la marca como "por_recibir" el que la llama).
   · Sin ingreso: con el MISMO moto (el paquete nunca pasó por el
     almacén) y el día siguiente a su reparto. */
async function crearReintentoAusente(pool, tx, orden, { idMotorizado, fechaAsignacion }) {
  return insertarConCodigoNuevo(pool, async (codigo) => {
    const insertRes = await new sql.Request(tx)
      .input('codigo',       sql.NVarChar,      codigo)
      .input('id_tienda',    sql.Int,           orden.id_tienda)
      .input('id_origen',    sql.Int,           orden.id_origen)
      .input('id_distrito',  sql.Int,           orden.id_distrito)
      .input('id_moto',      sql.Int,           idMotorizado)
      .input('fasig',        sql.Date,          fechaAsignacion)
      .input('ahora',        sql.VarChar(19),   ahoraEnLima())
      .input('dest_nombre',  sql.NVarChar,      orden.dest_nombre)
      .input('dest_tel',     sql.NVarChar,      orden.dest_telefono)
      .input('dest_tel2',    sql.NVarChar,      orden.dest_telefono_2)
      .input('dest_dir',     sql.NVarChar,      orden.dest_direccion)
      .input('metodo',       sql.NVarChar,      orden.metodo_pago)
      /* El pre-pago (si lo había) se consumió en el intento que quedó
         Ausente — la copia que sale de nuevo a reparto siempre nace
         en Post pago (PENDIENTE), nunca hereda el PAGADO original */
      .input('pago_velox',   sql.NVarChar,      'PENDIENTE')
      .input('delivery',     sql.Decimal(10,2), orden.delivery_base)
      .input('pago_moto',    sql.Decimal(10,2), orden.pago_moto_base)
      .input('especial',     sql.Bit,           orden.producto_especial)
      .input('obs',          sql.NVarChar,      orden.observaciones)
      .input('reprog_de',    sql.BigInt,        orden.id)
      /* Hoy en Lima: GETDATE() del servidor (UTC) daba el día
         siguiente después de las 19:00 */
      .input('hoy',          sql.Date,          hoyEnLima())
      .query(`
        INSERT INTO ordenes (
          codigo, fecha, id_tienda, id_origen, id_distrito, id_motorizado,
          fecha_asignacion, asignada_en,
          dest_nombre, dest_telefono, dest_telefono_2, dest_direccion,
          estado, metodo_pago, pago_velox,
          delivery_base, pago_moto_base,
          producto_especial, observaciones, reprogramado_de
        ) VALUES (
          @codigo, @hoy, @id_tienda, @id_origen, @id_distrito, @id_moto,
          @fasig, CASE WHEN @id_moto IS NULL THEN NULL ELSE CONVERT(datetime2(0), @ahora, 120) END,
          @dest_nombre, @dest_tel, @dest_tel2, @dest_dir,
          'en-proceso', @metodo, @pago_velox,
          @delivery, @pago_moto,
          @especial, @obs, @reprog_de
        );
        SELECT SCOPE_IDENTITY() AS id;
      `);
    return insertRes.recordset[0].id;
  });
}

const ESTADOS_VUELVE_A_PROCESO = ['reprogramado', 'no-entregado'];
const ESTADOS_UNA_SOLA_VEZ     = ['ausente', 'cancelado']; /* no cambian de estado al confirmar */

/* Fecha de la nueva salida de "Sin ingreso" (y la que se sugiere en
   "Devuelto"): el día siguiente a la fecha de reparto con la que salió,
   pero NUNCA antes de hoy (si salió hace días, la entrega caería en un
   día ya cerrado o liquidado). No es "hoy + 1": aprobarlo de madrugada
   no la corre un día de más. Devuelve { fecha, ajustada }. */
function fechaSalidaSiguiente(fechaReparto) {
  const hoy = hoyEnLima();
  const siguiente = sumarDias(fechaReparto, 1);
  return siguiente < hoy ? { fecha: hoy, ajustada: true } : { fecha: siguiente, ajustada: false };
}

/* Fecha de la nueva salida que manda la pantalla en "Devuelto": entre
   hoy y hoy + DIAS_NUEVA_SALIDA_ADELANTE (más que al asignar: el paquete
   espera en el almacén, no en la calle; el mismo número en
   js/motorizados.js). Devuelve el error o null. */
const DIAS_NUEVA_SALIDA_ADELANTE = 30;
function errorFechaSalida(fecha) {
  const hoy = hoyEnLima();
  const limite = sumarDias(hoy, DIAS_NUEVA_SALIDA_ADELANTE);
  if (!REGEX_FECHA.test(fecha || '') || Number.isNaN(Date.parse(fecha))) {
    return 'Elegí la fecha de la nueva salida.';
  }
  if (fecha < hoy || fecha > limite) {
    return `La fecha de la nueva salida tiene que estar entre el ${fechaDMY(hoy)} y el ${fechaDMY(limite)}.`;
  }
  return null;
}

/* ── PATCH /api/ordenes/:id/devolver {fechaReparto} — gestores ──
   Botón BLANCO de Pendiente devolución. Ya no pide foto: la saca el
   almacén al recibir el paquete (PATCH /:id/recibir).
   · Reprogramado / No entregado → la misma orden vuelve a "en-proceso",
     sin moto, con la fecha de la nueva salida, y queda "por_recibir".
   · Ausente → la original se deja tal cual (conserva el cobro) y se crea
     el reintento con la fecha de la nueva salida, "por_recibir" (el
     paquete pasa al reintento: la original queda "traspasada").
   · Cancelado, o una condición especial (Cambio / Recojo / Escoge talla)
     → no vuelve a salir: sin fecha, "por_recibir"; al recibirlo queda
     en almacén para Devolución Tienda.
   Si la orden no tiene moto (el paquete ya está en la oficina), pasa
   directo a "por_liberar" (o sin etapa, si no vuelve a salir).
   La condición de "sigue pendiente" va en el WHERE de cada UPDATE: dos
   a la vez → 409 y no se duplica nada. */
router.patch('/:id/devolver', requireRol(...GESTORES), soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });

    const r = await pool.request()
      .input('id', sql.BigInt, ordenId)
      .query(`SELECT * FROM ordenes WHERE id = @id`);
    const orden = r.recordset[0];
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });
    if (orden.estado === ESTADO_ANULADO) {
      return res.status(400).json({ error: 'Esta orden está anulada: primero cámbiala a otro estado.' });
    }

    const califica =
      ESTADOS_VUELVE_A_PROCESO.includes(orden.estado) ||
      (ESTADOS_UNA_SOLA_VEZ.includes(orden.estado) && !orden.devuelto) ||
      (CONDICIONES_ESPECIALES.includes(orden.condicion_especial) && !orden.devuelto);
    if (!califica) {
      return res.status(400).json({ error: 'Esta orden ya no está pendiente de devolución.' });
    }
    /* "No salió" (D-047): ya está en el almacén, no hay nada que traer */
    if (orden.no_salio) {
      return res.status(400).json({ error: 'Esta orden no salió a reparto: ya está en el almacén (se devuelve a la tienda desde "Devolución Tienda").' });
    }

    const vuelveASalir = orden.estado !== 'cancelado' && !CONDICIONES_ESPECIALES.includes(orden.condicion_especial);
    const fecha = typeof req.body.fechaReparto === 'string' ? req.body.fechaReparto.trim() : '';
    if (vuelveASalir) {
      const error = errorFechaSalida(fecha);
      if (error) return res.status(400).json({ error });
    }

    const conMoto = !!orden.id_motorizado;
    /* Con moto, el paquete lo tiene él: almacén lo espera. Sin moto ya
       está en la oficina: si vuelve a salir, espera que liberen la salida */
    const etapa = conMoto ? ETAPA_POR_RECIBIR : (vuelveASalir ? ETAPA_POR_LIBERAR : null);
    const ahora = ahoraEnLima();
    const opc = {
      idUsuario: req.usuario.id,
      tipo: etapa === ETAPA_POR_RECIBIR ? 'por_recibir' : null,
      nota: vuelveASalir ? `Nueva salida el ${fechaDMY(fecha)}` : 'Vuelve para devolverlo a la tienda',
    };

    const resultado = await enTransaccion(pool, async (tx) => {
      /* Pone la etapa en la orden que tiene el paquete */
      const marcarEtapa = (id) => new sql.Request(tx)
        .input('id', sql.BigInt, id)
        .input('etapa', sql.NVarChar(12), etapa)
        .input('moto', sql.Int, orden.id_motorizado)
        .input('ahora', sql.VarChar(19), ahora)
        .query(`UPDATE ordenes
                SET almacen_etapa = @etapa,
                    almacen_etapa_desde = CASE WHEN @etapa IS NULL THEN NULL ELSE CONVERT(datetime2(0), @ahora, 120) END,
                    id_motorizado_devuelve = CASE WHEN @etapa = '${ETAPA_POR_RECIBIR}' THEN @moto END
                WHERE id = @id`);

      if (!vuelveASalir) {
        const up = await new sql.Request(tx)
          .input('id', sql.BigInt, ordenId)
          .query(`UPDATE ordenes SET devuelto = devuelto + 1 WHERE id = @id AND devuelto = 0`);
        if (up.rowsAffected[0] === 0) return null;
        await marcarEtapa(ordenId);
        await sincronizarCustodia(tx, [ordenId], opc);
        return { almacen: true };
      }

      if (orden.estado === 'ausente') {
        /* Se cobró el viaje: la original se queda tal cual (con su cobro) */
        const up = await new sql.Request(tx)
          .input('id', sql.BigInt, ordenId)
          .query(`UPDATE ordenes SET devuelto = devuelto + 1 WHERE id = @id AND estado = 'ausente' AND devuelto = 0`);
        if (up.rowsAffected[0] === 0) return null;
        const c = await crearReintentoAusente(pool, tx, orden, { idMotorizado: null, fechaAsignacion: fecha });
        await marcarEtapa(c.id);
        await sincronizarCustodia(tx, [ordenId, c.id], opc);
        return { duplicada: true, nuevoId: c.id, nuevoCodigo: c.codigo };
      }

      /* Reprogramado / No entregado: la misma orden, sin moto */
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('fasig', sql.Date, fecha)
        .query(`
          UPDATE ordenes
          SET devuelto = devuelto + 1,
              estado = 'en-proceso',
              id_motorizado = NULL,
              fecha_asignacion = @fasig,
              asignada_en = NULL
          WHERE id = @id AND estado IN ('reprogramado', 'no-entregado')
        `);
      if (up.rowsAffected[0] === 0) return null;
      await marcarEtapa(ordenId);
      await sincronizarCustodia(tx, [ordenId], opc);
      return { duplicada: false };
    });
    if (!resultado) {
      return res.status(409).json({ error: 'Otro usuario ya cambió esta orden: se actualizó la lista.' });
    }
    res.json({ ok: true, etapa, fechaReparto: vuelveASalir ? fecha : null, ...resultado });
  } catch (err) {
    console.error('PATCH /ordenes/:id/devolver:', err.message);
    res.status(500).json({ error: 'Error al procesar la devolución' });
  }
});

/* ── PATCH /api/ordenes/:id/recibir — almacén ────────────────
   El paquete llegó físicamente al almacén ("Recibido"). La pantalla saca
   antes la foto de devolución y la manda a la cola recién cuando esto
   respondió bien (regla de fotos). Si vuelve a salir queda "por_liberar"
   (todavía no va a Asignación); si no (cancelado, condición especial),
   queda en almacén sin etapa, para Devolución Tienda. */
router.patch('/:id/recibir', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });

    const resultado = await enTransaccion(pool, async (tx) => {
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('ahora', sql.VarChar(19), ahoraEnLima())
        .query(`
          UPDATE ordenes
          SET almacen_etapa = CASE WHEN estado = 'en-proceso' THEN '${ETAPA_POR_LIBERAR}' END,
              almacen_etapa_desde = CASE WHEN estado = 'en-proceso' THEN CONVERT(datetime2(0), @ahora, 120) END,
              id_motorizado_devuelve = NULL
          WHERE id = @id AND almacen_etapa = '${ETAPA_POR_RECIBIR}'
        `);
      if (up.rowsAffected[0] === 0) return null;
      await sincronizarCustodia(tx, [ordenId], { idUsuario: req.usuario.id, tipo: 'recepcion' });
      const e = await new sql.Request(tx).input('id', sql.BigInt, ordenId)
        .query(`SELECT codigo, almacen_etapa FROM ordenes WHERE id = @id`);
      return e.recordset[0];
    });
    if (!resultado) {
      return res.status(409).json({ error: 'Esta orden ya no está pendiente de recepción: se actualizó la lista.' });
    }
    res.json({ ok: true, codigo: resultado.codigo, etapa: resultado.almacen_etapa });
  } catch (err) {
    console.error('PATCH /ordenes/:id/recibir:', err.message);
    res.status(500).json({ error: 'Error al registrar la recepción' });
  }
});

/* Libera la salida de las órdenes `ids` que estén "por_liberar" y cuya
   salida ya llegó (fecha de reparto hoy o antes, hora de Lima), en una
   transacción; devuelve cuántas liberó. Recién ahí van a Asignación.
   Una salida de un día que todavía no llegó no se libera: si no, la
   orden aparecería en Asignación antes de tiempo. */
async function liberarSalidas(pool, ids, idUsuario) {
  if (!ids.length) return 0;
  const hoy = hoyEnLima();
  return enTransaccion(pool, async (tx) => {
    const lista = ids.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    let liberadas = [];
    for (let i = 0; i < lista.length; i += 500) {
      const tanda = lista.slice(i, i + 500);
      const up = await new sql.Request(tx).input('hoy', sql.Date, hoy).query(`
        DECLARE @lib TABLE (id BIGINT);
        UPDATE ordenes SET almacen_etapa = NULL, almacen_etapa_desde = NULL
        OUTPUT inserted.id INTO @lib
        WHERE id IN (${tanda.join(',')}) AND almacen_etapa = '${ETAPA_POR_LIBERAR}' AND fecha_reparto <= @hoy;
        SELECT id FROM @lib;`);
      liberadas = liberadas.concat(up.recordset.map((x) => Number(x.id)));
    }
    if (liberadas.length) await sincronizarCustodia(tx, liberadas, { idUsuario, tipo: 'liberacion' });
    return liberadas.length;
  });
}

/* ── PATCH /api/ordenes/:id/liberar — almacén ────────────────── */
router.patch('/:id/liberar', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return res.status(400).json({ error: 'Orden no válida' });
    const pool = await getPool();
    const n = await liberarSalidas(pool, [req.params.id], req.usuario.id);
    if (!n) {
      /* ¿No se liberó porque su salida todavía no llegó? */
      const r = await pool.request().input('id', sql.BigInt, req.params.id)
        .query(`SELECT almacen_etapa, CONVERT(varchar(10), fecha_reparto, 23) AS f FROM ordenes WHERE id = @id`);
      const o = r.recordset[0];
      if (o && o.almacen_etapa === ETAPA_POR_LIBERAR && o.f > hoyEnLima()) {
        return res.status(400).json({ error: `Sale el ${fechaDMY(o.f)}: se libera ese día.`, saleEl: o.f });
      }
      return res.status(409).json({ error: 'Esta orden ya no está esperando que liberen su salida: se actualizó la lista.' });
    }
    res.json({ ok: true, liberadas: n });
  } catch (err) {
    console.error('PATCH /ordenes/:id/liberar:', err.message);
    res.status(500).json({ error: 'Error al liberar la salida' });
  }
});

/* ── POST /api/ordenes/liberar-dia {fecha} — almacén ─────────
   "Liberar todas las del día": las YA recibidas ("por_liberar") cuya
   salida es ese día. Las que todavía no volvieron no se tocan. */
router.post('/liberar-dia', requireRol(...ROLES_ALMACEN), async (req, res) => {
  try {
    const fecha = typeof req.body.fecha === 'string' ? req.body.fecha.trim() : '';
    if (!REGEX_FECHA.test(fecha)) return res.status(400).json({ error: 'Fecha no válida' });
    if (fecha > hoyEnLima()) {
      return res.status(400).json({ error: `Las salidas del ${fechaDMY(fecha)} se liberan ese día.` });
    }
    const pool = await getPool();
    const r = await pool.request().input('f', sql.Date, fecha)
      .query(`SELECT id FROM ordenes WHERE almacen_etapa = '${ETAPA_POR_LIBERAR}' AND fecha_reparto = @f AND estado <> '${ESTADO_ANULADO}'`);
    const n = await liberarSalidas(pool, r.recordset.map((x) => x.id), req.usuario.id);
    res.json({ ok: true, liberadas: n });
  } catch (err) {
    console.error('POST /ordenes/liberar-dia:', err.message);
    res.status(500).json({ error: 'Error al liberar las salidas del día' });
  }
});

/* ── PATCH /api/ordenes/:id/fecha-salida {fecha} — almacén ─────────
   Almacén → "Salidas por fecha" → "Cambiar fecha de salida" (11/12): la
   tienda habló con el cliente y acordaron otro día. Solo una orden En
   proceso que espera su salida (por recibir o por liberar), también si
   su día ya pasó. La nueva fecha, entre hoy y hoy + 30 (errorFechaSalida,
   como el "Devuelto"). Sigue sin poder liberarse antes de ese día. La
   plata no cambia: una En proceso no suma en la Caja. El libro guarda
   quién, cuándo y las dos fechas (tipo 'correccion', con nota). */
router.patch('/:id/fecha-salida', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });
    const fecha = typeof req.body.fecha === 'string' ? req.body.fecha.trim() : '';
    const error = errorFechaSalida(fecha);
    if (error) return res.status(400).json({ error });
    const pool = await getPool();
    const resultado = await enTransaccion(pool, async (tx) => {
      const r = await new sql.Request(tx).input('id', sql.BigInt, ordenId).query(`
        SELECT codigo, estado, almacen_etapa, CONVERT(varchar(10), fecha_reparto, 23) AS f FROM ordenes WHERE id = @id`);
      const o = r.recordset[0];
      if (!o || o.estado !== 'en-proceso' || ![ETAPA_POR_RECIBIR, ETAPA_POR_LIBERAR].includes(o.almacen_etapa)) return null;
      if (o.f === fecha) return { ...o, sinCambios: true };
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('fasig', sql.Date, fecha)
        .query(`UPDATE ordenes SET fecha_asignacion = @fasig
                WHERE id = @id AND estado = 'en-proceso'
                  AND almacen_etapa IN ('${ETAPA_POR_RECIBIR}', '${ETAPA_POR_LIBERAR}')`);
      if (up.rowsAffected[0] === 0) return null;
      await sincronizarCustodia(tx, [ordenId], {
        idUsuario: req.usuario.id, tipo: 'correccion',
        nota: `Cambio de fecha de salida: ${o.f ? fechaDMY(o.f) : '—'} → ${fechaDMY(fecha)}`,
      });
      return o;
    });
    if (!resultado) {
      return res.status(409).json({ error: 'Esta orden ya no está esperando su salida en el almacén: se actualizó la lista.' });
    }
    res.json({ ok: true, codigo: resultado.codigo, fechaAntes: resultado.f, fecha, sinCambios: !!resultado.sinCambios });
  } catch (err) {
    console.error('PATCH /ordenes/:id/fecha-salida:', err.message);
    res.status(500).json({ error: 'Error al cambiar la fecha de salida' });
  }
});

/* ── PATCH /api/ordenes/:id/origen {origen} — almacén ──────────────
   Almacén → "En almacén" → "Cambiar origen" (14/12): el paquete se
   recogió en otro lado del que se cargó. Es el MISMO dato de la orden
   (ordenes.id_origen, el que se ve en Todos los pedidos y en Actualizar
   orden). Solo un paquete que está en el almacén (custodia 'almacen'),
   que es donde está el botón; un gestor puede cambiarlo además desde
   Actualizar orden. Solo informativo: no toca la plata. El libro guarda
   quién, cuándo y de cuál a cuál (tipo 'correccion', con nota). */
router.patch('/:id/origen', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });
    const origen = origenPedido(req.body.origen);
    if (!origen) return res.status(400).json({ error: `Origen no válido: elegí ${ORIGENES.join(', ')}.` });
    const pool = await getPool();
    const resultado = await enTransaccion(pool, async (tx) => {
      const r = await new sql.Request(tx).input('id', sql.BigInt, ordenId).input('nombre', sql.NVarChar(40), origen).query(`
        SELECT o.codigo, o.custodia, o.id_origen, oa.nombre AS antes,
               (SELECT id FROM origenes WHERE nombre = @nombre AND activo = 1) AS id_nuevo
        FROM ordenes o LEFT JOIN origenes oa ON oa.id = o.id_origen
        WHERE o.id = @id`);
      const o = r.recordset[0];
      if (!o || o.custodia !== 'almacen') return null;
      if (!o.id_nuevo) throw Object.assign(new Error('sin origen'), { faltaOrigen: true });
      if (o.id_origen === o.id_nuevo) return { ...o, sinCambios: true };
      /* Si otro lo cambió a la vez (id_origen distinto del leído) → 409 */
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId).input('nuevo', sql.Int, o.id_nuevo).input('antes', sql.Int, o.id_origen)
        .query(`UPDATE ordenes SET id_origen = @nuevo
                WHERE id = @id AND id_origen = @antes AND custodia = 'almacen'`);
      if (up.rowsAffected[0] === 0) return null;
      await sincronizarCustodia(tx, [ordenId], {
        idUsuario: req.usuario.id, tipo: 'correccion',
        nota: `Cambio de origen: ${o.antes || '—'} → ${origen}`,
      });
      return o;
    });
    if (!resultado) {
      return res.status(409).json({ error: 'Este paquete ya no está en el almacén o alguien cambió su origen: se actualizó la lista.' });
    }
    res.json({ ok: true, codigo: resultado.codigo, origenAntes: resultado.antes, origen, sinCambios: !!resultado.sinCambios });
  } catch (err) {
    if (err.faltaOrigen) return res.status(400).json({ error: 'Ese origen no está activo en la base.' });
    console.error('PATCH /ordenes/:id/origen:', err.message);
    res.status(500).json({ error: 'Error al cambiar el origen' });
  }
});

/* ── PATCH /api/ordenes/:id/reprogramar-salida {fecha} — almacén ──────
   Almacén → "Para la tienda" → "Reprogramar salida" (14/12): una orden
   CANCELADA que esperaba volver a la tienda, pero el cliente quiso
   reprogramar. Vuelve a En proceso, sin moto, con la fecha elegida (hoy
   a hoy + 30, errorFechaSalida) y ya recibida: "por_liberar" ese día
   (sale en "Salidas por fecha", se libera ese día y recién ahí va a
   Asignación). Solo cancelado SIN condición especial (esas vuelven a la
   tienda siempre), en el almacén, sin etapa y sin devolver a la tienda.
   "No salió" (no_salio) se conserva: lo apaga la asignación de un moto
   real, como siempre. La plata no cambia: ni cancelado ni en proceso
   suman en la Caja. El libro guarda quién, cuándo y la fecha. */
router.patch('/:id/reprogramar-salida', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });
    const fecha = typeof req.body.fecha === 'string' ? req.body.fecha.trim() : '';
    const error = errorFechaSalida(fecha);
    if (error) return res.status(400).json({ error });
    const pool = await getPool();
    const avisoAntes = await tipoAvisoDeOrden(pool, ordenId);
    const condicion = `estado = 'cancelado' AND condicion_especial IS NULL AND ISNULL(devuelto_tienda, 0) = 0
                       AND custodia = 'almacen' AND almacen_etapa IS NULL`;
    const resultado = await enTransaccion(pool, async (tx) => {
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('fasig', sql.Date, fecha)
        .input('ahora', sql.VarChar(19), ahoraEnLima())
        .query(`
          UPDATE ordenes
          SET estado = 'en-proceso', id_motorizado = NULL, asignada_en = NULL, fecha_asignacion = @fasig,
              almacen_etapa = '${ETAPA_POR_LIBERAR}', almacen_etapa_desde = CONVERT(datetime2(0), @ahora, 120),
              id_motorizado_devuelve = NULL
          WHERE id = @id AND ${condicion}`);
      if (up.rowsAffected[0] === 0) return null;
      await sincronizarCustodia(tx, [ordenId], {
        idUsuario: req.usuario.id, tipo: 'correccion',
        nota: `Reprogramada (estaba cancelada): sale el ${fechaDMY(fecha)}`,
      });
      const e = await new sql.Request(tx).input('id', sql.BigInt, ordenId)
        .query(`SELECT codigo, no_salio FROM ordenes WHERE id = @id`);
      return e.recordset[0];
    });
    if (!resultado) {
      return res.status(409).json({ error: 'Esta orden ya no está cancelada esperando volver a la tienda: se actualizó la lista.' });
    }
    await registrarAvisoSiNace(pool, ordenId, avisoAntes);
    res.json({ ok: true, codigo: resultado.codigo, fecha, noSalio: !!resultado.no_salio });
  } catch (err) {
    console.error('PATCH /ordenes/:id/reprogramar-salida:', err.message);
    res.status(500).json({ error: 'Error al reprogramar la salida' });
  }
});

/* ── "Devolver a tienda" desde Almacén → Salidas por fecha (D-047) ──
   Una orden ya recibida que esperaba su salida ("por_liberar") no vuelve
   a salir (ej. la tienda habló con el cliente y desistió): queda
   CANCELADA y pasa a "Para la tienda" (el libro guarda quién y cuándo,
   tipo 'para_tienda'). La plata, al devolverla a la tienda:
   · cobra  · salió alguna vez con un moto y ese viaje no se cobró
              (reprogramada / no entregada: devuelto > 0): al pasar a
              "devolucion" cobra el delivery una vez y le paga el viaje al
              moto que la llevó (motoConocidoDeOrden).
   · no_salio · ya era "ALMACÉN · No salió": 0.
   · ausente  · reintento de un ausente que no volvió a salir: el viaje ya
              se cobró en la original → se marca "no salió": 0.
   Sin salida previa ni reintento (no debería pasar) → "no salió": 0. */
async function casoParaTienda(runner, id) {
  const r = await new sql.Request(runner).input('id', sql.BigInt, id).query(`
    SELECT codigo, estado, almacen_etapa, no_salio, devuelto, reprogramado_de,
           delivery_total, pago_moto_total, pago_velox, metodo_pago, medio_pago
    FROM ordenes WHERE id = @id`);
  const o = r.recordset[0];
  if (!o) return null;
  const cobra = !o.no_salio && o.devuelto > 0;
  const motivo = cobra ? 'cobra' : (o.no_salio ? 'no_salio' : (o.reprogramado_de ? 'ausente' : 'no_salio'));
  const moto = cobra ? await motoConocidoDeOrden(runner, id) : null;
  const c = cobra ? calcularOrdenCaja({ ...o, estado: 'devolucion', id_motorizado: moto ? moto.id : null }) : null;
  return { orden: o, cobra, motivo, moto, delivery: c ? aSoles(c.delivery) : 0, pagoMoto: c ? aSoles(c.pago_moto) : 0 };
}
const errorNoEsperaSalida = 'Esta orden ya no está esperando su salida en el almacén: se actualizó la lista.';

/* GET: qué va a pasar con la plata, para la ventana de confirmación.
   El almacenero no ve montos (solo si cobra y a qué moto se le paga). */
router.get('/:id/para-tienda', requireRol(...ROLES_ALMACEN), async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return res.status(400).json({ error: 'Orden no válida' });
    const caso = await casoParaTienda(await getPool(), req.params.id);
    if (!caso) return res.status(404).json({ error: 'Orden no encontrada' });
    if (caso.orden.almacen_etapa !== ETAPA_POR_LIBERAR) return res.status(409).json({ error: errorNoEsperaSalida });
    const verPlata = GESTORES.includes(req.usuario.rol);
    res.json({
      codigo: caso.orden.codigo, cobra: caso.cobra, motivo: caso.motivo, moto: caso.moto ? caso.moto.nombre : null,
      ...(verPlata ? { cobro_delivery: caso.delivery, pago_viaje: caso.pagoMoto } : {}),
    });
  } catch (err) {
    console.error('GET /ordenes/:id/para-tienda:', err.message);
    res.status(500).json({ error: 'Error al leer la orden' });
  }
});

router.patch('/:id/para-tienda', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });
    const pool = await getPool();
    const avisoAntes = await tipoAvisoDeOrden(pool, ordenId);
    const resultado = await enTransaccion(pool, async (tx) => {
      const caso = await casoParaTienda(tx, ordenId);
      if (!caso || caso.orden.almacen_etapa !== ETAPA_POR_LIBERAR || caso.orden.estado !== 'en-proceso') return null;
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('noSalio', sql.Bit, caso.cobra ? 0 : 1)
        .query(`
          UPDATE ordenes
          SET estado = 'cancelado', id_motorizado = NULL, asignada_en = NULL, no_salio = @noSalio,
              almacen_etapa = NULL, almacen_etapa_desde = NULL, id_motorizado_devuelve = NULL
          WHERE id = @id AND almacen_etapa = '${ETAPA_POR_LIBERAR}' AND estado = 'en-proceso'`);
      if (up.rowsAffected[0] === 0) return null;
      await sincronizarCustodia(tx, [ordenId], {
        idUsuario: req.usuario.id, tipo: 'para_tienda',
        nota: caso.cobra ? 'Para la tienda (cancelada): cobra el viaje que hizo'
            : caso.motivo === 'ausente' ? 'Para la tienda (cancelada): el viaje ya se cobró en el ausente'
            : 'Para la tienda (cancelada): no salió, no cobra',
      });
      return caso;
    });
    if (!resultado) return res.status(409).json({ error: errorNoEsperaSalida });
    await registrarAvisoSiNace(pool, ordenId, avisoAntes);
    res.json({ ok: true, codigo: resultado.orden.codigo, cobra: resultado.cobra, motivo: resultado.motivo });
  } catch (err) {
    console.error('PATCH /ordenes/:id/para-tienda:', err.message);
    res.status(500).json({ error: 'Error al pasar la orden a "Para la tienda"' });
  }
});

/* ── PATCH /api/ordenes/:id/devolver-tienda — gestores y almacenero ──
   Cierra el ciclo de Cancelado/condición especial: el producto que
   estaba "en almacén" ya se le devolvió físicamente a la tienda.
   Estado final 'devolucion' (la Caja Tienda le cobra el delivery),
   salvo que ya fuera entregado / ausente: esos ya se cobran como tales
   (ej. un cambio entregado que trae de vuelta el producto viejo) y
   pasarlos a 'devolucion' le quitaría lo retenido de la entrega.
   Si el almacén todavía no lo recibió ("por_recibir"), no se puede. */
router.patch('/:id/devolver-tienda', requireRol(...ROLES_ALMACEN), soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const ordenId = req.params.id;

    const r = await pool.request()
      .input('id', sql.BigInt, ordenId)
      .query(`SELECT estado, condicion_especial, devuelto, devuelto_tienda, id_tienda, almacen_etapa, id_motorizado, no_salio,
                     CONVERT(varchar, fecha_reparto, 23) AS fecha_reparto
              FROM ordenes WHERE id = @id`);
    const orden = r.recordset[0];
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });

    const enAlmacen = orden.estado !== ESTADO_ANULADO &&
      (orden.estado === 'cancelado' || CONDICIONES_ESPECIALES.includes(orden.condicion_especial)) &&
      /* Una cancelada que no salió ya está en el almacén sin haber "vuelto" */
      (orden.devuelto || (orden.no_salio && orden.estado === 'cancelado')) && !orden.devuelto_tienda;

    if (!enAlmacen) {
      return res.status(400).json({ error: 'Esta orden no está pendiente de devolver a la tienda.' });
    }
    if (orden.almacen_etapa === ETAPA_POR_RECIBIR) {
      return res.status(400).json({ error: 'El almacén todavía no recibió este paquete: primero tiene que marcarlo "Recibido".' });
    }

    /* Pasar a 'devolucion' suma el delivery en la Caja de su día: si
       ese día ya está pagado para la tienda, cambiaría lo ya liquidado.
       El día del motorizado NO se revisa a propósito: la devolución suele
       llegar días después de liquidarlo y bloquearla la dejaría trabada
       (la Caja no tiene "desmarcar"). Lo pagado no cambia, el día queda
       "Difiere de lo pagado" y ese viaje se resuelve a mano (D-012). */
    /* Una que no salió (D-047) queda cancelada: no cobra delivery ni paga moto */
    const pasaADevolucion = !sumaEnCajaTienda(orden.estado) && !orden.no_salio;
    if (pasaADevolucion) {
      const tienda = await tiendaConDiaPagado(pool, orden.id_tienda, orden.fecha_reparto);
      if (tienda) {
        return res.status(400).json({
          diaPagado: true,
          error: `El ${fechaDMY(orden.fecha_reparto)} ya está marcado como pagado en la Caja de la tienda ${tienda}: ` +
                 'devolver esta orden sumaría su delivery a un día ya liquidado.'
        });
      }
    }

    /* Pasa a "devolucion" (cobrable) sin moto: vuelve el que trajo el
       paquete, así cobra su viaje (ver motoConocidoDeOrden). Si no se
       conoce ninguno (nunca salió), queda como antes, sin moto. */
    const motoVuelve = (pasaADevolucion && !orden.id_motorizado) ? await motoConocidoDeOrden(pool, ordenId) : null;

    /* Sale del almacén: en la misma transacción que el cambio */
    await enTransaccion(pool, async (tx) => {
      await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('estado', sql.NVarChar(20), pasaADevolucion ? 'devolucion' : orden.estado)
        .input('moto', sql.Int, motoVuelve ? motoVuelve.id : null)
        .query(`UPDATE ordenes SET devuelto_tienda = 1, estado = @estado,
                       id_motorizado = COALESCE(id_motorizado, @moto)
                WHERE id = @id`);
      await sincronizarCustodia(tx, [ordenId], { idUsuario: req.usuario.id });
    });

    res.json({ ok: true, motoAsignado: motoVuelve ? motoVuelve.nombre : null });
  } catch (err) {
    console.error('PATCH /ordenes/:id/devolver-tienda:', err.message);
    res.status(500).json({ error: 'Error al procesar la devolución a la tienda' });
  }
});

/* ── PATCH /api/ordenes/:id/sin-ingreso — gestores ───────────
   Botón AMARILLO de Pendiente devolución: la oficina aprueba que el
   paquete NO entre al almacén y se quede con el motorizado para el
   próximo intento. Sale de Pendiente devolución (devuelto + 1), sin foto:
   · Reprogramado / No entregado → vuelve a en-proceso con el MISMO moto.
   · Ausente → el reintento nace ya asignado a ese moto (la original queda
     con su cobro, como siempre).
   Fecha de la nueva salida: fechaSalidaSiguiente (la de reparto + 1,
   nunca antes de hoy); la calcula el servidor, no la pantalla. Solo esos
   tres estados: un cancelado o una condición especial tiene que volver a
   la tienda. En el libro queda un movimiento "sin_ingreso" con quién y
   cuándo. No toca la plata: ni reprogramado / no entregado ni en-proceso
   suman en la Caja, y el ausente original no cambia. */
const ESTADOS_SIN_INGRESO = ['reprogramado', 'no-entregado', 'ausente'];

router.patch('/:id/sin-ingreso', requireRol(...GESTORES), soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    const ordenId = req.params.id;
    if (!/^\d+$/.test(String(ordenId))) return res.status(400).json({ error: 'Orden no válida' });

    const r = await pool.request()
      .input('id', sql.BigInt, ordenId)
      .query(`SELECT o.*, CONVERT(varchar(10), o.fecha_reparto, 23) AS fecha_reparto_txt,
                     m.nombre AS moto_nombre, m.activo AS moto_activo
              FROM ordenes o LEFT JOIN motorizados m ON m.id = o.id_motorizado
              WHERE o.id = @id`);
    const orden = r.recordset[0];
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });

    const enPendiente = ESTADOS_VUELVE_A_PROCESO.includes(orden.estado) ||
      (orden.estado === 'ausente' && !orden.devuelto);
    if (!ESTADOS_SIN_INGRESO.includes(orden.estado) || !enPendiente) {
      return res.status(400).json({ error: 'Esta orden ya no está pendiente de devolución.' });
    }
    if (CONDICIONES_ESPECIALES.includes(orden.condicion_especial)) {
      return res.status(400).json({ error: 'Una orden con condición especial tiene que volver a la tienda: confirmala con "Devuelto".' });
    }
    if (!orden.id_motorizado) {
      return res.status(400).json({ error: 'Esta orden no tiene motorizado: no hay a quién dejarle el paquete.' });
    }
    if (!orden.moto_activo) {
      return res.status(400).json({ error: `${orden.moto_nombre} está inactivo: confirmá la devolución con "Devuelto".` });
    }

    const { fecha, ajustada } = fechaSalidaSiguiente(orden.fecha_reparto_txt);
    const opc = { idUsuario: req.usuario.id, tipo: 'sin_ingreso', motivo: 'sin_ingreso',
                  nota: `Sale el ${fechaDMY(fecha)} con el mismo moto` };
    const resultado = await enTransaccion(pool, async (tx) => {
      if (orden.estado === 'ausente') {
        const up = await new sql.Request(tx)
          .input('id', sql.BigInt, ordenId)
          .input('moto', sql.Int, orden.id_motorizado)
          .query(`UPDATE ordenes SET devuelto = devuelto + 1
                  WHERE id = @id AND estado = 'ausente' AND devuelto = 0 AND id_motorizado = @moto`);
        if (up.rowsAffected[0] === 0) return null;
        const c = await crearReintentoAusente(pool, tx, orden, { idMotorizado: orden.id_motorizado, fechaAsignacion: fecha });
        await sincronizarCustodia(tx, [ordenId, c.id], opc);
        return { codigo: c.codigo, nuevoId: c.id };
      }
      const up = await new sql.Request(tx)
        .input('id', sql.BigInt, ordenId)
        .input('moto', sql.Int, orden.id_motorizado)
        .input('fasig', sql.Date, fecha)
        .input('ahora', sql.VarChar(19), ahoraEnLima())
        .query(`
          UPDATE ordenes
          SET devuelto = devuelto + 1,
              estado = 'en-proceso',
              fecha_asignacion = @fasig,
              asignada_en = CONVERT(datetime2(0), @ahora, 120)
          WHERE id = @id AND estado IN ('reprogramado', 'no-entregado') AND id_motorizado = @moto
        `);
      if (up.rowsAffected[0] === 0) return null;
      await sincronizarCustodia(tx, [ordenId], opc);
      return { codigo: orden.codigo };
    });
    if (!resultado) {
      return res.status(409).json({ error: 'Otro usuario ya cambió esta orden: se actualizó la lista.' });
    }
    res.json({ ok: true, motorizado: orden.moto_nombre, fechaReparto: fecha, fechaRepartoAnterior: orden.fecha_reparto_txt,
               ajustada, ...resultado });
  } catch (err) {
    console.error('PATCH /ordenes/:id/sin-ingreso:', err.message);
    res.status(500).json({ error: 'Error al aprobar el pedido sin ingreso' });
  }
});

/* ── POST /api/ordenes/:id/evidencia/presigned ────────────────
   Gestores, o el motorizado dueño de la orden. Devuelve una URL
   firmada para que el celular suba la foto DIRECTO a Cloudflare
   R2 (el servidor nunca recibe el archivo — ver server/r2.js). */
router.post('/:id/evidencia/presigned', async (req, res) => {
  try {
    const pool = await getPool();
    if (!(await puedeSubirFoto(req.usuario, req.params.id, req.body.tipo, pool, req.body.idSubida))) {
      return res.status(403).json({ error: 'No puedes subir evidencia para esta orden' });
    }

    if (!r2Habilitado()) {
      return res.status(503).json({
        error: 'El módulo de evidencia fotográfica todavía no está configurado. Contacta al administrador.'
      });
    }

    const { contentType, tipo } = req.body;
    const idSubida = leerIdSubida(req.body.idSubida);
    if (idSubida === false) return res.status(400).json({ error: 'Identificador de subida no válido' });
    if (tipo !== undefined && !TIPOS_FOTO.includes(tipo)) {
      return res.status(400).json({ error: 'Tipo de foto no válido' });
    }

    /* Un reintento de una foto que ya quedó registrada no se frena
       por el tope: la cola la va a dar por subida al registrarla */
    if (!(await buscarPorIdSubida(pool, idSubida))) {
      const rechazo = await rechazoPorTipoFoto(pool, req.usuario, req.params.id, tipo);
      if (rechazo) return res.status(rechazo.status).json({ error: rechazo.error });
    }

    const carpeta = CARPETA_POR_TIPO[tipo] || 'evidencias';
    const { uploadUrl, publicUrl } = await generarUrlSubidaEvidencia(req.params.id, contentType, carpeta, idSubida);

    res.json({ uploadUrl, publicUrl });
  } catch (err) {
    console.error('POST /ordenes/:id/evidencia/presigned:', err.message);
    res.status(400).json({ error: err.message || 'Error al generar la URL de subida' });
  }
});

/* ── PATCH /api/ordenes/:id/medio-pago ─────────────────────────
   Gestores, o el motorizado dueño de la orden.
   "pago-tienda" y "pago-empresa" (en pantalla: "Pago Velox")
   requieren evidencia, pero ya NO se exige en este momento: el
   motorizado puede guardar sin señal y la foto entra después por
   la cola del celular (POST /:id/foto/...). Mientras no llegue, la
   orden figura con evidencia_pendiente = 1 (ver SELECT_ORDEN).
   evidenciaUrl se sigue aceptando por compatibilidad. */
router.patch('/:id/medio-pago', soloAdminSiAnulada, async (req, res) => {
  try {
    const pool = await getPool();
    if (!(await puedeTocarOrden(req.usuario, req.params.id, pool))) {
      return res.status(403).json({ error: 'No puedes modificar esta orden' });
    }

    const { medioPago, evidenciaUrl } = req.body;
    const ordenId = req.params.id;

    if (medioPago && !MEDIOS_PAGO.includes(medioPago)) {
      return res.status(400).json({ error: 'Medio de pago no válido' });
    }

    /* La URL tiene que ser de nuestro bucket y de esta orden */
    if (evidenciaUrl && !esUrlDeOrden(evidenciaUrl, ordenId)) {
      return res.status(400).json({ error: 'URL de evidencia no válida' });
    }

    const avisoAntes = await tipoAvisoDeOrden(pool, ordenId);
    const ifVersion = bufferDeVersion(req.body.ifVersion);
    const request = pool.request()
      .input('id',    sql.BigInt,   ordenId)
      .input('medio', sql.NVarChar, medioPago || null);
    let whereVersion = '';
    if (ifVersion) { request.input('ifVersion', sql.VarBinary(8), ifVersion); whereVersion = ' AND row_version = @ifVersion'; }

    const result = await request.query(`UPDATE ordenes SET medio_pago = @medio WHERE id = @id${whereVersion}`);
    if (ifVersion && result.rowsAffected[0] === 0) {
      const fresca = await conflictoDeVersion(pool, ordenId);
      if (!fresca) return res.status(404).json({ error: 'Orden no encontrada' });
      return res.status(409).json({ error: 'Esta orden fue modificada por otro usuario mientras la editabas.', orden: fresca });
    }

    if (evidenciaUrl) {
      await pool.request()
        .input('id_orden', sql.BigInt,   ordenId)
        .input('url',      sql.NVarChar, evidenciaUrl)
        .query(`INSERT INTO ordenes_fotos (id_orden, tipo, url) VALUES (@id_orden, 'evidencia_medio_pago', @url)`);
    }
    /* Entregada que pasó a Pago tienda: aviso para los gestores */
    await registrarAvisoSiNace(pool, ordenId, avisoAntes);

    res.json({ ok: true, version: await versionActualHex(pool, ordenId) });
  } catch (err) {
    console.error('PATCH /ordenes/:id/medio-pago:', err.message);
    res.status(500).json({ error: 'Error al guardar el medio de pago' });
  }
});

/* ════════════════════════════════════════════════════════════
   FOTOS DE LA ORDEN (foto del producto, evidencia del medio de pago
   y fotos de devolución)
   Todas las clases de foto usan estas rutas; se distinguen por "tipo"
   ('foto_producto' por defecto, ver TIPOS_FOTO).
   Dos caminos, según si R2 está configurado:
   · R2 activo → el navegador pide una URL firmada (la ruta
     /evidencia/presigned de arriba), sube la foto DIRECTO a R2 y
     después registra la URL con POST /:id/foto/registrar. El
     servidor nunca toca el archivo (ver DECISIONES.md D-003).
   · R2 sin configurar (MODO PRUEBA) → el navegador manda los bytes
     a POST /:id/foto/local, que los guarda en disco y los sirve por
     GET /:id/foto/:fotoId, siempre validando sesión.

   Reintentos sin duplicar: la cola del celular manda un idSubida
   (UUID) por foto. Si llega una foto con un idSubida que ya está
   registrado, se responde 200 con la foto existente en vez de
   insertar otra (la primera vez es 201).
════════════════════════════════════════════════════════════ */

/* Lee y valida tipo + idSubida; si algo vino mal responde 400 y
   devuelve null */
function leerDatosFoto(req, res, origen) {
  const tipo = origen.tipo || TIPO_FOTO_PRODUCTO;
  if (!TIPOS_FOTO.includes(tipo)) {
    res.status(400).json({ error: 'Tipo de foto no válido' });
    return null;
  }
  const idSubida = leerIdSubida(origen.idSubida);
  if (idSubida === false) {
    res.status(400).json({ error: 'Identificador de subida no válido' });
    return null;
  }
  return { tipo, idSubida };
}

/* puedeTocarOrden deja pasar a los gestores sin mirar si la orden
   existe; sin esto, una foto de una orden borrada fallaba con 500 (por
   la FK) y la cola del celular la reintentaba para siempre */
async function ordenExiste(pool, ordenId) {
  const r = await pool.request()
    .input('id', sql.BigInt, ordenId)
    .query('SELECT TOP 1 1 AS x FROM ordenes WHERE id = @id');
  return r.recordset.length > 0;
}

/* Foto ya registrada con este idSubida (o null) */
async function buscarPorIdSubida(pool, idSubida) {
  if (!idSubida) return null;
  const r = await pool.request()
    .input('id_subida', sql.UniqueIdentifier, idSubida)
    .query('SELECT id, CAST(id_orden AS INT) AS id_orden, tipo, url FROM ordenes_fotos WHERE id_subida = @id_subida');
  return r.recordset[0] || null;
}

/* Un idSubida repetido solo vale si es la misma foto: misma orden y
   mismo tipo. Si no, es un error del cliente, no un reintento. */
function esMismaFoto(existente, ordenId, tipo) {
  return existente.id_orden === parseInt(ordenId, 10) && existente.tipo === tipo;
}

/* Reglas propias de algunos tipos de foto (además de puedeTocarOrden):
   · Devolución: solo las suben los gestores, y la de vuelta a la
     oficina tiene un tope de MAX_FOTOS_DEVOLUCION por orden.
   · Las del motorizado (entrega, cambio, intentos): tope de seguridad
     de MAX_FOTOS_MOTORIZADO_POR_TIPO por tipo y por orden.
   Devuelve { status, error } si la foto no va, o null. Se llama
   después de reconocer los reintentos (idSubida ya registrado), así
   un reintento de la última foto permitida no rebota contra el tope. */
async function rechazoPorTipoFoto(pool, usuario, ordenId, tipo) {
  let tope = null;
  let mensaje = '';
  if (TIPOS_FOTO_DEVOLUCION.includes(tipo)) {
    if (!ROLES_ALMACEN.includes(usuario.rol)) {
      return { status: 403, error: 'Solo un administrador, operador o almacenero puede subir fotos de devolución' };
    }
    if (tipo !== TIPO_FOTO_DEVOLUCION) return null;
    tope = MAX_FOTOS_DEVOLUCION;
    mensaje = `Esta orden ya tiene ${MAX_FOTOS_DEVOLUCION} fotos de devolución`;
  } else if (TIPOS_FOTO_COMPROBANTE.includes(tipo)) {
    /* La tienda / el moto ya pasó por comprobantePropio (puedeSubirFoto) */
    if (!GESTORES.includes(usuario.rol) && usuario.rol !== 'tienda' && usuario.rol !== 'motorizado') {
      return { status: 403, error: 'Solo un administrador u operador puede subir comprobantes de pago' };
    }
    tope = MAX_FOTOS_COMPROBANTE_POR_TIPO;
    mensaje = `Esta orden ya tiene ${MAX_FOTOS_COMPROBANTE_POR_TIPO} comprobantes de este tipo`;
  } else if (TIPOS_FOTO_MOTORIZADO.includes(tipo)) {
    tope = MAX_FOTOS_MOTORIZADO_POR_TIPO;
    mensaje = `Esta orden ya tiene ${MAX_FOTOS_MOTORIZADO_POR_TIPO} fotos de este tipo`;
  } else {
    return null;
  }

  const r = await pool.request()
    .input('id',   sql.BigInt,   ordenId)
    .input('tipo', sql.NVarChar, tipo)
    .query(`SELECT COUNT(*) AS total FROM ordenes_fotos WHERE id_orden = @id AND tipo = @tipo`);
  if (r.recordset[0].total >= tope) return { status: 409, error: mensaje };
  return null;
}

/* Inserta la fila en ordenes_fotos y devuelve su id. Si otro
   reintento con el mismo idSubida ganó la carrera (índice único),
   devuelve el id de esa fila en vez de fallar. */
async function registrarFoto(pool, ordenId, tipo, url, idSubida) {
  try {
    const r = await pool.request()
      .input('id_orden',  sql.BigInt,           ordenId)
      .input('tipo',      sql.NVarChar,         tipo)
      .input('url',       sql.NVarChar,         url)
      .input('id_subida', sql.UniqueIdentifier, idSubida || null)
      .query(`INSERT INTO ordenes_fotos (id_orden, tipo, url, id_subida) VALUES (@id_orden, @tipo, @url, @id_subida);
              SELECT CAST(SCOPE_IDENTITY() AS INT) AS id;`);
    return { fotoId: r.recordset[0].id, nueva: true };
  } catch (err) {
    /* 2601 / 2627 = clave duplicada */
    if (idSubida && (err.number === 2601 || err.number === 2627)) {
      const existente = await buscarPorIdSubida(pool, idSubida);
      if (existente) return { fotoId: existente.id, nueva: false, existente };
    }
    throw err;
  }
}

/* ── POST /api/ordenes/:id/foto/registrar — URL ya subida a R2 ──
   Body: { url, tipo?, idSubida? } */
router.post('/:id/foto/registrar', async (req, res) => {
  try {
    const pool = await getPool();
    if (!(await puedeSubirFoto(req.usuario, req.params.id, req.body && req.body.tipo, pool, req.body && req.body.idSubida))) {
      return res.status(403).json({ error: 'No puedes agregar fotos a esta orden' });
    }

    if (!(await ordenExiste(pool, req.params.id))) {
      return res.status(404).json({ error: 'Orden no encontrada' });
    }

    const datos = leerDatosFoto(req, res, req.body);
    if (!datos) return;

    const { url } = req.body;
    if (!url || typeof url !== 'string' || url.length > 500 || !esUrlDeOrden(url, req.params.id)) {
      return res.status(400).json({ error: 'URL de foto no válida' });
    }

    const previa = await buscarPorIdSubida(pool, datos.idSubida);
    if (previa) {
      if (!esMismaFoto(previa, req.params.id, datos.tipo)) {
        return res.status(409).json({ error: 'Ese identificador de subida ya se usó para otra foto' });
      }
      return res.json({ ok: true, fotoId: previa.id, url: previa.url, repetida: true });
    }

    const rechazo = await rechazoPorTipoFoto(pool, req.usuario, req.params.id, datos.tipo);
    if (rechazo) return res.status(rechazo.status).json({ error: rechazo.error });

    const reg = await registrarFoto(pool, req.params.id, datos.tipo, url, datos.idSubida);
    if (!reg.nueva) {
      if (!esMismaFoto(reg.existente, req.params.id, datos.tipo)) {
        return res.status(409).json({ error: 'Ese identificador de subida ya se usó para otra foto' });
      }
      return res.json({ ok: true, fotoId: reg.fotoId, url: reg.existente.url, repetida: true });
    }
    res.status(201).json({ ok: true, fotoId: reg.fotoId, url });
  } catch (err) {
    console.error('POST /ordenes/:id/foto/registrar:', err.message);
    res.status(500).json({ error: 'Error al registrar la foto' });
  }
});

/* ── POST /api/ordenes/:id/foto/local — MODO PRUEBA ────────────
   Recibe el JPEG crudo (el navegador ya lo comprimió); tipo e
   idSubida van en la query (?tipo=...&idSubida=...) porque el body
   son los bytes. Solo aplica mientras R2 no esté configurado; si R2
   ya está activo se rechaza, para no terminar con fotos partidas
   entre los dos almacenamientos. */
router.post('/:id/foto/local',
  express.raw({ type: 'image/jpeg', limit: '6mb' }),
  async (req, res) => {
    try {
      const pool = await getPool();
      if (!(await puedeSubirFoto(req.usuario, req.params.id, req.query.tipo, pool, req.query.idSubida))) {
        return res.status(403).json({ error: 'No puedes agregar fotos a esta orden' });
      }
      if (r2Habilitado()) {
        return res.status(409).json({ error: 'R2 ya está configurado: la foto debe subirse a R2, no al disco local.' });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'No llegó ninguna imagen (se espera un JPEG).' });
      }

      if (!(await ordenExiste(pool, req.params.id))) {
        return res.status(404).json({ error: 'Orden no encontrada' });
      }

      const datos = leerDatosFoto(req, res, req.query);
      if (!datos) return;

      const ordenId = req.params.id;
      const urlLocal = (fotoId) => `/api/ordenes/${parseInt(ordenId, 10)}/foto/${fotoId}`;

      /* Reintento de una foto que ya llegó: si el archivo está en
         disco no se toca nada; si la fila quedó pero el archivo no
         (se cortó a mitad de camino), se completa con estos bytes */
      let reg;
      const previa = await buscarPorIdSubida(pool, datos.idSubida);
      if (previa) {
        reg = { fotoId: previa.id, nueva: false, existente: previa };
      } else {
        const rechazo = await rechazoPorTipoFoto(pool, req.usuario, ordenId, datos.tipo);
        if (rechazo) return res.status(rechazo.status).json({ error: rechazo.error });

        /* Se inserta primero para tener el id, que forma parte del
           nombre del archivo en disco — así la ruta que lo sirve lo
           reconstruye sola, sin guardar el nombre en otra columna */
        reg = await registrarFoto(pool, ordenId, datos.tipo, '', datos.idSubida);
      }

      if (!reg.nueva) {
        if (!esMismaFoto(reg.existente, ordenId, datos.tipo)) {
          return res.status(409).json({ error: 'Ese identificador de subida ya se usó para otra foto' });
        }
        if (existeFoto(ordenId, reg.fotoId) && reg.existente.url) {
          return res.json({ ok: true, fotoId: reg.fotoId, url: reg.existente.url, modo: 'local', repetida: true });
        }
      }

      try {
        await guardarFoto(ordenId, reg.fotoId, req.body);
      } catch (errDisco) {
        /* Sin archivo no hay foto: la fila nueva se borra para no
           dejar una foto "fantasma" con la URL vacía */
        if (reg.nueva) {
          await pool.request()
            .input('id', sql.Int, reg.fotoId)
            .query('DELETE FROM ordenes_fotos WHERE id = @id');
        }
        throw errDisco;
      }

      await pool.request()
        .input('id',  sql.Int,      reg.fotoId)
        .input('url', sql.NVarChar, urlLocal(reg.fotoId))
        .query('UPDATE ordenes_fotos SET url = @url WHERE id = @id');

      res.status(reg.nueva ? 201 : 200).json({ ok: true, fotoId: reg.fotoId, url: urlLocal(reg.fotoId), modo: 'local' });
    } catch (err) {
      console.error('POST /ordenes/:id/foto/local:', err.message);
      res.status(500).json({ error: 'Error al guardar la foto' });
    }
  }
);

/* Permiso para VER una foto (distinto de puedeTocarOrden, que es
   para modificar la orden). Regla (25/11): si ves la orden, ves todas
   sus fotos, de cualquier tipo — el mismo alcance que filtroPorRol:
   · admin / operador / visor → todas
   · motorizado → las de sus órdenes (no anuladas)
   · tienda     → las de órdenes de SU tienda (no anuladas)
   El id sale de la sesión y el de la orden, de la BD: nada viene del
   cliente. "tipo" ya no cambia el permiso (queda por compatibilidad). */
async function puedeVerFotoOrden(usuario, ordenId, tipo, pool) {
  if (tipo && !fotoVisiblePara(usuario.rol, tipo)) return false;
  const request = pool.request().input('id', sql.BigInt, ordenId);
  const r = await request.query(
    `SELECT 1 AS ok FROM ordenes o WHERE o.id = @id ${filtroPorRol(usuario, request).sql}`);
  return r.recordset.length > 0;
}

/* ── GET /api/ordenes/:id/foto/:fotoId — sirve la foto local ────
   Con sesión: la foto no queda pública como sí lo estaría en R2.
   Quién puede verla: ver puedeVerFotoOrden. */
router.get('/:id/foto/:fotoId', async (req, res) => {
  try {
    const pool = await getPool();

    const ordenId = parseInt(req.params.id, 10);
    const fotoId  = parseInt(req.params.fotoId, 10);
    if (!ordenId || !fotoId) return res.status(400).json({ error: 'Identificador no válido' });

    /* La foto tiene que pertenecer a esta orden; el tipo hace falta
       para decidir el permiso (la tienda solo ve la del producto) */
    const r = await pool.request()
      .input('id',       sql.Int,    fotoId)
      .input('id_orden', sql.BigInt, ordenId)
      .query('SELECT TOP 1 tipo FROM ordenes_fotos WHERE id = @id AND id_orden = @id_orden');
    const foto = r.recordset[0];

    /* Sin permiso se responde 403 antes de decir si la foto existe */
    if (!(await puedeVerFotoOrden(req.usuario, ordenId, foto ? foto.tipo : null, pool))) {
      return res.status(403).json({ error: 'No puedes ver las fotos de esta orden' });
    }
    if (!foto) return res.status(404).json({ error: 'Foto no encontrada' });

    if (!existeFoto(ordenId, fotoId)) {
      return res.status(404).json({ error: 'El archivo de la foto no está en el servidor' });
    }

    res.sendFile(rutaArchivo(ordenId, fotoId));
  } catch (err) {
    console.error('GET /ordenes/:id/foto/:fotoId:', err.message);
    res.status(500).json({ error: 'Error al obtener la foto' });
  }
});

module.exports = router;
