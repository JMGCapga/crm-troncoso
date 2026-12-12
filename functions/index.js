// ════ CLOUD FUNCTIONS — Integraciones del CRM Materiales Troncoso ════
// Fase 1: webhookShopify (orders/paid) y webhookStripe (checkout.session.*) → pedidos_online
// Fase 2: crearLinkPagoStripe (lo llama el CRM) → Payment Link de un solo uso por cotización
//
// Las llaves NUNCA van en index.html (el repo es público): viven en Secret Manager.
//   firebase functions:secrets:set STRIPE_SECRET_KEY
//   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
//   firebase functions:secrets:set SHOPIFY_WEBHOOK_SECRET
//   firebase functions:secrets:set SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET (Fase 3)

const { onRequest, onCall, HttpsError } = require('firebase-functions/https');
const { onDocumentUpdated, onDocumentWritten, onDocumentCreated } = require('firebase-functions/firestore');
const { defineSecret } = require('firebase-functions/params');
const { setGlobalOptions, logger } = require('firebase-functions');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const Stripe = require('stripe');
const R = require('./lib/reglas');
const { firmaShopifyValida } = require('./lib/firmas');
const SH = require('./lib/shopify');
const WA = require('./lib/whatsapp');
const A = require('./lib/agente');

initializeApp();
const db = getFirestore();
setGlobalOptions({ region: 'us-central1', maxInstances: 5 });

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');
const SHOPIFY_WEBHOOK_SECRET = defineSecret('SHOPIFY_WEBHOOK_SECRET');
const SHOPIFY_CLIENT_ID = defineSecret('SHOPIFY_CLIENT_ID');
const SHOPIFY_CLIENT_SECRET = defineSecret('SHOPIFY_CLIENT_SECRET');
const WHATSAPP_TOKEN = defineSecret('WHATSAPP_TOKEN');
const WHATSAPP_APP_SECRET = defineSecret('WHATSAPP_APP_SECRET');
const WHATSAPP_VERIFY_TOKEN = defineSecret('WHATSAPP_VERIFY_TOKEN');
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const OPENAI_API_KEY = defineSecret('OPENAI_API_KEY');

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

  // Venta de la Línea B: se marca la conversación y se confirma al cliente por WhatsApp (mejor esfuerzo)
  if (nuevo && cot && cot.origenWA && cot.origenWA.telefono) {
    const tel = cot.origenWA.telefono;
    try {
      await convRef(tel).set({ estado: 'VENTA_PAGADA', pagadoEn: Date.now(), montoPagado: pedido.total }, { merge: true });
      const folio = 'COT-' + String(cot.folio).padStart(3, '0');
      const texto = pedido.modoEntrega === 'recoge'
        ? '✅ ¡Pago recibido! Tu pedido ' + folio + ' queda listo para recoger en ' + cfg.direccionSucursal + '. Gracias por tu compra.'
        : '✅ ¡Pago recibido! Tu pedido ' + folio + ' entra a ruta (24-48 h hábiles). ' + cfg.politicaEntrega + ' El chofer te llama antes de salir. Gracias por tu compra.';
      const waId = await clienteWA(cfg).enviarTexto(tel, texto);
      await convRef(tel).collection('mensajes').doc(waId || ('sistema_' + Date.now())).set({ de: 'agente', tipo: 'text', texto: texto, ts: Date.now(), sistema: true });
    } catch (e) { logger.warn('Confirmación WA ' + tel, e.message); }
  }

  // El link ya se usó: se apaga para que nadie más pague (además del límite de 1 sesión)
  if (nuevo && session.payment_link) {
    const linkId = typeof session.payment_link === 'string' ? session.payment_link : session.payment_link.id;
    try { await stripe.paymentLinks.update(linkId, { active: false }); }
    catch (e) { logger.warn('No se pudo desactivar el link', linkId, e.message); }
  }
  return { nuevo: nuevo, pedido: pedido };
}

exports.webhookStripe = onRequest({ secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, WHATSAPP_TOKEN], cors: false }, async (req, res) => {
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
      // Solo pagos de links del CRM (cotización con pagoOnline). Cualquier otro cobro de la cuenta
      // (Shopify u otro checkout) se ignora para no duplicar alertas.
      const cotDocCheck = await buscarCotizacionDeSesion(session);
      if (!cotDocCheck) {
        await registrarEvento('stripe_' + event.id, { fuente: 'stripe', tipo: event.type, externalId: session.id, procesado: false, nota: 'ignorado: no es un link del CRM' });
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
// Núcleo del link de pago (lo usan el CRM y el agente de WhatsApp). Lanza HttpsError con mensajes claros.
async function generarLinkPago(opts) {
  const cotizacionId = String(opts.cotizacionId || '');
  const modo = opts.modoEntrega === 'recoge' ? 'recoge' : 'envio';
  if (!cotizacionId) throw new HttpsError('invalid-argument', 'Falta la cotización');

  const ref = db.collection('cotizaciones').doc(cotizacionId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'No encontré la cotización');
  const cot = snap.data();
  const prev = cot.pagoOnline || {};
  if (prev.estado === 'PAGADA') throw new HttpsError('failed-precondition', 'Esta cotización ya está pagada');
  if (cot.status === 'cerrado' || cot.status === 'perdido') throw new HttpsError('failed-precondition', 'La cotización está ' + cot.status);
  if (!(cot.total > 0)) throw new HttpsError('failed-precondition', 'La cotización no tiene total');

  const cfg = opts.cfg || await leerConfig();
  const cp = R.normCP(opts.cp || cot.cpEntrega || '');
  const zona = modo === 'envio' ? R.zonaCP(cp, cfg) : 'RECOGE';
  if (modo === 'envio') {
    if (!cp) throw new HttpsError('invalid-argument', 'Captura el código postal de entrega');
    if (!R.cpEntregable(cp, cfg)) throw new HttpsError('failed-precondition', 'El CP ' + cp + ' está fuera de nuestra zona de entrega. Ofrécele recoger en sucursal.');
  }

  let cobro;
  try { cobro = R.calcularCobro(cot.total, modo, cfg, zona); }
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
      price_data: { currency: 'mxn', unit_amount: Math.round(cobro.flete * 100), product_data: { name: cobro.siempreFlete ? 'Flete local (zona con flete)' : 'Flete local (pedido menor a $' + cfg.umbralEnvioGratis + ')' } },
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
      creadoPor: opts.creadoPor || 'sistema',
      creadoEn: Date.now()
    }
  });

  return { url: link.url, monto: cobro.total, flete: cobro.flete, materiales: cobro.materiales, envioGratis: cobro.envioGratis, faltaParaEnvioGratis: cobro.faltaParaEnvioGratis, zona: zona, reutilizado: false };
}

exports.crearLinkPagoStripe = onCall({ secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const tok = (request.auth && request.auth.token) || {};
  const proveedor = tok.firebase && tok.firebase.sign_in_provider;
  if (proveedor !== 'password' || R.STAFF.indexOf(tok.email) === -1) {
    throw new HttpsError('permission-denied', 'Solo el personal del CRM puede generar links de pago');
  }
  const data = request.data || {};
  return generarLinkPago({ cotizacionId: data.cotizacionId, modoEntrega: data.modoEntrega, cp: data.cp, creadoPor: tok.email });
});


// ════════════════════════════════════════════════════════════
// FASE 3 — CRM → Shopify (precio y existencias por SKU = clave)
// El CRM es la fuente de verdad. Solo se tocan variantes cuyo SKU es una clave del CRM.
// Se enciende/apaga en config_integraciones/general.shopifySync = { activo, precios, existencias }
// ════════════════════════════════════════════════════════════
const ADMIN = ['josemanuel@troncoso-crm.com', 'viridiana@troncoso-crm.com'];

function syncCfg(cfg) {
  return Object.assign({ activo: false, precios: true, existencias: true }, cfg.shopifySync || {});
}

function clienteShopify() {
  return SH.crearCliente(String(SHOPIFY_CLIENT_ID.value() || '').trim(), String(SHOPIFY_CLIENT_SECRET.value() || '').trim());
}

async function bitacoraSync(datos) {
  try { await db.collection('shopify_sync').add(Object.assign({ en: FieldValue.serverTimestamp(), ts: Date.now() }, datos)); }
  catch (e) { logger.warn('bitácora shopify_sync', e.message); }
}

// Automático: cada que cambia precio o existencia de un producto del CRM
exports.shopifyAlCambiarProducto = onDocumentUpdated(
  { document: 'productos/{clave}', secrets: [SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET], retry: false },
  async (event) => {
    const antes = event.data.before.data() || {};
    const despues = event.data.after.data() || {};
    const clave = event.params.clave;
    if (!/^\d{6}$/.test(clave)) return;

    const sc = syncCfg(await leerConfig());
    if (!sc.activo) return;
    // Si el producto tiene escalas de volumen, su precio vive en precios_volumen (otro trigger)
    let precioNuevo = 0;
    if (sc.precios && Number(antes.precio) !== Number(despues.precio)) {
      const pvSnap = await db.collection('precios_volumen').doc(clave).get();
      precioNuevo = SH.precioMenudeo(despues, pvSnap.exists ? pvSnap.data() : null);
      const precioAntes = SH.precioMenudeo(antes, pvSnap.exists ? pvSnap.data() : null);
      if (precioNuevo === precioAntes) precioNuevo = 0;
    }
    const cambioPrecio = precioNuevo > 0;
    const cambioExist = sc.existencias && despues.tipo !== 'servicio' &&
      SH.cantidadShopify(antes.existencia) !== SH.cantidadShopify(despues.existencia);
    if (!cambioPrecio && !cambioExist) return;

    try {
      const sh = clienteShopify();
      const vars = await sh.variantePorSku(clave);
      if (!vars.length) return; // no se vende en línea
      const loc = cambioExist ? await sh.ubicacionPrincipal() : null;
      const hechos = [];
      for (const v of vars) {
        if (cambioPrecio) { await sh.fijarPrecio(v.product.id, v.id, precioNuevo); hechos.push('precio ' + v.price + '→' + precioNuevo); }
        if (cambioExist && v.inventoryItem && v.inventoryItem.tracked) {
          const cant = SH.cantidadShopify(despues.existencia);
          await sh.fijarExistencias([{ inventoryItemId: v.inventoryItem.id, cantidad: cant }], loc.id, 'producto-' + clave);
          hechos.push('existencia →' + cant);
        }
      }
      if (hechos.length) await bitacoraSync({ clave: clave, origen: 'automatico', ok: true, detalle: hechos.join(', ') });
      logger.info('Shopify sync', clave, hechos.join(', '));
    } catch (e) {
      logger.error('Shopify sync ' + clave, e);
      await bitacoraSync({ clave: clave, origen: 'automatico', ok: false, error: String(e.message || e).slice(0, 500) });
    }
  });

// Automático: cambio en las escalas de precio por volumen (precio de 1 pieza)
exports.shopifyAlCambiarPrecioVolumen = onDocumentWritten(
  { document: 'precios_volumen/{clave}', secrets: [SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET], retry: false },
  async (event) => {
    const clave = event.params.clave;
    if (!/^\d{6}$/.test(clave)) return;
    const sc = syncCfg(await leerConfig());
    if (!sc.activo || !sc.precios) return;
    const prodSnap = await db.collection('productos').doc(clave).get();
    const prod = prodSnap.exists ? prodSnap.data() : null;
    const antes = event.data.before.exists ? event.data.before.data() : null;
    const despues = event.data.after.exists ? event.data.after.data() : null;
    const pNuevo = SH.precioMenudeo(prod, despues);
    if (!(pNuevo > 0) || pNuevo === SH.precioMenudeo(prod, antes)) return;
    try {
      const sh = clienteShopify();
      const vars = await sh.variantePorSku(clave);
      for (const v of vars) await sh.fijarPrecio(v.product.id, v.id, pNuevo);
      if (vars.length) await bitacoraSync({ clave: clave, origen: 'automatico-volumen', ok: true, detalle: 'precio →' + pNuevo });
    } catch (e) {
      logger.error('Shopify precio volumen ' + clave, e);
      await bitacoraSync({ clave: clave, origen: 'automatico-volumen', ok: false, error: String(e.message || e).slice(0, 500) });
    }
  });

// Manual (Director/Gerencia): revisar diferencias o aplicar todo de golpe
exports.sincronizarShopify = onCall({ secrets: [SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET], timeoutSeconds: 300 }, async (request) => {
  const tok = (request.auth && request.auth.token) || {};
  const proveedor = tok.firebase && tok.firebase.sign_in_provider;
  if (proveedor !== 'password' || ADMIN.indexOf(tok.email) === -1) {
    throw new HttpsError('permission-denied', 'Solo Director o Gerencia');
  }
  const data = request.data || {};
  const aplicar = data.modo === 'aplicar';
  const opciones = { precios: data.precios !== false, existencias: data.existencias !== false };

  let sh, variantes, loc;
  try {
    sh = clienteShopify();
    loc = await sh.ubicacionPrincipal();
    variantes = await sh.listarVariantes();
  } catch (e) {
    logger.error('Shopify lectura', e);
    throw new HttpsError('unavailable', 'No pude leer Shopify: ' + (e.message || e));
  }

  const productos = {};
  const snap = await db.collection('productos').get();
  snap.forEach(function (d) { productos[d.id] = d.data(); });

  const preciosVol = {};
  const pvSnap = await db.collection('precios_volumen').get();
  pvSnap.forEach(function (d) { preciosVol[d.id] = d.data(); });

  const filas = SH.compararCatalogo(variantes, productos, loc.id, opciones, preciosVol);
  const resumen = {
    total: filas.length,
    iguales: filas.filter(function (f) { return f.estado === 'IGUAL'; }).length,
    diferentes: filas.filter(function (f) { return f.estado === 'DIFERENTE'; }).length,
    sinCRM: filas.filter(function (f) { return f.estado === 'SIN_CRM'; }).length,
    sucursal: loc.name
  };

  const errores = [];
  if (aplicar) {
    for (const f of filas) {
      if (!f.cambiaPrecio) continue;
      try { await sh.fijarPrecio(f.productId, f.variantId, f.precioCRM); }
      catch (e) { errores.push(f.sku + ': ' + e.message); }
    }
    const lista = filas.filter(function (f) { return f.cambiaExistencia; })
      .map(function (f) { return { inventoryItemId: f.inventoryItemId, cantidad: f.cantidadCRM }; });
    for (let i = 0; i < lista.length; i += 50) {
      try { await sh.fijarExistencias(lista.slice(i, i + 50), loc.id, 'sync-manual-' + Date.now()); }
      catch (e) { errores.push('existencias: ' + e.message); }
    }
    await bitacoraSync({ origen: 'manual', por: tok.email, ok: !errores.length, resumen: resumen, errores: errores.slice(0, 20) });
  }

  return {
    aplicado: aplicar, resumen: resumen, errores: errores,
    filas: filas.map(function (f) {
      return {
        sku: f.sku, titulo: f.titulo, estado: f.estado, descripcionCRM: f.descripcionCRM || '',
        precioShopify: f.precioShopify, precioCRM: f.precioCRM == null ? null : f.precioCRM,
        disponibleShopify: f.disponibleShopify, existenciaCRM: f.existenciaCRM == null ? null : f.existenciaCRM,
        cambiaPrecio: !!f.cambiaPrecio, cambiaExistencia: !!f.cambiaExistencia
      };
    })
  };
});

// ════════════════════════════════════════════════════════════
// FASE 4 — Línea B de WhatsApp: agente IA 24/7 + bandeja "Seguimiento Matutino"
// Colecciones: wa_conversaciones/{telefono} y wa_conversaciones/{telefono}/mensajes/{id}
// Config: config_integraciones/general.whatsapp = { phoneNumberId, agenteActivo, modelo }
// ════════════════════════════════════════════════════════════
const WA_SECRETOS = [WHATSAPP_TOKEN, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, ANTHROPIC_API_KEY, OPENAI_API_KEY];

// El ID del número viene de config (Firestore) o, si no, de functions/.env (WHATSAPP_PHONE_NUMBER_ID)
function waCfg(cfg) {
  const w = Object.assign({ phoneNumberId: null, agenteActivo: false, modelo: A.MODELO }, cfg.whatsapp || {});
  if (!w.phoneNumberId) w.phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || null;
  return w;
}
function clienteWA(cfg) {
  const w = waCfg(cfg);
  if (!w.phoneNumberId) throw new Error('Falta config_integraciones/general.whatsapp.phoneNumberId');
  return WA.crearCliente(String(WHATSAPP_TOKEN.value() || '').trim(), w.phoneNumberId);
}
function convRef(tel) { return db.collection('wa_conversaciones').doc(String(tel)); }
function hoyMX() { return new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(0, 10); }

// Webhook de Meta: GET = verificación, POST = mensajes entrantes (firmados)
exports.webhookWhatsApp = onRequest({ secrets: [WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN], cors: false }, async (req, res) => {
  if (req.method === 'GET') {
    const ok = req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === String(WHATSAPP_VERIFY_TOKEN.value() || '').trim();
    if (ok) { res.status(200).send(String(req.query['hub.challenge'] || '')); return; }
    res.status(403).send('Token inválido'); return;
  }
  if (req.method !== 'POST') { res.status(405).send('Solo GET/POST'); return; }
  if (!WA.firmaMetaValida(req.rawBody, req.get('X-Hub-Signature-256'), String(WHATSAPP_APP_SECRET.value() || '').trim())) {
    logger.warn('WhatsApp: firma inválida'); res.status(401).send('Firma inválida'); return;
  }
  try {
    const entrantes = WA.mensajesEntrantes(req.body);
    const resumen = ((req.body && req.body.entry) || []).map(function (e) { return (e.changes || []).map(function (c) { const v = c.value || {}; return c.field + ':m' + (v.messages || []).length + ':s' + (v.statuses || []).length + ':pn' + (v.metadata && v.metadata.phone_number_id); }).join(','); }).join('|');
    logger.info('WA webhook ' + resumen + ' entrantes=' + entrantes.length);
    for (const m of entrantes) {
      const ref = convRef(m.de);
      const msgRef = ref.collection('mensajes').doc(m.id);
      await db.runTransaction(async function (tx) {
        const ya = await tx.get(msgRef);
        if (ya.exists) return;   // Meta reintenta: no duplicar
        const conv = await tx.get(ref);
        tx.create(msgRef, { de: 'cliente', tipo: m.tipo, texto: m.texto || '', mediaId: m.mediaId, mime: m.mime, ts: m.ts, creadoEn: FieldValue.serverTimestamp() });
        const base = {
          telefono: m.de, nombreWA: m.nombre || '', ultimoMensajeCliente: m.ts, ultimoMensajeTs: m.ts,
          ultimoTexto: (m.texto || '[' + m.tipo + ']').slice(0, 140), noLeidos: FieldValue.increment(1)
        };
        if (!conv.exists) Object.assign(base, { estado: 'AGENTE', agenteActivo: true, creadoEn: Date.now(), respuestasAgente: {} });
        tx.set(ref, base, { merge: true });
      });
    }
    res.status(200).send('ok');
  } catch (e) {
    logger.error('WhatsApp webhook', e);
    res.status(500).send('error');
  }
});

// Catálogo en memoria (5 min) para no leer todo Firestore en cada mensaje
let catalogoCache = { en: 0, datos: null };
async function catalogoActual() {
  if (catalogoCache.datos && Date.now() - catalogoCache.en < 5 * 60 * 1000) return catalogoCache.datos;
  const [ps, pv] = await Promise.all([db.collection('productos').get(), db.collection('precios_volumen').get()]);
  const productos = {}; ps.forEach(function (d) { productos[d.id] = d.data(); });
  const vol = {}; pv.forEach(function (d) { vol[d.id] = d.data(); });
  catalogoCache = { en: Date.now(), datos: A.construirCatalogo(productos, vol) };
  return catalogoCache.datos;
}

async function siguienteFolio() {
  const q = await db.collection('cotizaciones').orderBy('folio', 'desc').limit(1).get();
  return q.empty ? 1 : (Number(q.docs[0].data().folio) || 0) + 1;
}

async function llamarClaude(payload) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': String(ANTHROPIC_API_KEY.value() || '').trim(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const txt = await r.text();
  if (!r.ok) throw new Error('Claude ' + r.status + ': ' + txt.slice(0, 300));
  return JSON.parse(txt);
}

// Herramientas reales del agente (conectadas a Firestore y Stripe)
function herramientasReales(tel, conv, cfg, catalogo) {
  return async function (nombre, input) {
    if (nombre === 'buscar_producto') {
      const resultados = A.buscarEnCatalogo(catalogo, input.consulta, 8).map(function (c) { return { clave: c.clave, desc: c.desc, precio: c.precio1, escalas: c.escalas }; });
      const sinPrecio = A.buscarEnCatalogo(catalogo.sinPrecio || [], input.consulta, 5).map(function (c) { return c.desc; });
      const r = { resultados: resultados };
      if (sinPrecio.length) { r.sinPrecio = sinPrecio; r.nota = 'Estos SÍ los manejamos pero no tienen precio capturado: no inventes precio; confirma que sí hay y escala a Ivette con motivo "Material sin precio".'; }
      return r;
    }
    if (nombre === 'validar_cp') {
      const cp = R.normCP(input.cp);
      if (!cp) return { error: 'CP inválido: deben ser 5 dígitos' };
      const zona = R.zonaCP(cp, cfg);
      await convRef(tel).set({ cp: cp, zona: zona }, { merge: true });
      return { cp: cp, zona: zona };
    }
    if (nombre === 'cotizar') {
      return A.cotizar(input.items, input.cp || conv.cp, cfg, catalogo);
    }
    if (nombre === 'generar_link_pago') {
      const modo = input.modo === 'recoge' ? 'recoge' : 'envio';
      const q = A.cotizar(input.items, input.cp || conv.cp, cfg, catalogo);
      if (!q.renglones.length) return { error: 'Ningún producto válido en la lista' };
      if (q.noEncontrados.length) return { error: 'Claves sin precio en catálogo: ' + q.noEncontrados.join(', ') };
      if (modo === 'envio') {
        if (!q.cp) return { error: 'Falta el CP para envío' };
        if (q.zona === 'REVISAR') return { error: 'Zona por confirmar: no se genera link con envío. Ofrece recoger o escala a Ivette.' };
        if (q.zona === 'FUERA') return { error: 'CP fuera de zona: solo recolección en sucursal.' };
      }
      const rs = RAZONES_WA[cfg.rsVentasEnLinea] ? cfg.rsVentasEnLinea : 'JMG';
      const folio = await siguienteFolio();
      const cotDoc = {
        folio: folio, fecha: new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' }), timestamp: Date.now(),
        cliente: String(input.nombre || conv.nombreWA || 'Cliente WhatsApp').slice(0, 80), clienteId: null,
        clienteTel: R.tel10(tel), clienteDom: '',
        rs: rs, rsNombre: RAZONES_WA[rs].nombre, rsRFC: RAZONES_WA[rs].rfc,
        pago: 'stripe', terminal: null, tipoTarjeta: null, comisionEstimadaTexto: '', prob: 'alta',
        notas: 'Cotizada por el agente de WhatsApp (Línea B)',
        productos: q.renglones.map(function (r) { return { clave: r.clave, desc: r.desc, cant: r.cant, precio: r.precio, imp: r.imp }; }),
        subtotal: q.materiales, descuento: 0, total: q.materiales, status: 'pendiente', creadoPor: 'Agente WhatsApp',
        origenWA: { telefono: tel }, cpEntrega: q.cp || null, modoEntrega: modo
      };
      const ref = await db.collection('cotizaciones').add(cotDoc);
      let link;
      try {
        link = await generarLinkPago({ cotizacionId: ref.id, modoEntrega: modo, cp: q.cp, creadoPor: 'agente-wa', cfg: cfg });
      } catch (e) {
        logger.error('Agente WA: link de pago ' + ref.id, e);
        return { error: e.message || 'No se pudo generar el link' };
      }
      await convRef(tel).set({ cotizacionId: ref.id, folio: 'COT-' + String(folio).padStart(3, '0'), estado: 'LINK_ENVIADO', montoLink: link.monto, nombreCliente: cotDoc.cliente }, { merge: true });
      return { url: link.url, folio: 'COT-' + String(folio).padStart(3, '0'), materiales: link.materiales, flete: link.flete, total: link.monto, modo: modo };
    }
    if (nombre === 'escalar_a_ivette') {
      await convRef(tel).set({
        estado: 'NECESITA_A_IVETTE', agenteActivo: false,
        escalado: { motivo: String(input.motivo || '').slice(0, 300), resumen: String(input.resumen || '').slice(0, 2000), en: Date.now() }
      }, { merge: true });
      return { ok: true, indicacion: 'Avísale que mostrador le da atención prioritaria a primera hora y despídete amable. No sigas negociando.' };
    }
    return { error: 'Herramienta desconocida' };
  };
}
const RAZONES_WA = {
  JMG: { nombre: 'José Manuel Garín', rfc: 'GACM860923FB3' },
  IZZ: { nombre: 'Itzayana Illesca', rfc: 'IEZI860901AW2' },
  CEM: { nombre: 'Abastecedora Cemcoya', rfc: 'ACE230216MR0' }
};

// Cada mensaje del cliente: espera unos segundos (agrupa ráfagas), prepara fotos/audios y responde
exports.waAlMensajeCliente = onDocumentCreated(
  { document: 'wa_conversaciones/{tel}/mensajes/{id}', secrets: WA_SECRETOS.concat([STRIPE_SECRET_KEY]), timeoutSeconds: 180, memory: '512MiB', retry: false },
  async (event) => {
    const msg = event.data && event.data.data();
    if (!msg || msg.de !== 'cliente') return;
    const tel = event.params.tel;
    logger.info('WA msg cliente ' + tel.slice(-4) + ' ' + event.params.id.slice(-8));
    await new Promise(function (r) { setTimeout(r, Number(process.env.WA_ESPERA_MS || 5000)); });

    // Solo el último mensaje de la ráfaga dispara la respuesta
    const ultimos = await convRef(tel).collection('mensajes').orderBy('ts', 'desc').limit(15).get();
    const ultimoCliente = ultimos.docs.find(function (d) { return d.data().de === 'cliente'; });
    if (!ultimoCliente || ultimoCliente.id !== event.params.id) { logger.info('WA no es el ultimo de la rafaga'); return; }

    const cfg = await leerConfig();
    const w = waCfg(cfg);
    const convSnap = await convRef(tel).get();
    const conv = convSnap.exists ? convSnap.data() : {};
    if (!w.agenteActivo || conv.agenteActivo === false) { logger.info('WA agente apagado global=' + !!w.agenteActivo + ' conv=' + conv.agenteActivo); return; }   // apagado global o pausado por un humano
    const hoy = hoyMX();
    const respHoy = (conv.respuestasAgente && conv.respuestasAgente[hoy]) || 0;
    if (respHoy >= A.MAX_RESPUESTAS_POR_DIA) {
      await convRef(tel).set({ estado: 'NECESITA_A_IVETTE', agenteActivo: false, escalado: { motivo: 'Tope diario de respuestas del agente', resumen: '', en: Date.now() } }, { merge: true });
      return;
    }

    const wa = clienteWA(cfg);
    const histSnap = await convRef(tel).collection('mensajes').orderBy('ts', 'asc').limitToLast(40).get();
    const historial = histSnap.docs.map(function (d) { return Object.assign({ _id: d.id, _ref: d.ref }, d.data()); });

    // Fotos y audios del cliente que todavía no se contestan
    let iSinResp = historial.length;
    while (iSinResp > 0 && historial[iSinResp - 1].de === 'cliente') iSinResp--;
    for (let i = iSinResp; i < historial.length; i++) {
      const m = historial[i];
      try {
        if (m.tipo === 'image' && m.mediaId) {
          const f = await wa.descargarMedia(m.mediaId);
          m.imagenBase64 = f.buffer.toString('base64'); m.mime = f.mime;
        } else if (m.tipo === 'audio' && m.mediaId && !m.transcripcion) {
          const f = await wa.descargarMedia(m.mediaId);
          m.transcripcion = await WA.transcribirAudio(f.buffer, f.mime, String(OPENAI_API_KEY.value() || '').trim());
          await m._ref.update({ transcripcion: m.transcripcion });
        }
      } catch (e) { logger.warn('Media ' + m._id, e.message); }
    }
    await wa.marcarLeido(event.params.id);

    try {
      const catalogo = await catalogoActual();
      const r = await A.correrAgente({
        modelo: w.modelo, sistema: A.promptSistema(cfg, catalogo), mensajes: A.historialAMensajes(historial),
        llamarClaude: llamarClaude, ejecutar: herramientasReales(tel, conv, cfg, catalogo)
      });
      logger.info('WA agente respondio len=' + (r.texto || '').length + ' acciones=' + r.acciones.map(function (a) { return a.herramienta; }).join(','));
      if (!r.texto) return;
      // Si mientras pensaba alguien de mostrador tomó la conversación, no se manda nada
      const ahora = (await convRef(tel).get()).data() || {};
      const escalo = r.acciones.some(function (a) { return a.herramienta === 'escalar_a_ivette'; });
      if (ahora.agenteActivo === false && !escalo) return;
      r.texto = A.formatoWhatsApp(r.texto);
      const waId = await wa.enviarTexto(tel, r.texto);
      const ts = Date.now();
      await convRef(tel).collection('mensajes').doc(waId || ('agente_' + ts)).set({
        de: 'agente', tipo: 'text', texto: r.texto, ts: ts, acciones: r.acciones.map(function (a) { return a.herramienta; }), uso: r.uso || null
      });
      const upd = { ultimoTexto: r.texto.slice(0, 140), ultimoMensajeTs: ts };
      upd['respuestasAgente.' + hoy] = FieldValue.increment(1);
      await convRef(tel).update(upd);
    } catch (e) {
      logger.error('Agente WA ' + tel, e);
      await convRef(tel).set({ estado: 'NECESITA_A_IVETTE', agenteActivo: false, escalado: { motivo: 'Error del agente: ' + String(e.message || e).slice(0, 200), resumen: '', en: Date.now() } }, { merge: true });
    }
  });

// Mensaje manual desde la bandeja del CRM: pausa al agente en esa conversación
exports.enviarMensajeWhatsApp = onCall({ secrets: [WHATSAPP_TOKEN] }, async (request) => {
  const tok = (request.auth && request.auth.token) || {};
  const proveedor = tok.firebase && tok.firebase.sign_in_provider;
  if (proveedor !== 'password' || R.STAFF.indexOf(tok.email) === -1) throw new HttpsError('permission-denied', 'Solo el personal del CRM');
  const data = request.data || {};
  const tel = String(data.telefono || '').replace(/\D/g, '');
  const texto = String(data.texto || '').trim();
  if (!tel || !texto) throw new HttpsError('invalid-argument', 'Falta teléfono o texto');
  const snap = await convRef(tel).get();
  if (!snap.exists) throw new HttpsError('not-found', 'No existe esa conversación');
  if (WA.ventanaRestanteMs(snap.data().ultimoMensajeCliente) <= 0) {
    throw new HttpsError('failed-precondition', 'Ya pasaron 24 h desde el último mensaje del cliente: escríbele desde la Línea A');
  }
  const cfg = await leerConfig();
  let waId;
  try { waId = await clienteWA(cfg).enviarTexto(tel, texto); }
  catch (e) { throw new HttpsError('unavailable', 'WhatsApp no aceptó el mensaje: ' + e.message); }
  const ts = Date.now();
  await convRef(tel).collection('mensajes').doc(waId || ('humano_' + ts)).set({ de: 'humano', tipo: 'text', texto: texto, ts: ts, autor: tok.email, autorNombre: String(data.autorNombre || '').slice(0, 40) });
  await convRef(tel).update({ agenteActivo: false, estado: 'PAUSADO', ultimoTexto: texto.slice(0, 140), ultimoMensajeTs: ts, noLeidos: 0, atendidoPor: tok.email });
  return { ok: true };
});
