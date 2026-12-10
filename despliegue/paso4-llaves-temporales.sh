#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Llaves temporales (solo si no existen) =="
for s in STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET SHOPIFY_WEBHOOK_SECRET; do
  if firebase functions:secrets:access "$s" >/dev/null 2>&1; then echo "$s ya existe, no se toca"; else printf pendiente | firebase functions:secrets:set "$s" --data-file=- --non-interactive; fi
done
