#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "Pega la llave de firma del webhook de Shopify y Enter:"
firebase functions:secrets:set SHOPIFY_WEBHOOK_SECRET
