#!/usr/bin/env bash
# Fase 3: guarda el Client ID y el Client Secret de la app "CRM Troncoso" del Dev Dashboard de Shopify.
set -euo pipefail
D="$(dirname "$0")"
bash "$D/_guardar-secreto.sh" SHOPIFY_CLIENT_ID '^[A-Za-z0-9]{20,64}$' "el Client ID de la app de Shopify"
bash "$D/_guardar-secreto.sh" SHOPIFY_CLIENT_SECRET '^[A-Za-z0-9_]{20,100}$' "el Client secret de la app de Shopify"
