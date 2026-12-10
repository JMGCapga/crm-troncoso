#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Desplegando funciones y reglas =="
firebase deploy --only functions,firestore:rules --non-interactive
