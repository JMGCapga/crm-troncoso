#!/usr/bin/env bash
exec bash "$(dirname "$0")/_guardar-secreto.sh" SHOPIFY_WEBHOOK_SECRET '^[A-Za-z0-9_,]{16,}$' "la llave de firma del webhook de Shopify"
