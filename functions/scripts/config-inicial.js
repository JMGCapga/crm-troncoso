// Crea config_integraciones/general con los valores base, sin pisar lo que ya exista.
// Correr en Cloud Shell:  node scripts/config-inicial.js
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
initializeApp({ projectId: process.env.GOOGLE_CLOUD_PROJECT || 'troncoso--sistema' });
const ref = getFirestore().collection('config_integraciones').doc('general');
ref.get().then(async (d) => {
  const base = { umbralEnvioGratis: 2000, tarifaFlete: null, cpRangosZM: [], cpSueltosZM: [], rsVentasEnLinea: 'JMG' };
  const actual = d.exists ? d.data() : {};
  const faltan = Object.fromEntries(Object.entries(base).filter(([k]) => !(k in actual)));
  await ref.set(faltan, { merge: true });
  console.log('config_integraciones/general listo:', JSON.stringify(Object.assign({}, base, actual)));
}).catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
