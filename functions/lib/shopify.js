// ════ Cliente mínimo de la Admin API de Shopify (GraphQL 2026-07) ════
// Acceso: app del Dev Dashboard de la misma organización → client credentials grant.
// El token dura ~24 h; se guarda en memoria de la instancia y se renueva solo.

const crypto = require('crypto');

const TIENDA = '01a272-54.myshopify.com'; // dominio interno (el admin usa el alias materialestroncoso)
const VERSION = '2026-07';

let tokenCache = { valor: null, vence: 0 };

async function obtenerToken(clientId, clientSecret, fetchFn) {
  const f = fetchFn || fetch;
  if (tokenCache.valor && Date.now() < tokenCache.vence) return tokenCache.valor;
  const cuerpo = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret });
  const r = await f('https://' + TIENDA + '/admin/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: cuerpo.toString()
  });
  const txt = await r.text();
  if (!r.ok) throw new Error('Shopify token ' + r.status + ': ' + txt.slice(0, 200));
  const j = JSON.parse(txt);
  const segundos = Number(j.expires_in) || 86399;
  tokenCache = { valor: j.access_token, vence: Date.now() + (segundos - 600) * 1000 };
  return j.access_token;
}

function limpiarCache() { tokenCache = { valor: null, vence: 0 }; }

function crearCliente(clientId, clientSecret, fetchFn) {
  const f = fetchFn || fetch;
  async function gql(query, variables) {
    const token = await obtenerToken(clientId, clientSecret, f);
    const r = await f('https://' + TIENDA + '/admin/api/' + VERSION + '/graphql.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query: query, variables: variables || {} })
    });
    const txt = await r.text();
    if (r.status === 401) limpiarCache();
    if (!r.ok) throw new Error('Shopify API ' + r.status + ': ' + txt.slice(0, 300));
    const j = JSON.parse(txt);
    if (j.errors && j.errors.length) throw new Error('Shopify GraphQL: ' + j.errors.map(function (e) { return e.message; }).join(' | '));
    return j.data;
  }

  // Todas las variantes con SKU (paginado)
  async function listarVariantes() {
    const out = [];
    let cursor = null;
    for (let i = 0; i < 40; i++) {
      const d = await gql(
        'query($c:String){ productVariants(first:100, after:$c){ pageInfo{hasNextPage endCursor} nodes{ id sku price inventoryPolicy ' +
        'product{ id title status } inventoryItem{ id tracked inventoryLevels(first:5){ nodes{ location{ id } quantities(names:["available"]){ name quantity } } } } } } }',
        { c: cursor });
      const pv = d.productVariants;
      pv.nodes.forEach(function (n) { out.push(n); });
      if (!pv.pageInfo.hasNextPage) break;
      cursor = pv.pageInfo.endCursor;
    }
    return out;
  }

  async function ubicacionPrincipal() {
    const d = await gql('{ locations(first:10){ nodes{ id name isActive } } }');
    const activas = d.locations.nodes.filter(function (l) { return l.isActive; });
    if (!activas.length) throw new Error('Shopify no tiene sucursales activas');
    return activas[0];
  }

  async function fijarPrecio(productId, variantId, precio) {
    const d = await gql(
      'mutation($p:ID!,$v:[ProductVariantsBulkInput!]!){ productVariantsBulkUpdate(productId:$p, variants:$v){ userErrors{ field message } } }',
      { p: productId, v: [{ id: variantId, price: Number(precio).toFixed(2) }] });
    const errs = d.productVariantsBulkUpdate.userErrors;
    if (errs.length) throw new Error('Precio: ' + errs.map(function (e) { return e.message; }).join(' | '));
  }

  async function fijarExistencias(lista, locationId, referencia) {
    if (!lista.length) return;
    const key = crypto.createHash('sha256').update(JSON.stringify([lista, referencia])).digest('hex').slice(0, 40) + '-' + Date.now();
    const d = await gql(
      'mutation($i:InventorySetQuantitiesInput!,$k:String!){ inventorySetQuantities(input:$i) @idempotent(key:$k){ userErrors{ field message code } } }',
      {
        k: key,
        i: {
          name: 'available',
          reason: 'correction',
          referenceDocumentUri: 'logistics://crm-troncoso/' + encodeURIComponent(referencia || 'sync'),
          quantities: lista.map(function (x) {
            return { inventoryItemId: x.inventoryItemId, locationId: locationId, quantity: x.cantidad, changeFromQuantity: null };
          })
        }
      });
    const errs = d.inventorySetQuantities.userErrors;
    if (errs.length) throw new Error('Existencias: ' + errs.map(function (e) { return e.message; }).join(' | '));
  }

  // Variante por SKU exacto (la búsqueda de Shopify es por prefijo, se filtra exacto)
  async function variantePorSku(sku) {
    const d = await gql(
      'query($q:String!){ productVariants(first:10, query:$q){ nodes{ id sku price product{ id title status } ' +
      'inventoryItem{ id tracked inventoryLevels(first:5){ nodes{ location{ id } quantities(names:["available"]){ name quantity } } } } } } }',
      { q: 'sku:' + sku });
    return d.productVariants.nodes.filter(function (n) {
      return String(n.sku || '').trim() === String(sku) && !(n.product && n.product.status === 'ARCHIVED');
    });
  }

  return { gql, listarVariantes, variantePorSku, ubicacionPrincipal, fijarPrecio, fijarExistencias };
}

// Cantidad entera que se manda a Shopify (Shopify no acepta decimales)
function cantidadShopify(existencia) {
  const n = Number(existencia) || 0;
  return n >= 0 ? Math.floor(n + 1e-9) : Math.ceil(n - 1e-9);
}

// Disponible actual de una variante en la sucursal dada
function disponibleEn(variante, locationId) {
  const niveles = (variante.inventoryItem && variante.inventoryItem.inventoryLevels && variante.inventoryItem.inventoryLevels.nodes) || [];
  const nv = niveles.find(function (l) { return l.location && l.location.id === locationId; });
  if (!nv) return null;
  const q = (nv.quantities || []).find(function (x) { return x.name === 'available'; });
  return q ? q.quantity : null;
}

// Precio de menudeo (1 pieza) en el CRM: la escala de volumen que cubre 1 unidad; si no hay escalas,
// el precio capturado en la ficha del producto. 0 = sin precio (no se manda a Shopify).
function precioMenudeo(producto, precioVol) {
  const escalas = (precioVol && Array.isArray(precioVol.escalas)) ? precioVol.escalas.slice() : [];
  if (escalas.length) {
    escalas.sort(function (a, b) { return (Number(a.desde) || 0) - (Number(b.desde) || 0); });
    const e = escalas.find(function (x) { return (Number(x.desde) || 0) <= 1 && (x.hasta == null || Number(x.hasta) >= 1); }) || escalas[0];
    const pe = Number(e && e.precio) || 0;
    if (pe > 0) return pe;
  }
  return Number(producto && producto.precio) || 0;
}

// Compara CRM vs Shopify. productos: { clave: {precio, existencia, activo, tipo, descripcion} }
// preciosVol: { clave: {escalas:[{desde,hasta,precio}]} } (colección precios_volumen)
function compararCatalogo(variantes, productos, locationId, opciones, preciosVol) {
  const pv = preciosVol || {};
  const op = Object.assign({ precios: true, existencias: true }, opciones || {});
  const filas = [];
  variantes.forEach(function (v) {
    const sku = String(v.sku || '').trim();
    if (!sku) return;
    if (v.product && v.product.status === 'ARCHIVED') return;
    const p = productos[sku];
    const fila = {
      sku: sku, titulo: v.product ? v.product.title : '', productId: v.product ? v.product.id : null,
      variantId: v.id, inventoryItemId: v.inventoryItem ? v.inventoryItem.id : null,
      tracked: !!(v.inventoryItem && v.inventoryItem.tracked),
      precioShopify: Number(v.price), disponibleShopify: disponibleEn(v, locationId)
    };
    if (!p) { fila.estado = 'SIN_CRM'; filas.push(fila); return; }
    fila.descripcionCRM = p.descripcion || '';
    fila.precioCRM = precioMenudeo(p, pv[sku]);
    fila.existenciaCRM = Number(p.existencia) || 0;
    fila.cantidadCRM = cantidadShopify(p.existencia);
    fila.cambiaPrecio = op.precios && fila.precioCRM > 0 && Math.abs(fila.precioCRM - fila.precioShopify) >= 0.005;
    fila.cambiaExistencia = op.existencias && fila.tracked && p.tipo !== 'servicio' && fila.disponibleShopify !== fila.cantidadCRM;
    fila.estado = (fila.cambiaPrecio || fila.cambiaExistencia) ? 'DIFERENTE' : 'IGUAL';
    filas.push(fila);
  });
  return filas;
}

module.exports = { crearCliente, obtenerToken, limpiarCache, cantidadShopify, disponibleEn, compararCatalogo, precioMenudeo, TIENDA, VERSION };
