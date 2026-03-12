require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const express = require('express');
const jwt = require('jsonwebtoken');
const PDFDocument = require('pdfkit');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || '').trim();
const JWT_SECRET = process.env.JWT_SECRET || 'CAMBIAR_ESTA_CLAVE_SUPER_SECRETA';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STORE_FILE = path.resolve(process.env.STORE_FILE || path.join(DATA_DIR, 'store.json'));

const seedConfig = {
  manager: {
    username: process.env.SEED_MANAGER_USERNAME || 'gerente',
    password: process.env.SEED_MANAGER_PASSWORD || 'admin1234',
    name: process.env.SEED_MANAGER_NAME || 'Gerente General',
    role: 'manager'
  },
  operator: {
    username: process.env.SEED_OPERATOR_USERNAME || 'local2',
    password: process.env.SEED_OPERATOR_PASSWORD || 'local21234',
    name: process.env.SEED_OPERATOR_NAME || 'Local 2',
    role: 'operator'
  }
};

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function createEmptyStore() {
  return {
    users: [],
    categories: [],
    products: [],
    movements: [],
    sessions: [],
    audits: []
  };
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readStore() {
  ensureDataDir();
  if (!fs.existsSync(STORE_FILE)) {
    const initial = createEmptyStore();
    fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }

  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...createEmptyStore(), ...parsed };
  } catch (error) {
    console.error('No se pudo leer data/store.json. Se recrea vacio.', error);
    return createEmptyStore();
  }
}

let store = readStore();

function persistStore() {
  ensureDataDir();
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
}

function uid() {
  return crypto.randomUUID();
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase();
}

function sanitizeUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt || user.createdAt
  };
}

function sanitizeSession(session) {
  return {
    id: session.id,
    userId: session.userId,
    username: session.username,
    role: session.role,
    deviceName: session.deviceName,
    ip: session.ip,
    userAgent: session.userAgent,
    loginAt: session.loginAt,
    lastSeenAt: session.lastSeenAt,
    active: session.active
  };
}

function publicUserAgent(userAgent) {
  return String(userAgent || 'Sin user agent').slice(0, 140);
}

function getRequestIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket.remoteAddress || 'desconocida';
}

function stockStatus(product) {
  if (product.stock <= 0) {
    return 'out';
  }
  if (product.stock <= product.minStock) {
    return 'low';
  }
  return 'ok';
}

function getCategory(categoryId) {
  return store.categories.find((category) => category.id === categoryId) || null;
}

function getProduct(productId) {
  return store.products.find((product) => product.id === productId) || null;
}

function getProductsSnapshot() {
  return sortDescByDate(store.products, 'updatedAt').map((product) => ({
    ...product,
    status: stockStatus(product),
    categoryName: getCategory(product.categoryId)?.name || 'Sin categoria'
  }));
}

function formatStatusLabel(status) {
  if (status === 'ok') {
    return 'En stock';
  }
  if (status === 'low') {
    return 'Stock bajo';
  }
  return 'Agotado';
}

function formatTimestampForFile(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function formatMoneyExport(value) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0
  }).format(Number(value || 0));
}

function formatDateTimeExport(value) {
  return new Date(value).toLocaleString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

async function sendProductsXlsx(res, products, generatedAt, filename) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'StockMaster Shared';
  workbook.created = generatedAt;
  const worksheet = workbook.addWorksheet('Productos');

  worksheet.columns = [
    { header: 'Producto', key: 'name', width: 30 },
    { header: 'SKU', key: 'sku', width: 18 },
    { header: 'Categoria', key: 'categoryName', width: 20 },
    { header: 'Stock', key: 'stock', width: 12 },
    { header: 'Minimo', key: 'minStock', width: 12 },
    { header: 'Precio', key: 'price', width: 14 },
    { header: 'Valor stock', key: 'stockValue', width: 16 },
    { header: 'Estado', key: 'statusLabel', width: 16 },
    { header: 'Descripcion', key: 'description', width: 36 },
    { header: 'Actualizado', key: 'updatedAtLabel', width: 22 }
  ];

  worksheet.getRow(1).font = { bold: true };
  worksheet.views = [{ state: 'frozen', ySplit: 1 }];

  products.forEach((product) => {
    worksheet.addRow({
      name: product.name,
      sku: product.sku,
      categoryName: product.categoryName,
      stock: product.stock,
      minStock: product.minStock,
      price: product.price,
      stockValue: product.stock * product.price,
      statusLabel: formatStatusLabel(product.status),
      description: product.description || '',
      updatedAtLabel: formatDateTimeExport(product.updatedAt)
    });
  });

  worksheet.getColumn('price').numFmt = '$#,##0';
  worksheet.getColumn('stockValue').numFmt = '$#,##0';

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await workbook.xlsx.write(res);
  res.end();
}

function sendProductsTxt(res, products, generatedAt, filename) {
  const lines = [
    'StockMaster Shared - Backup de productos',
    `Generado: ${formatDateTimeExport(generatedAt)}`,
    `Total de productos: ${products.length}`,
    ''
  ];

  products.forEach((product, index) => {
    lines.push(`Producto ${index + 1}`);
    lines.push(`Nombre: ${product.name}`);
    lines.push(`SKU: ${product.sku}`);
    lines.push(`Categoria: ${product.categoryName}`);
    lines.push(`Stock: ${product.stock}`);
    lines.push(`Minimo: ${product.minStock}`);
    lines.push(`Precio: ${formatMoneyExport(product.price)}`);
    lines.push(`Valor en stock: ${formatMoneyExport(product.stock * product.price)}`);
    lines.push(`Estado: ${formatStatusLabel(product.status)}`);
    lines.push(`Descripcion: ${product.description || '-'}`);
    lines.push(`Actualizado: ${formatDateTimeExport(product.updatedAt)}`);
    lines.push('');
  });

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(lines.join('\n'));
}

function sendProductsPdf(res, products, generatedAt, filename) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  const doc = new PDFDocument({ margin: 36, size: 'A4' });
  doc.pipe(res);
  doc.fontSize(18).text('StockMaster Shared - Backup de productos');
  doc.moveDown(0.4);
  doc.fontSize(10).text(`Generado: ${formatDateTimeExport(generatedAt)}`);
  doc.text(`Total de productos: ${products.length}`);
  doc.moveDown();

  products.forEach((product, index) => {
    if (doc.y > 720) {
      doc.addPage();
    }

    doc.fontSize(12).text(`${index + 1}. ${product.name}`, { underline: true });
    doc.fontSize(10);
    doc.text(`SKU: ${product.sku}`);
    doc.text(`Categoria: ${product.categoryName}`);
    doc.text(`Stock: ${product.stock} | Minimo: ${product.minStock} | Estado: ${formatStatusLabel(product.status)}`);
    doc.text(`Precio: ${formatMoneyExport(product.price)} | Valor en stock: ${formatMoneyExport(product.stock * product.price)}`);
    doc.text(`Actualizado: ${formatDateTimeExport(product.updatedAt)}`);
    doc.text(`Descripcion: ${product.description || '-'}`);
    doc.moveDown(0.8);
  });

  doc.end();
}

function createAudit({ actor, action, entityType, entityId, description, details }) {
  const audit = {
    id: uid(),
    action,
    entityType,
    entityId,
    description,
    details: details || null,
    createdAt: nowIso(),
    userId: actor?.user?.id || null,
    username: actor?.user?.username || 'sistema',
    userName: actor?.user?.name || 'Sistema',
    role: actor?.user?.role || 'system',
    sessionId: actor?.session?.id || null,
    deviceName: actor?.session?.deviceName || 'Servidor',
    ip: actor?.ip || 'servidor'
  };

  store.audits.unshift(audit);
  store.audits = store.audits.slice(0, 500);
  return audit;
}

function emitSystemChange(kind, actor) {
  io.emit('system:changed', {
    kind,
    at: nowIso(),
    actor: actor?.user
      ? {
          username: actor.user.username,
          name: actor.user.name,
          role: actor.user.role,
          sessionId: actor.session?.id || null
        }
      : null
  });
}

function seedUsers() {
  if (store.users.length > 0) {
    return;
  }

  const createdAt = nowIso();
  const users = [seedConfig.manager, seedConfig.operator].map((entry) => ({
    id: uid(),
    username: normalizeUsername(entry.username),
    name: entry.name,
    role: entry.role,
    active: true,
    passwordHash: bcrypt.hashSync(entry.password, 10),
    createdAt,
    updatedAt: createdAt
  }));

  store.users = users;
}

function seedInventory() {
  if (store.products.length > 0 || store.categories.length > 0) {
    return;
  }

  const createdAt = nowIso();
  const categories = [
    { id: uid(), name: 'Electronica' },
    { id: uid(), name: 'Indumentaria' },
    { id: uid(), name: 'Alimentos' },
    { id: uid(), name: 'Herramientas' },
    { id: uid(), name: 'Libreria' }
  ].map((category) => ({
    ...category,
    createdAt,
    updatedAt: createdAt
  }));

  store.categories = categories;

  const products = [
    { name: 'Auriculares Bluetooth Pro', sku: 'ELEC-001', categoryId: categories[0].id, stock: 14, minStock: 5, price: 8500, description: 'Cancelacion de ruido activa' },
    { name: 'Cable USB-C 1m', sku: 'ELEC-002', categoryId: categories[0].id, stock: 3, minStock: 10, price: 950, description: '' },
    { name: 'Cargador 65W USB-C', sku: 'ELEC-003', categoryId: categories[0].id, stock: 8, minStock: 6, price: 4200, description: '' },
    { name: 'Remera basica talle M', sku: 'ROPA-001', categoryId: categories[1].id, stock: 0, minStock: 8, price: 2800, description: '' },
    { name: 'Pantalon chino beige', sku: 'ROPA-002', categoryId: categories[1].id, stock: 5, minStock: 4, price: 6500, description: '' },
    { name: 'Cafe molido 500g', sku: 'ALIM-001', categoryId: categories[2].id, stock: 28, minStock: 6, price: 1800, description: '' },
    { name: 'Yerba Mate 1kg', sku: 'ALIM-002', categoryId: categories[2].id, stock: 2, minStock: 8, price: 2200, description: '' },
    { name: 'Martillo 500g', sku: 'HERR-001', categoryId: categories[3].id, stock: 7, minStock: 3, price: 3800, description: '' },
    { name: 'Destornillador Phillips', sku: 'HERR-002', categoryId: categories[3].id, stock: 2, minStock: 5, price: 1600, description: '' },
    { name: 'Cuaderno A4 tapa dura', sku: 'LIB-001', categoryId: categories[4].id, stock: 22, minStock: 10, price: 1200, description: '' }
  ].map((product) => ({
    id: uid(),
    ...product,
    createdAt,
    updatedAt: createdAt
  }));

  store.products = products;

  const manager = store.users.find((user) => user.role === 'manager') || null;
  const actor = {
    user: manager,
    session: null,
    ip: 'seed'
  };

  const now = Date.now();
  const movementSeed = [
    { product: products[0], type: 'entry', quantity: 14, note: 'Compra inicial', when: now - 86400000 * 3 },
    { product: products[5], type: 'entry', quantity: 28, note: 'Compra inicial', when: now - 86400000 * 2 },
    { product: products[9], type: 'entry', quantity: 22, note: 'Compra inicial', when: now - 86400000 * 2 },
    { product: products[3], type: 'exit', quantity: 8, note: 'Venta al publico', when: now - 86400000 },
    { product: products[0], type: 'exit', quantity: 2, note: 'Venta mayorista', when: now - 43200000 },
    { product: products[2], type: 'adjustment', quantity: 2, note: 'Correccion de inventario', when: now - 17280000 }
  ];

  store.movements = movementSeed.map((movement) => ({
    id: uid(),
    productId: movement.product.id,
    type: movement.type,
    quantity: movement.quantity,
    note: movement.note,
    createdAt: new Date(movement.when).toISOString(),
    userId: manager?.id || null,
    username: manager?.username || 'sistema',
    sessionId: null
  }));

  createAudit({
    actor,
    action: 'seed.inventory',
    entityType: 'system',
    entityId: 'seed',
    description: 'Se genero el inventario inicial de ejemplo.',
    details: { products: products.length, categories: categories.length }
  });
}

function ensureSeedData() {
  seedUsers();
  seedInventory();
  persistStore();
}

ensureSeedData();

function normalizeExistingStore() {
  let changed = false;

  store.categories = store.categories.map((category) => {
    if (category.createdAt && category.updatedAt) {
      return category;
    }

    changed = true;
    const timestamp = category.updatedAt || category.createdAt || nowIso();
    return {
      ...category,
      createdAt: category.createdAt || timestamp,
      updatedAt: category.updatedAt || timestamp
    };
  });

  store.products = store.products.map((product) => {
    if (product.createdAt && product.updatedAt) {
      return product;
    }

    changed = true;
    const timestamp = product.updatedAt || product.createdAt || nowIso();
    return {
      ...product,
      createdAt: product.createdAt || timestamp,
      updatedAt: product.updatedAt || timestamp
    };
  });

  store.users = store.users.map((user) => {
    if (user.createdAt && user.updatedAt) {
      return user;
    }

    changed = true;
    const timestamp = user.updatedAt || user.createdAt || nowIso();
    return {
      ...user,
      createdAt: user.createdAt || timestamp,
      updatedAt: user.updatedAt || timestamp
    };
  });

  if (changed) {
    persistStore();
  }
}

normalizeExistingStore();

function sortDescByDate(list, field) {
  return [...list].sort((left, right) => new Date(right[field]) - new Date(left[field]));
}

function buildBootstrap(actor) {
  const products = getProductsSnapshot();

  const movements = sortDescByDate(store.movements, 'createdAt').map((movement) => ({
    ...movement,
    productName: getProduct(movement.productId)?.name || 'Producto eliminado'
  }));

  const attention = products.filter((product) => product.status !== 'ok');
  const isManager = actor.user.role === 'manager';

  return {
    currentUser: sanitizeUser(actor.user),
    currentSession: sanitizeSession(actor.session),
    categories: sortDescByDate(store.categories, 'updatedAt'),
    products,
    movements,
    users: isManager ? store.users.map(sanitizeUser) : [],
    audits: isManager ? sortDescByDate(store.audits, 'createdAt').slice(0, 120) : [],
    sessions: isManager ? sortDescByDate(store.sessions, 'loginAt').map(sanitizeSession).slice(0, 80) : [],
    alerts: {
      totalAttention: attention.length,
      low: attention.filter((product) => product.status === 'low').length,
      out: attention.filter((product) => product.status === 'out').length
    },
    serverTime: nowIso()
  };
}

function issueToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

function getTokenFromRequest(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return null;
  }
  return header.slice(7);
}

function authRequired(req, res, next) {
  const token = getTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({ error: 'Sesion invalida.' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = store.users.find((entry) => entry.id === payload.userId && entry.active);
    const session = store.sessions.find((entry) => entry.id === payload.sessionId);

    if (!user || !session || !session.active) {
      return res.status(401).json({ error: 'Sesion vencida o cerrada.' });
    }

    session.lastSeenAt = nowIso();
    req.actor = { user, session, ip: getRequestIp(req) };
    persistStore();
    return next();
  } catch (error) {
    return res.status(401).json({ error: 'No autorizado.' });
  }
}

function managerOnly(req, res, next) {
  if (req.actor.user.role !== 'manager') {
    return res.status(403).json({ error: 'Solo gerente.' });
  }
  return next();
}

function findUserByUsername(username) {
  return store.users.find((user) => user.username === normalizeUsername(username)) || null;
}

function assertUniqueUsername(username, excludeUserId) {
  const exists = store.users.some((user) => user.username === normalizeUsername(username) && user.id !== excludeUserId);
  if (exists) {
    const error = new Error('El nombre de usuario ya existe.');
    error.status = 400;
    throw error;
  }
}

function assertUniqueSku(sku, excludeProductId) {
  const exists = store.products.some((product) => product.sku.toLowerCase() === String(sku).trim().toLowerCase() && product.id !== excludeProductId);
  if (exists) {
    const error = new Error('El SKU ya existe.');
    error.status = 400;
    throw error;
  }
}

function assertUniqueCategoryName(name, excludeCategoryId) {
  const normalizedName = String(name || '').trim().toLowerCase();
  const exists = store.categories.some((category) => category.name.trim().toLowerCase() === normalizedName && category.id !== excludeCategoryId);
  if (exists) {
    const error = new Error('La categoria ya existe.');
    error.status = 400;
    throw error;
  }
}

function getMovementImpact(type, quantity) {
  if (type === 'entry') {
    return quantity;
  }
  if (type === 'exit') {
    return -Math.abs(quantity);
  }
  if (type === 'adjustment') {
    return quantity;
  }
  return 0;
}

function listReachableUrls(port) {
  if (PUBLIC_BASE_URL) {
    return [PUBLIC_BASE_URL];
  }

  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const values of Object.values(interfaces)) {
    for (const address of values || []) {
      if (address.internal || address.family !== 'IPv4') {
        continue;
      }
      urls.push(`http://${address.address}:${port}`);
    }
  }

  return urls;
}

function handleError(res, error) {
  const status = error.status || 500;
  return res.status(status).json({ error: error.message || 'Error interno.' });
}

function createMovement({ actor, product, type, quantity, note }) {
  const movement = {
    id: uid(),
    productId: product.id,
    type,
    quantity,
    note: String(note || '').trim(),
    createdAt: nowIso(),
    userId: actor.user.id,
    username: actor.user.username,
    sessionId: actor.session.id
  };

  store.movements.unshift(movement);
  store.movements = store.movements.slice(0, 1000);
  return movement;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, now: nowIso() });
});

app.post('/api/auth/login', (req, res) => {
  try {
    const username = normalizeUsername(req.body.username);
    const password = String(req.body.password || '');
    const deviceName = String(req.body.deviceName || '').trim() || 'Equipo sin nombre';
    const user = findUserByUsername(username);

    if (!user || !user.active || !bcrypt.compareSync(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Usuario o contrasena incorrectos.' });
    }

    const session = {
      id: uid(),
      userId: user.id,
      username: user.username,
      role: user.role,
      deviceName,
      ip: getRequestIp(req),
      userAgent: publicUserAgent(req.headers['user-agent']),
      loginAt: nowIso(),
      lastSeenAt: nowIso(),
      active: true
    };

    store.sessions.unshift(session);

    const actor = { user, session, ip: session.ip };
    createAudit({
      actor,
      action: 'auth.login',
      entityType: 'session',
      entityId: session.id,
      description: `${user.name} inicio sesion desde ${deviceName}.`,
      details: { deviceName, ip: session.ip }
    });

    persistStore();
    emitSystemChange('login', actor);

    return res.json({
      token: issueToken({ userId: user.id, sessionId: session.id, role: user.role }),
      user: sanitizeUser(user),
      session: sanitizeSession(session)
    });
  } catch (error) {
    return handleError(res, error);
  }
});

app.post('/api/auth/logout', authRequired, (req, res) => {
  req.actor.session.active = false;
  req.actor.session.lastSeenAt = nowIso();

  createAudit({
    actor: req.actor,
    action: 'auth.logout',
    entityType: 'session',
    entityId: req.actor.session.id,
    description: `${req.actor.user.name} cerro sesion.`,
    details: { deviceName: req.actor.session.deviceName }
  });

  persistStore();
  emitSystemChange('logout', req.actor);
  res.json({ ok: true });
});

app.get('/api/bootstrap', authRequired, (req, res) => {
  res.json(buildBootstrap(req.actor));
});

app.get('/api/exports/products', authRequired, async (req, res) => {
  try {
    const format = String(req.query.format || '').toLowerCase();
    const formats = { pdf: 'pdf', xlsx: 'xlsx', excel: 'xlsx', txt: 'txt' };
    const normalized = formats[format];

    if (!normalized) {
      const error = new Error('Formato invalido. Usa pdf, xlsx o txt.');
      error.status = 400;
      throw error;
    }

    const generatedAt = new Date();
    const filename = `stockmaster_productos_${formatTimestampForFile(generatedAt)}.${normalized}`;
    const products = getProductsSnapshot();

    createAudit({
      actor: req.actor,
      action: 'export.products',
      entityType: 'product',
      entityId: 'bulk',
      description: `${req.actor.user.name} genero un backup de productos en formato ${normalized}.`,
      details: { format: normalized, totalProducts: products.length, filename }
    });
    persistStore();

    if (normalized === 'xlsx') {
      await sendProductsXlsx(res, products, generatedAt, filename);
      return;
    }
    if (normalized === 'txt') {
      sendProductsTxt(res, products, generatedAt, filename);
      return;
    }

    sendProductsPdf(res, products, generatedAt, filename);
  } catch (error) {
    return handleError(res, error);
  }
});

app.get('/api/audits', authRequired, managerOnly, (_req, res) => {
  res.json(sortDescByDate(store.audits, 'createdAt'));
});

app.get('/api/sessions', authRequired, managerOnly, (_req, res) => {
  res.json(sortDescByDate(store.sessions, 'loginAt').map(sanitizeSession));
});

app.get('/api/users', authRequired, managerOnly, (_req, res) => {
  res.json(store.users.map(sanitizeUser));
});

app.post('/api/users', authRequired, managerOnly, (req, res) => {
  try {
    const username = normalizeUsername(req.body.username);
    const name = String(req.body.name || '').trim();
    const password = String(req.body.password || '');
    const role = req.body.role === 'manager' ? 'manager' : 'operator';

    if (!username || !name || password.length < 6) {
      const error = new Error('Completa nombre, usuario y una contrasena de 6 caracteres o mas.');
      error.status = 400;
      throw error;
    }

    assertUniqueUsername(username);

    const createdAt = nowIso();
    const user = {
      id: uid(),
      username,
      name,
      role,
      active: true,
      passwordHash: bcrypt.hashSync(password, 10),
      createdAt,
      updatedAt: createdAt
    };

    store.users.unshift(user);
    createAudit({
      actor: req.actor,
      action: 'user.create',
      entityType: 'user',
      entityId: user.id,
      description: `${req.actor.user.name} creo el usuario ${user.username}.`,
      details: { role: user.role }
    });

    persistStore();
    emitSystemChange('user.create', req.actor);
    res.status(201).json(sanitizeUser(user));
  } catch (error) {
    return handleError(res, error);
  }
});

app.patch('/api/users/:userId', authRequired, managerOnly, (req, res) => {
  try {
    const user = store.users.find((entry) => entry.id === req.params.userId);
    if (!user) {
      const error = new Error('Usuario no encontrado.');
      error.status = 404;
      throw error;
    }

    const username = normalizeUsername(req.body.username || user.username);
    const name = String(req.body.name || user.name).trim();
    const role = req.body.role === 'manager' ? 'manager' : 'operator';
    const active = typeof req.body.active === 'boolean' ? req.body.active : user.active;
    const password = String(req.body.password || '');

    if (!username || !name) {
      const error = new Error('Nombre y usuario obligatorios.');
      error.status = 400;
      throw error;
    }

    assertUniqueUsername(username, user.id);

    user.username = username;
    user.name = name;
    user.role = role;
    user.active = active;
    user.updatedAt = nowIso();
    if (password) {
      if (password.length < 6) {
        const error = new Error('La contrasena debe tener al menos 6 caracteres.');
        error.status = 400;
        throw error;
      }
      user.passwordHash = bcrypt.hashSync(password, 10);
    }

    if (!user.active) {
      store.sessions.forEach((session) => {
        if (session.userId === user.id) {
          session.active = false;
          session.lastSeenAt = nowIso();
        }
      });
    }

    createAudit({
      actor: req.actor,
      action: 'user.update',
      entityType: 'user',
      entityId: user.id,
      description: `${req.actor.user.name} actualizo el usuario ${user.username}.`,
      details: { role: user.role, active: user.active }
    });

    persistStore();
    emitSystemChange('user.update', req.actor);
    res.json(sanitizeUser(user));
  } catch (error) {
    return handleError(res, error);
  }
});

app.post('/api/categories', authRequired, (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) {
      const error = new Error('El nombre de categoria es obligatorio.');
      error.status = 400;
      throw error;
    }

    const exists = store.categories.some((category) => category.name.toLowerCase() === name.toLowerCase());
    if (exists) {
      const error = new Error('La categoria ya existe.');
      error.status = 400;
      throw error;
    }

    const createdAt = nowIso();
    const category = { id: uid(), name, createdAt, updatedAt: createdAt };
    store.categories.unshift(category);
    createAudit({
      actor: req.actor,
      action: 'category.create',
      entityType: 'category',
      entityId: category.id,
      description: `${req.actor.user.name} creo la categoria ${name}.`,
      details: null
    });
    persistStore();
    emitSystemChange('category.create', req.actor);
    res.status(201).json(category);
  } catch (error) {
    return handleError(res, error);
  }
});

app.patch('/api/categories/:categoryId', authRequired, (req, res) => {
  try {
    const category = getCategory(req.params.categoryId);
    if (!category) {
      const error = new Error('Categoria no encontrada.');
      error.status = 404;
      throw error;
    }

    const name = String(req.body.name || '').trim();
    if (!name) {
      const error = new Error('El nombre de categoria es obligatorio.');
      error.status = 400;
      throw error;
    }

    assertUniqueCategoryName(name, category.id);

    category.name = name;
    category.updatedAt = nowIso();
    createAudit({
      actor: req.actor,
      action: 'category.update',
      entityType: 'category',
      entityId: category.id,
      description: `${req.actor.user.name} actualizo la categoria ${name}.`,
      details: null
    });
    persistStore();
    emitSystemChange('category.update', req.actor);
    res.json(category);
  } catch (error) {
    return handleError(res, error);
  }
});

app.delete('/api/categories/:categoryId', authRequired, (req, res) => {
  try {
    const category = getCategory(req.params.categoryId);
    if (!category) {
      const error = new Error('Categoria no encontrada.');
      error.status = 404;
      throw error;
    }

    store.categories = store.categories.filter((entry) => entry.id !== category.id);
    store.products.forEach((product) => {
      if (product.categoryId === category.id) {
        product.categoryId = null;
        product.updatedAt = nowIso();
      }
    });

    createAudit({
      actor: req.actor,
      action: 'category.delete',
      entityType: 'category',
      entityId: category.id,
      description: `${req.actor.user.name} elimino la categoria ${category.name}.`,
      details: null
    });
    persistStore();
    emitSystemChange('category.delete', req.actor);
    res.json({ ok: true });
  } catch (error) {
    return handleError(res, error);
  }
});

app.post('/api/products', authRequired, (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const sku = String(req.body.sku || '').trim();
    const categoryId = req.body.categoryId || null;
    const stock = Number(req.body.stock || 0);
    const minStock = Number(req.body.minStock || 0);
    const price = Number(req.body.price || 0);
    const description = String(req.body.description || '').trim();

    if (!name || !sku) {
      const error = new Error('Nombre y SKU son obligatorios.');
      error.status = 400;
      throw error;
    }
    if (Number.isNaN(stock) || stock < 0 || Number.isNaN(minStock) || minStock < 0 || Number.isNaN(price) || price < 0) {
      const error = new Error('Stock, minimo y precio deben ser numeros validos.');
      error.status = 400;
      throw error;
    }

    assertUniqueSku(sku);

    const createdAt = nowIso();
    const product = {
      id: uid(),
      name,
      sku,
      categoryId,
      stock,
      minStock,
      price,
      description,
      createdAt,
      updatedAt: createdAt
    };
    store.products.unshift(product);

    if (stock > 0) {
      createMovement({ actor: req.actor, product, type: 'entry', quantity: stock, note: 'Stock inicial' });
    }

    createAudit({
      actor: req.actor,
      action: 'product.create',
      entityType: 'product',
      entityId: product.id,
      description: `${req.actor.user.name} creo el producto ${name}.`,
      details: { sku, stock, minStock, price }
    });
    persistStore();
    emitSystemChange('product.create', req.actor);
    res.status(201).json(product);
  } catch (error) {
    return handleError(res, error);
  }
});

app.patch('/api/products/:productId', authRequired, (req, res) => {
  try {
    const product = getProduct(req.params.productId);
    if (!product) {
      const error = new Error('Producto no encontrado.');
      error.status = 404;
      throw error;
    }

    const name = String(req.body.name || '').trim();
    const sku = String(req.body.sku || '').trim();
    const categoryId = req.body.categoryId || null;
    const stock = Number(req.body.stock);
    const minStock = Number(req.body.minStock);
    const price = Number(req.body.price);
    const description = String(req.body.description || '').trim();

    if (!name || !sku) {
      const error = new Error('Nombre y SKU son obligatorios.');
      error.status = 400;
      throw error;
    }
    if (Number.isNaN(stock) || stock < 0 || Number.isNaN(minStock) || minStock < 0 || Number.isNaN(price) || price < 0) {
      const error = new Error('Stock, minimo y precio deben ser numeros validos.');
      error.status = 400;
      throw error;
    }

    assertUniqueSku(sku, product.id);

    const previousStock = product.stock;
    product.name = name;
    product.sku = sku;
    product.categoryId = categoryId;
    product.stock = stock;
    product.minStock = minStock;
    product.price = price;
    product.description = description;
    product.updatedAt = nowIso();

    if (previousStock !== stock) {
      createMovement({
        actor: req.actor,
        product,
        type: 'adjustment',
        quantity: Math.abs(stock - previousStock),
        note: `Ajuste manual (${stock - previousStock >= 0 ? '+' : ''}${stock - previousStock})`
      });
    }

    createAudit({
      actor: req.actor,
      action: 'product.update',
      entityType: 'product',
      entityId: product.id,
      description: `${req.actor.user.name} actualizo el producto ${name}.`,
      details: { sku, stock, minStock, price }
    });
    persistStore();
    emitSystemChange('product.update', req.actor);
    res.json(product);
  } catch (error) {
    return handleError(res, error);
  }
});

app.delete('/api/products/:productId', authRequired, (req, res) => {
  try {
    const product = getProduct(req.params.productId);
    if (!product) {
      const error = new Error('Producto no encontrado.');
      error.status = 404;
      throw error;
    }

    store.products = store.products.filter((entry) => entry.id !== product.id);
    store.movements = store.movements.filter((movement) => movement.productId !== product.id);
    createAudit({
      actor: req.actor,
      action: 'product.delete',
      entityType: 'product',
      entityId: product.id,
      description: `${req.actor.user.name} elimino el producto ${product.name}.`,
      details: { sku: product.sku }
    });
    persistStore();
    emitSystemChange('product.delete', req.actor);
    res.json({ ok: true });
  } catch (error) {
    return handleError(res, error);
  }
});

app.post('/api/movements', authRequired, (req, res) => {
  try {
    const product = getProduct(req.body.productId);
    const type = String(req.body.type || '');
    const quantity = Number(req.body.quantity || 0);
    const note = String(req.body.note || '').trim();

    if (!product) {
      const error = new Error('Producto no encontrado.');
      error.status = 404;
      throw error;
    }
    if (!['entry', 'exit', 'adjustment'].includes(type)) {
      const error = new Error('Tipo de movimiento invalido.');
      error.status = 400;
      throw error;
    }
    if (Number.isNaN(quantity) || quantity === 0) {
      const error = new Error('La cantidad no puede ser 0.');
      error.status = 400;
      throw error;
    }
    if (type !== 'adjustment' && quantity < 1) {
      const error = new Error('La cantidad debe ser mayor a 0.');
      error.status = 400;
      throw error;
    }

    const impact = getMovementImpact(type, quantity);
    if (product.stock + impact < 0) {
      const error = new Error(`Stock insuficiente. Disponible: ${product.stock}.`);
      error.status = 400;
      throw error;
    }

    product.stock += impact;
    product.updatedAt = nowIso();

    const movement = createMovement({ actor: req.actor, product, type, quantity, note });
    createAudit({
      actor: req.actor,
      action: 'movement.create',
      entityType: 'movement',
      entityId: movement.id,
      description: `${req.actor.user.name} registro un movimiento ${type} sobre ${product.name}.`,
      details: { productId: product.id, quantity, type, note, impact }
    });

    persistStore();
    emitSystemChange('movement.create', req.actor);
    res.status(201).json(movement);
  } catch (error) {
    return handleError(res, error);
  }
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error('Token requerido'));
    }
    const payload = jwt.verify(token, JWT_SECRET);
    const user = store.users.find((entry) => entry.id === payload.userId && entry.active);
    const session = store.sessions.find((entry) => entry.id === payload.sessionId && entry.active);
    if (!user || !session) {
      return next(new Error('Sesion no valida'));
    }
    socket.actor = { user, session };
    return next();
  } catch (error) {
    return next(new Error('No autorizado'));
  }
});

io.on('connection', (socket) => {
  socket.join('inventory');
  socket.emit('socket:ready', {
    sessionId: socket.actor.session.id,
    username: socket.actor.user.username,
    at: nowIso()
  });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

server.listen(PORT, HOST, () => {
  console.log(`StockMaster Shared escuchando en http://localhost:${PORT}`);
  const reachableUrls = listReachableUrls(PORT);
  if (reachableUrls.length) {
    console.log('URL para otras computadoras en la misma red:');
    reachableUrls.forEach((url) => console.log(`- ${url}`));
  }
});