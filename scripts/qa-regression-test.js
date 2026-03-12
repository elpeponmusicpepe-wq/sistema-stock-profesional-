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
  return { ok: response.ok, status: response.status, payload };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function requestRaw(path, options = {}, token) {
  return fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
}

async function login(username, password, deviceName) {
  const result = await request('/api/auth/login', {
    method: 'POST',
    body: { username, password, deviceName }
  });

  if (!result.ok) {
    throw new Error(`Login fallo para ${username}: ${result.payload.error || result.status}`);
  }

  return result.payload;
}

async function main() {
  console.log(`QA regression test contra ${baseUrl}`);

  let manager;
  let operator;
  let product;
  let category;

  try {
    const invalid = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'gerente', password: 'mal', deviceName: 'QA Invalid Login' }
    });
    assert(invalid.status === 401, `Login invalido deberia devolver 401 y devolvio ${invalid.status}`);

    manager = await login(process.env.SEED_MANAGER_USERNAME || 'gerente', process.env.SEED_MANAGER_PASSWORD || 'admin1234', 'QA Regression Manager');
    operator = await login(process.env.SEED_OPERATOR_USERNAME || 'local2', process.env.SEED_OPERATOR_PASSWORD || 'local21234', 'QA Regression Operator');

    const operatorUsers = await request('/api/users', {}, operator.token);
    assert(operatorUsers.status === 403, `Operator deberia recibir 403 en /api/users y devolvio ${operatorUsers.status}`);

    const managerBootstrap = await request('/api/bootstrap', {}, manager.token);
    assert(managerBootstrap.ok, 'Manager bootstrap no respondio correctamente');
    const firstCategory = managerBootstrap.payload.categories[0]
      || (await request('/api/categories', {
        method: 'POST',
        body: { name: `QA Regression Categoria ${Date.now()}` }
      }, manager.token)).payload;
    category = firstCategory;
    assert(firstCategory?.id, 'No se pudo obtener ni crear una categoria para testear');

    product = await request('/api/products', {
      method: 'POST',
      body: {
        name: 'Producto QA Regression',
        sku: `QAREG-${Date.now()}`,
        categoryId: firstCategory.id,
        stock: 4,
        minStock: 2,
        price: 1234,
        description: 'Producto temporal de regression QA'
      }
    }, manager.token);
    assert(product.ok, `No se pudo crear producto de QA: ${product.payload.error || product.status}`);

    const duplicateSku = await request('/api/products', {
      method: 'POST',
      body: {
        name: 'Producto QA Duplicado',
        sku: product.payload.sku,
        categoryId: firstCategory.id,
        stock: 1,
        minStock: 1,
        price: 500,
        description: ''
      }
    }, manager.token);
    assert(duplicateSku.status === 400, `SKU duplicado deberia devolver 400 y devolvio ${duplicateSku.status}`);

    const invalidAdjustment = await request('/api/movements', {
      method: 'POST',
      body: {
        productId: product.payload.id,
        type: 'adjustment',
        quantity: -10,
        note: 'Intento de stock negativo'
      }
    }, operator.token);
    assert(invalidAdjustment.status === 400, `Ajuste negativo debajo de cero deberia devolver 400 y devolvio ${invalidAdjustment.status}`);

    const validExit = await request('/api/movements', {
      method: 'POST',
      body: {
        productId: product.payload.id,
        type: 'exit',
        quantity: 2,
        note: 'Salida QA'
      }
    }, operator.token);
    assert(validExit.ok, `Salida valida no se registro: ${validExit.payload.error || validExit.status}`);

    const afterExit = await request('/api/bootstrap', {}, manager.token);
    const updatedProduct = afterExit.payload.products.find((entry) => entry.id === product.payload.id);
    assert(updatedProduct && updatedProduct.stock === 2, `Stock esperado 2 luego de salida, obtenido ${updatedProduct?.stock}`);

    const txtExport = await requestRaw('/api/exports/products?format=txt', {}, manager.token);
    assert(txtExport.status === 200, `Export TXT deberia devolver 200 y devolvio ${txtExport.status}`);
    assert((txtExport.headers.get('content-disposition') || '').includes('stockmaster_productos_'), 'El export TXT no devolvio nombre de archivo esperado');

    const logout = await request('/api/auth/logout', { method: 'POST' }, manager.token);
    assert(logout.ok, 'Logout manager fallo');

    const afterLogout = await request('/api/bootstrap', {}, manager.token);
    assert(afterLogout.status === 401, `Token luego de logout deberia invalidarse con 401 y devolvio ${afterLogout.status}`);

    console.log('QA regression test OK');
  } finally {
    if (product?.payload?.id && operator?.token) {
      try {
        await request(`/api/products/${product.payload.id}`, { method: 'DELETE' }, operator.token);
      } catch (_error) {
      }
    }

    if (product?.payload?.id && manager?.token) {
      try {
        await request(`/api/products/${product.payload.id}`, { method: 'DELETE' }, manager.token);
      } catch (_error) {
      }
    }

    if (category?.id && manager?.token) {
      try {
        await request(`/api/categories/${category.id}`, { method: 'DELETE' }, manager.token);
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
  console.error('QA regression test fallo:', error.message);
  process.exitCode = 1;
});