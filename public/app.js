const STORAGE_KEY = 'stockmaster_token';

const state = {
  token: localStorage.getItem(STORAGE_KEY) || '',
  data: null,
  page: 'dashboard',
  socket: null,
  refreshTimer: null,
  syncPollTimer: null
};

const pageMeta = {
  dashboard: { ey: 'Resumen general', title: 'Dashboard' },
  productos: { ey: 'Control de inventario', title: 'Productos' },
  movimientos: { ey: 'Registro de operaciones', title: 'Movimientos' },
  categorias: { ey: 'Organizacion del catalogo', title: 'Categorias' },
  alertas: { ey: 'Control de stock', title: 'Alertas' },
  actividad: { ey: 'Trazabilidad por sesion', title: 'Actividad' },
  sesiones: { ey: 'Accesos al sistema', title: 'Sesiones' },
  usuarios: { ey: 'Seguridad y acceso', title: 'Usuarios' }
};

document.addEventListener('DOMContentLoaded', () => {
  bindUI();
  setDefaultDeviceName();
  if (state.token) {
    startSession();
  } else {
    showLogin();
  }
});

function bindUI() {
  document.getElementById('login-form').addEventListener('submit', onLogin);
  document.getElementById('logout-btn').addEventListener('click', logout);
  document.getElementById('sidebar-alert-card').addEventListener('click', () => showPage('alertas'));
  document.getElementById('mobile-toggle').addEventListener('click', () => {
    document.body.classList.toggle('menu-open');
  });

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => showPage(button.dataset.page));
  });

  document.getElementById('filter-products-search').addEventListener('input', renderProducts);
  document.getElementById('filter-products-category').addEventListener('change', renderProducts);
  document.getElementById('filter-products-status').addEventListener('change', renderProducts);
  document.getElementById('filter-movements-search').addEventListener('input', renderMovements);
  document.getElementById('filter-movements-type').addEventListener('change', renderMovements);
  document.getElementById('filter-categories-search').addEventListener('input', renderCategories);
  document.getElementById('modal-root').addEventListener('click', (event) => {
    if (event.target.classList.contains('modal-bd')) {
      closeModal();
    }
  });
}

function setDefaultDeviceName() {
  const input = document.getElementById('login-device');
  const platform = navigator.platform || 'Equipo';
  const mobile = /android|iphone|ipad/i.test(navigator.userAgent) ? 'Movil' : 'PC';
  input.value = `${platform} - ${mobile}`;
}

async function onLogin(event) {
  event.preventDefault();

  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const deviceName = document.getElementById('login-device').value.trim();

  try {
    setSyncState('Ingresando...', false);
    const response = await api('/api/auth/login', {
      method: 'POST',
      body: { username, password, deviceName }
    }, false);

    state.token = response.token;
    localStorage.setItem(STORAGE_KEY, state.token);
    toast('Sesion iniciada', 'success');
    await startSession();
  } catch (error) {
    toast(error.message, 'error');
    setSyncState('Sin conexion', false);
  }
}

async function startSession() {
  showApp();
  connectSocket();
  startSyncPoll();

  try {
    await loadBootstrap();
    showPage(state.page);
    setSyncState('En linea', true);
  } catch (error) {
    clearSession();
    showLogin();
    toast(error.message || 'No se pudo cargar la sesion.', 'error');
  }
}

function showLogin() {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
}

function showApp() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
}

async function logout() {
  try {
    if (state.token) {
      await api('/api/auth/logout', { method: 'POST' });
    }
  } catch (_error) {
  }

  clearSession();
  showLogin();
  toast('Sesion cerrada', 'info');
}

function clearSession() {
  localStorage.removeItem(STORAGE_KEY);
  state.token = '';
  state.data = null;
  if (state.socket) {
    state.socket.disconnect();
    state.socket = null;
  }
  if (state.refreshTimer) {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = null;
  }
  if (state.syncPollTimer) {
    clearInterval(state.syncPollTimer);
    state.syncPollTimer = null;
  }
}

function connectSocket() {
  if (state.socket) {
    state.socket.disconnect();
  }

  state.socket = io({ auth: { token: state.token } });
  state.socket.on('connect', () => setSyncState('En linea', true));
  state.socket.on('disconnect', () => setSyncState('Sincronizacion interrumpida', false));
  state.socket.on('socket:ready', () => setSyncState('En linea', true));
  state.socket.on('system:changed', () => queueBootstrapRefresh());
}

function startSyncPoll() {
  if (state.syncPollTimer) {
    clearInterval(state.syncPollTimer);
  }

  state.syncPollTimer = setInterval(() => {
    if (state.token) {
      loadBootstrap(true).catch(() => {
        setSyncState('Sincronizacion interrumpida', false);
      });
    }
  }, 45000);
}

function queueBootstrapRefresh() {
  if (state.refreshTimer) {
    return;
  }

  state.refreshTimer = setTimeout(async () => {
    state.refreshTimer = null;
    try {
      await loadBootstrap(true);
      toast('Datos actualizados desde otra sesion', 'info');
    } catch (_error) {
    }
  }, 500);
}

async function loadBootstrap(silent = false) {
  const payload = await api('/api/bootstrap', { method: 'GET' });
  state.data = payload;
  renderShell();
  renderCurrentPage();
  if (!silent) {
    setSyncState('En linea', true);
  }
}

async function api(url, options = {}, auth = true) {
  const request = {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json'
    }
  };

  if (auth && state.token) {
    request.headers.Authorization = `Bearer ${state.token}`;
  }

  if (options.body) {
    request.body = JSON.stringify(options.body);
  }

  const response = await fetch(url, request);
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(body.error || 'Ocurrio un error inesperado.');
  }

  return body;
}

async function downloadAuthorizedFile(url, suggestedFilename) {
  const response = await fetch(url, {
    method: 'GET',
    headers: state.token ? { Authorization: `Bearer ${state.token}` } : {}
  });

  if (!response.ok) {
    let message = 'No se pudo descargar el archivo.';
    try {
      const body = await response.json();
      message = body.error || message;
    } catch (_error) {
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || suggestedFilename;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

function renderShell() {
  const { currentUser, currentSession, alerts } = state.data;
  document.getElementById('current-user-name').textContent = `${currentUser.name} (${currentUser.username})`;
  document.getElementById('current-device-name').textContent = currentSession.deviceName;

  const attentionBadge = document.getElementById('nav-attention');
  const totalAttention = alerts.totalAttention || 0;
  attentionBadge.style.display = totalAttention > 0 ? 'inline-flex' : 'none';
  attentionBadge.textContent = String(totalAttention);

  document.getElementById('sidebar-alert-text').textContent = totalAttention > 0
    ? `${totalAttention} producto${totalAttention === 1 ? '' : 's'} requieren atencion.`
    : 'Todo el stock esta en buen nivel.';

  const managerOnly = currentUser.role === 'manager';
  document.querySelectorAll('.manager-only').forEach((element) => {
    element.classList.toggle('hidden', !managerOnly);
  });

  if (!managerOnly && ['actividad', 'sesiones', 'usuarios'].includes(state.page)) {
    state.page = 'dashboard';
  }

  renderTopbarActions();
  syncCategoryFilter();
}

function renderTopbarActions() {
  const actions = [];
  if (state.page === 'productos') {
    actions.push('<button class="btn btn-secondary btn-sm" onclick="window.openProductsBackupModal()">Backup</button>');
    actions.push('<button class="btn btn-secondary btn-sm" onclick="window.openMovementModal()">Movimiento</button>');
    actions.push('<button class="btn btn-primary btn-sm" onclick="window.openProductModal()">Nuevo producto</button>');
  }
  if (state.page === 'movimientos') {
    actions.push('<button class="btn btn-primary btn-sm" onclick="window.openMovementModal()">Registrar movimiento</button>');
  }
  if (state.page === 'categorias') {
    actions.push('<button class="btn btn-primary btn-sm" onclick="window.openCategoryModal()">Nueva categoria</button>');
  }
  if (state.page === 'usuarios' && state.data.currentUser.role === 'manager') {
    actions.push('<button class="btn btn-primary btn-sm" onclick="window.openUserModal()">Nuevo usuario</button>');
  }
  document.getElementById('tb-actions').innerHTML = actions.join('');
}

function showPage(page) {
  state.page = page;
  document.querySelectorAll('.page').forEach((section) => {
    section.classList.toggle('active', section.id === `page-${page}`);
  });

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.page === page);
  });

  const meta = pageMeta[page];
  document.getElementById('tb-ey').textContent = meta.ey;
  document.getElementById('tb-title').textContent = meta.title;
  document.body.classList.remove('menu-open');
  renderTopbarActions();
  renderCurrentPage();
}

function renderCurrentPage() {
  if (!state.data) {
    return;
  }

  if (state.page === 'dashboard') {
    renderDashboard();
  }
  if (state.page === 'productos') {
    renderProducts();
  }
  if (state.page === 'movimientos') {
    renderMovements();
  }
  if (state.page === 'categorias') {
    renderCategories();
  }
  if (state.page === 'alertas') {
    renderAlerts();
  }
  if (state.page === 'actividad') {
    renderAudits();
  }
  if (state.page === 'sesiones') {
    renderSessions();
  }
  if (state.page === 'usuarios') {
    renderUsers();
  }
}

function renderDashboard() {
  const products = state.data.products;
  const movements = state.data.movements.slice(0, 6);
  const value = products.reduce((sum, product) => sum + product.stock * product.price, 0);
  const low = products.filter((product) => product.status === 'low').length;
  const out = products.filter((product) => product.status === 'out').length;

  document.getElementById('kpi-total-products').textContent = String(products.length);
  document.getElementById('kpi-stock-value').textContent = formatMoney(value);
  document.getElementById('kpi-low-stock').textContent = String(low);
  document.getElementById('kpi-out-stock').textContent = String(out);

  const attention = products.filter((product) => product.status !== 'ok');
  document.getElementById('dashboard-alerts').innerHTML = !attention.length
    ? '<div class="a-strip emerald">Todo el stock se encuentra dentro de los parametros definidos.</div>'
    : `<div class="card">${attention.map((product) => `
      <div class="a-prod-row">
        <div style="flex:1">
          <div style="font-weight:700;font-size:13.5px">${escapeHtml(product.name)}</div>
          <div style="font-size:11px;color:var(--ink3);margin-top:2px">${escapeHtml(product.categoryName || 'Sin categoria')} · <span class="td-m">${escapeHtml(product.sku)}</span></div>
        </div>
        <div class="td-m">Stock: <strong>${product.stock}</strong> / Min: ${product.minStock}</div>
        ${renderStatusBadge(product.status)}
        <button class="btn ${product.status === 'out' ? 'btn-emerald' : 'btn-amber'} btn-sm" onclick="window.openMovementModal('${product.id}')">Reponer</button>
      </div>`).join('')}</div>`;

  document.getElementById('dashboard-movements').innerHTML = !movements.length
    ? emptyState('M', 'Sin movimientos', 'Todavia no hay movimientos registrados.')
    : `<div class="mov-list">${movements.map(renderMovementCard).join('')}</div>`;
}

function renderProducts() {
  const search = document.getElementById('filter-products-search').value.trim().toLowerCase();
  const category = document.getElementById('filter-products-category').value;
  const status = document.getElementById('filter-products-status').value;

  const rows = state.data.products.filter((product) => {
    if (search && !product.name.toLowerCase().includes(search) && !product.sku.toLowerCase().includes(search)) {
      return false;
    }
    if (category && product.categoryId !== category) {
      return false;
    }
    if (status && product.status !== status) {
      return false;
    }
    return true;
  });

  const table = document.getElementById('products-table');
  if (!rows.length) {
    table.innerHTML = `<tr><td class="table-empty" colspan="7">${emptyState('P', 'Sin productos', 'Ajusta los filtros o crea un producto nuevo.')}</td></tr>`;
    return;
  }

  table.innerHTML = rows.map((product) => `
    <tr>
      <td><div class="td-p">${escapeHtml(product.name)}</div><div class="td-s td-m">${escapeHtml(product.sku)}</div></td>
      <td>${product.categoryName ? `<span class="cat-chip">${escapeHtml(product.categoryName)}</span>` : '<span style="color:var(--ink4)">Sin categoria</span>'}</td>
      <td><span class="td-m" style="font-weight:700">${product.stock}</span></td>
      <td><span class="td-m">${product.minStock}</span></td>
      <td><span class="td-m">${formatMoney(product.price)}</span></td>
      <td>${renderStatusBadge(product.status)}</td>
      <td>
        <div style="display:flex;gap:5px">
          <button class="btn btn-ghost btn-sm btn-icon" onclick="window.openMovementModal('${product.id}')" title="Movimiento">M</button>
          <button class="btn btn-ghost btn-sm btn-icon" onclick="window.openProductModal('${product.id}')" title="Editar">E</button>
          <button class="btn btn-rose btn-sm btn-icon" onclick="window.deleteProduct('${product.id}')" title="Eliminar">X</button>
        </div>
      </td>
    </tr>
  `).join('');
}

function renderMovements() {
  const search = document.getElementById('filter-movements-search').value.trim().toLowerCase();
  const type = document.getElementById('filter-movements-type').value;

  const list = state.data.movements.filter((movement) => {
    if (type && movement.type !== type) {
      return false;
    }
    if (!search) {
      return true;
    }
    return movement.productName.toLowerCase().includes(search) || String(movement.note || '').toLowerCase().includes(search);
  });

  document.getElementById('movements-list').innerHTML = !list.length
    ? emptyState('M', 'Sin movimientos', 'Registra entradas, salidas o ajustes para verlos aqui.')
    : `<div class="mov-list">${list.map(renderMovementCard).join('')}</div>`;
}

function renderCategories() {
  const search = document.getElementById('filter-categories-search').value.trim().toLowerCase();
  const categories = state.data.categories.filter((category) => category.name.toLowerCase().includes(search));
  const table = document.getElementById('categories-table');

  if (!categories.length) {
    table.innerHTML = `<tr><td class="table-empty" colspan="4">${emptyState('C', 'Sin categorias', 'Crea tu primera categoria o cambia el filtro.')}</td></tr>`;
    return;
  }

  table.innerHTML = categories.map((category) => {
    const products = state.data.products.filter((product) => product.categoryId === category.id);
    const value = products.reduce((sum, product) => sum + product.stock * product.price, 0);

    return `
      <tr>
        <td><span class="cat-chip" style="font-size:13px;padding:5px 14px">${escapeHtml(category.name)}</span></td>
        <td><span class="td-m">${products.length} producto${products.length === 1 ? '' : 's'}</span></td>
        <td><span class="td-m">${formatMoney(value)}</span></td>
        <td>
          <div style="display:flex;gap:5px">
            <button class="btn btn-ghost btn-sm btn-icon" onclick="window.openCategoryModal('${category.id}')">E</button>
            <button class="btn btn-rose btn-sm btn-icon" onclick="window.deleteCategory('${category.id}')">X</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function renderAlerts() {
  const out = state.data.products.filter((product) => product.status === 'out');
  const low = state.data.products.filter((product) => product.status === 'low');

  if (!out.length && !low.length) {
    document.getElementById('alerts-container').innerHTML = '<div class="a-strip emerald" style="font-size:14px;padding:18px 20px">Todo bien. No hay alertas de stock en este momento.</div>';
    return;
  }

  let html = '';
  if (out.length) {
    html += `
      <div class="sec-hd"><div class="sec-title"><div class="sec-ic">X</div>Productos agotados (${out.length})</div></div>
      <div class="card" style="margin-bottom:26px"><table><thead><tr><th>Producto</th><th>SKU</th><th>Categoria</th><th>Stock minimo</th><th>Valor a reponer</th><th>Accion</th></tr></thead><tbody>
      ${out.map((product) => `
        <tr>
          <td><div class="td-p">${escapeHtml(product.name)}</div></td>
          <td><span class="td-m">${escapeHtml(product.sku)}</span></td>
          <td>${product.categoryName ? `<span class="cat-chip">${escapeHtml(product.categoryName)}</span>` : 'Sin categoria'}</td>
          <td><span class="td-m">${product.minStock}</span></td>
          <td><span class="td-m" style="color:var(--rose)">${formatMoney(product.minStock * product.price)}</span></td>
          <td><button class="btn btn-emerald btn-sm" onclick="window.openMovementModal('${product.id}')">Reponer</button></td>
        </tr>
      `).join('')}
      </tbody></table></div>`;
  }

  if (low.length) {
    html += `
      <div class="sec-hd"><div class="sec-title"><div class="sec-ic">!</div>Stock bajo (${low.length})</div></div>
      <div class="card"><table><thead><tr><th>Producto</th><th>SKU</th><th>Categoria</th><th>Stock actual</th><th>Minimo</th><th>Accion</th></tr></thead><tbody>
      ${low.map((product) => `
        <tr>
          <td><div class="td-p">${escapeHtml(product.name)}</div></td>
          <td><span class="td-m">${escapeHtml(product.sku)}</span></td>
          <td>${product.categoryName ? `<span class="cat-chip">${escapeHtml(product.categoryName)}</span>` : 'Sin categoria'}</td>
          <td><span class="td-m" style="color:var(--amber);font-weight:700">${product.stock}</span></td>
          <td><span class="td-m">${product.minStock}</span></td>
          <td><button class="btn btn-amber btn-sm" onclick="window.openMovementModal('${product.id}')">Reponer</button></td>
        </tr>
      `).join('')}
      </tbody></table></div>`;
  }

  document.getElementById('alerts-container').innerHTML = html;
}

function renderAudits() {
  const table = document.getElementById('audits-table');
  const audits = state.data.audits || [];

  if (!audits.length) {
    table.innerHTML = `<tr><td class="table-empty" colspan="5">${emptyState('H', 'Sin actividad', 'Todavia no hay eventos para auditar.')}</td></tr>`;
    return;
  }

  table.innerHTML = audits.map((audit) => `
    <tr>
      <td><span class="td-m">${formatDate(audit.createdAt)}</span></td>
      <td><div class="td-p">${escapeHtml(audit.userName || audit.username)}</div><div class="td-s td-m">${escapeHtml(audit.role || '')}</div></td>
      <td><div class="td-p">${escapeHtml(audit.deviceName || 'Servidor')}</div><div class="td-s td-m">${escapeHtml(audit.ip || '')}</div></td>
      <td><span class="pill info">${escapeHtml(audit.action)}</span></td>
      <td><div class="td-p">${escapeHtml(audit.description)}</div></td>
    </tr>
  `).join('');
}

function renderSessions() {
  const sessions = state.data.sessions || [];
  const container = document.getElementById('sessions-list');

  container.innerHTML = !sessions.length
    ? emptyState('S', 'Sin sesiones', 'Todavia no hay sesiones registradas.')
    : sessions.map((session) => `
      <article class="session-card">
        <div class="session-head">
          <div>
            <div class="td-p">${escapeHtml(session.username)}</div>
            <div class="td-s">${escapeHtml(session.deviceName)}</div>
          </div>
          <span class="pill ${session.active ? 'ok' : 'warn'}">${session.active ? 'Activa' : 'Cerrada'}</span>
        </div>
        <div class="session-meta">
          <span>Ingreso: ${formatDate(session.loginAt)}</span>
          <span>Ultima actividad: ${formatDate(session.lastSeenAt)}</span>
          <span>IP: ${escapeHtml(session.ip || 'desconocida')}</span>
          <span>User agent: ${escapeHtml(session.userAgent || 'Sin dato')}</span>
        </div>
      </article>
    `).join('');
}

function renderUsers() {
  const table = document.getElementById('users-table');
  const users = state.data.users || [];

  if (!users.length) {
    table.innerHTML = `<tr><td class="table-empty" colspan="6">${emptyState('U', 'Sin usuarios', 'Crea usuarios para cada local o equipo.')}</td></tr>`;
    return;
  }

  table.innerHTML = users.map((user) => `
    <tr>
      <td><div class="td-p">${escapeHtml(user.name)}</div></td>
      <td><span class="td-m">${escapeHtml(user.username)}</span></td>
      <td><span class="pill ${user.role === 'manager' ? 'info' : 'ok'}">${user.role === 'manager' ? 'Gerente' : 'Operador'}</span></td>
      <td><span class="pill ${user.active ? 'ok' : 'warn'}">${user.active ? 'Activo' : 'Inactivo'}</span></td>
      <td><span class="td-m">${formatDate(user.updatedAt)}</span></td>
      <td><button class="btn btn-ghost btn-sm" onclick="window.openUserModal('${user.id}')">Editar</button></td>
    </tr>
  `).join('');
}

function syncCategoryFilter() {
  const select = document.getElementById('filter-products-category');
  const previous = select.value;
  select.innerHTML = '<option value="">Todas las categorias</option>' + state.data.categories.map((category) => `
    <option value="${category.id}">${escapeHtml(category.name)}</option>
  `).join('');
  select.value = previous;
}

function renderMovementCard(movement) {
  const icons = { entry: 'E', exit: 'S', adjustment: 'A' };
  const typeLabel = { entry: 'entrada', exit: 'salida', adjustment: 'ajuste' };
  const quantityLabel = movement.type === 'adjustment'
    ? `${movement.quantity > 0 ? '+' : ''}${movement.quantity}`
    : `${movement.type === 'entry' ? '+' : '-'}${Math.abs(movement.quantity)}`;

  return `
    <div class="mov-item">
      <div class="mov-iw ${movement.type}">${icons[movement.type]}</div>
      <div class="mov-body">
        <div class="mov-prod">${escapeHtml(movement.productName)}</div>
        <div class="mov-desc"><span class="mov-chip mc-${movement.type}">${typeLabel[movement.type]}</span>${escapeHtml(movement.note || 'Sin nota')}</div>
      </div>
      <div class="mov-date">${formatDate(movement.createdAt)}</div>
      <div class="mov-qty ${movement.type}">${quantityLabel}</div>
    </div>
  `;
}

function renderStatusBadge(status) {
  if (status === 'ok') {
    return '<span class="badge b-em">En stock</span>';
  }
  if (status === 'low') {
    return '<span class="badge b-am">Stock bajo</span>';
  }
  return '<span class="badge b-ro">Agotado</span>';
}

function formatMoney(value) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0
  }).format(Number(value || 0));
}

function formatDate(value) {
  return new Date(value).toLocaleString('es-AR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function emptyState(icon, title, text) {
  return `<div class="empty"><div class="empty-ic">${icon}</div><h3>${title}</h3><p>${text}</p></div>`;
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function setSyncState(label, ok) {
  const pill = document.getElementById('sync-pill');
  pill.textContent = label;
  pill.classList.toggle('ok', Boolean(ok));
  pill.classList.toggle('offline', !ok);
}

function toast(message, type = 'success') {
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.innerHTML = `<div class="t-dot"></div>${escapeHtml(message)}`;
  document.getElementById('toasts').appendChild(element);
  setTimeout(() => {
    element.style.opacity = '0';
    element.style.transform = 'translateX(18px)';
    element.style.transition = 'all .25s';
    setTimeout(() => element.remove(), 260);
  }, 2800);
}

function mountModal(html) {
  document.getElementById('modal-root').innerHTML = `<div class="modal-bd">${html}</div>`;
}

function closeModal() {
  document.getElementById('modal-root').innerHTML = '';
}

window.closeModal = closeModal;
window.showPage = showPage;

window.openProductsBackupModal = function openProductsBackupModal() {
  mountModal(`
    <div class="modal" style="width:460px">
      <div class="m-head"><div class="m-title">Backup de productos</div><button class="m-close" onclick="window.closeModal()">X</button></div>
      <div class="m-body">
        <div class="f-grp">
          <label class="f-lbl">Formato de exportacion</label>
          <select class="f-in" id="modal-backup-format">
            <option value="pdf">PDF</option>
            <option value="xlsx">Excel</option>
            <option value="txt">TXT</option>
          </select>
          <div class="f-hint">El archivo se descarga con fecha y hora en el nombre.</div>
        </div>
        <div class="f-grp">
          <div class="helper-note" style="margin-bottom:0">Se exportan todos los productos cargados con stock, precio, categoria, estado y ultima actualizacion.</div>
        </div>
      </div>
      <div class="m-foot"><button class="btn btn-ghost" onclick="window.closeModal()">Cancelar</button><button class="btn btn-primary" onclick="window.downloadProductsBackup()">Descargar backup</button></div>
    </div>
  `);
};

window.downloadProductsBackup = async function downloadProductsBackup() {
  const format = document.getElementById('modal-backup-format')?.value || 'pdf';
  try {
    await downloadAuthorizedFile(`/api/exports/products?format=${encodeURIComponent(format)}`, `stockmaster_productos.${format}`);
    closeModal();
    toast(`Backup descargado en ${format.toUpperCase()}`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
};

window.openProductModal = function openProductModal(productId = '') {
  const product = state.data.products.find((item) => item.id === productId) || null;
  const options = state.data.categories.map((category) => `
    <option value="${category.id}" ${product?.categoryId === category.id ? 'selected' : ''}>${escapeHtml(category.name)}</option>
  `).join('');

  mountModal(`
    <div class="modal">
      <div class="m-head"><div class="m-title">${product ? 'Editar producto' : 'Nuevo producto'}</div><button class="m-close" onclick="window.closeModal()">X</button></div>
      <div class="m-body">
        <div class="f-row">
          <div class="f-grp"><label class="f-lbl">Nombre</label><input class="f-in" id="modal-product-name" value="${escapeHtml(product?.name || '')}"></div>
          <div class="f-grp"><label class="f-lbl">SKU</label><input class="f-in" id="modal-product-sku" value="${escapeHtml(product?.sku || '')}"></div>
        </div>
        <div class="f-row">
          <div class="f-grp"><label class="f-lbl">Categoria</label><select class="f-in" id="modal-product-category"><option value="">Sin categoria</option>${options}</select></div>
          <div class="f-grp"><label class="f-lbl">Precio</label><input class="f-in" id="modal-product-price" type="number" min="0" value="${product?.price || 0}"></div>
        </div>
        <div class="f-row">
          <div class="f-grp"><label class="f-lbl">Stock actual</label><input class="f-in" id="modal-product-stock" type="number" min="0" value="${product?.stock ?? 0}"></div>
          <div class="f-grp"><label class="f-lbl">Stock minimo</label><input class="f-in" id="modal-product-min" type="number" min="0" value="${product?.minStock ?? 0}"></div>
        </div>
        <div class="f-grp"><label class="f-lbl">Descripcion</label><textarea class="f-in" id="modal-product-description">${escapeHtml(product?.description || '')}</textarea></div>
      </div>
      <div class="m-foot"><button class="btn btn-ghost" onclick="window.closeModal()">Cancelar</button><button class="btn btn-primary" onclick="window.saveProduct('${productId}')">Guardar producto</button></div>
    </div>
  `);
};

window.saveProduct = async function saveProduct(productId = '') {
  try {
    const body = {
      name: document.getElementById('modal-product-name').value.trim(),
      sku: document.getElementById('modal-product-sku').value.trim(),
      categoryId: document.getElementById('modal-product-category').value || null,
      price: Number(document.getElementById('modal-product-price').value || 0),
      stock: Number(document.getElementById('modal-product-stock').value || 0),
      minStock: Number(document.getElementById('modal-product-min').value || 0),
      description: document.getElementById('modal-product-description').value.trim()
    };

    await api(productId ? `/api/products/${productId}` : '/api/products', {
      method: productId ? 'PATCH' : 'POST',
      body
    });

    closeModal();
    toast(productId ? 'Producto actualizado' : 'Producto creado', 'success');
    await loadBootstrap(true);
  } catch (error) {
    toast(error.message, 'error');
  }
};

window.deleteProduct = async function deleteProduct(productId) {
  if (!window.confirm('Esta accion elimina el producto y sus movimientos.')) {
    return;
  }

  try {
    await api(`/api/products/${productId}`, { method: 'DELETE' });
    toast('Producto eliminado', 'info');
    await loadBootstrap(true);
  } catch (error) {
    toast(error.message, 'error');
  }
};

window.openMovementModal = function openMovementModal(productId = '') {
  const options = state.data.products.map((product) => `
    <option value="${product.id}" ${product.id === productId ? 'selected' : ''}>${escapeHtml(product.name)} (stock: ${product.stock})</option>
  `).join('');

  mountModal(`
    <div class="modal">
      <div class="m-head"><div class="m-title">Registrar movimiento</div><button class="m-close" onclick="window.closeModal()">X</button></div>
      <div class="m-body">
        <div class="f-grp"><label class="f-lbl">Producto</label><select class="f-in" id="modal-movement-product"><option value="">Seleccionar producto</option>${options}</select></div>
        <div class="f-row">
          <div class="f-grp"><label class="f-lbl">Tipo</label><select class="f-in" id="modal-movement-type" onchange="window.handleMovementTypeChange()"><option value="entry">Entrada</option><option value="exit">Salida</option><option value="adjustment">Ajuste</option></select></div>
          <div class="f-grp"><label class="f-lbl">Cantidad</label><input class="f-in" id="modal-movement-quantity" type="number" step="1" value="1"><div class="f-hint" id="modal-movement-hint">Usa un numero positivo para sumar stock.</div></div>
        </div>
        <div class="f-grp"><label class="f-lbl">Nota</label><input class="f-in" id="modal-movement-note" placeholder="Compra, venta, ajuste, conteo..." ></div>
      </div>
      <div class="m-foot"><button class="btn btn-ghost" onclick="window.closeModal()">Cancelar</button><button class="btn btn-primary" onclick="window.saveMovement()">Registrar</button></div>
    </div>
  `);

  window.handleMovementTypeChange();
};

window.handleMovementTypeChange = function handleMovementTypeChange() {
  const type = document.getElementById('modal-movement-type')?.value;
  const quantityInput = document.getElementById('modal-movement-quantity');
  const hint = document.getElementById('modal-movement-hint');
  if (!type || !quantityInput || !hint) {
    return;
  }

  if (type === 'adjustment') {
    quantityInput.removeAttribute('min');
    if (!quantityInput.value || Number(quantityInput.value) === 0) {
      quantityInput.value = '-1';
    }
    hint.textContent = 'En ajuste puedes usar negativo para descontar o positivo para sumar.';
    return;
  }

  quantityInput.min = '1';
  if (Number(quantityInput.value) < 1) {
    quantityInput.value = '1';
  }
  hint.textContent = type === 'entry'
    ? 'Usa un numero positivo para sumar stock.'
    : 'Usa un numero positivo para descontar stock.';
};

window.saveMovement = async function saveMovement() {
  try {
    const body = {
      productId: document.getElementById('modal-movement-product').value,
      type: document.getElementById('modal-movement-type').value,
      quantity: Number(document.getElementById('modal-movement-quantity').value || 0),
      note: document.getElementById('modal-movement-note').value.trim()
    };

    await api('/api/movements', { method: 'POST', body });
    closeModal();
    toast('Movimiento registrado', 'success');
    await loadBootstrap(true);
  } catch (error) {
    toast(error.message, 'error');
  }
};

window.openCategoryModal = function openCategoryModal(categoryId = '') {
  const category = state.data.categories.find((item) => item.id === categoryId) || null;
  mountModal(`
    <div class="modal" style="width:420px">
      <div class="m-head"><div class="m-title">${category ? 'Editar categoria' : 'Nueva categoria'}</div><button class="m-close" onclick="window.closeModal()">X</button></div>
      <div class="m-body">
        <div class="f-grp"><label class="f-lbl">Nombre</label><input class="f-in" id="modal-category-name" value="${escapeHtml(category?.name || '')}"></div>
      </div>
      <div class="m-foot"><button class="btn btn-ghost" onclick="window.closeModal()">Cancelar</button><button class="btn btn-primary" onclick="window.saveCategory('${categoryId}')">Guardar</button></div>
    </div>
  `);
};

window.saveCategory = async function saveCategory(categoryId = '') {
  try {
    const body = { name: document.getElementById('modal-category-name').value.trim() };
    await api(categoryId ? `/api/categories/${categoryId}` : '/api/categories', {
      method: categoryId ? 'PATCH' : 'POST',
      body
    });
    closeModal();
    toast(categoryId ? 'Categoria actualizada' : 'Categoria creada', 'success');
    await loadBootstrap(true);
  } catch (error) {
    toast(error.message, 'error');
  }
};

window.deleteCategory = async function deleteCategory(categoryId) {
  if (!window.confirm('La categoria se eliminara y los productos quedaran sin categoria.')) {
    return;
  }

  try {
    await api(`/api/categories/${categoryId}`, { method: 'DELETE' });
    toast('Categoria eliminada', 'info');
    await loadBootstrap(true);
  } catch (error) {
    toast(error.message, 'error');
  }
};

window.openUserModal = function openUserModal(userId = '') {
  const user = (state.data.users || []).find((item) => item.id === userId) || null;
  mountModal(`
    <div class="modal" style="width:460px">
      <div class="m-head"><div class="m-title">${user ? 'Editar usuario' : 'Nuevo usuario'}</div><button class="m-close" onclick="window.closeModal()">X</button></div>
      <div class="m-body">
        <div class="f-grp"><label class="f-lbl">Nombre</label><input class="f-in" id="modal-user-name" value="${escapeHtml(user?.name || '')}"></div>
        <div class="f-grp"><label class="f-lbl">Usuario</label><input class="f-in" id="modal-user-username" value="${escapeHtml(user?.username || '')}"></div>
        <div class="f-row">
          <div class="f-grp"><label class="f-lbl">Rol</label><select class="f-in" id="modal-user-role"><option value="operator" ${user?.role === 'operator' ? 'selected' : ''}>Operador</option><option value="manager" ${user?.role === 'manager' ? 'selected' : ''}>Gerente</option></select></div>
          <div class="f-grp"><label class="f-lbl">Estado</label><select class="f-in" id="modal-user-active"><option value="true" ${user?.active !== false ? 'selected' : ''}>Activo</option><option value="false" ${user?.active === false ? 'selected' : ''}>Inactivo</option></select></div>
        </div>
        <div class="f-grp"><label class="f-lbl">Contrasena ${user ? '(opcional)' : ''}</label><input class="f-in" id="modal-user-password" type="password" placeholder="${user ? 'Solo si deseas cambiarla' : 'Minimo 6 caracteres'}"></div>
      </div>
      <div class="m-foot"><button class="btn btn-ghost" onclick="window.closeModal()">Cancelar</button><button class="btn btn-primary" onclick="window.saveUser('${userId}')">Guardar</button></div>
    </div>
  `);
};

window.saveUser = async function saveUser(userId = '') {
  try {
    const body = {
      name: document.getElementById('modal-user-name').value.trim(),
      username: document.getElementById('modal-user-username').value.trim(),
      role: document.getElementById('modal-user-role').value,
      active: document.getElementById('modal-user-active').value === 'true',
      password: document.getElementById('modal-user-password').value
    };

    await api(userId ? `/api/users/${userId}` : '/api/users', {
      method: userId ? 'PATCH' : 'POST',
      body
    });
    closeModal();
    toast(userId ? 'Usuario actualizado' : 'Usuario creado', 'success');
    await loadBootstrap(true);
  } catch (error) {
    toast(error.message, 'error');
  }
};