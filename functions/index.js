// ════ CLOUD FUNCTIONS — Integraciones del CRM Materiales Troncoso ════
// Fase 1: webhookShopify (orders/paid) y webhookStripe (checkout.session.*) → pedidos_online
// Fase 2: crearLinkPagoStripe (lo llama el CRM) → Payment Link de un solo uso por cotización
//
// Las llaves NUNCA van en index.html (el repo es público): viven en Secret Manager.
//   firebase functions:secrets:set STRIPE_SECRET_KEY
//   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
//   firebase functions:secrets:set SHOPIFY_WEBHOOK_SECRET

const { onRequest, onCall, HttpsError } = require('firebase-functions/https');
const { defineSecret } = require('firebase-functions/params');
const { setGlobalOptions, logger } = require('firebase-functions');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const Stripe = require('stripe');
const R = require('./lib/reglas');
const { firmaShopifyValida } = require('./lib/firmas');

initializeApp();
const db = getFirestore();
setGlobalOptions({ region: 'us-central1', maxInstances: 5 });

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');
const SHOPIFY_WEBHOOK_SECRET = defineSecret('SHOPIFY_WEBHOOK_SECRET');

async function leerConfig() {
  const snap = await db.collection('config_integraciones').doc('general').get();
  return R.mezclarConfig(snap.exists ? snap.data() : null);
}

// Bitácora de cada webhook (para depurar reintentos). Nunca rompe el flujo.
async function registrarEvento(id, datos) {
  try {
    await db.collection('webhook_eventos').doc(String(id).slice(0, 140)).set(
      Object.assign({ recibido: FieldValue.serverTimestamp() }, datos), { merge: true });
  } catch (e) { logger.warn('No se pudo registrar el evento', id, e.message); }
}

// Crea el pedido online solo si no existe (Shopify y Stripe reintentan los webhooks)
async function crearPedidoOnline(docId, pedido, extraTx) {
  const ref = db.collection('pedidos_online').doc(docId);
  return db.runTransaction(async function (tx) {
    const ya = await tx.get(ref);
    if (ya.exists) return false;
    tx.create(ref, Object.assign({}, pedido, {
      timestamp: Date.now(),
      creadoEn: FieldValue.serverTimestamp()
    }));
    if (extraTx) extraTx(tx);
    return true;
  });
}

// ════════════════════════════════════════════════════════════
// FASE 1 — Shopify orders/paid
// ════════════════════════════════════════════════════════════
exports.webhookShopify = onRequest({ secrets: [SHOPIFY_WEBHOOK_SECRET], cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('Solo POST'); return; }
  const secretos = String(SHOPIFY_WEBHOOK_SECRET.value() || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  const hmac = req.get('X-Shopify-Hmac-Sha256');
  const valida = secretos.some(function (s) { return firmaShopifyValida(req.rawBody, hmac, s); });
  if (!valida) { logger.warn('Shopify: firma inválida'); res.status(401).send('Firma inválida'); return; }

  const topic = req.get('X-Shopify-Topic') || '';
  const eventoId = 'shopify_' + (req.get('X-Shopify-Event-Id') || req.get('X-Shopify-Webhook-Id') || Date.now());
  const order = req.body || {};

  if (topic !== 'orders/paid') {
    await registrarEvento(eventoId, { fuente: 'shopify', tipo: topic, procesado: false, nota: 'tópico ignorado' });
    res.status(200).send('ok'); return;
  }
  try {
    const cfg = await leerConfig();
    const pedido = R.pedidoDesdeShopify(order, cfg);
    const nuevo = await crearPedidoOnline('shopify_' + order.id, pedido);
    await registrarEvento(eventoId, { fuente: 'shopify', tipo: topic, externalId: String(order.id), folio: pedido.folioExterno, procesado: true, duplicado: !nuevo });
    logger.info('Shopify pedido', pedido.folioExterno, nuevo ? 'creado' : 'ya existía');
    res.status(200).send('ok');
  } catch (e) {
    logger.error('Shopify: error procesando', e);
    await registrarEvento(eventoId, { fuente: 'shopify', tipo: topic, procesado: false, error: String(e.message || e) });
    res.status(500).send('error');   // Shopify reintenta
  }
});

// ════════════════════════════════════════════════════════════
// FASE 1 + 2 — Stripe checkout.session.*
// ════════════════════════════════════════════════════════════
async function buscarCotizacionDeSesion(session) {
  const meta = session.metadata || {};
  if (meta.cotizacionId) {
    const d = await db.collection('cotizaciones').doc(meta.cotizacionId).get();
    if (d.exists) return d;
  }
  if (session.payment_link) {
    const linkId = typeof session.payment_link === 'string' ? session.payment_link : session.payment_link.id;
    const q = await db.collection('cotizaciones').where('pagoOnline.paymentLinkId', '==', linkId).limit(1).get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}

async function procesarSesionPagada(stripe, session) {
  const cfg = await leerConfig();
  const cotDoc = await buscarCotizacionDeSesion(session);
  let cot = null, lineItems = null;
  if (cotDoc) cot = Object.assign({ _id: cotDoc.id }, cotDoc.data());
  else lineItems = (await stripe.checkout.sessions.listLineItems(session.id, { limit: 100 })).data;

  const pedido = R.pedidoDesdeStripe(session, cot, lineItems, cfg);
  const nuevo = await crearPedidoOnline('stripe_' + session.id, pedido, cotDoc ? function (tx) {
    tx.update(cotDoc.ref, {
      'pagoOnline.estado': 'PAGADA',
      'pagoOnline.pagadaEn': Date.now(),
      'pagoOnline.sessionId': session.id,
      'pagoOnline.montoCobrado': pedido.total,
      'pagoOnline.pedidoOnlineId': 'stripe_' + session.id
    });
  } : null);

  // El link ya se usó: se apaga para que nadie más pague (además del límite de 1 sesión)
  if (nuevo && session.payment_link) {
    const linkId = typeof session.payment_link === 'string' ? session.payment_link : session.payment_link.id;
    try { await stripe.paymentLinks.update(linkId, { active: false }); }
    catch (e) { logger.warn('No se pudo desactivar el link', linkId, e.message); }
  }
  return { nuevo: nuevo, pedido: pedido };
}

exports.webhookStripe = onRequest({ secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET], cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('Solo POST'); return; }
  const stripe = new Stripe(STRIPE_SECRET_KEY.value());
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, req.get('Stripe-Signature'), STRIPE_WEBHOOK_SECRET.value());
  } catch (e) {
    logger.warn('Stripe: firma inválida', e.message);
    res.status(400).send('Firma inválida'); return;
  }

  const session = event.data && event.data.object;
  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      // Con OXXO, "completed" llega con payment_status 'unpaid': se espera a async_payment_succeeded
      if (session.payment_status !== 'paid') {
        await registrarEvento('stripe_' + event.id, { fuente: 'stripe', tipo: event.type, externalId: session.id, procesado: false, nota: 'esperando pago (' + session.payment_status + ')' });
        res.status(200).send('ok'); return;
      }
      const r = await procesarSesionPagada(stripe, session);
      await registrarEvento('stripe_' + event.id, { fuente: 'stripe', tipo: event.type, externalId: session.id, folio: r.pedido.folioExterno, procesado: true, duplicado: !r.nuevo });
    } else if (event.type === 'checkout.session.async_payment_failed') {
      const cotDoc = await buscarCotizacionDeSesion(session);
      if (cotDoc) await cotDoc.ref.update({ 'pagoOnline.estado': 'PAGO_FALLIDO', 'pagoOnline.falloEn': Date.now() });
      await registrarEvento('stripe_' + event.id, { fuente: 'stripe', tipo: event.type, externalId: session.id, procesado: true });
    } else {
      await registrarEvento('stripe_' + event.id, { fuente: 'stripe', tipo: event.type, procesado: false, nota: 'tipo ignorado' });
    }
    res.status(200).send('ok');
  } catch (e) {
    logger.error('Stripe: error procesando', event.type, e);
    await registrarEvento('stripe_' + event.id, { fuente: 'stripe', tipo: event.type, procesado: false, error: String(e.message || e) });
    res.status(500).send('error');   // Stripe reintenta
  }
});

// ════════════════════════════════════════════════════════════
// FASE 2 — Crear Link de Pago desde una cotización del CRM
// data: { cotizacionId, modoEntrega: 'envio'|'recoge', cp }
// ════════════════════════════════════════════════════════════
exports.crearLinkPagoStripe = onCall({ secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const tok = (request.auth && request.auth.token) || {};
  const proveedor = tok.firebase && tok.firebase.sign_in_provider;
  if (proveedor !== 'password' || R.STAFF.indexOf(tok.email) === -1) {
    throw new HttpsError('permission-denied', 'Solo el personal del CRM puede generar links de pago');
  }
  const data = request.data || {};
  const cotizacionId = String(data.cotizacionId || '');
  const modo = data.modoEntrega === 'recoge' ? 'recoge' : 'envio';
  if (!cotizacionId) throw new HttpsError('invalid-argument', 'Falta la cotización');

  const ref = db.collection('cotizaciones').doc(cotizacionId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'No encontré la cotización');
  const cot = snap.data();
  const prev = cot.pagoOnline || {};
  if (prev.estado === 'PAGADA') throw new HttpsError('failed-precondition', 'Esta cotización ya está pagada');
  if (cot.status === 'cerrado' || cot.status === 'perdido') throw new HttpsError('failed-precondition', 'La cotización está ' + cot.status);
  if (!(cot.total > 0)) throw new HttpsError('failed-precondition', 'La cotización no tiene total');

  const cfg = await leerConfig();
  const cp = R.normCP(data.cp || cot.cpEntrega || '');
  const zona = modo === 'envio' ? R.zonaCP(cp, cfg) : 'RECOGE';
  if (modo === 'envio') {
    if (!cp) throw new HttpsError('invalid-argument', 'Captura el código postal de entrega');
    if (!R.cpEntregable(cp, cfg)) throw new HttpsError('failed-precondition', 'El CP ' + cp + ' está fuera de nuestra zona de entrega. Ofrécele recoger en sucursal.');
  }

  let cobro;
  try { cobro = R.calcularCobro(cot.total, modo, cfg); }
  catch (e) {
    if (e.code === 'SIN_TARIFA_FLETE') throw new HttpsError('failed-precondition', 'Gerencia aún no define la tarifa de flete. Mientras, usa "Recoge en sucursal" o sube el pedido a $' + cfg.umbralEnvioGratis);
    throw e;
  }

  const stripe = new Stripe(STRIPE_SECRET_KEY.value());

  // Si ya hay un link activo con el mismo monto y modo, se reutiliza
  if (prev.estado === 'LINK_ENVIADO' && prev.paymentLinkId && prev.monto === cobro.total && prev.modoEntrega === modo) {
    return { url: prev.url, monto: prev.monto, flete: prev.flete, materiales: prev.materiales, zona: zona, reutilizado: true };
  }
  if (prev.paymentLinkId && prev.estado === 'LINK_ENVIADO') {
    try { await stripe.paymentLinks.update(prev.paymentLinkId, { active: false }); }
    catch (e) { logger.warn('No se pudo desactivar link anterior', e.message); }
  }

  const folio = 'COT-' + String(cot.folio).padStart(3, '0');
  const lineItems = [{
    price_data: { currency: 'mxn', unit_amount: Math.round(cobro.materiales * 100), product_data: { name: 'Materiales ' + folio + ' · Materiales Troncoso' } },
    quantity: 1
  }];
  if (cobro.flete > 0) {
    lineItems.push({
      price_data: { currency: 'mxn', unit_amount: Math.round(cobro.flete * 100), product_data: { name: 'Flete local (pedido menor a $' + cfg.umbralEnvioGratis + ')' } },
      quantity: 1
    });
  }
  const meta = { cotizacionId: cotizacionId, folio: folio, modoEntrega: modo, cp: cp, flete: String(cobro.flete) };
  const mensajeFinal = modo === 'envio'
    ? '¡Pago recibido! Tu pedido ' + folio + ' entra a ruta. ' + cfg.politicaEntrega + ' Te llamamos antes de salir.'
    : '¡Pago recibido! Tu pedido ' + folio + ' está listo para recoger en ' + cfg.direccionSucursal + '.';

  const params = {
    line_items: lineItems,
    metadata: meta,
    payment_intent_data: { metadata: meta, description: folio + ' · ' + (cot.cliente || '') },
    restrictions: { completed_sessions: { limit: 1 } },
    phone_number_collection: { enabled: true },
    after_completion: { type: 'hosted_confirmation', hosted_confirmation: { custom_message: mensajeFinal.slice(0, 500) } }
  };
  if (modo === 'envio') params.shipping_address_collection = { allowed_countries: ['MX'] };

  let link;
  try { link = await stripe.paymentLinks.create(params); }
  catch (e) {
    logger.error('Stripe paymentLinks.create', e);
    throw new HttpsError('internal', 'Stripe rechazó el link: ' + (e.message || 'error'));
  }

  await ref.update({
    cpEntrega: cp || null,
    modoEntrega: modo,
    pagoOnline: {
      estado: 'LINK_ENVIADO',
      paymentLinkId: link.id,
      url: link.url,
      materiales: cobro.materiales,
      flete: cobro.flete,
      monto: cobro.total,
      modoEntrega: modo,
      zona: zona,
      creadoPor: tok.email,
      creadoEn: Date.now()
    }
  });

  return { url: link.url, monto: cobro.total, flete: cobro.flete, materiales: cobro.materiales, envioGratis: cobro.envioGratis, faltaParaEnvioGratis: cobro.faltaParaEnvioGratis, zona: zona, reutilizado: false };
});
