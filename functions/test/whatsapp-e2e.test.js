// Línea B de punta a punta con Firestore, WhatsApp, Claude y Stripe simulados.
// Firmas reales (Meta HMAC y Stripe). Conversaciones guionadas como las daría Claude.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const Module = require('module');
const RealStripe = require('stripe');

process.env.STRIPE_SECRET_KEY = 'sk_test_falsa';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_prueba';
process.env.SHOPIFY_WEBHOOK_SECRET = 'x';
process.env.WHATSAPP_TOKEN = 'wa_tok';
process.env.WHATSAPP_APP_SECRET = 'app_sec';
process.env.WHATSAPP_VERIFY_TOKEN = 'verif_123';
process.env.ANTHROPIC_API_KEY = 'sk-ant-falsa';
process.env.OPENAI_API_KEY = 'sk-openai-falsa';
process.env.WA_ESPERA_MS = '0';
process.env.GCLOUD_PROJECT = 'demo-troncoso';

// ── Firestore en memoria con subcolecciones, consultas e incrementos ──
const datos = new Map();
const INC = Symbol('inc');
const clonar = (v) => JSON.parse(JSON.stringify(v));
function aplicar(destino, k, v) {
  const partes = k.split('.'); let o = destino;
  for (let i = 0; i < partes.length - 1; i++) { o[partes[i]] = o[partes[i]] || {}; o = o[partes[i]]; }
  const ult = partes[partes.length - 1];
  if (v && v[INC] !== undefined) o[ult] = (Number(o[ult]) || 0) + v[INC];
  else if (v && v.__ts) o[ult] = Date.now();
  else o[ult] = v === undefined ? null : clonar(v);
}
function snapDe(ref) { const d = datos.get(ref.path); return { id: ref.id, ref, exists: !!d, data: () => (d ? clonar(d) : undefined) }; }
function docRef(path) {
  const id = path.split('/').pop();
  const ref = {
    id, path,
    get: async () => snapDe(ref),
    set: async (v, opt) => {
      const base = opt && opt.merge ? (datos.get(path) || {}) : {};
      for (const k of Object.keys(v)) {
        if (opt && opt.merge && v[k] && typeof v[k] === 'object' && !Array.isArray(v[k]) && v[k][INC] === undefined && !v[k].__ts) {
          base[k] = Object.assign(base[k] || {}, clonar(v[k]));
        } else aplicar(base, k, v[k]);
      }
      datos.set(path, base);
    },
    update: async (v) => {
      if (!datos.has(path)) throw new Error('NOT_FOUND ' + path);
      const d = datos.get(path); for (const k of Object.keys(v)) aplicar(d, k, v[k]);
    },
    collection: (sub) => colRef(path + '/' + sub)
  };
  return ref;
}
function colRef(path) {
  const q = { filtros: [], orden: null, lim: null, ultimos: null };
  const api = {
    doc: (id) => docRef(path + '/' + (id || ('auto' + Math.random().toString(36).slice(2, 10)))),
    add: async (v) => { const r = api.doc(); await r.set(v); return r; },
    where: (c, op, val) => { q.filtros.push([c, op, val]); return api; },
    orderBy: (c, dir) => { q.orden = [c, dir || 'asc']; return api; },
    limit: (n) => { q.lim = n; return api; },
    limitToLast: (n) => { q.ultimos = n; return api; },
    get: async () => {
      let docs = [];
      for (const [k, v] of datos) {
        if (!k.startsWith(path + '/')) continue;
        if (k.slice(path.length + 1).includes('/')) continue;
        const ok = q.filtros.every(([c, op, val]) => {
          const x = c.split('.').reduce((o, p) => (o == null ? undefined : o[p]), v);
          return op === '==' ? x === val : op === '>=' ? x >= val : true;
        });
        if (ok) docs.push(snapDe(docRef(k)));
      }
      if (q.orden) {
        const [c, dir] = q.orden;
        docs.sort((a, b) => (a.data()[c] > b.data()[c] ? 1 : -1) * (dir === 'desc' ? -1 : 1));
      }
      if (q.ultimos) docs = docs.slice(-q.ultimos);
      if (q.lim) docs = docs.slice(0, q.lim);
      return { empty: !docs.length, docs, forEach: (f) => docs.forEach(f) };
    }
  };
  return api;
}
const fakeDb = {
  collection: (c) => colRef(c),
  runTransaction: async (fn) => {
    const pend = [];
    const tx = {
      get: (ref) => ref.get(),
      create: (ref, v) => { if (datos.has(ref.path)) throw new Error('ALREADY_EXISTS'); pend.push(() => ref.set(v)); },
      set: (ref, v, o) => pend.push(() => ref.set(v, o)),
      update: (ref, v) => pend.push(() => ref.update(v))
    };
    const r = await fn(tx);
    for (const p of pend) await p();
    return r;
  }
};
const FieldValue = { serverTimestamp: () => ({ __ts: true }), increment: (n) => ({ [INC]: n }) };

// ── Stripe simulado ──
const stripeLlamadas = { create: [], update: [] };
class FakeStripe {
  constructor() {
    const real = new RealStripe('sk_test_falsa');
    this.webhooks = real.webhooks;
    this.paymentLinks = {
      create: async (p) => { stripeLlamadas.create.push(p); const n = stripeLlamadas.create.length; return { id: 'plink_' + n, url: 'https://buy.stripe.com/test_' + n }; },
      update: async (id, p) => { stripeLlamadas.update.push([id, p]); return { id }; }
    };
    this.checkout = { sessions: { listLineItems: async () => ({ data: [] }) } };
  }
}

// ── fetch simulado: WhatsApp Graph, Claude y Whisper ──
const enviadosWA = [];
let guionClaude = [];
const pedidosClaude = [];
let whisperLlamado = 0;
global.fetch = async (url, op) => {
  const u = String(url);
  const resp = (obj, status) => ({ ok: (status || 200) < 400, status: status || 200, text: async () => JSON.stringify(obj), arrayBuffer: async () => new ArrayBuffer(8) });
  if (u.includes('graph.facebook.com') && u.endsWith('/messages')) {
    const b = JSON.parse(op.body);
    if (b.status === 'read') return resp({ success: true });
    enviadosWA.push(b);
    return resp({ messages: [{ id: 'wamid.out' + enviadosWA.length }] });
  }
  if (u.includes('graph.facebook.com')) return resp({ url: 'https://lookaside.fbsbx.com/media/x', mime_type: u.includes('audio') ? 'audio/ogg' : 'image/jpeg' });
  if (u.includes('lookaside')) return resp({});
  if (u.includes('api.openai.com')) { whisperLlamado++; return resp({ text: 'quiero cinco bultos de cemento tolteca' }); }
  if (u.includes('api.anthropic.com')) {
    pedidosClaude.push(JSON.parse(op.body));
    const sig = guionClaude.shift();
    if (!sig) throw new Error('Claude llamado de más');
    return resp(sig);
  }
  throw new Error('fetch inesperado ' + u);
};

const cargaOriginal = Module._load;
Module._load = function (req) {
  if (req === 'stripe') return FakeStripe;
  if (req === 'firebase-admin/app') return { initializeApp: () => ({}) };
  if (req === 'firebase-admin/firestore') return { getFirestore: () => fakeDb, FieldValue };
  return cargaOriginal.apply(this, arguments);
};
const fns = require('../index.js');
Module._load = cargaOriginal;

// ── utilidades ──
function fakeRes() {
  const r = new (require('events').EventEmitter)();
  r.code = 200; r.body = null; r.headers = {};
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; }; r.getHeader = (k) => r.headers[k.toLowerCase()];
  r.end = () => { r.emit('finish'); return r; };
  r.status = (c) => { r.code = c; return r; };
  r.send = (b) => { r.body = b; r.emit('finish'); return r; };
  return r;
}
const TEL = '5215511112222';
let seq = 0;
function cuerpoWA(mensaje) {
  seq++;
  return { entry: [{ changes: [{ value: {
    metadata: { phone_number_id: 'PNID' }, contacts: [{ wa_id: TEL, profile: { name: 'Maestro Juan' } }],
    messages: [Object.assign({ id: 'wamid.in' + seq, from: TEL, timestamp: String(Math.floor(Date.now() / 1000) + seq) }, mensaje)]
  } }] }] };
}
async function llegaMensaje(mensaje, firma) {
  const body = cuerpoWA(mensaje);
  const raw = Buffer.from(JSON.stringify(body));
  const h = { 'x-hub-signature-256': firma || ('sha256=' + crypto.createHmac('sha256', 'app_sec').update(raw).digest('hex')) };
  const res = fakeRes();
  await fns.webhookWhatsApp({ method: 'POST', rawBody: raw, body, headers: h, get: (n) => h[n.toLowerCase()], query: {} }, res);
  const id = body.entry[0].changes[0].value.messages[0].id;
  return { res, id };
}
async function disparaAgente(id) {
  const snap = await docRef('wa_conversaciones/' + TEL + '/mensajes/' + id).get();
  await fns.waAlMensajeCliente.run({ params: { tel: TEL, id }, data: snap });
}
const texto = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }], usage: {} });
const herramienta = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_' + name + Math.random(), name, input }] });

test.beforeEach(() => {
  datos.clear(); enviadosWA.length = 0; guionClaude = []; pedidosClaude.length = 0; whisperLlamado = 0;
  stripeLlamadas.create.length = 0; stripeLlamadas.update.length = 0;
  datos.set('config_integraciones/general', { tarifaFlete: 500, umbralEnvioGratis: 2000, whatsapp: { phoneNumberId: 'PNID', agenteActivo: true } });
  datos.set('productos/100111', { descripcion: 'Tolteca, Cemento Gris 25 Kg', precio: 0, activo: true });
  datos.set('precios_volumen/100111', { escalas: [{ desde: 1, hasta: 19, precio: 245 }, { desde: 20, hasta: 9999, precio: 235 }] });
  datos.set('productos/300300', { descripcion: 'Alambre recocido KG', precio: 40, activo: true });
  datos.set('cotizaciones/vieja', { folio: 640, total: 1, status: 'cerrado', productos: [] });
});

test('webhook: verificación GET, firma inválida 401, mensaje duplicado no se repite', async () => {
  const resG = fakeRes();
  await fns.webhookWhatsApp({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'verif_123', 'hub.challenge': 'abc' }, get: () => undefined }, resG);
  assert.strictEqual(resG.body, 'abc');
  const resMal = fakeRes();
  await fns.webhookWhatsApp({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'otro' }, get: () => undefined }, resMal);
  assert.strictEqual(resMal.code, 403);

  const { res } = await llegaMensaje({ type: 'text', text: { body: 'hola' } }, 'sha256=malo');
  assert.strictEqual(res.code, 401);
  assert.ok(!datos.has('wa_conversaciones/' + TEL));

  const body = cuerpoWA({ type: 'text', text: { body: 'hola' } });
  const raw = Buffer.from(JSON.stringify(body));
  const h = { 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', 'app_sec').update(raw).digest('hex') };
  const req = { method: 'POST', rawBody: raw, body, headers: h, get: (n) => h[n.toLowerCase()], query: {} };
  await fns.webhookWhatsApp(req, fakeRes());
  await fns.webhookWhatsApp(req, fakeRes());   // Meta reintenta
  const conv = datos.get('wa_conversaciones/' + TEL);
  assert.strictEqual(conv.noLeidos, 1);
  assert.strictEqual(conv.estado, 'AGENTE');
  assert.strictEqual(conv.nombreWA, 'Maestro Juan');
});

test('conversación: valida CP, cotiza, genera link de Stripe con cotización en el CRM, y al pagar confirma por WhatsApp', async () => {
  // 1) El maestro pide cemento
  let m = await llegaMensaje({ type: 'text', text: { body: 'Buenas, ocupo 5 bultos de cemento tolteca, CP 08400' } });
  guionClaude = [
    herramienta('validar_cp', { cp: '08400' }),
    herramienta('cotizar', { items: [{ clave: '100111', cantidad: 5 }], cp: '08400' }),
    texto('Van $1,225 por 5 bultos. Te faltan $775 para el envío gratis: con 20 kg de alambre recocido llegas casi. También puedes recoger sin costo o pagar $500 de flete.')
  ];
  await disparaAgente(m.id);
  assert.strictEqual(enviadosWA.length, 1);
  assert.match(enviadosWA[0].text.body, /\$775/);
  assert.strictEqual(enviadosWA[0].to, '525511112222');   // sin el 1 de México
  let conv = datos.get('wa_conversaciones/' + TEL);
  assert.strictEqual(conv.zona, 'CUBIERTA');
  assert.strictEqual(conv.cp, '08400');
  // el resultado de cotizar que vio Claude trae las 3 opciones y sugerencias
  const resultadoCotizar = JSON.parse(pedidosClaude[2].messages.at(-1).content[0].content);
  assert.strictEqual(resultadoCotizar.faltaParaEnvioGratis, 775);
  assert.ok(resultadoCotizar.sugerencias.some(s => s.clave === '300300'));
  // el prompt va cacheado y con el catálogo
  assert.match(pedidosClaude[0].system[0].text, /100111 \| Tolteca, Cemento Gris 25 Kg \| \$245/);

  // 2) Decide recoger: se genera link
  m = await llegaMensaje({ type: 'text', text: { body: 'Va, paso a recoger. Soy Juan Pérez' } });
  guionClaude = [
    herramienta('generar_link_pago', { items: [{ clave: '100111', cantidad: 5 }], modo: 'recoge', nombre: 'Juan Pérez' }),
    texto('Listo Juan, aquí tu link: https://buy.stripe.com/test_1')
  ];
  await disparaAgente(m.id);
  const cot = [...datos.entries()].find(([k, v]) => k.startsWith('cotizaciones/') && v.origenWA);
  assert.ok(cot, 'creó la cotización en el CRM');
  const [cotPath, cotData] = cot;
  assert.strictEqual(cotData.folio, 641);
  assert.strictEqual(cotData.total, 1225);
  assert.strictEqual(cotData.cliente, 'Juan Pérez');
  assert.strictEqual(cotData.clienteTel, '5511112222');
  assert.strictEqual(cotData.pagoOnline.estado, 'LINK_ENVIADO');
  assert.strictEqual(cotData.pagoOnline.flete, 0);
  assert.strictEqual(stripeLlamadas.create.length, 1);
  conv = datos.get('wa_conversaciones/' + TEL);
  assert.strictEqual(conv.estado, 'LINK_ENVIADO');
  assert.strictEqual(conv.folio, 'COT-641');

  // 3) Paga: webhook de Stripe → pedido online + conversación VENTA_PAGADA + confirmación al cliente
  const session = { id: 'cs_wa', payment_link: 'plink_1', payment_status: 'paid', amount_total: 122500, currency: 'mxn', created: 1, customer_details: { name: 'Juan' }, metadata: { cotizacionId: cotPath.split('/')[1] } };
  const evt = { id: 'evt_wa', type: 'checkout.session.completed', data: { object: session } };
  const raw = JSON.stringify(evt);
  const sig = RealStripe.webhooks.generateTestHeaderString({ payload: raw, secret: 'whsec_prueba' });
  const res = fakeRes();
  await fns.webhookStripe({ method: 'POST', rawBody: Buffer.from(raw), body: evt, get: (n) => (n.toLowerCase() === 'stripe-signature' ? sig : undefined) }, res);
  assert.strictEqual(res.code, 200);
  assert.ok(datos.has('pedidos_online/stripe_cs_wa'));
  conv = datos.get('wa_conversaciones/' + TEL);
  assert.strictEqual(conv.estado, 'VENTA_PAGADA');
  assert.match(enviadosWA.at(-1).text.body, /Pago recibido.*COT-641.*recoger/);
});

test('zona REVISAR: no deja generar link con envío; el agente recibe el error', async () => {
  const m = await llegaMensaje({ type: 'text', text: { body: 'mándamelo al 07100' } });
  guionClaude = [
    herramienta('generar_link_pago', { items: [{ clave: '100111', cantidad: 10 }], modo: 'envio', cp: '07100', nombre: 'X' }),
    texto('Esa zona la confirma mostrador.')
  ];
  await disparaAgente(m.id);
  const res = JSON.parse(pedidosClaude[1].messages.at(-1).content[0].content);
  assert.match(res.error, /Zona por confirmar/);
  assert.strictEqual(stripeLlamadas.create.length, 0);
});

test('escalado: pide descuento por tonelada → NECESITA_A_IVETTE, agente en pausa, sí se despide', async () => {
  let m = await llegaMensaje({ type: 'text', text: { body: '¿Cuánto me dejas el camión completo de cemento?' } });
  guionClaude = [
    herramienta('escalar_a_ivette', { motivo: 'Descuento por camión completo', resumen: 'Camión de cemento Tolteca, CP pendiente' }),
    texto('Eso te lo cotiza mostrador con precio especial a primera hora 🙌')
  ];
  await disparaAgente(m.id);
  const conv = datos.get('wa_conversaciones/' + TEL);
  assert.strictEqual(conv.estado, 'NECESITA_A_IVETTE');
  assert.strictEqual(conv.agenteActivo, false);
  assert.match(conv.escalado.motivo, /camión completo/);
  assert.strictEqual(enviadosWA.length, 1);
  // siguiente mensaje: el agente ya no contesta
  m = await llegaMensaje({ type: 'text', text: { body: '¿sigues ahí?' } });
  await disparaAgente(m.id);
  assert.strictEqual(enviadosWA.length, 1);
  assert.strictEqual(pedidosClaude.length, 2);
});

test('ráfaga: solo el último mensaje dispara la respuesta; nota de voz se transcribe una vez', async () => {
  const a = await llegaMensaje({ type: 'text', text: { body: 'hola' } });
  const b = await llegaMensaje({ type: 'audio', audio: { id: 'media_audio', mime_type: 'audio/ogg' } });
  guionClaude = [texto('¡Claro! 5 bultos de Tolteca, ¿a qué CP?')];
  await disparaAgente(a.id);   // ya no es el último → no hace nada
  assert.strictEqual(pedidosClaude.length, 0);
  await disparaAgente(b.id);
  assert.strictEqual(whisperLlamado, 1);
  assert.strictEqual(pedidosClaude.length, 1);
  const ultimo = pedidosClaude[0].messages.at(-1).content.map(c => c.text).join(' ');
  assert.match(ultimo, /Nota de voz transcrita\] quiero cinco bultos/);
  assert.strictEqual(datos.get('wa_conversaciones/' + TEL + '/mensajes/' + b.id).transcripcion, 'quiero cinco bultos de cemento tolteca');
});

test('foto de lista: se descarga y va a Claude como imagen', async () => {
  const m = await llegaMensaje({ type: 'image', image: { id: 'media_img', mime_type: 'image/jpeg', caption: 'esta es mi lista' } });
  guionClaude = [texto('Leí tu lista: 10 bultos de cemento y 5 kg de alambre. ¿Correcto?')];
  await disparaAgente(m.id);
  const partes = pedidosClaude[0].messages.at(-1).content;
  assert.strictEqual(partes[0].type, 'image');
  assert.strictEqual(partes[1].text, 'esta es mi lista');
});

test('agente apagado globalmente o pausado → no llama a Claude', async () => {
  datos.get('config_integraciones/general').whatsapp.agenteActivo = false;
  const m = await llegaMensaje({ type: 'text', text: { body: 'hola' } });
  await disparaAgente(m.id);
  assert.strictEqual(pedidosClaude.length, 0);
  assert.strictEqual(enviadosWA.length, 0);
});

test('mensaje manual desde la bandeja: pausa al agente; con ventana vencida lo rechaza', async () => {
  await llegaMensaje({ type: 'text', text: { body: 'hola' } });
  const ivette = { auth: { token: { email: 'ivette@troncoso-crm.com', firebase: { sign_in_provider: 'password' } } } };
  await fns.enviarMensajeWhatsApp.run(Object.assign({ data: { telefono: TEL, texto: 'Hola, soy Ivette', autorNombre: 'Ivette' } }, ivette));
  const conv = datos.get('wa_conversaciones/' + TEL);
  assert.strictEqual(conv.agenteActivo, false);
  assert.strictEqual(conv.estado, 'PAUSADO');
  assert.strictEqual(enviadosWA.at(-1).text.body, 'Hola, soy Ivette');
  // sin sesión válida
  await assert.rejects(fns.enviarMensajeWhatsApp.run({ data: { telefono: TEL, texto: 'x' }, auth: { token: { email: 'x@y.com', firebase: { sign_in_provider: 'password' } } } }), /Solo el personal/);
  // ventana vencida
  datos.get('wa_conversaciones/' + TEL).ultimoMensajeCliente = Date.now() - 25 * 3600 * 1000;
  await assert.rejects(fns.enviarMensajeWhatsApp.run(Object.assign({ data: { telefono: TEL, texto: 'x' } }, ivette)), /24 h/);
});
