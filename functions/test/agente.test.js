const test = require('node:test');
const assert = require('node:assert');
const A = require('../lib/agente');
const R = require('../lib/reglas');
const WA = require('../lib/whatsapp');
const crypto = require('crypto');

const productos = {
  '100111': { descripcion: 'Tolteca, Cemento Gris Cpc30R Extra 25 Kg', familia: '100', precio: 0, activo: true },
  '100147': { descripcion: 'Tolteca, Mortero 25 Kg', familia: '100', precio: 120, activo: true },
  '300300': { descripcion: 'Alambre recocido KG', familia: '300', precio: 40, activo: true },
  '200202': { descripcion: 'ARENA COSTAL', familia: '200', precio: 0, activo: true },
  '300354': { descripcion: 'Varilla 3/8 12M, Pieza', familia: '300', precio: 160, activo: true },
  '999999': { descripcion: 'Producto sin precio', precio: 0, activo: true },
  '888888': { descripcion: 'Cemento viejo', precio: 100, activo: false }
};
const vol = {
  '100111': { escalas: [{ desde: 1, hasta: 19, precio: 245 }, { desde: 20, hasta: 9999, precio: 235 }] },
  '200202': { escalas: [{ desde: 1, hasta: 19, precio: 50 }, { desde: 20, hasta: 9999, precio: 35 }] }
};
const cfg = R.mezclarConfig({ tarifaFlete: 500, cpRangosConFlete: [{ ini: '07300', fin: '07399' }] });
const catalogo = A.construirCatalogo(productos, vol);

test('catálogo: solo productos activos con precio; escalas de volumen', () => {
  const claves = catalogo.map(c => c.clave).sort();
  assert.deepStrictEqual(claves, ['100111', '100147', '200202', '300300', '300354']);
  const cem = catalogo.find(c => c.clave === '100111');
  assert.strictEqual(cem.precio1, 245);
  assert.strictEqual(A.precioPorCantidad(cem, 25), 235);
  assert.match(A.catalogoTexto(catalogo), /100111 \| Tolteca, Cemento.* \| \$245 \(desde 20: \$235\)/);
});

test('cotizar: zona cubierta < $2,000 → 3 opciones en orden y sugerencias de complementos', () => {
  const q = A.cotizar([{ clave: '100111', cantidad: 5 }], '08400', cfg, catalogo);
  assert.strictEqual(q.materiales, 1225);
  assert.strictEqual(q.zona, 'CUBIERTA');
  assert.strictEqual(q.faltaParaEnvioGratis, 775);
  assert.strictEqual(q.opciones.length, 3);
  assert.match(q.opciones[0].nota, /GRATIS/);
  assert.strictEqual(q.opciones[1].modo, 'recoge');
  assert.strictEqual(q.opciones[2].total, 1725);
  const sug = q.sugerencias.map(s => s.desc.toLowerCase()).join(' | ');
  assert.match(sug, /arena/);
  assert.match(sug, /alambre recocido/);
  assert.ok(!q.sugerencias.some(s => s.clave === '100111'), 'no sugiere lo que ya lleva');
});

test('cotizar: >= $2,000 envío gratis; CON_FLETE siempre flete; FUERA solo recoge; REVISAR avisa', () => {
  const g = A.cotizar([{ clave: '100111', cantidad: 10 }], '08400', cfg, catalogo);
  assert.strictEqual(g.opciones[0].nota, 'Envío GRATIS');
  const cf = A.cotizar([{ clave: '100111', cantidad: 10 }], '07320', cfg, catalogo);
  assert.strictEqual(cf.zona, 'CON_FLETE');
  assert.strictEqual(cf.opciones[1].total, 2950);
  assert.strictEqual(cf.faltaParaEnvioGratis, undefined);
  const fu = A.cotizar([{ clave: '100111', cantidad: 2 }], '50000', cfg, catalogo);
  assert.deepStrictEqual(fu.opciones.map(o => o.modo), ['recoge']);
  const rv = A.cotizar([{ clave: '100111', cantidad: 2 }], '07100', cfg, catalogo);
  assert.match(rv.avisoZona, /NO generes link con envío/);
  const ne = A.cotizar([{ clave: '999999', cantidad: 2 }], '08400', cfg, catalogo);
  assert.deepStrictEqual(ne.noEncontrados, ['999999']);
});

test('prompt: honesto sobre ser asistente, flete persuasivo y catálogo incluido', () => {
  const p = A.promptSistema(cfg, catalogo);
  assert.match(p, /asistente virtual/);
  assert.match(p, /Nunca digas que eres humano/);
  assert.match(p, /NUNCA sueltes "\+ \$500 de flete" en seco/);
  assert.match(p, /pie de camión/);
  assert.match(p, /100147 \| Tolteca, Mortero 25 Kg \| \$120/);
});

test('historialAMensajes: agrupa turnos, imágenes y audios transcritos; empieza por el cliente', () => {
  const m = A.historialAMensajes([
    { de: 'agente', texto: 'confirmación vieja' },
    { de: 'cliente', tipo: 'text', texto: 'hola' },
    { de: 'cliente', tipo: 'image', imagenBase64: 'AAA', mime: 'image/jpeg', texto: 'mi lista' },
    { de: 'agente', texto: '¿Qué CP?' },
    { de: 'cliente', tipo: 'audio', transcripcion: 'cinco bultos de cemento' },
    { de: 'humano', texto: 'te llamo', autorNombre: 'Ivette' }
  ]);
  assert.strictEqual(m[0].role, 'user');
  assert.strictEqual(m[0].content.length, 3);
  assert.strictEqual(m[0].content[1].type, 'image');
  assert.match(m[2].content[0].text, /Nota de voz transcrita\] cinco bultos/);
  assert.match(m[3].content[0].text, /\[Mensaje de Ivette\] te llamo/);
});

test('correrAgente: ejecuta herramientas en ciclo y devuelve el texto final', async () => {
  const pasos = [
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'validar_cp', input: { cp: '08400' } }] },
    { stop_reason: 'tool_use', content: [{ type: 'text', text: 'va' }, { type: 'tool_use', id: 't2', name: 'cotizar', input: { items: [{ clave: '100111', cantidad: 5 }] } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Son $1,225. Te faltan $775 para envío gratis.' }], usage: { input_tokens: 10 } }
  ];
  const payloads = [];
  const r = await A.correrAgente({
    sistema: 'S', mensajes: [{ role: 'user', content: [{ type: 'text', text: '5 cementos al 08400' }] }],
    llamarClaude: async (p) => { payloads.push(JSON.parse(JSON.stringify(p))); return pasos.shift(); },
    ejecutar: async (n, i) => (n === 'validar_cp' ? { zona: 'CUBIERTA' } : { materiales: 1225 })
  });
  assert.match(r.texto, /\$775/);
  assert.deepStrictEqual(r.acciones.map(a => a.herramienta), ['validar_cp', 'cotizar']);
  assert.strictEqual(payloads[0].system[0].cache_control.type, 'ephemeral');
  assert.strictEqual(payloads[2].messages.length, 5);
  assert.strictEqual(payloads[2].messages[4].content[0].type, 'tool_result');
});

test('correrAgente: si una herramienta truena, Claude recibe el error y sigue', async () => {
  const pasos = [
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'generar_link_pago', input: {} }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Déjame revisarlo' }] }
  ];
  let visto;
  const r = await A.correrAgente({
    sistema: 'S', mensajes: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
    llamarClaude: async (p) => { if (p.messages.length > 1) visto = p.messages[2].content[0].content; return pasos.shift(); },
    ejecutar: async () => { throw new Error('Stripe caído'); }
  });
  assert.match(visto, /Stripe caído/);
  assert.strictEqual(r.texto, 'Déjame revisarlo');
});

test('WhatsApp: firma de Meta, parseo de mensajes y ventana de 24 h', () => {
  const body = { entry: [{ changes: [{ value: {
    metadata: { phone_number_id: '123' }, contacts: [{ wa_id: '5215511112222', profile: { name: 'Maestro Juan' } }],
    messages: [
      { id: 'wamid.1', from: '5215511112222', timestamp: '1765400000', type: 'text', text: { body: 'hola' } },
      { id: 'wamid.2', from: '5215511112222', timestamp: '1765400001', type: 'image', image: { id: 'm1', mime_type: 'image/jpeg', caption: 'lista' } },
      { id: 'wamid.3', from: '5215511112222', timestamp: '1765400002', type: 'audio', audio: { id: 'm2', mime_type: 'audio/ogg' } }
    ],
    statuses: [{ id: 'x', status: 'read' }]
  } }] }] };
  const raw = Buffer.from(JSON.stringify(body));
  const sig = 'sha256=' + crypto.createHmac('sha256', 'app_sec').update(raw).digest('hex');
  assert.ok(WA.firmaMetaValida(raw, sig, 'app_sec'));
  assert.ok(!WA.firmaMetaValida(raw, sig, 'otro'));
  const ms = WA.mensajesEntrantes(body);
  assert.strictEqual(ms.length, 3);
  assert.strictEqual(ms[0].nombre, 'Maestro Juan');
  assert.strictEqual(ms[1].mediaId, 'm1');
  assert.strictEqual(ms[1].texto, 'lista');
  assert.strictEqual(ms[2].tipo, 'audio');
  assert.strictEqual(WA.ventanaRestanteMs(1000, 1000 + 3600 * 1000), 23 * 3600 * 1000);
  assert.strictEqual(WA.ventanaRestanteMs(1000, 1000 + 25 * 3600 * 1000), 0);
});

test('telefonoParaEnviar quita el 1 de celulares de México', function () {
  const WA = require('../lib/whatsapp');
  assert.strictEqual(WA.telefonoParaEnviar('5215585736084'), '525585736084');
  assert.strictEqual(WA.telefonoParaEnviar('525585736084'), '525585736084');
  assert.strictEqual(WA.telefonoParaEnviar('15556473332'), '15556473332');
});

test('productos sin precio quedan en catalogo.sinPrecio y no se cotizan', function () {
  const cat = A.construirCatalogo({ CEM: { descripcion: 'Cemento gris 50 kg', precio: 0 }, MAL: { descripcion: 'Malla 6-6-10-10', precio: 80 } }, {});
  assert.strictEqual(cat.length, 1);
  assert.deepStrictEqual(cat.sinPrecio.map(function (c) { return c.clave; }), ['CEM']);
  assert.strictEqual(A.buscarEnCatalogo(cat.sinPrecio, 'cemento', 5).length, 1);
});

test('formatoWhatsApp y grava blanca no se sugiere', function () {
  assert.strictEqual(A.formatoWhatsApp('Son **$1,900**.\n## Opciones'), 'Son *$1,900*.\nOpciones');
  const cat = A.construirCatalogo({ CEM: { descripcion: 'Cemento gris 50 kg', precio: 250 }, GB: { descripcion: 'Grava blanca costal', precio: 70 }, GN: { descripcion: 'Grava negra costal', precio: 50 } }, {});
  const s = A.sugerirComplementos(cat, ['CEM'], ['Cemento gris 50 kg'], 100, 5).map(function (x) { return x.clave; });
  assert.ok(s.indexOf('GN') !== -1 && s.indexOf('GB') === -1);
});
