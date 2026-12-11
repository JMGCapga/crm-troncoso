#!/usr/bin/env bash
# Fase 3: despliega las funciones nuevas y deja que el CRM llame a sincronizarShopify.
# La función se protege sola: solo Director y Gerencia (correo + contraseña del CRM).
set -euo pipefail
cd "$(dirname "$0")/.."
git fetch -q https://github.com/JMGCapga/crm-troncoso main && git checkout -q -f FETCH_HEAD
(cd functions && npm install --no-audit --no-fund --silent)
firebase deploy --only functions --non-interactive
gcloud run services add-iam-policy-binding sincronizarshopify --region=us-central1 --project=troncoso--sistema \
  --member=allUsers --role=roles/run.invoker --format=none
echo "LISTO_FASE3"
