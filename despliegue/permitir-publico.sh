#!/usr/bin/env bash
# Las organizaciones de Workspace creadas desde 2024 bloquean dar acceso a "allUsers".
# Esto quita ESA restricción SOLO en el proyecto troncoso--sistema (no en toda la organización)
# y hace públicas ÚNICAMENTE las funciones llamables. Cada función se protege sola:
# webhooks → firma secreta de Stripe/Shopify; crearLinkPagoStripe → solo correos del personal.
set -euo pipefail
PROYECTO=troncoso--sistema
REGION=us-central1
cat > /tmp/politica-dominio.yaml <<YAML
constraint: constraints/iam.allowedPolicyMemberDomains
listPolicy:
  allValues: ALLOW
YAML
echo "== Quitando la restricción de dominio solo en $PROYECTO =="
gcloud resource-manager org-policies set-policy /tmp/politica-dominio.yaml --project="$PROYECTO" --format=none
echo "Esperando 60 s a que se propague..."
sleep 60
for s in webhookshopify webhookstripe crearlinkpagostripe sincronizarshopify; do
  echo "== Haciendo pública: $s =="
  gcloud run services add-iam-policy-binding "$s" --region="$REGION" --project="$PROYECTO" \
    --member=allUsers --role=roles/run.invoker --format=none
done
echo "LISTO_PUBLICO"
