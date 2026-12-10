/* ============================================================
   server.js — Servidor principal de Velox Courier API
   Iniciar: node server.js
   ============================================================ */

require('dotenv').config();
const express = require('express');
const cors    = require('cors');
const path    = require('path');
const cookieParser = require('cookie-parser');

const app = express();

/* ── Middleware ── */
/* CORS: solo orígenes propios. En local, mismo-origen no dispara CORS;
   en producción, solo se acepta el dominio del sistema. */
const ORIGENES_PERMITIDOS = [
  'http://localhost:3000',
  'https://sistema.veloxcourierperu.com',
];
app.use(cors({
  origin: function (origin, callback) {
    // Peticiones del mismo origen (o curl/Postman) no traen 'origin'
    if (!origin || ORIGENES_PERMITIDOS.indexOf(origin) !== -1) {
      return callback(null, true);
    }
    return callback(new Error('Origen no permitido por CORS'));
  },
  credentials: true,
}));
app.use(express.json());
app.use(cookieParser());

/* ── Frontend: SOLO una lista blanca ──
   Antes se servía toda la carpeta del proyecto (express.static de la
   raíz): cualquiera, sin sesión, podía bajar server/ (código, db.js),
   .git/ (todo el repositorio), los .md, los .sql y las fotos de
   server/uploads_local/. Ahora solo sale lo que el navegador necesita;
   todo lo demás da 404. Una carpeta pública nueva se suma acá. */
const RAIZ_FRONT = path.join(__dirname, '..');
const CARPETAS_PUBLICAS = ['css', 'js', 'pages', 'img'];
const PAGINAS_PUBLICAS  = ['index.html', 'login.html'];
const opcionesEstaticas = { dotfiles: 'deny', index: false, redirect: false };
for (const carpeta of CARPETAS_PUBLICAS) {
  app.use('/' + carpeta, express.static(path.join(RAIZ_FRONT, carpeta), opcionesEstaticas));
}
for (const pagina of PAGINAS_PUBLICAS) {
  app.get('/' + pagina, (req, res) => res.sendFile(path.join(RAIZ_FRONT, pagina)));
}
app.get('/', (req, res) => res.sendFile(path.join(RAIZ_FRONT, 'index.html')));
/* El navegador pide /favicon.ico solo (ej. al abrir un PDF o un JSON del sistema):
   a propósito, la raíz sirve el de img/ (el resto de la raíz sigue en 404) */
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(RAIZ_FRONT, 'img', 'favicon.ico')));

/* ── Rutas de la API ── */
/* Antes de todas: a la tienda y al motorizado no les sale ningún campo
   con el que puedan calcular el margen (middleware/recortar-por-rol.js) */
app.use('/api', require('./middleware/recortar-por-rol').recortarPorRol);
app.use('/api/auth',         require('./routes/auth'));
app.use('/api/ordenes',      require('./routes/ordenes'));
app.use('/api/motorizados',  require('./routes/motorizados'));
app.use('/api/tiendas',      require('./routes/tiendas'));
app.use('/api/tarifas',      require('./routes/tarifas'));
/* Facturas (solo admin): antes de /api/caja, que tiene su propia lista blanca */
app.use('/api/caja/facturas', require('./routes/facturas'));
app.use('/api/caja',         require('./routes/caja'));
app.use('/api/notificaciones', require('./routes/notificaciones'));
app.use('/api/reasignaciones', require('./routes/reasignaciones'));
app.use('/api/almacen',      require('./routes/almacen'));

/* ── Ruta de salud ── */
app.get('/api/ping', (req, res) => {
  res.json({ ok: true, mensaje: 'Velox Courier API funcionando', fecha: new Date() });
});

/* ── Iniciar servidor ── */
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 Velox Courier API corriendo en http://localhost:${PORT}`);
  console.log(`📂 Frontend en:  http://localhost:${PORT}/index.html`);
  console.log(`🔌 API base en:  http://localhost:${PORT}/api\n`);
});
