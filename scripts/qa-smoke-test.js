const { io } = require('socket.io-client');

const baseUrl = process.env.QA_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`;

async function request(path, options = {}, token) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `HTTP ${response.status}`);
  }

  return payload;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function login(username, password, deviceName) {
  return request('/api/auth/login', {
    method: 'POST',
    body: { username, password, deviceName }
  });
}

async function waitForSocketReady(token) {
  await new Promise((resolve, reject) => {
    const socket = io(baseUrl, {
      auth: { token },
      transports: ['websocket', 'polling']
    });

    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket timeout'));
    }, 8000);

    socket.on('socket:ready', () => {
      clearTimeout(timeout);
      socket.disconnect();
      resolve();
    });

    socket.on('connect_error', (error) => {
      clearTimeout(timeout);
      socket.disconnect();
      reject(error);
    });
  });
}

async function main() {
  console.log(`QA smoke test contra ${baseUrl}`);

  let manager;
  let operator;
  let category;
  let product;

  try {
    manager = await login(process.env.SEED_MANAGER_USERNAME || 'gerente', process.env.SEED_MANAGER_PASSWORD || 'admin1234', 'QA Manager');
    operator = await login(process.env.SEED_OPERATOR_USERNAME || 'local2', process.env.SEED_OPERATOR_PASSWORD || 'local21234', 'QA Operator');

    assert(manager.token, 'Login manager sin token');
    assert(operator.token, 'Login operator sin token');

    await waitForSocketReady(manager.token);
    await waitForSocketReady(operator.token);

    const managerBootstrap = await request('/api/bootstrap', {}, manager.token);
    const operatorBootstrap = await request('/api/bootstrap', {}, operator.token);

    assert(managerBootstrap.currentUser.role === 'manager', 'Manager role incorrecto');
    assert(operatorBootstrap.currentUser.role === 'operator', 'Operator role incorrecto');
    assert(Array.isArray(managerBootstrap.audits) && managerBootstrap.audits.length > 0, 'Manager sin auditoria');
    assert(Array.isArray(operatorBootstrap.audits) && operatorBootstrap.audits.length === 0, 'Operator no deberia ver auditoria');

    const categoryName = `QA Categoria ${Date.now()}`;
    category = await request('/api/categories', {
      method: 'POST',
      body: { name: categoryName }
    }, manager.token);

    let duplicateCategoryBlocked = false;
    try {
      await request(`/api/categories/${category.id}`, {
        method: 'PATCH',
        body: { name: managerBootstrap.categories[0].name }
      }, manager.token);
    } catch (_error) {
      duplicateCategoryBlocked = true;
    }
    assert(duplicateCategoryBlocked, 'No bloqueo categoria duplicada en update');

    const productSku = `QA-${Date.now()}`;
    product = await request('/api/products', {
      method: 'POST',
      body: {
        name: 'Producto QA',
        sku: productSku,
        categoryId: category.id,
        stock: 10,
        minStock: 3,
        price: 500,
        description: 'Producto de prueba QA'
      }
    }, manager.token);

    await request('/api/movements', {
      method: 'POST',
      body: {
        productId: product.id,
        type: 'adjustment',
        quantity: -4,
        note: 'Ajuste negativo QA'
      }
    }, operator.token);

    const refreshedByManager = await request('/api/bootstrap', {}, manager.token);
    const refreshedByOperator = await request('/api/bootstrap', {}, operator.token);
    const productManager = refreshedByManager.products.find((entry) => entry.id === product.id);
    const productOperator = refreshedByOperator.products.find((entry) => entry.id === product.id);

    assert(productManager && productManager.stock === 6, `Stock esperado 6, obtenido ${productManager?.stock}`);
    assert(productOperator && productOperator.stock === 6, 'Las dos sesiones no ven el mismo stock');

    const audit = refreshedByManager.audits.find((entry) => entry.details?.productId === product.id && entry.action === 'movement.create');
    assert(audit && audit.details.impact === -4, 'Auditoria de ajuste sin impacto correcto');

    console.log('QA smoke test OK');
  } finally {
    if (product?.id && manager?.token) {
      try {
        await request(`/api/products/${product.id}`, { method: 'DELETE' }, manager.token);
      } catch (_error) {
      }
    }

    if (category?.id && manager?.token) {
      try {
        await request(`/api/categories/${category.id}`, { method: 'DELETE' }, manager.token);
      } catch (_error) {
      }
    }

    if (manager?.token) {
      try {
        await request('/api/auth/logout', { method: 'POST' }, manager.token);
      } catch (_error) {
      }
    }

    if (operator?.token) {
      try {
        await request('/api/auth/logout', { method: 'POST' }, operator.token);
      } catch (_error) {
      }
    }
  }
}

main().catch((error) => {
  console.error('QA smoke test fallo:', error.message);
  process.exitCode = 1;
});