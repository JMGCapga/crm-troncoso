// Pruebas de punta a punta de las 3 funciones con Firestore y Stripe simulados en memoria.
// La verificación de firmas (Shopify HMAC y Stripe constructEvent) es la real.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const Module = require('module');
const RealStripe = require('stripe');

process.env.STRIPE_SECRET_KEY = 'sk_test_falsa';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_prueba';
process.env.SHOPIFY_WEBHOOK_SECRET = 'secreto_viejo, shpss_prueba';
process.env.GCLOUD_PROJECT = 'demo-troncoso';

// ── Firestore en memoria (lo mínimo que usan las funciones) ──
const datos = new Map();   // 'col/id' → objeto
const SERVER_TS = { __ts: true };
function setPath(obj, ruta, val) {
  const partes = ruta.split('.'); let o = obj;
  for (let i = 0; i < partes.length - 1; i++) { o[partes[i]] = o[partes[i]] || {}; o = o[partes[i]]; }
  o[partes[partes.length - 1]] = val;
}
function getPath(obj, ruta) { return ruta.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function snap(ref) { const d = datos.get(ref.path); return { id: ref.id, ref, exists: !!d, data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined) }; }
function docRef(col, id) {
  const ref = {
    id, path: col + '/' + id,
    get: async () => snap(ref),
    set: async (v, opt) => { datos.set(ref.path, Object.assign(opt && opt.merge ? (datos.get(ref.path) || {}) : {}, JSON.parse(JSON.stringify(v)))); },
    update: async (v) => {
      if (!datos.has(ref.path)) throw new Error('NOT_FOUND ' + ref.path);
      const d = datos.get(ref.path); for (const k of Object.keys(v)) setPath(d, k, JSON.parse(JSON.stringify(v[k])));
    }
  };
  return ref;
}
function colRef(col) {
  return {
    doc: (id) => docRef(col, id),
    where: (campo, op, val) => ({
      limit: () => ({
        get: async () => {
          const docs = [];
          for (const [k] of datos) if (k.startsWith(col + '/')) { const r = docRef(col, k.slice(col.length + 1)); if (getPath(datos.get(k), campo) === val) docs.push(snap(r)); }
          return { empty: !docs.length, docs: docs.slice(0, 1) };
        }
      })
    })
  };
}
const fakeDb = {
  collection: colRef,
  runTransaction: async (fn) => {
    const pend = [];
    const tx = {
      get: (ref) => ref.get(),
      create: (ref, v) => { if (datos.has(ref.path)) throw new Error('ALREADY_EXISTS'); pend.push(() => ref.set(v)); },
      update: (ref, v) => pend.push(() => ref.update(v))
    };
    const r = await fn(tx);
    for (const p of pend) await p();
    return r;
  }
};

// ── Stripe simulado: firmas reales, llamadas a la API falsas ──
const llamadas = { create: [], update: [] };
class FakeStripe {
  constructor() {
    const real = new RealStripe('sk_test_falsa');
    this.webhooks = real.webhooks;
    this.paymentLinks = {
      create: async (p) => { llamadas.create.push(p); const n = llamadas.create.length; return { id: 'plink_' + n, url: 'https://buy.stripe.com/test_' + n }; },
      update: async (id, p) => { llamadas.update.push([id, p]); return { id }; }
    };
    this.checkout = { sessions: { listLineItems: async () => ({ data: [{ description: 'Hecho en Stripe', quantity: 1, amount_total: 99900 }] }) } };
  }
}

const cargaOriginal = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'stripe') return FakeStripe;
  if (req === 'firebase-admin/app') return { initializeApp: () => ({}) };
  if (req === 'firebase-admin/firestore') return { getFirestore: () => fakeDb, FieldValue: { serverTimestamp: () => SERVER_TS } };
  return cargaOriginal.apply(this, arguments);
};
const fns = require('../index.js');
Module._load = cargaOriginal;

function fakeRes() {
  const r = new (require('events').EventEmitter)();
  r.code = 200; r.body = null; r.headers = {};
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; }; r.getHeader = (k) => r.headers[k.toLowerCase()];
  r.end = () => { r.emit('finish'); return r; };
  r.status = (c) => { r.code = c; return r; };
  r.send = (b) => { r.body = b; r.emit('finish'); return r; };
  return r;
}
function fakeReq(cuerpoObj, headers) {
  const raw = Buffer.from(JSON.stringify(cuerpoObj));
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method: 'POST', rawBody: raw, body: cuerpoObj, headers: h, get: (n) => h[n.toLowerCase()] };
}
async function llamar(fn, req) { const res = fakeRes(); await fn(req, res); return res; }

const staff = { auth: { token: { email: 'ivette@troncoso-crm.com', firebase: { sign_in_provider: 'password' } } } };

test.beforeEach(() => {
  datos.clear(); llamadas.create.length = 0; llamadas.update.length = 0;
  datos.set('config_integraciones/general', { tarifaFlete: 250 });
});

// ════ Shopify ════
const orden = {
  id: 777, name: '#1050', email: 'c@d.com', subtotal_price: '2300.00', total_price: '2300.00', currency: 'MXN',
  shipping_address: { first_name: 'Rosa', last_name: 'Gómez', address1: 'Sur 8 #4', city: 'Iztacalco', province: 'CDMX', zip: '08400', phone: '5544332211' },
  shipping_lines: [{ title: 'Envío gratis', price: '0.00' }],
  line_items: [{ sku: '100113', title: 'Cemento', quantity: 10, price: '230.00' }]
};
function firmaShopify(obj, secreto) { return crypto.createHmac('sha256', secreto).update(Buffer.from(JSON.stringify(obj))).digest('base64'); }

test('Shopify: firma válida crea pedido PAGADO_POR_ENVIAR; reintento no duplica', async () => {
  const h = { 'X-Shopify-Topic': 'orders/paid', 'X-Shopify-Hmac-Sha256': firmaShopify(orden, 'shpss_prueba'), 'X-Shopify-Event-Id': 'ev1' };
  const r1 = await llamar(fns.webhookShopify, fakeReq(orden, h));
  assert.strictEqual(r1.code, 200);
  const p = datos.get('pedidos_online/shopify_777');
  assert.ok(p);
  assert.strictEqual(p.status, 'PAGADO_POR_ENVIAR');
  assert.strictEqual(p.total, 2300);
  assert.strictEqual(p.cliente.nombre, 'Rosa Gómez');
  assert.ok(p.timestamp > 0);
  const r2 = await llamar(fns.webhookShopify, fakeReq(orden, Object.assign({}, h, { 'X-Shopify-Event-Id': 'ev2' })));
  assert.strictEqual(r2.code, 200);
  assert.strictEqual(datos.get('webhook_eventos/shopify_ev2').duplicado, true);
  assert.strictEqual([...datos.keys()].filter(k => k.startsWith('pedidos_online/')).length, 1);
});

test('Shopify: firma inválida → 401 y no escribe nada', async () => {
  const r = await llamar(fns.webhookShopify, fakeReq(orden, { 'X-Shopify-Topic': 'orders/paid', 'X-Shopify-Hmac-Sha256': firmaShopify(orden, 'otro') }));
  assert.strictEqual(r.code, 401);
  assert.ok(!datos.has('pedidos_online/shopify_777'));
});

test('Shopify: otros tópicos se ignoran', async () => {
  const r = await llamar(fns.webhookShopify, fakeReq(orden, { 'X-Shopify-Topic': 'orders/create', 'X-Shopify-Hmac-Sha256': firmaShopify(orden, 'shpss_prueba'), 'X-Shopify-Event-Id': 'ev3' }));
  assert.strictEqual(r.code, 200);
  assert.ok(!datos.has('pedidos_online/shopify_777'));
});

// ════ Fase 2: link de pago + webhook de Stripe ════
function sembrarCot(extra) {
  datos.set('cotizaciones/cotA', Object.assign({ folio: 12, cliente: 'Obra Norte', clienteTel: '5512341234', total: 1500, status: 'pendiente',
    productos: [{ clave: '100113', desc: 'CEMENTO', cant: 6, precio: 250, imp: 1500 }] }, extra || {}));
}

test('Link: cotización < $2,000 con envío suma flete y queda LINK_ENVIADO', async () => {
  sembrarCot();
  const r = await fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'envio', cp: '8400' } }, staff));
  assert.strictEqual(r.monto, 1750);
  assert.strictEqual(r.flete, 250);
  assert.strictEqual(r.url, 'https://buy.stripe.com/test_1');
  const p = llamadas.create[0];
  assert.strictEqual(p.line_items.length, 2);
  assert.strictEqual(p.line_items[0].price_data.unit_amount, 150000);
  assert.strictEqual(p.line_items[1].price_data.unit_amount, 25000);
  assert.strictEqual(p.restrictions.completed_sessions.limit, 1);
  assert.strictEqual(p.metadata.cotizacionId, 'cotA');
  assert.ok(p.shipping_address_collection);
  const c = datos.get('cotizaciones/cotA');
  assert.strictEqual(c.pagoOnline.estado, 'LINK_ENVIADO');
  assert.strictEqual(c.cpEntrega, '08400');
  assert.strictEqual(c.status, 'pendiente', 'el status de seguimiento no se toca');
  // mismo monto → reutiliza, no crea otro
  const r2 = await fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'envio', cp: '08400' } }, staff));
  assert.strictEqual(r2.reutilizado, true);
  assert.strictEqual(llamadas.create.length, 1);
  // cambia a recoger → nuevo link sin flete y apaga el anterior
  const r3 = await fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'recoge' } }, staff));
  assert.strictEqual(r3.monto, 1500);
  assert.deepStrictEqual(llamadas.update[0], ['plink_1', { active: false }]);
  assert.strictEqual(llamadas.create[1].shipping_address_collection, undefined);
});

test('Link: CP fuera de zona, sin sesión y cotización inexistente se rechazan', async () => {
  sembrarCot();
  await assert.rejects(fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'envio', cp: '44100' } }, staff)), /fuera de nuestra zona/);
  await assert.rejects(fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'envio' } }, staff)), /código postal/);
  await assert.rejects(fns.crearLinkPagoStripe.run({ data: { cotizacionId: 'cotA' }, auth: { token: { email: 'hacker@gmail.com', firebase: { sign_in_provider: 'password' } } } }), /Solo el personal/);
  await assert.rejects(fns.crearLinkPagoStripe.run({ data: { cotizacionId: 'cotA' }, auth: { token: { email: 'ivette@troncoso-crm.com', firebase: { sign_in_provider: 'anonymous' } } } }), /Solo el personal/);
  await assert.rejects(fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'noexiste', modoEntrega: 'recoge' } }, staff)), /No encontré/);
  assert.strictEqual(llamadas.create.length, 0);
});

test('Link: sin tarifa de flete definida avisa claro', async () => {
  datos.set('config_integraciones/general', {});
  sembrarCot();
  await assert.rejects(fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'envio', cp: '08400' } }, staff)), /tarifa de flete/);
});

function eventoStripe(tipo, session) {
  const evt = { id: 'evt_' + Math.random().toString(36).slice(2), type: tipo, data: { object: session } };
  const raw = JSON.stringify(evt);
  const sig = RealStripe.webhooks.generateTestHeaderString({ payload: raw, secret: 'whsec_prueba' });
  return { evt, req: { method: 'POST', rawBody: Buffer.from(raw), body: evt, get: (n) => (n.toLowerCase() === 'stripe-signature' ? sig : undefined) } };
}

test('Stripe: pago del link → pedido online + cotización PAGADA + link apagado (idempotente)', async () => {
  sembrarCot();
  await fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'envio', cp: '08400' } }, staff));
  const session = { id: 'cs_1', payment_link: 'plink_1', payment_status: 'paid', amount_total: 175000, currency: 'mxn', created: 1765339200,
    customer_details: { name: 'Obra Norte', phone: '+525512341234', email: 'o@n.com' },
    collected_information: { shipping_details: { name: 'Obra Norte', address: { line1: 'Norte 5', city: 'CDMX', state: 'CDMX', postal_code: '08400' } } },
    metadata: {} };   // sin metadata: se encuentra por payment_link
  const { req } = eventoStripe('checkout.session.completed', session);
  const r = await llamar(fns.webhookStripe, req);
  assert.strictEqual(r.code, 200);
  const p = datos.get('pedidos_online/stripe_cs_1');
  assert.strictEqual(p.total, 1750);
  assert.strictEqual(p.flete, 250);
  assert.strictEqual(p.cotizacionId, 'cotA');
  assert.strictEqual(p.folioExterno, 'COT-012');
  const c = datos.get('cotizaciones/cotA');
  assert.strictEqual(c.pagoOnline.estado, 'PAGADA');
  assert.strictEqual(c.pagoOnline.pedidoOnlineId, 'stripe_cs_1');
  assert.deepStrictEqual(llamadas.update.at(-1), ['plink_1', { active: false }]);
  // reintento
  const n = llamadas.update.length;
  await llamar(fns.webhookStripe, eventoStripe('checkout.session.completed', session).req);
  assert.strictEqual(llamadas.update.length, n, 'no vuelve a tocar Stripe');
  // ya pagada → no deja generar otro link
  await assert.rejects(fns.crearLinkPagoStripe.run(Object.assign({ data: { cotizacionId: 'cotA', modoEntrega: 'recoge' } }, staff)), /ya está pagada/);
});

test('Stripe: OXXO pendiente no crea pedido hasta async_payment_succeeded', async () => {
  datos.set('cotizaciones/cotOxxo', { folio: 40, cliente: 'X', total: 999, status: 'pendiente', productos: [{ clave: '100113', desc: 'Hecho en Stripe', cant: 1, precio: 999, imp: 999 }],
    pagoOnline: { estado: 'LINK_ENVIADO', paymentLinkId: 'plink_9', flete: 0, monto: 999 } });
  const session = { id: 'cs_oxxo', payment_link: 'plink_9', payment_status: 'unpaid', amount_total: 99900, currency: 'mxn', created: 1, customer_details: { name: 'X' }, metadata: {} };
  await llamar(fns.webhookStripe, eventoStripe('checkout.session.completed', session).req);
  assert.ok(!datos.has('pedidos_online/stripe_cs_oxxo'));
  await llamar(fns.webhookStripe, eventoStripe('checkout.session.async_payment_succeeded', Object.assign({}, session, { payment_status: 'paid' })).req);
  const p = datos.get('pedidos_online/stripe_cs_oxxo');
  assert.ok(p);
  assert.strictEqual(p.productos[0].desc, 'Hecho en Stripe');
});

test('Stripe: firma inválida → 400', async () => {
  const { req } = eventoStripe('checkout.session.completed', { id: 'cs_x' });
  req.rawBody = Buffer.from(req.rawBody.toString().replace('cs_x', 'cs_y'));
  const r = await llamar(fns.webhookStripe, req);
  assert.strictEqual(r.code, 400);
});

test('Stripe: un cobro que no es link del CRM (p. ej. Shopify) se ignora y no duplica alerta', async () => {
  const session = { id: 'cs_shop', payment_link: null, payment_status: 'paid', amount_total: 50000, currency: 'mxn', created: 1, customer_details: { name: 'Y' }, metadata: {} };
  const r = await llamar(fns.webhookStripe, eventoStripe('checkout.session.completed', session).req);
  assert.strictEqual(r.code, 200);
  assert.ok(!datos.has('pedidos_online/stripe_cs_shop'));
});
