#!/usr/bin/env bash
exec bash "$(dirname "$0")/_guardar-secreto.sh" STRIPE_SECRET_KEY '^(rk|sk)_(test|live)_[A-Za-z0-9]{20,}$' "la llave restringida de Stripe (rk_test_... o rk_live_...)"
