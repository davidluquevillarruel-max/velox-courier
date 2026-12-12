# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Velox Courier — internal management system for a courier/delivery company in Lima, Peru. Vanilla JS SPA frontend + Express/SQL Server REST API backend. No build step, no framework, no bundler — everything is served as static files by the same Express process that serves the API.

**The system is live in production** with real stores and delivery riders (motorizados) using it daily. See "Production rules" below before touching anything database- or deploy-related.

## Estado actual

Última actualización: 12 de diciembre de 2026 (deploy hasta `1483154` hecho; **pendientes de deploy: filtros de la tabla de órdenes del detalle y ORIGEN + "En almacén" (CON migración)**, abajo).

- **Último commit en producción: `1483154`** (deploy del 11/12/2026 del filtro "Por cobrar / Por pagar / Ambos"
  de la Caja, sin migración, `pm2 restart` OK; confirmado por el usuario). Su detalle ya está en `HISTORIAL.md`.
- **PENDIENTE DE DEPLOY (solo frontend, sin migración, NO necesita `pm2 restart`; con `git pull` alcanza, y que
  recarguen la página): filtros de la tabla "Órdenes" del detalle** (11/12/2026).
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
  - Después del deploy: pasar este bloque a `HISTORIAL.md`.
- **PENDIENTE DE DEPLOY (CON MIGRACIÓN `velox_agregar_origen.sql` antes del `git pull`, y SÍ necesita
  `pm2 restart velox`): ORIGEN de la orden + pestaña "En almacén"** (12/12/2026).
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
    `pm2 restart velox`. Después del deploy: pasar este bloque a `HISTORIAL.md`.

- **Historial de cambios ya subidos / en producción: `HISTORIAL.md`** (del 16/10 al 11/12/2026, D-009 a
  D-047, con qué se hizo, cómo se probó y los pasos de cada deploy). Leerlo cuando haga falta el detalle
  de una función ya hecha. Al subir una parte nueva, su detalle pasa de acá a `HISTORIAL.md` (arriba de
  todo) y acá queda solo lo que está en curso o falta desplegar.

**Pendiente:**
- **3 AJUSTES de producción PENDIENTES DE DECIDIR POR VELOX** (cuadre del 10/12 después del deploy a `a534d13`:
  CUADRA 16321.41 = 16321.41, sin "cobrables sin motorizado"). Son días ya pagados cuyo saldo cambió (lo pagado no
  cambia; la diferencia sale como AJUSTE amarillo en la Caja, D-041). Esperados por la corrección a mano de las 15
  cobrables sin moto con ALEX (y, la de VELOX, ya estaba antes del deploy):
  - **Tienda VELOX (id 107), 07/11:** guardado -48, hoy -144 (Velox le debe a la tienda). Antes de este deploy
    figuraba con S/ 96.00 de diferencia (9/12).
  - **ALEX, 07/11:** guardado 73, hoy 178.
  - **ALEX, 04/12:** guardado 6, hoy 1.
  Velox decide si los paga ("Pagar ajuste" en Caja → Tiendas / Motorizados) o los cierra. Revisarlos con
  `node scripts/listar-dias-difieren.js` (desde `server/`).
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
- **Origen de la orden: solo GAMARRA / LIMA / OFICINA** (`ORIGENES` en `routes/ordenes.js` y `_ORIGENES` en
  `js/utils.js`, las dos listas iguales); solo informativo, nunca entra en la plata. Uno nuevo = fila en `origenes`
  (migración) + las dos listas + su color en `.origen-*`.
- **"En almacén" = custodia `almacen`** (`_almEnAlmacen`): la pestaña y el cuadro usan la misma función.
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

- **`velox_agregar_origen.sql`** (12/12/2026, ORIGEN de la orden): renombra el origen CHORRILLOS → OFICINA (mismo id;
  si alguna orden lo tenía, queda en OFICINA y el resumen dice cuántas), deja GAMARRA, LIMA y OFICINA activos y lista
  cuántas órdenes tiene cada origen. No agrega columnas ni cambia órdenes. Con verificación (si no quedan los tres
  activos, deshace todo); se puede correr dos veces. Correrla ANTES del `git pull` (el servidor nuevo solo acepta esos
  tres nombres).

(Antes: `velox_agregar_no_salio.sql` se aplicó en producción el 10/12/2026; `velox_agregar_facturas.sql`,
el 10/12/2026; las tres de D-039 / D-040 / D-041, el 9/12/2026.)

**Las migraciones ya aplicadas en producción** (del 16/10 al 10/12/2026, con su fecha y el commit del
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
