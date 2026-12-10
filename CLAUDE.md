# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Velox Courier — internal management system for a courier/delivery company in Lima, Peru. Vanilla JS SPA frontend + Express/SQL Server REST API backend. No build step, no framework, no bundler — everything is served as static files by the same Express process that serves the API.

**The system is live in production** with real stores and delivery riders (motorizados) using it daily. See "Production rules" below before touching anything database- or deploy-related.

## Estado actual

Última actualización: 10 de diciembre de 2026 (lote del 10/12 desplegado; arreglo de cobrables sin moto en local, sin push).

- **Último commit en producción: `adc4151`** (deploy del 10/12 del lote D-042 a D-046, con la migración de facturas;
  los bloques "DEPLOY PENDIENTE" del lote, más abajo, ya están en producción: pasan a `HISTORIAL.md` en la próxima
  limpieza de este archivo).

- **SIN PUSH (10/12, esperando revisión del usuario): una orden cobrable conserva el moto que hizo el viaje
  (servidor y frontend: `git pull` + `pm2 restart velox`, sin migración).** `server/routes/ordenes.js`,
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

- **DEPLOY PENDIENTE — LOTE DEL 10/12 (todo subido a `origin/main`; el último commit es el de docs
  "docs: lote del 10/12 …").** Entra todo lo de abajo; el porqué de cada parte, en `DECISIONES.md` D-042 a D-046:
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

- **DEPLOY PENDIENTE: arreglo del filtro por tienda con órdenes "Por completar" (9/12, subido el 9/12; SOLO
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

- **DEPLOY PENDIENTE (subido el 10/12): Caja — cuáles órdenes traban un día y foto de un pago de varios días (9/12; servidor y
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

- **DEPLOY PENDIENTE (subido el 10/12): Caja — las pestañas filtran los DÍAS y los días en S/ 0.00 no se pagan (9/12; servidor y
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

- **DEPLOY PENDIENTE (subido el 10/12): Facturas por tienda (9/12; MIGRACIÓN `velox_agregar_facturas.sql` + servidor y frontend:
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

- **DEPLOY PENDIENTE (subido el 10/12): fondos con imagen en el login y en el sistema (10/12; SOLO frontend: `git pull`, sin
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

- **DEPLOY PENDIENTE (subido el 10/12): logo y favicon de Velox (frontend + `server/server.js`: `git pull` +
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

- **Historial de cambios ya subidos / en producción: `HISTORIAL.md`** (del 16/10 al 9/12/2026, D-009 a
  D-041, con qué se hizo, cómo se probó y los pasos de cada deploy). Leerlo cuando haga falta el detalle
  de una función ya hecha. Al subir una parte nueva, su detalle pasa de acá a `HISTORIAL.md` (arriba de
  todo) y acá queda solo lo que está en curso o falta desplegar.

**Pendiente:**
- **Corregir las 15 cobrables sin moto de producción (10/12, cuadre S/ -128.00):** correr
  `server/scripts/moto_de_ordenes_sin_moto.sql` (solo lectura) y, DESPUÉS del deploy del arreglo, ponerles el moto
  desde "Actualizar orden" (no con un UPDATE a mano: así corre la revisión de la Caja y nacen los AJUSTE y avisos).
  Las que la consulta no sugiere, preguntarle a la operación. Después, `node scripts/verificar-cuadre-cajas.js`.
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

**1. `velox_agregar_facturas.sql`** (9/12, Facturas por tienda, D-045; en la PC: `D:\courier-velox\velox_agregar_facturas.sql`; aplicada en la base local el 9/12): `tiendas.factura`
(BIT, 0), tablas `caja_facturas` y `caja_facturas_archivos`, y en `caja_avisos` la columna `id_factura`, el tipo
`factura_cambio` y el destinatario `admins`. Sin ella, Tiendas y la Caja dan 500 (leen `tiendas.factura`).
Con `sa`, ANTES del `git pull`: `sqlcmd -S <servidor> -U sa -I -f 65001 -i velox_agregar_facturas.sql`.

(Las tres de D-039 / D-040 / D-041 se aplicaron en producción el 9/12/2026.)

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
