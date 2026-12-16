# HISTORIAL.md

Historial de los cambios de Velox Courier ya subidos a `origin/main` (casi todos ya en producción), movido
tal cual desde `CLAUDE.md` el 8/12/2026 para que ese archivo quede corto. El más nuevo, arriba. Las reglas
que salen de acá están resumidas en `CLAUDE.md` ("Reglas del código"); el porqué de las decisiones, en
`DECISIONES.md`. Las referencias "arriba" / "abajo" dentro de cada nota son relativas a este archivo.

## Cambios (del más nuevo al más viejo)

- **Deploy del 15/12/2026 (segundo): EN PRODUCCIÓN hasta `65c8e23`** (confirmado por el usuario;
  `velox_agregar_indices_rendimiento.sql` corrida con `sa` antes del `git pull`, 2 índices creados, y `pm2 restart` OK).
  Entra el bloque de abajo.
- **EN PRODUCCIÓN desde el 15/12 (deploy hasta `65c8e23`, con `velox_agregar_indices_rendimiento.sql` y `pm2 restart`):
  incidente de rendimiento de la noche 14→15/12** (Query Store: el listado de Pedidos por fecha, ~455.000 lecturas por ejecución, ~95 % del CPU del droplet).
  - **Causa:** `SELECT_ORDEN` (`server/routes/ordenes.js`) tenía 5 subconsultas por fila contra `ordenes_fotos`
    (foto del producto, evidencia, evidencia pendiente, fotos de devolución, "asignable") y `ordenes_fotos` no tenía
    índice por `id_orden`: cada una recorría la tabla entera (o armaba una copia temporal, "Worktable") por cada pedido.
    En la Caja (`ordenesCaja`, `caja-motor.js`), el "último pago rechazado" (`SQL_PAGO_ORDEN_RECHAZO`) recorría
    `caja_pagos_ordenes` por cada orden (el único índice por `id_orden` es filtrado y no le sirve). El filtro por
    fecha ya usaba índice (`o.fecha_reparto = @fecha`, columna calculada persistida con `ix_ordenes_fecha_reparto`).
  - **SQL:** las 5 subconsultas pasan a UN `LEFT JOIN` a las fotos agrupadas por orden (`fo`, con `ROW_NUMBER` para
    "la última de cada tipo" y `ISNULL(…, 0)` en los contadores); `sqlAsignable(tieneFoto)` arma la misma regla que
    `SQL_ASIGNABLE`. Vale para todas las variantes (fecha, sin parámetros, `@scopeMoto`, `@scopeTienda`, `/:id`).
    JSON idéntico en 26 rutas (admin, moto, tienda; con y sin índice), comparado con script.
  - **Migración `velox_agregar_indices_rendimiento.sql`** (gitignored, abajo): `ix_ordenes_fotos_orden_tipo` y
    `ix_cpo_orden_lado_historial`. Aplicada en local y en producción (15/12, 2 índices creados).
  - **Navegador:** `iniciarRefrescoAutomatico` (`js/utils.js`): uno por pantalla (`_refrescosActivos`, por elemento
    guardia; salir y volver antes de 8 s dejaba dos vivos: medido 8 peticiones en 33 s en vez de 4), una petición en
    curso (con el servidor lento no se apilan), en pausa con la pestaña oculta y refresco al volver. Asignación usa ahora
    el mismo helper (antes tenía su propio `setInterval`); `_refrescarCajaActual` y "Mi caja" devuelven su promesa.
  - Medición (base copia local `velox_perf` con 30.303 órdenes y 87.493 fotos, `STATISTICS IO, TIME`), ver la
    respuesta del 15/12. Revertir los índices: `DROP INDEX ix_ordenes_fotos_orden_tipo ON dbo.ordenes_fotos;
    DROP INDEX ix_cpo_orden_lado_historial ON dbo.caja_pagos_ordenes;` (el SQL nuevo da el mismo resultado sin ellos).
- **Deploy del 15/12/2026: EN PRODUCCIÓN hasta `027122d`** (confirmado por el usuario; sin migración, `git pull` y
  `pm2 restart` OK). Entran los dos bloques de abajo.
- **EN PRODUCCIÓN desde el 15/12 (deploy hasta `027122d`, sin migración, con `pm2 restart`): "Cambiar origen" y "Reprogramar salida" en Almacén** (14/12/2026).
  - **En almacén → "Cambiar origen"** (a la izquierda de "Historial"): muestra los otros dos orígenes
    (`origenBotonesHTML(nombre, valor, bloqueado, opciones)`, sin ninguno marcado) y confirma con el foco en Cancelar.
    `PATCH /api/ordenes/:id/origen {origen}` (admin, operador, almacenero): solo un paquete con custodia `almacen`
    (si no, 409), el mismo `ordenes.id_origen` (se ve en Todos los pedidos y Actualizar orden); mismo origen →
    `sinCambios` sin movimiento. El libro: `correccion` con nota "Cambio de origen: X → Y", quién y cuándo. No toca la plata.
  - **Para la tienda → "Reprogramar salida"**: solo CANCELADO sin condición especial. Calendario de hoy a hoy + 30
    (`errorFechaSalida`) y confirmación. `PATCH /api/ordenes/:id/reprogramar-salida {fecha}` (mismos roles): estado
    `en-proceso`, sin moto, `fecha_asignacion` = la elegida y `almacen_etapa = 'por_liberar'` (ya recibida: sale en
    "Salidas por fecha" y se libera ese día). Condición en el WHERE (cancelado, sin condición especial, custodia
    `almacen`, sin etapa, no devuelto a la tienda) → si no, 409. Conserva `no_salio` (lo apaga la asignación de un
    moto). El libro: `correccion` con nota "Reprogramada (estaba cancelada): sale el …". Avisos (`tipoAvisoDeOrden` +
    `registrarAvisoSiNace`) y montada en `revisarCajaTrasOrden`. La plata no cambia: cancelado y en proceso no cobran.
  - Las dos rutas, en `RUTAS_ALMACENERO`. CSS `.alm-acciones` (dos botones lado a lado, también en el celular).
  - Probado: suite `prueba_c41_api.js` (41 casos) + batería completa 0 fallas, cuadre CUADRA 818.50; clics en PC y a
    375 px como almacenero (cambiar origen, historial, reprogramar para otro día y para hoy + liberar) y como admin
    (Todos los pedidos y Actualizar orden con el origen nuevo).
- **EN PRODUCCIÓN desde el 15/12 (deploy hasta `027122d`, solo frontend): el refresco de cada 8 s no repinta lo que no cambió** (14/12/2026).
  - **Problema:** Todos los pedidos y Clientes / Tiendas repintaban la tabla entera en cada vuelta aunque nada hubiera
    cambiado (un botón se movía justo al tocarlo). También los chips de Gestión / Motorizado y de Clientes (con un
    período elegido) y algunos textos (cuadros, "Mostrando…", el contador del botón "Pendiente").
  - **Arreglo:** `pintarSiCambio(el, html)` y `textoSiCambio(el, texto)` en `js/utils.js`. Pinta solo si el html
    cambió desde su último pintado; si otra parte del código reemplazó el contenido ("Cargando…"), vuelve a pintar
    (compara también el primer nodo que dejó). En Todos los pedidos los filtros se reaplican solo si repintó. Lo usan
    `js/pedidos.js`, `js/clientes.js`, `js/gestion-motos.js` (chips y "Mostrando"), `js/ordenes-pendientes.js`
    (contadores) y los totales de `js/pendiente-devolucion.js` / `js/devolucion-tienda.js`. Almacén, la Caja,
    Pendiente devolución, Devolución Tienda y Mis entregas ya comparaban con su propia firma (sin cambios).
  - Probado con clics en PC y a 375 px: medido con un MutationObserver, 0 repintados en 18-20 s sin cambios (antes, uno
    por vuelta); con el filtro "En proceso" y el scroll abajo, una orden creada desde otra sesión aparece sola (1
    repintado) sin perder filtro ni scroll; "Actualizar orden" abierto con texto escrito sigue igual (foco incluido);
    cambiar de período repinta; Clientes actualiza la fila de la tienda al llegar una orden. Batería completa 0 fallas,
    cuadre CUADRA 818.50.
- **Deploy del 14/12/2026: EN PRODUCCIÓN hasta `bfebf83`** (confirmado por el usuario: "lo subí al sistema"; con
  `velox_agregar_origen.sql` corrida con `sa` antes del `git pull`, y `pm2 restart`). Entran los dos bloques de abajo.
- **EN PRODUCCIÓN desde el 14/12 (deploy hasta `bfebf83`): filtros de la tabla "Órdenes" del detalle** (11/12/2026).
  - **Gestión / Motorizado → detalle de un moto** (también la Gestión del propio moto): Tienda y Distrito (combobox
    buscable con lo que aparece en las órdenes mostradas) y Destinatario (texto, sin mayúsculas ni acentos), "Limpiar"
    y "Mostrando X de Y órdenes". **Filtran solo las filas**: los cuadros y el resumen siguen con el total del día /
    período (coinciden con la Caja y el reporte). Se mantienen al cambiar de pestaña de día, de período y al repintar
    (`refrescarGestionMotos`); se vacían al abrir otro moto.
  - **Clientes / Tiendas → detalle** (y "Mi cuenta" de la tienda): lo mismo con Motorizado, Distrito y Destinatario;
    una sola barra arriba de las pestañas de día (o arriba de la tabla del período).
  - Un solo componente en `js/filters.js`: `filtroOrdenesDetalleHTML(clave, campos)` +
    `iniciarFiltroOrdenesDetalle(clave, cfg)`, estado en `_FOD[clave]` (`gm` / `cli`); cada fila lleva
    `data-fod-tienda|moto|distrito|dest` (`_renderTablaOrdenesDetalle` en `js/motorizados.js`, `_filaOrdenDetalle`
    en `js/clientes.js`). CSS `.fod-*` al final de `css/components.css` (a ≤768 px un campo por renglón).
  - Probado con clics en PC y a 375 px (admin, moto y detalle de tienda, sin deslizar de costado); batería completa
    0 fallas y cuadre CUADRA 818.50.
- **EN PRODUCCIÓN desde el 14/12 (deploy hasta `bfebf83`, con `velox_agregar_origen.sql` y `pm2 restart`): ORIGEN de la orden + pestaña "En almacén"** (12/12/2026).
  - **Origen** = dónde se recogió el paquete, solo informativo (no toca envío, dirección ni plata): **GAMARRA** (por
    defecto), **LIMA** (cualquier otro lugar de Lima) y **OFICINA** (la tienda lo deja en la oficina). Usa la tabla
    `origenes` y la columna `ordenes.id_origen` que YA existían (todas las órdenes estaban en GAMARRA). La migración
    renombra CHORRILLOS → OFICINA (mismo id), deja los tres activos y muestra cuántas órdenes tiene cada uno; NO cambia
    el origen de ninguna orden.
  - Servidor (`routes/ordenes.js`): `ORIGENES` / `ORIGEN_POR_DEFECTO` / `origenPedido()`. `POST /ordenes` acepta
    `origen` (400 si no es de la lista), `POST /rafaga` también (uno no válido → GAMARRA, no frena la cola),
    `PATCH /:id/completo` lo cambia solo si lo manda un gestor (el moto lo ve bloqueado y se ignora). `GET /almacen`
    trae `origen` por paquete.
  - Navegador: `origenBotonesHTML` / `origenElegido` / `origenEtiquetaHTML` y `_ORIGENES` en `js/utils.js` (CSS
    `.origen-*` en `css/components.css`). Tres botones arriba en Nueva orden, en el selector de la ráfaga (viaja en la
    cola: `encolarFotoRafaga(blob, momento, tienda, origen)`) y en Actualizar orden. Todos los pedidos: etiqueta de color
    debajo de la tienda (sin columna nueva) y filtro "Todos los orígenes" (`data-origen`, `cfg.idOrigen` en
    `filtrarTablaOrdenes`). El importador de Excel ya ponía GAMARRA sin columna ORIGEN (sin cambios).
  - **Almacén → pestaña "En almacén"**: lo que Velox tiene físicamente ahora = paquetes con custodia `almacen`
    (`_almEnAlmacen` en `js/almacen.js`): recibidos esperando su salida, liberados sin moto todavía, para la tienda,
    nuevos sin asignar, "No salió". NO: con el moto, "Por recibir", devueltos a la tienda. Tres grupos (GAMARRA / LIMA /
    OFICINA) con su total arriba (tocarlo lleva al grupo), fotos, buscador y filtros de tienda, motivo
    (`_almMotivoEnAlmacen`) y días en almacén. **El cuadro "En almacén" usa la misma función: siempre coinciden.**
    Tocar el cuadro abre esta pestaña.
  - Probado: suite `prueba_c40_api.js` (22 casos) + batería completa 0 fallas, cuadre CUADRA 818.50; clics en PC y a
    375 px (Nueva orden, ráfaga, Actualizar orden, filtro de Todos los pedidos, "En almacén" como almacenero).
  - Deploy: copiar `velox_agregar_origen.sql` al servidor y correrlo con `sa`, después `git pull` y
    `pm2 restart velox`.
- **Deploy del 11/12/2026 (segundo del día): EN PRODUCCIÓN hasta `1483154`** (confirmado por el usuario: sin
  migración, `pm2 restart` OK). Entra el bloque de abajo: el filtro "Por cobrar / Por pagar / Ambos" en Caja →
  Tiendas y → Motorizados.
- **EN PRODUCCIÓN desde el 11/12 (deploy hasta `1483154`): "Por cobrar / Por pagar / Ambos" en la Caja (11/12; servidor y frontend, sin migración).**
  `server/routes/caja.js`, `js/caja.js`, `pages/caja.html`.
  - **Regla:** "Por cobrar" = nos deben (saldo > 0, verde); "Por pagar" = les debemos (saldo < 0, ámbar); "Ambos" (por
    defecto) = como antes. El sentido lo decide SOLO el servidor (`sentidoDe`, `leerSentido`): en cada fila de
    `GET /caja/tiendas` y `/caja/motorizados` (`sentido` = el signo del saldo que muestra la fila, el de la
    pestaña) y en cada día de `/por-dia` (en Pendientes, `pendiente + ajuste`; si no, lo pagado del día o de sus
    órdenes). El navegador solo filtra y cuenta.
  - **Indicadores:** con `?sentido=`, los KPIs miran solo los dueños de ese lado (por `saldo_pendiente`, como
    siempre). Pueden diferir en 1 del contador de la lista: el contador usa el saldo de la fila (con el AJUSTE) y los
    KPIs no cuentan ajustes (regla vieja, sin cambiar).
  - **Pagar:** `pagableDias` recibe `opts.sentido` ('cobrar' / 'pagar' / ''; reemplaza a `soloPositivos`).
    `/por-dia?sentido=` da los montos del amarillo y el azul ya filtrados y `POST /caja/<lado>/pagar` con
    `sentido` paga solo esos días (mismo control de monto: si cambió, 409). La tienda / el moto: siempre
    `cobrar` (`sentidoPago`, se ignora lo que mande). "Marcar pagado" de la fila también usa el filtro.
  - **Pantalla:** `_cajaSentido` (uno para Tiendas y Motorizados: se mantiene al cambiar de pestaña),
    `filtroSentidoCaja`, `_pintarSentidoCaja` (contadores con el buscador), `_notaKpisCaja`. En el detalle, los días
    del filtro y "Ver todos" pagina solo esos; un día pagado queda tenue en su lugar (la clave de `fijos` incluye el
    sentido). Una fila con el detalle abierto que deja de ser del filtro se queda, tenue, hasta cerrarlo. La ventana
    de pago dice «…solo los días en que la tienda nos debe (del dd/mm al dd/mm)» y el monto exacto.
  - **Suite c39** (`prueba_c39_api.js`, en `correr_todo.sh`): 36 OK, no deja nada en la base.
  - **Probado el 11/12** (3001, clics reales): Tiendas → Por cobrar (38) / Por pagar (27) con indicadores filtrados;
    buscador "PRUEBA" → contadores (0) / (1); detalle de PRUEBA CAJA con Por cobrar → solo el 25/11, amarillo «nos
    paga S/ 10.00», ventana con el rango exacto, pago OK y el día tenue en su lugar; pasa a Motorizados con Por cobrar
    elegido; a 375 px Pagados + Por cobrar / Por pagar y el detalle de un moto, sin deslizar de costado.
  - **Bug encontrado y corregido en la prueba:** en `_iniciarPagoCaja` ya había un `var sentido` (el texto «nos
    paga…»): el filtro se llama `filtro` ahí. Un `var` repetido en la misma función se pisa igual que un global.

- **Deploy del 11/12/2026: EN PRODUCCIÓN hasta `f05d9c8`** (confirmado por el usuario: sin migración, `pm2 restart`
  OK). Entran los dos bloques de abajo: "Cambiar fecha de salida" en Almacén → Salidas por fecha y el logo del menú
  en el celular.
- **EN PRODUCCIÓN desde el 11/12 (deploy hasta `f05d9c8`): "Cambiar fecha de salida" (11/12; servidor y frontend, sin migración).** `server/routes/ordenes.js`,
  `server/middleware/auth.js`, `js/almacen.js`, `css/components.css`.
  - **Servidor:** `PATCH /ordenes/:id/fecha-salida {fecha}` (admin, operador, almacenero; en `RUTAS_ALMACENERO`):
    solo una En proceso que espera su salida (`por_recibir` o `por_liberar`, también con el día ya pasado; si no,
    409). Fecha entre hoy y hoy + 30 (`errorFechaSalida`, como el "Devuelto"; si no, 400). Cambia
    `fecha_asignacion` (`fecha_reparto` es calculada) y escribe en el libro, en la misma transacción, un movimiento
    tipo `correccion` (tipo que ya existía: sin SQL) con quién, cuándo y la nota «Cambio de fecha de salida:
    dd/mm/aaaa → dd/mm/aaaa». La misma fecha → `sinCambios`, sin movimiento. Sigue sin poder liberarse antes de ese
    día. La plata no cambia: una En proceso no suma en la Caja (por eso no monta `revisarCajaTrasOrden`).
  - **Pantalla:** en cada orden de "Salidas por fecha", la línea «Sale el …» (en rojo con «(ya pasó)») y el botón
    "Cambiar fecha de salida" (también en las "Falta recibir"); ventana (`cambiarFechaSalidaAlmacen`,
    `abrirVentanaConfirmar`, foco en Cancelar) con el calendario de hoy a hoy + 30; al confirmar pasa al bloque de
    ese día. En el celular, con tres botones, "Cambiar fecha de salida" va en su renglón y los otros dos debajo.
    El libro muestra `para_tienda` como "Para la tienda" (`_ALM_TIPO`; antes salía el texto crudo).
  - **Suite c38f** (`prueba_c38f_api.js`, en `correr_todo.sh`): 15 OK, no deja nada en la base.
  - **Probado el 11/12** (3001, clics reales): admin en PC cambió una recibida del 05/12 (ya pasó) al 15/12 → bloque
    «mar 15/12», "Liberar" apagado, aviso «sale el mar 15/12»; almacenero a 375 px cambió una "Falta recibir" del
    12/12 al 18/12; el libro con el rol y las dos fechas; sin deslizar de costado.

- **EN PRODUCCIÓN desde el 11/12 (deploy hasta `f05d9c8`): logo del menú en el celular (11/12; solo CSS):** `css/responsive.css` → en ≤ 768 px, `.sidebar .logo` con
  `padding-top: 66px`: el logo y "VeloxCourier… / Panel de gestión" quedan debajo del botón ✕ (fijo, 14 + 40 px),
  enteros. Medido a 375 px en los 6 roles (admin, operador, visor, tienda, motorizado, almacenero): el botón termina
  en 54 px y el logo empieza en 66 px, el nombre entra entero y sin deslizar de costado; con el menú cerrado el
  panel queda fuera de la pantalla. Operador y visor muestran "VeloxCourierAdmin" (como antes).

- **Deploy del 10/12/2026 (tarde): EN PRODUCCIÓN hasta `a534d13`** (confirmado por el usuario, con la migración
  `velox_agregar_no_salio.sql` OK: 7532 órdenes, 0 "no salió"; backup previo `velox_antes_no_salio.bak`). Entran
  los dos bloques de abajo: cobrables sin moto (`c9ce9ac`, `747fc47`) y "ALMACÉN · No salió" (`2d8db87`) con su
  ajuste y "Devolver a tienda" (`a534d13`), D-047. Cuadre después del deploy: CUADRA 16321.41 = 16321.41, sin
  "cobrables sin motorizado"; 3 días que difieren (VELOX 07/11, ALEX 07/11 y 04/12) quedan como AJUSTE pendiente
  de decidir por Velox (ver `CLAUDE.md`).
- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `a534d13`): cobrables sin moto (10/12; servidor y frontend, sin migración): una orden cobrable conserva el moto
  que hizo el viaje.** `server/routes/ordenes.js`,
  `js/motorizados.js`, `server/scripts/moto_de_ordenes_sin_moto.sql` (nuevo, SOLO LECTURA).
  - **Síntoma en producción (10/12):** el cuadre dio NO CUADRA por S/ -128.00 con 15 "cobrables sin motorizado"
    (entregado / devolución sin `id_motorizado`). Toda la diferencia es lo que esas entregadas cobraron en efectivo /
    Yape del moto (`en_mano_moto`): sin moto no suma en ninguna Caja. Las devoluciones sin moto no mueven el cuadre
    pero no se le paga el viaje al moto. El "VELOX 07/11 difiere" no suma nada a la diferencia (es el ajuste ya
    anotado abajo).
  - **Causas (del código):** (1) `/asignar` vaciaba el moto de cualquier orden, también cerrada, y "Actualizar orden"
    SIEMPRE lo manda: el combo borra al salir lo que no se eligió de la lista (y la lista solo trae motos activos), así
    que tocar el campo de una orden de un moto dado de baja la dejaba sin moto al guardar. (2) `/estado` dejaba cerrar
    en entregado / ausente / devolución una orden sin moto (ej. después del "Devuelto" blanco de un reprogramado / no
    entregado, que saca el moto a propósito, y de "Recibido", que borra `id_motorizado_devuelve`). (3)
    `/devolver-tienda` pasaba un cancelado a "devolucion" sin mirar el moto.
  - **Arreglo:** `motoConocidoDeOrden` (el que la tiene que traer, si no el último del libro del almacén o de una
    reasignación aceptada). `/asignar` no vacía el moto de una cobrable (400 `sinMotorizado`; cambiarlo por otro
    sí). `/estado` no la cierra cobrable sin moto (400 con el sugerido; anular y estados no cobrables, igual que
    antes). `/devolver-tienda` le devuelve el moto conocido al pasarla a "devolucion" (`motoAsignado` en la
    respuesta). **Reparación:** `/asignar` a una cobrable SIN moto acepta un moto inactivo y no se frena por día
    pagado si no cambia el día (lo pagado no cambia; la diferencia sale como AJUSTE del día del moto, con aviso).
    "Actualizar orden" avisa antes de mandar nada si el estado es cobrable y no hay moto, y en una cobrable sin moto
    deja la fecha de reparto que ya tiene (no hoy). Su combo de moto suma el que la orden ya tiene aunque esté
    inactivo (antes el combo lo borraba al tocar el campo) y, en una cobrable sin moto, todos, marcados "(inactivo)".
  - **Consulta para producción:** `server/scripts/moto_de_ordenes_sin_moto.sql` (SOLO SELECT): por orden, plata
    que mueve, moto sugerido (mismo criterio), días pagados; libro del almacén, reasignaciones, notificaciones y el
    total que explica del cuadre.
  - **Suite c36** (`prueba_c36_api.js`, en `correr_todo.sh`): 21 OK, no deja nada en la base.
  - **Producción:** Velox ya corrigió a mano las 15 (todas con ALEX, el dueño, 10/12). Con el cuadre, esperar
    CUADRA con los dos lados en 16395.91 − (pago al moto de esas 15) y, quizá, días de ALEX ya pagados como AJUSTE.

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `a534d13`): "ALMACÉN · No salió" y "Devolver a tienda" (10/12, D-047; MIGRACIÓN `velox_agregar_no_salio.sql` + servidor y frontend).**
  `server/routes/ordenes.js`, `server/almacen.js`, `server/scripts/verificar-cuadre-cajas.js`, `js/utils.js`,
  `js/asignacion.js`, `js/motorizados.js`, `js/pedidos.js`, `js/devolucion-tienda.js`,
  `js/pendiente-devolucion.js`, `js/almacen.js`.
  - **Regla:** una orden que nunca salió a reparto no cobra a la tienda ni paga a ningún moto. Marca
    `ordenes.no_salio` (no es un moto: `NOMBRE_ALMACEN_NO_SALIO` = "ALMACÉN · No salió" solo en los selectores).
  - **Servidor:** `PATCH /asignar` con `{ almacen: true }` (gestores) → `marcarNoSalio`: solo En proceso o
    Cancelada (`ESTADOS_NO_SALIO`), no "por recibir"; sin moto, `no_salio = 1`, custodia almacén (motivo
    `no_salio`, "entrada" en el libro con nota "No salió a reparto"; volver a guardar no repite el movimiento),
    conserva el día. Asignar un moto real → `no_salio = 0` (sin fecha elegida, sale hoy); desasignar no la cambia.
    `/estado`: una "no salió" solo En proceso / Cancelada / Anular (400 `noSalio`). `/devolver`: 400 (ya está en
    el almacén). `/devolver-tienda`: acepta la cancelada "no salió" con `devuelto = 0` y la deja **cancelada**
    (no "devolucion", sin moto). El moto no la ve en Asignación ni se la autoasigna (403).
  - **Base:** `chk_ordenes_no_salio` (sin moto y en proceso / cancelada / anulada). `caja-motor.js` sin cambios: la
    plata da 0 por estado y no entra al cuadre; `verificar-cuadre-cajas.js` informa cuántas hay y si alguna quedó mal.
  - **Pantallas:** Asignación: "ALMACÉN · No salió" primero en el selector (gestores) con su lista (las en proceso
    "no salió"; sin la X, salen con Reasignar), "Asignar" con esa opción, y primera fila de "Reasignar"; "Autoasignar
    todos" y el contador de pendientes no las toman. Actualizar orden: la opción primero (prellenada si ya lo es),
    avisa si el estado no es En proceso / Cancelado. Tablas: `celdaMotoOrden` / `nombreMotoOrden` (`js/utils.js`):
    "No salió" en la celda, filtro por moto con la opción, fuera del chip "Sin asignar". Devolución Tienda: "Cancelado ·
    no salió". Pendiente devolución y el botón "Devuelto": no la cuentan (`_calificaDevolucion` con `noSalio`).
    Almacén: motivo "No salió (ALMACÉN)".
  - **Ajuste (10/12, 2.º commit): dónde queda el paquete al marcar ALMACÉN** (`marcarNoSalio`). Si lo tenía un moto
    (custodia "moto": se lo asignaron), pasa a Almacén → "Por recibir" trayéndolo ese moto (como el "Devuelto"
    blanco; libro `por_recibir`, motivo `no_salio`); al "Recibido", la En proceso va a "Salidas por fecha" (sale
    mañana: `fecha_asignacion` = mañana al marcarla) y la Cancelada a "Para la tienda". Si nunca salió del almacén,
    la En proceso va directo a "Salidas por fecha" (mañana) y la Cancelada a "Para la tienda". Volver a guardar una
    que ya era "no salió" no la mueve (una "por recibir" ya no da 400), salvo la Cancelada que esperaba salida →
    "Para la tienda". Asignación solo lista las liberadas (`SQL_ASIGNABLE`); el aviso dice adónde fue
    (`_avisoNoSalioAsig`, con `etapa` / `loTrae` / `saleEl` de la respuesta). **Actualizar orden manda ALMACÉN
    DESPUÉS de `/estado`** (si no, una cancelada quedaba en "Salidas por fecha").
  - **"Devolver a tienda" (Almacén → Salidas por fecha, al lado de "Liberar"; admin, operador y almacenero).**
    `GET /ordenes/:id/para-tienda` (qué pasa con la plata; el almacenero sin montos: `cobro_delivery` y
    `pago_viaje` también en `CAMPOS_PROHIBIDOS`) y `PATCH` (solo "por_liberar" en proceso; si no, 409): queda
    **Cancelada**, sin etapa → "Para la tienda", libro tipo `para_tienda` (quién y cuándo, con nota de la plata);
    avisos y `revisarCajaTrasOrden`. Las dos rutas en `RUTAS_ALMACENERO`. Plata (`casoParaTienda`): **cobra** si
    salió alguna vez y ese viaje no se cobró (`devuelto > 0` y no "no salió": reprogramada / no entregada) → al
    "Devuelto a la tienda" pasa a "devolucion", cobra el delivery una vez y paga el viaje al moto que la llevó; **0**
    si ya era "no salió" o es el reintento de un ausente (el viaje ya se cobró en la original): se marca "no salió".
    Ventana (`paraTiendaAlmacen`, `abrirVentanaConfirmar`, foco en Cancelar) con el texto de la plata
    (`_almTextoPlataParaTienda`). Decisión del usuario del 10/12.
  - **Suite c37** (`prueba_c37_api.js`, en `correr_todo.sh`): 50 OK (con el ajuste y "Devolver a tienda"), no deja
    nada en la base.
  - **De paso, arreglado: "Reasignar" de Asignación no abría** (en producción también): el id de la orden llega como
    TEXTO (BIGINT) y el botón lo pasaba como número, así que `o.id === ordenId` nunca la encontraba. Ahora compara
    con `String()` (`abrirReasignar` y `confirmarReasignar`).
  - **Probado el 10/12** (3001, clics reales): Asignación → ALEX → Reasignar → fila "ALMACÉN · No salió" (ALEX 33 →
    32, la orden en la lista de ALMACÉN sin la X, fuera de pendientes, aviso "volvió al almacén"); Actualizar orden
    con la opción prellenada, "Entregado" frenado con el aviso, "Cancelado" guardado; Devolución Tienda con "No salió"
    y "Cancelado · no salió"; Todos los pedidos filtrando por "ALMACÉN · No salió" (solo esa); a 375 px el campo y
    la lista de Asignación sin deslizar de costado. Batería completa en verde, cuadre 818.50 = 818.50. Datos de
    prueba borrados, 3001 apagado. **No probado con clic:** "Devuelto" de Devolución Tienda (pide la foto de la
    entrega); el mismo camino por API está en c37.
  - **Ajuste y "Devolver a tienda" probados el 10/12** (3001, clics reales): Asignación → ALEX → Reasignar → ALMACÉN
    (ALEX 33 → 32, aviso "Por recibir, la trae ALEX"); Almacén "Por recibir" con "sale mañana"; en "Salidas por
    fecha" el botón al lado de "Liberar" y las tres ventanas: reprogramada "se le cobrará el delivery a la tienda
    (S/ 10.00) y se le pagará el viaje a PRUEBA CAJA (S/ 6.00)", reintento "No se cobra: el viaje ya se cobró en el
    ausente original", no salió "No se cobra: no salió a reparto"; foco en Cancelar; al confirmar, a "Para la
    tienda" como Cancelado; a 375 px los dos botones a lo ancho, sin deslizar de costado. "Recibido" y "Devuelto a
    la tienda" piden foto (sin cámara en el navegador de prueba): hechos por API; la reprogramada quedó
    "devolucion" con su moto (en la Caja) y las otras dos canceladas fuera de la Caja. Batería completa en verde,
    cuadre 818.50 = 818.50. Datos borrados, 3001 apagado.

- **Lote del 10/12 (D-042 a D-046): EN PRODUCCIÓN desde el 10/12/2026, deploy hasta `adc4151`** (confirmado por
  el usuario, con la migración de facturas OK). Entra todo lo de abajo; el porqué de cada parte, en `DECISIONES.md` D-042 a D-046:
  1. Filtro por tienda / moto con órdenes "Por completar" (`b8c0650`, D-042).
  2. Caja: órdenes en proceso visibles en el día y foto referencial de un pago de varios días (`092a76d`, D-043).
  3. Caja: pestañas Pendientes / Pagados / Todos también por día y días en S/ 0.00 "sin saldo" (`aec29a5`,
     `0d2a93c`, D-044).
  4. Facturas por tienda y semana, solo admin (`05dd3fc`, `24ea498`, `7d6ea95`, `c859795`, `d10af75`, D-045).
  5. Logo y favicon (`184d441`) y fondos del login y del sistema (`d044710`) (D-046).

  **Pasos en el servidor, en este orden:**
  1. Copiar a mano `velox_agregar_facturas.sql` (en la PC: `D:\courier-velox\velox_agregar_facturas.sql`; está en
     `.gitignore`, no viaja con el push) y correrlo con `sa`:
     `sqlcmd -S <servidor> -U sa -I -f 65001 -i velox_agregar_facturas.sql` (idempotente).
  2. `git pull` (hasta el último commit del lote).
  3. `pm2 restart velox` (**obligatorio**: cambian `routes/caja.js`, `caja-revision.js`, `caja-facturas.js`,
     `routes/facturas.js`, `routes/tiendas.js`, `r2.js` y `server.js`; con el servidor viejo, Pendientes de la Caja
     se ve mal y Facturas da 404).
  4. Revisar: Caja → Tiendas (Pendientes / Pagados por día), Caja → Facturas como admin, el login con el logo y el
     fondo, el ícono de la pestaña (en incógnito) y `node scripts/verificar-cuadre-cajas.js`.
  Las imágenes nuevas (íconos y fondos) van en el repo (`img/`): no hay que copiar nada más a mano. Los PNG
  originales de los fondos (`img_originales/`) quedan solo en la PC.

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `adc4151`): arreglo del filtro por tienda con órdenes "Por completar" (9/12, subido el 9/12; SOLO
  frontend: `git pull`, sin `pm2 restart`).** `js/filters.js`, `js/pedidos.js`.
  - **Causa:** `filtrarTablaOrdenes` comparaba el TEXTO de la celda de tienda contra la tienda elegida. En una
    orden de ráfaga con datos pendientes, `_filaOrdenPedido` pinta en esa celda la tienda + la etiqueta
    "⚡ Por completar", así que el texto era "VELOX  Por completar" ≠ "VELOX" y la fila quedaba escondida.
  - **Arreglo:** la fila lleva `data-tienda` y `data-motorizado` (el nombre exacto; sin moto, "Sin asignar",
    como decía la celda) y el filtro compara contra eso (si una tabla no los trae, sigue usando el texto de la
    celda). Vale para Todos los pedidos y Pendiente devolución (las dos usan `_filaOrdenPedido`).
  - **Revisado sin cambios:** buscador (texto de toda la fila), chip "Sin asignar" (`data-sin-asignar`),
    estado y sub-estado (etiquetas de siempre), fechas (las filtra el servidor); Asignación y Almacén comparan
    `o.tienda` / `p.tienda` directo; Clientes / Tiendas las trae del servidor (`GET /tiendas/:id/ordenes` no las
    excluye); Devolución Tienda pinta la tienda sola. "Autoasignar todos" deja afuera las "Por completar" a
    propósito (no se pueden repartir sin datos).
  - **Probado el 9/12** (3001, con las 26 órdenes de ráfaga reales de la base local del 19/11): con la regla
    vieja, 2BLEA daba 0; ahora 2BLEA 9, AELE 9, AELE + ALEX 3, AELE + chip "Sin asignar" 6 (= su contador), AELE
    + estado En proceso 9, + "por completar" en el buscador 9, + "c-1309" 1; Asignación AELE las 6 sin moto,
    Almacén e historial de inventario AELE con las suyas, Clientes / Tiendas AELE 19/11 las 9. Con toques reales
    en el combo de tienda, en PC (2BLEA) y a 375 px (ADDIR, 8, sin deslizar de costado). Usuarios de prueba
    borrados, 3001 apagado.

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `adc4151`): Caja — cuáles órdenes traban un día y foto de un pago de varios días (9/12; servidor y
  frontend: `git pull` + `pm2 restart velox`, sin migración).** `server/routes/caja.js`, `js/caja.js`,
  `pages/caja.html`, `server/scripts/listar_ordenes_en_proceso.sql` (nuevo, SOLO LECTURA).
  - **"N órdenes en proceso" (causa):** el servidor cuenta bien (estado `en-proceso`, mismo día `fecha_reparto`
    que la Caja y Todos los pedidos, misma tienda con moto / mismo moto; no cuenta anuladas, cerradas ni otra
    tienda), pero la lista del día de la Caja solo trae las CERRADAS (`ESTADOS_COBRABLES`), así que la que
    traba el día no se ve: el usuario ve 13 entregadas y no la 14ª. Ejemplo local: ADDIR 14/11 muestra 2
    (C-1277 y C-1281, ausentes) y lo trababan C-1287 y C-1288, sus REINTENTOS (copias) para el mismo 14/11
    con ALEX, nunca cerrados. En producción además las ráfaga "Por completar" con moto no salían en Todos los
    pedidos al filtrar por tienda (arreglado en `b8c0650`, deploy pendiente arriba). No se cambió la regla:
    son órdenes de verdad abiertas (al cerrarse cambian la plata del día).
  - **Arreglo:** `diasEnProceso` devuelve Map fecha → [órdenes] (id, código, moto, tienda, estado,
    `por_completar`); `por-dia` manda `en_proceso` (cuántas) + `en_proceso_ordenes`, y `dias_en_proceso` lleva
    `lista`. El aviso del día, el de arriba de los botones y la ventana de pagar muestran `#código · moto ·
    En proceso · dd/mm` (y la tienda en la Caja del moto), con link para gestores (`abrirOrdenEnProcesoCaja` →
    "Actualizar orden").
  - **Foto de un pago de varios días:** `liquidadosPorDia` suma `pago_varios` { dias, desde, hasta, total } (días
    pagados de esa liquidación en `caja_pagos_*` y su monto total); debajo de la miniatura y en el título del
    visor: "Foto referencial del dd/mm al dd/mm · pago total S/ x". Un pago de un día queda como antes. No se
    tocó la foto de un pago EN REVISIÓN.
  - **Probado el 9/12** (3001, base local): ADDIR 14/11 lista C-1287/C-1288 en el día y arriba, link real abre
    "Actualizar orden #C-1287" (cerrada sin guardar); Caja del moto ALEX lista las 7 del 14/11 con su tienda;
    pago de ALEX de 2 días (20/10 y 28/10, liquidación 20032) con el texto debajo y en el visor (toque real),
    03/11 de un día sin texto; PC y 375 px sin deslizar de costado; como tienda (PRUEBA CAJA) la API devuelve sus
    2 (PRB-13, PRB-18). La consulta SQL probada contra la base local. Usuarios de prueba borrados, 3001 apagado.

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `adc4151`): Caja — las pestañas filtran los DÍAS y los días en S/ 0.00 no se pagan (9/12; servidor y
  frontend: `git pull` + `pm2 restart velox`, sin migración).** `server/caja-revision.js`, `server/routes/caja.js`,
  `js/caja.js`, `pages/caja.html`.
  - **Regla única de cada día: `claseDia(e, enProceso)`** (`caja-revision.js`) → `en_pendientes` (NO, EN REVISIÓN
    del día o de una orden, AJUSTE, o trabado por órdenes en proceso), `en_pagados` (pagado con su día, todas
    pagadas solas, o sin saldo) y `sin_saldo` (órdenes sin pagar TODAS en 0, sin órdenes en proceso ni nada en
    revisión). Un día pagado con AJUSTE va en las dos pestañas. La usan `por-dia` (cada día trae
    `en_pendientes` / `en_pagados`; el estado `sin_saldo` se pinta "SÍ · sin saldo" en gris) y las listas
    `GET /caja/tiendas` y `/motorizados` (`clasesDiasLista` = `estadoDiasTodos`, el `estadoDias` de todos los
    dueños de una vez, + `enProcesoPorDuenio`).
  - **Listas:** Pendientes = dueños con algún día pendiente (también solo un AJUSTE o un pago en revisión; su
    saldo suma el ajuste); Pagados = con algún día en SÍ; una orden sin pagar de un día sin saldo cuenta como
    pagada. "Pagado" del chip pasa a "Al día". El botón "Marcar pagado" de la fila usa `dias_pagables` (tienda) /
    `dias_liquidables` (moto) = días con saldo, sin órdenes en proceso ni revisión. Los KPIs no cambiaron.
  - **Pago:** `pagableDias` salta los días sin saldo (no se pagan ni se guardan: no hay fila en `caja_pagos_*`);
    si un día en 0 cambia después, pasa a pendiente solo (no queda nada guardado que dé AJUSTE).
  - **Pantalla:** `_detalleDiasHTML` muestra los días de la pestaña (`_pestanaDiasCaja`, `_diaEnPestanaCaja`) y
    pagina de a 15 sobre esos. "Quedarse donde estaba": `st.fijos` guarda los días ya vistos en la pestaña; si
    uno se paga / aprueba sigue en su lugar con `.caja-fila-salio` (tenue) hasta cerrar el detalle o cambiar de
    pestaña o de período (`st.fijosClave`); `_guardarDetalleDias` los conserva al recargar. La Caja de la tienda
    / del moto tiene ahora Pendientes / Pagados / Todos (`miCajaPestana`), arranca en Todos (lo de antes).
  - **No se tocó:** Mi cuenta, Gestión / Motorizado, Clientes / Tiendas, reportes y `GET /caja/dias` (este ya
    trataba el saldo 0 como no pendiente).
  - **OJO al desplegar: `pm2 restart velox` es OBLIGATORIO.** El 9/12 en local, con el 3000 sin reiniciar
    (arrancado 15:35, antes de `aec29a5`) y el `js/caja.js` nuevo: LUPO "Pendiente · 1 día" en la lista y "No
    hay días pendientes" en el detalle, MILDRED "Pendiente" con saldo 0 y "Ver el detalle" en vez de "Marcar
    pagado". Era el servidor viejo (sin `en_pendientes` / `dias_pagables`), no la regla. Arreglo de defensa
    (commit siguiente): si el servidor no manda esos campos, `_diaEnPestanaCaja` y el botón usan la regla de
    antes (no esconden días en NO). "Ver el detalle" es a propósito solo cuando la fila tiene días pendientes
    pero ninguno se puede pagar (solo AJUSTE / revisión / órdenes en proceso).
  - **Suite c34** (`prueba_c34_api.js`, en `correr_todo.sh`): para TODAS las tiendas y motos y dos períodos,
    lista = detalle (días pendientes, saldo pendiente = suma de los días, todo día con pendiente ≠ 0 en
    Pendientes, pestañas, días pagados, "Al día"). 9/12: 1652 OK (186 dueño × período, 216 días, 168 con saldo
    ≠ 0, 20 sin saldo); contra el 3000 sin reiniciar daba 922 fallas.
  - **Probado el 9/12** (3001, base local): regla con 9 casos (en 0, en 0 con orden en proceso, en 0 que cambió,
    NO, pagado, AJUSTE, revisión del día, orden en revisión, por orden); 10 tiendas con solo días en 0 (ej. AC
    PRODUCTS STORE): fuera de Pendientes, en Pagados "Al día" con "SÍ · sin saldo" y botones en S/ 0.00; moto
    PRUEBA CAJA: Pendientes 05 (NO, en proceso), 03 (AJUSTE), 01 (EN REVISIÓN, pagado por el moto); Pagados 03,
    02; Todos los 4; al aprobar el 01 queda en Pendientes tenue en SÍ y pasa a Pagados al cambiar de pestaña
    (toque real); paginación con 2 por página: 1 / 2 / 2 páginas; Caja del moto con sus pestañas a 375 px; PC
    y 375 px sin deslizar de costado. c29 60/60, c30 65/65, c31 107/107, cuadre 818.50 = 818.50. Datos de
    prueba borrados (el estado final de la autogestión igual que antes: 3 días, 4 avisos).

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `adc4151`): Facturas por tienda (9/12; MIGRACIÓN `velox_agregar_facturas.sql` + servidor y frontend:
  migración con `sa` ANTES del `git pull`, después `pm2 restart velox`).** Commits `05dd3fc` (campo), `24ea498`
  (servidor), `7d6ea95` (cola), `c859795` (pestaña), `d10af75` (archivos ordenados por id numérico + docs).
  - **Campo "Factura" SÍ / NO** en "Editar tienda cliente" (`tiendas.factura`, BIT 0): solo lo ve y lo cambia el
    admin (`routes/tiendas.js` no lo manda a otros roles; el PUT del operador no lo pisa: `ISNULL(@factura, factura)`).
  - **Pestaña Caja → "Facturas"** (`js/facturas.js`, solo admin; `routes/facturas.js` en `/api/caja/facturas` con
    `requireRol('admin')`): tiendas con Factura = SÍ, una fila por tienda y semana (lunes a domingo, por
    `fecha_reparto`), servicio de Velox = delivery (base + adicional) de entregado / ausente / devolución con
    `calcularOrdenCaja` (`server/caja-facturas.js`). El prepago cuenta igual (se muestra "N prepagos"). Filtro de período
    como la Caja (semanas enteras que tocan el período); Pendientes / Facturadas / Todas (Pendientes también muestra
    las facturadas con cambio); ojito con las órdenes de la semana. En el celular cada semana es una tarjeta.
  - **Subir factura** (solo semanas cerradas): número, fecha de emisión (≤ hoy) y 1 a 3 archivos (PDF o foto: cámara,
    galería o archivo; fotos comprimidas, PDF tal cual, ≤ 10 MB). Se guarda la factura (`caja_facturas`, con el monto y
    las órdenes de ese momento) y los archivos van por la cola (`encolarArchivoFactura`) a R2
    `facturas/tienda-<id>/factura-<id>/` (`caja_facturas_archivos`); el tamaño va firmado (`ContentLength`), si no
    coincide R2 da 403. **Deshacer**: solo admin, con motivo (la factura queda anulada en el historial).
  - **Monto que cambia después de facturar:** la fila en ámbar ("facturado S/ x, hoy S/ y") y un aviso
    `factura_cambio` para `admins` en Notificaciones ("Abrir" lleva a la semana; "Entendido" lo cierra y no vuelve
    con la misma diferencia). Lo abre / actualiza / cierra `revisarFacturasTienda`, llamado desde
    `revisarCajaTrasOrden`. Una orden nueva cargada en una semana ya facturada avisa recién cuando se toca una
    orden de esa tienda. La plata de la Caja no cambia. Mi cuenta (tienda) no ve facturas por ahora.
  - **Suite c35** (`prueba_c35_api.js`, en `correr_todo.sh`): 69 OK, no deja nada en la base.
  - **Probado el 9/12** (3001, PRUEBA CAJA con Factura = SÍ): semana 28/09 13 órdenes S/ 130 (3 prepagos), 05/10
    S/ 10; subir con toques reales (sin archivo pide uno, un PDF de 11 MB y un .txt quedan afuera), ámbar + aviso al
    pasar PRB-18 a ausente y "Abrir" desde Notificaciones, Deshacer con motivo (cierra el aviso), operador sin pestaña
    y 403; PC y 375 px sin deslizar de costado. Subida real a R2 probada desde Node (PDF y JPG 200, tamaño mal 403):
    **el CORS del bucket no permite `localhost:3001`**, así que desde el 3001 el navegador no puede subir (en el 3000
    y en producción sí). **Quedaron 2 archivos de prueba en el bucket para borrar:**
    `facturas/tienda-2280/factura-10/9fc728a2-3cf1-46e3-9ac0-00fe93f70d7f.pdf` y
    `facturas/tienda-2280/factura-10/e11b125d-eecd-4ba7-a0c4-6052ee7ab70b.jpg`.

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `adc4151`): fondos con imagen en el login y en el sistema (10/12; SOLO frontend: `git pull`, sin
  `pm2 restart` ni migración).** `login.html`, `css/layout.css`, `img/fondo-*` (8 archivos), `.gitignore`.
  - **Imágenes** (las PNG que dejó el usuario en `img/`, renombradas sin espacios ni acentos): "fondo iniciar sesion"
    → `fondo-login`, "fondo iniciar sesion responsive" → `fondo-login-movil`, "plataforma fondo" →
    `fondo-plataforma`, "plataforma fondo responsive" → `fondo-plataforma-movil`. Cada una en WebP + JPG (calidad
    0.9, mismo tamaño en píxeles; codificadas con el propio Chrome, sin dependencias nuevas): 1.78 MB → 112 KB WebP /
    191 KB JPG, 1.50 MB → 42 / 94 KB, 1.45 MB → 27 / 65 KB, 1.45 MB → 35 / 77 KB. **Los PNG originales quedaron en
    `img_originales/`** (raíz del proyecto, no pública y en `.gitignore`).
  - **Cómo se elige:** cada imagen va SOLO dentro de su media query (`min-width: 769px` PC / `max-width: 768px`
    celular, el corte del proyecto), así el celular no baja la de PC; primero `url(.jpg)` y después
    `image-set(url(.webp) type("image/webp"), url(.jpg) type("image/jpeg"))` (navegador moderno: solo el WebP;
    viejo: el JPG).
  - **Login:** imagen en el `body` (cover), tarjeta blanca centrada encima (sombra un poco más fuerte). En PC
    `background-position: 20% center`: en 4:3 / 5:4 el recorte cae sobre la foto del local y "Envíos rápidos y
    seguros" queda entero y antes de la tarjeta (en 16:9 no hay recorte).
  - **Sistema:** en `.main` (es el que se desliza, así el fondo queda quieto sin `background-attachment: fixed`,
    que falla en iPhone), cover, sin repetir; PC `75% bottom` (la moto del dibujo entera), celular `center bottom`.
    Tarjetas, tablas y menú sin cambios (blancos).
  - **Probado el 10/12** (3001): login en 1366×768, 1024×768, 1280×1024, 1920×1080 y 375 px; admin (Todos los
    pedidos y Caja con la página deslizada: el fondo no se mueve), tienda (Mi cuenta) y moto (Mis entregas) en PC y
    375 px; en cada caso la red bajó solo la imagen que corresponde (PC: `fondo-*.webp`; celular: `*-movil.webp`);
    sin deslizar de costado; los 8 archivos 200 y `img_originales/` 404. Usuarios de prueba borrados, 3001 apagado.

- **EN PRODUCCIÓN desde el 10/12 (deploy hasta `adc4151`): logo y favicon de Velox (frontend + `server/server.js`: `git pull` +
  `pm2 restart velox`, sin migración).** `index.html`, `login.html`, `img/` (íconos nuevos), `server/server.js`.
  - **Íconos** (ya venían hechos en `img/`, no se inventó ninguno): `favicon.ico` (16 + 32), `favicon-16x16.png`,
    `favicon-32x32.png`, `apple-touch-icon.png` (180, iPhone), `android-chrome-192x192.png` y `-512x512.png`
    (Android) y `site.webmanifest` (nombre "Velox Courier" / "Velox"; sus íconos apuntaban a la raíz y daban 404 con
    la lista blanca: ahora `/img/…`). Los `<link>` van en `index.html` y `login.html` (las páginas de `pages/` se
    cargan dentro de `index.html`, heredan el ícono).
  - **Lista blanca:** todo vive en `img/` (ya pública). A propósito, `/favicon.ico` de la raíz sirve el de `img/` (el
    navegador lo pide solo, ej. al abrir un JSON o un PDF del sistema); el resto de la raíz sigue en 404.
  - **Login:** `velox_logo.jpeg` arriba del formulario (es un cuadrado de 2560 con mucho blanco: caja apaisada
    2.3:1 de hasta 260 px con `object-fit: cover`, recorta solo el blanco y no deforma) + "Panel de gestión".
  - **Probado el 10/12** (3001): los 7 archivos 200 con su tipo (`application/manifest+json` el manifest),
    `/android-chrome-192x192.png`, `/site.webmanifest`, `/server.js` y `/CLAUDE.md` en la raíz siguen 404; login en
    Chrome en PC y a 375 px (logo 260×113, tarjeta 338 px, sin deslizar de costado). **Falta que el usuario mire la
    pestaña en incógnito** (desde aquí no se puede abrir una ventana de incógnito).

- **Deploy del 9/12/2026 (Almacén): HECHO. Último commit en producción: `7f8427c`** (confirmado por el
  usuario). Sin migración: `git pull` hasta `7f8427c` y `pm2 restart velox`. Entró el Almacén con fotos,
  filtros por pestaña e "Historial de inventario" (abajo).

- **Almacén con fotos, filtros por pestaña e "Historial de inventario" (9/12, EN PRODUCCIÓN desde el 9/12,
  deploy hasta `7f8427c`; sin migración: `git pull` + `pm2 restart velox`).** `server/fotos-ordenes.js`,
  `server/routes/almacen.js`, `js/almacen.js`, `pages/almacen.html`, `css/components.css`.
  - **Fotos en todas las pestañas** (Por recibir, Salidas por fecha, Salieron con motorizado, Para la tienda,
    Sin ingreso e Historial de inventario): `GET /almacen` y `GET /almacen/salidas` traen por paquete
    `fotos = [{tipo, url}]` de TODAS las órdenes del paquete (`fotosDePaquetes`: la de registro es de la orden
    original aunque el renglón sea el reintento o la copia de "Sin ingreso"), sin las que el rol no ve. Cada
    pedido (`_almFotosHTML`): miniatura **"Registro"** (`foto_producto`, la primera) y **"Recepción"**
    (`foto_devolucion`, la última: la que se toma al tocar "Recibido") con su etiqueta, y una cámara azul con
    las demás; todo en un `data-visor-grupo` (el visor pasa por todas con las flechas, títulos "Foto de
    registro · #C-x" / "Foto de recepción · #C-x"). Sin una de las dos, no sale su ícono; sin fotos, nada.
    En las líneas va a la izquierda y en el historial de inventario, en la columna fija: en el celular se ve
    sin deslizar de costado.
  - **El almacenero no ve plata:** `TIPOS_FOTO_OCULTOS.almacenero` = `evidencia_medio_pago` y los tres
    comprobantes (el mismo lugar que tienda / moto). **Ojo: es una lista negra; un tipo de foto de plata nuevo
    se suma ahí.**
  - **Filtros por pestaña** (`_almPasaFiltros`, combinables): buscador (código, cliente / tienda,
    destinatario, distrito, teléfono — `telefono` / `telefono_2` nuevos en las dos rutas —, motorizado),
    motorizado (en "Para la tienda", tienda: ahí todo está en el almacén) y la fecha de cada pestaña
    (`_ALM_FECHA_TAB`: devuelto el / sale el / recibido el / sale el / desde el; en "Salieron" es el día que se
    pide al servidor). "Limpiar" por pestaña. El contador de la pestaña cuenta lo filtrado ("(3 de 6)"); en
    "Salidas" la cabecera del día y "Liberar todas" siguen contando el día entero (`liberar-dia` libera todas).
    Los filtros viven en el HTML y `_almLlenarSelect` conserva lo elegido aunque ya no esté: el refresco de 8 s
    no los borra. "Salieron" guarda lo leído (`_almSalieron`) y repinta con los filtros sin volver a pedir.
  - **"Inventario" → "Historial de inventario".**
  - **Probado el 9/12** (3001): suite nueva **c33, 14 de 14** (almacenero: registro e intento sí, pago y
    comprobantes no, en `/almacen` y `/salidas`; admin: todas; teléfono; un reintento trae la foto de registro
    de la original; `/ordenes/:id/foto` sigue en 403). En el navegador, almacenero y admin a 375 px y en PC: las
    miniaturas, el visor con flechas ("1 de 2" el almacenero, "2 de 4" el admin con los comprobantes), los
    filtros de cada pestaña y sus contadores, un filtro que sigue puesto después de que el refresco trajo una
    foto nueva, "Sin ingreso" con la foto de registro de la original, y las fotos reales de R2. Todas las suites
    en verde (c29 60, c30 65, c31 107, c32 27, c27 56, c27p4 46, c28 64, c8 36, c8b 32, c9 8, c10 40, c12 25,
    c13 38, c14 43, c18 47, c19 50, c21 101, c25 22, c33 14, c16 118 + script 13), CUADRA 815.50; datos de
    prueba borrados, PRUEBA CAJA inactiva, 3001 apagado.

- **Deploy del 9/12/2026 (madrugada): HECHO. Último commit en producción: `f4a72fc`** (confirmado por el
  usuario). Entró D-039 (detalle por días de Caja → Tiendas), D-040 (de Caja → Motorizados), el arreglo del
  buscador al pagar y D-041 (autogestión de la Caja), todo abajo.
  - **Antes del pull, producción estaba en `b31f87e`, no en `fa30881`** como decía la nota del 7/12: el
    código de tiendas por días (`72631b0`, `3d78221`) ya había llegado sin su migración (sin la tabla de
    anulaciones, "Deshacer" de un día de tienda fallaba). `server/caja-motor.js` es igual en `fa30881` y
    en `b31f87e`, así que la cuenta de `listar-dias-difieren.js` vale igual.
  - **Pasos, en este orden, con `sa` y `sqlcmd -I -f 65001`, antes del `git pull`:**
    `velox_agregar_deshacer_pago_dia_tienda.sql` (OK), `velox_agregar_deshacer_pago_dia_moto.sql` (OK),
    `listar-dias-difieren.js` (copiado a mano, corrido desde `server/` y borrado) y
    `velox_agregar_caja_autogestion.sql` (OK: 8 liquidaciones de tiendas y 1 de motos quedaron
    "aprobada", los días pagados sin cambios). Después `git pull` hasta `f4a72fc` y `pm2 restart velox`.
  - **El script dio 1 ajuste:** tienda VELOX (id 107), 07/11, Velox le debe S/ 96.00 (queda en
    "Pendiente" de `CLAUDE.md` para revisarlo).
  - **Qué cambia para cada rol:** admin y operador ven el detalle por días de tiendas y de motos, pagan un
    día / el período / toda la deuda con foto y su contraseña, aprueban (con su contraseña) o rechazan (con
    motivo) los pagos en revisión y pagan los ajustes; solo el admin deshace. La tienda y el moto tienen el
    ítem "Caja" (Mi Caja): pagan lo que le deben a Velox con su contraseña y queda en revisión; ven el
    rechazo con su motivo y sus avisos. Visor y almacenero: sin cambios.

- **AUTOGESTIÓN DE LA CAJA (D-041; 8/12, EN PRODUCCIÓN desde el 9/12, deploy hasta `f4a72fc`; detalle en `DECISIONES.md` D-041). La tienda y el moto ven
  SU Caja y pagan lo que le deben a Velox; el pago queda EN REVISIÓN hasta que un admin u operador lo
  aprueba o lo rechaza; AJUSTES de días ya pagados.** Decisiones del usuario (8/12): aprueban / rechazan
  admin y operador, deshacer solo admin; la tienda y el moto pagan desde un ítem "Caja" nuevo de su menú
  (Mi cuenta y Gestión quedan como están); ajustes por día; al aprobar, si el día cambió, se guarda lo
  que pagaron y la diferencia pasa a ajuste; un script de solo lectura lista los días que hoy "Difieren"
  (= los ajustes que van a aparecer) para correrlo en producción antes del deploy.
  - **Parte 1: migración + servidor (8/12, commit local). CON MIGRACIÓN NUEVA
    `velox_agregar_caja_autogestion.sql` (en esta PC: `D:\courier-velox\velox_agregar_caja_autogestion.sql`,
    gitignored; aplicada en local el 8/12, dio OK y una segunda corrida no hace nada). Va TERCERA, después
    de las dos de D-039 / D-040, con `sa`, `sqlcmd -I -f 65001` y ANTES del `git pull`: sin ella TODA la
    Caja da 500 (`ordenesCaja` lee `caja_pagos_ordenes.estado`).** No toca montos ni pagos: lo que ya
    existe nace "aprobado" y "de un gestor".
    - **Migración:** `caja_liquidaciones_tiendas` / `_motorizados` + `estado` (pendiente / aprobada /
      rechazada), `origen` (gestor / tienda / moto), `tipo` (dias / ajuste), `usuario_nombre`,
      `revisada_en`, `id_usuario_revisa`, `revisada_por`, `motivo_rechazo`. `caja_pagos_ordenes` +
      `estado` (pendiente / aprobado / rechazado), `origen` y la revisión (un rechazo usa además
      `anulado_en`). Tabla **`caja_liquidaciones_dias`** (los días de cada liquidación nueva: lado, dueño,
      `fecha_dia`, `tipo`, `estado`, `saldo`, lo que se guarda en el día al aprobar —`monto_cobrar` /
      `monto_devolver` o `total_entregas` / `monto_cobrado` / `monto_a_pagar` / `monto_efectivo` /
      `monto_yape`— y `vigente`) con **`ux_cld_un_pendiente`** (un solo pago en revisión por lado, dueño
      y día). Tabla **`caja_avisos`** (`pago_en_revision` / `pago_aprobado` / `pago_rechazado` / `ajuste`,
      `para` gestores o dueño; `ux_cav_ajuste_abierto`: un ajuste abierto por día).
    - **`server/caja-revision.js` (nuevo):** `estadoDias(pool, lado, id, ordenes?)` = por día el pago en
      revisión, el último rechazo, los ajustes aprobados y el **AJUSTE** = lo que dan HOY las órdenes del
      día − lo guardado (el día + cada orden pagada sola) − los ajustes aprobados, solo en días cerrados
      (pagados con su día, o todas sus órdenes pagadas solas) y sin nada en revisión; > 0 nos debe, < 0
      le debemos (es el "Difiere" de antes, con monto). Los avisos (`crearAviso`, `cerrarAvisosRevision`,
      `revisarAjustesCaja`: deja los de ajuste al día, uno por día, se actualiza si cambia el monto y se
      cierra solo; al dueño solo si tiene que pagar) y `revisarCajaTrasOrden(getPool)`.
    - **La reserva NO toca `caja_pagos_*`:** un pago de la tienda / el moto deja la liquidación "pendiente"
      y sus días en `caja_liquidaciones_dias`; `caja_pagos_*` recién se escribe al APROBAR (con lo que
      pagaron). Así nada de lo que lee "pagado" (Caja real, Mi cuenta, Gestión, el cuadre) ve un pago a
      medias. El pago de UNA orden en revisión: `caja_pagos_ordenes.estado = 'pendiente'`;
      **`SQL_PAGO_ORDEN_VIGENTE` ahora es solo el aprobado** y `ordenesCaja` trae aparte
      `pago_orden_revision` / `pago_orden_moto_revision` (no cuentan como pagado).
    - **Acceso (`soloGestoresOMotoPropio`, lista blanca `RUTAS_DUENIO` por rol):** la tienda y el moto
      entran SOLO a `GET …/:id/por-dia` y `…/:id/detalle` con SU id, `POST /tiendas|motorizados/pagar` y
      `…/ajuste/pagar`, las fotos de SU liquidación (subir solo a la que subieron ellos),
      `POST /caja/ordenes/:id/pagar` (orden suya, su lado), `GET /caja/avisos` y `POST /caja/avisos/:id/visto`;
      el moto además su `dias` / `reporte` de Gestión. El id sale SIEMPRE del token (`idDuenioDe`). Todo lo
      demás, 403 (listas, Caja real, liquidez, revisión, deshacer).
    - **Pagar días (`rutaPagarDias(lado)`, reemplaza a los dos `POST …/pagar`; `PAGO_DIAS` dice por lado
      qué columnas se guardan):** gestor → SÍ en el momento, como siempre; tienda / moto → solo los días
      en que le deben a Velox (`pagableDias(…, { soloPositivos })`), con SU contraseña → EN REVISIÓN +
      aviso "ALEX subió un pago de S/ x del 05/11". Un día con un pago en revisión (del día o de una de
      sus órdenes) no se paga por ningún camino (`dias_en_revision`) ni se deshace (409). Cada liquidación
      nueva guarda sus días en `caja_liquidaciones_dias`.
    - **Pagar un AJUSTE:** `POST /caja/tiendas|motorizados/ajuste/pagar {id, fecha, fotos, password,
      monto}` = liquidación tipo `ajuste` de ese día (gestor: cualquier signo, SÍ directo; tienda / moto:
      solo > 0, en revisión). El ajuste del moto va a Caja real "sin desglose".
    - **Pagar una orden (`POST /caja/ordenes/:id/pagar`):** la tienda / el moto: solo una orden suya, su
      lado (se fuerza), saldo > 0, con SU contraseña → en revisión. Sube el comprobante por la cola de
      siempre: `puedeSubirFoto` / `comprobantePropio` (`routes/ordenes.js`) lo deja SOLO con el
      `idSubida` de su pago.
    - **Revisión (admin y operador):** `GET /caja/revision` (lo que espera, de los dos lados),
      `POST /caja/revision/aprobar {lado, id_liquidacion | id_pago_orden}` (días: escribe `caja_pagos_*`
      con lo que pagaron y hoy de fecha; 400 si el día tiene órdenes en proceso) y
      `POST /caja/revision/rechazar {…, motivo}` (3 a 300; lo ve el dueño en el día, `rechazo`). Los dos
      cierran el aviso de los gestores y le avisan al dueño.
    - **`por-dia`** suma por día: `revision`, `rechazo`, `ajuste`, `ajustes_pagados`,
      `ordenes_en_revision`, `monto_en_revision`, `estado: 'revision'`, y `liquidado.difiere = ajuste ≠ 0`.
      El `/detalle` trae `pago_revision` por pedido. Historial de una orden con `estado` / `origen`.
    - **Caja real:** solo lo aprobado (liquidaciones y pagos por orden) + los ajustes aprobados y vigentes
      (`ajustes_tiendas`, `ajustes_motorizados`). **Deshacer** un día o el pago de una orden deja sus
      ajustes en `vigente = 0` (dejan de contar).
    - **Avisos de ajuste solos:** `routes/ordenes.js` monta `revisarCajaTrasOrden` en `/estado`,
      `/resolver`, `/completo`, `/asignar`, `/devolver`, `/devolver-tienda`, `/medio-pago`, `/sin-ingreso`
      y `/completar-datos`: lee la tienda y el moto antes y, si guardó bien, revisa los ajustes de los de
      antes y después (nunca frena el guardado). **Una ruta nueva que cambie plata de una orden se suma
      ahí.** Ojo: con la migración en producción, la primera vez que se toque una orden de una tienda /
      un moto aparecen los avisos de TODOS sus días que hoy "Difieren" (por eso `scripts/listar-dias-difieren.js`, abajo).
    - **Probado el 8/12** (3001): suite nueva **c31, 95 de 95** (acceso: tienda / moto a lo suyo 200 y a lo
      demás 403; el moto paga el 01 → en revisión, la liquidación es la de su sesión aunque mande otro id,
      el día NO pagado, ámbar con el monto, aviso "subió un pago de S/ 114.00 del 01/10", no se vuelve a
      pagar ni lo paga el gestor ni una orden sola, Caja real igual; foto solo en su pago; rechazar con
      motivo → NO con el motivo y su aviso; pagar otra vez y aprobar → SÍ hoy con lo pagado, Caja real
      +114; la tienda: orden suya y en revisión, su comprobante solo con su idSubida, el día trabado
      mientras tanto, aprobar, el día (S/ 40) en revisión y aprobado; AJUSTE: PRB-02 de Yape a Pago tienda
      con el día pagado → moto − S/ 50 y tienda + S/ 50, avisos a los gestores y a la tienda (no al moto),
      sin duplicar; el gestor paga el del moto (sin desglose − 50), la tienda el suyo (en revisión →
      aprobado, +50); deshacer el día → el ajuste deja de contar). Cambiaron a propósito c29 (la tienda ve
      su por-dia; pagar el 01 → 400), c30 (el moto ve el suyo; con la contraseña mal → 400), c27 (tienda
      y moto sin contraseña → 400) y c8 (su detalle 200, pagar sin foto 400). Siguen todas: c29 60, c30
      65, c27 56, c27p4 46, c28 64, c8 36, c8b 32, c9 8, c10 40, c12 25, c13 38, c14 43, c18 47, c19 50,
      c21 101, c25 22, c16 118 + script 13; CUADRA 815.50. **PRUEBA CAJA ya tiene 3 días que "Difieren"
      (tienda 02 y 04/10, moto 03/10): aparecen como ajustes** (esperable).
  - **Parte 2: la pantalla de los gestores (8/12, commit local; frontend + las fotos del pago en revisión
    en `estadoDias`, `STRING_AGG`).** `js/caja.js`, `js/notificaciones.js`, `pages/caja.html`,
    `css/components.css`, `server/caja-revision.js`.
    - **Día (Caja → Tiendas / → Motorizados, detalle por días):** EN REVISIÓN en ÁMBAR (`estado: 'revision'`;
      fila `caja-fila-revision`, `--color-amber-bg`) con el comprobante, "S/ x · subido dd/mm hh:mm · quién"
      y, para admin y operador, **Aprobar / Rechazar** (`_revisionPagoHTML`); un día pagado con su ajuste en
      revisión, igual pero "AJUSTE EN REVISIÓN". **AJUSTE en AMARILLO** (`caja-fila-ajuste`,
      `--color-amber-icon`; en el celular la tarjeta entera): "AJUSTE: nos debe / le debemos S/ x" en vez del
      viejo "Difiere de lo pagado" + **"Pagar ajuste"** (`pagarAjusteCaja`: el mismo paso de foto y la misma
      ventana con contraseña que "Marcar pagado", `continuarPagoTienda` en modo ajuste → `…/ajuste/pagar`).
      El último rechazo, en rojo debajo ("Rechazado dd/mm: motivo"); "S/ x en revisión (N órdenes)". Un día
      con una orden en revisión: NO apagado. Deshacer no se ofrece con algo en revisión.
    - **Orden:** el mismo ámbar con Aprobar / Rechazar en la celda NO / SÍ (`p.pago_revision`).
    - **Franja "Pagos en revisión (N)"** arriba de cada pestaña (`#caja-revision-tiendas` /
      `#caja-revision-motorizados`, `GET /caja/revision`, con el refresco de 8 s y una sola lectura por
      vuelta): quién, qué (el día / el rango / el ajuste / la orden), "nos paga / el moto nos entrega S/ x",
      el comprobante y **Ver / Aprobar / Rechazar** (a lo ancho en el celular). Aprobar: ventana ("queda en SÍ
      con la fecha de hoy y lo que pagó; si cambió algo, la diferencia queda como ajuste"); Rechazar: motivo
      obligatorio (`#rechazo-pago-motivo`) que ve quien pagó.
    - **"Ver" y "Abrir" de una notificación** → `abrirDuenioEnCaja(lado, id, fecha, nombre)`: su pestaña, la
      lista en "Todos", el buscador con su nombre (así sale primera) y su detalle en ese día. Desde otra
      página, `abrirDuenioDesdeAviso` (Caja lo abre al entrar, `_cajaAbrirAlEntrar`).
    - **Notificaciones (admin y operador):** arriba de "Para revisar" van los de la Caja (`GET /caja/avisos`;
      el contador los suma): "Pago en revisión · ALEX subió un pago de S/ x del 05/11" y "Ajuste del 03/10 de
      X: le debemos S/ y", con "Moto / Tienda X · día · hora", **Abrir** y, en los de ajuste, **Entendido**.
      **Ojo: el `id` de `caja_avisos` es BIGINT y `mssql` lo manda como TEXTO**: se compara con `String()`.
    - **Arreglo de paso:** el `:hover` genérico de `.btn` dejaba el azul de "toda la deuda" con fondo claro y
      letra blanca (el texto desaparecía con el mouse encima): `.caja-btn-azul:hover` / `-amarillo:hover`.
    - **Probado el 8/12** (3001, a 375 px y en PC, toques reales; cámara y cola reemplazadas SOLO en la prueba;
      escena: el moto paga el 01, la tienda paga PRB-04): la franja de Tiendas con PRB-04 ("nos paga S/ 10.00"),
      "Ver" → "Todos", "PRUEBA CAJA" en el buscador y el 01/10 con "S/ 10.00 en revisión (1 orden)"; PRB-04 en
      ámbar con Aprobar / Rechazar; Rechazar sin motivo → error, con motivo → NO y la franja vacía (se arregló
      que la franja no se iba: la espera de 2 s frenaba la relectura); Motorizados: el 01/10 en ámbar → Aprobar
      → SÍ "08/12", "pagado S/ 114"; el 02/10 de la tienda en amarillo "AJUSTE: le debemos S/ 40.00" → Pagar
      ajuste → foto → ventana con contraseña → SÍ sin ajuste ("Ajuste pagado · PRUEBA CAJA · 02/10 · S/
      40.00"); notificaciones con los ajustes del 03/10 (moto) y 04/10 (tienda); "Abrir" desde Pedidos → la
      Caja del moto en el 03/10 amarillo. c31 95 de 95 otra vez.
  - **Parte 3: la Caja de la tienda y del moto (8/12, commit local; solo frontend).** `js/caja.js`,
    `js/navigation.js`, `js/notificaciones.js`, `pages/caja.html`, `css/components.css`.
    - **Ítem "Caja" en el menú de la tienda y del moto** (Mi cuenta y Gestión / Motorizado quedan como
      estaban); `showPage('caja')` permitido para los dos. Es la MISMA página: `initCaja` ve el rol y llama a
      `_initMiCaja()`, que esconde las pestañas y las listas (`#caja-tabs`, `#tab-*`) y pinta en `#mi-caja`
      ("Mi Caja") SU detalle por días: el mismo `_detalleDiasHTML` de los gestores, con su filtro, sus
      días, sus órdenes, el ámbar de lo que está en revisión, el amarillo del ajuste y el rechazo con su
      motivo. Estado en `_miCaja = { lado, id, nombre }` (id de la sesión; el servidor usa el del token);
      `_repintarCaja` / `_recargarListaLado` / `_refrescarCajaLado` lo respetan; refresco de 8 s propio.
    - **Solo paga lo que le debe a Velox:** NO (día y orden) solo con saldo > 0; si no, "NO · te lo paga
      Velox" sin botón. Botones "Pagar · días seleccionados (S/ x)" y "Pagar · todo lo que le debo a Velox
      (S/ x)" (el servidor ya los suma solo con lo positivo). "Pagar ajuste" solo si el ajuste es a favor
      de Velox ("el ajuste te lo paga Velox" si no). Sin "Editar" en sus órdenes, sin Deshacer ni Aprobar.
    - **Textos desde su lado:** "le debés a Velox" / "Velox te debe" (`_saldoCajaHTML`), "Le pagás a Velox
      S/ x", "Pagarle a Velox", y "Queda en revisión hasta que la oficina lo apruebe"; al confirmar, "Pago
      enviado: S/ x · queda en revisión". La orden suelta también pide SU contraseña (su form con su
      usuario escondido, como el resto).
    - **Notificaciones de la tienda y del moto** (`_pintarAvisosDuenio`): la tienda ahora tiene el botón; el
      moto suma los de la Caja a los de reasignaciones. "Pago aprobado · Se aprobó tu pago de S/ x del
      01/10", "Pago rechazado · …: el motivo", "Ajuste del 03/10: tenés que pagarle a Velox S/ x", con
      **Abrir** (su Caja en ese día: `_abrirDiaMiCaja`) y **Entendido**.
    - **Arreglo de paso:** el `:hover` de `.btn` dejaba "Confirmar pago" / "Aprobar" en blanco sobre claro.
    - **Probado el 8/12** (3001, a 375 px, toques reales; cámara y colas reemplazadas SOLO en la prueba):
      tienda: menú con Caja y Notificaciones, "Mi Caja" sin listas, los botones en S/ 0.00 (no le debe
      nada en el período), 04/10 amarillo "el ajuste te lo paga Velox", el 01/10 con 5 órdenes con NO y 4
      "te lo paga Velox", sin Editar; NO de PRB-04 → "Le pagás a Velox S/ 10.00" → contraseña mal = error
      en rojo y el campo vacío → la buena = EN REVISIÓN (sin Aprobar) y el comprobante a la cola; la
      oficina lo rechaza → la tienda ve "Pago rechazado … El comprobante es de otra orden", Abrir → su Caja
      en el 01/10. Moto: "Pagar · días seleccionados (S/ 114.00)", NO del 01/10 → foto → "Pagarle a Velox"
      → contraseña → el 01/10 en ámbar y los botones en S/ 0.00; la oficina lo aprueba → "Pago aprobado …
      S/ 114.00 del 01/10" → Entendido → contador en 0. Datos de la prueba borrados.
  - **Decisiones del 8/12 (después de la parte 3; commit local).** `server/routes/caja.js`,
    `server/caja-motor.js`, `js/caja.js`.
    - **Aprobar un pago (día, orden o ajuste) pide la contraseña de quien aprueba**, igual que pagar
      (`POST /caja/revision/aprobar {…, password}` → `revisarPasswordConfirmacion`; los fallos cuentan para el
      freno del login; mal → 400 `passwordIncorrecta`, nada aprobado). La ventana "Aprobar el pago" lleva el
      form de contraseña de siempre (`_formPasswordPagoHTML`, con el foco). **Rechazar pide solo el motivo.**
    - **El motivo del rechazo de UNA orden se ve en la orden misma** (en rojo debajo del NO, "Rechazado dd/mm:
      motivo"; `_rechazoOrdenHTML`), para los gestores y para la tienda / el moto, **hasta que se vuelva a
      pagar**: `SQL_PAGO_ORDEN_RECHAZO(lado)` = el ÚLTIMO pago de esa orden y lado, solo si es `rechazado`
      (un pago nuevo lo tapa); `ordenesCaja` trae `pago_orden_rechazo` / `pago_orden_moto_rechazo`
      `{motivo, por, en}` (null si la orden ya quedó pagada, sola o con su día) y el `/detalle`, `pago_rechazo`
      (null si hay un pago en revisión).
    - **Probado el 8/12** (3001): c31 **107 de 107** (aprobar sin contraseña 400, mal 400 y no aprueba, bien ok;
      rechazar PRB-04 → el gestor y la tienda ven el motivo en la orden, las demás no; volver a pagar → sin
      rechazo y en revisión; aprobar → SÍ sin rechazo).
  - **Parte 4: en revisión y AJUSTE en Mi cuenta, Gestión, los reportes y el WhatsApp (8/12, commit local).**
    `server/caja-revision.js`, `server/routes/caja.js`, `server/routes/tiendas.js`, `server/routes/motorizados.js`,
    `js/caja.js`, `js/clientes.js`, `js/gestion-motos.js`, `js/reporte-tienda.js`, `js/reporte-moto.js`, `css/components.css`.
    - **Servidor:** `revisionCajaDe(pool, lado, id)` (`caja-revision.js`) arma una vez el `estadoDias` del dueño y da
      `.dia(fecha)` = `{revision:{tipo,monto,subido_en}|null, ajuste (soles; > 0 le debe a Velox), ordenes_en_revision,
      monto_ordenes_en_revision}` y `.orden(id)` = `{pago_revision:{saldo,subido_en}|null, pago_rechazo:{motivo,en}|null}`.
      `GET /tiendas/:id/ordenes` (Mi cuenta) y `GET /motorizados/:id/ordenes` (Gestión) suman a la `caja` de cada
      orden `pago_revision`, `pago_rechazo` y `dia_caja` (el de su día). Los `/reporte` del día (tienda y moto) traen
      `caja_dia` y `pago_revision` por pedido (null si ya quedó pagada); `/caja/motorizados/:id/dias` trae `caja_dia`
      por día y el `periodo` suma `ajuste` y `dias_en_revision`. `/motorizados/gestion` (la lista) no cambia.
    - **Pantallas:** helpers en `js/caja.js` (`resumenRevisionCaja`, `resumenRevisionCajaDeOrdenes`,
      `lineasRevisionAjusteHTML`, `lineasRevisionAjusteWA`). Mi cuenta (resumen del período) y Gestión (cuadro del
      día y del período): "⏳ Pago en revisión: S/ x (subido el dd/mm)" en ámbar y "AJUSTE pendiente: la tienda / el
      moto le debe a Velox · Velox le debe … S/ x" en amarillo (en un período, los ajustes de los días se NETEAN; el
      detalle por día está en la Caja). En la fila de cada orden, `pagoOrdenSoloLecturaHTML` ya muestra "⏳ en
      revisión" o el motivo del rechazo. Reportes en imagen: "⏳ en revisión" por pedido y, debajo de los totales,
      "Pago en revisión" y "AJUSTE PENDIENTE: …" (`_repLineasCaja` en `reporte-tienda.js`, lo usa también el del
      moto; el lienzo crece). WhatsApp de la tienda y del moto: "⏳ en revisión" por orden y las dos líneas.
    - **Probado el 8/12** (3001): suite nueva **c32, 27 de 27** (el moto paga el 01 → Gestión del moto y del gestor,
      `/dias` y el reporte con el pago en revisión; la tienda paga PRB-04 → Mi cuenta (tienda y gestor) y el reporte
      con S/ 10 en revisión solo en PRB-04, sin campos del moto; rechazo → el motivo en la orden; los ajustes de la
      base (02/10 tienda, 03/10 moto) = los de `por-dia` en Mi cuenta, Gestión, `/dias` (suma del período) y los
      reportes; aprobar → sin revisión; tienda ↔ moto siguen en 403). Helpers del navegador probados con datos
      armados en node. En el navegador (3001, a 375 px): Mi cuenta de la tienda (01/10 "Pago en revisión: S/ 10.00 (subido el 08/12)" y PRB-04 "⏳ en revisión"; 02/10 "AJUSTE pendiente: Velox le debe a la tienda S/ 40.00"), Gestión del moto (01/10 "Pago en revisión: S/ 114.00"), las imágenes de la tienda del 01/10 y del moto del 03/10 ("AJUSTE PENDIENTE: VELOX TE DEBE S/ 6.00") y el WhatsApp de los cuatro días. Se arregló de paso la fecha de "subido el" en la imagen (traía la hora).
  - **Script de solo lectura de los días que "Difieren" (8/12, commit local): `server/scripts/listar-dias-difieren.js`.**
    Lista, por lado, los días YA PAGADOS cuya plata de hoy difiere de lo guardado (= los AJUSTES que van a aparecer):
    tienda / moto, día, "hoy da", "guardado", ajuste, quién le debe a quién y si el dueño recibe aviso (solo si
    tiene que pagar), con los totales. No escribe nada. Funciona con el esquema VIEJO (sin `estado` ni
    `caja_liquidaciones_dias`: lo detecta con `COL_LENGTH` / `OBJECT_ID`) y con el nuevo (ahí descuenta los ajustes
    aprobados y salta los días en revisión). La plata sale de `calcularOrdenCaja` (igual en `fa30881`, lo que está
    en producción) y la cuenta es la de `estadoDias`, incluido el día pagado que hoy no tiene órdenes cobrables.
    **Probado el 8/12:** en local da lo mismo que `estadoDias` para las 84 tiendas y los 16 motos (los 3 días de
    PRUEBA CAJA: tienda 02/10 − S/ 40 y 04/10 − S/ 25, moto 03/10 − S/ 6) y una copia forzada a "esquema viejo"
    da la misma lista. **En producción, ANTES de la migración 3:** copiarlo a `server/scripts/` del servidor (scp),
    correr `node scripts/listar-dias-difieren.js` desde `server/` y **borrarlo antes del `git pull`** (si queda
    como archivo sin seguimiento, el pull se frena; el pull lo vuelve a traer).
  - **Revisión final (8/12):** todas las suites juntas en verde — c29 60, c30 65, c31 107, c32 27, c27 56, c27p4 46,
    c28 64, c8 36, c8b 32, c9 8, c10 40, c12 25, c13 38, c14 43, c18 47, c19 50, c21 101, c25 22, c16 118 + script
    13 —, **CUADRA 815.50**; datos de prueba borrados, PRUEBA CAJA inactiva, 3001 apagado. **Deploy:** las tres
    migraciones de "Migraciones pendientes" en orden (la 3, después de correr `listar-dias-difieren.js`), `git
    pull`, `pm2 restart velox`. Al subir, el detalle de D-041 pasa de acá a `HISTORIAL.md`.

- **Arreglo: pagar en la Caja ya no toca el buscador ni saca al usuario de donde estaba (8/12, subido
  el 8/12, EN PRODUCCIÓN desde el 9/12; va con D-039 / D-040; solo frontend).** `js/caja.js`, `pages/caja.html`.
  - **El buscador quedaba con "admin@velox.pe" y la lista vacía.** Causa: sin `<form>`, Chrome toma toda
    la página como un formulario de login y, al ver el campo de contraseña de la ventana de pago, mete el
    usuario guardado en el último campo de texto anterior: el buscador. Ahora la contraseña va en su
    PROPIO `<form>` (`_formPasswordPagoHTML`, `onsubmit="return false"`: Enter no recarga ni confirma)
    con su usuario escondido (`autocomplete="username"`, el correo de la sesión, `readonly`) y
    `autocomplete="current-password"`; los buscadores (`caja-buscar-tienda` / `-moto`) llevan
    `autocomplete="off"`, `name` propio, sin autocorrección. **Regla:** todo campo de contraseña que no
    sea el login va en su propio form con su usuario escondido.
  - **Después de pagar, la pantalla queda EXACTAMENTE donde estaba.** Causa: la lista pide
    "Pendientes" y una tienda / un moto sin nada pendiente ya no viene del servidor: con su fila se iba
    el detalle abierto. Ahora `_filasConAbiertosCaja(lado, lista)` deja la fila de lo que está abierto
    en el MISMO lugar, con lo pendiente en cero ("saldado · Pagado"), hasta que se cierre. Y cada
    repintado de la lista pasa por `_conScrollCaja` (guarda y devuelve el scroll de la página, de la
    lista y de las tablas de adentro). El período, el día, la página y los días desplegados ya se
    conservaban (`_guardarDetalleDias`). Vale para el SÍ de un día, el amarillo, el azul, "Marcar
    pagado" de la lista, Deshacer y el pago de una orden suelta.
  - **Probado el 8/12** (3001; datos de PRUEBA CAJA con una foto antes y devueltos exactos después): a
    375 px, Tiendas con toques reales: 3 días seguidos (05, 03 y 01; en el último la tienda ya no viene
    del servidor y la fila se quedó) → después de cada uno, igual el buscador ("PRUEBA"), la tienda
    abierta, "Últimos 7 días", la página, el 01/10 desplegado y el scroll (lista 340 / 642 / 1109 y
    página 570, iguales antes y después); Deshacer y el pago de PRB-01 suelto, igual (también el
    deslizamiento de costado de la tabla de órdenes, 534 px). Motorizados a 375 px y las dos pestañas
    en PC (1280 px): 3 días seguidos cada una, iguales. La ventana: el form con el usuario escondido,
    el buscador con `autocomplete="off"`, el foco en la contraseña y Enter sin recargar. c29 60, c30 65,
    CUADRA 815.50. **No se pudo probar con una contraseña guardada en Chrome** (guardarla es el globo
    de Chrome, fuera de la página): lo prueba el usuario.

- **Caja → Motorizados: el detalle de cada moto POR DÍAS, parte 2: pantalla (8/12, subido el 8/12, EN
  PRODUCCIÓN desde el 9/12; D-040;
  usa las rutas y la migración de la parte 1, abajo).** `js/caja.js`, `pages/caja.html`.
  - **Igual que Tiendas, con el MISMO código** (se generalizó el de D-039, no se copió):
    `_LADOS_DIAS_UI.tienda` / `.moto` dicen la ruta (`tiendas` / `motorizados`), el campo del id, las
    columnas de cada día (tienda: Delivery, Cobrado · moto: **Efectivo, Yape, Su pago**), cómo se dice
    quién le paga a quién (`sentidoCorto`: tienda "nos paga / le pagamos S/ x", moto **"el moto nos
    entrega / le pagamos S/ x"**; `sentidoLargo` para la ventana), el texto del azul ("toda la deuda de
    la tienda" / **"toda la deuda del moto"**), la tabla de órdenes del día y la cola de la foto
    (`encolarFotoPagoTienda` / `encolarFotoPagoMoto`). Sobre eso, todo es una sola función con el lado:
    `_detalleDiasHTML(lado, id, nombre)`, `_pagoDiaHTML`, `_cargarDetalleDiasCaja`,
    `_cargarOrdenesDiaCaja` (con `liq=0`), `_recargarAbiertosCaja` (el refresco de 8 s de cada lista),
    `_toggleDetalleCaja`, `cajaDiasPeriodo`, `cajaDiasPagina`, `toggleDiaCaja`, `_iniciarPagoCaja`,
    `pagarDiaCaja`, `pagarRangoCaja`, `continuarPagoTienda` (la ventana con contraseña; el lado sale de
    `_pagoFotos.tipo`) y `deshacerDiaCaja`. Quedan como envoltorios de una línea:
    `toggleDetalleTiendaCaja`, `toggleDetalleMotoCaja`, `marcarTiendaPagada`, `marcarMotoPagado`,
    `_detalleTiendaHTML`, `_detalleMotoHTML`. `_pedidoDetalleCaja` busca las órdenes en los días
    abiertos de los dos lados. El estado de cada moto abierto vive en `_motoDetalles[id]` (mismo
    formato que `_cajaDetallesTienda`).
  - **El filtro de arriba de la Caja queda solo para la lista de motos** (y el "Marcar pagado" de cada
    fila, que ahora también pasa por foto + contraseña + monto). **El reporte del moto en imagen**
    ("Generar reporte dd/mm", solo admin) ya no depende del filtro de arriba: va dentro de cada día
    desplegado (`_tablaPedidosMotoHTML`, `.caja-dia-reporte`); se fueron `_reporteMotoCajaHTML` y
    `_fechaReporteMotoCaja`.
  - **Se fue "Pagos registrados"** también de Motorizados (cada día SÍ trae su comprobante): se
    borraron `_liquidacionesHTML`, `toggleFotosLiquidacion`, `_cajaLiqAbiertas`, `_diasDifierenHTML`,
    `_continuarPagoMoto` y sus estilos (`.caja-liqs`, `.caja-liq*`, `.caja-difiere-lista`).
  - **En el celular**, las tarjetas de los días son las mismas: las columnas del lado son `cd-m1…cd-m3`
    (antes `cd-del` / `cd-cob`); con 3 columnas (moto, `tr.cd-3`) la tarjeta usa cuatro columnas iguales.
  - **Suites al terminar (8/12, 3001):** c29 60, c30 65, c27 56, c27p4 46, c28 64, c8 36, c8b 32, c9 8,
    c10 40, c12 25, c13 38, c14 43, c18 47, c19 50, c21 101, c25 22, **c16 118 + script 13**; CUADRA
    815.50. Las suites c27 / c27p4 mandan la contraseña también al pagar el día del moto.
  - **Probado el 8/12** (3001, a 375 px, toques reales; cámara y colas reemplazadas SOLO en la prueba):
    el ojito del moto PRUEBA CAJA abre en Últimos 7 días con 05 (NO apagado, 1 en proceso), 03 y 02 (SÍ)
    y 01 (NO, S/ 114 nos debe), los botones "el moto nos entrega S/ 114.00"; el ojito del 01 con sus 11
    órdenes y el reporte de ese día; pagar PRB-01 sola → el 01 con S/ 20 pendiente y "S/ 94.00 ya pagado
    por orden"; NO del día → foto → ventana "El motorizado le entrega a Velox S/ 20.00" → contraseña →
    SÍ (la foto a la cola de motos) solo por S/ 20; Deshacer con motivo → NO otra vez (en la base:
    efectivo 30 + Yape 50 = lo cobrado, = la liquidación); el azul avisa "No se pagan: 05/10";
    Cancelar vuelve a las fotos; "Marcar pagado" de la lista → foto con "El moto nos entrega S/ 20.00".
    Tiendas, igual que antes (Delivery y Cobrado, sin reporte). Sin errores en consola.

- **Caja → Motorizados: el detalle de cada moto POR DÍAS, parte 1: migración + servidor (8/12, subido el
  8/12, EN PRODUCCIÓN desde el 9/12; D-040). CON MIGRACIÓN NUEVA `velox_agregar_deshacer_pago_dia_moto.sql` (en esta PC:
  `D:\courier-velox\velox_agregar_deshacer_pago_dia_moto.sql`, gitignored; aplicada en local el 8/12, dio OK y una
  segunda corrida no hace nada). En producción, con `sa`, `sqlcmd -I -f 65001` y ANTES del `git pull`:
  **sin la tabla, Caja real (pestaña Liquidez) da 500** (la lee). Toca el servidor.**
  `server/routes/caja.js`. La parte 2 (pantalla), arriba cuando esté.
  - **Migración** (no toca datos): `caja_pagos_motorizados_anulaciones` = un día de moto deshecho:
    `id_motorizado`, `fecha_dia`, copia del día (`id_liquidacion` FK, `total_entregas`, `monto_cobrado`,
    `monto_a_pagar`, `fecha_pago`), **`monto_efectivo` / `monto_yape`** (cuánto de lo cobrado era cada
    cosa), `anulado_en` (Lima), `id_usuario_anula` (FK SET NULL), `anulado_por`, `motivo`.
  - **Una sola lógica para tiendas y motos** (sin copiar): `LADOS_DIA.tienda` / `.moto` dicen de dónde
    salen las órdenes, qué columnas suma cada día (tienda: delivery, retenido · moto: efectivo, yape,
    pago), cómo se acumula lo que guarda cada día y en qué tablas. Sobre eso: `diasEnProceso`,
    `pagableDias`, `resumenPagable`, `liquidadosPorDia`, `desdeUltimos7`, **`rutaPorDia(cfg)`** (las dos
    rutas `GET /caja/tiendas/:id/por-dia` y **`/caja/motorizados/:id/por-dia`**, misma respuesta con
    las columnas de cada lado) y **`prepararPagoDias`** (la parte común de los dos `POST .../pagar`:
    contraseña con el freno, pendientes, días en proceso fuera y el monto que se vio → 409
    `montoCambio`). **`rutaDeshacerDia(lado)`** con `DESHACER_DIA` (tablas y columnas de cada lado):
    `POST /caja/tiendas/dias/deshacer` y **`POST /caja/motorizados/dias/deshacer {id_motorizado, fecha,
    motivo}`** (solo admin). Tiendas responde igual que antes (c29 sin cambios).
  - **`POST /caja/motorizados/pagar`** ahora pide **`password`** (los fallos cuentan para el freno del
    login) y acepta `monto` (409 si cambió); sigue sin liquidar días con órdenes en proceso del moto y
    devuelve `monto` y `dias_en_proceso`.
  - **Caja real:** las vías de motos (efectivo, Yape) salen de la liquidación; ahora **restan lo de los
    días deshechos** (la anulación guarda efectivo / Yape: el efectivo de las órdenes que cubría el día y
    el Yape = lo cobrado guardado − ese efectivo, así suman lo guardado). Si no, deshacer un día dejaba
    las vías por encima del neto.
  - **`/caja/tiendas/:id/detalle` y `/caja/motorizados/:id/detalle` aceptan `liq=0`**: no arman "Pagos
    registrados" (el día desplegado del detalle por días no los usa). **Arreglo de lo de ayer:** el
    `/detalle` de tiendas con `estado=todos` (el que pide el ojito de un día) leía
    `caja_pagos_tiendas_anulaciones`: sin esa migración fallaba también el ojito del día, no solo
    "Deshacer" (con `liq=0`, desde la parte 2, ya no la lee).
  - **Probado el 8/12** (3001): suite nueva c30, 65 de 65 (por-dia = el detalle día por día en pedidos,
    efectivo, Yape y su pago; columnas del moto sin las de la tienda; PRB-13 de otro moto no traba el
    01; el 05 con PRB-18 sí; 403 de tienda, visor y el moto aunque sea su id; contraseña; orden sola →
    "ya pagado por orden"; monto viejo → 409 con el nuevo; SÍ del día solo lo pendiente y sin pagar dos
    veces la orden; Caja real en el neto y en las vías; Gestión / Motorizado lo ve liquidado; azul con
    el 05 trabado y después destrabado; deshacer: 403, motivo, historial con efectivo + Yape = lo
    cobrado = lo de la liquidación, vuelve a pendiente, el neto y las vías bajan, Gestión ya no lo ve,
    409, volver a pagar; freno a los 5 fallos). Sigue c29 60 de 60.

- **Caja → Tiendas: el detalle de cada tienda POR DÍAS, parte 2: pantalla (8/12, subido el 8/12, EN
  PRODUCCIÓN desde el 9/12; usa
  las rutas y la migración de la parte 1, abajo).** `js/caja.js`, `pages/caja.html` (estilos en su
  `<style>`, como el resto de la Caja).
  - **El filtro de arriba de la Caja queda SOLO para la lista de tiendas** (y sus KPIs, Pendientes /
    Pagados / Todos, el buscador y "Marcar pagado" de cada fila) y para Motorizados, que no cambió. El
    detalle de cada tienda tiene **su propio filtro** (el componente compartido, `filtroPeriodoBarraHTML`
    con ids `caja-tper-<id>` y `cajaTiendaPeriodo.bind(null, id)` como acción: así el componente no
    cambió), que arranca en "Últimos 7 días"; cada tienda abierta guarda el suyo en
    `_cajaDetallesTienda[id] = { per, pagina, abiertos, data }`.
  - **Una fila por DÍA** (`GET /caja/tiendas/:id/por-dia`): Día, Pedidos, Delivery, Cobrado, **Pendiente
    del día** (solo lo que falta; debajo, en verde, "S/ x ya pagado por orden (N)"; si ya se pagó,
    "pagado S/ x" y el "Difiere" si corresponde) y **Pago**: NO rojo (paga el día), NO apagado con "N
    órdenes en proceso: se paga cuando se cierren", SÍ verde con la miniatura del comprobante (las demás
    fotos, con las flechas del visor), "dd/mm · quién" y, para el admin, "Deshacer"; SÍ "orden por
    orden" (todas pagadas solas); "—" sin saldo. **El ojito de cada día** despliega sus órdenes
    (`/detalle` de ese día, estado todos) con su NO / SÍ de siempre (`_tablaPedidosTiendaHTML`;
    `_pedidoDetalleCaja` las busca en los días abiertos).
  - **Paginación:** de a 15 días (`_CAJA_DIAS_POR_PAGINA`), con Anterior / "Página 2 de 4 · 50 días" /
    Siguiente; se usa en "Ver todos" y en cualquier período de más de 15 días.
  - **Arriba de los días: AMARILLO "Marcar pagado · días seleccionados (le pagamos / nos paga S/ x)"**
    (los días del período del detalle; con "Ver todos", todo) y **AZUL "Marcar pagado · toda la deuda de
    la tienda (S/ x)"**; apagados en 0; debajo, "No se pagan (órdenes en proceso): 05/10 (1 orden)".
  - **Un solo camino para pagar** (`_iniciarPagoTienda(id, nombre, rango | null, btn)`): el SÍ de un día,
    el amarillo, el azul y el "Marcar pagado" de la lista (el período de arriba): lee `por-dia` del
    rango (monto y días del motor) → el paso de foto de siempre (1 a 5, cámara o galería) → ventana
    `abrirVentanaConfirmar` "Vas a marcar pagado a X del 01/10 (o toda la deuda (del …)): S/ y", el
    sentido, los días, los que quedan afuera y **"Tu contraseña"** (`#pago-tienda-password`, con el foco)
    → `POST /tiendas/pagar` con `password` y `monto` → recién ahí las fotos a la cola
    (`encolarFotoPagoTienda`). Contraseña mal → error en rojo dentro de la ventana y el campo vacío; 429
    del freno, igual; monto que cambió (409) → vuelve a las fotos con el monto nuevo. Cancelar vuelve
    a las fotos (siguen en memoria). Se fue el `confirm()` viejo.
  - **Deshacer un día** (`deshacerDiaTiendaCaja`, solo admin): ventana con motivo obligatorio
    (`#deshacer-dia-motivo`) → `POST /tiendas/dias/deshacer`.
  - **En el celular** (hasta 768 px): el detalle queda quieto al ancho de la pantalla (`position: sticky;
    left: 0`, porque va dentro de una celda de la lista, más ancha que la pantalla) y cada día es una
    tarjeta (`.caja-dias-tabla`, solo CSS, con selectores `>` para no tocar la tabla de órdenes de
    adentro): día + NO/SÍ + ojito arriba; pedidos, delivery y cobrado; el pendiente abajo. Los botones
    van a lo ancho. En PC sigue siendo tabla.
  - Ya no se muestra "Pagos registrados" en el detalle de la tienda (cada día SÍ trae su comprobante);
    Motorizados lo sigue mostrando.
  - **Probado el 8/12** (3001, a 375 px, toques reales; cámara y cola reemplazadas SOLO en la prueba,
    para no subir al bucket real; PRB-13 desasignada durante la prueba y devuelta): el ojito de PRUEBA
    CAJA abre en Últimos 7 días con 05 (NO apagado, 1 en proceso), 04 / 03 / 02 (SÍ) y 01 (NO, − S/ 180);
    NO del 01 → foto → ventana con rango y monto → contraseña mal = error en rojo → buena = SÍ con
    "subiendo" y el aviso; Ver todos con 2 por página (para probar): Página 1, 2 y 3 de 3; el ojito
    del 01 con sus 11 órdenes en "SÍ · día liquidado"; Deshacer sin motivo = error, con motivo = NO otra
    vez; pagar PRB-01 sola → el 01 dice − S/ 90 pendiente y "− S/ 90.00 ya pagado por orden" y los dos
    botones S/ 90; AZUL → la ventana avisa "No se pagan: 05/10" y paga solo − S/ 90 del 01 (en la base:
    liquidación sin rango, PRB-01 con 1 solo pago, el deshecho con su motivo); "Marcar pagado" de la
    lista → "Lo pendiente tiene órdenes en proceso (05/10…)". En PC, tabla; Motorizados igual que antes.

- **Caja → Tiendas: el detalle de cada tienda POR DÍAS, parte 1: migración + servidor (8/12, subido el
  8/12, EN PRODUCCIÓN desde el 9/12). CON MIGRACIÓN NUEVA `velox_agregar_deshacer_pago_dia_tienda.sql` (en esta PC:
  `D:\courier-velox\velox_agregar_deshacer_pago_dia_tienda.sql`, gitignored; aplicada en local el 8/12,
  dio OK y una segunda corrida no hace nada). En producción, con `sa`, `sqlcmd -I -f 65001` y ANTES del
  `git pull`: sin la tabla, solo falla "Deshacer" de un día (el resto anda). Toca el servidor.**
  `server/freno-login.js` (nuevo), `server/routes/auth.js`, `server/routes/caja.js`. La parte 2 (pantalla),
  arriba cuando esté.
  - **Migración** (no toca datos): tabla `caja_pagos_tiendas_anulaciones` = un día de tienda deshecho:
    `id_tienda`, `fecha_ciclo`, copia de cómo estaba (`id_liquidacion` FK, `monto_cobrar`,
    `monto_devolver`, `fecha_pago`), `anulado_en` (Lima), `id_usuario_anula` (FK SET NULL),
    `anulado_por` y `motivo` (obligatorio). Índices por (tienda, día) y por liquidación.
  - **Freno compartido** (`server/freno-login.js`): el freno de intentos de `routes/auth.js` se movió SIN
    cambios (5 fallos seguidos por correo, 20 por IP en 10 min, espera de 10 min, en memoria) y suma
    `limpiarFallos` y `revisarPasswordConfirmacion(pool, sql, req, password)`: la contraseña del usuario
    de la sesión para confirmar un pago (frenado → 429; mal → suma al correo y a la IP, 400
    `passwordIncorrecta`, no 401; bien → borra la racha del correo). Login, "Cambiar contraseña" y la
    Caja comparten el mismo contador.
  - **`GET /api/caja/tiendas/:id/por-dia?desde=&hasta=`** (o `?todos=1`; sin `desde`, los últimos 7 días
    con órdenes hasta `hasta`/hoy; al revés se da vuelta). Admin y operador. Un renglón por día (también
    un día pagado que hoy ya no tiene órdenes): `pedidos`, `delivery`, `retenido`, `saldo` (en vivo),
    `pagado_por_orden` + `ordenes_pagadas` (lo guardado de las pagadas solas), `pendiente` +
    `ordenes_pendientes` (el saldo de las que faltan), `en_proceso`, `estado` (`pendiente` / `pagado` /
    `por_orden` = todas pagadas solas / `sin_saldo`) y `liquidado` (`fecha_pago`, `usuario`, `fotos` de
    su liquidación, `fotos_pendientes`, `saldo_pagado`, `difiere`). Además `pagable` (lo que paga el
    botón amarillo: el rango) y `deuda` (el azul: toda la tienda, cualquier fecha), cada uno `{monto,
    dias, desde, hasta, dias_en_proceso:[{fecha, ordenes}]}`, de `pagableTienda` (la MISMA cuenta que
    usa `/tiendas/pagar`).
  - **`POST /caja/tiendas/pagar`** ahora: **`password` obligatoria** (la de quien paga; los fallos cuentan
    para el freno del login); **no liquida días con órdenes en proceso** (con moto, igual que motos:
    `diasEnProcesoTienda`; una sin asignar no cuenta porque todavía no tiene día): los salta y los
    devuelve en `dias_en_proceso`; si no queda ninguno, 400. **Se cerró el pendiente "Marcar pagado de
    tiendas sigue liquidando días con órdenes en proceso".** `monto` opcional = el que vio quien
    confirma: si ya no coincide → 409 `montoCambio` con el nuevo (no se paga otra cosa sin avisar). Sin
    rango = toda la deuda (la liquidación va con `desde` / `hasta` NULL). Lo demás igual (solo lo
    pendiente, foto 1 a 5 por la cola, 409 por carrera).
  - **`POST /caja/tiendas/dias/deshacer {id_tienda, fecha, motivo}`** (solo admin, motivo 3 a 300): copia
    el día a `caja_pagos_tiendas_anulaciones` y deja su fila en `pagado = 0`, sin fecha ni liquidación
    (volver a pagarlo es el camino de siempre, sin chocar con `uq_caja_tienda_fecha`). Las órdenes
    pagadas solas siguen pagadas; la liquidación y sus fotos no se borran (en "Pagos registrados",
    `dias_deshechos`); Caja real deja de contar el día. 409 si no está pagado.
  - **Ojo con los datos de prueba:** el 01/10 de PRUEBA CAJA tiene PRB-13 en proceso (moto 1) y el 05/10
    PRB-18: con la regla nueva esos días no se liquidan. Las suites c27 y c27p4 desasignan PRB-13
    durante la prueba (y se lo devuelven).
  - **Probado el 8/12** (3001; usuarios de prueba): suite nueva c29, 60 de 60 (por-dia = el detalle día por
    día en pedidos, delivery, cobrado y pendiente; últimos 7 / todos / al revés; 403 de tienda, moto y
    visor; sin contraseña y mal → 400; día en proceso → 400 que lo dice; pagar una orden sola → "ya
    pagado por orden" y pendiente baja lo mismo; monto viejo → 409; SÍ del día paga solo lo pendiente y
    no paga dos veces la orden; Caja real; toda la deuda con un día en proceso → 400, sin él → la tienda
    sin deuda; deshacer: operador 403, sin motivo 400, historial, vuelve a pendiente, Caja real, "1 día
    deshecho", 409 la segunda vez y volver a pagar; 5 contraseñas mal → 429 al pagar y al entrar). Siguen
    c27 56, c27p4 46, c28 64, c8 36, c8b 32, c9 8, c10 40, c12 25, c13 38, c14 43, c18 47, c19 50,
    c21 101, c25 22, **c16 118 + script 13**, y CUADRA 815.50.


- **Filtro de períodos compartido, parte 1 (5/12, EN PRODUCCIÓN desde el 7/12; solo frontend; D-038).** Las partes 2 y 3, abajo.
  `js/filtro-periodo.js` (nuevo, `<script>` antes de `caja.js`), `js/gestion-motos.js`,
  `css/components.css`, `index.html`. Un solo componente para la barra "Últimos 7 días · Por semana ·
  Semana pasada · Por mes · Mes pasado · desde–hasta" (`filtroPeriodoBarraHTML(op)`, con "Ver todos"
  opcional), la lectura del rango (`leerRangoFiltroPeriodo(id, tipo)`: un solo día si falta uno,
  da vuelta si están al revés) y las pestañas de días con su ✓ (`pestanasDiasHTML(items)`). Los
  rangos siguen saliendo de `_rango…Cli` de `js/clientes.js` (`rangoFiltroPeriodo`), sin copia. El
  detalle de Gestión / Motorizado ya lo usa (sin cambios a la vista: probado con botones, desde–hasta
  al revés, período agrupado y pestañas).
- **Filtro de períodos compartido, parte 2: `GET /api/caja/dias?lado=tienda|moto&desde=&hasta=&id=`
  (5/12, EN PRODUCCIÓN desde el 7/12; solo lectura, sin migración). Toca el servidor.**
  `server/routes/caja.js`. Las pestañas de días de la Caja: los días del rango con órdenes en la
  Caja (las de `ordenesCaja`; en motos, solo con moto), cada uno con `pedidos` y `pendiente` (queda
  alguna orden CON saldo sin pagar, ni sola ni con su día; decisión del usuario: el ✓ es "nada
  pendiente"). Sin `desde`: los últimos 7 días con órdenes hasta `hasta` (hoy si no viene), como
  Gestión. `id` = una tienda / un moto; sin `id`, todos. Admin y operador (el moto no está en
  `RUTAS_LECTURA_MOTO`). **Probado el 5/12** (3001): suite nueva c28, 64 de 64 (día por día de
  sep–dic, todas y PRUEBA CAJA, tiendas y motos: `pedidos` = la lista de la Caja de ese día y
  `pendiente` = su detalle; últimos 7 = los 7 más nuevos; moto, tienda y visor 403).
- **Filtro de períodos compartido, parte 3: Caja → Tiendas y → Motorizados (5/12, EN PRODUCCIÓN desde el 7/12; frontend; usa la ruta de la parte 2: reiniciar el servidor). Probado por el usuario el 7/12.** `js/caja.js`,
  `pages/caja.html`, `js/filtro-periodo.js`, `css/components.css`.
  - **El mismo componente** que Gestión, con "Ver todos" (decisión del usuario: la Caja **arranca como
    antes, con todos los registros**; las pestañas aparecen al elegir un período). "Últimos 7 días" =
    los últimos 7 días con órdenes en la Caja (como Gestión). Los recuadros viejos de las dos pestañas
    se fueron (`aplicarFiltroTiendas`, `limpiarFiltroTiendas`, `filtroRapidoTiendas`,
    `…FiltroMotosCaja`); **Liquidez sigue con su filtro propio** (`_rangoPorTipoCaja`).
  - **Un solo estado para las dos pestañas** (`_cajaPer`: modo `todos` / `dias` / `periodo`, rango y
    día elegido): el período y el día se mantienen al pasar de Tiendas a Motorizados y al revés.
    `_aplicarRangoCaja` pasa el día elegido (o todo el período) a `_cajaFiltroDesde/Hasta` y
    `_motoFiltroDesde/Hasta`, que ya usaban la lista, los cuadros, el detalle, el reporte del moto y
    "Marcar pagado": **esa lógica no cambió** (mismos parámetros al servidor que antes para el mismo
    rango).
  - **Pestañas** (`_pintarDiasCaja`, de `GET /caja/dias`): "Todo el período" (elegida al cambiar de
    período) + un día por pestaña, con ✓ si no queda nada pendiente: de todas las tiendas / motos, o
    de la única cuyo detalle está abierto (lo dice la línea de abajo). Se refrescan con la lista (8 s,
    solo la pestaña visible, sin repintar si nada cambió) y al abrir / cerrar un detalle. En el
    celular la fila se desliza y la elegida queda a la vista.
  - **"Marcar pagado"** paga lo elegido y solo lo pendiente (como siempre: días liquidados y pagos por
    orden respetados). La confirmación dice el rango y el monto: "Vas a marcar pagado a PRUEBA CAJA del
    01/10 al 05/10: S/ 114.00." (un día: "del 01/10"; sin período: "de todas las fechas";
    `_rangoTextoCaja`), con el sentido y los días; en motos, además, los días con órdenes en proceso
    que no se liquidan (el monto ya los deja afuera).
  - **Probado el 5/12** (3001, a 375 px): al entrar, "Ver todos" y los cuadros = la API sin fechas
    (721 / 2982.90); desde–hasta 01/10–05/10 → pestañas Todo el período, 05, 03 ✓, 02 ✓, 01 y cuadros
    = la API de ese rango; el 01/10 (toque real en otra pestaña también) = la API de ese día; pasar a
    Motorizados conserva período y día (= su API); detalle de un solo moto → "de PRUEBA CAJA";
    confirmaciones con rango y monto; **pago real del 01/10 de una tienda → el POST mandó solo ese día
    (desde = hasta = 01/10), quedó con ✓ y el 05/10 siguió pendiente** (se deshizo después: siguen los
    3 días liquidados); "Últimos 7 días" = el rango de la API; "Ver todos" vuelve sin pestañas. Siguen
    c27 56, c27p4 46, c28 64, c8 36, c18 47, c19 50, c10 40, c12 25, c13 38 y CUADRA 815.50. Gestión /
    Motorizado, igual que antes.

- **Deploys del 5/12 y del 7/12: HECHOS. Último commit en producción: `fa30881`** (los de D-039 y D-040,
  arriba, todavía no).
  - **Deploy del 5/12/2026: HECHO en producción** (confirmado por el usuario): las dos migraciones
    aplicadas con `sa`, en orden, antes del `git pull` (`velox_agregar_almacen_etapas.sql` y
    `velox_agregar_pago_por_orden.sql`), `git pull` hasta `5b30c45` y `pm2 restart velox`. Entró:
    almacén con etapas (partes 1 a 5) y rol almacenero (D-036), pago orden por orden y comprobante
    del prepago (partes 1 a 4, D-037).
  - **Deploy del 7/12/2026: HECHO en producción** (confirmado por el usuario): `git pull` hasta
    `fa30881` y `pm2 restart velox`; online y conectado a SQL Server. Sin migración. Entró el filtro
    de períodos compartido en Gestión / Motorizado y Caja → Tiendas / → Motorizados (D-038).
  - **Qué ve cada rol (lo nuevo):**
    - **Admin:** todo; paga orden por orden y es el único que deshace un pago (con motivo).
    - **Operador:** igual, pero no deshace pagos.
    - **Almacenero:** solo la página Almacén (recibir con foto, liberar, devolver a la tienda, su
      contraseña); ningún monto; cualquier otra ruta, 403.
    - **Tienda:** en Mi cuenta, SÍ / NO de su lado (solo lectura) con el comprobante del pago a ella y
      el del prepago; no ve el comprobante del pago al moto.
    - **Motorizado:** en Gestión, SÍ / NO de su lado con su comprobante; no ve el del prepago ni el del
      pago a la tienda.
  - **Pruebas antes del push (4/12, 3001, base local; usuarios y datos de prueba borrados, PRUEBA CAJA
    otra vez inactiva):** c8 36, c8b 32, c9 8, c10 40, c12 25, c13 38, c14 43, **c16 118 + script 13**
    (contraseñas y sesiones, otra vez por el cambio en `requireAuth`), c18 47, c19 50, c21 almacén 101,
    c25 almacenero 22, c27 pago por orden 56, c27p4 46; todas sin fallas. Cuadre: **CUADRA 815.50**.
    La c25 tenía 2 fallas de la prueba (pedía liberar una salida de mañana, que desde la parte 5 da
    400 a propósito): se pasó a la salida de hoy.
  - **Ojo, base local:** la limpieza de la suite c27 borraba TODA `caja_pagos_ordenes`; el 4/12 a las
    18:07 borró un pago hecho a mano en el 3000 (C-1284, 2BLEA, lado tienda; su foto de las 18:00 quedó
    en `ordenes_fotos`). La suite ya borra solo lo suyo. Producción no se tocó.

- **Caja: pago ORDEN POR ORDEN, parte 4: Mi cuenta, Gestión / Motorizado, reportes en imagen y WhatsApp
  (4/12, EN PRODUCCIÓN desde el 5/12; sin migración, usa la de la parte 1). Toca el servidor: hay que
  reiniciarlo.** `server/caja-motor.js`, `server/routes/caja.js`, `server/routes/tiendas.js`,
  `server/routes/motorizados.js`, `js/caja.js`, `js/clientes.js`, `js/gestion-motos.js`,
  `js/motorizados.js`, `js/reporte-tienda.js`, `js/reporte-moto.js`, `css/components.css`.
  - **Motor:** exporta `SQL_PAGO_ORDEN_VIGENTE`, `SQL_COLS_PAGO_ORDEN(pre)` (las columnas `pt_*` /
    `pm_*`; `ordenesCaja` también las usa), `pagoOrdenDeFila`, `pagoOrdenParaPantalla(o, pre)` (`{fecha_pago,
    saldo (soles, lo pagado), foto_url, foto_pendiente}` o null) y `sinColsPagoOrden` (no mandar las
    `pt_*` / `pm_*` al navegador). **Cada pantalla recibe solo SU lado:** la tienda el de la tienda, el
    moto el del moto.
  - **`GET /tiendas/:id/ordenes`** (Mi cuenta): `caja.pago_orden` y `caja.fecha_pago` = su día liquidado
    **solo si no se pagó sola**. **`GET /motorizados/:id/ordenes`** (Gestión): igual, lado moto
    (`caja.pago_orden`, y ahora también `caja.fecha_pago` del día del moto, de `caja_pagos_motorizados`).
  - **Reportes** (`/caja/tiendas/:id/reporte`, `/caja/motorizados/:id/reporte`, y `/dias` / `/gestion`
    por `armarDiaMoto` / `sumarDiasMoto`): cada pedido trae `pagado_orden`; los totales,
    `pagado_por_orden` (lo guardado), `pendiente` (el saldo de las que NO se pagaron solas) y
    `ordenes_pagadas`. **Arreglo:** `liquidado.difiere` comparaba lo guardado del día con el saldo
    entero; como "Marcar pagado" guarda solo lo pendiente, ahora compara con `pendiente` (si no, un
    día con una orden pagada sola decía "Difiere" sin razón).
  - **Pantallas:** `pagoOrdenSoloLecturaHTML(k, saldo, titulo)` (`js/caja.js`) = la marca de la Caja sin
    botones: SÍ con la miniatura y "pagado dd/mm", SÍ "con el día dd/mm", o NO "pendiente"
    (`.pago-orden-no.solo-lectura`). Va debajo del Saldo en Mi cuenta (`_filaOrdenDetalle`) y de la
    Deuda moto en Gestión (`_renderTablaOrdenesDetalle`). El banner de cada día / período suma "Ya
    pagado orden por orden (N): la tienda pagó / Velox pagó S/ x" y "Pendiente: …" (`_totalesCajaCli`,
    `_gmPagadoPorOrdenHTML`). Imágenes: "✔ pagado dd/mm" debajo del saldo (tienda) o del estado (moto)
    y, debajo del saldo / neto, "Ya pagado orden por orden" + "PENDIENTE: LE DEBEMOS A LA TIENDA /
    ENTREGÁS A VELOX …" (más alto solo si hay pagadas). WhatsApp (`_cliMensajeWA`, `_gmMensajeWA`):
    "· ✔️ pagado dd/mm" en la línea de la orden y "Ya pagado orden por orden (N): nos pagaste / te
    pagamos / entregaste / Velox te pagó" + "*PENDIENTE DEL DÍA:*".
  - **Probado el 4/12** (3001): suite nueva 46 de 46 (reportes, Mi cuenta y Gestión con un pago de cada
    lado; pendiente = saldo − el de la pagada; cada lado sin el pago del otro ni columnas `pt_` / `pm_`;
    el moto sin la foto del pago a la tienda ni delivery; Marcar pagado después → guarda solo el resto
    y los reportes NO dicen "Difiere"). Siguen 56 (parte 1), 47, 50, 40, 36, 32, 25, 38 y 43, y CUADRA
    815.50. A 375 px como tienda (Mi cuenta: SÍ con miniatura que abre el visor, NO, "con el día") y
    como moto (Gestión, sin Delivery); las dos imágenes dibujadas en el navegador (no se subió nada) y
    los textos del WhatsApp. Pagos y fotos de prueba borrados.

- **Caja: pago ORDEN POR ORDEN, parte 3: comprobante obligatorio del prepago (4/12, EN PRODUCCIÓN desde el 5/12; solo frontend).** `js/camara-foto.js`, `js/motorizados.js`, `js/pedidos.js`,
  `pages/pedidos.html`, `js/exportar-pedidos.js`, `css/components.css`.
  - **Un recuadro compartido** (`js/camara-foto.js`): `comprobantePrepagoHTML(slotId, previas,
    visible)`, `pintarComprobantePrepago`, `mostrarComprobantePrepago`, `tomarComprobantePrepago`
    (`pedirFoto` con galería: captura de Yape o voucher), `tieneComprobantePrepago`,
    `revisarComprobantePrepagoEnCola` y `encolarComprobantePrepago` (a la cola, tipo
    `comprobante_prepago`). Aparece debajo de "Pago del delivery en oficina" solo con "Pre pagado"
    prendido: "Falta el comprobante del prepago" / "Comprobante listo: se sube al guardar" / "Ver
    comprobante" (abre el visor) / "está en la cola de este teléfono". Estilo `.comprobante-prepago`.
  - **Nueva orden** (`comp-prepago-nueva`, dentro de `#comp-prepago-nueva-wrap`): pre pagado sin
    comprobante → "Para marcar el delivery como pre pagado, tomá o subí la foto del comprobante." y no
    se crea; con él, `POST /ordenes` y recién con la orden creada el comprobante va a la cola. La
    ráfaga no tiene prepago.
  - **Actualizar orden** (`comp-prepago-update`): se exige solo al MARCAR el prepago
    (`_ordenActualizarEraPrepago`); un prepago de antes sin comprobante se guarda igual (dice "Falta el
    comprobante" y se le puede sumar). Va a la cola después de los PATCH, si quedó pre pagada. El moto
    no ve el bloque (como antes).
  - Los 3 tipos nuevos en `_GRUPOS_FOTOS_ORDEN` (columna Cobrado) y en `_EXPORT_COLUMNAS_FOTOS`
    ("Comprobante prepago / pago a la tienda / pago al motorizado (URL)").
  - **Probado el 4/12** (3001, a 375 px; cámara y cola reemplazadas solo en la prueba): Nueva orden
    pre pagada sin comprobante → el aviso; con él y toque real en "Registrar orden" → PAGADO / Yape y
    a la cola `comprobante_prepago` con el id nuevo; Actualizar orden de esa orden (ya pre pagada, sin
    foto) → se guarda; con la foto registrada → "Ver comprobante" abre el visor; orden post pago que
    pasa a pre pagada → frena sin foto y con foto guarda PAGADO / efectivo y encola. Órdenes de
    prueba borradas.

- **Caja: pago ORDEN POR ORDEN, parte 2: botón NO / SÍ en Caja → Tiendas y → Motorizados (4/12, EN PRODUCCIÓN
  desde el 5/12; solo frontend, usa las rutas de la parte 1).** `js/caja.js`, `js/cola-fotos.js`,
  `js/camara-foto.js`, `css/components.css`.
  - **Detalle de cada tienda / moto** (el ojito): columna de pago por pedido (`_celdaPagoOrdenHTML(p,
    lado, nombre)`): **NO** rojo (botón `.btn-pagar-orden`, solo si suma en la Caja y tiene saldo) o
    **SÍ** verde con la miniatura del comprobante (abre el visor), "dd/mm · quién" y, para el admin,
    "Deshacer". Pagada con su día: "SÍ · con el día dd/mm". Sin saldo: "—".
  - **Pagar** (`pagarOrdenCaja(idOrden, lado, btn)`): `pedirFoto({galeria: true})` (cámara o "Subir
    imagen") → ventana `abrirVentanaConfirmar` ("Pagar #C-x a la tienda / al moto: S/ y, a favor de …")
    → `POST /caja/ordenes/:id/pagar {lado, idSubida}` → recién con la respuesta bien,
    `encolarFoto(id, comprobante_pago_tienda|_moto, blob, código, idSubida)`. El `idSubida` se elige
    antes (`nuevoIdSubidaFoto()`), así el pago ya sabe cuál es su foto aunque suba después ("Comprobante
    subiendo…" hasta `velox:foto-subida`). Doble toque = un pago (botón desactivado + 409 del índice).
  - **Deshacer** (`deshacerPagoOrdenCaja`, solo admin): ventana con motivo obligatorio (3 a 300,
    `#deshacer-pago-motivo`); error del servidor (día ya liquidado) en rojo dentro de la ventana.
  - **Prepago en Caja → Tiendas:** el delivery dice "Prepagado" (con el comprobante si hay, o "sin
    comprobante") y, si Velox cobró al cliente, el retenido sale aparte como **"Le debemos S/ x"** (la
    regla de saldo de `caja-motor.js` no cambió: saldo = − retenido). Ya no sale "PAGADO" solo por
    ser prepago.
  - `encolarFoto(ordenId, tipo, blob, codigoOrden, idSubida)` acepta un `idSubida` elegido de antes;
    `pedirFoto({galeria: true})` suma "Subir imagen" (input sin `capture`).
  - **Probado el 4/12** (3001, a 375 px; cámara y cola reemplazadas solo en la prueba): NO → ventana →
    SÍ con su miniatura (abre el visor), KPI por cobrar 180 → 90; Deshacer sin motivo → error, con
    motivo → vuelve a NO y queda el historial; moto: Cancelar no paga, doble toque = 1 pago, KPI 114 →
    70; prepago con "Le debemos" que entra a 375 px. Sin errores en consola. Capturas aprobadas por
    el usuario.

- **Caja: pago ORDEN POR ORDEN + comprobante del prepago, parte 1: migración + servidor (4/12, EN PRODUCCIÓN
  desde el 5/12). CON MIGRACIÓN NUEVA `velox_agregar_pago_por_orden.sql` (en esta PC:
  `D:\courier-velox\velox_agregar_pago_por_orden.sql`, gitignored; aplicada en local el 4/12, dio OK y
  una segunda corrida no hace nada). En producción, con `sa`, `sqlcmd -I -f 65001` y ANTES del `git
  pull`: sin la tabla, TODA la Caja da 500 (`ordenesCaja` la lee). Toca el servidor.** Las partes 2 a 4
  están arriba (D-037 en `DECISIONES.md`).
  `server/caja-motor.js`, `server/routes/caja.js`, `server/routes/ordenes.js`, `server/fotos-ordenes.js`,
  `server/r2.js`, `server/routes/tiendas.js`, `server/routes/motorizados.js`,
  `server/scripts/verificar-cuadre-cajas.js`.
  - **Migración** (no toca datos): tabla `caja_pagos_ordenes` = un pago de UNA orden y un `lado`
    (`tienda` / `moto`): copia de la orden (`id_tienda`, `id_motorizado`, `fecha_ciclo` = su fecha de
    reparto), lo pagado con el motor (`saldo`, `delivery`, `retenido`, `en_mano_efectivo`,
    `en_mano_yape`, `pago_moto`, todo `DECIMAL(10,2)`), `fecha_pago` (Lima), `creado_en`, `id_usuario`
    (FK SET NULL) + `usuario_nombre`, `id_subida_foto` (el comprobante: `ordenes_fotos.id_subida`) y,
    si se deshizo, `anulado_en`, `id_usuario_anula`, `anulado_por`, `motivo_anulacion` (la fila NO se
    borra). Índice único filtrado `ux_cpo_orden_lado_vigente (id_orden, lado) WHERE anulado_en IS
    NULL` (un pago vigente por orden y lado: dos toques a la vez → 409) e `ix_cpo_fecha_pago` (Caja
    real). Imprime el resumen (pagos por orden, días ya liquidados, prepagos).
  - **Una orden queda pagada de UNA sola forma, por lado** (`ordenesCaja`, nuevo `idOrden`): sola
    (`pago_orden` / `pago_orden_moto`: `{id, saldo (céntimos, el guardado), fecha_pago, usuario,
    creado_en, foto_url, foto_pendiente}`), que manda sobre el día; o con su día (`dia_pagado` /
    `dia_pagado_moto` = el día liquidado Y no pagada sola; `dia_pagado_raw` / `_moto_raw` = el día,
    sin más). `pagado_tienda` / `pagado_moto` = cualquiera. Trae también `comprobante_prepago_url`.
    **Ojo: `dia_pagado` cambió de significado**; `filtrarPorPago` usa `pagado_tienda` / `pagado_moto`.
  - **Listas, detalle e indicadores:** "pendiente" = ni pagada sola ni su día. En "Pagados" / "Todos" una
    pagada sola suma su saldo GUARDADO (`saldoListaTienda` / `saldoListaMoto`) y el día, el suyo (que ya
    no la incluye). `saldoVivoPorDia` (el "Difiere" del día) no cuenta las pagadas solas. Cada pedido
    del detalle trae `pago` (PAGADO = ya saldada, sola o con su día; **un prepago con lo cobrado al
    cliente ya NO sale PAGADO**: Velox le debe lo retenido) y `pago_detalle` (`forma` orden / dia /
    null, fecha, quién, foto, `saldo_pagado`, `difiere`); el de tiendas, `comprobante_prepago_url`.
  - **"Marcar pagado"** (tiendas y motos) liquida solo lo pendiente, así el día guarda el resto; y dentro
    de su transacción `sinPagosPorOrdenNuevos` revisa (con bloqueo) que ninguna de esas órdenes se haya
    pagado sola mientras tanto (→ 409 "Mientras tanto se pagó sola la orden #…").
  - **`POST /api/caja/ordenes/:id/pagar {lado, idSubida}`** (admin y operador): `idSubida` (UUID) es
    obligatorio = el id con que la pantalla encola después la foto del comprobante
    (`comprobante_pago_tienda` / `_moto`). 400: no suma en la Caja, sin moto, saldo 0 ("no hay nada que
    pagar"), su día ya liquidado, día del moto con órdenes en proceso; 409: ya pagada. Dentro de la
    transacción vuelve a mirar el día con `UPDLOCK, HOLDLOCK` (`diaLiquidadoEnTx`).
    **`POST /api/caja/ordenes/:id/deshacer-pago {lado, motivo}`**: solo admin, motivo de 3 a 300; 409 sin
    pago vigente; **400 si el día (en el que se pagó o en el que está hoy la orden) ya se liquidó**.
    **`GET /api/caja/ordenes/:id/pagos`**: el historial (vigentes y deshechos, con la foto).
  - **Caja real** suma los pagos por orden por su `fecha_pago`, con lo guardado: tiendas el `saldo`; motos
    efectivo + Yape − su pago, y efectivo / Yape a las vías. Liquidez no cambia (es teórica).
    `verificar-cuadre-cajas.js`: el control de los días ya no cuenta las pagadas solas.
  - **Fotos:** tipos nuevos de `ordenes_fotos` `comprobante_prepago`, `comprobante_pago_tienda` y
    `comprobante_pago_moto` (constantes en `caja-motor.js`), carpeta R2 `comprobantes/`; solo los suben
    los gestores (`rechazoPorTipoFoto`, tope 10 por tipo). **Excepción a D-030** (un solo lugar,
    `TIPOS_FOTO_OCULTOS` en `server/fotos-ordenes.js`): la tienda no ve el comprobante del pago al
    moto; el moto no ve ni el del prepago ni el del pago a la tienda. Lo aplican `sqlFotosDeOrdenes`
    (Mi cuenta y Gestión), `GET /ordenes/:id`, `/fotos-export` y `puedeVerFotoOrden`.
  - **Probado el 4/12** (3001; usuarios de prueba; todo lo creado se borró al terminar): suite nueva
    56 de 56 sobre el 01/10 de PRUEBA CAJA (validaciones y permisos, pagar, doble toque = un pago,
    pendientes / KPIs / totales, foto que llega por id_subida, prepago con retenido pendiente, deshacer
    con motivo e historial, volver a pagar, Caja real, Marcar pagado que guarda solo el resto y no
    "Difiere", freno de deshacer, lado moto aparte con su Marcar pagado, quién ve cada comprobante).
    La plata, igual: 36, 32, 8, 40, 25, 38, 43, 47, 50 y 101, y CUADRA 815.50.

- **Almacén con ETAPAS, parte 5: "Devuelto" mandaba la orden a Asignación + Liberar recién el día de
  la salida (2/12, EN PRODUCCIÓN desde el 5/12; toca el servidor).** `server/routes/ordenes.js`,
  `js/motorizados.js`, `js/almacen.js`, `css/components.css`.
  - **La causa del bug (visto por el usuario el 2/12 en local):** el servidor del 3000 seguía corriendo
    el código de ANTES de las etapas (arrancado el 1/12 a las 15:56; la parte 1 se escribió después y
    nunca se reinició). La pantalla nueva mandaba la fecha, pero el `/devolver` viejo la ignoraba y
    dejaba la orden en proceso, sin moto y sin fecha: directo a Asignación. En la base quedó la marca:
    movimientos `entrada` (el viejo) en vez de `por_recibir`, `fecha_asignacion` NULL y sin etapa, en
    **7 órdenes reales de la base local** (C-1070, C-1092, C-1110, C-1135, C-1183, C-1194 y C-1220,
    del 2/12 entre 15:34 y 15:38); no se tocaron. El código nuevo hacía lo correcto (probado otra vez
    de punta a punta). **En producción: `pm2 restart velox` después del `git pull` (y la migración
    antes) es obligatorio.**
  - **Guardia en la pantalla:** si `/devolver` contesta bien pero sin `etapa` (= servidor sin
    reiniciar), "Devuelto" avisa "Ojo: el servidor no está actualizado (hay que reiniciarlo). La orden
    fue a Asignación sin pasar por el almacén." en vez del aviso de éxito.
  - **Todos los caminos que confirman una devolución** (botón blanco de Pendiente devolución, la columna
    de "Todos los pedidos" y "Confirmar devolución" de Actualizar orden) llaman a la MISMA
    `confirmarDevolucionOrden` → `PATCH /devolver`. `/asignar` rechaza `por_recibir` y `por_liberar`
    (400) y `SQL_ASIGNABLE` exige `almacen_etapa IS NULL` (Asignación, autoasignar y el moto).
  - **Liberar recién el día de la salida:** `liberarSalidas` solo toca las `por_liberar` con
    `fecha_reparto <= hoy` (Lima). `PATCH /:id/liberar` antes de la fecha → 400 "Sale el dd/mm: se
    libera ese día." (`saleEl`); `POST /liberar-dia` con una fecha futura → 400. En "Salidas por
    fecha" (que ya mostraba todos los días que vienen, cada uno con sus órdenes) un día que no llegó
    muestra "N ya recibidas", "Sale el mié 16/12" al lado de cada orden y los dos botones apagados
    (`.alm-dia .btn:disabled`, opacidad 0.4).
  - **Fecha de la nueva salida hasta hoy + 30** (`DIAS_NUEVA_SALIDA_ADELANTE` en el servidor,
    `_DIAS_NUEVA_SALIDA_ADELANTE` en `js/motorizados.js`; antes hoy + 7, y el usuario necesita 2
    semanas). Asignar sigue con hoy + 7 (`DIAS_REPARTO_ADELANTE`).
  - **Probado el 2/12** (3001; datos y usuarios de prueba borrados, PRUEBA CAJA otra vez inactiva): suite
    del almacén 101 de 101, con una sección nueva de punta a punta con salida hoy, mañana y en 14
    días (por recibir y no asignable; Recibido → por liberar, en almacén, no asignable; liberar
    mañana / 14 días → 400 y siguen; liberar-dia de mañana 400 y el de hoy no toca las otras; hoy
    liberada → asignable con su fecha; "llegado el día" → se liberan y van a Asignación). A 375 px
    con toques reales: blanco de C-1316 con el 16/12 → "almacén espera el paquete de PRUEBA CAJA; sale
    el mié 16/12", no está en Asignación; Recibido (cámara y cola reemplazadas solo en la prueba) →
    "Salidas por fecha": hoy (Liberar activo), mañana (Falta recibir), mié 16/12 ("Sale el mié 16/12",
    botones apagados: tocarlos no hace nada); Liberar el de hoy → aparece en Asignación y el del 16/12
    no. La plata, igual: 36, 32, 8, 40, 25, 38, 43, 47 y 50, y CUADRA 815.50.

- **Almacén con ETAPAS, parte 4: rol "almacenero" (1/12, EN PRODUCCIÓN desde el 5/12; usa el rol que
  agrega `velox_agregar_almacen_etapas.sql`; toca el servidor).** `server/middleware/auth.js`,
  `server/middleware/recortar-por-rol.js`, `server/routes/ordenes.js`, `server/routes/almacen.js`,
  `server/routes/auth.js`, `js/navigation.js`, `js/almacen.js`, `js/devolucion-tienda.js`,
  `js/usuarios.js`, `pages/almacen.html`, `pages/usuarios.html`.
  - **Servidor, lista blanca en `requireAuth`** (`RUTAS_ALMACENERO`, `rutaPermitidaAlmacenero`; un solo
    lugar por el que pasan todas las rutas, como la del moto en la Caja). Hace falta ahí porque
    **`filtroPorRol` trata a un rol desconocido como a un gestor** (le devolvería todas las órdenes).
    El almacenero llega SOLO a: `GET /auth/me`, `POST /auth/logout`, `POST /auth/mi-password`,
    `GET /almacen`, `/almacen/salidas`, `/almacen/paquetes/:id/historial`, `PATCH /ordenes/:id/recibir |
    liberar | devolver-tienda`, `POST /ordenes/liberar-dia` y las 3 rutas de subida de fotos. Todo lo
    demás → 403 "El almacenero solo tiene acceso al almacén." (también variantes con mayúsculas, `..` o
    nombres parecidos). **Una ruta nueva para él se suma a esa lista.**
  - **Fotos:** `puedeSubirFoto` (routes/ordenes.js): el almacenero sube SOLO las de devolución
    (`foto_devolucion` al recibir, `foto_devolucion_tienda` al devolver a la tienda); producto, pago,
    entrega o sin tipo → 403. `puedeTocarOrden` NO lo incluye a propósito (con eso podría escribir
    cualquier cosa de la orden). `rechazoPorTipoFoto` acepta `ROLES_ALMACEN` para las de devolución.
  - `ROLES_ALMACEN` (ordenes.js y almacen.js) = admin, operador y almacenero: recibir, liberar,
    liberar el día y **`/devolver-tienda`** (antes solo gestores). Rol válido al crear usuarios
    (`ROLES_VALIDOS`). `recortar-por-rol.js`: el almacenero tampoco recibe ningún campo de plata (sus
    rutas no los traen; es una defensa más).
  - **Pantalla:** entra directo a Almacén (`paginaInicial`), en el menú solo "Almacén" (el 🔑 del pie
    para su contraseña) y `showPage` lo devuelve a Almacén desde cualquier otra página. Panel y pestaña:
    "VeloxCourierAlmacén" / "Velox Courier - Almacén". Usuarios: rol "Almacenero (solo la página
    Almacén)" al crear y en el filtro.
  - **Almacén, pestaña nueva "Para la tienda"** (para todos los roles del almacén): lo recibido que
    vuelve a la tienda (en almacén, sin etapa, cancelado o con condición especial) con "Devuelto a la
    tienda" = el mismo `confirmarDevolucionTienda` de la página Devolución Tienda (foto de la entrega →
    PATCH → la foto a la cola). `GET /almacen` trae `condicion_especial`. `confirmarDevolucionTienda`
    repinta Almacén (`refrescarAlmacen`) y solo llama a `renderPedidos` si "Todos los pedidos" está en
    pantalla (si no, el almacenero pedía `/api/ordenes` y recibía 403).
  - **Arreglo:** volver a entrar a Almacén sumaba otro refresco de 8 s (al almacenero todo lo trae ahí):
    `initAlmacen` corta el anterior (`_almRefresco`). Medido: 3 entradas seguidas → 2 consultas en 17 s.
  - **Probado el 1/12** (3001; usuario de prueba almacenero, borrado; PRUEBA CAJA otra vez inactiva):
    22 de 22 en la API (login y `/me`; almacén, salidas e historial sin plata; Recibido con el
    movimiento a su nombre; liberar uno y el día; devolución a tienda 400 antes de recibir y 200
    después; fotos de devolución sí y de producto / pago / entrega / sin tipo 403; su contraseña;
    **403 en 42 rutas** que no son suyas, ninguna devolvió órdenes; el admin crea un almacenero; moto,
    tienda y visor siguen sin poder recibir ni liberar). A 375 px y en PC con toques reales (cámara y
    cola reemplazadas solo en la prueba): entra directo a Almacén, menú solo Almacén, ningún monto en
    pantalla, intentar Pedidos o Caja lo deja en Almacén, en la red solo `/api/almacen` y sus acciones
    (ningún 403 de fondo), Recibido (pide la foto antes), Liberar, "Devuelto a la tienda" (foto de la
    entrega), el 🔑 con su ventana. Siguen 84 (almacén), 36, 32, 8, 40, 43, 47, 50, 29 y 44, y CUADRA
    815.50. No se volvió a correr la suite de contraseñas (c16): el cambio en `requireAuth` es una rama
    que solo se activa con el rol almacenero.

- **Almacén con ETAPAS, parte 3: la página Almacén con las listas de tareas (1/12, EN PRODUCCIÓN desde el 5/12; frontend + `GET /api/almacen` con dos datos más: hay que reiniciar el servidor).**
  `pages/almacen.html`, `js/almacen.js`, `js/utils.js`, `css/components.css`, `server/routes/almacen.js`.
  - **Cuadros** (tocarlos lleva a su lista): Por recibir (con "N atrasadas" en rojo), Por liberar ("N
    salen hoy"), En almacén ("incluye N por liberar") y Con motorizados (sin los por recibir; "N sin
    ingreso"). En el celular, 2 por fila.
  - **Pestañas** (`.alm-tabs`, como las de la Caja; en el celular se deslizan y la elegida siempre
    queda a la vista; se recuerda en este navegador, `localStorage` `velox_almacen_tab`):
    - **Por recibir:** renglones (no tabla: en el celular el botón queda a lo ancho y a la vista),
      primero las atrasadas (marca roja, "Atrasada: salía hoy, mar 01/12"), después las demoradas
      (ámbar), después por antigüedad. "#C-x · cliente" (y "reintento de #C-y"), tienda · distrito,
      "Lo trae MOTO · desde hoy 17:38 · sale mié 02/12" (o "para devolver a la tienda") y
      **Recibido** (`recibirPaqueteAlmacen`): pide antes la foto de devolución (`pedirFoto`), manda
      `PATCH /recibir` y recién con la respuesta bien la encola (`foto_devolucion`); con 5 fotos ya
      registradas avisa "Esta orden ya tiene 5 fotos de devolución: se marca recibida sin foto."
      (ventana con Cancelar). Si el PATCH falla, la foto queda en memoria para el reintento
      (`_almFotoPendiente`).
    - **Salidas por fecha:** un bloque por día de nueva salida ("hoy, mar 01/12" / "mañana, mié
      02/12" / "jue 03/12"; en rojo "ya pasó"): "N órdenes · N para liberar · N sin recibir", cada
      orden con **Liberar** o "Falta recibir", y **Liberar todas (N)** (ventana: "Vas a liberar 2
      órdenes ya recibidas: pasan a Asignación. Las que todavía no volvieron quedan esperando.").
    - **Salieron con motorizado:** elige el día (hoy por defecto) → `GET /almacen/salidas`, agrupado
      por moto: "#C-x · cliente", distrito · tienda · "asignó X" y la hora.
    - **Sin ingreso (reprogramación especial):** "Lo tiene MOTO · sale … · aprobado dd/mm hh:mm por
      X" e Historial. `GET /api/almacen` trae ahora `sin_ingreso_en` / `sin_ingreso_por` (su
      movimiento) y `fotos_devolucion_total`.
    - **Inventario:** lo de antes (tabla con filtros, paquetes por moto, historial), con "Por recibir"
      / "Por liberar" en la columna Dónde.
  - El historial muestra los movimientos nuevos: "Devuelto: por recibir", "Recibido" y "Salida
    liberada".
  - `abrirVentanaConfirmar` suma `onCancelar` (se llama si se cierra sin confirmar).
  - **Probado el 1/12** (3001, a 375 px y en PC; órdenes "TST ALM *" por la API, una atrasada, una que
    salió con ALEX y una por liberar): cuadros y pestañas con sus números, la página sin deslizarse de
    costado, la pestaña elegida a la vista; Recibido con toque real (cámara y cola reemplazadas SOLO
    en la prueba, para no subir al bucket real) → la foto se pide antes y se encola después, pasa a
    por liberar; con 5 fotos: Cancelar no toca nada, confirmar la marca sin foto; Liberar todas con
    toque real → 2 a Asignación (asignables, con su fecha), las no recibidas quedan; Salieron con ALEX
    a las 17:38 con quién; Sin ingreso con quién y cuándo; historial completo. Siguen 84 (almacén),
    36, 32, 8, 40, 43, 47, 50, 29 y 44, y CUADRA 815.50. Capturas y textos aprobados por el usuario.

- **Almacén con ETAPAS, parte 2: los dos botones de Pendiente devolución (1/12, EN PRODUCCIÓN desde el 5/12; solo frontend).** `js/utils.js`, `js/pendiente-devolucion.js`, `js/motorizados.js`,
  `js/pedidos.js`, `js/filters.js`, `pages/pedidos.html`. Arregla el "Devuelto" que la parte 1 había
  dejado roto en la pantalla.
  - **Ventana compartida** `abrirVentanaConfirmar(op)` en `js/utils.js` (la usan "Sin ingreso" y
    "Devuelto"; el mismo comportamiento que la de Autoasignar): Cancelar azul con el foco (Enter
    cancela); Esc, tocar afuera y atrás del celular cierran sin hacer nada; mientras corre, todo
    desactivado ("Guardando…") y un doble toque manda una sola vez; `onConfirmar` devuelve
    `{cerrar, aviso}` o `{error}` (en rojo, la ventana sigue abierta). Más `hoyLima`,
    `fechaCortaDia` ("mié 03/12"), `fechaSalidaSiguienteLima` (la misma regla que el servidor, solo
    para mostrar), `escHTML` y `atributosOrdenVentana(o)` (datos de la orden en el botón).
  - **AMARILLO "Sin ingreso"** (`abrirSinIngreso`): sin foto ni selector de fecha. Textos:
    "Sin ingreso a almacén" · "#C-x · cliente" · "El paquete se queda con MOTO." (ausente: "Se crea la
    orden de reintento, ya asignada a MOTO.") · "Estás aprobando un pedido sin ingreso a almacén.
    ¿Confirmás?" · "Nueva fecha de entrega: mié 02/12 (salió el mar 01/12)." o, si se corrió a hoy,
    en ámbar: "Nueva fecha de entrega: hoy, mar 01/12. Salió el jue 26/11 y el día siguiente ya pasó,
    así que sale hoy." · Confirmar (amarillo) / Cancelar. Aviso: "#C-x: queda con MOTO para el
    mar 01/12 (sin ingreso a almacén)".
  - **BLANCO "Devuelto"** (`confirmarDevolucionOrden`, también el "Confirmar devolución" de
    "Actualizar orden"): sin foto. Textos: "Devuelto: vuelve al almacén" · "#C-x · cliente" · "Lo trae
    MOTO: almacén lo va a esperar como pendiente de recepción." (sin moto: "El paquete ya está en la
    oficina."; ausente: "A esta orden ya se le cobró el viaje: se crea la orden de reintento para la
    nueva salida.") · si vuelve a salir: "Fecha de la nueva salida" (sugiere la de reparto + 1, nunca
    antes de hoy; de hoy a hoy + 30, ver la parte 5) y "Hasta que almacén lo reciba y libere su salida, no aparece en
    Asignación."; cancelado / condición: "No vuelve a salir: cuando almacén lo reciba, queda para
    devolverlo a la tienda (página "Devolución Tienda")." · Aceptar / Cancelar. Avisos: "#C-x: almacén
    espera el paquete de MOTO; sale el mié 02/12", "#C-x: se creó la orden de reintento #C-y, sale el
    jue 03/12 (almacén espera el paquete)", "#C-x: almacén espera el paquete para devolverlo a la
    tienda". Se fue `_fotoDevolucionSinConfirmar` (la foto pasa a "Recibido", parte 3).
  - **Sub-estados nuevos** (`_subEstadoOrden`, "Todos los pedidos" y su filtro): "Por recibir"
    (ámbar, con quién lo trae en el `title`) y "Por liberar" (violeta). Devolución Tienda sigue
    listando solo "En almacén": un cancelado por recibir no aparece hasta que lo reciban.
  - **Probado el 1/12** (3001, a 375 px y en PC; 5 órdenes "TST ALM *" de la API, una con reparto del
    26/11): "Sin ingreso" de la del 26/11 → aviso ámbar y sale hoy; Enter, Esc (tecla real), tocar
    afuera y atrás cancelan sin tocar la orden; tocar adentro no cierra; doble toque = 1 PATCH y la
    orden sale de la lista. "Devuelto" del ausente con toque real y fecha 03/12 → reintento C-1321 por
    recibir con PRUEBA CAJA; reprogramada y cancelada → "Por recibir" en "Todos los pedidos" (y con el
    filtro), no asignables, y la cancelada fuera de Devolución Tienda. **Bug de la parte 1 arreglado
    aparte (`d01da23`):** `SELECT_ORDEN` repetía `fecha_reparto` (llegaba como arreglo y "Todos los
    pedidos" / Pendiente devolución mostraban "Error al cargar las órdenes"); la suite del almacén
    ahora lo revisa (84 de 84).

- **Almacén con ETAPAS (recepción y liberación de salidas), parte 1: migración + servidor (1/12,
  EN PRODUCCIÓN desde el 5/12). CON MIGRACIÓN NUEVA `velox_agregar_almacen_etapas.sql` (en esta PC:
  `D:\courier-velox\velox_agregar_almacen_etapas.sql`, gitignored; aplicada en local el 1/12, dio OK
  y una segunda corrida no hace nada). En producción, con `sa`, `sqlcmd -I -f 65001` y ANTES del `git
  pull`. Toca el servidor. No desplegar sin las partes 2 y 3 (la 2 ya arregló el botón "Devuelto"
  de la pantalla, que la parte 1 sola dejaba fallando).** `server/almacen.js`, `server/routes/ordenes.js`, `server/routes/almacen.js`,
  `server/routes/motorizados.js`. Las partes 2 a 5 están arriba (D-036 en `DECISIONES.md`).
  - **Migración** (no toca la carga inicial ni ningún dato: todas las órdenes que ya existen quedan
    sin etapa = libres): en `ordenes`, `almacen_etapa` (`por_recibir` / `por_liberar`, con CHECK),
    `almacen_etapa_desde` (hora de Lima) e `id_motorizado_devuelve` (FK a motorizados: el moto que
    tiene que traer el paquete); `almacen_movimientos.tipo` acepta además `por_recibir`, `recepcion` y
    `liberacion` (16 caracteres: por eso no `devolucion_pedida`); `usuarios.rol` acepta
    `almacenero` (lo usa la parte 4); índice filtrado `ix_ordenes_almacen_etapa`. Imprime el resumen
    (órdenes por etapa, movimientos por tipo, usuarios por rol).
  - **Etapa encima de la custodia** (`server/almacen.js`): `SQL_CUSTODIA_CALCULADA` NO cambió (es la
    regla de la carga inicial). `sincronizarCustodia` aplica la etapa: "por_recibir" = el paquete
    sigue con el moto (`id_motorizado_devuelve`, aunque la orden ya no tenga moto); y si la orden sale
    del libro (entregada, anulada, a la tienda, traspasada) le borra la etapa. Va de a 500 ids.
    Constantes: `LIBERAR_ORDENES_NUEVAS = false` (decisión del usuario: las nuevas van directo a
    Asignación; con `true`, `etapaOrdenNueva` las deja "por_liberar" al crearlas sin moto) y
    `DIAS_ESPERA_RECEPCION = 1`.
  - **`PATCH /ordenes/:id/devolver {fechaReparto}`** (botón BLANCO, ya sin foto): reprogramado / no
    entregado → en proceso, sin moto, con la fecha de la nueva salida (hoy … hoy + 30 desde la parte 5) en
    `fecha_asignacion` y etapa `por_recibir` (movimiento `por_recibir`, "Nueva salida el dd/mm");
    ausente → el reintento nace con esa fecha y `por_recibir` (la original traspasada: un paquete);
    cancelado / condición especial → sin fecha, `por_recibir` ("Vuelve para devolverlo a la
    tienda"). Sin moto (el paquete ya está en la oficina) → directo a `por_liberar` (o sin etapa si
    no vuelve a salir). La condición de "sigue pendiente" va en el WHERE: dos a la vez → 409.
  - **`PATCH /ordenes/:id/recibir`** ("Recibido", `ROLES_ALMACEN`): `por_recibir` → `por_liberar` si
    vuelve a salir, o sin etapa (cancelado / condición: queda en almacén para Devolución Tienda).
    Movimiento `recepcion` moto → almacén. La foto de devolución la saca la pantalla ANTES y entra a la
    cola recién con la respuesta bien (parte 3; mismo tope de 5).
  - **`PATCH /ordenes/:id/liberar`** y **`POST /ordenes/liberar-dia {fecha}`** (solo las ya
    recibidas de ese día; las que no volvieron no se tocan): etapa NULL, movimiento `liberacion`.
    Recién ahí la orden es asignable.
  - **Asignación:** `SQL_ASIGNABLE` exige `almacen_etapa IS NULL` y `/asignar` responde 400 ("El almacén
    todavía no recibió / liberó…"). La fecha de la nueva salida se conserva al asignar.
  - **`/devolver-tienda`:** 400 si el almacén todavía no lo recibió.
  - **`PATCH /ordenes/:id/sin-ingreso`** (botón AMARILLO): la fecha ya no la manda la pantalla (si la
    manda, se ignora): `fechaSalidaSiguiente` = fecha de reparto + 1, **nunca antes de hoy**
    (`ajustada: true` si se corrió a hoy). Devuelve `fechaReparto`, `fechaRepartoAnterior` y
    `ajustada`. Nota del movimiento: "Sale el dd/mm con el mismo moto".
  - **`SELECT_ORDEN`** trae `almacen_etapa`, `fecha_reparto` y `motorizado_devuelve`. **`GET
    /api/almacen`** trae por paquete `etapa`, `etapa_desde`, `dias_etapa`, `fecha_salida`, el moto
    que lo trae y `alerta` (`atrasada` = por recibir con su salida hoy o antes; `demora` = más de
    `DIAS_ESPERA_RECEPCION` días esperando). **`GET /api/almacen/salidas?fecha=`** (sin fecha, hoy):
    los paquetes que pasaron de almacén a un moto ese día, con hora, moto y quién.
  - Borrar un motorizado revisa también `id_motorizado_devuelve`.
  - **Probado el 1/12** (3001; "TST ALM *" y usuarios de prueba, borrados; PRUEBA CAJA otra vez
    inactiva): la suite del almacén pasada al flujo nuevo, 83 de 83 (Devuelto sin fecha / ayer / 8
    días → 400; por recibir sin moto pero "con el moto", no asignable; Recibido → por liberar con
    `recepcion`; moto y tienda 403; cancelado y cambio por recibir → Devolución Tienda 400 hasta
    recibirlo; ausente con reintento por recibir y un paquete; liberar uno y el día (2 de 3, la no
    recibida queda); alertas atrasada y demora; salidas del día; sin ingreso de una que salió hace 5
    días → hoy, ajustada; anular borra la etapa; sin moto → directo por liberar; rollback). La plata,
    igual: 36, 32, 8, 40, 43, 47, 50, 29 y 44, y CUADRA 815.50.

- **DEPLOY DEL 1/12/2026 (madrugada): HECHO en producción.** Confirmado por el usuario:
  `velox_agregar_almacen.sql` corrida en el servidor (dio OK, **1848 movimientos de `carga_inicial`**) y
  `git pull` hasta `2ce096d`. **Último commit en producción: `2ce096d`.** Entró todo lo que estaba
  subido: el lote del 19 al 25/11 (D-024 a D-031), "Cambiar contraseña" (D-032), los reportes por fila
  (D-033), Autoasignar con confirmación (D-034), el libro ALMACÉN con "Sin ingreso", el importador con
  custodia y `sincronizar-custodia.js` (D-035) y la "Hora asig." como HH:mm. El código de D-032 lee
  `usuarios.token_version` en cada pedido: `velox_agregar_sesiones_password.sql` también está
  aplicada (confirmado por el usuario: `COL_LENGTH('usuarios','token_version') = 4`). **`velox_agregar_almacen.sql` ya NO se
  toca:** lo nuevo del almacén va en migraciones aparte. Queda probar en el servidor `node
  scripts/reset-admin.js` por SSH con una terminal real.

- **Almacén: el importador de Excel y los scripts registran la custodia + "Hora asig." como HH:mm
  (1/12, EN PRODUCCIÓN desde el 1/12; sin migración). Toca el servidor: hay que reiniciarlo.**
  `server/scripts/importar-ordenes-excel.js`, `server/scripts/sincronizar-custodia.js` (nuevo),
  `server/scripts/datos_prueba_cajas.sql`, `server/scripts/borrar_datos_prueba_cajas.sql`,
  `server/routes/ordenes.js`, `js/ordenes-pendientes.js`.
  - **Importador:** cada orden llama a `sincronizarCustodia(tx, [id], { nota: 'Importada del Excel' })`
    dentro de SU transacción (si una fila falla, no queda ni la orden ni su custodia). La custodia sale
    de la misma regla que las rutas: el Excel solo trae ENTREGADO / REPROGRAMADOS / CANCELADO, así que
    entregada → `cliente` (sin movimiento), reprogramada / cancelada con moto → `moto` y sin moto →
    `almacen` (movimiento "entrada", con su `id_paquete`). Una orden sin asignar entraría como
    `almacen / sin_asignar`, pero hoy el Excel no la trae. **Ya no hace falta correr la migración
    después de importar.** De paso, el código arranca en MAX + 1 con base 0 (C-1 con la tabla vacía),
    como `insertarConCodigoNuevo`: se fue el pendiente "arranca en 1000".
  - **Revisión de todo lo que escribe en `ordenes`:** las 18 escrituras de `routes/ordenes.js` y la de
    `reasignaciones.js`: las que mueven el paquete (estado, motorizado, `devuelto`, `devuelto_tienda`,
    condición especial, altas) pasan por `sincronizarCustodia`; las otras (contacto, observaciones,
    `/completo`, `/completar-datos`, medio de pago, `datos_pendientes`) no cambian dónde está.
    `limpiar_ordenes_y_caja.sql` ya alcanza a `almacen_movimientos` (saca las FK del esquema).
    `limpiar_ordenes.sql` sigue OBSOLETO. Los `.sql` viejos de carga (`insertar_julio*`,
    `velox_datos_v3.sql`) no registran custodia: si se volvieran a usar, después
    `sincronizar-custodia.js --aplicar`.
  - **`scripts/sincronizar-custodia.js` (nuevo):** lista las órdenes sin custodia (o sin `id_paquete`);
    con `--aplicar` se la registra con `sincronizarCustodia` (la MISMA regla, no una copia en SQL),
    todas en una transacción, nota "Registrada por sincronizar-custodia.js". Para lo que entra por SQL
    directo: `datos_prueba_cajas.sql` ahora lo pide al final.
  - **`borrar_datos_prueba_cajas.sql`** se había roto con el almacén (la FK de `almacen_movimientos`
    frenaba los DELETE de las órdenes PRB y del moto): ahora borra antes ese historial.
  - **"Hora asig."** (Todos los pedidos y Pendiente devolución, la misma fila `_filaOrdenPedido`)
    mostraba "1970-01-01T16:56:00.000": `hora_asignacion` es TIME y `mssql` la manda como fecha.
    `SELECT_ORDEN` ahora la devuelve como `'HH:mm'` (`CONVERT(varchar(5), …, 108)`). Es la ÚNICA
    columna TIME de la base; las DATETIME2 que se muestran ya salían con `CONVERT` o se formatean en
    el navegador. Ojo: pese al nombre es la hora de CREACIÓN (ver D-018).
  - **Probado el 1/12** (base local; datos borrados): importar un Excel con una fila de estado inválido →
    se deshizo todo (333 órdenes y 72 movimientos, igual que antes); el bueno (4 órdenes) → entregada en
    cliente, reprogramada y cancelada con el moto, reprogramada sin moto en almacén, cada una con su
    paquete, sin crear tiendas ni motos, y `sincronizar-custodia.js` sin nada pendiente. 2 órdenes
    insertadas por SQL → el script las lista y con `--aplicar` quedan en almacén / sin_asignar (con su
    movimiento) y en cliente. `borrar_datos_prueba_cajas.sql` con ROLLBACK al final: borra las 18 PRB
    y el moto sin chocar con la FK (no se corrió de verdad: cambiaría los ids de PRUEBA CAJA). Horas: las
    38 órdenes con hora llegan como HH:mm y ninguna de 15 rutas trae "1970"; a 375 px, C-1276 en
    Pendiente devolución dice 11:07 (antes "1970-01-01T11:07:00.000") y Todos los pedidos ("Ver
    todos", 333 filas) y la ventana "Pendiente" también. Siguen 56, 40, 32, 50 y 47.

- **Libro ALMACÉN, parte 4: página "Almacén" (1/12, EN PRODUCCIÓN desde el 1/12; frontend + un
  arreglo chico en `server/almacen.js`: hay que reiniciar el servidor).** `pages/almacen.html` y
  `js/almacen.js` (nuevos), `index.html`, `js/navigation.js`, `css/components.css`, `server/almacen.js`.
  - **Menú** "Almacén" (`#nav-almacen`, ícono `ti-packages`) entre Devolución Tienda y Motorizados,
    solo admin y operador (`_aplicarPermisosPorRol` lo esconde al resto y `showPage` manda al visor a
    Pedidos; el servidor da 403).
  - **Cuadros** (tocarlos filtra): En almacén, Con motorizados y "Más de N días" (N =
    `DIAS_ALERTA_ALMACEN` del servidor, hoy 3; "más de" = días > N; los "sin dato" de la carga inicial
    no cuentan). Cuentan paquetes, no órdenes.
  - **Tabla** (un paquete por fila; filtros solo en ese navegador): Código (y "reintento de #C-x"),
    Tienda, Destinatario, Distrito, Motivo, Dónde (Almacén / el moto), Desde, Días (en rojo y con
    marca a la izquierda si pasa de N; "sin dato" si no se sabe) e Historial. Filtros: buscador
    (palabras en cualquier campo, sin tildes), dónde, motivo, tienda y el chip "Más de N días".
  - **Paquetes por motorizado:** cada moto con sus paquetes (código · motivo · días), los "Sin ingreso"
    en amarillo y los viejos con borde rojo; tocar uno abre su historial.
  - **Historial** (ventana; Esc, afuera y atrás la cierran): las órdenes del paquete y cada movimiento
    (tipo, de → a, fecha y hora, código, moto, motivo, nota y quién).
  - Refresco cada 8 s; si nada cambió no se repinta.
  - **Arreglo en el servidor:** el movimiento de un "Sin ingreso" llevaba la nota "Antes con X" aunque
    el moto no cambiaba; ahora esa nota sale solo si de verdad cambió de moto.
  - **Probado el 1/12** (3001; a 375 px y en PC): cuadros 25 / 52 / 1 con los datos de prueba (52 = 47
    de la carga inicial + 5 de prueba, el ausente y su reintento cuentan 1), filtros y cuadros que
    filtran (52 + 25 = 77), "Sin ingreso" encuentra C-1316 y "C-1321 reintento de C-1318", las 2
    ausentes sin reintento para revisar, por moto con 2 sin ingreso y 1 de más de 3 días, historial con
    las 2 órdenes y los 2 movimientos, Esc / atrás / afuera lo cierran; la página no se desliza de
    costado. La API de la parte 2 otra vez: 56 de 56. Datos y usuarios de prueba borrados, PRUEBA CAJA
    (tienda y moto) otra vez inactivos, y el libro quedó con los 72 movimientos de la carga inicial.
  - **Ojo, SQL a mano:** un UPDATE de `ordenes` necesita `QUOTED_IDENTIFIER ON` (ya pasaba por el
    índice de `fecha_reparto`; ahora también por `ix_ordenes_custodia_activa`): con `sqlcmd`, siempre
    `-I`. La app (`mssql`) ya lo tiene.

- **Libro ALMACÉN, parte 3: columna "Sin ingreso" en Pendiente devolución (1/12, EN PRODUCCIÓN desde el 1/12;
  solo frontend, usa la ruta de la parte 2).** `pages/pendiente-devolucion.html`,
  `js/pendiente-devolucion.js`, `js/pedidos.js`, `css/components.css`.
  - Columna "Sin ingreso" al lado de "Devuelto": `_filaOrdenPedido(o, { sinIngreso: true })` agrega
    la celda (`_celdaSinIngreso`); "Todos los pedidos" sigue con sus 15 columnas. Botón **amarillo**
    "Confirmar" (`.btn-sin-ingreso`, los tonos ámbar de `base.css`) solo en reprogramado, no
    entregado y ausente sin devolver, con moto y sin condición especial (`_sinIngPermitido`, el
    servidor lo vuelve a revisar); en los demás "—" (cancelado y condiciones con el aviso "tiene que
    volver a la tienda").
  - Ventana del sistema (`abrirSinIngreso`, el mismo patrón que la de Autoasignar): "#código ·
    cliente", "El paquete se queda con X" (en un ausente, además "Se crea la orden de reintento, ya
    asignada a X"), "Estás aprobando un pedido sin ingreso a almacén. ¿Confirmás?" y **Fecha de
    reparto** (mañana por defecto, de hoy a hoy + 7, `_SIN_INGRESO_DIAS_ADELANTE`). Cancelar azul y
    con el foco (Enter cancela); Esc, tocar afuera y atrás del celular cierran sin hacer nada.
    Confirmar → `PATCH /ordenes/:id/sin-ingreso`; mientras corre, todo desactivado ("Guardando…") y
    Esc / afuera sin efecto (doble toque = un solo PATCH). Error → en rojo dentro de la ventana, que
    queda abierta; 409 o "ya no está pendiente" → cierra, avisa y repinta. Bien → aviso "#C-x: queda
    con X para el dd/mm (sin ingreso a almacén)" y la orden sale de la lista.
  - **Probado el 1/12** (3001, a 375 px y en PC; 5 órdenes "TST ALM *" creadas por la API: reprogramado,
    no entregado, ausente, cancelado y cambio entregado): botón amarillo en las 3 que corresponden y
    "—" en las otras 2; Enter, Esc (tecla real), tocar afuera y "atrás" cierran sin cambiar nada; tocar
    adentro no cierra; doble toque en Confirmar = 1 PATCH, la reprogramada queda en proceso con el mismo
    moto para mañana y sale de la lista; ausente con fecha fuera de rango → el error del servidor en la
    ventana, con el 04/12 → copia C-1321 con el mismo moto ese día y la original traspasada; en la base,
    los movimientos `sin_ingreso` con quién. "Todos los pedidos" sin la columna; sin errores en consola.

- **Libro ALMACÉN, partes 1 y 2: migración + servidor (1/12, EN PRODUCCIÓN desde el 1/12. CON
  MIGRACIÓN `velox_agregar_almacen.sql` (aplicada en local el 1/12, dio OK; en esta PC:
  `D:\courier-velox\velox_agregar_almacen.sql`, gitignored). En producción va ANTES del `git
  pull`, con `sa` y `sqlcmd -I -f 65001` (sin `-f 65001` los acentos del resumen salen rotos): sin
  las columnas, crear / asignar / cerrar / devolver órdenes da 500. Toca el servidor: `pm2
  restart velox`.** Las partes 3 (columna "Sin ingreso") y 4 (página Almacén) están arriba. `server/almacen.js` (nuevo), `server/routes/almacen.js` (nuevo), `server/routes/ordenes.js`,
  `server/routes/reasignaciones.js`, `server/routes/motorizados.js`, `server/server.js`.
  - **Migración:** en `ordenes`, `custodia` (`almacen` / `moto` / `cliente` / `tienda` /
    `traspasada` / `sin_paquete` / `anulada`, con CHECK), `custodia_motivo` (sin_asignar, asignado,
    reprogramado, no_entregado, ausente, cancelado, cambio, recojo, escoge_talla, sin_ingreso,
    ausente_sin_reintento, devuelto, recojo_pendiente), `custodia_desde` (DATETIME2(0), hora de Lima;
    NULL = "sin dato") e `id_paquete` (BIGINT: la primera orden de la cadena `reprogramado_de`).
    Tabla `almacen_movimientos` (id_paquete, id_orden FK, creado_en, tipo `carga_inicial` /
    `entrada` / `salida` / `cambio_moto` / `sin_ingreso` / `traspaso` / `correccion`, de, a, motivo,
    id_motorizado FK, id_usuario FK **ON DELETE SET NULL** + `usuario_nombre` (el nombre queda si se
    borra el usuario), nota) e índice filtrado `ix_ordenes_custodia_activa`. **Carga inicial** (solo
    filas con `custodia` NULL): la custodia se deduce del estado de hoy, `custodia_desde` queda NULL
    y solo lo que está en almacén o con un moto lleva UN movimiento `carga_inicial`; no se inventa
    historia. Apaga el trigger `trg_ordenes_update` durante la carga (si no, todas las órdenes
    quedarían "editadas hoy") dentro de la transacción. Al final imprime 4 resúmenes (paquetes por
    custodia, órdenes por custodia y motivo, paquetes por moto, movimientos). Una segunda corrida no
    hace nada. Local: 25 paquetes en almacén (23 sin asignar + C-1095 y C-1240, ausentes sin
    reintento), 47 con motos, 3 traspasadas, 72 movimientos. El importador de Excel ya registra la
    custodia solo (1/12, ver arriba); para órdenes cargadas por SQL directo, `node
    scripts/sincronizar-custodia.js --aplicar`.
  - **Un paquete, no una orden:** el reintento de un ausente hereda el `id_paquete` de la original y
    la original pasa a `traspasada` (se le sigue cobrando, pero ya no es paquete). La página cuenta
    `id_paquete` distintos.
  - **Regla única (`server/almacen.js`):** `SQL_CUSTODIA_CALCULADA` (la misma regla que la carga
    inicial de la migración: si se cambia una, se cambia la otra) calcula la custodia desde el estado
    de la orden; `sincronizarCustodia(tx, ids, {idUsuario, tipo, motivo, nota})` la compara con la
    guardada y, si el paquete cambió de manos, escribe el movimiento (el cambio de moto sin cambio de
    custodia se detecta con el moto del último movimiento → `cambio_moto` con "Antes con X"); volver
    de algo cerrado (desanular, corregir un estado) = `correccion`. **Siempre en la misma
    transacción que el cambio de la orden** (`enTransaccion(pool, fn)`): si una falla, no se guarda
    ninguna. Lo llaman `POST /ordenes`, `/rafaga`, `/estado`, `/resolver`, `/asignar`, `/devolver`,
    `/devolver-tienda`, `/sin-ingreso` y aceptar una reasignación. **Una ruta nueva que cambie
    estado, motorizado, `devuelto` o condición especial hace lo mismo.** `DIAS_ALERTA_ALMACEN = 3`.
  - **Reglas de custodia:** sin asignar → almacén; asignada → moto; entregada → cliente (sale);
    reprogramado / no entregado / ausente / cancelado → siguen con el moto hasta "Devuelto";
    cancelado devuelto → almacén hasta Devolución Tienda (→ tienda, sale); cambio / escoge-talla
    entregado → el moto trae lo devuelto (moto), "Devuelto" → almacén, Devolución Tienda → sale;
    recojo en reparto → `sin_paquete` aunque esté asignado, entregado → moto; anulada → sale.
  - **`PATCH /ordenes/:id/sin-ingreso {fechaReparto}`** (admin / operador): solo reprogramado, no
    entregado y ausente sin devolver, con moto activo y sin condición especial (cancelado y
    condiciones → 400: tienen que volver a la tienda). Fecha entre hoy y hoy + 7. Reprogramado / no
    entregado → `en-proceso` con el MISMO moto, ese día, `devuelto + 1`; ausente → la copia de
    reintento (`crearReintentoAusente`, la misma que usa "Devuelto") nace asignada a ese moto ese
    día. La condición de "sigue pendiente" va en el WHERE del UPDATE (dos a la vez → 409). Movimiento
    `sin_ingreso` con quién y cuándo; el motivo `sin_ingreso` se mantiene mientras la orden siga en
    reparto con un moto; `custodia_desde` NO cambia (el moto lo tiene desde antes). No toca la plata.
  - **`GET /api/almacen`** (admin / operador): un renglón por paquete en almacén o con un moto (con
    `codigo_original` si es un reintento, días desde `custodia_desde`, motorizado solo si lo tiene un
    moto) + `dias_alerta`. **`GET /api/almacen/paquetes/:id/historial`**: sus órdenes y movimientos.
    Sin plata. Visor, tienda y moto: 403.
  - Borrar un motorizado para siempre ahora revisa también `almacen_movimientos`. Borrar un usuario,
    no (FK con SET NULL). `limpiar_ordenes_y_caja.sql` ya alcanza a `almacen_movimientos` (saca los
    dependientes por FK).
  - **Probado el 1/12** (3001; órdenes "TST ALM *" y usuarios de prueba, borrados; la tienda y el moto
    PRUEBA CAJA se activaron durante la prueba y volvieron a inactivos): 56 de 56 en la API (crear,
    asignar, mismo moto sin movimiento, cambio de moto, reasignación aceptada, reprogramado → Devuelto,
    ausente + sin ingreso = un paquete con la copia en el mismo moto mañana, no entregado + sin ingreso,
    validaciones de fecha, permisos, cancelado / cambio / recojo, ausente + Devuelto, anular y volver,
    **rollback**: con un trigger de prueba que hace fallar el movimiento, `/asignar` y `/sin-ingreso`
    dan 500 y la orden queda igual, sin copia; GET y historial). La plata, igual: siguen 36, 32, 8, 40,
    43, 47 y 50, y c12 / c13 con los 11 días de c18 (29 y 44); el cuadre de las cajas, CUADRA 815.50.

- **"Autoasignar todos" al final de Asignación y con confirmación (1/12, `d288318`, EN PRODUCCIÓN desde el 1/12;
  solo frontend, sin servidor ni migración: basta recargar la app).** `pages/asignacion.html`,
  `js/asignacion.js`.
  - **Dónde:** salió de al lado del título y quedó en un pie al final de la página
    (`#bloque-autoasignar`, después de las dos listas, también en el celular), como botón secundario
    (`btn` con borde, ya no `btn-primary`) y con una línea que explica qué hace. El motorizado sigue
    sin verlo (`initAsignacion` esconde el bloque entero).
  - **Confirmación** (`abrirConfirmarAutoasignar`, ventana propia del sistema, no `confirm()`):
    "Estás por autoasignar N pedidos sin asignar. ¿Estás conforme?". N = los mismos que toma
    `autoAsignar()` (sin motorizado y sin datos por completar). "Cancelar" es el azul y queda con el
    foco (Enter cancela); Cancelar, Esc, tocar afuera o el botón atrás del celular (entrada propia en
    el historial, como el visor) cierran sin hacer nada; solo "Confirmar" llama a `autoAsignar()`,
    que **no cambió**. Mientras corre, los dos botones se desactivan ("Asignando…") y Esc / afuera no
    cierran: un doble toque manda una sola vez. N = 0: no abre la ventana y avisa "No hay pedidos sin
    asignar" (o, si solo quedan con datos por completar, que esos se asignan a mano). Sin motorizados
    activos, el aviso de siempre.
  - **Probado el 1/12** (3001; 3 órdenes de prueba TST-AA-* copiadas de PRB-01 y usuarios de prueba,
    borrados; las 23 sin asignar de local tienen datos por completar y no se tocaron): a 375 px el
    botón queda debajo de las dos listas y con borde; la ventana dice "3 pedidos"; Esc (tecla real),
    tocar afuera, Cancelar y "atrás" cierran sin asignar (siguen 3), tocar dentro de la ventana no la
    cierra; Confirmar con doble toque → 3 PATCH `/asignar` (una sola corrida), botón "Asignando…"
    desactivado y Esc sin efecto mientras corre; las 3 quedaron en ANDRE, AMIEL y ALEX. N = 0 en los
    dos casos, con su aviso y sin ventana. En PC: el botón abajo a la derecha, "Cancelar" con el foco
    y Enter cancela. El moto no ve el bloque.

- **Reporte en imagen del motorizado con la columna "Tu pago" (30/11, `a554422`, EN PRODUCCIÓN desde el 1/12; sin
  migración). Toca el servidor: hay que reiniciarlo.** `server/routes/caja.js`, `js/reporte-moto.js`,
  `js/reporte-tienda.js` (solo constantes), `js/gestion-motos.js`.
  - **Servidor** (`armarDiaMoto`, el de `GET /caja/motorizados/:id/reporte`): cada pedido trae además
    `cobrable` y `pago_adicional` (la parte adicional de su pago, `pago_moto_adicional`, solo si le
    genera pago; `ordenesMotosPeriodo` ahora la lee). `pago_moto` ya venía (= `pago_moto_total` = base
    + adicional, del motor). **Nada del delivery de la tienda** en el JSON (probado con el admin y con
    el moto; `recortar-por-rol.js` sin cambios).
  - **Imagen** (`dibujarReporteMoto`): **1200 px** (`_REP_ANCHO_MOTO`) y filas de 84
    (`_REP_ALTO_FILA_MOTO`); se borraron `_REP_ANCHO` y `_REP_ALTO_FILA` de `reporte-tienda.js` (ya no
    los usaba nadie). Columnas: Cliente (nombre y, debajo, `#código · distrito · tienda`: el distrito
    antes que la tienda, así si no entra se recorta la tienda), Estado, Cobró (igual que antes) y **Tu
    pago** (en verde; debajo "+S/ 2.00 adicional" o "S/ 2.00 de descuento", como en el de la tienda;
    "—" si la orden no le genera pago). El recuadro "VELOX TE PAGA" dice "Tu pago del día (suma de
    'Tu pago')". Medido con S/ 1000 en Cobró y en Tu pago, "No entregado" y "S/ 1000.00 de
    descuento": ≥ 35 px entre columnas.
  - **WhatsApp del moto** (`_gmMensajeWA` + `_gmLineaOrdenWA`): ahora lleva una línea por orden, igual
    que la imagen (estado, "cobraste S/ x (efectivo / Yape)" o por qué no, y "tu pago S/ x (+adicional
    / descuento)" o "tu pago —"), antes de los totales de siempre.
  - **Probado el 30/11** (3001; usuarios de prueba borrados): 50 de 50 en la API en 9 días de 7 motos
    (32 adicionales, 3 descuentos, 8 sin pago): las sin pago en 0, la suma de "Tu pago" = "Velox te
    paga", cada fila = base + adicional de la orden, = Caja → Motorizados orden por orden y en total,
    el JSON sin delivery ni margen (admin y moto), el moto ve lo mismo que el admin, otro moto y la
    tienda 403. Siguen 36, 40, 32 y 47. A 375 px en el visor y en recortes a tamaño real: la imagen
    de un día real (moto 24, 20/10: 20 órdenes, S/ 121) y el caso extremo, nada pisado; el texto del
    WhatsApp con los mismos montos por orden. **No se subió ninguna imagen.**

- **Reporte en imagen de la tienda con "Delivery" y "Cobrado" por fila (30/11, `f115590`, EN PRODUCCIÓN desde el 1/12;
  sin migración). Toca el servidor: hay que reiniciarlo.** `server/routes/caja.js`,
  `js/reporte-tienda.js`, `js/clientes.js`.
  - **Servidor** (`GET /caja/tiendas/:id/reporte`): cada pedido trae además `adicional` (la parte
    adicional de su delivery, `monto_adicional`; 0 si no es cobrable) y `medio_por_definir`; los
    totales traen además `delivery_por_cobrar` (el delivery que entra en el saldo, sin los
    prepagados) y `delivery_prepagado` (`c.prepago` del motor). `delivery` (todo el cobrable, igual
    que Caja → Tienda) sigue. Así **Delivery − Cobrado = Saldo** fila por fila y en los totales, con
    la cuenta de `calcularOrdenCaja`; el navegador no calcula nada.
  - **Imagen** (`dibujarReporteTienda`): ahora de **1200 px** (`_REP_ANCHO_TIENDA`; la del moto sigue
    en 1080 con `_REP_ANCHO`) y filas de 84 (`_REP_ALTO_FILA_TIENDA`). Columnas: Cliente (nombre y,
    debajo, `#código · distrito`), Estado (etiqueta y el método debajo, en chico: se juntaron
    Distrito / Método / Estado), **Delivery** (monto; debajo "+S/ 2.00 adicional" en ámbar o "S/ 3.00
    de descuento" si el adicional es negativo; prepago → "Pagado" en verde y "S/ 10.00 prepago"
    debajo; no cobrable → "—"), **Cobrado** (lo que tiene Velox con Efectivo / Yape / Pago Velox
    debajo; Pago tienda → "—" con "lo tiene la tienda"; medio por definir → "—" con la nota en
    ámbar; sin cobro o no cobrable → "—"; `_repNotaCobrado`) y Saldo. Totales: "Delivery cobrable"
    (= `delivery_por_cobrar`, la suma de la columna), "Delivery ya pagado por adelantado (no entra en
    el saldo)" solo si hay, "− Cobrado al cliente" y "SALDO DEL DÍA = DELIVERY − COBRADO". Columnas
    medidas con "S/ 1000.00" en los tres montos y "− S/ 1000.00" en el saldo: ≥ 26 px entre ellas.
  - **WhatsApp** (`_cliMensajeWA`): cada orden lleva lo mismo que la imagen (delivery con adicional /
    descuento o "pagado (S/ 10.00 prepago)", cobrado o "— (lo tiene la tienda)", y su saldo); los
    totales dicen "Delivery cobrable" (la suma de la columna) y, si hay, el delivery ya pagado aparte.
  - **Probado el 30/11** (3001; usuarios de prueba borrados): 47 de 47 en la API en 11 días de 8
    tiendas (con 29 adicionales, 3 prepagos y 9 Pago tienda): en cada fila Delivery − Cobrado =
    Saldo, los totales = suma de las columnas, Delivery cobrable − Cobrado = Saldo, y igual a Caja →
    Tienda (ej. 01/10 de PRUEBA CAJA: la Caja dice delivery 110 = 80 cobrable + 30 prepagado, −
    cobrado 260 = − 180); tienda y moto siguen con 403. Siguen 25 (WhatsApp) y 38 (Clientes). A
    375 px en el visor: la imagen real de dos días y un caso extremo (S/ 1000 en todas las columnas,
    nombre largo, descuento de S/ 1000): montos completos, nada pisado. El reporte del moto sigue en
    1080. **No se subió ninguna imagen** (el bucket es el real).

- **Cambiar contraseña + cierre de sesiones + freno de intentos (29/11, `e413eb3` + ajuste del
  freno por IP `7253fa3`, EN PRODUCCIÓN desde el 1/12; D-032).
  CON MIGRACIÓN: `velox_agregar_sesiones_password.sql` (aplicada en local el 29/11, dio OK; en esta
  PC: `D:\courier-velox\velox_agregar_sesiones_password.sql`, gitignored: hay que copiarla al
  servidor).
  En producción va ANTES del `git pull`: sin las columnas, `requireAuth` falla en TODOS los
  pedidos (lee `usuarios.token_version`) y nadie puede usar el sistema. Toca el servidor: `pm2
  restart velox`.** `server/password.js` (nuevo), `server/scripts/reset-admin.js` (nuevo),
  `server/middleware/auth.js`, `server/routes/auth.js`, `js/usuarios.js`, `js/utils.js`,
  `js/login.js`, `js/validators.js`, `index.html`, `pages/usuarios.html`, `css/layout.css`.
  - **Migración:** `usuarios.token_version INT NOT NULL DEFAULT 0` y
    `usuarios.password_cambiado_en DATETIME2(0) NULL` (hora de Lima). No toca datos.
  - **Cierre de sesiones:** el JWT lleva `tv` (= `token_version` al emitirlo; `emitirCookieSesion`)
    y `requireAuth` lo compara en cada pedido (ya releía el usuario, no suma consultas): distinto
    → 401 `{ sesionCerrada: true }`, y `js/utils.js` manda a `login.html?motivo=password` ("Tu
    contraseña se cambió y se cerró esta sesión…"). Un token sin `tv` (de antes del deploy) vale
    0: nadie queda afuera al desplegar. `guardarPasswordNueva` (en `routes/auth.js`) guarda el
    hash, sube `token_version` y pone la fecha; lo usan los tres caminos.
  - **Cambiar MI contraseña** (todos los roles, admin incluido): botón 🔑 al lado de "Cerrar
    sesión" en el pie del menú (`abrirMiPassword`) → ventana con actual, nueva, repetir y
    "Contraseña cambiada por última vez: dd/mm/aaaa hh:mm" (de `GET /auth/me`) → **`POST
    /auth/mi-password`** `{passwordActual, password, passwordRepetida}`. Siempre pide la actual;
    cierra las demás sesiones y a esta le da cookie nueva (sigue abierta). Errores con 400 (un 401
    manda al login). El pie del menú ahora parte en dos renglones (`flex-wrap`): usuario con 🔑 y
    salir arriba, "Hoy: …" abajo.
  - **El admin resetea la de otro** (`PATCH /auth/usuarios/:id/password`, el "Resetear contraseña"
    de Tiendas / Usuarios): sin la actual, y **cierra todas las sesiones de ese usuario** (se fue
    el pendiente opcional de "cortar las sesiones al resetear"). La propia por esa ruta (cualquier
    rol) pide la actual. `GET /auth/usuarios` trae `password_cambiado_en` y la página Usuarios lo
    muestra debajo del último acceso.
  - **Regla única** (`errorPasswordNueva` en `server/password.js`; la misma en
    `validarPasswordFuerte` de `js/validators.js`): 10 a 128 caracteres, al menos una letra y un
    número, **nada que contenga "velox2026"** (sin importar mayúsculas), y distinta de la actual.
    Vale al cambiar la propia, al resetear, al crear un usuario y en el script. Se fue la regla
    vieja (8+ con mayúscula, minúscula, número y símbolo). Las aleatorias de "Resetear contraseñas"
    (12 caracteres) ya la cumplen. `hashPassword` / `verifyPassword` se movieron sin cambios de
    `routes/auth.js` a `server/password.js` (mismo PBKDF2).
  - **Freno de intentos** (reemplaza al de 10 por IP en 15 min). Al llegar al tope → 429 "Probá de
    nuevo en N minutos" por **10 minutos**, aunque después pongan la buena:
    - **Por correo: 5 fallos seguidos.** Un login bueno de ese correo borra la racha; una racha sin
      fallos por 10 min se olvida. La contraseña actual mal puesta en "Cambiar contraseña" también
      cuenta.
    - **Por IP: 20 fallos en 10 minutos** (ventana desde el primero; ajuste del 29/11: en la
      oficina varios usuarios comparten el wifi y uno que se equivoca 5 veces no tiene que
      bloquear a todos). Un login bueno **no** borra la cuenta de la IP: si no, alguien con su
      propia cuenta podría ir limpiándola entre intentos contra otras.
    En memoria (se reinicia con `pm2 restart`); `MAX_FALLOS_CORREO` / `MAX_FALLOS_IP` en
    `routes/auth.js`. La IP es la **última** de
    `X-Forwarded-For` (la que agrega Nginx; las anteriores las inventa el cliente). Aceptado por
    el usuario: alguien puede bloquear un correo ajeno 10 minutos a propósito.
  - **Recuperación por SSH, sin clave maestra ni nada en la web:** `cd server && node
    scripts/reset-admin.js correo@velox.pe` pide la nueva dos veces **sin mostrarla** (terminal en
    modo crudo), aplica la misma regla, guarda con el mismo hash y cierra todas las sesiones de ese
    usuario. Sirve para cualquier usuario; no reactiva a uno desactivado (lo avisa).
  - **Probado el 29/11** (3001; usuarios de prueba de los 5 roles, borrados; ningún usuario real
    tocado): 113 de 113 en la API (por rol: dos sesiones, 7 rechazos con su mensaje sin cerrar
    nada, cambio válido, la otra sesión y la cookie vieja → 401 `sesionCerrada` también en otras
    rutas, la vieja no entra y la nueva sí; reseteo del admin que echa al moto y no al admin;
    permisos; crear usuario con la regla; freno por correo desde 5 IPs, racha que se borra, y
    "actual" mal 5 veces → 429 sin cerrar la sesión). Con el ajuste de la IP, 118 de 118: en el
    mismo wifi, el que se equivocó 5 veces queda bloqueado y otro usuario entra; con 19 fallos de
    la IP entra, con el 20 la IP queda bloqueada (desde otra IP entra); 15 fallos + un login
    bueno + 5 fallos = bloqueada. Script: 13 de 13 con
    la entrada por tubería (rechazos sin cambiar nada, válido → sesión afuera, la contraseña no
    aparece en la salida). A 375 px como moto: 🔑, la ventana con la fecha, el aviso de
    "velox2026", guardar → "Se cerraron tus sesiones en los demás equipos", la otra sesión afuera
    y la del navegador sigue; al revés, el navegador echado al login con el aviso; el freno en el
    formulario de login. En PC como admin: Usuarios con la fecha. Siguen pasando 43, 38, 25, 40,
    8, 32 y 36. **Falta probar el script en una terminal real por SSH** (el modo sin eco solo
    corre con terminal; acá se probó por tubería).

- **LOTE DEL 19 AL 25/11: EN PRODUCCIÓN desde el 1/12 (deploy hasta `2ce096d`).** Último commit en
  producción: `bc30158`. **Sin migración.** Deploy: revisar que el `.env` del servidor tenga
  `DB_PASSWORD` (sin eso ya no arranca, D-028) → `git pull` → `pm2 restart velox` (toca el
  servidor) → abrir `https://sistema.veloxcourierperu.com/server/package.json` y ver 404. Motos y
  tiendas tienen que recargar la app. Nada del lote escribe en la base al arrancar. **Si el usuario
  ya desplegó parte del lote**, el `git pull` trae además el arreglo del encabezado del detalle de
  la tienda (`b138c92` lo había dejado vacío). Entra (detalle de cada uno más abajo y en
  `DECISIONES.md`, D-024 a D-029):
  - Cambios chicos del 19/11: ráfaga que vuelve a "Todos los pedidos" con confirmación (`783802a`,
    `4a09622`), "Por cobrar" en 0 (`b4dbf95`), chip "Sin asignar" (`b8e786b`), tabla de
    Motorizados en el celular (`742ef2b`).
  - "Gestión / Motorizado": lista, detalle, historial, WhatsApp y marca de enviado (`040aa95`,
    `16e1b62`, `2e2137a`; D-024).
  - Cambio 6, visor de imágenes (`37df5bb`; D-025). Cambio 7, nombre del panel por rol (`7981ac8`).
  - Cambios 8 y 8b, autogestión del moto y datos por rol (`d481b61`, `b138c92`); Cambio 9, tarifas
    y búsqueda por id (`fa7fb17`, `6d3ab30`); Cambio 10, recorte del margen (`b3a30a2`) (D-026, D-027).
  - Cambio 11, lista blanca de archivos y `db.js` sin contraseña (`17d9c1b`), y fuera del repo los
    scripts con contraseñas (`31b71ea`; D-028).
  - Subidos después, el mismo 25/11: el WhatsApp del reporte a las tiendas y el arreglo del
    encabezado (`b0b53cc`), y Clientes / Tiendas con el motor de la Caja (`624077b`; D-029).
  - Y al final del 25/11: fotos en las tablas de órdenes de Clientes / Tiendas y Gestión /
    Motorizado con la regla "si ves la orden, ves sus fotos" (`b053e95`; D-030), la tienda entra
    directo a "Mi cuenta" (`b2f2019`; D-031) y KPIs en 2 columnas en el celular (`99642c2`; D-031).
  - **Antes del push final** (25/11) pasaron todas las pruebas de API del lote contra el 3001:
    fotos 43, Clientes = Caja 38, WhatsApp de tiendas 25, margen 40, tarifas 8, datos por rol 32,
    autogestión del moto 36 (222 de 222), y los archivos del servidor siguen dando 404.
- **KPIs y cuadros en 2 columnas en el celular (25/11, `99642c2`, subido el 25/11; solo CSS, basta
  recargar la app).** `css/responsive.css` (bloque al final, hasta 768 px).
  - **El problema:** Clientes (4 KPIs), Caja → Liquidez (4), Caja → Tienda y → Motorizados
    (`.caja-kpis-tiendas`, 5), Evidencias (5 + las tarjetas `.evidencia-grid`, 4) y Tarifas (5)
    fijan las columnas en el HTML (`style="grid-template-columns:…"`) o en el `<style>` de la
    página, y eso le ganaba a las reglas del celular: a 375 px los cuadros se salían de pantalla
    (la página entera se deslizaba de costado).
  - **Ahora:** hasta 768 px, `.metrics` y `.evidencia-grid` van en `repeat(2, minmax(0, 1fr))
    !important` (como `.resumen-dia`); los cuadros que tienen etiqueta, monto y nota sueltos (sin
    `.metric-body`) van apilados (`flex-wrap` + `flex-basis: 100%`); el número de Evidencias baja
    a 22 px; un monto solo se parte si no entra en su renglón (`overflow-wrap: break-word`; con
    `anywhere` se partía letra por letra). "Todos los pedidos" (que hasta 480 px iba en 1 columna)
    también queda en 2. En PC y tablet, sin cambios.
  - **Probado el 25/11** (3001): un recorrido automático a 375 px que busca elementos fuera de
    pantalla, cuadros desbordados y montos partidos, por todas las páginas de admin (con las 3
    pestañas de la Caja, el detalle de una tienda y el de un moto), operador, tienda (con "Mi
    cuenta" en un período) y moto (con Gestión en un período): antes, 11 cuadros fuera de pantalla
    en Clientes, Caja, Evidencias y Tarifas; después, ninguno. En PC, las mismas 4 / 5 columnas.
- **La tienda entra directo a su detalle: "Mi cuenta" (25/11, `b2f2019`, subido el 25/11; solo
  frontend, sin servidor ni migración: basta recargar la app; D-031).** `js/clientes.js`,
  `pages/clientes.html`, `js/navigation.js`.
  - `initClientes` → si el rol es tienda, `_initMiCuentaTienda(id_tienda de la sesión)`: título
    "Mi cuenta" (subtítulo "Tu saldo con Velox y tus órdenes, día por día"), esconde los KPIs
    (`#cli-kpis`) y la lista con Exportar (`#card-clientes-lista`), y pinta el detalle de siempre
    (`renderDetalleTienda`) en `#detalle-tienda-root`, que ahora también está en
    `pages/clientes.html` (vacío y oculto para los gestores), arriba de "Lógica de saldo". Sin el
    refresco de 8 s de la lista. En el menú, `#nav-clientes` dice "Mi cuenta" para la tienda.
  - `renderDetalleTienda`: sin "← Volver" para la tienda. Sin ninguna orden, la tienda ve los
    filtros de período y "Todavía no tenés órdenes con Velox…" (los gestores siguen con "Sin
    órdenes registradas."). Las pestañas son los últimos 7 días **con órdenes** (como para el
    admin), así que ese mensaje sale solo si no tiene ninguna orden.
  - Admin, operador y visor: sin cambios (lista, Ver detalle, Volver). El id es solo pantalla: el
    servidor ya filtra por el `id_tienda` del token.
  - **Probado el 25/11** (3001; usuarios de prueba y una tienda vacía "TST C15 VACIA", borrados):
    a 375 px y en PC, la tienda entra a su detalle sin lista, KPIs, Exportar ni Volver, "Mes
    pasado" = 18 órdenes y − S/ 290 con 2 días liquidados, Evidencias → "Mi cuenta" vuelve a su
    detalle; la tienda vacía ve el mensaje y los filtros ("Por mes" → "Sin órdenes en este
    período"); el admin, igual que antes.
- **Fotos en las tablas de órdenes de Clientes / Tiendas y Gestión / Motorizado (25/11,
  `b053e95`, subido el 25/11; sin migración; D-030). Toca el servidor: hay que reiniciarlo.**
  `server/fotos-ordenes.js` (nuevo), `server/routes/tiendas.js`, `server/routes/motorizados.js`,
  `server/routes/ordenes.js`, `js/motorizados.js`, `js/clientes.js`, `js/pedidos.js` (comentario).
  - **Servidor:** `GET /tiendas/:id/ordenes` y `GET /motorizados/:id/ordenes` devuelven en cada
    orden `fotos = [{tipo, url}]` (orden de subida). **Una sola consulta por pantalla** con el
    MISMO `WHERE` y los mismos parámetros que la de las órdenes (`sqlFotosDeOrdenes(where)` +
    `agruparFotos`): la tienda y el moto usan el id del token, así nunca reciben fotos ajenas.
    `foto_producto_url` de la tienda ahora sale de esa lista (se fue la subconsulta por fila).
  - **Regla nueva de fotos, una sola en todo el servidor: si ves la orden, ves todas sus fotos**
    (todos los tipos, todos los roles, con el alcance de `filtroPorRol`). Cambió también
    `puedeVerFotoOrden` (ruta de la foto local: el visor y la tienda ya no reciben 403; la tienda,
    todas las de sus órdenes; el moto, también las de devolución), `POST /fotos-export` (se fue
    `tiposFotoVisiblesExport`) y `GET /ordenes/:id` (`fotos` para todos los roles). Antes: tienda
    solo la del producto, visor ninguna, devolución solo gestores. `recortar-por-rol.js` sin cambios.
  - **Pantalla:** `iconosFotosOrdenColumna(o, columna)` (`js/motorizados.js`, al lado de
    `_GRUPOS_FOTOS_ORDEN`, que ahora tiene `columna`): Código = producto (y cualquier tipo sin
    columna), Estado = entrega, cambio, reprogramado, ausente, cancelado, no entregado y
    devoluciones (primero la del estado actual, `_FOTOS_DEL_ESTADO`), Cobrado = evidencia del
    pago. Un ícono azul por columna con el número si hay varias (las demás, nodos ocultos); sin
    fotos, nada. Cada `<tr>` lleva `data-visor-grupo`: las flechas del visor pasan por todas las
    fotos de la orden. Lo usan `_filaOrdenDetalle` (Clientes: pestañas y período) y
    `_renderTablaOrdenesDetalle` (Gestión / Motorizado). **Un tipo de foto nuevo lleva su
    `columna` en `_GRUPOS_FOTOS_ORDEN`.** "Todos los pedidos" sigue con `_iconoFotoProducto`.
  - **Probado el 25/11** (3001; 14 fotos de prueba apuntando al logo, en órdenes de PRUEBA CAJA,
    de otro moto y de otra tienda; usuarios admin, operador, visor, tienda y moto; todo borrado):
    43 de 43 en la API (cada rol recibe exactamente las de lo que ve: tienda 12 con las de otro
    moto en su tienda, moto 10 sin las de otro moto, nada de la tienda 64; día y período; 403 de
    siempre; export y `GET /:id` con la misma regla; recorte de plata igual) y siguen 38, 25, 40,
    8, 32 y 36. A 375 px y en PC: admin y tienda en Clientes (día y período) y admin y moto en
    Gestión: íconos solo donde hay foto, ausente abre "Foto de ausente · #PRB-10 · 2 de 3" y las
    flechas recorren producto / ausente / reprogramado; mismos números de plata.
- **WhatsApp del reporte a las tiendas, recuperado y rehecho (25/11, `b0b53cc`, subido el 25/11;
  va en el mismo deploy). Toca el servidor: hay que reiniciarlo. Sin migración.**
  `js/clientes.js`, `server/routes/caja.js`.
  - **La causa (bug de `b138c92`):** en el encabezado del detalle de la tienda quedó
    `… + botonesReporte… + _sesionEsTiendaCli() ? '' : (…Enviar resumen…) + '</div>' + …` sin
    paréntesis. El `+` va antes que `? :`, así que todo lo anterior era la condición (un texto, o sea
    verdadera) y la línea entera valía `''`: **para todos los roles** desaparecían el encabezado
    (nombre, Volver, botones del reporte, "Enviar resumen"), los 5 cuadros y el banner del saldo.
    Revisado el resto del lote: era el único ternario sin paréntesis dentro de una suma de textos.
    **Regla: un `cond ? a : b` dentro de una suma de textos va siempre entre paréntesis.**
  - **Ahora, igual que Gestión / Motorizado (D-024):** botón verde por tienda en la lista (columna
    WA) con el día del filtro, y "Enviar reporte dd/mm" en cada pestaña de día del detalle
    (`_cliBotonWA`); con un período (lista o detalle agrupado), apagado o con el aviso "el reporte es
    de un día". `enviarReporteTiendaWA(idTienda, fecha, btn)`: lee `GET /caja/tiendas/:id/reporte`
    (los números del motor, `calcularOrdenCaja`: los mismos de Caja → Tienda y de la imagen), arma el
    mensaje (`_cliMensajeWA`: cada orden con cliente, distrito, estado y su delivery / cobrado si
    cuenta en la Caja; totales del día: delivery, cobrado al cliente y saldo; liquidado si lo está; y
    la URL de la imagen). Sin imagen: el admin la genera antes (`_repGenerarYSubir`); el operador
    manda la que hay o recibe "lo tiene que generar un admin". La pestaña de WhatsApp se abre con el
    toque. Marca ✓ por tienda **y día** en este navegador (`localStorage` `velox_wa_tiendas`, 60
    días; reemplaza a `velox_wa_enviados`, que era solo "hoy"). La tienda no ve nada de esto.
    `GET /caja/tiendas/:id/reporte` pasó a admin **y operador** (como el de motos); generar sigue
    solo admin. Se borraron `_construirMensajeResumenTienda` (la regla vieja), `enviarResumenWP`,
    `enviarResumenRapidoWP` y la marca vieja.
  - **Probado el 25/11** (servidor en el 3001; admin, operador, tienda y moto de prueba, borrados; a
    "PRUEBA CAJA" se le puso un teléfono de prueba y se le sacó): 25 de 25 en la API, el reporte =
    Caja → Tienda pedido por pedido y en totales en 9 días de 6 tiendas (incluidos 2 días pagados, con
    su liquidado), permisos (admin y operador leen; tienda y moto 403; el operador no sube). A 375 px:
    lista con un día (activo) y con período (apagado), mensaje completo (14 órdenes, S/ 110 / 260 /
    −180, URL de la imagen), ✓ guardada por tienda y día; detalle con su encabezado de vuelta,
    "Enviar reporte" por pestaña, toque real; día sin imagen → el admin la genera (simulado, para no
    subir al bucket real); operador: con imagen manda, sin imagen avisa, no genera, cierra la pestaña
    y no marca; tienda sin WhatsApp (y con su encabezado de vuelta). El admin ve todo lo escondido a
    tienda y moto (Evidencias, Gestión con Delivery / Generar / Ver imagen / Actualizar, Actualizar
    orden con montos, Tarifas, Asignación libre) y las pruebas de API anteriores siguen (40, 8, 32,
    36). `window.open` se reemplazó solo en la prueba: falta ver que WhatsApp abra en un celular real.
  - Los cuadros y el banner de Clientes / Tiendas, que seguían con la regla vieja, pasaron al motor
    en el punto de abajo.
- **Clientes / Tiendas con el motor de la Caja (25/11, D-029; subido el 25/11 junto con el
  de arriba). Toca el servidor: hay que reiniciarlo. Sin migración.** `server/routes/tiendas.js`,
  `js/clientes.js`, `pages/clientes.html`.
  - **Servidor:** `GET /tiendas/resumen` (lista y KPIs) ya no suma con SQL la regla vieja
    (entregado / ausente, delivery − cobrado): trae las órdenes del período y las pasa por
    `calcularOrdenCaja`; devuelve por tienda los conteos de siempre + `delivery`, `retenido` y
    `saldo` (se fueron `por_cobrar` / `por_devolver`). `GET /tiendas/:id/ordenes` (detalle) devuelve
    en cada orden `caja = { cobrable, prepago, delivery, retenido, saldo, fecha_pago }` (`fecha_pago` =
    el día de esa orden ya se liquidó, de `caja_pagos_tiendas`). Se sacaron de esa respuesta
    `pago_velox`, `pago_velox_metodo` e `id_motorizado` (solo hacían falta para el cálculo).
  - **Navegador: no calcula plata.** Solo suma `o.caja` en céntimos (`_totalesCajaCli`) y pinta:
    fila de cada orden (delivery con "+adicional" / "prepagado", cobrado = lo que tiene Velox, saldo),
    bloque de cada día y del período (con "Día liquidado el dd/mm" / "N días liquidados"), totales
    generales, la lista y los KPIs (total a cobrar = suma de saldos positivos por tienda, a devolver =
    negativos). Se borraron `_calcularStatsTienda` (sin uso) y todos los `_ec` / `delivery_total` /
    `monto_cobrado` / `monto_producto` del archivo. "Cobrado" pasó a "Cobrado (lo tiene Velox)" y
    "Costo delivery" a "Delivery cobrable"; la tarjeta "Lógica de saldo" explica la regla nueva.
  - **Igual que el reporte, en vivo:** un día ya liquidado se muestra con lo que dan hoy sus
    pedidos y la marca de liquidado. La Caja muestra el saldo guardado y "difiere" si alguien editó
    una orden después del pago (ej. PRB-15, 02/10): solo en ese caso no coinciden.
  - **Probado el 25/11** (servidor en el 3001; usuarios de prueba borrados): 38 de 38 en la API con
    los mismos 9 días de 6 tiendas que el WhatsApp: lista = Caja (delivery, cobrado, saldo), detalle
    = Caja en totales y orden por orden, la marca de liquidado, 3 períodos (octubre de PRUEBA CAJA y
    de la tienda 64, y sep–nov) y la tienda = el admin en su fila y en la `caja` de cada orden, sin
    pago al moto. Siguen pasando 25 (WhatsApp), 40, 8, 32 y 36. A 375 px como admin y como tienda:
    lista del 01/10 − S/ 180, octubre − S/ 290, la pestaña del 01/10 S/ 110 / 260 / "se le debe S/
    180" (antes 100 / 430 / 330), cada orden con su saldo, "Día liquidado el 05 Oct 2026" en 02 y
    03/10, período con "2 días liquidados"; los mismos números para los dos roles, sin errores.
- **PENDIENTE — ROTAR CONTRASEÑAS** (quedaron en el historial de git, que se pudo bajar del sitio
  hasta este deploy): **la de la base de la app (`velox_app`) ya se cambió en producción el 25/11** (confirmado por el usuario el 29/11). Quedan: la de `sa`, la del admin si sigue siendo la del script de creación, y las de tiendas y motos que sigan con la contraseña de fórmula (Tiendas / Usuarios → "Resetear contraseñas"). Detalle en el Cambio 11, abajo.
- **Scripts con contraseñas, fuera del repo** (25/11): `velox_crear_usuario_admin.sql` y
  `velox_crear_usuarios_motorizados.sql` se sacaron con `git rm --cached` (siguen en esta PC) y
  `.gitignore` ignora `velox_crear_usuario*.sql`. Ninguno corre al arrancar el servidor. Los demás
  `.sql` versionados no tienen contraseñas ni hashes (`velox_sqlserver.sql` solo define la columna).

- **Cambio 11 — el servidor ya no publica los archivos del proyecto (25 de noviembre de 2026,
  subido el 25/11, en producción desde el 1/12; sin migración). Toca el servidor: hay que reiniciarlo.**
  - **El problema:** `server.js` hacía `express.static` de la raíz del proyecto: sin login se bajaban
    `server/` (código, `db.js` con la contraseña de respaldo de la base), `.git/` (todo el
    repositorio con su historial), los `.md`, los `.sql`, `iniciar_velox.bat` y las fotos de
    `server/uploads_local/`. Solo `.env` daba 404.
  - **Ahora (lista blanca en `server.js`):** `CARPETAS_PUBLICAS = css, js, pages, img` (con
    `dotfiles: 'deny'`, sin índice de carpeta) y `PAGINAS_PUBLICAS = index.html, login.html`, más
    `/` → `index.html`. Todo lo demás, 404. No hay favicon, manifest ni otra carpeta que la app use
    (`video/` está vacía). **Una carpeta pública nueva se suma a esa lista.**
  - **`server/db.js`:** sin contraseña de respaldo. Si falta `DB_PASSWORD` en `.env`, avisa "Falta
    DB_PASSWORD en server/.env" y corta (`process.exit(1)`). **Antes del deploy: revisar que el
    `.env` del servidor tenga `DB_PASSWORD`**, si no, PM2 no levanta.
  - **Probado el 25/11** (3001): 28 pedidos sin sesión dan 404 (`/server/db.js`, `/.git/config`,
    `/.git/HEAD`, `/CLAUDE.md`, `/velox_sqlserver.sql`, `/package.json`, `/credenciales_tiendas.md`,
    `/server/.env`, `/.env`, `/node_modules/…`, `/server/uploads_local/` y variantes con `..`,
    `%2e%2e`, `%2f` y mayúsculas); `/`, `/index.html`, `/login.html`, css, js, pages, el logo y
    `/api/ping` dan 200. Login por el formulario; operador (11 páginas), moto (5) y tienda (3) sin
    ningún archivo fallido ni error. Las pruebas de API de los cambios 8 a 10 siguen pasando (36, 32,
    8, 40). `DB_PASSWORD` vacío → el aviso y salida 1.
  - **Secretos que quedaron en el historial de git (no se reescribió):** el commit inicial
    `b25d376` (9/6/2026) tenía `server/.env` y `.gitignore/.env` (`.gitignore` era una carpeta) con
    `DB_SERVER`, `DB_DATABASE`, `DB_PORT`, `DB_USER` y **`DB_PASSWORD` = la misma del respaldo de
    `db.js`**; `966cbd4` (12/7) tenía `credenciales_tiendas.md` (160 tiendas) y
    `credenciales_motorizados.md` (17 motos) con correo y contraseña de fórmula. Se sacaron en
    `6098508` (15/7), pero siguen en el historial. Los `.sql` versionados
    (`velox_crear_usuario_admin.sql`, `velox_crear_usuarios_motorizados.sql`) tienen la contraseña
    del admin y la fórmula en texto y sus hashes; `CLAUDE.md` / `DECISIONES.md` la nombran. **No**
    aparecen en ninguna versión: `JWT_SECRET`, claves de R2 ni otras contraseñas.
  - **PENDIENTE — rotar (lo hace el usuario):** **la de la base de la app (`velox_app`) ya se cambió en producción el 25/11** (confirmado por el usuario el 29/11). Quedan: la de `sa`, la del admin si sigue siendo la del script de creación, y las de tiendas y motos que sigan con la contraseña de fórmula (Tiendas / Usuarios → "Resetear contraseñas"). Revisar si el repositorio de
    GitHub es público. `JWT_SECRET` y las claves de R2
    no hace falta rotarlas: no están en el historial y `server/.env` nunca se sirvió (daba 404).

- **Cambio 10 — ni la tienda ni el moto reciben con qué calcular el margen (25 de noviembre de 2026,
  subido el 25/11, en producción desde el 1/12; sin migración). Toca el servidor: hay que reiniciarlo.**
  - **Servidor, un solo lugar:** `server/middleware/recortar-por-rol.js` (montado en `server.js`
    antes de todas las rutas de `/api`) reemplaza `res.json` y le quita a TODA respuesta, a cualquier
    profundidad, los campos prohibidos del rol (`CAMPOS_PROHIBIDOS`): **motorizado** sin
    `delivery_base`, `delivery_total`, `monto_adicional`, `monto_producto` (cobrado − delivery lo
    delataría), `delivery` (el de `caja`), `precio_delivery`, `margen`; **tienda** sin
    `pago_moto_base / _adicional / _total`, `pago_moto`, `pago_motorizado`, `saldo_moto`, `margen`.
    Admin, operador y visor, sin tocar. Así cubre órdenes, detalle, Caja, reasignaciones y cualquier
    ruta nueva. **Un campo nuevo con plata de la tienda o del moto se suma a esa lista.**
  - **Pantallas:** Gestión / Motorizado del moto sin la columna Delivery y "Especial" = "Sí" sin el
    monto (`_renderTablaOrdenesDetalle(…, { sinDelivery })`). "Actualizar orden" del moto esconde
    Valor producto, Delivery base y Adicional (`#celda-producto-update`, `#fila-delivery-update`);
    los campos quedan vacíos en la página porque el guardado los lee, y `/completo` ya usaba los
    montos de la base para el moto (probado: guardar no cambia nada). Evidencias: el moto sin
    "Ingreso delivery", "Saldo por cobrar" ni la columna "Ingreso generado" (`_evSinDelivery`,
    `#th-ev-ingreso`); la tienda sin "Pago a motorizados". Imagen del moto: "Tu delivery del día"
    pasó a "Tu pago del día" (era su pago). La imagen de la tienda no tenía pago al moto. La
    exportación es solo de "Todos los pedidos" (gestores); notificaciones, 403 para los dos.
  - **Probado el 25/11** (servidor en el 3001; moto, tienda y operador de prueba, borrados): 40 de
    40 comparando campo por campo contra el operador (respuesta del rol = la del gestor menos los
    campos prohibidos, en `/motorizados/:id/ordenes`, `/ordenes`, `/ordenes/:id`, `/caja/…/dias`,
    `/reporte`, `/tiendas/:id/ordenes`, `/tiendas`…; ninguna clave prohibida en otras 12 rutas; el
    moto conserva su pago, lo cobrado y su deuda; la tienda, su delivery, adicional y producto) + 8,
    32 y 36 de los cambios 9, 8b y 8. A 375 px: Gestión del moto sin Delivery, "Actualizar orden" del
    moto guardado sin pisar montos (PRB-18 sigue con delivery 10 y pago 6), Evidencias de moto y
    tienda, el texto de la imagen del moto sin "delivery"; el operador ve todo igual.

- **Cambio 9 — tarifas por rol y búsqueda por id (25 de noviembre de 2026, dos commits, subidos el 25/11, en producción
  desde el 1/12; sin migración). Toca el servidor: hay que reiniciarlo.**
  - **Tarifas (`server/routes/tarifas.js`):** ni la tienda ni el moto tienen que poder calcular el
    margen de Velox (`precio_delivery − pago_motorizado`). `GET /tarifas`: gestores y visor, todo
    (`v_tarifario`); motorizado, solo `id, distrito, activo` (el combo de distrito de su "Actualizar
    orden"; sus montos están bloqueados y los fija el servidor); tienda, 403 (ninguna pantalla suya
    la lee: no tiene "Nueva orden"). `GET /tarifas/zonas`: gestores y visor; tienda y moto, 403.
    `onDistritoChangeUpdate` (`js/motorizados.js`) no toca los montos si el distrito viene sin
    precio (si no, quedaban en "NaN").
  - **Por id, no por nombre del usuario:** Asignación (`js/asignacion.js`) preselecciona al moto
    buscando `id_motorizado` en su lista; Evidencias (`js/charts.js`) toma su registro por id y usa
    ese nombre para filtrar; Clientes (`js/clientes.js`) muestra la tienda con `id == id_tienda`.
    Antes comparaban con `sesion.nombre`: si el usuario se llamaba distinto que su moto o su tienda,
    veían vacío. El servidor ya les mandaba solo lo suyo.
  - **Probado el 25/11** (servidor en el 3001; usuarios de prueba llamados "TST NOMBRE", distinto de
    su moto y su tienda, borrados): 8 de 8 en tarifas mirando la respuesta real (claves exactas del
    moto, sin precio / pago / margen, 403 de la tienda y de `/zonas`, el operador completo) + 32 y 36
    de los cambios 8b y 8 otra vez. A 375 px sin errores: moto con Asignación en su moto, Evidencias
    con sus 17 órdenes (antes 0) y Actualizar orden con los 62 distritos sin "NaN"; tienda con su fila
    en Clientes (antes "Sin tiendas registradas"), su detalle y Evidencias.
  - El margen que todavía salía de los datos de las órdenes se cerró en el Cambio 10 (arriba).

- **Cambio 8b — qué datos le llegan al moto y a la tienda (25 de noviembre de 2026, commit aparte,
  subido el 25/11, en producción desde el 1/12; sin migración). Toca el servidor: hay que reiniciarlo.**
  `server/routes/motorizados.js`, `server/routes/tiendas.js`, `js/reasignaciones.js`,
  `js/clientes.js`, `pages/clientes.html`.
  - **`GET /motorizados`:** el motorizado recibe SOLO su registro; la tienda, `[]` (Evidencias lo
    pide y con un 403 se rompería); gestores y visor, todos como siempre. **Nuevo `GET
    /motorizados/companeros`** (gestores y moto; tienda 403): activos, solo `id` y `nombre`, sin el
    propio moto. Lo usa la ventana "Reasignar" del moto (`js/reasignaciones.js`; la inicial del
    avatar se calcula con `_initiales`). Asignación del moto sigue con su propio registro (el combo
    está fijo en él).
  - **`GET /motorizados/:id/ordenes`:** la tienda, 403 (antes podía leer las órdenes de cualquier
    moto, con clientes de otras tiendas).
  - **`GET /tiendas`:** el motorizado recibe solo `id, nombre, activa` (antes RUC, contacto,
    teléfono, Yape y dirección de todas). `GET /tiendas/resumen`: motorizado 403 (antes veía la plata
    de todas las tiendas). `GET /tiendas/:id/ordenes`: motorizado 403 (`tiendaAutorizada`; antes
    podía leer las órdenes de cualquier tienda).
  - **Clientes / Tiendas, rol tienda:** sin la columna WA (`#th-wa-clientes`), su teléfono sin link a
    WhatsApp y sin "Enviar resumen" en el detalle.
  - **Revisado y sin cambios:** `/ordenes`, `/ordenes/:id`, `/para-asignacion`, `/fotos-export`
    (ya con `filtroPorRol`; a la tienda no le llegan campos personales del moto, solo su nombre),
    `/auth/usuarios` (cada uno el suyo), `/reasignaciones` (tienda 403), `/notificaciones` y la Caja
    (tienda 403).
  - **Tarifas y búsqueda por nombre:** resueltos en el Cambio 9 (el punto de arriba).
  - **Probado el 25/11** (servidor en el 3001; moto, tienda y operador de prueba, borrados): 32 de 32
    mirando la respuesta real (claves exactas de `/companeros` y `/tiendas` del moto, 403 en cada
    ruta cerrada, el operador igual que antes) y los 36 de la parte A otra vez. A 375 px sin errores:
    moto en Motorizados, Asignación, Evidencias, Reasignar (25 compañeros) y Actualizar orden;
    tienda en Clientes (9 columnas, sin WA), su detalle y Evidencias.

- **Cambio 8 — el motorizado ve "Gestión / Motorizado", solo lo suyo (25 de noviembre de 2026,
  subido el 25/11, en producción desde el 1/12; sin migración). Toca el servidor: hay que reiniciarlo.**
  `server/routes/caja.js`, `server/routes/motorizados.js`, `js/gestion-motos.js`,
  `js/motorizados.js`, `js/entregas-moto.js`, `js/navigation.js`, `js/reporte-tienda.js`,
  `js/reporte-moto.js`, `pages/gestion-motos.html`, `pages/motorizados.html`, `css/responsive.css`.
  - **Qué ve el moto:** el menú "Gestión / Motorizado" y, al entrar, directo a SU detalle (sin lista,
    chips, TOTALES, Exportar ni "← Volver"): pestañas de los últimos 7 días, filtros de período,
    cuadros (de `armarDiaMoto` / `sumarDiasMoto`, iguales a los del gestor) y sus órdenes **sin**
    Actualizar ni Reasignar (`_renderTablaOrdenesDetalle(ordenes, { sinAcciones: true })`, tabla con
    clase `sin-acciones` para que Fecha no quede fija). Reporte: solo "Ver imagen" (en el visor) si ya
    existe (`verReporteMotoHTML` → `_repBotonesHTML(…, soloVer)`); sin Generar, Copiar, WhatsApp ni la
    ✓ de enviado. Liquidado: solo "Día liquidado el dd/mm" (en un período, "x de n días
    liquidados"). El id sale de la sesión (`_gmIdMotoSesion`), pero eso es solo pantalla.
  - **Servidor (lo que manda):** `caja.js` ya no hace `requireRol('admin','operador')` para todo:
    `soloGestoresOMotoPropio` deja pasar a admin / operador y al motorizado **solo** en `GET
    /caja/motorizados/:id/dias` y `GET /caja/motorizados/:id/reporte` con `:id` = el suyo del token
    (`RUTAS_LECTURA_MOTO`, lista blanca: toda ruta nueva de la Caja queda cerrada para él). Otro id →
    403; cualquier otra ruta → 403 (`/gestion`, `/detalle`, `/reporte/subida`, pagar, liquidez…).
    Doble seguro: esas rutas toman el id de `idMotoDeRuta(req)` (el del token si es moto).
    `liquidadoParaRol` le manda al moto solo `{ fecha_pago }` (sin `saldo_pagado` ni `difiere`, y el
    período sin `difiere`). `GET /motorizados/:id/ordenes` ya daba 403 con otro id y ahora además usa
    el del token.
  - **Motorizados para el moto = "Mis entregas de hoy" + su tarjeta.** Se fueron el período, la tabla
    "Detalle de gestión por motorizado" y el panel con el historial (estaban repetidos), con su código:
    `_calcularStatsMoto`, `_renderTablaResumen`, `abrirDetalleMotoHistorial`, los filtros
    `…FiltroMotos`, `_filtroFechaMoto`, `_motoDetalleAbiertoId`. "Ver detalle" de la tarjeta →
    `abrirGestionMoto` para todos. Quedaron sin uso los estilos de `#tabla-motos-resumen` /
    `.moto-resumen-nombre` en `css/responsive.css` y, de antes, `renderDetalleMoto` /
    `pages/detalle-motorizado.html` (nadie llama `abrirDetalle`).
  - **Bug de antes arreglado:** en el detalle de Gestión / Motorizado los botones del reporte iban
    "diferidos" y nadie llamaba `hidratarReportes`: el admin no veía "Ver imagen" de un reporte ya
    generado. `_gmPintarDia` ahora lo llama.
  - **Probado el 25/11** (servidor en el 3001; moto, tienda y operador de prueba, borrados): 36 de 36
    en la API (lo suyo 200; mismos números que el gestor y cada día = su reporte; liquidado solo con
    fecha; 18 pedidos prohibidos con 403, incluido otro id, `01`, barra final, mayúsculas,
    `/gestion`, `/detalle`, subir reporte, pagar, Caja tiendas / liquidez / real y `/ordenes` de
    otro). A 375 px: menú, Motorizados sin historial, Ver detalle → su detalle, pestañas, "Día
    liquidado el 05 Oct 2026", "Ver imagen" en el visor, "Mes pasado" agrupado, la red sin
    `/gestion`. El operador, igual que antes.

- **Cambio 7 — nombre del panel según el rol (24 de noviembre de 2026, subido el 25/11, en producción desde el 1/12;
  solo frontend, sin servidor ni migración).** Arriba del menú: admin / operador / visor =
  "VeloxCourierAdmin", motorizado = "VeloxCourierMotorizado", tienda = "VeloxCourierTienda"; la
  pestaña sigue la misma regla ("Velox Courier - Motorizado"). `_aplicarNombrePanel()` en
  `js/navigation.js` (lee `velox_usuario`), corre al cargar el archivo y no en `DOMContentLoaded`,
  así no se ve "Admin" un instante; `#logo-name` en `index.html`. Lleva un `<wbr>` antes del rol:
  si no entra, pasa a dos líneas en vez de salirse del menú. En el celular (≤ 768 px) el menú pasó
  de 240 a 260 px (`css/responsive.css`) para que el nombre largo (167 px) entre en una línea.
  **Probado el 24/11** con usuarios de prueba (borrados): a 375 px el de motorizado en una línea,
  termina en x=235 dentro del menú de 260, la ✕ (x 14–54) no se mueve (tapa el ícono del logo,
  como antes); tienda y operador en una línea; títulos de pestaña correctos. **En PC (menú de 230
  px) y entre 769 y 1024 px (200 px) "VeloxCourierMotorizado" sale en dos líneas** ("VeloxCourier"
  / "Motorizado"), sin cortarse; Admin y Tienda, en una.

- **Cambio 6 — visor de imágenes dentro del sistema (24 de noviembre de 2026, subido el 25/11, en producción
  desde el 1/12; solo frontend, sin servidor ni migración: basta recargar la app).** Ninguna foto ni reporte
  abre otra pestaña: se abren encima de la pantalla y lo de atrás queda igual (un modal con datos
  escritos no pierde nada).
  - **Un solo componente:** `js/visor-imagen.js` (`<script>` después de `utils.js`) + estilos
    `.visor-*` al final de `css/components.css`. Título arriba ("Foto de entrega · #C-1412 · 1 de 3",
    "Reporte · ALEX · 19/11"), imagen con `object-fit: contain`, "Copiar URL" (→ "✓ URL copiada") y
    "Cerrar" abajo; ✕, Esc, tocar fuera de la imagen o el **botón atrás del celular** (al abrir hace
    `pushState` y al cerrar `history.back()`; `navigation.js` solo usa `replaceState`). Flechas ‹ ›,
    ← → en PC y deslizar en el celular (más de 50 px y sobre todo horizontal). Mientras carga,
    "Cargando…"; si no carga, mensaje (y "Copiar URL" igual anda). Copiar: `navigator.clipboard` →
    `execCommand('copy')` → si nada anda, muestra la URL seleccionable. Esc no cierra el modal de
    atrás (listener en captura). Hasta 768 px, botones de 48 px de alto a lo ancho.
  - **Cómo se usa (para un lugar nuevo):** poner `atributosVisor(url, titulo)` en el elemento
    (`data-visor-url` + `data-visor-titulo`); un listener en `document`, en captura, lo abre (el clic
    no llega a la fila / tarjeta de atrás) y sobrevive a los repintados de 8 s. Los que están dentro
    del mismo `[data-visor-grupo]` forman el juego de flechas (la misma URL cuenta una vez). Desde JS:
    `abrirVisorImagen([{url, titulo}], indice)`. Un `<a href>` sigue abriendo otra pestaña con
    Ctrl+clic.
  - **Dónde:** cámara de "Todos los pedidos" y del detalle de Clientes / Tiendas
    (`_iconoFotoProducto(url, codigo)`), foto de "Pendiente", miniatura de Asignación y de "Mis
    entregas de hoy" (`_miniaturaFotoAsig`), foto grande de EMPEZAR, tarjeta "X te quiere pasar una
    orden", fotos del pago de la Caja (tienda y moto, un grupo por pago: "Pago a tienda · <tienda> ·
    <fecha>"), y "Ver imagen" de los reportes (`_repBotonesHTML` recibe el nombre: Clientes /
    Tiendas, Caja → Motorizados, Gestión / Motorizado). En **Actualizar orden** todo el modal es un
    grupo: la cámara del producto, "Fotos de la orden", las de devolución y "ver foto" de la
    evidencia. Cada tipo tiene su título en `_GRUPOS_FOTOS_ORDEN` (`titulo`): **un tipo de foto
    nuevo lleva también su título ahí.**
  - **Se borraron** los 3 visores viejos: `verFotoProductoAsig` y `.asig-foto-grande`
    (Asignación), `verFotoPagoGrande` y `#caja-foto-grande` (Caja), y la vista previa chica de
    Actualizar orden (`verFotoEnSeccion`, `_vistaPreviaFotosHTML`, `toggleVistaPreviaFotoUpdate`).
    La vista previa de "Nueva orden" (foto recién tomada, sin URL todavía) sigue igual. No se tocaron
    WhatsApp ni la exportación. Caja → Tienda sigue sin "Ver imagen" del reporte (a pedido del
    usuario: alcanza con el de Clientes / Tiendas). Evidencias y Notificaciones del admin no tienen
    imágenes.
  - **Probado el 24/11** contra el servidor del usuario en el 3000 (es solo frontend; admin de
    prueba y órdenes TST-VI-1 / TST-VI-2 con 5 filas en `ordenes_fotos`, todo borrado). En PC: cámara
    de Todos los pedidos (misma página, título, `history.state`), Esc, atrás, "Copiar URL" con clic
    real (✓ URL copiada) y el respaldo de la URL seleccionable, Actualizar orden con ← →, "2 de 4",
    foto rota con su mensaje, tocar afuera → el modal sigue abierto con lo escrito y Esc no lo cierra.
    A 375 px: miniatura de Asignación (imagen de 367 px, botones de 172×48), deslizar (eventos
    táctiles sintéticos: izquierda, derecha y vertical que no cambia), flecha ›, reporte de tienda y
    de moto (PNG de prueba del 01/10 de "PRUEBA CAJA") y fotos del pago (HTML de `_liquidacionesHTML`
    con datos de prueba: en local no hay pagos liquidados). **Falta probarlo en un celular real**
    (atrás de Android, copiar, deslizar con el dedo).

- **Deploy del 14 de noviembre de 2026: HECHO en producción** (confirmado por el usuario: las dos
  migraciones OK con `sa`, `velox_agregar_asignada_en.sql` y después
  `velox_agregar_notificaciones_reasignaciones.sql`; `git pull` a `8a2cf5f`; `pm2 restart velox`;
  todo verificado). Entró todo lo del 10, 12 y 14 de noviembre: reportes en imagen (D-017),
  `asignada_en` (D-018), panel del moto con `caja-motor.js` (D-019) y notificaciones + reasignación
  (D-020).

- **Deploy del 18 de noviembre de 2026: HECHO en producción** (confirmado por el usuario:
  `velox_agregar_aviso_observacion.sql` con `sa`, terminó en OK; `git pull` a `bc30158`; `pm2
  restart velox`; logs limpios y verificado). Entró todo lo del 14/11 por la tarde y del 18/11:
  `b6967bf` (aviso que se cierra al guardar, D-020), `f00c168` (foto del pago solo con Pago Velox /
  Pago tienda, D-021), `711a08d` y `69b5b1e` (observaciones para el moto y su protección, D-022) y
  `48270a4` (aviso "X agregó una observación" + botón ✓, D-023). El detalle de cada uno, abajo.
  **Último commit en producción: `bc30158`.** No quedan migraciones pendientes.

- **Cambios chicos del 19/11 (subidos el 25/11, en producción desde el 1/12; van juntos en un solo deploy).**
  - **Ráfaga: "Terminar" ya no abre "Órdenes por completar"** (`js/pedidos.js`, `terminarRafaga`;
    sin servidor ni migración, commit `783802a`). Cierra la cámara y repinta "Todos los pedidos".
    Las órdenes siguen naciendo pendientes y se completan desde el botón "Pendiente" cuando se
    quiera; las que la cola crea después aparecen con el refresco de 8 s, y las fotos siguen
    subiendo en segundo plano con su indicador.
  - **Ráfaga: ventana de confirmación al terminar** (`js/pedidos.js` + `css/components.css`,
    `.rafaga-fin-*`; reemplaza al aviso "N fotos de <tienda>…"). Check verde, la tienda grande en
    mayúsculas y "12 órdenes creadas" (`_textoOrdenesRafaga`). El número es el de ESA ráfaga
    (`_rafagaTomadas`; `_rafagaIds` se vacía al abrir la cámara), leído antes de cerrarla, y no
    espera a la cola: si alguna todavía no se creó en el servidor, debajo, chico: "3 se terminan de
    crear en segundo plano". `_mostrarFinRafaga` la cierra sola a los 2 s o al tocarla; la lista
    ya se repintó detrás. Probado a 375 px (12 con 3 en camino, 1 en singular, tocar, 2 s).
    Commit `4a09622`.
  - **"Pendiente": "Por cobrar (S/)" viene con 0** (`js/ordenes-pendientes.js`, sin servidor ni
    migración). `value="0"` (ya no es un placeholder) y "· 0 si no se cobra" como ayuda chica al
    lado del título (`ayuda` opcional en `_CAMPOS_PENDIENTES_FORM`). Al entrar se selecciona todo:
    `onfocus` hace `select()` y se frena el primer `mouseup` (`_selTodo`), si no el navegador pone
    el cursor y queda "085". Vacío al guardar = 0. Algo que no es número (ej. "1-"; un
    `type=number` lo entrega como `''`) **no** se toma como 0: `validity.badInput` → "El monto por
    cobrar no es válido.". El servidor sigue igual: 0 = sin-cobro, > 0 = contraentrega. Probado a
    375 px: tocar + "85" = 85; 85 / 0 / vacío guardados = contraentrega 85 / sin-cobro 0 /
    sin-cobro 0, sin datos pendientes. Commit `b4dbf95`.
  - **"Todos los pedidos": chip "Sin asignar (N)"** (`pages/pedidos.html`, `js/filters.js`,
    `js/pedidos.js`, `js/exportar-pedidos.js`; sin servidor ni migración). Botón
    `#f-filtro-sin-asignar` con el estilo `.chip-tienda` de Clientes (azul con `.active`), estado en
    `aria-pressed`, `alternarFiltroSinAsignar()`. Cada fila lleva `data-sin-asignar="1"` si no tiene
    motorizado y no está anulada (`_filaOrdenPedido`); `filtrarTablaOrdenes` lo combina con "Y" con
    el resto (período, tienda, moto, estado, buscador, casillas) y la cuenta del chip son las sin
    asignar que pasan **los demás** filtros (lo que se vería al prenderlo). Sobrevive al refresco de
    8 s. **Los 4 indicadores de arriba NO cambian** con este filtro ni con ningún otro: cuentan todo
    el período (decisión del usuario, 19/11). Excel / CSV: bajan solo las filas visibles (como
    siempre) y el nombre lleva `sin-asignar`. Probado a 375 px con 4 órdenes TST-SA-* (2 sin moto,
    1 con moto, 1 anulada sin moto; borradas): 29 = lo que da la base, las con moto y la anulada
    fuera, + "Reprogramado" = 1, + "Anulado" = 0, prende / apaga, el total de arriba quieto.
    Commit `b8e786b`.
  - **Motorizados: tabla "Detalle de gestión por motorizado" en el celular** (`pages/motorizados.html`,
    `js/motorizados.js`, `css/responsive.css`; sin servidor ni migración). El problema: las 3
    columnas fijas a la derecha (`.col-cobrado-fijo`, `.col-totalmoto-fijo`, `.col-accion-moto-fijo`,
    350 px) no dejaban lugar a 375 px y aplastaban la de Motorizado ("Mc", medio avatar). Hasta 768
    px (`#tabla-motos-resumen`): esas 3 pasan a `position: static` y se deslizan con las demás;
    Motorizado queda fija con 150 px, `white-space: nowrap`, el nombre con "…"
    (`.moto-resumen-nombre`, `title` con el nombre entero) y una sombra más marcada; el aviso
    "Desliza la tabla…" y la barra gruesa reusan `.tabla-moto-aviso` / `.tabla-moto-wrap` del
    historial. El botón de la fila "Sin órdenes" ahora es el mismo "Ver detalle" azul de las demás
    (antes, un ojo gris; esto sí se ve también en PC). En PC, lo demás igual (columnas fijas a la
    derecha, sin aviso). Probado a 375 px con un moto de nombre largo y deuda − S/ 6.00 y otro sin
    órdenes (borrados): las 12 columnas se ven enteras al lado de la fija, lo deslizado pasa por
    debajo, botones de 97×28 en todas las filas; y a 1280 px como antes. Commit `742ef2b`. Desde
    el cambio de abajo esa tabla solo la ve el rol motorizado (su propia fila).
  - **Página nueva "Gestión / Motorizado" — "una página por pregunta"** (OK del usuario a la
    estructura, 19/11). **Toca el servidor:** hay que reiniciarlo. Sin migración.
    - **Qué va en cada una:** *Motorizados* = "quiénes son" (tarjetas, alta, edición, accesos).
      *Gestión / Motorizado* = "qué hicieron y cuánto" en UN día. Para los gestores,
      `renderMotorizados` esconde en Motorizados el período (`#motos-periodo`), la tabla
      (`#card-motos-resumen`) y el panel (`#panel-detalle-moto`), `_renderTablaResumen` no consulta,
      y el "Ver detalle" de la tarjeta llama `abrirGestionMoto(id)` (abre la página nueva ya en ese
      moto, en hoy). **El rol motorizado sigue igual** (período, su fila, su panel con historial).
    - **Servidor (`server/routes/caja.js`):** `armarDiaMoto(ordenes, pagado)` = la ÚNICA cuenta
      del día de un moto (resumen por estado, pedidos y totales con `calcularOrdenCaja`,
      `liquidado`). **Un período no tiene cuenta propia: es la suma de sus días**
      (`ordenesMotosPeriodo` trae las órdenes con su día, `diasPorMoto` arma cada día con
      `armarDiaMoto`, `sumarDiasMoto` suma en céntimos y cuenta días liquidados). Rutas:
      `GET /caja/motorizados/gestion?desde=&hasta=` (o `?fecha=`; sin fechas = todo) = la lista;
      `GET /caja/motorizados/:id/dias?hasta=` (últimos 7 días con órdenes hasta ese día) o
      `?desde=&hasta=` (un período) = el historial del detalle; `GET /caja/motorizados/:id/reporte`
      ya **no** es solo admin (admin y operador, por el `requireRol` del router); `/reporte/subida`
      sigue solo admin. `GET /motorizados/:id/ordenes` acepta también `desde` + `hasta`.
    - **Frontend:** `pages/gestion-motos.html` + `js/gestion-motos.js` (`initGestionMotos`; script
      después de `clientes.js`), menú `#nav-gestion-motos` debajo de Clientes / Tiendas, oculto y
      con `showPage` redirigido para quien no es admin / operador (`js/navigation.js`).
      **Igual que Clientes / Tiendas (cambio 5b):** filtros Hoy / Ayer / Por semana / Semana pasada
      / Por mes / Mes pasado / desde-hasta / Ver todos (semana y mes con los mismos
      `_rango…Cli` de Clientes), chips por moto con un período, Exportar (CSV con `;` y BOM de lo
      que se ve). Lista `#tabla-gestion-motos`: Motorizado, Teléfono (link a WhatsApp), **WA**,
      órdenes, entregados, no entregados, ausentes, efectivo, Yape, su pago, deuda, Liquidado (un
      día: Liquidado / Pendiente; período: "x de n días"), Ver detalle y fila TOTALES; refresco de
      8 s sin repintar si nada cambió; en el celular, Motorizado fijo (`css/responsive.css`).
    - **WhatsApp (`enviarReporteMotoWA`):** al teléfono del moto, con SU reporte en imagen (el de
      Caja → Motorizados): mensaje con el link + efectivo, Yape, entrega, su pago y neto (de
      `armarDiaMoto`). Si ese día todavía no tiene imagen, **la genera antes** (solo admin;
      `_repGenerarYSubir` de `js/reporte-tienda.js`, que ahora comparte con el botón "Generar
      reporte"); el **operador** manda la que ya existe y, si no hay, avisa "lo tiene que generar
      un admin" (no puede subir imágenes, como en la Caja). La pestaña de WhatsApp se abre con el
      toque (`window.open('')`) y después se le pone la URL: abrirla después de esperar al servidor
      la bloquea el celular. Solo con UN día elegido (con un período, el botón sale apagado).
      **Ojo, distinto de tiendas:** el WhatsApp de Clientes / Tiendas manda un **texto** armado en
      el navegador con la regla vieja, no la imagen, y no genera nada.
    - **"Enviado":** igual que tiendas, en **este navegador** (`localStorage` `velox_wa_motos`, sin
      tabla ni migración): no lo ve otro gestor ni otro teléfono. Va por moto **y día del
      reporte** (`id|fecha`, se guardan 60 días), se marca al mandar, se ve en la lista (columna
      WA), en el botón del día del detalle y en su pestaña. Tiendas no tiene desmarcar: acá
      tampoco.
    - **Detalle** (misma página, "← Volver"): pestañas con los últimos 7 días con órdenes hasta el
      día elegido (como el de una tienda; si ese día no tuvo, lo avisa), cada una con liquidado,
      "Generar reporte dd/mm" (`botonesReporteMotoHTML`, mismo archivo que la Caja; solo admin),
      "Enviar reporte dd/mm" con su marca, cuadros, resumen y la tabla de órdenes del panel
      (`_renderTablaOrdenesDetalle` con Actualizar y Reasignar). Filtro de período del detalle
      (semana / mes / desde-hasta, "Últimos 7 días" vuelve a las pestañas): vista agrupada con la
      suma de los días y las órdenes del período, sin reporte ni WhatsApp (son de un día). Desde la
      lista: un día → sus pestañas; un período → ese período agrupado (cuadra con la fila). El
      detalle no se refresca solo (consultaría R2): se repinta al guardar
      (`_refrescarTrasGuardarOrden` → `refrescarGestionMotos`) y con `velox:reasignaciones`.
    - **Diferencia a propósito:** en un día **ya liquidado** la Caja muestra el saldo guardado y
      esta página el de ahora (con el aviso "difiere"). En un día sin liquidar dan idéntico.
    - **Probado el 19/11** (servidor en el 3001; datos TST GM y operador / visor de prueba,
      borrados): 48 de 48 contra Caja → Motorizados en 6 días (hoy con efectivo, Yape, Pago tienda,
      Pago Velox, sin cobro, ausente, reprogramado, devolución, no entregado, en proceso y deuda
      negativa; y los días con datos reales de la base local), y detalle = lista. Permisos 9 de 9
      (operador ve lista y detalle, no sube; visor y moto 403). A 375 px: lista con las 10 columnas
      enteras al deslizar, detalle, Volver, mismo id de reporte que la Caja, "Ver detalle" de la
      tarjeta → página nueva en ese moto, operador sin botones del reporte, ALEX con Motorizados
      como siempre y sin el menú nuevo, visor sin menú y redirigido. **No se generó ninguna imagen**
      (el bucket de R2 es el real).
    - **Probado el 19/11, cambio 5b** (TST GM con días anteriores; borrados): 50 de 50 por día y
      172 de 172 por período (16–19/11, noviembre, octubre, sep–nov y "Ver todos") contra Caja →
      Motorizados, con lista = suma del historial y cada día del historial = su reporte. Permisos
      12 de 12 (`/dias`: operador sí, visor y moto 403). A 375 px: filtros, chips, Exportar, WA
      apagado con período, pestañas 19 ✓ / 18 / 16 con sus números y su reporte, período agrupado
      = suma de los 3 días. WhatsApp con la subida a R2 y `window.open` reemplazados **solo en la
      prueba**: admin sin imagen → la genera y manda link + montos al 51…; con imagen → usa la que
      hay; operador sin imagen → no genera, avisa, cierra la pestaña y no marca; la marca sobrevive
      al refresco. Falta probar con el celular real que WhatsApp abra (y una generación real).

- **Aviso "ALEX agregó una observación" para los gestores + botón ✓ (18 de noviembre de 2026, commit
  `48270a4`, probado por el usuario; D-023; HECHO en producción el 18/11). Migración
  `velox_agregar_aviso_observacion.sql` aplicada en local y en producción (antes del `git pull`).**
  **Toca el servidor:** hay que reiniciarlo. `server/avisos.js`,
  `server/routes/ordenes.js`, `server/routes/notificaciones.js`, `js/notificaciones.js`,
  `js/entregas-moto.js`, `css/components.css`.
  - **Migración:** `chk_notif_tipo` acepta `observacion` (antes el INSERT fallaba) y dos columnas
    NULL nuevas en `notificaciones`, solo para este tipo: `autor NVARCHAR(100)` (quién escribió la
    última nota) y `detalle NVARCHAR(300)` (su texto). Se guardan en el aviso y no se leen de
    `ordenes.observaciones` porque un gestor puede reescribir ese texto. Índices sin cambios.
  - **Nace** solo con la nota de un **motorizado**: `POST /ordenes/:id/observaciones` (EMPEZAR) y
    `obsAgregar` de su "Actualizar orden" (`/completo`), después de que la nota se guardó. Las notas
    de un gestor no generan aviso. `registrarAvisoObservacion(pool, idOrden, autor, texto)` en
    `server/avisos.js`: **uno por orden** (índice `ux_notif_orden_tipo_abierta`); si hay uno
    abierto, se ACTUALIZA (autor, detalle, `creada_en`, así sube arriba), si no se crea. Si dos
    notas llegan a la vez y el índice frena un INSERT (2601/2627), reintenta y actualiza. Nunca
    hace fallar la nota (solo log). `limpiarNotaObs()` en `ordenes.js` deja el texto en una línea.
  - **Se ve siempre** (informativo, como el de reasignación: `SQL_AVISO_VIGENTE`) y se cierra como
    los demás: "Abrir" no marca; **guardar la orden** lo marca para todos. Una nota nueva después de
    revisado crea un aviso nuevo.
  - **Pantalla:** tipo `observacion` en `_AVISO_TIPOS` (`aviso-azul`, `ti-message-2`):
    "**ALEX** agregó una observación · #C-1095 · **cliente**", debajo la última nota entre comillas
    (`.aviso-extracto`, cursiva azul, recortada a 140 con `_recortarAviso`) y distrito · hora.
    `GET /notificaciones` devuelve `autor` y `detalle`.
  - **EMPEZAR:** el "Agregar" pasó a un botón ✓ (`.entrega-obs-ok`, 46 px, ícono de 24 px; Enter
    sigue). El campo perdió la sangría de lupa de `search-box`.
  - **Probado el 18/11** (servidor en el 3001, TST-AO-* y un operador de prueba, borrados): 20 de
    20 en la API (nace con autor y texto, segunda nota = mismo aviso con la última y hora nueva,
    tres a la vez = un aviso, el operador lo ve, gestor no genera, moto desde "Actualizar orden"
    sí, abrir no marca, guardar marca para todos y guarda quién, "ya revisó", nota después de
    revisado = aviso nuevo, los otros tipos sin autor/detalle, moto 403 en `/notificaciones`). A
    375 px: ✓ guarda y cierra el campo, el aviso azul con el extracto, "Abrir" lleva al modal, la X
    no lo cierra, segunda nota actualiza el mismo aviso, Guardar lo cierra para admin y operador.
    Ojo: el navegador del panel tuvo la escala corrida y sus toques caían fuera del ✓ y del aviso;
    esos dos se tocaron con un clic de DOM (`element.click()`), el resto con el navegador.

- **Observaciones visibles para el motorizado; el moto solo AGREGA (14 de noviembre de 2026, commit
  `711a08d` y protección del gestor en `69b5b1e`, los dos probados por el usuario; D-022; sin
  migración; HECHO en producción el 18/11).** **Toca el servidor:** hay que reiniciarlo.
  `server/routes/ordenes.js`, `js/entregas-moto.js`, `js/motorizados.js`, `css/components.css`.
  - **Columna:** `ordenes.observaciones` ya es `NVARCHAR(MAX)` (local y los scripts base): no hizo
    falta agrandarla. Los topes son del código: `MAX_NOTA_OBS = 300` por nota y `MAX_OBS_TOTAL =
    4000` el texto completo (400 "llegaron al máximo: pedile a la oficina que las resuma"). El
    `maxlength="300"` de "Actualizar orden" del gestor pasó a 4000 (si no, al sumar notas el admin
    no podía guardar).
  - **EMPEZAR:** `_bloqueObsEnt` arriba del formulario de COMPLETAR / OTROS / DETALLE (y de esos
    botones): con texto, recuadro ámbar con ícono de nota (`.entrega-obs-texto`); vacías, solo
    "+ Agregar observación". Nunca bloquea completar. Campo + "Agregar" (o Enter) →
    **`POST /ordenes/:id/observaciones {texto}`** (nuevo; gestores o el moto dueño): suma al final
    `" // ALEX 14/11 15:20: texto"` (`notaObservacion`, hora de Lima con `ahoraEnLima`) dentro del
    mismo UPDATE (`SQL_OBS_MAS_NOTA`), así dos notas a la vez no se pisan. Sale de la línea de
    dirección/teléfono, donde estaba antes. Repinta solo `#entrega-obs`; lo escrito queda en el
    borrador (`obsNueva`) aunque se repinte la pantalla.
  - **"Actualizar orden":** gestor = `<textarea>` con el texto completo (como siempre, `obs`).
    Motorizado = lo que ya está de solo lectura + "Agregar observación (se suma al guardar)", que
    va como `obsAgregar` a `/completo`. **En el servidor, `/completo` ignora `obs` si viene de un
    motorizado** y solo suma `obsAgregar` al final: nunca reemplaza ni borra.
  - **Protección de las notas cuando guarda un gestor** (segunda parte, sin tocar `ifVersion`, la
    cola de fotos ni los otros PATCH): el modal guarda el texto al abrir
    (`_ordenActualizarObsOriginal`) y lo manda como `obsOriginal` junto con `obs`. En `/completo`:
    si `obs` = `obsOriginal` (sin contar espacios de los bordes) **no se toca la columna**, así
    sobreviven las notas que el moto sumó con el modal abierto; si cambió, el UPDATE lleva
    `AND ISNULL(observaciones, N'') = @obsOriginal` y, si la base ya tenía otro texto, **409
    `obsConflicto`** con el texto actual y no se guarda nada de `/completo` ("El motorizado agregó
    una nota mientras editabas"). El modal pone ese texto en el campo, muestra "Lo que habías
    escrito: …" y el próximo Guardar compara contra el texto nuevo. Ojo: `/asignar` ya corrió antes
    (como con cualquier error de `/completo`); al volver a guardar se manda igual. Sin `obsOriginal`
    (pantalla vieja sin recargar) se escribe como antes.
  - **Ojo, `ordenes` tiene un trigger** (`trg_ordenes_update`, pone `actualizado_en`): un UPDATE con
    `OUTPUT` sin `INTO` falla. Y `LEN()` de un `NVARCHAR(MAX)` es `BIGINT`, que `mssql` devuelve como
    **texto**: sumarlo sin `Number()` concatena.
  - **Probado el 14/11** (servidor en el 3001, TST-OB-*, borradas): 14 de 14 en la API (agrega con
    firma y hora de Lima, sin " // " si estaba vacío, vacío / > 300 / otro moto rechazados, dos a la
    vez, el moto que manda `obs` vacío o distinto no cambia nada, `obsAgregar` se suma, admin edita
    todo y pasa de 300, tope de 4000). A 375 px: recuadro y link, agregar, lo escrito sobrevive al
    repintar, modal del moto en solo lectura + agregar al guardar, admin edita y borra las notas,
    comillas y `<b>` se ven como texto. Protección: 20 de 20 en la API (sin cambio + nota del moto →
    la nota sigue y el teléfono se guarda; cambio + nota → 409 sin pisar nada; revisado → se
    escribe; espacios de más = sin cambio; pantalla vieja); a 375 px el caso del usuario (admin
    abre, moto agrega, admin cambia el teléfono y guarda → la nota sigue) y el conflicto con su aviso.
- **PENDIENTE (el usuario decidió NO arreglarlo por ahora, 14/11): el control de concurrencia (409)
  no funciona.** Cambiaría todos los guardados y no se quiere arriesgar lo que anda (sobre todo la
  cola de fotos). Las observaciones quedaron protegidas aparte (`obsOriginal`, arriba).
  `SELECT_ORDEN` y `conflictoDeVersion` hacen `CONVERT(varchar(20), o.row_version, 1)`, que con
  `rowversion` devuelve los 8 bytes crudos, no `0x…` (el estilo 1 solo vale para `binary`). Así
  `bufferDeVersion` descarta siempre la versión y ningún guardado con `ifVersion` da 409: el último
  pisa. Viene de `f47d676` (14/10). Probado en local (SQL Server 2025); en producción (2022) no se
  pudo mirar. Arreglo: `CONVERT(varchar(20), CAST(o.row_version AS binary(8)), 1)`. Al arreglarlo
  empiezan a salir 409 reales en todos los guardados con versión (efecto buscado, pero hay que
  probarlo entero, incluida la cola de fotos).

- **Foto del pago: Yape y Efectivo motorizado ya no la piden (14 de noviembre de 2026, commit
  `f00c168`, probado por el usuario; D-021; sin migración ni cambios en el servidor; HECHO en
  producción el 18/11).** Solo `js/entregas-moto.js`
  y `js/motorizados.js`. Con esos dos medios el moto tiene la plata y responde por ella: no hay foto.
  Pago tienda y Pago Velox (`pago-tienda`, `pago-empresa`) la siguen pidiendo como siempre.
  - **EMPEZAR → COMPLETAR:** `_ENT_MEDIOS_CON_FOTO` quedó en `['pago-tienda', 'pago-empresa']`. El
    lugar de la foto del pago aparece y desaparece según el medio elegido; con Yape / Efectivo no
    falta para completar y no se encola (aunque se hubiera tomado antes con otro medio).
  - **"Actualizar orden":** ya la pedía solo con esos dos (`_MEDIOS_PAGO[].evidencia`). Se cerró un
    hueco: si se elegía una foto con Pago tienda y después se pasaba a Yape / Efectivo, la foto se
    encolaba igual; ahora se descarta al guardar.
  - **Servidor:** ya no la exigía (`/resolver` y `/medio-pago` no piden foto; `evidencia_pendiente`
    solo es 1 con Pago tienda / Pago Velox). No se tocó. Las fotos de pago ya subidas no se borran:
    siguen en "Fotos de la orden".
  - **Probado el 14/11** (servidor en el 3001, órdenes TST-EV-*, borradas): 13 de 13 en la API y, a
    375 px como ALEX, la foto del pago aparece y desaparece al cambiar el medio en EMPEZAR y en
    "Actualizar orden"; completar con Yape sin foto del pago → entregado, sin evidencia pendiente y
    en la cola solo la foto de la entrega; foto de Pago tienda y cambio a Yape → no se encola.

- **Notificaciones del admin: el aviso se cierra al GUARDAR la orden, no al abrirla (14 de noviembre
  de 2026, commit `b6967bf`, probado por el usuario; sin migración; HECHO en producción el 18/11).**
  **Toca el servidor:** hay que
  reiniciarlo. `server/routes/notificaciones.js`, `js/notificaciones.js`, `js/motorizados.js`.
  - **"Abrir"** (`GET /notificaciones/:id`) solo lleva a Todos los pedidos con "Actualizar orden"
    abierto: **no marca nada**. Cerrar sin guardar (Cancelar o la X) deja el aviso en la campana.
    Si otro gestor ya la guardó (el panel tiene hasta 20 s de atraso), avisa "<nombre> ya revisó
    este aviso" y abre la orden igual.
  - **Guardar** (`guardarActualizarEstadoOrden`, después de que salieron bien los PATCH, aunque no
    haya cambiado nada) llama a `marcarAvisosOrdenRevisados(idOrden)` sin `await` →
    `POST /notificaciones/orden/:idOrden/revisar`: pone `revisada_en` + `id_usuario_revisa` en
    **todos** los avisos abiertos de esa orden (también los escondidos), para todos los gestores.
    Cuenta igual si el modal se abrió desde el aviso, desde la tabla o desde la Caja. Si esa llamada
    falla, la orden ya quedó guardada y el aviso sigue para la próxima. Solo gestores (el moto
    también guarda "Actualizar orden", pero no marca: 403 en el servidor y ni lo intenta).
  - Si el guardado no sale (validación, 409), no se marca: p. ej. Pago tienda sin foto de evidencia.
  - Un gestor que cambia la orden a no entregado o Pago tienda desde el modal crea el aviso y, al
    terminar ese mismo guardado, queda revisado: solo quedan en la campana los que causó otro.
  - **Compatibilidad:** el `POST /notificaciones/:id/revisar` viejo (una pantalla sin recargar)
    responde igual que el GET y **ya no marca**.
  - **Probado el 14/11** (servidor en el 3001, el del usuario no se tocó): 55 de 55 en la API
    (abrir no marca, el POST viejo no marca, el moto 403, guardar marca y desaparece para el
    operador, "ya revisó" con el nombre, quién quedó guardado). En el navegador a 375 px: abrir y
    cerrar con la X y con Cancelar → sigue; guardar sin cambios → desaparece y el contador baja;
    guardar desde la tabla → desaparece. Datos TST-RS-*, borrados.
  - D-020 en `DECISIONES.md` ya está actualizado con esta regla.

- **Notificaciones del admin + reasignar entre motorizados con aceptación (14 de noviembre de 2026,
  commits `46f46f8` y `935020f`; D-020; HECHO en producción, con la migración
  `velox_agregar_notificaciones_reasignaciones.sql`).** **Toca el servidor:** hay que reiniciarlo. Nuevos: `server/avisos.js`,
  `server/routes/notificaciones.js`, `server/routes/reasignaciones.js`, `js/notificaciones.js`,
  `js/reasignaciones.js`. Cambiados: `server/server.js`, `server/routes/ordenes.js`,
  `server/routes/motorizados.js`, `js/motorizados.js`, `js/entregas-moto.js`, `index.html`,
  `pages/detalle-motorizado.html`, `css/components.css`.
  - **Tablas nuevas:** `reasignaciones` (orden, `id_motorizado_de`, `id_motorizado_para`, `estado`
    pendiente / aceptada / rechazada / cancelada / vencida, `creada_en`, `vence_en`, `respondida_en`,
    `vista_por_origen_en`; índice único filtrado = **una sola pendiente por orden**) y
    `notificaciones` (`tipo` no_entregado / pago_tienda / reasignacion, orden, `id_reasignacion` solo en
    las de reasignación, `creada_en`, `revisada_en`, `id_usuario_revisa`; una abierta por orden y tipo).
    Horas de Lima (`ahoraLima()` de `server/avisos.js`, texto + `CONVERT(datetime2(0), …, 120)`).
  - **Notificaciones (admin y operador; el moto tiene las suyas, ver abajo):** botón al final del menú con contador rojo (cada 20 s; en el
    celular, punto rojo en la hamburguesa) y panel "Para revisar": No entregado (✕ rojo), Pago tienda
    (tienda ámbar), Reasignación aceptada (moto verde, "ALEX pasó #C-x a LUIS"). **Una fila compartida
    por todos los gestores:** "Abrir" lleva a Todos los pedidos con "Actualizar orden" abierto
    (`showPage('pedidos')` + `abrirActualizarEstadoOrden`); desde el 14/11 (segunda parte, arriba)
    el aviso se marca revisado para todos recién al **guardar** esa orden. El aviso **nace al PASAR** a no entregado o a entregado con Pago
    tienda: `/estado`, `/resolver` y `/medio-pago` leen el tipo antes (`tipoAvisoDeOrden`) y llaman
    `registrarAvisoSiNace` después (nunca hace fallar el guardado). Guardar de nuevo sin cambiar no
    crea otro. **Si la orden cambia antes de abrirlo, se esconde** (`SQL_AVISO_VIGENTE`, al listar; no
    se borra). Un endpoint nuevo que cambie estado o medio de pago tiene que hacer lo mismo.
  - **Reasignar (moto → moto):** el botón Reasignar de la tarjeta de "Mis entregas de hoy" y de la
    tabla del panel de Motorizados (solo órdenes `en-proceso`; un gestor lo pide en nombre del moto)
    abre la ventana con los motorizados activos → `POST /reasignaciones`. La orden **sigue con el que
    la envía** (borde punteado ámbar, "Esperando a X", "Cancelar reasignación") y la puede seguir
    trabajando. Al destino, arriba de su lista: campana con contador y "X te quiere pasar una orden"
    con la foto grande, "No" / "Sí, la acepto". Aceptar (transacción) pasa la orden solo si sigue en
    reparto y con el que la envió: `id_motorizado` nuevo, `asignada_en = ahora` (sale arriba),
    `fecha_asignacion` sin cambiar (D-009), y crea el aviso para los gestores. Rechazar: el origen ve
    "X no aceptó la orden" hasta tocar "Entendido". **Vence a medianoche de Lima** sin tarea
    programada: `cerrarReasignacionesViejas()` marca vencidas y cancela las que ya no valen (orden
    cerrada, pasada a otro, anulada) cada vez que se leen o antes de crear una.
  - **Notificaciones del MOTORIZADO (corrección del 14/11, sin migración):** el mismo botón del menú
    (debajo de Usuarios), **siempre visible** aunque esté en 0, con contador y punto rojo en la
    hamburguesa. Su panel sale de `GET /reasignaciones/mias` (`panelNotificacionesMotoHTML` en
    `js/reasignaciones.js`): "Para aceptar" (la misma tarjeta de arriba de la lista,
    `_tarjetaRecibidaRsg`, con No / Sí) y "Respuestas a lo que mandaste" ("X no aceptó la orden: sigue
    contigo" / "X aceptó la orden", cada una con "Entendido" → `POST /:id/visto`). Vacío: "No tenés
    notificaciones". `enviadasDe` ahora devuelve también `aceptadas` (las aceptadas sin
    `vista_por_origen_en`, que antes solo se usaba para las rechazadas) con código y cliente. El
    contador se repinta con cada lectura de `/mias` (evento `velox:reasignaciones-leidas`, también
    desde el refresco de 8 s de "Mis entregas de hoy") y lee de nuevo cada 20 s. El aviso de arriba
    de "Mis entregas de hoy" sigue. Probado a 375 px: ALEX con 2 respuestas → "Entendido" baja a 1;
    ANDRE rechaza desde el panel → "No tenés notificaciones", se va el punto rojo y el botón queda
    visible; el admin sin cambios. 49 de 49 en la API otra vez.
  - **Se fue el "Reasignar" directo del panel del motorizado:** abría la ventana de
    `pages/detalle-motorizado.html`, que no está en la página Motorizados, y por eso no hacía nada. Se
    borraron esa ventana y `abrirReasignarDetalle` / `confirmarReasignarDetalle`. La oficina sigue
    pasando órdenes directo desde Asignación.
  - Borrar un motorizado para siempre ahora revisa también `reasignaciones` (antes daría 500 por la FK).
  - **Probado el 14/11** con el servidor en el puerto 3001 (el del usuario no se tocó; para el CORS del
    3001 se lo levantó con un lanzador que agrega el origen solo en memoria, sin tocar `server.js`):
    49 de 49 en la API con ALEX, ANDRE, DANIELA, el admin y un operador de prueba (enviar, aceptar,
    rechazar, cancelar, vencer, orden cerrada mientras espera, avisos que nacen, "Abrir" que
    desaparece para todos, aviso escondido al corregir la orden, borrado de moto). En el navegador, a
    375 px: aceptar desde la tarjeta, enviar con la ventana, la espera, el rechazo, el panel del admin
    y "Abrir" hasta la orden. Datos TST-RS-*, borrados.

- **Panel del motorizado (página Motorizados) con la cuenta de la Caja (14 de noviembre de 2026,
  commit `486b6c3`; D-019; sin migración; HECHO en producción).** **Toca el servidor:** hay que
  reiniciarlo. `server/routes/motorizados.js`, `js/motorizados.js`, `pages/motorizados.html`.
  - **El bug:** el navegador sumaba el "por cobrar" (`monto_cobrado`) de toda orden entregada o
    **ausente**, sin mirar el medio, como si el moto lo hubiera cobrado. Ej. real en producción:
    #C-1310 (Luis Palacios, 13/11), ausente, salía Cobrado S/ 175.50 y Total moto S/ 170.50; lo mismo
    con Pago tienda y Pago Velox. Además no le pagaba la devolución. Estaba repetido en 4 lugares:
    `_calcularStatsMoto` (cuadros + resumen del panel y la tabla general de motos),
    `_renderTablaOrdenesDetalle` y el historial por día a página completa.
  - **Ahora:** `GET /motorizados/:id/ordenes` devuelve en cada orden `caja` (en soles), calculada
    con `calcularOrdenCaja()`: `en_mano_efectivo`, `en_mano_yape`, `en_mano`, `directo_velox`,
    `pago_moto`, `saldo_moto`, `delivery`, `cobrable`, `medio_por_definir`. El navegador solo suma
    (`_totalesCajaMoto`, en céntimos) y pinta: **no decide qué cobra**. Tabla: columna nueva "Medio
    de pago" (`_medioPagoMotoHTML`: "Por definir" solo si `medio_por_definir`, si no "—"),
    "Cobrado" = en mano con tag Efectivo / Yape (`_cobradoMotoHTML`; Pago tienda / Velox dicen
    "no pasó por el moto") y "Deuda moto" = en mano − su pago en vez de "Total moto"
    (`_deudaMotoHTML`: verde = debe a Velox, ámbar = Velox le debe, como la Caja). Cuadros: "Total
    cobrado" = efectivo + Yape, "Deuda moto" en vez de "Total moto"; el resumen dice "Debe a
    Velox / Velox le debe" con el desglose. La tabla general de motos también: su columna pasó a
    "Deuda moto".
  - **Probado el 14/11** con el servidor en el puerto 3001 (el del usuario, en el 3000, no se tocó)
    y el JS real cargado en Node: un 13/11 de prueba para Luis Palacios (órdenes TST-LP-*,
    borradas) que reproduce el caso, con ausente de S/ 175.50, Pago tienda, Pago Velox, efectivo,
    Yape, sin cobro, reprogramado y devolución, da efectivo 80 · Yape 50 · pago 49 · deuda 81, **igual
    a Caja → Motorizados** (antes daba "total moto" 501.50). Con los datos reales del 20/10:
    572 / 133 / 439, igual a la Caja. La #C-1310 real está solo en producción.
  - Diferencia que queda a propósito: en un día **ya liquidado**, la Caja muestra el saldo guardado
    y este panel el de los pedidos de hoy (si alguien editó la orden después, "Difiere").

- **Cambios del 12 de noviembre de 2026 (los 3 de abajo): HECHO en producción** en el deploy del
  14/11 (commits `223635a`, `01b0f09`, `063e0f4`; migración `velox_agregar_asignada_en.sql`
  aplicada antes del pull). Ver D-018 en `DECISIONES.md`.
- **"Mis entregas de hoy": tarjeta en tres columnas (12 de noviembre de 2026, commit `063e0f4`,
  probado por el usuario).** Solo `js/entregas-moto.js` + `css/components.css`, sin servidor ni
  migración. Foto del producto a la izquierda | datos en el medio | WhatsApp arriba y EMPEZAR (o el
  aviso "Faltan datos") abajo, a la derecha, del mismo ancho (`.entrega-item-acciones`, 128 px).
  La foto es la **misma miniatura de Asignación** (`_miniaturaFotoAsig` de `js/asignacion.js`:
  lazy, tocar la agranda con `verFotoProductoAsig`, ícono gris si no hay o no carga), a 88 px
  (`.entrega-item-foto`); hasta 400 px de ancho, 64 px y columna de botones de 100 px. El monto
  va en `.entrega-monto` (no se parte). El botón de WhatsApp tiene estilos inline
  (`_botonWhatsApp`, color `#25D366` fijo): para estirarlo y darle alto se pisó el padding con
  `!important` en `.entrega-item-whatsapp a`.
- **Listas del motorizado: la última asignada arriba (12 de noviembre de 2026, commit `01b0f09`,
  probado por el usuario; HECHO en producción el 14/11, con la migración
  `velox_agregar_asignada_en.sql`; D-018).** **Toca el servidor:** hay que reiniciarlo. `server/routes/ordenes.js`,
  `server/routes/motorizados.js`, `js/motorizados.js`, `js/entregas-moto.js`, `js/asignacion.js`.
  - **Columna nueva `ordenes.asignada_en DATETIME2(0) NULL`:** hora de LIMA en que se asignó la orden
    al motorizado actual. Hacía falta porque `fecha_asignacion` es `DATE` y `hora_asignacion`, **pese
    al nombre, es la hora de CREACIÓN** (la llena el `INSERT`; `/asignar` no la toca): no usarla para
    ordenar por asignación. Se guarda con `ahoraEnLima()` (texto + `CONVERT(datetime2(0), @x, 120)`:
    un `Date` de JS quedaría en UTC). `SELECT_ORDEN` la devuelve como `'YYYY-MM-DD HH:mm:ss'`.
  - **Quién la toca:** `/asignar` la pone en ahora al asignar o pasar a OTRO moto, la **conserva**
    si es el mismo moto (guardar "Actualizar orden" o cambiar solo la fecha no la sube) y la borra al
    desasignar; `/devolver` la borra cuando la orden vuelve a Asignación; `POST /ordenes` creada ya con
    motorizado nace con la hora. El import de Excel no la llena (quedan sin hora). No la usa la Caja.
  - **Orden:** día de reparto más reciente primero; dentro del día `asignada_en` DESC; las sin hora al
    final, por id DESC. En el servidor, `GET /motorizados/:id/ordenes` (historial de abajo) y
    `GET /ordenes/para-asignacion`; en el navegador, `_compararPorAsignacion` (en `js/motorizados.js`)
    para "Mis entregas de hoy" y "Órdenes asignadas al motorizado" de Asignación.
  - Probado el 12/11 contra la base local y la API (órdenes TST-AS-*, borradas): orden de 3
    asignaciones seguidas, hora de Lima, mismo moto conserva, pasar a otro moto sube arriba,
    desasignar y `/devolver` la vacían, `POST` con y sin moto, y la sin hora al final.
- **"Mis entregas de hoy": buscador (12 de noviembre de 2026, commit `223635a`, probado por el
  usuario en local).** Solo `js/entregas-moto.js` + `css/components.css` (`.entregas-hoy-buscar`,
  `.entregas-hoy-sin-resultado`), sin servidor ni migración. Arriba de la lista (solo si hay
  órdenes), filtra al escribir por cliente, distrito, tienda y código, sin tildes ni mayúsculas;
  cada palabra puede estar en cualquiera de los campos ("moda juan"). La cuenta pasa a "N de M".
  El buscador vive en un esqueleto que se arma una sola vez (`_esqueletoEntregasHoy`): el refresco
  de 8 s repinta solo `#ent-hoy-lista` y la cuenta, así no se pierde lo escrito ni el teclado.
- **Reporte del día de un MOTORIZADO como imagen (10 de noviembre de 2026, commits `c206fe7` y
  `3df4580`, probado por el usuario en local en Caja → Motorizados; HECHO en producción el 14/11,
  sin migración; ampliación de D-017 en `DECISIONES.md`).** El mismo mecanismo que el de tienda (abajo). **Toca el
  servidor:** hay que reiniciarlo. `js/reporte-moto.js` (nuevo, `<script>` después de
  `reporte-tienda.js`), `js/reporte-tienda.js`, `js/caja.js`, `index.html`,
  `server/routes/caja.js`, `server/r2.js`.
  - **Dónde:** en **Caja → Motorizados**, arriba del detalle que abre el ojito del moto
    (`_reporteMotoCajaHTML` en `js/caja.js`), solo admin: "Generar reporte dd/mm" + "Ver imagen" +
    "Copiar". Es de UN día: el del filtro si es uno solo (desde, o desde = hasta); sin filtro, hoy;
    con un rango de varios días dice "filtrá un solo día". (Primero estuvo en el panel de la página
    Motorizados; el usuario lo pidió en la Caja y se sacó de allá.) Como la Caja arma el HTML cada
    8 s y solo lo pinta si cambió, los botones van **diferidos** (`_repBotonesHTML(…, true)`) y
    `pintarMotosCaja` llama `hidratarReportes(tbody)` después de pintar: así no se consulta R2 en
    cada refresco.
  - **Datos:** `GET /caja/motorizados/:id/reporte?fecha=` (solo admin): todos los pedidos del moto
    ese día menos los anulados, con `calcularOrdenCaja()`. Por pedido: `efectivo` y `yape` (lo que
    pasó por sus manos), `directo_velox`, `pago_moto`. Totales: `efectivo`, `yape`, `a_entregar =
    efectivo + yape` (lo entrega COMPLETO), `pago_moto` ("Velox te paga", aparte) y `neto =
    a_entregar − pago_moto` (= `saldo_moto` del motor; probado: coincide con la Caja de
    motorizados). Pago Velox y Pago tienda no suman a lo que entrega. `liquidado` sale de
    `caja_pagos_motorizados` (`diasPagadosMoto`).
  - **Imagen:** "Cobró" = monto + tag Efectivo / Yape; "—" con nota en Pago a Velox, Pago tienda,
    Medio por definir y Sin cobro; "—" solo en ausente, reprogramado, etc. Totales: efectivo, Yape,
    "A ENTREGAR A VELOX" (ámbar), "VELOX TE PAGA" (verde) y la línea del neto.
  - **R2:** `POST /caja/motorizados/:id/reporte/subida` → `reportes-moto/<id>-<fecha>-<HMAC>.png`
    (etiqueta HMAC `velox-reporte-moto`). En `server/r2.js` los dos tipos están en `TIPOS_REPORTE`
    (`claveReporte(tipo, id, fecha)`, `generarUrlSubidaReporte(tipo, …)`, `infoReporte(tipo, …)`).
    **La etiqueta y la ruta de cada tipo no se cambian:** cambiarían las URLs ya mandadas. Probado
    que la de tienda quedó igual después del refactor.
  - **Frontend compartido:** en `reporte-tienda.js`, `_REP_TIPOS` registra cada tipo (`api` +
    `dibujar`) y `_repBotonesHTML(tipo, id, fecha, diferido)` arma los botones; `reporte-moto.js` registra
    `moto` y expone `botonesReporteMotoHTML`. Un reporte nuevo = registrar otro tipo.
  - Quedó un PNG de prueba de 1×1 en `reportes-moto/1046-2026-10-01-…png` (el moto "PRUEBA CAJA" de
    local); se pisa al generar ese reporte.
- **Reporte del día de una tienda como IMAGEN (10 de noviembre de 2026, commit `9e92546`, probado por
  el usuario en local; HECHO en producción el 14/11, sin migración; ver D-017 en
  `DECISIONES.md`).** El CORS del bucket ya permite `cache-control`
  (hecho por el usuario el 10/11). En el detalle de "Clientes / Tiendas", **solo admin**: "Generar
  reporte dd/mm" (el día de la primera pestaña, el mismo de "Enviar resumen", que no cambió) y, ya
  generado, "Ver imagen (hh:mm)" + "Copiar" (copia la URL). `js/reporte-tienda.js` (nuevo, `<script>`
  antes de `clientes.js`), `js/clientes.js`, `index.html`, `server/routes/caja.js`, `server/r2.js`.
  **Toca el servidor:** hay que reiniciarlo.
  - **Datos:** `GET /caja/tiendas/:id/reporte?fecha=` (solo admin): TODOS los pedidos del día menos
    los anulados, cada uno con `calcularOrdenCaja()` (los no cobrables, en 0), resumen por estado,
    totales (delivery, retenido = "cobrado al cliente, lo tiene Velox", saldo) y `liquidado` si el
    día ya se pagó (`fecha_pago`, `saldo_pagado`, `difiere`). Probado: el saldo coincide con la Caja.
  - **Imagen:** se dibuja a mano en un `<canvas>` del navegador (`dibujarReporteTienda`, 1080 px de
    ancho y alto según los pedidos), sin librerías ni trabajo en el servidor. La paleta va en el JS
    (`_REP_COLOR`): el canvas no lee variables CSS y la imagen sale igual con cualquier tema.
  - **R2:** `POST /caja/tiendas/:id/reporte/subida {fecha}` (solo admin) da un PUT firmado a
    `reportes/tienda-<id>/<fecha>-<firma>.png`. La firma es un HMAC de tienda + fecha con
    `JWT_SECRET`: **siempre la misma URL para esa tienda y día** (regenerar pisa el archivo), pero
    no se puede adivinar la de otra tienda. Sin tabla: "ya generado" y la hora salen de un `HEAD` a
    R2 (`infoReporte`). Se sube con `Cache-Control: no-cache, max-age=0`. Si se rota `JWT_SECRET`,
    los reportes ya enviados quedan en su URL vieja y los nuevos salen con otra.
  - **CORS del bucket (HECHO el 10/11):** permite `content-type` y `cache-control`, métodos PUT y
    GET, para `http://localhost:3000` y `https://sistema.veloxcourierperu.com`. Si alguien lo
    vuelve a dejar solo con `content-type`, el PUT del navegador falla y sale el aviso "revisá que
    el CORS del bucket permita cache-control".
  - Probado el 10/11 contra la base local y R2: permisos (operador 403), fecha/tienda inválidas, la
    misma URL al regenerar, `no-cache` guardado en R2 y el dibujo con datos reales (día normal y
    día liquidado). Quedó un PNG de prueba de 1×1 en `reportes/tienda-2280/2026-10-01-…png` (la
    tienda "PRUEBA CAJA" de local); se pisa al generar ese reporte.
- **Cambios del 10 de noviembre de 2026: los 4 de abajo, HECHOS en producción.** Confirmado por el
  usuario el 10/11 ("subido"): `git pull` + `pm2 restart velox`, sin migración. Último commit en
  producción: `a7938a0` (código hasta `2773762`). Los motorizados con la app abierta tienen que
  recargarla. Decisión de las fotos en D-016 de `DECISIONES.md`.
- **Reglas de trabajo nuevas (10 de noviembre de 2026).** Actualizar este `CLAUDE.md` al terminar
  cada parte sin que lo pidan, y commit en local sin push (ver "Cómo trabajar", puntos 6 y 7).
  `server/scripts/limpiar_ordenes.sql` quedó marcado OBSOLETO: el vigente es `limpiar_ordenes_y_caja.sql`.
- **"Mis entregas de hoy": al cerrar una orden vuelve a la lista (10 de noviembre de 2026, commit
  `b49cde5`, HECHO en producción).** Solo `js/entregas-moto.js`, sin migración ni cambios en el servidor. Antes
  `_irASiguienteEnt` abría sola la orden siguiente; ahora `_volverTrasCerrarEnt` cierra la pantalla
  sobrepuesta, saca la orden cerrada de la lista al instante (`_pintarEntregasHoy`, que pinta sin ir
  al servidor, así desaparece aunque no haya señal) y después la sincroniza. Igual en el 409
  `yaResuelta`. El motorizado elige la siguiente con EMPEZAR. Deploy: `git pull` + `pm2 restart
  velox` (o ni eso: es solo un `.js` estático; los motorizados recargan la app).
- **"Mis entregas de hoy": botón de WhatsApp en cada tarjeta (10 de noviembre de 2026, commit
  `8ecbe36`, HECHO en producción).** `js/entregas-moto.js` + `css/components.css` (`.entrega-item-whatsapp`), sin
  servidor ni migración. A la izquierda de EMPEZAR (o del aviso "Faltan datos"), el **mismo**
  `_botonWhatsApp()` de `js/motorizados.js` que usan admin y Pedidos: misma frase, "Adicional" si
  hay `dest_telefono_2`, "Sin teléfono" si no hay ninguno. No se duplicó la lógica: cambiar la
  frase allá la cambia en las tres vistas.
- **"Actualizar orden": todas las fotos de la orden (10 de noviembre de 2026, commit `5de0bb6`,
  HECHO en producción; D-016).** Incluye las de "Pendiente devolución"
  (`foto_devolucion`) y "Devolución Tienda" (`foto_devolucion_tienda`), solo para gestores. Solo `js/motorizados.js`, sin servidor ni migración: `GET /ordenes/:id` ya devolvía
  `fotos` con todos los tipos que el rol puede ver. El bloque "Fotos del motorizado" pasó a ser
  **"Fotos de la orden"** (`_seccionFotosOrdenHTML`, lista `_GRUPOS_FOTOS_ORDEN`): un grupo por
  tipo de `ordenes_fotos`, solo los que tienen fotos, en el orden del flujo (Producto, Entrega,
  Cambio, Pago, Reprogramado, Ausente, Cancelado, No entregado, Devolución, Devolución tienda) y
  un grupo "Otras" para un tipo que no esté en la lista. Mismo visor de siempre
  (`verFotoEnSeccion`). **Un tipo de foto nuevo se suma también a `_GRUPOS_FOTOS_ORDEN`**, con su
  nombre. El ícono grande de la foto del producto y los botones de devolución de la zona
  amarilla/verde siguen donde estaban.
- **Descargar Excel / CSV con las URLs de las fotos (10 de noviembre de 2026, commits `cd8b257` y
  `2773762`, probado por el usuario, también la descarga sin fotos; HECHO en producción; D-016).** `js/exportar-pedidos.js` + `server/routes/ordenes.js`, sin migración. **Toca el
  servidor:** hay que reiniciarlo. Después de las 15 columnas de siempre (sin cambios, el import
  las sigue leyendo por nombre e ignora las nuevas) van 11 de fotos (`_EXPORT_COLUMNAS_FOTOS`):
  una por tipo de `ordenes_fotos` ("Foto producto (URL)", "Foto entrega motorizado (URL)", "Foto
  cambio", "Foto evidencia de pago", los 4 "Foto intento …", "Foto devolución", "Foto devolución
  tienda") + "Fotos otros tipos (URL)" para un tipo que no esté en la lista. Varias del mismo
  tipo en una celda, separadas por `" | "`, en el orden en que se subieron. Las fotos salen de
  **`POST /ordenes/fotos-export {ids}`** (nuevo, antes de `GET /:id`): de a 1000 ids por consulta,
  tope **5000 por pedido** (el cuerpo JSON no puede pasar de 100 KB con `express.json()`), alcance
  por `filtroPorRol` y tipos por rol (`tiposFotoVisiblesExport`: gestores todos, motorizado sin
  devolución, tienda solo producto, visor ninguno). El frontend pide de a 2000 ids
  (`_EXPORT_IDS_POR_PEDIDO`) con 15 s máximo en total. **La descarga nunca se bloquea por las
  fotos:** si un pedido falla, tarda o el servidor no tiene la ruta, el archivo sale igual con
  esas celdas vacías y un aviso no bloqueante ("sin las URLs de las fotos" / "a N les faltan");
  una orden con un dato raro sale con lo básico (`_filaSegura`). **Un tipo de foto nuevo se suma
  también a `_EXPORT_COLUMNAS_FOTOS`.** El 10/11 el "No se pudieron traer las fotos" del usuario
  era el servidor local viejo (arrancado antes del commit `cd8b257`): la ruta no existía (404).

- **Limpieza de producción (7 de noviembre de 2026, HECHA).** Confirmado por el usuario: con backup
  previo, corrió `server/scripts/limpiar_ordenes_y_caja.sql`. Las órdenes y toda la Caja eran de
  simulación y quedaron en 0; usuarios, tiendas, motorizados, distritos, zonas y orígenes, intactos.
  Las cifras de órdenes de las notas de abajo (como las 274 del 20/10) son historia: **hoy producción
  arranca sin órdenes**, y los ids y la numeración vuelven a empezar. Ver D-015 en `DECISIONES.md`.
- **Número de orden desde C-1 (7 de noviembre de 2026, HECHO en producción).** Confirmado por el
  usuario. Commit `bc98079`. Con la tabla vacía el código empezaba en C-1001; ahora en C-1. Con órdenes
  sigue siendo el mayor + 1. Sale de `insertarConCodigoNuevo` y de la copia de `/devolver`, en
  `server/routes/ordenes.js`, no de la base: `ordenes.id` y el código son números distintos.
- **Cambios visuales del motorizado (7 de noviembre de 2026, HECHO en producción).** Confirmado por el
  usuario. Solo frontend, sin migración.
  - **"Mis entregas de hoy"** (`feb1061`): la tarjeta usa las clases `assign-*` de Asignación. Tienda,
    distrito, cliente y monto, grandes y en negrita; el código, chico y sin negrita.
  - **Tabla del historial** (`911fa2b`): el contenedor ya tenía `overflow-x: auto`; el problema era el
    espacio. Hasta 768 px, en `#tabla-ordenes-moto-detalle`, Código deja de estar fijo (Actualizar
    sigue fijo), la barra se ve más y un aviso indica que se puede deslizar.
  - **Los 8 cuadros del detalle** (`75b952b`, clase `.moto-kpis`): 2 columnas y sin ícono hasta 768 px.
    Entre 769 y unos 950 px siguen en 4 columnas y se cortan: se dejó así a pedido del usuario.

- **Estado `anulado` (HECHO en producción).** Confirmado por el usuario: migración
  `velox_agregar_estado_anulado.sql` aplicada, después `git pull` + `pm2 restart velox`, verificado.
  Último commit en producción: `c0f1312` (cambio en `43b6e5d`). Ver D-014 en `DECISIONES.md`. `server/caja-motor.js`, `server/routes/ordenes.js`, `motorizados.js`,
  `tiendas.js`, `js/motorizados.js`, `js/pedidos.js`, `js/charts.js`, `js/exportar-pedidos.js`,
  `pages/pedidos.html`, `css/components.css`.
  - **Solo el admin** anula y vuelve atrás, desde "Actualizar orden". `PATCH /estado` rechaza al resto
    con 403, y `soloAdminSiAnulada` frena a los demás en toda ruta que modifique una orden anulada.
    Las fotos no pasan por ese control: una que ya estaba en la cola termina de subir.
  - **Override:** desde cualquier estado, sin pedir datos y sin revisar días pagados. Solo cambia el
    estado; el resto de la orden (moto, montos, medio de pago) queda tal como estaba.
  - **Cuenta cero:** no está en `ESTADOS_COBRABLES`, `ordenesPrepagadas` la excluye de Caja real y un
    día pagado queda "Difiere de lo pagado". Fuera de Asignación (`SQL_ASIGNABLE`), del motorizado
    (`filtroPorRol`, también `GET /:id`, y `/motorizados/:id/ordenes`, también para gestores), de la
    tienda y Clientes, de "Pendiente", de las devoluciones y de Evidencias.
  - **Se ve en "Todos los pedidos"** con la etiqueta "Anulado" y su filtro, pero no cuenta en los
    indicadores. Al exportar sale `ANULADO`.

- **El motorizado solo ve sus órdenes (6 de noviembre de 2026, HECHO en producción).** Confirmado por
  el usuario: `git pull` + `pm2 restart velox`, logs OK. Último commit en producción: `03f23a0`
  (cambio en `727186d`). Ver D-013 en `DECISIONES.md`. Sin migración. `server/routes/ordenes.js`,
  `js/asignacion.js`. Los motorizados con la app abierta tienen que recargarla.
  `filtroPorRol()` exige `id_motorizado = él`: "Mis entregas de hoy", Evidencias, `GET /ordenes` y
  `GET /ordenes/:id` ya no traen las sin asignar. La pantalla Asignación lee de un endpoint propio,
  `GET /ordenes/para-asignacion` (`filtroAsignacion()`): las suyas + las sin asignar asignables,
  nunca las de otro. **Un listado nuevo del motorizado usa `filtroPorRol`, no `filtroAsignacion`.**

- **Las 3 cajas con un solo motor + Caja de motorizados rehecha (6 de noviembre de 2026, HECHO en
  producción).** Confirmado por el usuario: migración `velox_agregar_fotos_pago_moto.sql` aplicada,
  después `git pull` + `pm2 restart velox`, logs OK. Último commit en producción: `03f23a0` (cambios
  en `b50d396`, `933e6e4`, `9178ac6`). Ver D-012 en `DECISIONES.md`.
  - **Motor** `server/caja-motor.js`: `calcularOrdenCaja()` es la ÚNICA definición de la plata de
    una orden, en céntimos (delivery, retenido, plata en mano del moto, plata directa a Velox,
    pago al moto, prepago, saldos, vías). Sin sesión ni roles, para que después lo usen las vistas
    de la tienda y del moto (no construidas). `ordenesCaja()` trae las órdenes cobrables;
    `cuadreCaja()` es el control de cuadre; `sumaEnCajaTienda` / `sumaEnCajaMoto` (hoy iguales:
    entregado, ausente, devolución) los usa `ordenes.js`.
  - **Motorizados:** saldo = efectivo + Yape que pasaron por sus manos − su pago. Pago Velox y
    Pago tienda no suman. Cobra en entregado, ausente y devolución. Pantalla igual a Caja Tienda;
    "Marcar pagado" liquida el rango con foto obligatoria (1 a 5, `encolarFotoPagoMoto`, tablas
    `caja_liquidaciones_motorizados` y `_fotos`, carpeta R2 `pagos-moto/`), en transacción y con
    `fecha_pago` de Lima. **Los días con órdenes en proceso no se liquidan** (el moto ya no podría
    cerrarlas). Rutas de fotos: una sola fábrica, `rutasFotosLiquidacion()`, para tiendas y motos.
  - **Días pagados (tiendas y motos):** el saldo sale de lo guardado; si no coincide con lo que dan
    hoy los pedidos, "Difiere de lo pagado". Delivery, retenido y el detalle van en vivo, porque lo
    guardado es por día y solo tiene el saldo. Los días pagados con la regla vieja van a decir
    "Difiere" y es esperable.
  - **Liquidez:** teórica, en vivo, por fecha de reparto. Ganancia = delivery − pago a motos. Se
    fueron "Devoluciones", "Líquido neto" y "Caja teórica". Vías (efectivo, Yape, depósito) y línea
    de cuadre.
  - **Caja real:** lo liquidado por `fecha_pago` y con montos guardados; Pago Velox y prepagos por
    `fecha_reparto`. Prepagos no cobrables en línea aparte, fuera del cuadre. Días viejos del moto:
    vías "sin desglose" y su Pago Velox no se vuelve a sumar (ya estaba en su `monto_cobrado`).
  - **Vías:** efectivo moto → efectivo, Yape moto → Yape, Pago Velox → depósito, prepago según su
    método, Pago tienda no cuenta. Lo que pagan las tiendas al liquidar no se cuenta.
  - **Cuadre:** saldo motos + saldo tiendas + Pago Velox + prepagos = delivery − pago a motos.
    `node scripts/verificar-cuadre-cajas.js [--desde= --hasta=]` (solo lectura, desde `server/`).
  - **Devolución tardía:** `/devolver-tienda` no se bloquea por el día pagado del moto: lo pagado no
    cambia, el día queda "Difiere" y ese viaje se resuelve a mano.
  - **Dos bugs de producción corregidos:** `_soles` de `entregas-moto.js` pisaba la de Caja
    ("− S/ -50.00"; ahora `_solesCaja`), y `aplicarFiltroMotos` / `filtroRapidoMotos` /
    `limpiarFiltroMotos` de `motorizados.js` pisaban los de Caja (ahora `...MotosCaja`): el filtro
    de fechas de la Caja de motos no hacía nada. **Ojo: todo el JS va en globales y un nombre
    repetido pisa al otro sin avisar.**
  - **Probar en local:** `server/scripts/datos_prueba_cajas.sql` (tienda y moto "PRUEBA CAJA",
    órdenes PRB-*, se niega a correr fuera de esta PC) y `borrar_datos_prueba_cajas.sql`.

- **Foto del pago en "Marcar pagado" de Caja Tienda (4 de noviembre de 2026, HECHO en
  producción).** Confirmado por el usuario el 4 de noviembre de 2026: migración
  `velox_agregar_fotos_pago_tienda.sql` aplicada con `sa`, después `git pull` + `pm2 restart
  velox`, logs limpios. Último commit en producción: `e07d53e` (cambio en `5d9e9c0`). Ver D-011
  en `DECISIONES.md`. `server/routes/caja.js`, `server/r2.js`, `server/almacenamiento-local.js`,
  `js/cola-fotos.js`, `js/indicador-fotos.js`, `js/caja.js`, `pages/caja.html`. **Toca el
  servidor.**
  - "Marcar pagado" abre primero el paso de foto (Tomar foto con `pedirFoto` / Subir imagen,
    varias; mín. 1, hasta 5, quitar con la ×), después la confirmación de días + monto, después
    `POST /caja/tiendas/pagar` con `fotos` (1–5; sin eso, 400), que crea la liquidación
    (`caja_liquidaciones_tiendas`) y le cuelga los días (`caja_pagos_tiendas.id_liquidacion`).
    Recién con la liquidación creada las fotos entran a la cola (`encolarFotoPagoTienda`). Si
    el POST falla (sin señal, 409), la ventana sigue abierta con las fotos.
  - Subida: la cola de siempre con un destino opcional (`item.destino.base`): mismas tres rutas
    bajo `/api/caja/tiendas/liquidaciones/:id/` (`evidencia/presigned`, `foto/registrar`,
    `foto/local` + `GET foto/:fotoId`), carpeta R2 `pagos-tienda/liquidacion-<id>/`, tabla
    `caja_liquidaciones_tiendas_fotos`, tope 5, dedup por `idSubida`. En el indicador sale como
    "Pago a tienda · <tienda>".
  - Historial: con "Pagados" o "Todos", el detalle de la tienda lista "Pagos registrados"
    (fecha, días, monto, quién, "N fotos por subir") y "Ver fotos" abre las miniaturas (lazy);
    tocar agranda. Se refresca solo cuando llega una foto (`velox:foto-subida`).
  - `/pagar` ahora es transaccional con bloqueo por día: si otro usuario liquidó un día en el
    medio, 409 y no se pisa nada.

- **Caja Tienda rehecha (4 de noviembre de 2026, HECHO en producción).** Confirmado por el
  usuario el 4 de noviembre de 2026, en el mismo deploy que la foto del pago (último commit
  `e07d53e`; cambio en `18f2c5f`). Sin migración propia: usa
  las columnas que ya existían. `server/routes/caja.js`, `server/routes/ordenes.js`, `js/caja.js`,
  `pages/caja.html`, `js/pedidos.js`, `js/motorizados.js`. **Toca el servidor:** hay que reiniciarlo.
  Liquidez y la Caja de motorizados no se tocaron.
  - **Una sola función** `calcularCajaTienda()` (en céntimos) por pedido, en su `fecha_reparto`.
    Cobrables: `entregado`, `ausente`, `devolucion` (cancelado, reprogramado, no entregado y en
    proceso no suman). Delivery = `delivery_total`. Retenido = `monto_cobrado` solo si es
    entregado + contraentrega + `medio_pago` en Pago Velox (`pago-empresa`), Yape o efectivo al
    moto; con "Pago tienda" o medio por definir (NULL), 0. Postpago: saldo = delivery − retenido;
    prepago (`pago_velox = 'PAGADO'`): saldo = − retenido. > 0 nos debe, < 0 le debemos.
    Cambios contra la Caja anterior: el cancelado prepagado ya no da devolución; el ausente ya
    no resta lo cobrado; "Pago tienda" ya no cuenta como cobrado por Velox.
  - **Endpoints:** `GET /caja/tiendas?desde&hasta&estado=pendientes|pagados|todos` (resumen por
    tienda + KPIs, que miran siempre lo pendiente del período), `GET /caja/tiendas/:id/detalle`
    (por pedido + totales) y `POST /caja/tiendas/pagar {id_tienda, desde, hasta}` (liquida, en
    una transacción, todos los días pendientes de la tienda en el período; sigue siendo por día
    en `caja_pagos_tiendas`). Solo "desde" = ese único día. `fecha_pago` = hoy en Lima (arregla
    el bug de `GETDATE()` en tiendas; el de motorizados sigue, ver Pendiente).
  - **Pantalla:** 5 KPIs (por cobrar, por devolver, posición neta, al día, con saldo),
    Pendientes / Pagados / Todos + buscador, una fila por tienda (ciclo, pedidos, delivery,
    retenido, saldo grande verde/ámbar, estado, "Marcar pagado") y el ojito abre el detalle por
    pedido **inline** con totales, badges de estado, chip PAGADO / Pendiente (PAGADO = prepago o
    día liquidado) y "Editar orden" (el mismo modal "Actualizar orden"; avisa antes si el día ya
    está pagado). Refresco de 8 s sin repintar si nada cambió; el detalle abierto se mantiene.
  - **Devolución Tienda** deja la orden en estado `devolucion` (estado final, la Caja cobra su
    delivery), salvo que ya fuera entregado / ausente (ej. un cambio entregado). Si su día ya
    está pagado para la tienda, 400 (`diaPagado`). `sumaEnCajaTienda()` en `ordenes.js` ahora
    es entregado / ausente / devolución.

- **Asignar órdenes pendientes con foto + tienda (3 de noviembre de 2026, HECHO en
  producción).** Confirmado por el usuario el 3 de noviembre de 2026: `git pull` + `pm2 restart
  velox`, sin migración. Último commit en producción: `7996d0e` (cambio en `0347988`; ver D-010
  en `DECISIONES.md`). `server/routes/ordenes.js`, `js/asignacion.js`, `js/entregas-moto.js`,
  `js/ordenes-pendientes.js`, `css/components.css`. **Toca el servidor:** hay que reiniciarlo.
  - **Asignable** = no pendiente (como siempre, con o sin foto) **o** pendiente con tienda real
    y foto del producto (`SQL_ASIGNABLE`; `SELECT_ORDEN` devuelve `asignable`). Lo usan
    Asignación, `filtroAsignacion()` (el motorizado ve y se autoasigna las asignables) y
    `/asignar` (400 explicando si falta la tienda o la foto).
  - **Sigue pendiente después de asignarla:** la marca `datos_pendientes` no depende del
    motorizado; queda en "Pendiente" (con la marca "Asignada a X") y con "Por completar" hasta
    que se completan sus datos.
  - **No se puede cerrar con datos pendientes** (`ERROR_CIERRE_PENDIENTE`, 400 con
    `datosPendientes: true`): `/resolver` (ya estaba) y `/estado` cuando cambia a algo distinto
    de `en-proceso` (mandar el mismo estado pasa). `/completo` no cambia el estado; como
    "Actualizar orden" lo manda antes que `/estado`, completar los datos y cerrar en el mismo
    guardado funciona. Motivo: delivery, pago al moto y cobrado salen del distrito y del monto,
    que faltan; la Caja contaría ceros.
  - **"Autoasignar todos" no las reparte** (sin distrito no hay zona): se asignan a mano por la
    foto.
  - Pantallas: en Asignación, "Por completar", "Distrito por definir" (para todo distrito
    `SIN DEFINIR`, también el de la cámara azul) y "Cliente por completar", en ámbar. En "Mis
    entregas de hoy", en vez de EMPEZAR: "Faltan datos: la oficina los está completando", y
    "Por cobrar: por completar" en vez de "Sin cobro"; al completarse, el refresco de 8 s
    habilita EMPEZAR. Al cerrar una orden no se salta a una pendiente.

- **"Subir imagen" en las dos cámaras de "Todos los pedidos" (3 de noviembre de 2026, HECHO en
  producción).** Confirmado por el usuario el 3 de noviembre de 2026 (mismo deploy, último
  commit `7996d0e`; cambio en `6d1a986`). Sin migración ni cambios en el servidor
  (`js/pedidos.js`, `pages/pedidos.html`).
  - **Cámara azul** (y la de adentro de "Nueva orden"): el visor tiene "Capturar", "Subir
    imagen" y "Cancelar". La imagen de la galería sigue el mismo camino que la foto tomada
    (`onFotoProductoSeleccionada`: comprime, queda en memoria, abre "Nueva orden" en el flujo
    rápido; entra a la cola al guardar la orden). Input nuevo `f-orden-foto-galeria-rapida`.
  - **Ráfaga ⚡:** después de la tienda, el visor tiene "Capturar", "Subir imágenes" (varias de
    la galería, input `f-orden-fotos-rafaga-galeria` con `multiple`) y "Terminar". Cada imagen
    se cuenta al instante, se comprime de a una en el orden elegido y entra a la cola con
    `encolarFotoRafaga` y la tienda de esa ráfaga, igual que una foto capturada (la cola crea
    la orden y sube la foto). `_rafagaSesion` evita que las que terminan de prepararse después
    de "Terminar" toquen el contador o la tienda de la ráfaga siguiente.
  - **Si la cámara en vivo no abre** (permiso, cámara rota, http por IP), los dos visores ya no
    se cierran: ocultan el video, muestran un aviso y "Capturar" abre la cámara nativa
    (`_camaraSinVivo` / `_rafagaSinVivo`, el respaldo de antes). Si se cierra el visor mientras
    se pide el permiso, la cámara se apaga al llegar.

- **"Subir imagen" en todas las fotos del motorizado (2 de noviembre de 2026, HECHO en
  producción).** Confirmado por el usuario el 2 de noviembre de 2026: `git pull` + `pm2 restart
  velox`, sin migración. Último commit en producción: `036875a` (cambio en `d764f63`). En "Mis entregas de hoy"
  (`js/entregas-moto.js`, `_slotFotoEnt`) la foto de entrega, la del cambio y las de OTROS
  (reprogramado / ausente / cancelado) ahora tienen "Tomar foto" y "Subir imagen", como ya
  tenían el pago y DETALLE, por si la cámara falla. Se borró `_ENT_TIPOS_CON_GALERIA`. Mismo
  camino que antes: galería → compresión → borrador → cola → R2 después de `/resolver`.

- **Asignación con foto del producto (2 de noviembre de 2026, HECHO en producción).** Confirmado
  por el usuario el 2 de noviembre de 2026: `git pull` + `pm2 restart velox`, sin migración.
  Último commit en producción: `f5a39f4`. Commits `4894925`, `167c29e`, `16f4eca` (todo en
  `js/asignacion.js` y `css/components.css`).
  - En "Pedidos pendientes de asignación" y en "Órdenes asignadas al motorizado" cada orden
    muestra una miniatura de 64 px de su `foto_producto_url` (la que ya devuelve `GET /ordenes`,
    también al motorizado para las sin asignar), con `loading="lazy"` para gastar menos datos.
    Al tocarla se ve en grande (capa `#asig-foto-grande`, se cierra tocando o con Escape). Sin
    foto, o si no carga, un ícono gris. Es la foto completa de R2 (no hay miniaturas aparte).
  - Los dos paneles usan el mismo bloque de datos (`_datosOrdenAsig`): tienda, distrito y
    cliente grandes y en negrita; el código chico abajo con su etiqueta de estado. Las asignadas
    ahora muestran también el cliente. Los datos se escapan al armar el HTML.
  - El sondeo de 10 s ya no repinta un panel si nada cambió (firma guardada en el elemento),
    para que las miniaturas no parpadeen ni se vuelvan a pedir.

- **Deploy del 29/10 HECHO en producción** (confirmado por el usuario el 29 de octubre de
  2026). Sin migración: `git pull` + `pm2 restart velox`. Último commit en producción:
  `7cba834`. Quedan en producción (detalle más abajo):
  - Catálogo de tiendas + accesos con contraseña aleatoria + filtro de activos (`96044c3`).
  - Resetear contraseña de tiendas y motorizados, por fila y en masa (`7cba834`).

- **Deploy del 28/10 HECHO en producción** (confirmado por el usuario el 29 de octubre de
  2026). Migración `velox_agregar_motivo_no_entrega.sql` aplicada en el servidor con `sa`
  **antes** del pull; después `git pull` + `pm2 restart velox`. Último commit en producción:
  `a0b71c8`. Quedan en producción las 3 funciones nuevas (detalle más abajo):
  - Fotos de devolución (`234d539`).
  - Vista del motorizado "Mis entregas de hoy" (`2c77411`).
  - Foto del pago también con Efectivo + "Subir imagen" desde la galería (`a0b71c8`).

- **Catálogo de tiendas + accesos + filtro de activos (29 de octubre de 2026, en producción).** No
  necesitó migración.
  - **Página "Tiendas"** (`pages/tiendas.html`, `js/tiendas.js`; reemplaza en el menú a "Usuarios
    Tienda", que se borró): todas las tiendas sin filtro de fecha, buscador, filtros de estado y
    acceso, "Agregar tienda", editar, **Desactivar / Reactivar** (`PATCH /tiendas/:id/estado`) y
    "Crear acceso". El alta/edición salió de "Clientes / Tiendas", que queda como resumen de plata.
    Solo el nombre es obligatorio (antes RUC y correo, y ninguna tienda importada los tiene: no se
    podía editar ninguna); `POST`/`PUT /tiendas` responden 400 "Ya existe una tienda con ese
    nombre." (antes 500). `GET /tiendas` devuelve `tiene_usuario`.
  - **Accesos** (`js/accesos.js`, solo admin): "Crear accesos faltantes" en Tiendas y "Crear accesos
    de motorizados" en Usuarios. Lista las activas sin usuario (`GET /auth/tiendas-libres` /
    `motorizados-libres`, por el vínculo, no por el correo), con casillas; crea con el mismo
    `POST /auth/usuarios`, correo armado con el nombre (número si está tomado) y **contraseña
    aleatoria** de 12 caracteres, mostrada **una sola vez** con Copiar y Descargar CSV. Se borró el
    masivo viejo de contraseña de fórmula (nombre + un sufijo común): los 89 usuarios de tienda que ya
    existen la siguen teniendo (Fase 4: se arregla con el reseteo, abajo).
    `POST /auth/usuarios` ahora rechaza un segundo usuario para la misma tienda.
  - **Resetear contraseña** (solo admin, mismo `js/accesos.js`: `abrirResetearAccesos` →
    `resetearAccesos`): botón "Resetear contraseña" en cada tienda con acceso (Tiendas) y en cada
    usuario de tienda o motorizado (Usuarios; no en admin/operador/visor), y "Resetear contraseñas"
    en masa en las dos páginas (lista con casillas, nada marcado al abrir, buscador; en Usuarios
    respeta el filtro de rol). Pide confirmación avisando que la anterior deja de funcionar; pone
    una aleatoria de 12 con `PATCH /auth/usuarios/:id/password` (no toca correo, estado ni
    vínculo) y la muestra una sola vez con Copiar / CSV. Las sesiones ya abiertas siguen hasta
    que vence su token (12 h): el JWT no depende de la contraseña.
  - **Usuarios:** filtro por rol + buscador, vínculo con la tienda, y el rol tienda entra a ver su
    usuario (como el motorizado) para cambiar su contraseña. "Cambiar contraseña" ahora pide la
    actual a quien no es admin (antes no la mandaba y el servidor la exigía) y el servidor responde
    400, no 401, si está mal (el 401 mandaba al login).
  - **Activos:** las selecciones (crear orden, ráfaga, Pendiente, asignar) ya eran solo activos; se
    completó el combo de tienda de "Actualizar orden" (activas + la que la orden ya tiene). En el
    servidor, `POST /ordenes` rechaza tienda o motorizado inactivo (y uno que no existe),
    `/asignar` rechaza motorizado inactivo salvo que la orden ya fuera suya (antes un nombre
    desconocido la desasignaba sin avisar) y `/completo` rechaza **pasar** a una tienda inactiva.
    Los filtros de tienda/motorizado de Pedidos, Pendiente devolución y Devolución Tienda tienen la
    casilla **"Mostrar inactivos"** (`opcionesFiltroTiendas` / `opcionesFiltroMotorizados` en
    `js/pedidos.js`). El filtro de tienda de Asignación sigue solo con activas.

- **Deploy de la sesión del 22–23/10 HECHO en producción** (confirmado por el usuario el 27 de
  octubre de 2026). `main` está pusheado y en el servidor se hizo `git pull` + `pm2 restart
  velox`, así que todo lo commiteado hasta `a5ec7ab` está en producción (fecha de
  asignación/reparto, reprogramadas que vuelven a Asignación, ráfaga con tienda,
  export, "Por cobrar").
  - Migración `velox_agregar_fecha_reparto.sql` aplicada en el servidor.
  - Limpieza + import corridos en producción: quedaron las **274 órdenes del 20/10** (241
    entregado, 28 reprogramado, 5 cancelado, ids 1–274). El import creó 22 tiendas, 4
    motorizados (DAVID, FERNANDO, Expres AGENCIA, Expres LIMA) y el distrito
    LURIGANCHO - CHOSICA. Los ids de producción no tienen por qué coincidir con los de local.
  - **R2 activo en producción** (ver abajo).
  - Se resetearon las contraseñas de `root`, `sa` y `velox` del servidor (las tiene anotadas el
    usuario; **nunca** en el repo). `velox_app` sigue sin permisos de `ALTER`: las migraciones y los scripts de
    limpieza se corren con `sa`.

- **Resumen de la sesión del 22–23 de octubre de 2026** (ya en producción, ver arriba). El
  detalle de cada punto está más abajo.
  - Limpieza de las órdenes de ejemplo + import de las **274 órdenes reales del 20/10/2026**
    (241 entregado, 28 reprogramado, 5 cancelado; todas con fecha de reparto 20/10).
  - Botón **Descargar Excel / CSV** en "Todos los pedidos".
  - **Fecha de reparto**: Pedidos, la vista del motorizado y la Caja trabajan por el día de
    reparto, no por el de creación. De paso se arregló el bug UTC de la copia de "ausente".
  - Etiqueta **"Por cobrar"** (antes "Cobrado") en los campos donde se carga el monto ("Nueva
    orden", "Actualizar orden", ventana "Pendiente") y en sus mensajes de error (frontend y
    `PATCH /completar-datos`). En la Caja, Motorizados, Clientes y el dashboard sigue "Cobrado":
    ahí es plata ya cobrada (solo entregadas / ausentes). "Total por cobrar" de la Caja es otra
    cosa (lo que la tienda le debe a Velox) y no se tocó.
  - Scripts en `server/scripts/`: `limpiar_ordenes_y_caja.sql` (del 7/11, ver abajo), `importar-ordenes-excel.js`,
    `leer-xlsx.js`, `revisar_dias_pagados_fecha_reparto.sql`. Migración (gitignored, solo
    en la PC): `velox_agregar_fecha_reparto.sql`, ya aplicada en producción.
  - Backups locales en la carpeta `Backup` de SQL Server:
    `velox_courier_antes_import_20261022.bak` y `velox_courier_antes_fecha_reparto_20261023.bak`.

- **Vista del motorizado: "Mis entregas de hoy" (28 de octubre de 2026, en producción).** Usa la
  columna `ordenes.motivo_no_entrega NVARCHAR(300) NULL` (migración
  `velox_agregar_motivo_no_entrega.sql`, aplicada en local y en producción). Todo en `js/entregas-moto.js`
  (estilos al final de `css/components.css`).
  - Arriba de la página Motorizados, solo para el rol motorizado: sus órdenes de **hoy** (siempre
    hoy, sin importar el filtro de fecha) en `en-proceso`, con un botón EMPEZAR grande. Se
    refresca cada 8 s; la orden cerrada desaparece. La tabla de abajo no cambió.
  - EMPEZAR abre una pantalla sobrepuesta: foto del producto, datos (tienda, distrito, por
    cobrar / cliente, método de pago, condición especial), dirección y teléfono, y abajo
    COMPLETAR / OTROS / DETALLE. Al cerrar una orden **vuelve a la lista** (desde el 10/11; antes
    abría sola la siguiente) y el motorizado elige la próxima con EMPEZAR ("← Lista" vuelve sin
    cerrar); lo llenado queda en memoria por orden mientras no se cierre.
  - **COMPLETAR** (entregado): foto de entrega siempre; foto del cambio si la orden tiene
    condición especial (reemplaza "Recibido": con esa foto, "Actualizar orden" ya no lo pide); en
    contraentrega, cómo se cobró y foto del pago **solo con Pago tienda / Pago Velox**
    (`_ENT_MEDIOS_CON_FOTO`; desde el 14/11, igual que "Actualizar orden": ver la nota de esa fecha
    arriba. Hasta entonces la pedía con los 4 medios, efectivo incluido).
    **OTROS**: reprogramado / ausente / cancelado, cada uno con su foto y un comentario opcional.
    **DETALLE** (no entregado): motivo de una lista (no contesta, dirección errada, cliente no
    tenía el dinero, rechazó el producto, otro + texto) y de 1 a 3 fotos.
  - **Todas** las fotos de esta vista (entrega, cambio, pago, OTROS y DETALLE) tienen dos
    botones: "Tomar foto" (cámara) y "Subir imagen" (galería: captura del Yape, voucher, o
    cualquier foto si la cámara falla; `subirImagenEntrega`). La imagen se comprime igual que la
    foto y sigue el mismo camino (borrador → cola → R2). Hasta el 2/11 entrega, cambio y OTROS
    eran solo cámara (ver la nota de esa fecha arriba).
  - Cerrar es un solo pedido nuevo, `PATCH /ordenes/:id/resolver` (un UPDATE: estado, medio de
    pago, motivo). Solo órdenes `en-proceso` con motorizado (409 `yaResuelta` si ya se cerró),
    con `ifVersion`, y revisa que el día no esté pagado en la Caja (`bloqueoPorResolverEnDiaPagado`;
    se extrajeron `tiendaConDiaPagado` / `motoConDiaPagado` de `bloqueoPorDiaPagado`). Necesita
    señal en ese momento (encolarlo sin señal quedó para una etapa 2); sin señal, la pantalla
    avisa y conserva las fotos.
  - Fotos: van a la cola recién cuando `/resolver` respondió bien. Tipos nuevos `foto_entrega`
    (`entregas/`), `foto_cambio` (`cambios/`), `foto_reprogramado`, `foto_ausente`,
    `foto_cancelado` y `foto_no_entregado` (`intentos/`); la del pago es la
    `evidencia_medio_pago` de siempre. Tope de seguridad de 10 por tipo y por orden
    (`MAX_FOTOS_MOTORIZADO_POR_TIPO`, en `rechazoPorTipoFoto`). Las ven los gestores y el
    motorizado de la orden; la tienda no.
  - "Actualizar orden" tiene un bloque con las fotos (cada una en su grupo + el motivo del último
    intento); desde el 10/11 se llama "Fotos de la orden" y muestra todos los tipos (ver arriba). `GET /ordenes/:id` devuelve `fotos` (todas las que ese rol puede ver;
    reemplaza a `fotos_devolucion`) y `SELECT_ORDEN` devuelve `motivo_no_entrega`.

- **Fotos de devolución (28 de octubre de 2026, en producción).** No necesita
  migración. "Confirmar devolución" (columna de la tabla en Pedidos / Pendiente devolución, y el
  botón amarillo de "Actualizar orden") y "Devuelto" de Devolución Tienda piden **primero** una
  foto (`pedirFoto()` en `js/camara-foto.js`: cámara → vista previa → "Usar foto y confirmar";
  reemplaza al `confirm()`), después hacen la acción de siempre y recién ahí la foto entra a la
  cola (`encolarFoto`). Si el PATCH falla, la foto se guarda en memoria para el reintento.
  - Tipos nuevos en `ordenes_fotos`: `foto_devolucion` (una por vuelta a la oficina, tope
    `MAX_FOTOS_DEVOLUCION = 5`) y `foto_devolucion_tienda`. Carpetas R2 `devoluciones/` y
    `devoluciones-tienda/` (`CARPETAS` en `server/r2.js`). Solo las suben y las ven los gestores
    (`rechazoFotoDevolucion`, `puedeVerFotoOrden`).
  - **Tope de 5 = tope de fotos, no de reprogramaciones:** con 5 fotos ya no se pide foto (aviso
    con `confirm()`) y la devolución se confirma igual; `devuelto` sigue contando. El servidor
    rechaza la sexta con 409 en `presigned`/`registrar`/`local`, salvo el reintento de una foto
    ya registrada (mismo `idSubida`).
  - Se ven en "Actualizar orden": en la zona amarilla al lado del botón y en la verde ("Producto
    devuelto — confirmado"), como botones 1…5 / "Tienda" que cargan la foto al tocarlos. Vienen
    en `GET /ordenes/:id` (`fotos_devolucion`, solo para gestores); `SELECT_ORDEN` devuelve
    `fotos_devolucion_total`.

- **R2 (Cloudflare): ACTIVO en local y en producción.** En producción se pusieron las 5
  variables `R2_*` en el `.env` del servidor + `pm2 restart velox`; confirmado por el usuario
  (27 de octubre de 2026) que las fotos suben a `pub-b64e...r2.dev/productos/`. El modo prueba
  (`uploads_local/`) ya no se usa en ningún lado, salvo que falte alguna variable.
  Cuenta R2 creada, bucket `velox-fotos`, las 5 variables `R2_*` en el `server/.env` de cada
  máquina (nunca en el repo), URL pública `pub-b64e...r2.dev`. CORS del bucket configurado para
  `http://localhost:3000` y `https://sistema.veloxcourierperu.com` (métodos PUT y GET,
  encabezados `content-type` y, desde el 10/11, `cache-control` para el reporte en imagen: el
  navegador sube directo a R2 desde `js/cola-fotos.js` y `js/reporte-tienda.js`).
  Probado el 21 de octubre de 2026: las fotos (incluida la ráfaga) suben a R2, se ven con su
  URL pública y quedan registradas en `ordenes_fotos` con la URL de R2, sin duplicados.
  Ojo: el servidor usa R2 apenas las 5 variables tienen **cualquier** valor; si una falta o
  está vacía, vuelve al modo prueba (`uploads_local/`).

- **Fecha de reparto (23 de octubre de 2026, en producción; ver D-009 en `DECISIONES.md`).**
  La fecha que manda es el día en que la orden sale a entregar, no el de creación: **entrega del
  día = cobro del día**. Columna calculada `ordenes.fecha_reparto = ISNULL(fecha_asignacion,
  fecha)` (migración `velox_agregar_fecha_reparto.sql`, aplicada en local y en producción). La usan "Todos los
  pedidos" (`GET /ordenes?fecha=`), la página Motorizados, **toda la Caja** (tiendas,
  motorizados, liquidez, caja real incluido el prepago, y los dos "Marcar pagado"), Clientes y
  el dashboard. `ordenes.fecha` (creación) no cambia: queda como dato histórico, se muestra en
  gris ("creada el …") y es la columna FECHA DE CREACION del export/import. Sin asignar, la
  orden se ve en su día de creación.
  - `PATCH /asignar` acepta `fechaReparto` (solo gestores): entre el día de creación y hoy + 7
    (`DIAS_REPARTO_ADELANTE`). Sin fecha: conserva la que tenía; si no tenía, hoy (Lima). El
    motorizado que se autoasigna siempre queda con hoy. **Pasar una orden a otro motorizado ya
    no la mueve de día** (antes iba a hoy): para reprogramarla se elige la fecha.
  - **Días ya pagados:** si la orden suma en la Caja (entregado / ausente, o cancelado
    pre-pagado) y cambia de día o de motorizado, y el día de origen o destino ya está pagado
    para su tienda o su motorizado, `/asignar` responde 400 (`diaPagado: true`) con el motivo.
    Las reprogramadas / en proceso no suman, se mueven siempre. La Caja no tiene "desmarcar".
  - Pantallas: selector "Fecha de reparto" en Asignación (para asignar pendientes y
    autoasignar; "Reasignar" conserva el día) y campo en "Actualizar orden" (oculto para el
    motorizado). En ese modal `/asignar` ahora va **primero**, así un rechazo no deja nada
    guardado a medias.
  - La copia que crea "ausente" al confirmar la devolución usa la fecha de Lima (antes
    `GETDATE()` del servidor, que en UTC daba el día siguiente después de las 19:00).
  - Con los datos importados: el 20/10 pasa de 231 a 274 órdenes (las 43 creadas del 13 al 19
    se repartieron el 20) y los días 13–19 quedan vacíos.
  - `server/scripts/revisar_dias_pagados_fecha_reparto.sql` (solo lectura) lista las órdenes
    que cambiarían de día en días ya pagados. Se usó antes de subir; queda por si hace falta.

- **Descargar Excel / CSV en "Todos los pedidos" (23 de octubre de 2026, commit `55613a7`, en
  producción).** `js/exportar-pedidos.js` exporta solo las filas **visibles** de la tabla
  (cada `<tr>` lleva `data-id`; se cruzan con `_ordenesCache`), así respeta la fecha y todos los
  filtros. Mismas 15 columnas y orden que el Excel de importación, para poder reimportarlo
  (probado ida y vuelta); desde el 10/11, después van 11 columnas de URLs de fotos (ver arriba). Sin librerías: el `.xlsx` es un zip sin comprimir armado a mano
  (fecha como fecha real `dd/mm/yyyy`); el CSV va con BOM UTF-8 y **separado por `;`**, porque
  en Windows es-PE el separador de listas es `;` y con comas Excel lo abre en una sola columna.
  REPROGRAMADOS PARA HOY = "SI" si las observaciones dicen "Reprogramado para hoy" o si
  `fecha_asignacion` > `fecha`; por eso `SELECT_ORDEN` ahora devuelve `fecha_asignacion`.

- **Importación de órdenes desde Excel (22 de octubre de 2026, commit `c15090d`).** En local se
  borraron las órdenes de ejemplo y se cargó el día real 20/10/2026 desde
  `D:\subir sist velox.xlsx` (274 órdenes: 241 entregado, 28 reprogramado, 5 cancelado). Backup
  previo en la carpeta `Backup` de SQL Server: `velox_courier_antes_import_20261022.bak`. Tres
  scripts en `server/scripts/`:
  - `limpiar_ordenes_y_caja.sql` (reemplaza al script de limpieza de ese momento) — vacía `ordenes`,
    las tablas `caja_*` y todo lo que dependa de ellas por FK, y reinicia sus identity. Los
    dependientes y el orden de borrado salen del esquema al correr. No toca tiendas, motorizados,
    usuarios, distritos, zonas ni orígenes. Las fotos (R2 o `uploads_local/`) quedan huérfanas: solo
    se borran sus filas.
  - `limpiar_ordenes.sql` — **OBSOLETO, no usar.** Se deja solo como referencia (lista fija de
    tablas, anterior a las liquidaciones). El script de limpieza vigente es `limpiar_ordenes_y_caja.sql`.
  - `importar-ordenes-excel.js` — sin flags solo valida (nombres que no existen + filas raras) y
    no escribe nada. Con `--insertar --fecha-asignacion=YYYY-MM-DD` crea las tiendas,
    motorizados y distritos que falten e inserta todo en **una transacción** (todo o nada).
    Resuelve los ids por nombre al correr (sin mayúsculas, tildes ni espacios de más), así que
    sirve igual en el servidor. Los montos salen como en el sistema: delivery y pago al moto con
    la tarifa del distrito, valor del producto = cobrado − (delivery + adicional), mínimo 0.
    El pago al moto es la tarifa del distrito + el adicional del Excel (negativos incluidos).
    "Expres LIMA" y "Expres AGENCIA" son motorizados reales (en local: id 25 y 26; el "Expres"
    id 6 es otro y no se usa); si faltan se crean como cualquier otro, solo con nombre e
    inicial. Un distrito nuevo solo se crea si tiene su tarifa en `DISTRITOS_NUEVOS`; se niega
    a importar si ya hay órdenes de ese día (salvo `--forzar`).
  - `leer-xlsx.js` — lector de `.xlsx` sin dependencias (el `.xlsx` es un zip con XML).

  **Ya corridos en producción.** Si se vuelven a usar en el servidor:
  `limpiar_ordenes_y_caja.sql` borra **TODAS** las órdenes y toda la Caja (backup antes, app parada
  con `pm2 stop velox` y sin fotos en cola en los teléfonos, porque los ids se reutilizan); se corre
  con `sa`, porque `velox_app` no alcanza para el backup ni para `DBCC CHECKIDENT`. El import se corre
  primero sin flags y se revisa la validación antes de `--insertar`.

- **En producción: el motorizado ve sus órdenes el día en que se le asignaron.** Columna
  nueva `ordenes.fecha_asignacion` (migración ya aplicada en producción, ver abajo), la llena `/asignar`. La
  página Motorizados (resumen, tarjetas y detalle, para todos los roles) la usa. Desde el
  cambio "Fecha de reparto" (arriba) también la usan la Caja y el resto de las pantallas, vía
  `ordenes.fecha_reparto`: el pendiente de que la Caja agrupaba por `ordenes.fecha` quedó resuelto.
- **En producción: reprogramadas y no entregadas vuelven a Asignación.** Al confirmar la
  devolución (`PATCH /:id/devolver`) pasan a `en-proceso` **sin motorizado** y con
  `fecha_asignacion` vacía (vuelven a verse en su día de creación); al reasignarlas, `/asignar`
  les pone el día elegido (o hoy). Depende de la
  migración `velox_agregar_fecha_asignacion.sql`. "Pendiente devolución" y "Devolución Tienda"
  ahora refrescan suave (sin "Cargando..." y sin repintar si nada cambió).

- **En producción (20 de octubre de 2026): ráfaga con tienda + "Pendiente" con
  destinatario/distrito/cobrado.** No necesita migración (todas las columnas ya existen).
  Commits `aad7979` (parte 1) y el siguiente (parte 2).
  - **⚡ ahora pide primero la tienda** (modal `#rafaga-tienda-overlay` en `pages/pedidos.html`,
    mismo buscador que "Nueva orden"); recién después abre la cámara. Una tienda por ráfaga;
    la cámara la muestra arriba del contador. La tienda viaja guardada con cada foto en la
    cola (`item.rafaga.tienda`) y `POST /rafaga` la usa; si no viene (fotos viejas en cola) o
    ya no es válida, usa la tienda comodín. "Terminar" vuelve a "Todos los pedidos" (desde el
    19/11; antes abría la ventana "Pendiente").
  - **`CAMPOS_PENDIENTES` = destinatario, distrito, cobrado.** "Tienda distinta del comodín"
    es un chequeo **fijo** (`tieneTiendaReal`), fuera de la lista: las pendientes viejas con
    tienda `SIN DEFINIR` llegan con `falta_tienda` y solo esas filas muestran el buscador de
    tienda. El cobrado viene con 0 en la ventana y vacío se guarda como 0 (desde el 19/11);
    en la base no se puede distinguir de "sin llenar", así que su chequeo es siempre verdadero.
  - **Al guardar la fila (`PATCH /:id/completar-datos`) el servidor completa (afecta la Caja):**
    delivery y pago al moto con la tarifa del distrito; método `contraentrega` si cobrado > 0
    o `sin-cobro` si es 0; valor del producto = cobrado − (delivery + adicional), mínimo 0.
  - El teléfono ya no se pide en "Pendiente" (se completa en "Actualizar orden").

- **Deploy completado (20 de octubre de 2026): foto en ráfaga + botón "Pendiente" (Pedidos)
  — en producción.** Migración `velox_agregar_rafaga.sql` aplicada en el servidor y código
  subido (commit `72fccef`). Verificado funcionando en `sistema.veloxcourierperu.com`.
  Para cuando llegan muchos pedidos de golpe.
  - **Botón ⚡ amarillo** (`.btn-rafaga`, al lado de la cámara azul): la cámara queda abierta y
    cada "Capturar" crea una orden **sin datos**, con tienda y distrito comodín `SIN DEFINIR`.
    La foto va a la cola (`encolarFotoRafaga` en `js/cola-fotos.js`): la cola primero crea la
    orden (`POST /api/ordenes/rafaga`) y después sube la foto, así que el ritmo de la cámara
    no depende de la señal. Sin señal, las fotos esperan en el teléfono y las órdenes se crean
    en orden al volver. No duplica: cada foto lleva un `idCreacion` (UUID, columna
    `ordenes.id_creacion` con índice único). Fecha/hora = las de la foto.
  - **Marca de "pendiente"**: columna propia `ordenes.datos_pendientes` (nace en 1 solo en la
    ráfaga). **No** se detecta por la tienda comodín, que solo ocupa el lugar (`id_tienda` es
    NOT NULL). Qué campos hay que completar lo define `CAMPOS_PENDIENTES` en
    `server/routes/ordenes.js` (hoy: destinatario, distrito, cobrado; ver arriba); la marca se apaga en
    `recalcularDatosPendientes()` cuando están todos, ya sea desde "Pendiente" o desde
    "Actualizar orden". El usuario avisó que esos campos pueden cambiar (quizás 2, o distrito en
    vez de tienda): para sacar uno basta con quitarlo de la lista; para uno nuevo, sumarlo
    también a `CHEQUEOS_DATOS_PENDIENTES`, a `PATCH /:id/completar-datos` y a
    `_CAMPOS_PENDIENTES_FORM` en `js/ordenes-pendientes.js`.
  - **Botón "Pendiente"** (`js/ordenes-pendientes.js`): gris si no hay pendientes, ámbar con
    el total si hay (refresco cada 8 s + evento de la cola). La ventana lista las pendientes de
    cualquier fecha con su foto y los campos al costado, "Guardar" por fila
    (`PATCH /:id/completar-datos`, con `ifVersion`). Endpoints: `GET /pendientes-datos` y
    `GET /pendientes-datos/total`. Solo admin/operador.
  - En "Todos los pedidos" se ven con la marca "Por completar". Desde el 3/11 se pueden
    **asignar** apenas tienen tienda real + foto (ver la nota de esa fecha arriba); sin eso no
    aparecen en Asignación, el motorizado no las ve (`filtroAsignacion`) y `/asignar` las rechaza.
    Con datos pendientes **no se pueden cerrar**. La tienda comodín no se lista en
    `GET /tiendas` ni se puede editar.
  - `POST /` y `/rafaga` reintentan si dos órdenes calculan el mismo código `C-xxxx` a la vez
    (`insertarConCodigoNuevo`).

- **Deploy anterior (16 de octubre de 2026).** Todo lo de esta sección (salvo la ráfaga, de arriba) está en
  producción (`sistema.veloxcourierperu.com`): el código bajó con `git pull`, las 4
  migraciones (`medio_pago`, `concurrencia`, `distrito_sin_definir`, `id_subida`) están
  aplicadas en el servidor, se corrió `npm install` (SDK de AWS para R2) y la app corre sin
  errores. Antes se probó en local y funciona. Lo que **falta** es probar a fondo las
  fotos **con corte de señal** (ver "Pendiente").

- **Flujo rápido con foto (Pedidos)** — un botón de cámara al lado de "Agregar orden"
  abre la cámara del dispositivo con `getUserMedia` (sirve en PC y celular) y, con la
  foto tomada, abre "Nueva orden" ya adjunta. En ese modo solo se piden tienda,
  destinatario y teléfono: el distrito queda en el comodín `SIN DEFINIR` para
  completarlo después desde "Actualizar orden". El modal tiene un único ícono de cámara
  con marca roja (sin foto) o verde (con foto) que abre la vista previa.
- **Fotos: R2 activo en local y en producción (modo prueba como respaldo).** Si el `.env`
  no tiene las 5 variables `R2_*`, las fotos se guardan en
  `server/uploads_local/` (gitignored, en el disco de la máquina) y se
  sirven por `GET /api/ordenes/:id/foto/:fotoId` validando sesión. El código prefiere R2
  solo cuando las 5 variables `R2_*` estén en el `.env` (ver `server/r2.js` y
  `server/almacenamiento-local.js`). Las fotos guardadas en modo prueba **no se migran
  solas** a R2. En `ordenes_fotos` las dos clases de foto se distinguen por la columna
  `tipo`: `foto_producto` (al crear la orden) y `evidencia_medio_pago`.
- **Cola de fotos (señal inestable)** — `js/cola-fotos.js`: la foto se guarda primero en
  el teléfono (IndexedDB) y se sube en segundo plano, de a una, con reintentos (5 s → 2 min),
  y también al volver la conexión (`online`), al volver la app a primer plano y al reabrir
  Velox. Con la pantalla bloqueada o el navegador cerrado **no** sube (el JS no corre):
  queda guardada y sale cuando la app vuelve a estar activa. Cada foto lleva un `idSubida`
  (UUID) y el servidor no la duplica si llega dos veces (columna `ordenes_fotos.id_subida`).
  Funciona igual con R2 o en modo prueba (pide URL firmada en cada intento; con 503 va al
  disco). 401 pausa la cola hasta el próximo login; 403/404/409 marcan la foto "con error"
  sin reintento automático. Eventos `velox:cola-fotos` y `velox:foto-subida` en `window`.
  La usan la foto del producto (`js/pedidos.js`) y la evidencia del medio de pago
  (`js/motorizados.js`): la evidencia se comprime al elegirla y entra a la cola recién
  cuando los PATCH de "Actualizar orden" salieron bien; para guardar basta con que la foto
  esté tomada (en memoria, ya subida, o en la cola de ese teléfono). Guardar la orden sí
  sigue necesitando señal en ese momento. **Probado en local con señal normal; falta
  probarlo a fondo con corte de señal.** Indicador visible en `js/indicador-fotos.js`: pastilla fija
  abajo a la izquierda (ámbar = por subir, rojo = con error), oculta si la cola está vacía;
  al tocarla, panel con la lista, "Reintentar ahora" y "Descartar" para las con error.
- **Evidencia pendiente** — `PATCH /:id/medio-pago` ya no exige la foto al guardar
  `pago-tienda`/`pago-empresa` (puede llegar después por la cola); `SELECT_ORDEN` devuelve
  `evidencia_pendiente` = 1 mientras falte. Las URLs de R2 que se registran se validan contra
  el bucket y la orden (`esUrlDeOrden` en `server/r2.js`).
- **Foto del producto, dónde se ve** — ícono de cámara en "Todos los pedidos", en el detalle
  de la tienda en Clientes (lo ve la tienda, solo de sus órdenes) y vista previa en
  "Actualizar orden". El ícono es `_iconoFotoProducto()` en `js/pedidos.js`. La ruta que
  sirve la foto local decide quién la ve con `puedeVerFotoOrden()`: la tienda solo la del
  producto y solo de su `id_tienda` (de la sesión); el visor, ninguna.
- **Medio de pago** — concepto separado de "método de pago": `metodo_pago` es
  `sin-cobro`/`contraentrega` (se define al crear) y `medio_pago` es cómo entró la plata
  (`yape-motorizado`, `efectivo-motorizado`, `pago-tienda`, `pago-empresa`). Los dos
  últimos exigen evidencia fotográfica. `pago-empresa` se muestra como "Pago Velox" pero
  se llama distinto por dentro para no confundirlo con la columna `pago_velox`, que es
  otra cosa (el prepago de la tienda en oficina).
- **Concurrencia** — control optimista con `row_version`: los 4 endpoints que usa
  "Actualizar orden" aceptan un `ifVersion` opcional y responden 409 con los datos
  frescos si otro usuario guardó primero, en vez de pisarlo. El modal corta la secuencia
  y avisa sin guardar nada a medias.
- **Multiusuario** — las listas se refrescan solas cada 8 s (Asignación cada 10 s)
  repintando solo el `<tbody>`, nunca la página entera: los filtros de cada usuario son
  locales a su navegador y no se pisan entre sí. Helper compartido
  `iniciarRefrescoAutomatico()` en `js/utils.js`.
- **Rol motorizado** — en "Actualizar orden" tiene bloqueados los montos y el motorizado
  asignado, no ve "Pago del delivery en oficina", y las condiciones especiales son solo
  lectura. El bloqueo real es server-side (`/completo` y `/estado` ignoran esos campos si
  quien llama es motorizado), no solo visual.


## Migraciones ya aplicadas en producción

**15/12/2026, con `sa` y antes del `git pull` a `65c8e23`** (confirmado por el usuario: 2 índices creados):
`velox_agregar_indices_rendimiento.sql` (incidente de rendimiento del 14→15/12: `ix_ordenes_fotos_orden_tipo` en
`ordenes_fotos` y `ix_cpo_orden_lado_historial` en `caja_pagos_ordenes`; no toca datos).

**14/12/2026, con `sa` y antes del `git pull` a `bfebf83`** (confirmado por el usuario): `velox_agregar_origen.sql`
(ORIGEN de la orden: CHORRILLOS renombrado a OFICINA con el mismo id, GAMARRA / LIMA / OFICINA activos; no cambia
el origen de ninguna orden).

**10/12/2026 (tarde), con `sa` y antes del `git pull` a `a534d13`** (confirmado por el usuario: OK, 7532 órdenes,
0 "no salió"; backup previo `velox_antes_no_salio.bak`): `velox_agregar_no_salio.sql` (D-047: `ordenes.no_salio`
con `df_ordenes_no_salio`, la regla `chk_ordenes_no_salio` y el tipo `para_tienda` en `chk_almov_tipo`).

**10/12/2026, con `sa` y antes del `git pull` a `adc4151`** (confirmado por el usuario):
`velox_agregar_facturas.sql` (D-045: `tiendas.factura`, tablas `caja_facturas` y `caja_facturas_archivos`, y en
`caja_avisos` la columna `id_factura`, el tipo `factura_cambio` y el destinatario `admins`).

**9/12/2026 (madrugada), con `sa`, en este orden y antes del `git pull` a `f4a72fc`** (confirmado por el
usuario, las tres OK): `velox_agregar_deshacer_pago_dia_tienda.sql` (D-039: tabla
`caja_pagos_tiendas_anulaciones`), `velox_agregar_deshacer_pago_dia_moto.sql` (D-040: tabla
`caja_pagos_motorizados_anulaciones`) y `velox_agregar_caja_autogestion.sql` (D-041: estado / origen / tipo /
revisión en `caja_liquidaciones_tiendas` / `_motorizados` y en `caja_pagos_ordenes`, tablas
`caja_liquidaciones_dias` y `caja_avisos`; 8 liquidaciones de tiendas y 1 de motos quedaron "aprobada").

Las dos anteriores se aplicaron en producción el 5/12/2026, con `sa`, en este
orden y antes del `git pull` a `5b30c45` (confirmado por el usuario):
`velox_agregar_almacen_etapas.sql` (D-036: `ordenes.almacen_etapa`, `almacen_etapa_desde`,
`id_motorizado_devuelve`, tipos nuevos en `almacen_movimientos` y `almacenero` en `usuarios.rol`) y
`velox_agregar_pago_por_orden.sql` (D-037: tabla `caja_pagos_ordenes` con sus dos índices).

`velox_agregar_almacen.sql` (libro ALMACÉN, D-035) se aplicó en producción el 1/12/2026, antes del
`git pull` a `2ce096d` (confirmado por el usuario: OK, 1848 movimientos de carga inicial). **No se
vuelve a tocar:** lo nuevo va en `velox_agregar_almacen_etapas.sql`. `velox_agregar_sesiones_password.sql`
(D-032) también está aplicada en producción (confirmado por el usuario con
`COL_LENGTH('usuarios','token_version') = 4`).

`velox_agregar_aviso_observacion.sql` (`chk_notif_tipo` + `observacion` y columnas
`notificaciones.autor` / `detalle`, D-023) se aplicó en local y en producción el 18 de noviembre de
2026, con `sa` y antes del `git pull` a `bc30158` (confirmado por el usuario: terminó en OK).

`velox_agregar_asignada_en.sql` (columna `ordenes.asignada_en DATETIME2(0) NULL`, D-018) y
`velox_agregar_notificaciones_reasignaciones.sql` (tablas `reasignaciones` y `notificaciones`, D-020)
se aplicaron en local el 12 y el 14 de noviembre de 2026, y en producción el 14/11, en ese orden, con
`sa` y antes del `git pull` a `8a2cf5f` (confirmado por el usuario). Los dos scripts hacen `USE
velox_courier` y comprueban lo creado antes de decir OK (la primera versión de `asignada_en` imprimía
"creada" aunque el `ALTER` hubiera fallado, corrida en `master`): las migraciones nuevas, igual.

`velox_agregar_estado_anulado.sql` (agrega `anulado` a `chk_ordenes_estado`, D-014) se aplicó en local
el 6 de noviembre de 2026 y en producción antes del `git pull` a `c0f1312` (confirmado por el usuario).

`velox_agregar_fotos_pago_moto.sql` (foto del pago de la Caja de motorizados, D-012: tablas
`caja_liquidaciones_motorizados` y `caja_liquidaciones_motorizados_fotos` + columna
`caja_pagos_motorizados.id_liquidacion`) se aplicó en local el 5 de noviembre de 2026 y en producción
antes del `git pull` a `03f23a0` (confirmado por el usuario el 6 de noviembre de 2026).

`velox_agregar_fotos_pago_tienda.sql` (foto del pago de Caja Tienda, D-011: tablas
`caja_liquidaciones_tiendas` y `caja_liquidaciones_tiendas_fotos` + columna
`caja_pagos_tiendas.id_liquidacion`) se aplicó en local y en producción el 4 de noviembre de
2026, con `sa` y antes del `git pull` (confirmado por el usuario).

`velox_agregar_motivo_no_entrega.sql` (columna `ordenes.motivo_no_entrega NVARCHAR(300) NULL`,
para la vista del motorizado y `PATCH /ordenes/:id/resolver`) se aplicó en local el 28 de
octubre de 2026 y en producción después, con `sa` y antes del `git pull` (confirmado por el
usuario el 29 de octubre de 2026).

`velox_agregar_fecha_reparto.sql` (columna calculada `ordenes.fecha_reparto =
ISNULL(fecha_asignacion, fecha)` PERSISTED + índice `ix_ordenes_fecha_reparto`) se aplicó en
local el 23 de octubre de 2026 y en producción después (confirmado por el usuario el 27 de
octubre de 2026). `velox_agregar_fecha_asignacion.sql` (columna `ordenes.fecha_asignacion`, DATE NULL, que llena
`PATCH /:id/asignar`; la página Motorizados filtra por `ISNULL(fecha_asignacion, fecha)`) se
aplicó en local el 20 de octubre de 2026 y ya está aplicada en producción (confirmado por el
usuario el 22 de octubre de 2026). `velox_agregar_rafaga.sql` (tienda comodín `SIN DEFINIR`, columnas `ordenes.datos_pendientes`
y `ordenes.id_creacion`) se aplicó en el servidor el 20 de octubre de 2026. Las 4 anteriores
(`velox_agregar_medio_pago.sql`, `velox_agregar_concurrencia.sql`,
`velox_agregar_distrito_sin_definir.sql`, `velox_agregar_id_subida.sql`) se aplicaron el 16
de octubre de 2026.
