# Integraciones Shopify + Stripe — Despliegue

Da clic en el ícono **Copiar en Cloud Shell** de cada bloque y luego **Enter** en la terminal.

## 1. Instalar y probar funciones

```sh
cd ~/cloudshell_open/crm-troncoso/functions && npm ci && npm test 2>&1 | grep -E "^# (pass|fail)"
```

## 2. Probar las reglas de seguridad (emulador)

```sh
cd ~/cloudshell_open/crm-troncoso/seguridad/pruebas && npm install --silent && npm test 2>&1 | tail -15
```

## 3. Verificar acceso a Firebase

```sh
cd ~/cloudshell_open/crm-troncoso && firebase projects:list
```

Si pide iniciar sesión:

```sh
firebase login --no-localhost
```

## 4. Llaves temporales (se cambian por las reales después)

```sh
cd ~/cloudshell_open/crm-troncoso && for s in STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET SHOPIFY_WEBHOOK_SECRET; do printf pendiente | firebase functions:secrets:set $s --data-file=- ; done
```

## 5. Desplegar funciones y reglas

```sh
cd ~/cloudshell_open/crm-troncoso && firebase deploy --only functions,firestore:rules
```

## 6. Configuración inicial (flete, CP)

```sh
cd ~/cloudshell_open/crm-troncoso/functions && node scripts/config-inicial.js
```

## 7. Llaves reales (las pega José Manuel)

Stripe (llave restringida `rk_test_…`). Pega la llave cuando la pida:

```sh
cd ~/cloudshell_open/crm-troncoso && firebase functions:secrets:set STRIPE_SECRET_KEY
```

Firma del webhook de Stripe (`whsec_…`):

```sh
cd ~/cloudshell_open/crm-troncoso && firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
```

Firma del webhook de Shopify:

```sh
cd ~/cloudshell_open/crm-troncoso && firebase functions:secrets:set SHOPIFY_WEBHOOK_SECRET
```

Volver a desplegar para que tomen las llaves nuevas:

```sh
cd ~/cloudshell_open/crm-troncoso && firebase deploy --only functions
```
