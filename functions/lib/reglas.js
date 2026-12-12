// ════ REGLAS COMERCIALES — Materiales Troncoso ════
// Funciones puras (sin Firebase ni Stripe) para poder probarlas sueltas.
// Los valores editables viven en Firestore: config_integraciones/general
// (se mezclan encima de DEFAULTS).

const DEFAULTS = {
  umbralEnvioGratis: 2000,          // MXN: pedidos de materiales >= esto no pagan flete
  tarifaFlete: null,                // MXN: flete local fijo para pedidos menores. null = sin definir → no se generan links con envío
  // ── ZONA DE ENTREGA (definida por José Manuel, dic 2026) ──
  // Base: Iztacalco. Límites: SO antes de Periférico · O/NO hasta San Miguel Chapultepec ·
  // N hasta La Villa · O: parte cercana de Neza, Federal, Pantitlán · SE: Eje 6, Ermita,
  // Periférico, Iztapalapa, Tláhuac · S: Periférico Sur hasta centro de Xochimilco y centro de Tlalpan.
  // 🟢 CUBIERTA: se cobra y despacha directo.
  cpRangosCubiertos: [
    ['03000', '03999'],   // Benito Juárez
    ['04000', '04999'],   // Coyoacán
    ['06000', '06999'],   // Cuauhtémoc
    ['08000', '08999'],   // Iztacalco
    ['09000', '09999'],   // Iztapalapa
    ['15000', '15999'],   // Venustiano Carranza
    ['11800', '11870']    // Miguel Hidalgo: Escandón, San Miguel Chapultepec, Tacubaya, Observatorio, América, Daniel Garza
  ],
  // 🟡 REVISAR: alcaldías que se cubren solo en parte. Deja cobrar pero pide confirmar la dirección.
  cpRangosRevisar: [
    ['01000', '01999'],   // Álvaro Obregón (solo antes de Periférico)
    ['11000', '11999']    // Miguel Hidalgo (resto)
  ],
  // Nezahualcóyotl (aprobado 12 dic 2026): gratis al poniente de Av. de las Torres / Carmelo Pérez
  // (continuación de República Federal Sur). Al oriente de esa avenida y el resto del Edomex = FUERA.
  // Azcapotzalco (02xxx) y GAM (07xxx) van por CP suelto (aprobado por José Manuel, 12 dic 2026):
  // sur del Eje 3 Norte (Cuitláhuac / Robles Domínguez / Noé) y Aragón = CUBIERTA;
  // norte del Eje 3 hasta Lindavista, franjas que cruza el Eje 3 y poniente de Azcapotzalco = CON_FLETE;
  // más al norte (El Rosario, Cuautepec, Zacatenco...) = FUERA.
  // 🟠 CON FLETE: se entrega, pero SIEMPRE paga flete aunque pase del umbral
  // (al norte de Eje 3 Norte / Cuitláhuac). Se llena con la lista de CP aprobada.
  cpRangosConFlete: [],
  cpSueltosConFlete: [
    '02000', '02010', '02020', '02040', '02050', '02060', '02070', '02129', '02130', '02140',
    '02150', '02160', '02200', '02230', '02240', '02250', '02320', '02330', '02340', '02360',
    '02400', '02420', '02440', '02459', '02460', '02470', '02480', '02490', '02519', '02520',
    '02530', '02600', '02630', '02640', '02650', '02660', '02670', '02680', '02700', '02710',
    '02719', '02720', '02730', '02750', '02760', '02770', '02780', '02790', '02900', '02940',
    '07000', '07020', '07050', '07058', '07060', '07069', '07070', '07080', '07300', '07370',
    '07380', '07400', '07420', '07440', '07450', '07455', '07456', '07460', '07469', '07510',
    '07520', '07540', '07550', '07560', '07580', '07730', '07739', '07740', '07750', '07754',
    '07755', '07760', '07770', '07790', '07800', '07810', '07840', '07870'
  ],
  // Ajustes finos por CP (ganan sobre los rangos):
  // Iztapalapa al oriente de Periférico Oriente, Tláhuac, Tlalpan y Xochimilco al sur de sus centros,
  // Granada, Tacuba y el norponiente de Miguel Hidalgo = FUERA. Polanco/Anzures, Álvaro Obregón antes de
  // Periférico, Tlalpan y Xochimilco hasta el centro = CUBIERTA (aprobado 12 dic 2026).
  cpSueltosCubiertos: [
    '01000', '01010', '01020', '01030', '01040', '01050', '01070', '01180', '01420', '01460',
    '01900', '11040', '11100', '11300', '11510', '11530', '11540', '11550', '11560', '11580',
    '11590', '14000', '14010', '14020', '14030', '14039', '14040', '14049', '14050', '14060',
    '14070', '14080', '14100', '14110', '14120', '14140', '14150', '14160', '14208', '14210',
    '14219', '14266', '14267', '14268', '14269', '14300', '14308', '14310', '14320', '14325',
    '14326', '14330', '14340', '14350', '14357', '14360', '14370', '14376', '14377', '14386',
    '14387', '14389', '14390', '16000', '16020', '16029', '16030', '16034', '16035', '16036',
    '16038', '16040', '16043', '16045', '16050', '16059', '16060', '16070', '16080', '16083',
    '16100', '16518', '16610', '16617', '16618', '16630', '16633', '16634', '16710', '16739',
    '16749',
    '57200', '57205', '57210', '57300', '57310', '57400', '57410', '57420', '57430', '57440',
    '57450', '57460', '57500', '57510', '57520', '57530', '57600', '57610', '57620', '57630',
    '57700', '57708', '57709', '57710', '57719', '57720', '57739', '57740', '57750', '57760',
    '57820', '57900', '57910', '57920', '57930', '57950',
    '02080', '02090', '02099', '02500', '02800', '02810', '02830', '02840', '02860', '02870',
    '02910', '02920', '02930', '02950', '02960', '02970', '02980', '02990', '07470', '07480',
    '07500', '07509', '07530', '07570', '07820', '07830', '07838', '07839', '07850', '07858',
    '07859', '07860', '07869', '07880', '07889', '07890', '07899', '07900', '07910', '07918',
    '07919', '07930', '07939', '07940', '07950', '07960', '07969', '07970', '07979', '07980',
    '07990'
  ],
  cpSueltosFuera: [
    '09780',
    '09130', '09140', '09180', '09230', '09239', '09290', '09500', '09510', '09520', '09530',
    '09550', '09560', '09570', '09578', '09600', '09608', '09609', '09620', '09630', '09637',
    '09638', '09640', '09648', '09660', '09670', '09680', '09689', '09690', '09696', '09698',
    '09700', '09704', '09705', '09706', '09708', '09709', '09730', '09760', '09769', '09790',
    '09900', '09930', '09940', '09960', '09969', '09970', '11200', '11210', '11220', '11230',
    '11240', '11250', '11260', '11270', '11280', '11289', '11290', '11400', '11410', '11420',
    '11430', '11440', '11450', '11460', '11470', '11480', '11489', '11490', '11500', '11520',
    '11529', '13000', '13010', '13020', '13030', '13040', '13050', '13060', '13070', '13080',
    '13090', '13093', '13094', '13099', '13100', '13110', '13115', '13116', '13119', '13120',
    '13123', '13129', '13150', '13180', '13200', '13210', '13219', '13220', '13230', '13250',
    '13270', '13273', '13278', '13280', '13300', '13310', '13315', '13319', '13360', '13363',
    '13400', '13410', '13419', '13420', '13430', '13440', '13450', '13460', '13465', '13467',
    '13509', '13510', '13520', '13529', '13540', '13545', '13546', '13547', '13549', '13550',
    '13600', '13610', '13625', '13630', '13640', '13700', '13705', '14090', '14108', '14200',
    '14209', '14220', '14230', '14239', '14248', '14260', '14270', '14273', '14275', '14276',
    '14380', '14388', '14400', '14406', '14408', '14409', '14410', '14426', '14427', '14429',
    '14430', '14438', '14439', '14440', '14449', '14450', '14456', '14460', '14470', '14475',
    '14476', '14479', '14480', '14490', '14492', '14500', '14505', '14520', '14550', '14600',
    '14608', '14609', '14610', '14620', '14629', '14630', '14640', '14643', '14646', '14647',
    '14650', '14653', '14654', '14655', '14657', '14658', '14659', '14700', '14710', '14713',
    '14714', '14715', '14720', '14730', '14734', '14735', '14737', '14738', '14739', '14740',
    '14748', '14749', '14760', '14763', '14790', '14900', '14904', '14906', '16090', '16106',
    '16200', '16210', '16220', '16230', '16240', '16243', '16244', '16247', '16300', '16310',
    '16320', '16340', '16400', '16410', '16420', '16428', '16429', '16430', '16440', '16443',
    '16450', '16457', '16459', '16500', '16510', '16513', '16514', '16515', '16520', '16530',
    '16533', '16550', '16555', '16556', '16600', '16604', '16605', '16606', '16607', '16609',
    '16614', '16615', '16616', '16620', '16623', '16624', '16629', '16640', '16650', '16653',
    '16654', '16720', '16740', '16750', '16770', '16780', '16783', '16784', '16785', '16797',
    '16799', '16800', '16810', '16813', '16819', '16850', '16860', '16866', '16870', '16880',
    '16888', '16889', '16900', '16910'
  ],
  // Compatibilidad: si alguien llenó estos campos antes, cuentan como CUBIERTA
  cpRangosZM: [],
  cpSueltosZM: [],
  direccionSucursal: 'Eje 3 Oriente 943, Iztacalco, CDMX',
  politicaEntrega: 'Entrega a pie de camión / planta baja.'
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

// Un rango puede venir como ['02000','02999'] (código), {ini:'02000', fin:'02999'} (Firestore no acepta
// listas dentro de listas) o '02000-02999' (texto).
function limitesRango(r) {
  if (Array.isArray(r)) return [r[0], r[1]];
  if (r && typeof r === 'object') return [r.ini != null ? r.ini : r.desde, r.fin != null ? r.fin : r.hasta];
  if (typeof r === 'string' && r.indexOf('-') !== -1) return r.split('-');
  return [r, r];
}

function enRangos(cp, rangos) {
  return (rangos || []).some(function (r) {
    const lim = limitesRango(r);
    const ini = normCP(lim[0]), fin = normCP(lim[1]);
    return ini && fin && cp >= ini && cp <= fin;
  });
}

function enLista(cp, lista) {
  return (lista || []).map(normCP).indexOf(cp) !== -1;
}

// → 'CUBIERTA' | 'CON_FLETE' | 'REVISAR' | 'FUERA' | 'SIN_CP'
// Los sueltos (CP exactos) ganan sobre los rangos; con flete gana sobre cubierta.
function zonaCP(cpCrudo, cfg) {
  const c = cfg || DEFAULTS;
  const cp = normCP(cpCrudo);
  if (!cp) return 'SIN_CP';
  if (enLista(cp, c.cpSueltosFuera)) return 'FUERA';
  if (enLista(cp, c.cpSueltosConFlete)) return 'CON_FLETE';
  if (enLista(cp, c.cpSueltosCubiertos) || enLista(cp, c.cpSueltosZM)) return 'CUBIERTA';
  if (enRangos(cp, c.cpRangosConFlete)) return 'CON_FLETE';
  if (enRangos(cp, c.cpRangosCubiertos) || enRangos(cp, c.cpRangosZM) || enRangos(cp, c.cpRangosCDMX)) return 'CUBIERTA';
  if (enRangos(cp, c.cpRangosRevisar)) return 'REVISAR';
  return 'FUERA';
}

// Se puede cobrar con envío (CUBIERTA, CON_FLETE o REVISAR). REVISAR lleva aviso para confirmar la dirección.
function cpEntregable(cp, cfg) {
  const z = zonaCP(cp, cfg);
  return z === 'CUBIERTA' || z === 'CON_FLETE' || z === 'REVISAR';
}

// Cobro de una cotización: materiales + flete según la regla de $2,000.
// modoEntrega: 'envio' | 'recoge'. zona 'CON_FLETE' paga flete siempre.
function calcularCobro(materiales, modoEntrega, cfg, zona) {
  const c = cfg || DEFAULTS;
  const mat = round2(materiales);
  const umbral = Number(c.umbralEnvioGratis) || 0;
  const siempreFlete = zona === 'CON_FLETE';
  let flete = 0;
  if (modoEntrega === 'envio' && (mat < umbral || siempreFlete)) {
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
    envioGratis: modoEntrega === 'envio' && mat >= umbral && !siempreFlete,
    faltaParaEnvioGratis: modoEntrega === 'envio' && mat < umbral && !siempreFlete ? round2(umbral - mat) : 0,
    siempreFlete: modoEntrega === 'envio' && siempreFlete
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
