#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "Pega el Signing secret del webhook de Stripe (whsec_...) y Enter:"
firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
