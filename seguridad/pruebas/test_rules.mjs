// Pruebas de las reglas de Firestore y Storage contra el emulador (no toca producción).
// Correr:  cd seguridad/pruebas && npm install && npm test   (necesita Java y firebase-tools)
import fs from 'fs';
import { fileURLToPath } from 'url';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { setLogLevel, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, collection, deleteDoc, writeBatch, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';
import { ref, uploadString, getBytes } from 'firebase/storage';

const DOM = '@troncoso-crm.com';
const STAFF = ['ivette', 'erika', 'francisco', 'agustin', 'carlos', 'viridiana', 'josemanuel', 'taller'];
const ADMIN = ['josemanuel', 'viridiana'];

const aqui = fileURLToPath(new URL('.', import.meta.url));
const htmlSrc = fs.readFileSync(aqui + '../../index.html', 'utf8');
const reglasFS = fs.readFileSync(aqui + '../firestore.rules', 'utf8');
const reglasST = fs.readFileSync(aqui + '../storage.rules', 'utf8');

setLogLevel('silent');
let ok = 0, mal = 0;
function chk(nombre, cond, extra) {
  if (cond) { ok++; } else { mal++; console.log('  ✗ FALLÓ:', nombre, extra || ''); }
}
async function pasa(nombre, p) { try { await assertSucceeds(p); ok++; } catch (e) { mal++; console.log('  ✗ DEBÍA PASAR:', nombre, '→', String(e.message || e).slice(0, 140)); } }
async function falla(nombre, p) { try { await assertFails(p); ok++; } catch (e) { mal++; console.log('  ✗ DEBÍA FALLAR:', nombre); } }

const env = await initializeTestEnvironment({
  projectId: 'demo-troncoso',
  firestore: { rules: reglasFS, host: '127.0.0.1', port: 8080 },
  storage: { rules: reglasST, host: '127.0.0.1', port: 9199 }
});

const ctxStaff = (n) => env.authenticatedContext('uid-' + n, { email: n + DOM, firebase: { sign_in_provider: 'password' } });
const ctxAnon = () => env.authenticatedContext('uid-anon', { firebase: { sign_in_provider: 'anonymous' } });
const ctxIntruso = () => env.authenticatedContext('uid-hack', { email: 'hacker@gmail.com', firebase: { sign_in_provider: 'password' } });
const ctxIntrusoCasi = () => env.authenticatedContext('uid-hack2', { email: 'ivette@otrodominio.com', firebase: { sign_in_provider: 'password' } });
const ctxSinEmail = () => env.authenticatedContext('uid-x', { firebase: { sign_in_provider: 'password' } });
const ctxSinSesion = () => env.unauthenticatedContext();

// ── 0. Todas las colecciones que usa el CRM están declaradas en las reglas ──
const usadas = new Set();
for (const m of htmlSrc.matchAll(/collection\('([^']+)'\)/g)) usadas.add(m[1]);
['cotizaciones', 'pedidos', 'tickets'].forEach(c => usadas.add(c));
const declaradas = new Set([...reglasFS.matchAll(/match \/([a-z_]+)\/\{/g)].map(m => m[1]));
console.log('Colecciones que usa index.html:', usadas.size, '· declaradas en reglas:', declaradas.size);
for (const c of usadas) chk('colección sin regla: ' + c, declaradas.has(c));

// sembrar datos como administrador del emulador (se salta las reglas)
await env.withSecurityRulesDisabled(async (ctx) => {
  const d = ctx.firestore();
  for (const c of declaradas) await setDoc(doc(d, c, 'semilla'), { x: 1, nombre: 'dato de prueba' });
  await setDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { folio: 'FND-001', status: 'pendiente', tokenUsado: false, tokenAprobacion: 'tok', monto: 500, motivo: 'prueba', whatsappViriEnviado: false });
  await setDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_2'), { folio: 'FND-002', status: 'pendiente', tokenUsado: false, tokenAprobacion: 'tok2', monto: 700, motivo: 'prueba' });
  await setDoc(doc(d, 'fondeos', 'FONDEO_YA_APROBADO'), { folio: 'FND-003', status: 'aprobado', tokenUsado: true, monto: 900 });
});

// ── 1. Quienes NO deben entrar: nada de nada ──
console.log('\n1) Intrusos (sin sesión, anónimo, correo ajeno, sin correo)');
const intrusos = { sinSesion: ctxSinSesion(), anonimo: ctxAnon(), correoAjeno: ctxIntruso(), dominioParecido: ctxIntrusoCasi(), sinCorreo: ctxSinEmail() };
// Cada intruso pide su Firestore una sola vez (las secciones 1 y 7 lo reusan; pedirlo dos veces rompe el SDK)
for (const k of Object.keys(intrusos)) { const c = intrusos[k]; const f = c.firestore(); c.firestore = () => f; }
const sensibles = ['clientes', 'pedidos', 'nomina_semanas', 'empleados', 'prestamos', 'razones_sociales', 'salidas', 'cuentas_cobrar', 'cotizaciones', 'permisos_roles', 'config_contactos', 'productos', 'tickets', 'alertas'];
for (const [quien, ctx] of Object.entries(intrusos)) {
  const d = ctx.firestore();
  for (const c of sensibles) {
    await falla(quien + ' lee ' + c, getDoc(doc(d, c, 'semilla')));
    await falla(quien + ' lista ' + c, getDocs(collection(d, c)));
    await falla(quien + ' escribe ' + c, setDoc(doc(d, c, 'nuevo'), { x: 1 }));
    await falla(quien + ' borra ' + c, deleteDoc(doc(d, c, 'semilla')));
  }
  await falla(quien + ' lista fondeos', getDocs(collection(d, 'fondeos')));
  await falla(quien + ' lista encuestas', getDocs(collection(d, 'encuestas')));
  await falla(quien + ' lee encuesta', getDoc(doc(d, 'encuestas', 'semilla')));
  await falla(quien + ' lista encuestas_respondidas', getDocs(collection(d, 'encuestas_respondidas')));
}

// ── 2. Personal: trabaja normal ──
console.log('\n2) Personal con cuenta');
for (const n of STAFF) {
  const d = ctxStaff(n).firestore();
  for (const c of ['clientes', 'pedidos', 'salidas', 'cotizaciones', 'productos', 'fondeos', 'alertas', 'encuestas', 'kilometraje']) {
    await pasa(n + ' lee ' + c, getDoc(doc(d, c, 'semilla')));
    await pasa(n + ' lista ' + c, getDocs(collection(d, c)));
  }
  await pasa(n + ' escribe pedidos', setDoc(doc(d, 'pedidos', 'p_' + n), { id: 'NV-1', cliente: 'x' }));
  await pasa(n + ' actualiza pedidos', updateDoc(doc(d, 'pedidos', 'p_' + n), { estado: 'entregado' }));
  await pasa(n + ' lee razones_sociales', getDoc(doc(d, 'razones_sociales', 'semilla')));
  await pasa(n + ' lee permisos_roles', getDoc(doc(d, 'permisos_roles', 'semilla')));
  await pasa(n + ' lee config_contactos', getDoc(doc(d, 'config_contactos', 'semilla')));
}

// ── 3. Solo Director y Gerencia ──
console.log('\n3) Nómina / empleados / préstamos / razones / permisos solo para Director y Gerencia');
for (const n of STAFF) {
  const d = ctxStaff(n).firestore();
  const esAdm = ADMIN.includes(n);
  for (const c of ['nomina_semanas', 'empleados', 'prestamos']) {
    const leer = () => getDoc(doc(d, c, 'semilla'));
    const escribir = () => setDoc(doc(d, c, 'w_' + n), { x: 1 });
    if (esAdm) { await pasa(n + ' lee ' + c, leer()); await pasa(n + ' escribe ' + c, escribir()); }
    else { await falla(n + ' lee ' + c, leer()); await falla(n + ' escribe ' + c, escribir()); }
  }
  for (const c of ['razones_sociales', 'permisos_roles', 'config_contactos']) {
    const escribir = () => setDoc(doc(d, c, 'w_' + n), { x: 1 });
    if (esAdm) await pasa(n + ' escribe ' + c, escribir()); else await falla(n + ' escribe ' + c, escribir());
  }
}

// ── 4. Link mágico de fondeos (sin sesión) ──
console.log('\n4) Link de WhatsApp de fondeos');
{
  const d = ctxSinSesion().firestore();
  await pasa('abre UN fondeo por id', getDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123')));
  await falla('no lista fondeos', getDocs(collection(d, 'fondeos')));
  await falla('no consulta por folio', getDocs(collection(d, 'fondeos'), ));
  await falla('no cambia el monto', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { monto: 9999999 }));
  await falla('no aprueba y cambia monto a la vez', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { status: 'aprobado', tokenUsado: true, monto: 1 }));
  await falla('no se salta tokenUsado', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { status: 'aprobado' }));
  await falla('no pone estado raro', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { status: 'cancelado', tokenUsado: true }));
  await falla('no crea fondeos', setDoc(doc(d, 'fondeos', 'inventado'), { status: 'pendiente' }));
  await falla('no borra fondeos', deleteDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123')));
  await pasa('aprueba el fondeo pendiente', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { status: 'aprobado', aprobadoPor: 'Jose Manuel', timestampAprobacion: 1, tokenUsado: true, motivoRechazo: null }));
  await falla('no vuelve a procesar el mismo', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { status: 'rechazado', tokenUsado: true }));
  await pasa('marca aviso a Viri enviado', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_ABC123'), { whatsappViriEnviado: true }));
  await falla('fondeo ya aprobado no se reabre', updateDoc(doc(d, 'fondeos', 'FONDEO_YA_APROBADO'), { status: 'rechazado', tokenUsado: true }));
  await pasa('rechaza el otro pendiente', updateDoc(doc(d, 'fondeos', 'FONDEO_PENDIENTE_2'), { status: 'rechazado', aprobadoPor: 'Jose Manuel', timestampAprobacion: 2, tokenUsado: true, motivoRechazo: 'no' }));
}

// ── 5. Encuesta del cliente (sin sesión) ──
console.log('\n5) Encuesta post-entrega');
{
  const d = ctxSinSesion().firestore();
  const buena = { pedidoId: 'NV-0123', cliente: 'Juan', fecha: '2026-10-12', timestamp: Date.now(), 'llegóATiempo': true, productosCorrectos: true, cantidadesCorrectas: true, descargaSinDanos: false, atencionBuena: true, comentarios: 'todo bien', puntuacion: 4, 'dejóResena': false };
  await pasa('crea encuesta válida', addDoc(collection(d, 'encuestas'), buena));
  await pasa('crea encuesta con respuestas sin contestar (null)', addDoc(collection(d, 'encuestas'), Object.assign({}, buena, { 'llegóATiempo': null })));
  await falla('encuesta con campo extra', addDoc(collection(d, 'encuestas'), Object.assign({}, buena, { admin: true })));
  await falla('encuesta con dejóResena true', addDoc(collection(d, 'encuestas'), Object.assign({}, buena, { 'dejóResena': true })));
  await falla('encuesta con comentario enorme', addDoc(collection(d, 'encuestas'), Object.assign({}, buena, { comentarios: 'x'.repeat(5000) })));
  await falla('encuesta sin pedidoId', addDoc(collection(d, 'encuestas'), Object.assign({}, buena, { pedidoId: '' })));
  await falla('no lee encuestas', getDocs(collection(d, 'encuestas')));
  await falla('no edita encuestas', updateDoc(doc(d, 'encuestas', 'semilla'), { puntuacion: 5 }));
  await falla('no borra encuestas', deleteDoc(doc(d, 'encuestas', 'semilla')));
  await pasa('pregunta si el folio ya respondió', getDoc(doc(d, 'encuestas_respondidas', 'NV-0123')));
  await pasa('marca el folio respondido', setDoc(doc(d, 'encuestas_respondidas', 'NV-0123'), { pedidoId: 'NV-0123', timestamp: 1 }));
  await falla('no marca un folio con otro id', setDoc(doc(d, 'encuestas_respondidas', 'NV-9999'), { pedidoId: 'NV-0000', timestamp: 1 }));
  await falla('no mete campos de más en la marca', setDoc(doc(d, 'encuestas_respondidas', 'NV-8888'), { pedidoId: 'NV-8888', timestamp: 1, admin: true }));
  await falla('no reescribe la marca', setDoc(doc(d, 'encuestas_respondidas', 'NV-0123'), { pedidoId: 'NV-0123', timestamp: 2 }));
  await pasa('lote: encuesta + marca juntas (como lo hará la página)', (async () => {
    const b = writeBatch(d);
    b.set(doc(collection(d, 'encuestas')), Object.assign({}, buena, { pedidoId: 'NV-5555' }));
    b.set(doc(d, 'encuestas_respondidas', 'NV-5555'), { pedidoId: 'NV-5555', timestamp: 3 });
    await b.commit();
  })());
  const st = ctxStaff('josemanuel').firestore();
  await pasa('el CRM lee encuestas por fecha', getDocs(collection(st, 'encuestas')));
}

// ── 6. Storage ──
console.log('\n6) Storage (constancias fiscales)');
{
  const pdf = 'JVBERi0xLjQK';
  const s = (ctx) => ctx.storage();
  await pasa('Ivette sube constancia de cliente', uploadString(ref(s(ctxStaff('ivette')), 'fiscal/clientes/c1/csf.pdf'), pdf, 'base64'));
  await pasa('Erika lee constancia de cliente', getBytes(ref(s(ctxStaff('erika')), 'fiscal/clientes/c1/csf.pdf')));
  await falla('Ivette NO sube a razones_sociales', uploadString(ref(s(ctxStaff('ivette')), 'fiscal/razones_sociales/JMG/csf.pdf'), pdf, 'base64'));
  await pasa('Viri sube a razones_sociales', uploadString(ref(s(ctxStaff('viridiana')), 'fiscal/razones_sociales/JMG/csf.pdf'), pdf, 'base64'));
  await pasa('Ivette lee razones_sociales', getBytes(ref(s(ctxStaff('ivette')), 'fiscal/razones_sociales/JMG/csf.pdf')));
  for (const [q, ctx] of Object.entries(intrusos)) {
    await falla(q + ' lee constancia cliente', getBytes(ref(s(ctx), 'fiscal/clientes/c1/csf.pdf')));
    await falla(q + ' lee razones_sociales', getBytes(ref(s(ctx), 'fiscal/razones_sociales/JMG/csf.pdf')));
    await falla(q + ' sube archivo', uploadString(ref(s(ctx), 'fiscal/clientes/c1/hack.pdf'), pdf, 'base64'));
    await falla(q + ' sube en ruta libre', uploadString(ref(s(ctx), 'cualquier/cosa.txt'), 'hola'));
  }
  await falla('personal no sube en ruta no declarada', uploadString(ref(s(ctxStaff('josemanuel')), 'otra/cosa.txt'), 'hola'));
}

// ── 7. Integraciones Shopify / Stripe ──
console.log('\n7) Pedidos en línea, pago de cotizaciones, bitácora y config de integraciones');
{
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'pedidos_online', 'shopify_1'), { canal: 'shopify', status: 'PAGADO_POR_ENVIAR', total: 2100, vistoPor: null, pedidoCRMId: null });
    await setDoc(doc(d, 'cotizaciones', 'cot_pagada'), { folio: 9, total: 1500, status: 'pendiente', pagoOnline: { estado: 'LINK_ENVIADO', monto: 1750 } });
    await setDoc(doc(d, 'webhook_eventos', 'stripe_evt_1'), { fuente: 'stripe' });
    await setDoc(doc(d, 'config_integraciones', 'general'), { umbralEnvioGratis: 2000, tarifaFlete: 250 });
  });
  const iv = ctxStaff('ivette').firestore();
  const jm = ctxStaff('josemanuel').firestore();

  // pedidos_online
  await pasa('Ivette lista pedidos en línea', getDocs(collection(iv, 'pedidos_online')));
  await pasa('Ivette marca visto', updateDoc(doc(iv, 'pedidos_online', 'shopify_1'), { vistoPor: 'Ivette', vistoEn: 1 }));
  await falla('Ivette NO crea pedido en línea falso', setDoc(doc(iv, 'pedidos_online', 'falso'), { canal: 'shopify', status: 'PAGADO_POR_ENVIAR', total: 1 }));
  await falla('Ivette NO cambia el total', updateDoc(doc(iv, 'pedidos_online', 'shopify_1'), { total: 1 }));
  await falla('Ivette NO pone estatus inventado', updateDoc(doc(iv, 'pedidos_online', 'shopify_1'), { status: 'REGALADO' }));
  await falla('Ivette NO borra pedido en línea', deleteDoc(doc(iv, 'pedidos_online', 'shopify_1')));
  await pasa('Ivette lo convierte a NV', updateDoc(doc(iv, 'pedidos_online', 'shopify_1'), { status: 'CONVERTIDO', pedidoCRMId: 'abc', convertidoPor: 'Ivette', convertidoEn: 2 }));
  await falla('Director tampoco crea pedidos en línea a mano', setDoc(doc(jm, 'pedidos_online', 'falso2'), { status: 'PAGADO_POR_ENVIAR' }));

  // cotizaciones.pagoOnline solo lo escriben las funciones
  await pasa('Ivette crea cotización normal', addDoc(collection(iv, 'cotizaciones'), { folio: 10, total: 100, status: 'pendiente' }));
  await falla('Ivette NO crea cotización ya "pagada"', addDoc(collection(iv, 'cotizaciones'), { folio: 11, total: 100, status: 'pendiente', pagoOnline: { estado: 'PAGADA' } }));
  await pasa('Ivette cambia status de cotización con link', updateDoc(doc(iv, 'cotizaciones', 'cot_pagada'), { status: 'contactado' }));
  await falla('Ivette NO marca la cotización PAGADA a mano', updateDoc(doc(iv, 'cotizaciones', 'cot_pagada'), { 'pagoOnline.estado': 'PAGADA' }));
  // editar una cotización (cliente que no sabe el volumen): productos, total, historial; pagoOnline intacto
  await pasa('Ivette edita cotización con link (productos, total, historial) sin tocar pagoOnline', updateDoc(doc(iv, 'cotizaciones', 'cot_pagada'), { productos: [{ desc: 'X', cant: 2, precio: 10, imp: 20, clave: '' }], subtotal: 20, descuento: 0, total: 20, fecha: '16/12/2026', fechaOriginal: '10/12/2026', editadoPor: 'Ivette', editadoEl: 5, ediciones: 1, historialEdiciones: [{ ms: 1, por: 'Ivette', total: 1500, productos: [] }] }));
  await falla('Editar cotización NO puede de paso cambiar pagoOnline', updateDoc(doc(iv, 'cotizaciones', 'cot_pagada'), { total: 30, ediciones: 2, pagoOnline: { estado: 'LINK_ENVIADO', monto: 1 } }));
  await pasa('Director también edita cotización', updateDoc(doc(jm, 'cotizaciones', 'cot_pagada'), { total: 40, ediciones: 2, editadoPor: 'Jose Manuel', editadoEl: 6 }));
  await falla('Director tampoco marca PAGADA a mano', updateDoc(doc(jm, 'cotizaciones', 'cot_pagada'), { pagoOnline: { estado: 'PAGADA' } }));

  // bitácora y config
  await pasa('Director lee bitácora de webhooks', getDoc(doc(jm, 'webhook_eventos', 'stripe_evt_1')));
  await falla('Ivette NO lee bitácora de webhooks', getDoc(doc(iv, 'webhook_eventos', 'stripe_evt_1')));
  await falla('Director NO escribe bitácora', setDoc(doc(jm, 'webhook_eventos', 'x'), { a: 1 }));
  await pasa('Ivette lee config de flete', getDoc(doc(iv, 'config_integraciones', 'general')));
  await falla('Ivette NO cambia la tarifa de flete', updateDoc(doc(iv, 'config_integraciones', 'general'), { tarifaFlete: 0 }));
  await pasa('Director cambia la tarifa de flete', updateDoc(doc(jm, 'config_integraciones', 'general'), { tarifaFlete: 300 }));

  for (const [q, ctx] of Object.entries(intrusos)) {
    const d = ctx.firestore();
    await falla(q + ' lee pedidos en línea', getDocs(collection(d, 'pedidos_online')));
    await falla(q + ' lee config de integraciones', getDoc(doc(d, 'config_integraciones', 'general')));
    await falla(q + ' marca visto un pedido en línea', updateDoc(doc(d, 'pedidos_online', 'shopify_1'), { vistoPor: 'x' }));
  }
}

// ── 8. Registro de turnos (entrada y salida del personal) ──
console.log('\n8) Registro de turnos: se crea una vez, se cierra una vez, no se edita ni se borra');
{
  const iv = ctxStaff('ivette').firestore();
  const er = ctxStaff('erika').firestore();
  const jm = ctxStaff('josemanuel').firestore();
  const vi = ctxStaff('viridiana').firestore();
  const entrada = (n) => ({ empleadoId: '1111', empleado: 'Ivette', rol: 'Ventas', email: n + DOM, fecha: '2026-12-13', inicioMs: Date.now(), inicioServidor: serverTimestamp(), estado: 'abierto', finMs: null, finServidor: null, cierreDeclarado: false, nota: '' });
  const cierre = () => ({ estado: 'cerrado', finMs: Date.now(), finServidor: serverTimestamp(), cierreDeclarado: false });

  // crear entrada
  await pasa('Ivette registra SU entrada', setDoc(doc(iv, 'registro_turnos', 'iv1'), entrada('ivette')));
  await pasa('Erika registra SU entrada', setDoc(doc(er, 'registro_turnos', 'er1'), { ...entrada('erika'), empleadoId: '2222', empleado: 'Erika', rol: 'Compras' }));
  await falla('Ivette NO registra entrada a nombre de Erika', setDoc(doc(iv, 'registro_turnos', 'falso1'), entrada('erika')));
  await falla('Entrada con hora inventada (no del servidor)', setDoc(doc(iv, 'registro_turnos', 'falso2'), { ...entrada('ivette'), inicioServidor: Timestamp.fromMillis(1000) }));
  await falla('Entrada que nace ya cerrada', setDoc(doc(iv, 'registro_turnos', 'falso3'), { ...entrada('ivette'), estado: 'cerrado' }));
  await falla('Entrada con salida ya puesta', setDoc(doc(iv, 'registro_turnos', 'falso4'), { ...entrada('ivette'), finMs: 5 }));
  await falla('Entrada con campo extra', setDoc(doc(iv, 'registro_turnos', 'falso5'), { ...entrada('ivette'), horasExtra: 9 }));
  await pasa('Entrada con nota del motivo (la manda Flota)', setDoc(doc(iv, 'registro_turnos', 'iv2'), { ...entrada('ivette'), nota: 'Entrada registrada al iniciar el turno de Flota' }));
  await pasa('Cierre con nota del motivo (corte de caja)', updateDoc(doc(iv, 'registro_turnos', 'iv2'), { ...cierre(), nota: 'Cerrado al enviar el corte de caja' }));

  // leer
  await pasa('Ivette lee su turno', getDoc(doc(iv, 'registro_turnos', 'iv1')));
  await pasa('Ivette lista SOLO los suyos', getDocs(query(collection(iv, 'registro_turnos'), where('email', '==', 'ivette' + DOM))));
  await pasa('Ivette busca su turno abierto', getDocs(query(collection(iv, 'registro_turnos'), where('email', '==', 'ivette' + DOM), where('estado', '==', 'abierto'))));
  await falla('Ivette NO lee el turno de Erika', getDoc(doc(iv, 'registro_turnos', 'er1')));
  await falla('Ivette NO lista todos', getDocs(collection(iv, 'registro_turnos')));
  await pasa('Director lista todos por fecha', getDocs(query(collection(jm, 'registro_turnos'), where('fecha', '>=', '2026-12-01'), where('fecha', '<=', '2026-12-31'))));
  await pasa('Gerencia lee el turno de Ivette', getDoc(doc(vi, 'registro_turnos', 'iv1')));

  // cerrar
  await falla('Ivette NO cierra el turno de Erika', updateDoc(doc(iv, 'registro_turnos', 'er1'), cierre()));
  await falla('Director NO cierra el turno de otra persona', updateDoc(doc(jm, 'registro_turnos', 'iv1'), cierre()));
  await falla('Cerrar con hora de salida inventada', updateDoc(doc(iv, 'registro_turnos', 'iv1'), { ...cierre(), finServidor: Timestamp.fromMillis(1000) }));
  await falla('Cerrar cambiando la hora de entrada', updateDoc(doc(iv, 'registro_turnos', 'iv1'), { ...cierre(), inicioMs: 1 }));
  await falla('Cerrar cambiando de quién es', updateDoc(doc(iv, 'registro_turnos', 'iv1'), { ...cierre(), email: 'erika' + DOM }));
  await falla('"Cerrar" dejándolo abierto', updateDoc(doc(iv, 'registro_turnos', 'iv1'), { ...cierre(), estado: 'abierto' }));
  await pasa('Ivette cierra SU turno', updateDoc(doc(iv, 'registro_turnos', 'iv1'), cierre()));

  // ya cerrado: nadie lo toca
  await falla('Turno cerrado no se reabre', updateDoc(doc(iv, 'registro_turnos', 'iv1'), { estado: 'abierto' }));
  await falla('Turno cerrado no se cierra otra vez con otra hora', updateDoc(doc(iv, 'registro_turnos', 'iv1'), cierre()));
  await falla('Director NO edita un turno cerrado', updateDoc(doc(jm, 'registro_turnos', 'iv1'), { nota: 'corregido' }));
  await falla('Ivette NO borra su turno', deleteDoc(doc(iv, 'registro_turnos', 'iv1')));
  await falla('Director NO borra turnos', deleteDoc(doc(jm, 'registro_turnos', 'iv1')));
  await falla('Gerencia NO borra turnos', deleteDoc(doc(vi, 'registro_turnos', 'er1')));

  // cierre declarado (se le olvidó cerrar): solo cambian los campos de cierre
  await pasa('Erika cierra declarando su hora de salida', updateDoc(doc(er, 'registro_turnos', 'er1'), { estado: 'cerrado', finMs: Date.now() - 3600000, finServidor: serverTimestamp(), cierreDeclarado: true, nota: 'Olvidé cerrar' }));

  for (const [q, ctx] of Object.entries(intrusos)) {
    const d = ctx.firestore();
    await falla(q + ' lee turnos', getDoc(doc(d, 'registro_turnos', 'iv1')));
    await falla(q + ' lista turnos', getDocs(collection(d, 'registro_turnos')));
    await falla(q + ' crea turnos', setDoc(doc(d, 'registro_turnos', 'x'), entrada('ivette')));
  }
}

console.log('\n9) Teléfonos de la empresa: ligados a su operador; solo Director/Gerencia los autorizan; el turno del operador pide SU teléfono activo y ubicación');
{
  const TEL_FR = 'telefono-francisco-activo-0001';
  const TEL_AG = 'telefono-agustin-activo-00002';
  const TEL_CA = 'telefono-carlos-activo-000003';
  const TEL_REV = 'telefono-francisco-revocado-04';
  const TEL_VIEJO = 'telefono-sin-operador-legacy-5';   // autorizado antes de ligar teléfonos a operadores
  const TEL_VIEJO2 = 'telefono-sin-operador-legacy-6';
  const base = { activo: true, autorizadoPor: 'Jose Manuel', autorizadoEmail: 'josemanuel' + DOM, autorizadoMs: 1 };
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'dispositivos_empresa', TEL_FR), { ...base, nombre: 'Flota Francisco', operadorId: '3333', operadorEmail: 'francisco' + DOM });
    await setDoc(doc(d, 'dispositivos_empresa', TEL_AG), { ...base, nombre: 'Flota Agustín', operadorId: '4444', operadorEmail: 'agustin' + DOM });
    await setDoc(doc(d, 'dispositivos_empresa', TEL_CA), { ...base, nombre: 'Flota Carlos', operadorId: '5555', operadorEmail: 'carlos' + DOM });
    await setDoc(doc(d, 'dispositivos_empresa', TEL_REV), { ...base, nombre: 'Teléfono viejo', activo: false, operadorId: '3333', operadorEmail: 'francisco' + DOM });
    await setDoc(doc(d, 'dispositivos_empresa', TEL_VIEJO), { ...base, nombre: 'Primer teléfono' });
    await setDoc(doc(d, 'dispositivos_empresa', TEL_VIEJO2), { ...base, nombre: 'Segundo teléfono' });
  });
  const jm = ctxStaff('josemanuel').firestore();
  const vi = ctxStaff('viridiana').firestore();
  const iv = ctxStaff('ivette').firestore();
  const fr = ctxStaff('francisco').firestore();
  const ag = ctxStaff('agustin').firestore();
  const ca = ctxStaff('carlos').firestore();
  const er = ctxStaff('erika').firestore();
  const alta = (quien, extra) => ({ nombre: 'Flota Nuevo', activo: true, operadorId: '3333', operadorEmail: 'francisco' + DOM, autorizadoPor: 'Admin', autorizadoEmail: quien + DOM, autorizadoEl: serverTimestamp(), autorizadoMs: Date.now(), agente: 'Chrome', ...(extra || {}) });
  const NUEVO = 'telefono-empresa-nuevo-000003';

  // altas: solo Director y Gerencia, siempre ligadas a un operador
  await pasa('Director autoriza un teléfono para Francisco', setDoc(doc(jm, 'dispositivos_empresa', NUEVO), alta('josemanuel')));
  await pasa('Gerencia autoriza un teléfono para Agustín', setDoc(doc(vi, 'dispositivos_empresa', 'telefono-empresa-viri-000004'), alta('viridiana', { operadorId: '4444', operadorEmail: 'agustin' + DOM })));
  await falla('Ivette NO autoriza teléfonos', setDoc(doc(iv, 'dispositivos_empresa', 'telefono-empresa-falso-ivette'), alta('ivette')));
  await falla('Francisco NO se autoriza su propio teléfono', setDoc(doc(fr, 'dispositivos_empresa', 'telefono-empresa-falso-fran'), alta('francisco')));
  await falla('Erika NO autoriza teléfonos', setDoc(doc(er, 'dispositivos_empresa', 'telefono-empresa-falso-erika'), alta('erika')));
  await falla('Alta a nombre de otra persona', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-falso-nom1'), alta('viridiana')));
  await falla('Alta con fecha inventada (no del servidor)', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-falso-fec1'), alta('josemanuel', { autorizadoEl: Timestamp.fromMillis(1000) })));
  await falla('Alta que nace revocada', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-falso-rev1'), alta('josemanuel', { activo: false })));
  await falla('Alta con campo extra', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-falso-ext1'), alta('josemanuel', { rol: 'Operador' })));
  await falla('Alta sin nombre', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-falso-nom2'), alta('josemanuel', { nombre: '' })));
  await falla('Alta con nombre larguísimo', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-falso-nom3'), alta('josemanuel', { nombre: 'x'.repeat(41) })));
  await falla('Alta con id corto (adivinable)', setDoc(doc(jm, 'dispositivos_empresa', 'abc'), alta('josemanuel')));
  await falla('Alta sin operador', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-sin-op-0001'), (() => { const x = alta('josemanuel'); delete x.operadorId; delete x.operadorEmail; return x; })()));
  await falla('Alta con id de Francisco y correo de Agustín', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-mezcla-001'), alta('josemanuel', { operadorId: '3333', operadorEmail: 'agustin' + DOM })));
  await falla('Alta ligada a Ivette (no es operadora)', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-ivette-001'), alta('josemanuel', { operadorId: '1111', operadorEmail: 'ivette' + DOM })));
  await falla('Alta ligada a un correo cualquiera', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-hack-00001'), alta('josemanuel', { operadorId: '3333', operadorEmail: 'hacker@gmail.com' })));
  // número de línea (solo para reconocer el teléfono; opcional; 10 dígitos)
  await pasa('Alta con número de línea de 10 dígitos', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-ok-01'), alta('josemanuel', { linea: '5512345678' })));
  await falla('Alta con número de línea con letras', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-mal-01'), alta('josemanuel', { linea: '56106184ab' })));
  await falla('Alta con número de 9 dígitos', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-mal-02'), alta('josemanuel', { linea: '561061845' })));
  await falla('Alta con número de 11 dígitos', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-mal-03'), alta('josemanuel', { linea: '55123456781' })));
  await falla('Alta con número con espacios o guiones', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-mal-04'), alta('josemanuel', { linea: '56-1061-8450' })));
  await falla('Alta con número que no es texto', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-mal-05'), alta('josemanuel', { linea: 5512345678 })));
  await falla('Alta con número vacío', setDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-linea-mal-06'), alta('josemanuel', { linea: '' })));

  // lectura: cada quien comprueba el suyo por id; solo admin lista
  await pasa('Francisco comprueba su teléfono por id', getDoc(doc(fr, 'dispositivos_empresa', TEL_FR)));
  await pasa('Ivette comprueba un teléfono por id', getDoc(doc(iv, 'dispositivos_empresa', TEL_FR)));
  await pasa('Director lista los teléfonos', getDocs(collection(jm, 'dispositivos_empresa')));
  await pasa('Gerencia lista los teléfonos', getDocs(collection(vi, 'dispositivos_empresa')));
  await falla('Francisco NO lista los teléfonos', getDocs(collection(fr, 'dispositivos_empresa')));
  await falla('Ivette NO lista los teléfonos', getDocs(collection(iv, 'dispositivos_empresa')));

  // revocar / reactivar / renombrar / reasignar: solo admin
  await pasa('Director revoca un teléfono', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { activo: false, revocadoPor: 'Jose Manuel', revocadoEl: serverTimestamp() }));
  await pasa('Gerencia reactiva un teléfono', updateDoc(doc(vi, 'dispositivos_empresa', NUEVO), { activo: true }));
  await pasa('Director renombra un teléfono', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { nombre: 'Flota Francisco 2', modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await pasa('Director agrega el número de línea a un teléfono', updateDoc(doc(jm, 'dispositivos_empresa', TEL_AG), { linea: '5512345678', modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await pasa('Gerencia cambia el número de línea', updateDoc(doc(vi, 'dispositivos_empresa', TEL_AG), { linea: '5587654321', modificadoPor: 'Viridiana', modificadoEl: serverTimestamp() }));
  await falla('Cambiar el número a uno inválido', updateDoc(doc(jm, 'dispositivos_empresa', TEL_AG), { linea: '123', modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await falla('Cambiar el número a texto con letras', updateDoc(doc(jm, 'dispositivos_empresa', TEL_AG), { linea: 'no-es-un-numero', modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await falla('Cambiar el número con fecha de modificación inventada', updateDoc(doc(jm, 'dispositivos_empresa', TEL_AG), { linea: '5512345678', modificadoEl: Timestamp.fromMillis(1000) }));
  await falla('Agustín NO le pone número a su teléfono', updateDoc(doc(ag, 'dispositivos_empresa', TEL_AG), { linea: '5512345678' }));
  await falla('Ivette NO le pone número a un teléfono', updateDoc(doc(iv, 'dispositivos_empresa', TEL_AG), { linea: '5512345678' }));
  await pasa('Con número puesto, el teléfono sigue sirviendo para el turno (el número no cambia nada)', setDoc(doc(ag, 'registro_turnos', 'op-ag-linea'), { empleadoId: '4444', empleado: 'Agustín', rol: 'Operador', email: 'agustin' + DOM, fecha: '2026-12-14', inicioMs: Date.now(), inicioServidor: serverTimestamp(), estado: 'abierto', finMs: null, finServidor: null, cierreDeclarado: false, nota: '', dispositivoId: TEL_AG, ubicacion: { lat: 19.3951, lng: -99.1021, precisionM: 25, ms: Date.now() } }));
  await pasa('Director reasigna el teléfono a Agustín', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { operadorId: '4444', operadorEmail: 'agustin' + DOM, modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await pasa('Después de editar, se puede revocar otra vez', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { activo: false, revocadoPor: 'Jose Manuel', revocadoEl: serverTimestamp() }));
  await falla('Reasignar con id de Carlos y correo de Francisco', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { operadorId: '5555', operadorEmail: 'francisco' + DOM, modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await falla('Reasignar a Ivette', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { operadorId: '1111', operadorEmail: 'ivette' + DOM, modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await falla('Renombrar con nombre larguísimo', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { nombre: 'x'.repeat(41), modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await falla('Renombrar con nombre vacío', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { nombre: '', modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await falla('Editar con fecha de modificación inventada', updateDoc(doc(jm, 'dispositivos_empresa', NUEVO), { nombre: 'Otro', modificadoEl: Timestamp.fromMillis(1000) }));
  await falla('Francisco NO se reasigna ni reactiva su teléfono', updateDoc(doc(fr, 'dispositivos_empresa', TEL_REV), { activo: true }));
  await falla('Francisco NO le cambia el operador a su teléfono', updateDoc(doc(fr, 'dispositivos_empresa', TEL_FR), { operadorId: '4444', operadorEmail: 'agustin' + DOM }));
  await falla('Ivette NO revoca', updateDoc(doc(iv, 'dispositivos_empresa', TEL_FR), { activo: false }));
  await falla('Admin NO cambia a quién autorizó', updateDoc(doc(jm, 'dispositivos_empresa', TEL_FR), { autorizadoPor: 'Otro' }));
  await falla('Admin NO pone un valor raro en activo', updateDoc(doc(jm, 'dispositivos_empresa', TEL_FR), { activo: 'si' }));
  await falla('Admin NO agrega campos nuevos', updateDoc(doc(jm, 'dispositivos_empresa', TEL_FR), { rol: 'x' }));
  await falla('Director NO borra teléfonos', deleteDoc(doc(jm, 'dispositivos_empresa', TEL_FR)));
  await falla('Gerencia NO borra teléfonos', deleteDoc(doc(vi, 'dispositivos_empresa', TEL_FR)));
  // el teléfono de antes (sin operador) se puede asignar y también revocar sin asignarlo
  await pasa('Director asigna a Carlos el teléfono que no tenía operador', updateDoc(doc(jm, 'dispositivos_empresa', TEL_VIEJO), { operadorId: '5555', operadorEmail: 'carlos' + DOM, modificadoPor: 'Jose Manuel', modificadoEl: serverTimestamp() }));
  await pasa('Director revoca un teléfono sin operador', updateDoc(doc(jm, 'dispositivos_empresa', TEL_VIEJO2), { activo: false, revocadoPor: 'Jose Manuel', revocadoEl: serverTimestamp() }));
  await falla('Asignar el teléfono viejo a medias (solo el id)', updateDoc(doc(jm, 'dispositivos_empresa', 'telefono-empresa-viri-000004'), { operadorId: '5555' }));

  // ubicación del negocio: solo Dirección
  const centro = { lat: 19.3951, lng: -99.1021, precisionM: 18, fijadaPor: 'Jose Manuel', fijadaMs: Date.now() };
  await pasa('Director fija la ubicación del negocio', setDoc(doc(jm, 'config_negocio', 'ubicacion'), centro));
  await pasa('Gerencia lee la ubicación del negocio', getDoc(doc(vi, 'config_negocio', 'ubicacion')));
  await falla('Ivette NO lee la ubicación del negocio', getDoc(doc(iv, 'config_negocio', 'ubicacion')));
  await falla('Francisco NO lee la ubicación del negocio', getDoc(doc(fr, 'config_negocio', 'ubicacion')));
  await falla('Francisco NO cambia la ubicación del negocio', setDoc(doc(fr, 'config_negocio', 'ubicacion'), centro));
  await falla('Erika NO cambia la ubicación del negocio', setDoc(doc(er, 'config_negocio', 'ubicacion'), centro));

  // turnos de operadores: SU teléfono activo + ubicación válida
  const ub = (extra) => ({ lat: 19.3951, lng: -99.1021, precisionM: 25, ms: Date.now(), ...(extra || {}) });
  const entradaOp = (n, nombre, extra) => ({ empleadoId: '3333', empleado: nombre, rol: 'Operador', email: n + DOM, fecha: '2026-12-14', inicioMs: Date.now(), inicioServidor: serverTimestamp(), estado: 'abierto', finMs: null, finServidor: null, cierreDeclarado: false, nota: '', ...(extra || {}) });
  await pasa('Francisco registra entrada con SU teléfono y ubicación', setDoc(doc(fr, 'registro_turnos', 'op-fr-1'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: ub() })));
  await pasa('Agustín registra entrada con SU teléfono y ubicación', setDoc(doc(ag, 'registro_turnos', 'op-ag-1'), entradaOp('agustin', 'Agustín', { dispositivoId: TEL_AG, ubicacion: ub() })));
  await pasa('Carlos registra entrada con SU teléfono y ubicación', setDoc(doc(ca, 'registro_turnos', 'op-ca-1'), entradaOp('carlos', 'Carlos', { dispositivoId: TEL_CA, ubicacion: ub() })));
  await pasa('Carlos con el teléfono que le asignaron después', setDoc(doc(ca, 'registro_turnos', 'op-ca-2'), entradaOp('carlos', 'Carlos', { dispositivoId: TEL_VIEJO, ubicacion: ub({ lat: 19, lng: -99 }) })));
  await falla('Agustín con el teléfono de Francisco', setDoc(doc(ag, 'registro_turnos', 'op-ag-2'), entradaOp('agustin', 'Agustín', { dispositivoId: TEL_FR, ubicacion: ub() })));
  await falla('Carlos con el teléfono de Agustín', setDoc(doc(ca, 'registro_turnos', 'op-ca-3'), entradaOp('carlos', 'Carlos', { dispositivoId: TEL_AG, ubicacion: ub() })));
  await falla('Francisco con teléfono sin operador asignado', setDoc(doc(fr, 'registro_turnos', 'op-fr-8'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_VIEJO2, ubicacion: ub() })));
  await falla('Operador sin teléfono de la empresa (personal)', setDoc(doc(fr, 'registro_turnos', 'op-fr-2'), entradaOp('francisco', 'Francisco', { ubicacion: ub() })));
  await falla('Operador con teléfono revocado', setDoc(doc(fr, 'registro_turnos', 'op-fr-3'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_REV, ubicacion: ub() })));
  await falla('Operador con teléfono que no existe', setDoc(doc(fr, 'registro_turnos', 'op-fr-4'), entradaOp('francisco', 'Francisco', { dispositivoId: 'telefono-inventado-0000000009', ubicacion: ub() })));
  await falla('Operador con id demasiado corto', setDoc(doc(fr, 'registro_turnos', 'op-fr-5'), entradaOp('francisco', 'Francisco', { dispositivoId: 'abc', ubicacion: ub() })));
  await falla('Operador con dispositivoId que no es texto', setDoc(doc(fr, 'registro_turnos', 'op-fr-6'), entradaOp('francisco', 'Francisco', { dispositivoId: 12345678901234567890, ubicacion: ub() })));
  await falla('Operador con dispositivoId vacío', setDoc(doc(fr, 'registro_turnos', 'op-fr-7'), entradaOp('francisco', 'Francisco', { dispositivoId: '', ubicacion: ub() })));
  // ubicación
  await falla('Operador SIN ubicación', setDoc(doc(fr, 'registro_turnos', 'op-fr-u1'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR })));
  await falla('Operador con ubicación nula', setDoc(doc(fr, 'registro_turnos', 'op-fr-u2'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: null })));
  await falla('Operador con ubicación vacía', setDoc(doc(fr, 'registro_turnos', 'op-fr-u3'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: {} })));
  await falla('Operador con ubicación en texto', setDoc(doc(fr, 'registro_turnos', 'op-fr-u4'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: '19.39,-99.10' })));
  await falla('Ubicación con latitud imposible (95)', setDoc(doc(fr, 'registro_turnos', 'op-fr-u5'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: ub({ lat: 95 }) })));
  await falla('Ubicación con longitud imposible (-200)', setDoc(doc(fr, 'registro_turnos', 'op-fr-u6'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: ub({ lng: -200 }) })));
  await falla('Ubicación con latitud en texto', setDoc(doc(fr, 'registro_turnos', 'op-fr-u7'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: ub({ lat: '19.39' }) })));
  await falla('Ubicación con llave extra', setDoc(doc(fr, 'registro_turnos', 'op-fr-u8'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: ub({ altitud: 2240 }) })));
  await falla('Ubicación sin precisión', setDoc(doc(fr, 'registro_turnos', 'op-fr-u9'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: { lat: 19.3951, lng: -99.1021, ms: Date.now() } })));
  await falla('Ubicación con precisión negativa', setDoc(doc(fr, 'registro_turnos', 'op-fr-ua'), entradaOp('francisco', 'Francisco', { dispositivoId: TEL_FR, ubicacion: ub({ precisionM: -5 }) })));
  await pasa('Operador cierra su turno (el cierre no pide teléfono ni ubicación)', updateDoc(doc(fr, 'registro_turnos', 'op-fr-1'), { estado: 'cerrado', finMs: Date.now(), finServidor: serverTimestamp(), cierreDeclarado: false, nota: 'Cerrado al finalizar el turno de Flota' }));
  await falla('Operador NO cambia el teléfono de su turno al cerrar', updateDoc(doc(ag, 'registro_turnos', 'op-ag-1'), { estado: 'cerrado', finMs: Date.now(), finServidor: serverTimestamp(), cierreDeclarado: false, dispositivoId: TEL_REV }));
  await falla('Operador NO cambia la ubicación de su turno al cerrar', updateDoc(doc(ca, 'registro_turnos', 'op-ca-1'), { estado: 'cerrado', finMs: Date.now(), finServidor: serverTimestamp(), cierreDeclarado: false, ubicacion: ub({ lat: 19.5 }) }));

  // quien NO es operador sigue igual: con o sin el campo
  const entradaIv = (extra) => ({ empleadoId: '1111', empleado: 'Ivette', rol: 'Ventas', email: 'ivette' + DOM, fecha: '2026-12-14', inicioMs: Date.now(), inicioServidor: serverTimestamp(), estado: 'abierto', finMs: null, finServidor: null, cierreDeclarado: false, nota: '', ...(extra || {}) });
  await pasa('Ivette registra entrada sin teléfono ni ubicación (no es operadora)', setDoc(doc(iv, 'registro_turnos', 'ivx-1'), entradaIv()));
  await pasa('Erika registra entrada sin teléfono ni ubicación', setDoc(doc(er, 'registro_turnos', 'erx-1'), { ...entradaIv(), empleadoId: '2222', empleado: 'Erika', rol: 'Compras', email: 'erika' + DOM }));
}

await env.cleanup();
console.log('\nRESULTADO: ' + ok + ' pruebas correctas · ' + mal + ' fallidas');
process.exit(mal ? 1 : 0);
