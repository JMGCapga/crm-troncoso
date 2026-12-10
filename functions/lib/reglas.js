// ════ REGLAS COMERCIALES — Materiales Troncoso ════
// Funciones puras (sin Firebase ni Stripe) para poder probarlas sueltas.
// Los valores editables viven en Firestore: config_integraciones/general
// (se mezclan encima de DEFAULTS).

const DEFAULTS = {
  umbralEnvioGratis: 2000,          // MXN: pedidos de materiales >= esto no pagan flete
  tarifaFlete: null,                // MXN: flete local fijo para pedidos menores. null = sin definir → no se generan links con envío
  // CP de CDMX: 01000–16999
  cpRangosCDMX: [['01000', '16999']],
  // CP de la Zona Metropolitana que sí se cubren (Edomex). Rangos [inicio, fin] y/o CP sueltos.
  cpRangosZM: [],
  cpSueltosZM: [],
  direccionSucursal: 'Eje 3 Oriente 943, Iztacalco, CDMX',
  politicaEntrega: 'Entrega a pie de camión / planta baja. Solo CDMX y Zona Metropolitana.'
};

// Correos del personal (mismos que firestore.rules → esStaff)
const STAFF = [
  'ivette@troncoso-crm.com',
  'erika@troncoso-crm.com',
  'francisco@troncoso-crm.com',
  'agustin@troncoso-crm.com',
  'carlos@troncoso-crm.com',
  'viridiana@troncoso-crm.com',
  'josemanuel@troncoso-crm.com',
  'taller@troncoso-crm.com'
];

function mezclarConfig(cfgFirestore) {
  return Object.assign({}, DEFAULTS, cfgFirestore || {});
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// "6830 " → "06830"; cualquier cosa que no sean 4-5 dígitos → ''
function normCP(cp) {
  const d = String(cp == null ? '' : cp).replace(/\D/g, '');
  if (d.length === 4) return '0' + d;
  if (d.length === 5) return d;
  return '';
}

function enRangos(cp, rangos) {
  return (rangos || []).some(function (r) {
    const ini = normCP(r[0]), fin = normCP(r[1]);
    return ini && fin && cp >= ini && cp <= fin;
  });
}

// → 'CDMX' | 'ZM' | 'FUERA' | 'SIN_CP'
function zonaCP(cpCrudo, cfg) {
  const c = cfg || DEFAULTS;
  const cp = normCP(cpCrudo);
  if (!cp) return 'SIN_CP';
  if (enRangos(cp, c.cpRangosCDMX)) return 'CDMX';
  if (enRangos(cp, c.cpRangosZM) || (c.cpSueltosZM || []).map(normCP).indexOf(cp) !== -1) return 'ZM';
  return 'FUERA';
}

function cpEntregable(cp, cfg) {
  const z = zonaCP(cp, cfg);
  return z === 'CDMX' || z === 'ZM';
}

// Cobro de una cotización: materiales + flete según la regla de $2,000.
// modoEntrega: 'envio' | 'recoge'
function calcularCobro(materiales, modoEntrega, cfg) {
  const c = cfg || DEFAULTS;
  const mat = round2(materiales);
  const umbral = Number(c.umbralEnvioGratis) || 0;
  let flete = 0;
  if (modoEntrega === 'envio' && mat < umbral) {
    if (typeof c.tarifaFlete !== 'number' || !(c.tarifaFlete >= 0)) {
      const e = new Error('Falta definir la tarifa de flete en config_integraciones/general');
      e.code = 'SIN_TARIFA_FLETE';
      throw e;
    }
    flete = round2(c.tarifaFlete);
  }
  return {
    materiales: mat,
    flete: flete,
    total: round2(mat + flete),
    envioGratis: modoEntrega === 'envio' && mat >= umbral,
    faltaParaEnvioGratis: modoEntrega === 'envio' && mat < umbral ? round2(umbral - mat) : 0
  };
}

// La clave del CRM son 6 dígitos (p. ej. 100100). Si el SKU de Shopify es así, se usa tal cual.
function claveDesdeSku(sku) {
  const s = String(sku || '').trim();
  return /^\d{6}$/.test(s) ? s : null;
}

function texto(...partes) {
  return partes.map(function (p) { return String(p == null ? '' : p).trim(); }).filter(Boolean).join(' ');
}

function soloDigitos(t) { return String(t || '').replace(/\D/g, ''); }

// Teléfono a 10 dígitos de México (quita 52 / +52 / 521)
function tel10(t) {
  let d = soloDigitos(t);
  if (d.length === 13 && d.indexOf('521') === 0) d = d.slice(3);
  else if (d.length === 12 && d.indexOf('52') === 0) d = d.slice(2);
  return d.length === 10 ? d : soloDigitos(t);
}

// ── Shopify orders/paid → documento de pedidos_online ──
function pedidoDesdeShopify(order, cfg) {
  const sa = order.shipping_address || null;
  const cust = order.customer || {};
  const envio = (order.shipping_lines || []).reduce(function (s, l) { return s + (parseFloat(l.price) || 0); }, 0);
  const tituloEnvio = (order.shipping_lines || []).map(function (l) { return l.title || ''; }).join(' ');
  const recoge = !sa || /recog|pickup|sucursal|tienda/i.test(tituloEnvio);
  const cp = sa ? normCP(sa.zip) : '';
  const zona = recoge ? 'RECOGE' : zonaCP(cp, cfg);
  const productos = (order.line_items || []).map(function (li) {
    const cant = Number(li.quantity) || 0;
    const precio = round2(parseFloat(li.price) || 0);
    return {
      clave: claveDesdeSku(li.sku),
      sku: li.sku || '',
      desc: texto(li.title, li.variant_title && li.variant_title !== 'Default Title' ? li.variant_title : ''),
      cant: cant,
      precio: precio,
      imp: round2(cant * precio)
    };
  });
  const nombre = sa ? texto(sa.first_name, sa.last_name) : texto(cust.first_name, cust.last_name);
  return {
    canal: 'shopify',
    externalId: String(order.id),
    folioExterno: order.name || ('#' + order.order_number),
    status: 'PAGADO_POR_ENVIAR',
    cliente: {
      nombre: nombre || order.email || 'Cliente Shopify',
      telefono: tel10((sa && sa.phone) || order.phone || cust.phone || ''),
      email: order.email || cust.email || ''
    },
    modoEntrega: recoge ? 'recoge' : 'envio',
    direccion: sa ? {
      calle: texto(sa.address1, sa.address2),
      colonia: sa.company || '',
      alcaldiaMunicipio: texto(sa.city, sa.province),
      cp: cp,
      referencias: order.note || ''
    } : null,
    cpValido: recoge ? true : cpEntregable(cp, cfg),
    zona: zona,
    productos: productos,
    subtotal: round2(parseFloat(order.subtotal_price) || 0),
    flete: round2(envio),
    total: round2(parseFloat(order.total_price) || 0),
    moneda: order.currency || 'MXN',
    cotizacionId: null,
    pedidoCRMId: null,
    vistoPor: null,
    vistoEn: null,
    pagadoEn: order.processed_at || order.updated_at || null,
    notaCliente: order.note || ''
  };
}

// ── Stripe checkout.session → documento de pedidos_online ──
// cot: la cotización del CRM si el link salió del CRM (o null)
// lineItems: renglones de Stripe (solo se usan si no hay cotización)
function pedidoDesdeStripe(session, cot, lineItems, cfg) {
  const cd = session.customer_details || {};
  const ship = (session.collected_information && session.collected_information.shipping_details) || session.shipping_details || null;
  const addr = (ship && ship.address) || null;
  const meta = session.metadata || {};
  const modo = (cot && cot.modoEntrega) || meta.modoEntrega || (addr ? 'envio' : 'recoge');
  const cp = normCP((addr && addr.postal_code) || (cot && cot.cpEntrega) || '');
  const total = round2((session.amount_total || 0) / 100);
  const flete = cot && cot.pagoOnline ? round2(cot.pagoOnline.flete) : round2(meta.flete || 0);

  let productos;
  if (cot && Array.isArray(cot.productos)) {
    productos = cot.productos.map(function (p) {
      return { clave: p.clave || null, sku: p.clave || '', desc: p.desc || '', cant: Number(p.cant) || 0, precio: round2(p.precio), imp: round2(p.imp != null ? p.imp : (p.cant * p.precio)) };
    });
  } else {
    productos = (lineItems || []).map(function (li) {
      const cant = li.quantity || 1;
      return { clave: null, sku: '', desc: li.description || '', cant: cant, precio: round2((li.amount_total || 0) / 100 / cant), imp: round2((li.amount_total || 0) / 100) };
    });
  }

  return {
    canal: 'stripe_link',
    externalId: session.id,
    folioExterno: cot ? 'COT-' + String(cot.folio).padStart(3, '0') : (session.payment_link || session.id).slice(-10),
    status: 'PAGADO_POR_ENVIAR',
    cliente: {
      nombre: cd.name || (ship && ship.name) || (cot && cot.cliente) || 'Cliente Stripe',
      telefono: tel10(cd.phone || (cot && cot.clienteTel) || ''),
      email: cd.email || ''
    },
    modoEntrega: modo,
    direccion: modo === 'envio' ? {
      calle: addr ? texto(addr.line1, addr.line2) : ((cot && cot.clienteDom) || ''),
      colonia: '',
      alcaldiaMunicipio: addr ? texto(addr.city, addr.state) : '',
      cp: cp,
      referencias: ''
    } : null,
    cpValido: modo === 'recoge' ? true : cpEntregable(cp, cfg),
    zona: modo === 'recoge' ? 'RECOGE' : zonaCP(cp, cfg),
    productos: productos,
    subtotal: round2(total - flete),
    flete: flete,
    total: total,
    moneda: String(session.currency || 'mxn').toUpperCase(),
    cotizacionId: cot ? cot._id : null,
    pedidoCRMId: null,
    vistoPor: null,
    vistoEn: null,
    pagadoEn: new Date((session.created || 0) * 1000).toISOString(),
    notaCliente: ''
  };
}

module.exports = {
  DEFAULTS, STAFF, mezclarConfig, round2, normCP, zonaCP, cpEntregable,
  calcularCobro, claveDesdeSku, tel10, pedidoDesdeShopify, pedidoDesdeStripe
};
