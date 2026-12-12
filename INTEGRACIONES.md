# Integraciones Shopify + Stripe — Fases 1 y 2

## Qué hace
- **Fase 1:** cuando alguien paga en **Shopify** (`orders/paid`) o en un **link de Stripe** (`checkout.session.completed`), una Cloud Function guarda el pedido en `pedidos_online` con estatus `PAGADO_POR_ENVIAR`. En el CRM de Ivette aparece al instante un botón rojo **🌐 Pedidos pagados en línea** con sonido. Vuelve a sonar cada 3 min mientras haya pedidos sin ver. Desde la bandeja: **Convertir a Nota de Venta** (usa el mismo "Confirmar Venta" de siempre: descuenta inventario, folio NV y entra a ruta), **Ya lo vi** y **Avisar al cliente** por WhatsApp.
- **Fase 2:** en **Seguimiento**, cada cotización tiene el botón **💳 Crear Link de Pago Stripe**. Se elige envío o recoger y el CP. El servidor calcula el flete (gratis desde $2,000) y genera un link **de un solo uso**. Ivette lo copia o lo manda por WhatsApp. Cuando el cliente paga, la cotización se marca **PAGADA EN LÍNEA** sola y cae en la bandeja.
- En el **Corte de caja** aparece la línea "🌐 Pagado en línea". Suma a ventas, **no** al efectivo del cajón.

## Archivos
- `functions/` — Cloud Functions (`webhookShopify`, `webhookStripe`, `crearLinkPagoStripe`). Reglas de negocio en `functions/lib/reglas.js`.
- `firebase.json` y `.firebaserc` — despliegue al proyecto `troncoso--sistema`.
- `seguridad/firestore.rules` — reglas nuevas: `pedidos_online`, `webhook_eventos` y `config_integraciones`. Además, el campo `pagoOnline` de las cotizaciones solo lo escriben las funciones (nadie la marca PAGADA a mano).
- `index.html` — bloque `PEDIDOS EN LÍNEA` al final, más 6 conexiones pequeñas (SDK de Functions, formas de pago Stripe/Shopify, corte, Seguimiento, login/logout y marcar convertido).

## Pruebas
- `cd functions && npm install && npm test` — 17 pruebas: flete, CP, firmas HMAC de Shopify y Stripe, reintentos sin duplicar, OXXO y cotización marcada PAGADA.
- `cd seguridad/pruebas && npm test` — tu suite de reglas, con la sección 7 nueva (necesita Java y `firebase-tools`).

## Instalar (en este orden; todo en MODO PRUEBA primero)

1. **Plan Blaze.** Firebase Console → ⚙️ → Uso y facturación → cambiar a Blaze. Con este volumen el costo debería ser ~$0, pero sin Blaze las funciones no pueden hablar con Stripe.
2. **Llaves en Secret Manager** (desde la carpeta del repo, con `firebase login` hecho):
   ```
   firebase functions:secrets:set STRIPE_SECRET_KEY        # rk_test_… (llave restringida)
   firebase functions:secrets:set SHOPIFY_WEBHOOK_SECRET   # ver paso 6
   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET    # pon "pendiente" por ahora; se cambia en el paso 5
   ```
   La llave restringida de Stripe (Developers → API keys → Create restricted key) necesita **Payment Links: Write**, **Products: Write**, **Prices: Write** y **Checkout Sessions: Read**.
3. **Desplegar funciones:** `cd functions && npm install && cd .. && firebase deploy --only functions`
4. **Publicar reglas:** Firestore → Reglas → pegar `seguridad/firestore.rules` → Publicar (o `firebase deploy --only firestore:rules`).
5. **Webhook de Stripe:** Developers → Webhooks → Add endpoint
   - URL: `https://us-central1-troncoso--sistema.cloudfunctions.net/webhookStripe`
   - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded` y `checkout.session.async_payment_failed`
   - Copia el **Signing secret** (`whsec_…`), córrelo con `firebase functions:secrets:set STRIPE_WEBHOOK_SECRET` y vuelve a desplegar.
6. **Webhook de Shopify** (evento **Pago de pedido / `orders/paid`**, formato JSON):
   - URL: `https://us-central1-troncoso--sistema.cloudfunctions.net/webhookShopify`
   - Si lo creas en el admin (Configuración → Notificaciones → Webhooks), Shopify muestra abajo la llave con la que firma: esa va en `SHOPIFY_WEBHOOK_SECRET`.
   - Si lo creas desde una app del Dev Dashboard, la firma es el **Client Secret** de la app.
   - Puedes poner las dos separadas por coma.
7. **Configuración de negocio.** Firestore → crear el documento `config_integraciones/general`:
   | Campo | Tipo | Ejemplo |
   |---|---|---|
   | `umbralEnvioGratis` | number | `2000` |
   | `tarifaFlete` | number | `500` (definido dic 2026) |
   | `cpRangosCubiertos` | array de `{ini, fin}` (Firestore no acepta listas dentro de listas) | 🟢 se cobra y despacha directo. Si no existe en Firestore se usa el de `functions/lib/reglas.js` |
   | `cpRangosRevisar` | array de `{ini, fin}` | 🟡 alcaldías parciales: deja cobrar pero avisa "confirma la dirección" |
   | `cpSueltosCubiertos` | array | CP sueltos que SÍ entran aunque estén en 🟡 o 🔴, p. ej. `["57100"]` |
   | `cpSueltosFuera` | array | CP sueltos que NO entran aunque su rango esté en 🟢/🟡 |
   | `rsVentasEnLinea` | string | `"JMG"` (razón social de las NV que vienen de Shopify) |

   Zona base (dic 2026): 🟢 Benito Juárez, Coyoacán, Cuauhtémoc, Iztacalco, Iztapalapa completa (hasta donde terminan Ermita y Eje 6), V. Carranza, Polanco/Anzures, Álvaro Obregón antes de Periférico, Tlalpan y Xochimilco hasta el centro y 11800–11870 (Escandón/San Miguel Chapultepec/Tacubaya). 🟡 Álvaro Obregón, resto de Miguel Hidalgo, Tlalpan y Xochimilco. Neza 🟢 al poniente de Av. de las Torres / Carmelo Pérez (36 CPs); al oriente 🔴. Azcapotzalco y GAM por CP (12 dic 2026): sur del Eje 3 Norte y Aragón 🟢; norte del Eje 3 hasta Lindavista y poniente de Azcapotzalco 🟠 con flete; más al norte 🔴. 🔴 Tláhuac, Granada, Tacuba, Cuajimalpa, Magdalena Contreras, Milpa Alta y el resto del Edomex.
8. **Subir `index.html`** a GitHub Pages como siempre.

## Probar (modo prueba)
1. Ivette entra al CRM y da un clic en cualquier lado (el navegador solo deja sonar después de un toque).
2. Seguimiento → una cotización → **💳 Crear Link de Pago Stripe** → abre el link → paga con la tarjeta de prueba `4242 4242 4242 4242`.
3. En segundos: suena, aparece el botón rojo y la cotización dice **PAGADA EN LÍNEA** → **Convertir a Nota de Venta** → confirmar. La NV sale con forma de pago Stripe y el corte la muestra en "Pagado en línea".
4. Shopify: haz un pedido de prueba (Bogus Gateway o modo de prueba). Debe caer igual.
5. Si algo no llega: Firestore → `webhook_eventos` (Director y Gerencia la pueden leer) y Firebase Console → Functions → Registros.

## Pendientes de negocio
- **Tarifa de flete** para pedidos de menos de $2,000.
- **CP de la Zona Metropolitana** que sí cubren.
- **SKU de Shopify = clave del CRM** (6 dígitos). Así se descuenta inventario solo al convertir. Los que no coincidan se marcan "(sin clave)" en la bandeja.

## Regresar atrás
- Quitar el webhook en Stripe y en Shopify.
- `firebase functions:delete webhookShopify webhookStripe crearLinkPagoStripe`
- Firestore → Reglas → Historial → restaurar.
- El CRM sin las funciones sigue funcionando igual: solo no aparecen pedidos en línea.

## Fase 3 — CRM → Shopify (precios y existencias)

**Regla:** el CRM manda. Cada producto de Shopify cuyo **SKU = clave del CRM** recibe el `precio` y la `existencia` del CRM. Lo que no tenga SKU, o cuyo SKU no exista en el CRM, no se toca. Los productos archivados en Shopify tampoco.

| Pieza | Qué hace |
|---|---|
| `shopifyAlCambiarProducto` | Trigger en `productos/{clave}`: si cambió el precio o la existencia (entera), lo copia a Shopify. Solo si `config_integraciones/general.shopifySync.activo = true`. |
| `sincronizarShopify` | La llama el CRM (Inventario → 🛒 Shopify), solo Director/Gerencia. `revisar` compara todo sin tocar nada; `aplicar` manda las diferencias. |
| `shopify_sync` | Bitácora de cada envío (ok / error). |

- Existencias: Shopify solo acepta enteros; se manda la parte entera (12.9 → 12). Negativos se respetan.
- En Shopify todos los productos tienen **Seguir vendiendo cuando se agote**, así que un 0 nunca bloquea una venta.
- Si Shopify vende algo antes de que la NV se cierre en el CRM, el siguiente cambio de existencia en el CRM vuelve a dejar el número del CRM.

### Acceso a Shopify (desde 2026)

Ya no existen los tokens fijos de "Desarrollar apps". Se usa una app del **Dev Dashboard** de la misma organización y el *client credentials grant* (token de 24 h que la función renueva sola).

1. Shopify admin → Configuración → Apps → Desarrollar apps → **Crear app en el Dev Dashboard** → nombre `CRM Troncoso`.
2. Versión de la app → permisos de Admin API: `read_products`, `write_products`, `read_inventory`, `write_inventory`, `read_locations`. Publicar versión.
3. Instalar la app en la tienda `materialestroncoso`.
4. Settings de la app → copiar **Client ID** y **Client secret**.
5. Cloud Shell: `bash despliegue/shopify-app.sh` (pega cada uno; no se ven) y luego `bash despliegue/fase3-publicar.sh`.
6. CRM → Inventario → 🛒 Shopify → **Revisar diferencias** → **Aplicar** → encender **Sincronización automática**.

## Fase 4 — Línea B de WhatsApp (agente IA 24/7) + "Seguimiento Matutino"

**Números:** Línea A `55 9180 0148` (Ivette, app normal, no se toca). Línea B `55 5590 6802` (fijo del local) → WhatsApp Cloud API, verificado por llamada de voz. Mientras: número de prueba gratis de Meta.

| Pieza | Qué hace |
|---|---|
| `webhookWhatsApp` | Recibe mensajes de Meta (firma `X-Hub-Signature-256`), los guarda en `wa_conversaciones/{tel}/mensajes`. GET = verificación. |
| `waAlMensajeCliente` | Trigger: espera 5 s (agrupa ráfagas), descarga fotos (Claude visión), transcribe audios (Whisper), corre el agente y contesta. |
| `enviarMensajeWhatsApp` | La llama la bandeja del CRM. Manda el mensaje de mostrador y **pausa al agente** en esa conversación. |
| `webhookStripe` | Si se paga un link de la Línea B: conversación → `VENTA_PAGADA` y confirmación al cliente por WhatsApp. |

**Agente (`functions/lib/agente.js`):** Claude Sonnet con herramientas `buscar_producto`, `validar_cp`, `cotizar`, `generar_link_pago`, `escalar_a_ivette`. Precios solo del CRM (escalas de volumen o ficha). Flete leído de config: debajo del umbral presenta 1) completar para envío gratis con complementos, 2) recoger sin costo, 3) flete. Zona `CON_FLETE` siempre paga flete; `REVISAR` y `FUERA` no generan link con envío. Si le preguntan, admite que es el asistente virtual. Tope: 40 respuestas por conversación al día.

**Estados:** `AGENTE` · `LINK_ENVIADO` · `NECESITA_A_IVETTE` · `PAUSADO` · `VENTA_PAGADA` · `CERRADO`. Suena aviso solo al escalar (las ventas pagadas ya suenan por pedidos en línea).

**Config** `config_integraciones/general.whatsapp = { phoneNumberId, agenteActivo: false, modelo }` — el agente arranca **apagado**.

**Secretos:** `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`.

**Zona con flete:** `cpRangosConFlete` / `cpSueltosConFlete` (al norte de Eje 3 Norte / Cuitláhuac). Pendiente: lista de CP aprobada.
