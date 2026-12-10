#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Configuracion inicial =="
cd functions && node scripts/config-inicial.js
