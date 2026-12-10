#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "Pega la llave restringida de Stripe (rk_test_...) y Enter:"
firebase functions:secrets:set STRIPE_SECRET_KEY
