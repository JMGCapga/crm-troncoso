const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const R = require('../lib/reglas');
const { firmaShopifyValida } = require('../lib/firmas');

const cfg = R.mezclarConfig({ tarifaFlete: 250, cpSueltosCubiertos: ['57100'], cpSueltosFuera: ['09700'] });

test('CP: normaliza y clasifica zona de entrega', () => {
  const base = R.mezclarConfig({});
  assert.strictEqual(R.normCP('8000'), '08000');
  assert.strictEqual(R.normCP(' 08400 '), '08400');
  assert.strictEqual(R.normCP('abc'), '');
  // 🟢 cubiertas
  for (const cp of ['08400', '03100', '04000', '06700', '09000', '15900', '11850', '11800']) assert.strictEqual(R.zonaCP(cp, base), 'CUBIERTA', cp);
  // 🟡 revisar (alcaldías parciales)
  for (const cp of ['01200', '11320']) assert.strictEqual(R.zonaCP(cp, base), 'REVISAR', cp);
  for (const [cp, z] of [['02080','CUBIERTA'],['02800','CUBIERTA'],['07970','CUBIERTA'],['07050','CON_FLETE'],['07300','CON_FLETE'],['02750','CON_FLETE'],['02100','FUERA'],['07200','FUERA'],['57460','CUBIERTA'],['57920','CUBIERTA'],['57840','FUERA'],['57000','FUERA'],['09290','CUBIERTA'],['09700','CUBIERTA'],['09640','CUBIERTA'],['13000','FUERA'],['11510','CUBIERTA'],['11520','FUERA'],['14000','CUBIERTA'],['16800','FUERA']]) assert.strictEqual(R.zonaCP(cp, base), z, cp);
  // 🔴 fuera
  for (const cp of ['05000', '10200', '12000', '44100', '54050']) assert.strictEqual(R.zonaCP(cp, base), 'FUERA', cp);
  // rangos en formato Firestore ({ini, fin}) y texto
  const fs = R.mezclarConfig({ cpRangosRevisar: [{ ini: '02000', fin: '02999' }], cpRangosCubiertos: ['08000-08999'] });
  assert.strictEqual(R.zonaCP('02100', fs), 'REVISAR');
  assert.strictEqual(R.zonaCP('08400', fs), 'CUBIERTA');
  assert.strictEqual(R.zonaCP('01200', fs), 'FUERA');
  assert.strictEqual(R.zonaCP('', base), 'SIN_CP');
  // ajustes finos ganan sobre rangos
  assert.strictEqual(R.zonaCP('57100', cfg), 'CUBIERTA');
  assert.strictEqual(R.zonaCP('09700', cfg), 'FUERA');
  // compatibilidad con campos viejos
  assert.strictEqual(R.zonaCP('54050', R.mezclarConfig({ cpSueltosZM: ['54050'] })), 'CUBIERTA');
  assert.strictEqual(R.cpEntregable('57500', base), true);
  assert.strictEqual(R.cpEntregable('02000', base), true);
  assert.strictEqual(R.cpEntregable('05000', base), false);
});

test('Flete: gratis desde $2,000, tarifa fija abajo, recoge sin flete', () => {
  assert.deepStrictEqual(R.calcularCobro(2000, 'envio', cfg).flete, 0);
  assert.strictEqual(R.calcularCobro(2000, 'envio', cfg).envioGratis, true);
  const chico = R.calcularCobro(1500.5, 'envio', cfg);
  assert.strictEqual(chico.flete, 250);
  assert.strictEqual(chico.total, 1750.5);
  assert.strictEqual(chico.faltaParaEnvioGratis, 499.5);
  assert.strictEqual(R.calcularCobro(300, 'recoge', cfg).flete, 0);
  assert.throws(() => R.calcularCobro(300, 'envio', R.mezclarConfig({})), /tarifa de flete/);
  assert.strictEqual(R.calcularCobro(2500, 'envio', R.mezclarConfig({})).flete, 0, 'sin tarifa definida, >=2000 sí pasa');
});

test('Teléfono a 10 dígitos', () => {
  assert.strictEqual(R.tel10('+52 55 1234 5678'), '5512345678');
  assert.strictEqual(R.tel10('5215512345678'), '5512345678');
  assert.strictEqual(R.tel10('55-1234-5678'), '5512345678');
});

test('Shopify orders/paid → pedido online', () => {
  const order = {
    id: 5550001, name: '#1042', email: 'maestro@mail.com', currency: 'MXN',
    subtotal_price: '1850.00', total_price: '2100.00', processed_at: '2026-12-09T22:00:00-06:00', note: 'Tocar timbre',
    shipping_address: { first_name: 'Juan', last_name: 'Pérez', address1: 'Calle 5 #12', address2: 'Int 3', city: 'Iztacalco', province: 'CDMX', zip: '8400', phone: '+52 55 1111 2222' },
    shipping_lines: [{ title: 'Flete local', price: '250.00' }],
    line_items: [
      { sku: '100113', title: 'Cemento Procomisa', variant_title: 'Default Title', quantity: 5, price: '230.00' },
      { sku: 'VAR-1', title: 'Varilla 3/8', variant_title: '12 m', quantity: 10, price: '70.00' }
    ]
  };
  const p = R.pedidoDesdeShopify(order, cfg);
  assert.strictEqual(p.canal, 'shopify');
  assert.strictEqual(p.status, 'PAGADO_POR_ENVIAR');
  assert.strictEqual(p.folioExterno, '#1042');
  assert.strictEqual(p.cliente.nombre, 'Juan Pérez');
  assert.strictEqual(p.cliente.telefono, '5511112222');
  assert.strictEqual(p.direccion.cp, '08400');
  assert.strictEqual(p.cpValido, true);
  assert.strictEqual(p.zona, 'CUBIERTA');
  assert.strictEqual(p.modoEntrega, 'envio');
  assert.strictEqual(p.productos[0].clave, '100113');
  assert.strictEqual(p.productos[0].desc, 'Cemento Procomisa');
  assert.strictEqual(p.productos[1].clave, null);
  assert.strictEqual(p.productos[1].desc, 'Varilla 3/8 12 m');
  assert.strictEqual(p.productos[1].imp, 700);
  assert.strictEqual(p.flete, 250);
  assert.strictEqual(p.total, 2100);

  const recoge = R.pedidoDesdeShopify(Object.assign({}, order, { shipping_address: null, shipping_lines: [{ title: 'Recoger en sucursal', price: '0' }] }), cfg);
  assert.strictEqual(recoge.modoEntrega, 'recoge');
  assert.strictEqual(recoge.cpValido, true);

  const fuera = R.pedidoDesdeShopify(Object.assign({}, order, { shipping_address: Object.assign({}, order.shipping_address, { zip: '44100' }) }), cfg);
  assert.strictEqual(fuera.cpValido, false);
  assert.strictEqual(fuera.zona, 'FUERA');
});

test('Stripe session con cotización → pedido online', () => {
  const cot = { _id: 'cotABC', folio: 7, cliente: 'Obra Sur', clienteTel: '5599998888', modoEntrega: 'envio', cpEntrega: '08400',
    productos: [{ clave: '100113', desc: 'CEMENTO', cant: 5, precio: 230, imp: 1150 }], total: 1150,
    pagoOnline: { flete: 250, monto: 1400 } };
  const session = { id: 'cs_test_1', payment_link: 'plink_1', amount_total: 140000, currency: 'mxn', created: 1765339200, payment_status: 'paid',
    customer_details: { name: 'Obra Sur', email: 'a@b.com', phone: '+525599998888' },
    collected_information: { shipping_details: { name: 'Obra Sur', address: { line1: 'Av. Uno 10', city: 'CDMX', state: 'CDMX', postal_code: '08400' } } },
    metadata: { cotizacionId: 'cotABC' } };
  const p = R.pedidoDesdeStripe(session, cot, null, cfg);
  assert.strictEqual(p.canal, 'stripe_link');
  assert.strictEqual(p.folioExterno, 'COT-007');
  assert.strictEqual(p.total, 1400);
  assert.strictEqual(p.flete, 250);
  assert.strictEqual(p.subtotal, 1150);
  assert.strictEqual(p.cotizacionId, 'cotABC');
  assert.strictEqual(p.direccion.calle, 'Av. Uno 10');
  assert.strictEqual(p.cpValido, true);
  assert.strictEqual(p.productos[0].clave, '100113');
});

test('Stripe session sin cotización (link hecho a mano en Stripe)', () => {
  const session = { id: 'cs_test_2', payment_link: 'plink_x', amount_total: 50000, currency: 'mxn', created: 1765339200, customer_details: { name: 'Ana', phone: '5512345678' } };
  const p = R.pedidoDesdeStripe(session, null, [{ description: 'Arena 10 bultos', quantity: 1, amount_total: 50000 }], cfg);
  assert.strictEqual(p.modoEntrega, 'recoge');
  assert.strictEqual(p.productos[0].desc, 'Arena 10 bultos');
  assert.strictEqual(p.total, 500);
  assert.strictEqual(p.cotizacionId, null);
});

test('Firma de Shopify', () => {
  const body = Buffer.from('{"id":1}');
  const secreto = 'shpss_secreto';
  const buena = crypto.createHmac('sha256', secreto).update(body).digest('base64');
  assert.strictEqual(firmaShopifyValida(body, buena, secreto), true);
  assert.strictEqual(firmaShopifyValida(body, buena, 'otro'), false);
  assert.strictEqual(firmaShopifyValida(Buffer.from('{"id":2}'), buena, secreto), false);
  assert.strictEqual(firmaShopifyValida(body, '', secreto), false);
  assert.strictEqual(firmaShopifyValida(body, 'xx', secreto), false);
});

test('Staff igual que firestore.rules', () => {
  const fs = require('fs');
  const reglas = fs.readFileSync(__dirname + '/../../seguridad/firestore.rules', 'utf8');
  const bloque = reglas.slice(reglas.indexOf('function esStaff'), reglas.indexOf('// ── Solo Director'));
  const correos = [...bloque.matchAll(/'([a-z]+@troncoso-crm\.com)'/g)].map(m => m[1]).sort();
  assert.deepStrictEqual(correos, R.STAFF.slice().sort());
});

test('zona CON_FLETE: se entrega pero siempre paga flete', () => {
  const cfg = R.mezclarConfig({ tarifaFlete: 500, cpRangosConFlete: [{ ini: '07300', fin: '07399' }], cpSueltosConFlete: ['06200'] });
  assert.strictEqual(R.zonaCP('07320', cfg), 'CON_FLETE');
  assert.strictEqual(R.zonaCP('06200', cfg), 'CON_FLETE');   // suelto gana sobre rango cubierto 06xxx
  assert.strictEqual(R.zonaCP('06300', cfg), 'CUBIERTA');
  assert.ok(R.cpEntregable('07320', cfg));
  const c = R.calcularCobro(3000, 'envio', cfg, 'CON_FLETE');
  assert.strictEqual(c.flete, 500);
  assert.strictEqual(c.total, 3500);
  assert.strictEqual(c.envioGratis, false);
  assert.strictEqual(c.faltaParaEnvioGratis, 0);
  assert.strictEqual(R.calcularCobro(3000, 'recoge', cfg, 'CON_FLETE').flete, 0);
  assert.strictEqual(R.calcularCobro(3000, 'envio', cfg, 'CUBIERTA').flete, 0);
});
