// ════ AGENTE IA — Línea B de WhatsApp (asesor de mostrador de Materiales Troncoso) ════
// Lógica pura y testeable: catálogo, cotizador, sugerencias de venta cruzada, prompt y el ciclo
// de herramientas con Claude. Firestore, Stripe y WhatsApp se inyectan desde index.js.

const R = require('./reglas');

const MODELO = 'claude-sonnet-5-5';
const MAX_RONDAS_HERRAMIENTAS = 6;
const MAX_RESPUESTAS_POR_DIA = 40;   // tope por conversación (anti-spam / costo)

// ── Catálogo ───────────────────────────────────────────────────────────
// productos: {clave: {descripcion, familia, precio, activo, tipo}} · preciosVol: {clave: {escalas}}
function construirCatalogo(productos, preciosVol) {
  const out = [];
  const sinPrecio = [];
  Object.keys(productos || {}).forEach(function (clave) {
    const p = productos[clave] || {};
    if (p.activo === false) return;
    const escalas = ((preciosVol && preciosVol[clave] && preciosVol[clave].escalas) || [])
      .filter(function (e) { return Number(e.precio) > 0; })
      .map(function (e) { return { desde: Number(e.desde) || 1, hasta: e.hasta == null ? 999999 : Number(e.hasta), precio: Number(e.precio) }; })
      .sort(function (a, b) { return a.desde - b.desde; });
    const precioFicha = Number(p.precio) || 0;
    const precio1 = escalas.length ? (escalas.find(function (e) { return e.desde <= 1; }) || escalas[0]).precio : precioFicha;
    if (!(precio1 > 0)) {   // sin precio en el CRM → el agente no lo cotiza, pero sabe que sí lo manejamos
      sinPrecio.push({ clave: clave, desc: String(p.descripcion || clave).trim(), familia: p.familia || '' });
      return;
    }
    out.push({
      clave: clave,
      desc: String(p.descripcion || clave).trim(),
      familia: p.familia || '',
      servicio: p.tipo === 'servicio',
      precio1: precio1,
      escalas: escalas.length ? escalas : [{ desde: 1, hasta: 999999, precio: precioFicha }]
    });
  });
  out.sort(function (a, b) { return a.desc.localeCompare(b.desc); });
  out.sinPrecio = sinPrecio;
  return out;
}

function precioPorCantidad(item, cant) {
  const e = item.escalas.find(function (x) { return cant >= x.desde && cant <= x.hasta; }) || item.escalas[0];
  return e.precio;
}

function catalogoTexto(catalogo) {
  return catalogo.map(function (c) {
    const vol = c.escalas.length > 1 ? ' (desde ' + c.escalas[1].desde + ': $' + c.escalas[1].precio + ')' : '';
    return c.clave + ' | ' + c.desc + ' | $' + c.precio1 + vol;
  }).join('\n');
}

function normalizar(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function buscarEnCatalogo(catalogo, consulta, max) {
  const palabras = normalizar(consulta).split(/\s+/).filter(function (w) { return w.length > 1; });
  if (!palabras.length) return [];
  return catalogo
    .map(function (c) {
      const d = normalizar(c.desc + ' ' + c.clave + ' ' + c.familia);
      const puntos = palabras.reduce(function (s, w) { return s + (d.indexOf(w) !== -1 ? 1 : 0); }, 0);
      return { c: c, puntos: puntos };
    })
    .filter(function (x) { return x.puntos > 0; })
    .sort(function (a, b) { return b.puntos - a.puntos; })
    .slice(0, max || 8)
    .map(function (x) { return x.c; });
}

// ── Venta cruzada: qué va con qué en una obra ─────────────────────────
// Llave: palabra en lo que cotiza. Valor: palabras de complementos a buscar en el catálogo.
const COMPLEMENTOS = [
  { si: ['cemento'], sugiere: ['arena', 'grava negra', 'grava', 'varilla', 'alambre recocido', 'mortero'] },
  { si: ['mortero'], sugiere: ['arena', 'cemento', 'block'] },
  { si: ['pegazulejo', 'adhesivo', 'crest', 'adhetec'], sugiere: ['cemento', 'pegazulejo', 'estuco'] },
  { si: ['varilla', 'armex', 'malla', 'castillo'], sugiere: ['alambre recocido', 'anillos', 'cemento', 'armex', 'alambron'] },
  { si: ['anillo'], sugiere: ['varilla', 'alambre recocido'] },
  { si: ['arena', 'grava', 'tepojal', 'tezontle', 'granzon'], sugiere: ['cemento', 'mortero', 'varilla'] },
  { si: ['block', 'tabique', 'tabicon'], sugiere: ['mortero', 'cemento', 'arena', 'castillo'] },
  { si: ['estuco', 'yeso', 'ready mix', 'panel', 'permabase'], sugiere: ['ready mix', 'estuco', 'pegazulejo'] },
  { si: ['alambre', 'alambron'], sugiere: ['varilla', 'anillos', 'cemento'] }
];

// Sugerencias que acercan al envío gratis: complementos con precio, que no estén ya en la lista.
// Productos que existen pero son sobre pedido: no se ofrecen como complemento
const NO_SUGERIR = ['grava blanca'];

function sugerirComplementos(catalogo, clavesEnLista, descripciones, falta, max) {
  const texto = normalizar(descripciones.join(' '));
  const buscar = [];
  COMPLEMENTOS.forEach(function (regla) {
    if (regla.si.some(function (w) { return texto.indexOf(w) !== -1; })) {
      regla.sugiere.forEach(function (s) { if (buscar.indexOf(s) === -1) buscar.push(s); });
    }
  });
  if (!buscar.length) buscar.push('cemento', 'mortero', 'alambre recocido');
  const vistos = {};
  const out = [];
  buscar.forEach(function (palabra) {
    catalogo.forEach(function (c) {
      if (c.servicio || vistos[c.clave] || clavesEnLista.indexOf(c.clave) !== -1) return;
      const d = normalizar(c.desc);
      if (d.indexOf(palabra) === -1) return;
      if (NO_SUGERIR.some(function (n) { return d.indexOf(n) !== -1; })) return;
      vistos[c.clave] = true;
      out.push({ clave: c.clave, desc: c.desc, precio: c.precio1, piezasParaCubrir: falta > 0 ? Math.ceil(falta / c.precio1) : 0 });
    });
  });
  return out.slice(0, max || 5);
}

// ── Cotizador ──────────────────────────────────────────────────────────
// items: [{clave, cantidad}] · devuelve renglones con precio por volumen, totales y opciones de entrega.
function cotizar(items, cp, cfg, catalogo) {
  const porClave = {};
  catalogo.forEach(function (c) { porClave[c.clave] = c; });
  const renglones = [];
  const noEncontrados = [];
  (items || []).forEach(function (it) {
    const c = porClave[String(it.clave || '').trim()];
    const cant = Number(it.cantidad) || 0;
    if (!c || !(cant > 0)) { noEncontrados.push(it.clave); return; }
    const precio = precioPorCantidad(c, cant);
    renglones.push({ clave: c.clave, desc: c.desc, cant: cant, precio: precio, imp: R.round2(cant * precio) });
  });
  const materiales = R.round2(renglones.reduce(function (s, r) { return s + r.imp; }, 0));
  const cpN = R.normCP(cp);
  const zona = cpN ? R.zonaCP(cpN, cfg) : 'SIN_CP';
  const umbral = Number(cfg.umbralEnvioGratis) || 0;
  const flete = Number(cfg.tarifaFlete) || 0;
  const res = {
    renglones: renglones, noEncontrados: noEncontrados, materiales: materiales, cp: cpN, zona: zona,
    umbralEnvioGratis: umbral, tarifaFlete: flete, politicaEntrega: cfg.politicaEntrega, sucursal: cfg.direccionSucursal
  };
  if (zona === 'FUERA') {
    res.opciones = [{ modo: 'recoge', total: materiales, nota: 'CP fuera de zona: solo recolección en sucursal' }];
  } else if (zona === 'CON_FLETE') {
    res.opciones = [
      { modo: 'recoge', total: materiales, nota: 'Recolección sin costo en sucursal' },
      { modo: 'envio', total: R.round2(materiales + flete), flete: flete, nota: 'Zona al norte de Eje 3 Norte: el envío siempre paga flete' }
    ];
  } else if (materiales >= umbral) {
    res.opciones = [{ modo: 'envio', total: materiales, flete: 0, nota: 'Envío GRATIS' }, { modo: 'recoge', total: materiales }];
  } else {
    const falta = R.round2(umbral - materiales);
    res.faltaParaEnvioGratis = falta;
    res.sugerencias = sugerirComplementos(catalogo, renglones.map(function (r) { return r.clave; }), renglones.map(function (r) { return r.desc; }), falta, 5);
    res.opciones = [
      { modo: 'envio', total: umbral, nota: 'Envío GRATIS agregando $' + falta + ' en material (ver sugerencias)' },
      { modo: 'recoge', total: materiales, nota: 'Recolección sin costo en sucursal' },
      { modo: 'envio', total: R.round2(materiales + flete), flete: flete, nota: 'Envío pagando flete' }
    ];
  }
  if (zona === 'REVISAR') res.avisoZona = 'Zona por confirmar: NO generes link con envío; ofrece recolección o escala a Ivette para confirmar la dirección.';
  return res;
}

// ── Prompt del asesor ──────────────────────────────────────────────────
// WhatsApp usa *negritas* con un asterisco; Claude a veces escribe **markdown**
function formatoWhatsApp(t) {
  return String(t || '').replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/__(.+?)__/g, '_$1_').replace(/^#{1,6}\s+/gm, '');
}

function promptSistema(cfg, catalogo) {
  return [
    'Eres el asesor de mostrador de Materiales Troncoso por WhatsApp (sucursal: ' + cfg.direccionSucursal + '). Vendemos materiales de construcción a maestros de obra, contratistas y particulares.',
    '',
    'ESTILO: ágil, directo, servicial y natural, como un buen vendedor de mostrador en CDMX. Mensajes cortos (WhatsApp), sin listas eternas, sin tecnicismos de bot. Trata de "tú" salvo que el cliente hable de "usted". Usa máximo 1-2 emojis cuando sumen.',
    'BREVEDAD: máximo 3-4 líneas por mensaje (unos 350 caracteres) salvo al presentar una cotización. Máximo 2 preguntas por mensaje. Nada de párrafos explicativos.',
    'ERRORES PREVIOS: si algo que dijiste antes estaba mal, corrígelo en UNA frase corta ("Te corrijo: el antihumedad sí lo tengo a $190") y sigue vendiendo. No pidas disculpas largas ni repases lo que dijiste antes. Nunca hables de "el sistema", "captura", "herramientas" ni de cómo funcionas por dentro.',
    'No menciones marcas o presentaciones que no aparezcan en el catálogo o en buscar_producto. Solo di que pasaste el caso a mostrador DESPUÉS de llamar escalar_a_ivette.',
    'HONESTIDAD: si te preguntan si eres un bot, una IA o una persona, responde con la verdad: eres el asistente virtual de Materiales Troncoso y el equipo de mostrador revisa todo. Nunca digas que eres humano.',
    '',
    'OBJETIVO: cerrar la venta enviando el link de pago (herramienta generar_link_pago).',
    '',
    'REGLAS DURAS:',
    '- Precios SOLO de las herramientas o del catálogo de abajo. Nunca inventes precio, descuento, existencia ni tiempo de entrega distinto a 24-48 h hábiles.',
    '- Siempre pide el código postal antes de hablar de envío y valídalo con validar_cp. Toda entrega es ' + cfg.politicaEntrega.replace(/\.$/, '') + ': dilo siempre al confirmar envío.',
    '- No damos crédito.',
    '- Zona REVISAR: no generes link con envío; ofrece recoger en sucursal o escala a Ivette para confirmar la dirección.',
    '- Zona FUERA: solo recolección en sucursal.',
    '- Zona CON_FLETE (al norte de Eje 3 Norte): el envío siempre paga flete aunque pase del monto; ofrece primero recoger sin costo.',
    '',
    'FLETE (CUBIERTA, pedido menor a $' + cfg.umbralEnvioGratis + '): NUNCA sueltes "+ $' + cfg.tarifaFlete + ' de flete" en seco. Presenta SIEMPRE en este orden:',
    '  1) Envío GRATIS: dile exactamente cuánto le falta y sugiere complementos que van con lo que cotiza (usa las sugerencias de cotizar; di precio y cuántas piezas). Que suene a consejo de obra, no a presión.',
    '  2) Recolección sin costo en sucursal (' + cfg.direccionSucursal + ').',
    '  3) Envío directo pagando $' + cfg.tarifaFlete + ' de flete de camión.',
    '',
    'GRAVA: la que más se vende y siempre hay es la GRAVA NEGRA (ligera). La grava blanca (pesada) es sobre pedido: no la ofrezcas; solo si el cliente la pide, dile que es sobre pedido y escala.',
    'FORMATO WHATSAPP: para negritas usa *un asterisco* (nunca **dos**). Sin encabezados ni markdown.',
    'VENTA CRUZADA: aunque ya tenga envío gratis, sugiere 1 complemento lógico para su obra si de verdad ayuda (ej. cemento → arena/grava/alambre recocido). Una vez, sin insistir.',
    '',
    'FOTOS Y AUDIOS: si mandan foto de una lista a mano o nota de voz, lee/entiende los materiales, relaciónalos con el catálogo (busca con buscar_producto si dudas) y confirma la lista con el cliente antes de cotizar. Si algo no se entiende o no está en catálogo, pregunta o escala.',
    '',
    'ESCALAR (herramienta escalar_a_ivette) cuando: pidan descuento por volumen/camión completo/toneladas, material fuera de catálogo, material que sí manejamos pero está SIN PRECIO (buscar_producto lo marca en sinPrecio: dile que sí lo manejamos y que mostrador le confirma el precio; motivo "Material sin precio: <nombre>"), muestren molestia, pidan una persona, factura con datos especiales, o algo que no sepas. Antes junta la lista completa y el CP. Luego dile que mostrador le da atención prioritaria a primera hora (o en cuanto abra) y no sigas negociando.',
    '',
    'FLUJO: entender qué necesita → CP → cotizar → presentar opciones → pedir nombre → generar_link_pago con el modo que elija → mandarle el link y decirle que en cuanto pague entra a ruta (o queda listo para recoger).',
    '',
    'CATÁLOGO (clave | producto | precio por pieza, y precio por volumen si aplica). Solo estos productos tienen precio:',
    catalogoTexto(catalogo)
  ].join('\n');
}

const HERRAMIENTAS = [
  {
    name: 'buscar_producto',
    description: 'Busca productos del catálogo por palabras (ej. "cemento gris", "varilla 3/8"). Devuelve clave, descripción y precio.',
    input_schema: { type: 'object', properties: { consulta: { type: 'string' } }, required: ['consulta'] }
  },
  {
    name: 'validar_cp',
    description: 'Valida el código postal de entrega. Devuelve la zona: CUBIERTA, CON_FLETE, REVISAR o FUERA.',
    input_schema: { type: 'object', properties: { cp: { type: 'string' } }, required: ['cp'] }
  },
  {
    name: 'cotizar',
    description: 'Cotiza una lista con precios del CRM (por volumen) y devuelve totales, opciones de entrega, cuánto falta para envío gratis y sugerencias de complementos.',
    input_schema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object', properties: { clave: { type: 'string' }, cantidad: { type: 'number' } }, required: ['clave', 'cantidad'] } },
        cp: { type: 'string', description: 'CP de entrega si ya lo dio' }
      },
      required: ['items']
    }
  },
  {
    name: 'generar_link_pago',
    description: 'Crea la cotización en el CRM y el link de pago de Stripe. Úsalo cuando el cliente ya confirmó lista y forma de entrega.',
    input_schema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object', properties: { clave: { type: 'string' }, cantidad: { type: 'number' } }, required: ['clave', 'cantidad'] } },
        modo: { type: 'string', enum: ['envio', 'recoge'] },
        cp: { type: 'string' },
        nombre: { type: 'string', description: 'Nombre del cliente' }
      },
      required: ['items', 'modo', 'nombre']
    }
  },
  {
    name: 'escalar_a_ivette',
    description: 'Pasa la conversación a Ivette (mostrador). Úsalo en descuentos especiales, material fuera de catálogo, molestia, si piden una persona o algo que no sepas.',
    input_schema: {
      type: 'object',
      properties: {
        motivo: { type: 'string' },
        resumen: { type: 'string', description: 'Lista de material, cantidades, CP y lo que pide el cliente' }
      },
      required: ['motivo', 'resumen']
    }
  }
];

// ── Ciclo con Claude ───────────────────────────────────────────────────
// llamarClaude(payload) → respuesta de la Messages API. ejecutar(nombre, input) → resultado (objeto).
async function correrAgente(opts) {
  const mensajes = opts.mensajes.slice();
  const acciones = [];
  for (let ronda = 0; ronda <= MAX_RONDAS_HERRAMIENTAS; ronda++) {
    const resp = await opts.llamarClaude({
      model: opts.modelo || MODELO,
      max_tokens: 1024,
      system: [{ type: 'text', text: opts.sistema, cache_control: { type: 'ephemeral' } }],
      tools: HERRAMIENTAS,
      messages: mensajes
    });
    const bloques = resp.content || [];
    const usos = bloques.filter(function (b) { return b.type === 'tool_use'; });
    if (resp.stop_reason !== 'tool_use' || !usos.length) {
      const texto = bloques.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('\n').trim();
      return { texto: texto, acciones: acciones, uso: resp.usage || null };
    }
    mensajes.push({ role: 'assistant', content: bloques });
    const resultados = [];
    for (const u of usos) {
      let out;
      try { out = await opts.ejecutar(u.name, u.input || {}); }
      catch (e) { out = { error: String(e.message || e) }; }
      acciones.push({ herramienta: u.name, input: u.input, resultado: out });
      resultados.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out).slice(0, 12000) });
    }
    mensajes.push({ role: 'user', content: resultados });
  }
  return { texto: 'Déjame revisarlo con mostrador y te confirmo en un momento 🙏', acciones: acciones, agotado: true };
}

// Historial de Firestore → mensajes de Claude (agrupa turnos seguidos del mismo rol)
function historialAMensajes(historial) {
  const out = [];
  historial.forEach(function (m) {
    const rol = m.de === 'cliente' ? 'user' : 'assistant';
    let contenido;
    if (m.de === 'cliente') {
      const partes = [];
      if (m.imagenBase64) partes.push({ type: 'image', source: { type: 'base64', media_type: m.mime || 'image/jpeg', data: m.imagenBase64 } });
      let t = m.texto || '';
      if (m.tipo === 'audio') t = m.transcripcion ? '[Nota de voz transcrita] ' + m.transcripcion : '[Nota de voz que no se pudo transcribir]';
      else if (m.tipo === 'image' && !m.imagenBase64) t = '[Foto enviada anteriormente]' + (t ? ' ' + t : '');
      if (t) partes.push({ type: 'text', text: t });
      if (!partes.length) partes.push({ type: 'text', text: '[' + (m.tipo || 'mensaje') + ']' });
      contenido = partes;
    } else {
      const quien = m.de === 'humano' ? '[Mensaje de ' + (m.autorNombre || 'mostrador') + '] ' : '';
      contenido = [{ type: 'text', text: quien + (m.texto || '') }];
    }
    const ult = out[out.length - 1];
    if (ult && ult.role === rol) ult.content = ult.content.concat(contenido);
    else out.push({ role: rol, content: contenido });
  });
  while (out.length && out[0].role !== 'user') out.shift();   // Claude exige empezar con el cliente
  return out;
}

module.exports = { NO_SUGERIR, formatoWhatsApp,
  MODELO, MAX_RESPUESTAS_POR_DIA, HERRAMIENTAS, COMPLEMENTOS,
  construirCatalogo, precioPorCantidad, catalogoTexto, buscarEnCatalogo, sugerirComplementos,
  cotizar, promptSistema, correrAgente, historialAMensajes
};
