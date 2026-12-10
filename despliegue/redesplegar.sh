#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Redesplegando funciones con las llaves nuevas =="
firebase deploy --only functions --non-interactive
