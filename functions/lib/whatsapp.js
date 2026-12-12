// ════ WhatsApp Cloud API (Meta Graph) — cliente mínimo ════
// Secretos: WHATSAPP_TOKEN (token de sistema), WHATSAPP_APP_SECRET (firma de webhooks),
// WHATSAPP_VERIFY_TOKEN (verificación del webhook). El ID del número va en config_integraciones.

const crypto = require('crypto');

const GRAPH = 'https://graph.facebook.com/v25.0';

// Firma X-Hub-Signature-256 = 'sha256=' + HMAC_SHA256(appSecret, rawBody)
function firmaMetaValida(rawBody, header, appSecret) {
  if (!rawBody || !header || !appSecret) return false;
  const esperado = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(String(header));
  const b = Buffer.from(esperado);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Extrae los mensajes entrantes (ignora estados de entrega/lectura)
function mensajesEntrantes(body) {
  const out = [];
  ((body && body.entry) || []).forEach(function (e) {
    (e.changes || []).forEach(function (ch) {
      const v = ch.value || {};
      const contactos = {};
      (v.contacts || []).forEach(function (c) { contactos[c.wa_id] = (c.profile && c.profile.name) || ''; });
      (v.messages || []).forEach(function (m) {
        const base = {
          id: m.id, de: m.from, nombre: contactos[m.from] || '', ts: Number(m.timestamp) * 1000 || Date.now(),
          tipo: m.type, phoneNumberId: v.metadata && v.metadata.phone_number_id, texto: '', mediaId: null, mime: null
        };
        if (m.type === 'text') base.texto = (m.text && m.text.body) || '';
        else if (m.type === 'image') { base.mediaId = m.image.id; base.mime = m.image.mime_type; base.texto = m.image.caption || ''; }
        else if (m.type === 'audio') { base.mediaId = m.audio.id; base.mime = m.audio.mime_type; }
        else if (m.type === 'document') { base.mediaId = m.document.id; base.mime = m.document.mime_type; base.texto = m.document.caption || m.document.filename || ''; }
        else if (m.type === 'location') { base.texto = '[Ubicación] ' + [m.location.name, m.location.address, m.location.latitude + ',' + m.location.longitude].filter(Boolean).join(' · '); }
        else if (m.type === 'button') base.texto = (m.button && m.button.text) || '';
        else if (m.type === 'interactive') {
          const i = m.interactive || {};
          base.texto = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || '';
        } else base.texto = '[' + m.type + ']';
        out.push(base);
      });
    });
  });
  return out;
}

// México: Meta entrega el wa_id como 521XXXXXXXXXX (con el 1 de celular viejo),
// pero para enviar hay que usar 52XXXXXXXXXX o Meta responde "not in allowed list".
function telefonoParaEnviar(tel) {
  const t = String(tel || '').replace(/\D/g, '');
  if (/^521\d{10}$/.test(t)) return '52' + t.slice(3);
  return t;
}

function crearCliente(token, phoneNumberId, fetchFn) {
  const f = fetchFn || fetch;

  async function llamar(url, opciones) {
    const r = await f(url, Object.assign({ headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, opciones || {}));
    const txt = await r.text();
    if (!r.ok) throw new Error('WhatsApp ' + r.status + ': ' + txt.slice(0, 300));
    return txt ? JSON.parse(txt) : {};
  }

  async function enviarTexto(para, texto) {
    const j = await llamar(GRAPH + '/' + phoneNumberId + '/messages', {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: telefonoParaEnviar(para), type: 'text', text: { preview_url: true, body: String(texto).slice(0, 4096) } })
    });
    return (j.messages && j.messages[0] && j.messages[0].id) || null;
  }

  async function marcarLeido(messageId) {
    try {
      await llamar(GRAPH + '/' + phoneNumberId + '/messages', {
        method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: messageId })
      });
    } catch (e) { /* no es crítico */ }
  }

  // Descarga un archivo (foto/audio): primero se pide la URL temporal, luego el binario con el mismo token
  async function descargarMedia(mediaId) {
    const meta = await llamar(GRAPH + '/' + mediaId, { method: 'GET' });
    const r = await f(meta.url, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('Media ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) throw new Error('Archivo muy grande');
    return { buffer: buf, mime: meta.mime_type || 'application/octet-stream' };
  }

  return { enviarTexto, marcarLeido, descargarMedia };
}

// Transcripción de notas de voz con Whisper (OpenAI)
async function transcribirAudio(buffer, mime, openaiKey, fetchFn) {
  const f = fetchFn || fetch;
  const ext = /ogg|opus/.test(mime) ? 'ogg' : /mpeg|mp3/.test(mime) ? 'mp3' : /mp4|m4a|aac/.test(mime) ? 'm4a' : 'ogg';
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime || 'audio/ogg' }), 'nota.' + ext);
  form.append('model', 'whisper-1');
  form.append('language', 'es');
  const r = await f('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + openaiKey }, body: form });
  const txt = await r.text();
  if (!r.ok) throw new Error('Whisper ' + r.status + ': ' + txt.slice(0, 200));
  return (JSON.parse(txt).text || '').trim();
}

// Ventana de servicio de Meta: 24 h desde el último mensaje del cliente
function ventanaRestanteMs(ultimoMensajeClienteMs, ahora) {
  if (!ultimoMensajeClienteMs) return 0;
  return Math.max(0, ultimoMensajeClienteMs + 24 * 3600 * 1000 - (ahora || Date.now()));
}

module.exports = { telefonoParaEnviar, firmaMetaValida, mensajesEntrantes, crearCliente, transcribirAudio, ventanaRestanteMs, GRAPH };
