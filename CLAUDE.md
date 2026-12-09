# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Velox Courier — internal management system for a courier/delivery company in Lima, Peru. Vanilla JS SPA frontend + Express/SQL Server REST API backend. No build step, no framework, no bundler — everything is served as static files by the same Express process that serves the API.

**The system is live in production** with real stores and delivery riders (motorizados) using it daily. See "Production rules" below before touching anything database- or deploy-related.

## Estado actual

Última actualización: 8 de diciembre de 2026 (autogestión de la Caja, parte 4; historial movido a `HISTORIAL.md`).

- **DEPLOY PENDIENTE (subido a `origin/main` el 8/12/2026; D-039 y D-040).** Entra el detalle por días de
  Caja → Tiendas y de Caja → Motorizados (las partes de abajo). **Dos migraciones, en este orden, con
  `sa`, `sqlcmd -I -f 65001` y ANTES del `git pull`:**
  1. `velox_agregar_deshacer_pago_dia_tienda.sql` (en esta PC: `D:\courier-velox\velox_agregar_deshacer_pago_dia_tienda.sql`).
  2. `velox_agregar_deshacer_pago_dia_moto.sql` (en esta PC: `D:\courier-velox\velox_agregar_deshacer_pago_dia_moto.sql`).
  Después `git pull` y `pm2 restart velox`. Último commit en producción: `fa30881`.
  - **Qué cambia para cada rol:** admin y operador ven el detalle por días de tiendas y de motos, pagan
    un día / el período / toda la deuda con foto y **su contraseña** (5 fallos = 10 minutos bloqueado,
    también para entrar); solo el admin deshace el pago de un día. Los días con órdenes en proceso no se
    pagan. Tienda, moto, visor y almacenero: sin cambios.

- **AUTOGESTIÓN DE LA CAJA (D-041; TERMINADA, en local, SIN subir; detalle en `DECISIONES.md` D-041). La tienda y el moto ven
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

- **Historial de cambios ya subidos / en producción: `HISTORIAL.md`** (del 16/10 al 8/12/2026, D-009 a
  D-040, con qué se hizo, cómo se probó y los pasos de cada deploy). Leerlo cuando haga falta el detalle
  de una función ya hecha. Al subir una parte nueva, su detalle pasa de acá a `HISTORIAL.md` (arriba de
  todo) y acá queda solo lo que está en curso o falta desplegar.

**Pendiente:**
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
- `/estado`, `/completo` y `/medio-pago` siguen sin bloquear por día pagado: lo pagado no cambia y
  queda "Difiere de lo pagado".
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
- **Recorte por rol** (`server/middleware/recortar-por-rol.js`, `CAMPOS_PROHIBIDOS`): un campo nuevo con plata de la
  tienda o del moto se suma a esa lista.
- **Listas blancas por rol:** almacenero en `RUTAS_ALMACENERO` (`requireAuth`; `filtroPorRol` trata a un rol
  desconocido como gestor); tienda / moto en la Caja con `RUTAS_DUENIO` (`soloGestoresOMotoPropio`, id SIEMPRE del
  token, `idDuenioDe`). Una ruta nueva para ellos se suma ahí. Un listado nuevo del moto usa `filtroPorRol`, no
  `filtroAsignacion`.
- **Una ruta nueva que cambie una orden:** estado / moto / `devuelto` / condición especial → `sincronizarCustodia`
  en la MISMA transacción (`enTransaccion`); estado o medio de pago → `tipoAvisoDeOrden` + `registrarAvisoSiNace`;
  plata → montar `revisarCajaTrasOrden` en `routes/ordenes.js`.
- **Un tipo de foto nuevo:** `TIPOS_FOTO` (servidor), quién la ve (`puedeVerFotoOrden` / `TIPOS_FOTO_OCULTOS`),
  `_GRUPOS_FOTOS_ORDEN` (con `titulo` y `columna`) y `_EXPORT_COLUMNAS_FOTOS`. Siempre por la cola a R2 (ver
  "Fotos" abajo).
- **Carpeta pública nueva:** `CARPETAS_PUBLICAS` en `server/server.js` (todo lo demás da 404).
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

**En este orden, con `sa`, `sqlcmd -I -f 65001` y ANTES del `git pull`:**

1. **`velox_agregar_deshacer_pago_dia_tienda.sql` (8/12/2026, D-039):** tabla
`caja_pagos_tiendas_anulaciones`. En esta PC: `D:\courier-velox\velox_agregar_deshacer_pago_dia_tienda.sql`.
No toca datos. Sin ella falla "Deshacer" de un día de tienda (con el código hasta `3d78221`, también
el ojito de un día: ver la parte 1 de motos en `HISTORIAL.md`).
2. **`velox_agregar_deshacer_pago_dia_moto.sql` (8/12/2026, D-040):** tabla
`caja_pagos_motorizados_anulaciones`. En esta PC: `D:\courier-velox\velox_agregar_deshacer_pago_dia_moto.sql`.
No toca datos. **Sin ella, Caja real (Liquidez) da 500.**
3. **`velox_agregar_caja_autogestion.sql` (8/12/2026, D-041; todavía SIN subir el código):** estado /
origen / tipo / revisión en las liquidaciones y en `caja_pagos_ordenes`, tablas `caja_liquidaciones_dias`
y `caja_avisos`. En esta PC: `D:\courier-velox\velox_agregar_caja_autogestion.sql`. No toca montos.
**Sin ella, TODA la Caja da 500.** Antes, correr `server/scripts/listar-dias-difieren.js` (solo lectura; copiarlo a mano, correrlo y borrarlo antes del `git pull`, ver la autogestión arriba).

**Las migraciones ya aplicadas en producción** (del 16/10 al 5/12/2026, con su fecha y el commit del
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
