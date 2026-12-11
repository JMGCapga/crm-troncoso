const test = require('node:test');
const assert = require('node:assert');
const SH = require('../lib/shopify');

const LOC = 'gid://shopify/Location/1';
function variante(sku, precio, disp, extra) {
  return Object.assign({
    id: 'gid://shopify/ProductVariant/' + sku, sku: sku, price: String(precio),
    product: { id: 'gid://shopify/Product/' + sku, title: 'P ' + sku, status: 'ACTIVE' },
    inventoryItem: { id: 'gid://shopify/InventoryItem/' + sku, tracked: true,
      inventoryLevels: { nodes: [{ location: { id: LOC }, quantities: [{ name: 'available', quantity: disp }] }] } }
  }, extra || {});
}

test('cantidadShopify redondea hacia cero', () => {
  assert.strictEqual(SH.cantidadShopify(12.9), 12);
  assert.strictEqual(SH.cantidadShopify(-3.5), -3);
  assert.strictEqual(SH.cantidadShopify(undefined), 0);
  assert.strictEqual(SH.cantidadShopify(200), 200);
});

test('compararCatalogo detecta precio, existencia, sin CRM y archivados', () => {
  const vars = [
    variante('300323', 80, 200),
    variante('100111', 230, 100),
    variante('999999', 10, 5),
    variante('100110', 50, 3, { product: { id: 'x', title: 'arch', status: 'ARCHIVED' } }),
    variante('', 1, 1)
  ];
  const prods = {
    '300323': { precio: 80, existencia: 200.4, tipo: 'stock' },
    '100111': { precio: 245, existencia: 37, tipo: 'stock' }
  };
  const f = SH.compararCatalogo(vars, prods, LOC);
  assert.strictEqual(f.length, 3);
  const malla = f.find(x => x.sku === '300323');
  assert.strictEqual(malla.estado, 'IGUAL');
  const tolteca = f.find(x => x.sku === '100111');
  assert.strictEqual(tolteca.cambiaPrecio, true);
  assert.strictEqual(tolteca.cambiaExistencia, true);
  assert.strictEqual(tolteca.cantidadCRM, 37);
  assert.strictEqual(f.find(x => x.sku === '999999').estado, 'SIN_CRM');
});

test('compararCatalogo respeta opciones y precio 0 del CRM', () => {
  const f = SH.compararCatalogo([variante('100111', 230, 100)], { '100111': { precio: 0, existencia: 37 } }, LOC, { existencias: false });
  assert.strictEqual(f[0].cambiaPrecio, false);
  assert.strictEqual(f[0].cambiaExistencia, false);
  assert.strictEqual(f[0].estado, 'IGUAL');
});

test('cliente: token se reutiliza y la mutación de existencias lleva @idempotent y changeFromQuantity null', async () => {
  SH.limpiarCache();
  const llamadas = [];
  const fakeFetch = async (url, op) => {
    llamadas.push({ url, op });
    if (url.endsWith('/admin/oauth/access_token')) {
      assert.match(op.body, /grant_type=client_credentials/);
      return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok123', expires_in: 86399 }) };
    }
    assert.strictEqual(op.headers['X-Shopify-Access-Token'], 'tok123');
    const body = JSON.parse(op.body);
    if (body.query.includes('inventorySetQuantities')) {
      assert.match(body.query, /@idempotent\(key:\$k\)/);
      assert.strictEqual(body.variables.i.quantities[0].changeFromQuantity, null);
      assert.strictEqual(body.variables.i.quantities[0].quantity, 37);
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: { inventorySetQuantities: { userErrors: [] } } }) };
    }
    if (body.query.includes('productVariantsBulkUpdate')) {
      assert.strictEqual(body.variables.v[0].price, '245.00');
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: { productVariantsBulkUpdate: { userErrors: [] } } }) };
    }
    throw new Error('consulta inesperada');
  };
  const sh = SH.crearCliente('cid', 'csec', fakeFetch);
  await sh.fijarPrecio('p', 'v', 245);
  await sh.fijarExistencias([{ inventoryItemId: 'i', cantidad: 37 }], LOC, 'test');
  assert.strictEqual(llamadas.filter(l => l.url.endsWith('access_token')).length, 1);
  assert.ok(llamadas[1].url.includes('/admin/api/2026-07/graphql.json'));
});

test('cliente: userErrors se convierten en error', async () => {
  SH.limpiarCache();
  const fakeFetch = async (url) => url.endsWith('access_token')
    ? { ok: true, status: 200, text: async () => '{"access_token":"t","expires_in":86399}' }
    : { ok: true, status: 200, text: async () => JSON.stringify({ data: { productVariantsBulkUpdate: { userErrors: [{ field: ['price'], message: 'malo' }] } } }) };
  const sh = SH.crearCliente('a', 'b', fakeFetch);
  await assert.rejects(sh.fijarPrecio('p', 'v', 1), /malo/);
});

test('variantePorSku filtra coincidencia exacta y archivados', async () => {
  SH.limpiarCache();
  const fakeFetch = async (url) => url.endsWith('access_token')
    ? { ok: true, status: 200, text: async () => '{"access_token":"t","expires_in":86399}' }
    : { ok: true, status: 200, text: async () => JSON.stringify({ data: { productVariants: { nodes: [
        variante('300323', 80, 1), variante('3003230', 1, 1),
        variante('300323', 5, 1, { product: { id: 'z', title: 'old', status: 'ARCHIVED' } })] } } }) };
  const sh = SH.crearCliente('a', 'b', fakeFetch);
  const r = await sh.variantePorSku('300323');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].price, '80');
});

test('precioMenudeo usa la escala de 1 pieza y si no la ficha', () => {
  const pv = { escalas: [{ desde: 20, hasta: 9999, precio: 63 }, { desde: 1, hasta: 19, precio: 90 }] };
  assert.strictEqual(SH.precioMenudeo({ precio: 0 }, pv), 90);
  assert.strictEqual(SH.precioMenudeo({ precio: 140 }, null), 140);
  assert.strictEqual(SH.precioMenudeo({ precio: 140 }, { escalas: [{ desde: 1, hasta: 9999, precio: 0 }] }), 140);
  assert.strictEqual(SH.precioMenudeo(null, null), 0);
});

test('compararCatalogo toma precio de precios_volumen', () => {
  const f = SH.compararCatalogo([variante('200216', 100, 5)], { '200216': { precio: 0, existencia: 5 } }, LOC, {},
    { '200216': { escalas: [{ desde: 1, hasta: 19, precio: 90 }] } });
  assert.strictEqual(f[0].precioCRM, 90);
  assert.strictEqual(f[0].cambiaPrecio, true);
});
