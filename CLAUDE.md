# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Velox Courier — internal management system for a courier/delivery company in Lima, Peru. Vanilla JS SPA frontend + Express/SQL Server REST API backend. No build step, no framework, no bundler — everything is served as static files by the same Express process that serves the API.

**The system is live in production** with real stores and delivery riders (motorizados) using it daily. See "Production rules" below before touching anything database- or deploy-related.

## Estado actual

Última actualización: 10 de diciembre de 2026 (cobrables sin moto, "ALMACÉN · No salió" y "Devolver a tienda" del
Almacén: todo subido, falta el deploy).

- **Último commit en producción: `adc4151`** (deploy del 10/12 del lote D-042 a D-046, con la migración de facturas;
  su detalle ya está en `HISTORIAL.md`).

- **DEPLOY PENDIENTE (todo subido a `origin/main`): cobrables sin moto (`c9ce9ac`, `747fc47`), "ALMACÉN · No
  salió" (D-047, `2d8db87`) y su ajuste con "Devolver a tienda" (el último commit del push). Pasos en el servidor,
  en este orden:**
  1. Copiar a mano `velox_agregar_no_salio.sql` (en la PC: `D:\courier-velox\velox_agregar_no_salio.sql`; está en
     `.gitignore`) y correrlo con `sa`: `sqlcmd -S <servidor> -U sa -I -f 65001 -i velox_agregar_no_salio.sql`
     (idempotente; tiene que decir "OK" y `no_salio` 0). Agrega también el tipo `para_tienda` del libro.
  2. `git pull` (hasta el último commit).
  3. `pm2 restart velox` (**obligatorio**: cambian `routes/ordenes.js` y `almacen.js`).
  4. Revisar: `node scripts/verificar-cuadre-cajas.js` (CUADRA, sin "cobrables sin motorizado", "No salió: 0
     órdenes"); Asignación con "ALMACÉN · No salió" en el selector; Actualizar orden con esa opción primero;
     Almacén → Salidas por fecha con "Devolver a tienda" al lado de "Liberar".

- **Cobrables sin moto (subido el 10/12; servidor y frontend, sin migración): una orden cobrable conserva el moto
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

- **"ALMACÉN · No salió" (10/12, D-047; MIGRACIÓN `velox_agregar_no_salio.sql` + servidor y frontend).**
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

- **Historial de cambios ya subidos / en producción: `HISTORIAL.md`** (del 16/10 al 9/12/2026, D-009 a
  D-041, con qué se hizo, cómo se probó y los pasos de cada deploy). Leerlo cuando haga falta el detalle
  de una función ya hecha. Al subir una parte nueva, su detalle pasa de acá a `HISTORIAL.md` (arriba de
  todo) y acá queda solo lo que está en curso o falta desplegar.

**Pendiente:**
- **Cuadre de producción después del deploy (10/12):** Velox ya les puso ALEX a mano a las 15 cobrables sin moto.
  Correr `node scripts/verificar-cuadre-cajas.js`: esperar CUADRA, ninguna "cobrable sin motorizado" y, si aparecen
  días de ALEX ya pagados que difieren, son AJUSTE (decidir si se pagan o se cierran).
- **Ajuste de producción a revisar (9/12):** `listar-dias-difieren.js` dio 1 ajuste antes de la migración:
  tienda **VELOX (id 107), 07/11, Velox le debe S/ 96.00**. Con D-041 en producción aparece como AJUSTE
  amarillo en Caja → Tiendas y, la primera vez que se toque una orden de esa tienda, como aviso a los
  gestores (a la tienda no, porque no tiene que pagar). Revisar si corresponde y pagarlo con "Pagar ajuste".
- **ROTAR CONTRASEÑAS** (quedaron en el historial de git, que se pudo bajar del sitio hasta el
  deploy de D-028; lo hace el usuario): **la de la base de la app (`velox_app`) ya se cambió en producción el 25/11** (confirmado por el usuario el 29/11). Quedan: la de `sa`, la del admin si sigue siendo la del script de creación, y las de tiendas y motos que sigan con la contraseña de fórmula (Tiendas / Usuarios → "Resetear contraseñas"). Si el admin no la recuerda, después del
  deploy de D-032 sirve `node scripts/reset-admin.js` por SSH. Revisar si el repositorio de GitHub
  es público.
- **Reiniciar el servidor de producción por "System restart required"** (aviso de Ubuntu al entrar
  por SSH: actualizaciones del sistema que piden reiniciar). Hacerlo en un horario sin uso y
  revisar antes que PM2 vuelva solo (`pm2 startup` + `pm2 save`) y que SQL Server arranque como
  servicio; después del reinicio, `pm2 status` y abrir el sistema.
- **Errores viejos en el log de producción: "Validation failed for parameter 'id'" en
  `PATCH /ordenes/:id/completo` y `/medio-pago`.** Sin investigar contra el log real. Hipótesis:
  esas rutas pasan `req.params.id` directo a `sql.BigInt`; si "Actualizar orden" manda
  `/ordenes/undefined/…` o `/null/…` (`_ordenActualizarId` vacío, ej. modal cerrado o doble
  guardado en `js/motorizados.js`), `mssql` tira ese error y responde 500. Revisar con la hora de
  esos errores y, si es eso, validar el id (400) en el servidor y no mandar el PATCH sin id.
- **Control de concurrencia (409) roto** desde el 14/10: `row_version` no llega en hex y ningún
  `ifVersion` se compara (el último que guarda pisa). Decidido no arreglarlo por ahora (14/11);
  detalle y arreglo en `HISTORIAL.md` (nota del 14/11).
- **El cuadre de las cajas** se revisa con `node scripts/verificar-cuadre-cajas.js` (desde `server/`).
- **Fotos huérfanas en R2:** la limpieza del 7/11 borró las filas, no los archivos del bucket.
- **Evidencias todavía calcula plata en el navegador con la regla vieja** (`js/charts.js`,
  `_EC_EV = entregado / ausente`): "Ingreso delivery", "Saldo por cobrar", "Pago a motorizados" y el
  detalle por moto. Lo ven gestores y tienda. Clientes / Tiendas y su WhatsApp ya usan el motor
  (25/11, D-029).
- `/estado`, `/completo` y `/medio-pago` siguen sin bloquear por día pagado: lo pagado no cambia y,
  desde D-041, la diferencia aparece como AJUSTE del día (con aviso a los gestores).
- Borrar las 3 fotos de prueba del bucket (`productos/orden-0/`) y, si quedó, la carpeta
  `server/uploads_local/` del servidor (ya no se usa con R2 activo; las fotos de modo prueba
  **no se migran** a R2).
- Opcional, más adelante: conectar un dominio propio (`fotos.veloxcourierperu.com`) al bucket
  en vez de la URL `r2.dev`, que tiene límite de velocidad; después cambiar `R2_PUBLIC_URL`.
- **Fase 4 — rotación de contraseñas y secretos** (ver D-007 en `DECISIONES.md`):
  - Rotar las **89 contraseñas de fórmula** de los usuarios de tienda (nombre + un sufijo común): ya
    se puede con Tiendas → "Resetear contraseñas" (en masa, buscador vacío → Todas) y entregar el
    CSV. Conviene hacerlo cuando se decida a qué tiendas se les da acceso.
  - **`server/db.js` ya no tiene la contraseña de respaldo** (Cambio 11). La de la base de la app
    (`velox_app`) ya se rotó en producción el 25/11; falta la de `sa`.
- **Probar `node scripts/reset-admin.js` en el servidor por SSH** (terminal real, sin eco) después
  del deploy de "Cambiar contraseña".
- **Vista del motorizado (en producción, ver `HISTORIAL.md`):** probarla a fondo en el celular real
  (cámara, "Subir imagen" desde la galería, corte de señal). Etapa 2, opcional: encolar el
  "resolver" para que funcione sin señal.
- Probar a fondo la cola de fotos **con corte de señal**, ahora desde el celular real
  contra producción: que la foto quede en la cola sin señal y suba sola al volver, sin
  duplicados; evidencia de pago que entra a la cola y la marca de "evidencia pendiente" que
  se apaga al subir; indicador y panel (Reintentar/Descartar) con fotos atascadas; reabrir
  Velox con fotos en cola. Incluye la ráfaga: fotos tomadas sin señal que crean sus
  órdenes en orden al volver, sin duplicados.
- Más adelante, opcional: Background Sync (service worker; solo Chrome Android).


## Reglas del código (resumen; el porqué de cada una está en `HISTORIAL.md`)

- **Un `cond ? a : b` dentro de una suma de textos va siempre entre paréntesis** (si no, la línea entera vale `''`).
- **Todo el JS del navegador va en globales: un nombre repetido pisa al otro sin avisar** (pasó con `_soles` y con
  los filtros de motos). Antes de crear una función, buscar el nombre.
- **Todo campo de contraseña que no sea el login va en su propio `<form>`** con su usuario escondido
  (`autocomplete="username"`, readonly) y `autocomplete="current-password"`; los buscadores con `autocomplete="off"`.
- **La plata la calcula SOLO el servidor** con `server/caja-motor.js` (`calcularOrdenCaja`, en céntimos); el
  navegador suma lo que recibe y pinta. Montos en SQL: `sql.Decimal(10,2)`.
- **Facturas: solo admin** (servidor con `requireRol('admin')`, campo `tiendas.factura` solo en las respuestas al admin);
  el monto de la semana sale de `calcularOrdenCaja` (`caja-facturas.js`), nunca del navegador.
- **Pestañas de la Caja (Pendientes / Pagados) y "sin saldo": una sola regla, `claseDia`** (`caja-revision.js`),
  para el detalle por días y para las listas; no recalcularla en el navegador.
- **Recorte por rol** (`server/middleware/recortar-por-rol.js`, `CAMPOS_PROHIBIDOS`): un campo nuevo con plata de la
  tienda o del moto se suma a esa lista.
- **Listas blancas por rol:** almacenero en `RUTAS_ALMACENERO` (`requireAuth`; `filtroPorRol` trata a un rol
  desconocido como gestor); tienda / moto en la Caja con `RUTAS_DUENIO` (`soloGestoresOMotoPropio`, id SIEMPRE del
  token, `idDuenioDe`). Una ruta nueva para ellos se suma ahí. Un listado nuevo del moto usa `filtroPorRol`, no
  `filtroAsignacion`.
- **"ALMACÉN · No salió" es una marca (`ordenes.no_salio`), no un moto** (D-047): nunca cobrable ni con moto
  (servidor + `chk_ordenes_no_salio`). Una ruta nueva que asigne un moto real pone `no_salio = 0`; una que cambie el
  estado respeta `ESTADOS_NO_SALIO`.
- **Una orden cobrable (entregado / ausente / devolución) nunca queda sin moto** (`/asignar`, `/estado`,
  `/devolver-tienda`; `motoConocidoDeOrden` en `routes/ordenes.js`): sin moto no se paga el viaje y el cuadre no
  cierra. Una ruta nueva que cierre una orden o le saque el moto respeta esa regla.
- **Una ruta nueva que cambie una orden:** estado / moto / `devuelto` / condición especial → `sincronizarCustodia`
  en la MISMA transacción (`enTransaccion`); estado o medio de pago → `tipoAvisoDeOrden` + `registrarAvisoSiNace`;
  plata → montar `revisarCajaTrasOrden` en `routes/ordenes.js`.
- **Un tipo de foto nuevo:** `TIPOS_FOTO` (servidor), quién la ve (`puedeVerFotoOrden` / `TIPOS_FOTO_OCULTOS`; si es de
  plata, también en la lista del almacenero),
  `_GRUPOS_FOTOS_ORDEN` (con `titulo` y `columna`) y `_EXPORT_COLUMNAS_FOTOS`. Siempre por la cola a R2 (ver
  "Fotos" abajo).
- **Carpeta pública nueva:** `CARPETAS_PUBLICAS` en `server/server.js` (todo lo demás da 404). En la raíz solo
  `index.html`, `login.html` y `/favicon.ico` (servido desde `img/`); un ícono, manifest o fondo nuevo va en `img/`
  (imágenes optimizadas: WebP + JPG; los originales pesados en `img_originales/`, que no es pública).
- **Hora de Lima:** `ahoraEnLima()` / `ahoraLima()` (texto + `CONVERT(datetime2(0), …, 120)`); nunca un `Date` de JS ni
  `GETDATE()` (UTC). `hora_asignacion` es la hora de CREACIÓN (D-018); la de asignación es `asignada_en`.
- **`mssql`:** BIGINT (ids de `caja_avisos`, `LEN()` de un NVARCHAR(MAX)) llega como TEXTO → `String()` / `Number()`;
  TIME llega como fecha (se devuelve con `CONVERT(varchar(5), …, 108)`). `ordenes` tiene un trigger: un UPDATE con
  `OUTPUT` sin `INTO` falla.
- **`sqlcmd`:** siempre `-I` (índices filtrados) y `-f 65001`; desde Git Bash, correrlo parado en la carpeta del
  `.sql` (con ruta absoluta en `-i` falla).
- **Reportes en R2:** la etiqueta HMAC y la ruta de cada tipo (`TIPOS_REPORTE`) no se cambian (cambiarían las URLs ya
  mandadas).
- **Listas que se refrescan:** `iniciarRefrescoAutomatico` (8 s), repintar solo el `<tbody>` y no repintar si nada
  cambió. Ventanas: `abrirVentanaConfirmar` (`js/utils.js`); imágenes: `atributosVisor` (`js/visor-imagen.js`).
- **Un cambio en `server/` necesita reiniciar el servidor** (en local también: el 2/12 el 3000 corría código viejo).
- **Pruebas:** en el 3001, con usuarios y datos de prueba que se borran al terminar; PRUEBA CAJA (tienda y moto,
  `server/scripts/datos_prueba_cajas.sql`) queda inactiva; cada suite borra solo lo suyo. Cuadre:
  `node scripts/verificar-cuadre-cajas.js` (desde `server/`). `limpiar_ordenes.sql` está OBSOLETO (el vigente es
  `limpiar_ordenes_y_caja.sql`).

## Running it locally

The project lives at `D:\courier-velox` on the dev PC `DESKTOP-E9N76IK`.

```bash
cd server
npm install
node server.js          # or: npm run dev  (nodemon, auto-restart)
```

Then open `http://localhost:3000/login.html` (do NOT open `index.html` directly via a file:// URL or Live Server — the frontend depends on the API being same-origin). On Windows, `iniciar_velox.bat` does the `cd` + `node server.js` + opens the browser for you.

Requires `server/.env` (gitignored, not committed) with at least:
```
DB_SERVER=<your SQL Server instance name>
DB_DATABASE=velox_courier
DB_PORT=1433
DB_USER=...
DB_PASSWORD=...
JWT_SECRET=<32+ char random string>
PORT=3000
```
`JWT_SECRET` under 32 chars throws at request time (`server/middleware/auth.js`). Local DB is **SQL Server 2025**, on the dev PC `DESKTOP-E9N76IK` (production is still SQL Server 2022 — the two versions differ, see "Production rules"). It is restored from `velox_sqlserver.sql` / `BASE_DATOS_VELOX_COMPLETA.sql` — see `INSTRUCCIONES.md` for the full SSMS setup (that file still mentions the old PC name).

There is no test suite, linter, or build/compile step in this repo.

## Architecture

**Backend (`server/`)** — Express app, one file per resource under `server/routes/`: `auth`, `ordenes` (orders), `motorizados` (riders), `tiendas` (stores), `tarifas` (rates), `caja` (cash register). `server/db.js` exposes a lazily-created singleton `mssql` connection pool via `getPool()`. Every route does raw parameterized SQL through `mssql` — no ORM.

**Auth model:** JWT lives in an `httpOnly` cookie (`velox_token`, `server/middleware/auth.js`), and it only carries the user `id`. On *every* request, `requireAuth` re-reads role/`activo`/`id_tienda`/`id_motorizado` from the `usuarios` table — so deactivating a user cuts them off immediately without waiting for token expiry. `requireRol(...roles)` gates specific routes/methods after `requireAuth`.

**Row-level scoping happens server-side, not client-side.** Each protected route (see `filtroPorRol()` in `server/routes/ordenes.js` for the canonical pattern) builds its `WHERE` clause from `req.usuario.rol`/`id_tienda`/`id_motorizado` — a `tienda` role only ever sees its own store's orders, a `motorizado` only its own deliveries. The scope comes from the session, never from client-supplied params/query strings. Follow this pattern for any new protected endpoint; don't trust an `id_tienda`/`id_motorizado` passed in the request body/query for filtering.

Roles: `admin`, `operador`, `visor`, `tienda`, `motorizado`. `GESTORES = ['admin', 'operador']` is the "can write operational data" group, redefined per route file as needed.

**Money columns must be `sql.Decimal(10,2)`.** A bare `sql.Decimal` defaults to `(18,0)` — zero decimals — and silently rounds amounts (see D-005 in `DECISIONES.md`).

**Frontend (root + `js/` + `pages/` + `css/`)** — no framework, no bundler, plain `<script>` tags loaded in dependency order from `index.html` (order matters — see the comment block above the `<script>` tags there). It's a client-routed SPA within a single page shell:
- `index.html` is the shell (sidebar nav + `#main-content` container) and guards on `localStorage.velox_usuario` before rendering.
- `js/navigation.js`'s `showPage(id)` fetches `pages/<id>.html`, injects it into `#main-content`, and calls that page's `init<Name>()` function (defined in the matching `js/<name>.js`). Adding a new page means: add a `pages/x.html` fragment, a `js/x.js` with an `initX()`, a nav item in `index.html`, an entry in the `showPage` init dispatch, and a `<script>` tag.
- `js/navigation.js` also does client-side role-based nav hiding (which sidebar items show per role) — this is a UX convenience only; the real enforcement is server-side per above. Don't rely on hiding a nav item as a security boundary.
- `js/utils.js` installs a global `fetch` interceptor: adds `credentials: 'include'` to every call and redirects to `login.html` on any `401`. Because of this, any new fetch call anywhere in the frontend automatically sends the session cookie and self-heals on session expiry — no per-call boilerplate needed.
- Session identity for UI purposes (name/role display, nav hiding) is cached in `localStorage.velox_usuario`; this is *not* the source of truth for authorization, just a display cache synced from `/api/auth/me`.

**CORS** is locked to `http://localhost:3000` and `https://sistema.veloxcourierperu.com` (`server/server.js`). Adding a new frontend origin means updating `ORIGENES_PERMITIDOS` there.

## Production rules (read before DB or deploy work)

- Production runs on a DigitalOcean droplet (Ubuntu 22.04, SQL Server 2022 Express, Node + PM2 + Nginx) at `sistema.veloxcourierperu.com`. Full details, costs, and the deploy flow (local commit → the user pushes → `git pull && pm2 restart velox` on the server) are in `DECISIONES.md`. Claude commits locally and never pushes unless the user asks.
- **Never restore a local `.bak` over the production database.** Local (`DESKTOP-E9N76IK`, SQL Server 2025) and production (SQL Server 2022) are separate databases that do not sync; backups only flow production → local, never the reverse.
- **Never generate a local `.bak` to restore on the server.** A backup taken on SQL Server 2025 cannot be restored on SQL Server 2022 (backups don't restore to an older version), so it would fail outright — and even if the versions matched, it would overwrite real production data. The only way DB changes reach production is by hand-applied `ALTER TABLE` / migration `.sql` scripts.
- **Database schema changes do not travel through git.** They're applied by hand on the server (`sqlcmd` or versioned migration scripts). A migration file added to this repo does not get run automatically anywhere. Production changes go **only** as `ALTER TABLE` scripts (never as a `.bak`, see above). Note that `velox_agregar_*.sql` migration scripts are gitignored, so they exist only on the dev PC.
- `DECISIONES.md` is the living decision log (why SQL Server over Postgres, why R2 over Cloudinary, the auth rewrite, the D-005 decimal bug, etc.) — check it for the reasoning behind non-obvious architectural choices before proposing to change them.
- `credenciales_tiendas.md` / `credenciales_motorizados.md` are gitignored and known stale (documented in `DECISIONES.md` D-006) — don't treat them as a source of truth for who has access.

## Migraciones pendientes de aplicar en producción

**1. `velox_agregar_no_salio.sql`** (10/12, "ALMACÉN · No salió", D-047; en la PC:
`D:\courier-velox\velox_agregar_no_salio.sql`; aplicada en la base local el 10/12): `ordenes.no_salio` (BIT, 0,
`df_ordenes_no_salio`) y la regla `chk_ordenes_no_salio` (una "no salió" no tiene moto y solo está en proceso,
cancelada o anulada) y el tipo `para_tienda` en `chk_almov_tipo` del libro (se suma a los que ya tenga, sin pisar la
lista). Sin ella, Todos los pedidos, Asignación y Actualizar orden dan 500 (leen `no_salio`) y "Devolver a tienda"
falla al escribir el libro.
Con `sa`, ANTES del `git pull`: `sqlcmd -S <servidor> -U sa -I -f 65001 -i velox_agregar_no_salio.sql`.

(`velox_agregar_facturas.sql` se aplicó en producción el 10/12/2026; las tres de D-039 / D-040 / D-041, el 9/12/2026.)

**Las migraciones ya aplicadas en producción** (del 16/10 al 9/12/2026, con su fecha y el commit del
deploy) están en `HISTORIAL.md`, sección "Migraciones ya aplicadas en producción".

Cuando haya una migración nueva, anotarla acá hasta que se aplique en el servidor. Como los
`velox_agregar_*.sql` están gitignored, no viajan con `git push`: hay que copiarlos al
servidor y correrlos a mano con `sqlcmd -I` y el usuario `sa` (`velox_app` no tiene
permisos de `ALTER`), **antes** del `git pull`.

## Reglas de trabajo

### Idioma

- Responder siempre en español: explicaciones, resúmenes y comentarios dentro del código van en español.
- Código nuevo: usar nombres en inglés cuando sea natural, pero **respetar los nombres que ya existen en el proyecto** aunque estén en español (ej. `hacerLogin`, `cerrarSesion`, `requireRol`). No renombrar código existente al inglés.
- Los mensajes visibles de la interfaz (los que ve el usuario final) van en español.

### Cómo trabajar

1. Antes de cambiar código, explicar QUÉ se va a cambiar y POR QUÉ, y esperar el OK del usuario. No hacer cambios grandes sin confirmar primero.
2. Se trabaja en local, en la PC del usuario. El usuario prueba cada cambio antes de subirlo al servidor — no asumir que algo funciona hasta que lo confirme.
3. Al terminar un cambio, decir exactamente cómo probarlo: qué comando correr y qué revisar en el navegador.
4. Mantener el estilo del código existente. No introducir frameworks, librerías ni dependencias nuevas sin preguntar antes y explicar por qué.
5. Tareas grandes que tocan varios archivos: trabajarlas por partes, un archivo a la vez, esperando el OK antes de pasar al siguiente (así, si se corta la sesión, cada parte queda completa). Excepción: si un cambio requiere tocar dos archivos para que el sistema no quede roto a medias (ej. una ruta del backend y su llamada en el frontend, o una variable CSS y el archivo donde se usa), hacerlos juntos, pero avisar que van en pareja y por qué.
6. **Al terminar cada parte, actualizar este `CLAUDE.md` sin que el usuario lo pida:** tablas o columnas nuevas, scripts, migraciones pendientes, decisiones tomadas y pendientes que quedan. Solo este archivo: `DECISIONES.md` se toca únicamente cuando el usuario lo pide.
7. **Commit en local, sin push, salvo que el usuario lo pida.** El usuario hace el `git push` y el deploy en el servidor (`git pull` + migraciones + `pm2 restart velox`). Commitear solo los archivos de la parte terminada, nunca con `git add -A`.

### CSS y estilos

- Si aparecen colores o fuentes hardcodeados sueltos en el HTML, o valores repetidos que deberían ser variables, avisar — pero no cambiarlos sin el OK del usuario.
- Respetar el archivo y la estructura de CSS que ya existe en el proyecto (`css/base.css`, `css/layout.css`, `css/components.css`, `css/tables.css`, `css/charts.css`, `css/detalle.css`, `css/detalle-ADICION.css`, `css/responsive.css`). No crear un sistema de estilos nuevo en paralelo sin preguntar antes.

### Reglas que no se rompen

- **Nunca** tocar la base de datos de producción desde aquí. Los cambios de esquema (`ALTER TABLE`, tablas nuevas) se aplican aparte en el servidor. Generar el script `.sql` de migración, **no** ejecutarlo contra producción.
- **Nunca** generar un `.bak` local para restaurarlo en el servidor: la BD local es SQL Server 2025 y producción es SQL Server 2022, y un backup de una versión nueva no se puede restaurar en una más vieja. Los cambios de BD en producción van **solo** con scripts `ALTER TABLE` / migración.
- **Nunca** subir al repositorio `server/.env`, `node_modules` ni archivos de credenciales — ya están en `.gitignore`, respetarlo.
- No reintroducir secretos hardcodeados en el código: contraseñas, tokens ni claves.
- El hashing de contraseñas (PBKDF2 en `routes/auth.js`) está correcto: no tocarlo.

### Fotos: un solo pipeline, siempre R2 (regla permanente)

**El usuario nunca espera a que la foto suba.** Capturar la foto y seguir trabajando es
instantáneo; la subida a R2 pasa en segundo plano por la cola. Todo punto de foto nuevo se
trabaja así:

- Se captura → se comprime (`comprimirImagenJPEG`) → `encolarFoto(...)` y el usuario sigue. El
  `await` de `encolarFoto` solo espera el guardado en IndexedDB (milisegundos), **nunca** la
  red: la subida arranca sin `await` dentro de `_colaAgregar`.
- La pantalla no muestra "Subiendo…" bloqueante, ni deshabilita botones, ni impide cerrar el
  modal o pasar a la siguiente orden mientras la foto sube. El estado de la subida lo muestra
  solo el indicador global (`js/indicador-fotos.js`). Si la pantalla necesita reaccionar cuando
  la foto llega (ej. refrescar un ícono), escucha `velox:foto-subida`, no espera.
- Si la foto tiene que estar asociada a una orden, la orden se crea/guarda primero (eso sí
  necesita señal) y la foto entra a la cola **después** de que ese guardado salió bien (como la
  evidencia en `js/motorizados.js`). Si la orden todavía no existe y tiene que poder crearse sin
  señal, seguir el modelo de la ráfaga (`encolarFotoRafaga`: la cola crea la orden y después
  sube la foto, con `idCreacion` para no duplicar).
- Para validar "hay foto" alcanza con que esté tomada (en memoria, ya subida o en la cola de ese
  teléfono); no exigir que ya esté en R2 (ver `evidencia_pendiente`).

R2 está activo en local y en producción y es el **almacenamiento oficial** de las fotos. Todo
punto de foto **nuevo**, en cualquier pantalla, reusa el **mismo** pipeline que ya usan la foto
del producto (`js/pedidos.js`) y la evidencia de pago (`js/motorizados.js`):

- **Frontend:** la cola de `js/cola-fotos.js` (`encolarFoto(ordenId, tipo, blob, codigoOrden)`):
  guarda en IndexedDB, sube en segundo plano con reintentos y sin duplicar (`idSubida`). Nada de
  `fetch` propio para subir la foto.
- **Backend:** la URL firmada a R2 de `server/r2.js` y el registro de la URL en `ordenes_fotos`
  (endpoints que ya usa la cola en `server/routes/ordenes.js`).
- **Una clase de foto nueva = un `tipo` nuevo** en `ordenes_fotos`: sumarlo a `TIPOS_FOTO` en
  `server/routes/ordenes.js` (y revisar quién puede verla en `puedeVerFotoOrden()`). No crear
  columnas, tablas ni rutas de subida aparte. **Única excepción acordada:** las fotos del pago de
  la Caja no son de una orden: van en `caja_liquidaciones_tiendas_fotos` (D-011) y
  `caja_liquidaciones_motorizados_fotos` (D-012), por la misma cola (destino opcional) y las mismas
  tres rutas bajo `/caja/tiendas/liquidaciones/:id/` y `/caja/motorizados/liquidaciones/:id/`.
- **Prohibido:** un mecanismo de almacenamiento nuevo, guardar fotos en otra tabla o columna,
  como base64 en la BD, en disco o en otro servicio. `server/almacenamiento-local.js` es solo el
  respaldo automático del mismo pipeline cuando faltan las variables `R2_*`; no se usa directo.

Así todas las fotos van a R2 automáticamente, con la misma cola, los mismos reintentos y el
mismo indicador (`js/indicador-fotos.js`).

### Despliegue (contexto — no ejecutar)

El despliegue lo hace el usuario manualmente: Claude deja los cambios commiteados en local (sin push, salvo que el usuario lo pida); el usuario hace `git push` desde la PC y, en el servidor, aplica las migraciones con `sa`, `git pull` y `pm2 restart velox` (ver "Production rules" arriba para el detalle completo). No hay acceso al servidor de producción desde aquí — nunca intentar desplegar ni conectarse a él.
