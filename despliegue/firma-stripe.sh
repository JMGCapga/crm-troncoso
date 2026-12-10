#!/usr/bin/env bash
exec bash "$(dirname "$0")/_guardar-secreto.sh" STRIPE_WEBHOOK_SECRET '^whsec_[A-Za-z0-9]{20,}$' "el secreto de firma del webhook de Stripe (whsec_...)"
