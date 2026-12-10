// Verificación de la firma de los webhooks de Shopify: HMAC-SHA256 (base64) del cuerpo crudo
const crypto = require('crypto');

function firmaShopifyValida(rawBody, hmacHeader, secreto) {
  if (!rawBody || !hmacHeader || !secreto) return false;
  const calculado = crypto.createHmac('sha256', secreto).update(rawBody).digest();
  const recibido = Buffer.from(String(hmacHeader), 'base64');
  return recibido.length === calculado.length && crypto.timingSafeEqual(recibido, calculado);
}

module.exports = { firmaShopifyValida };
