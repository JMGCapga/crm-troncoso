#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Probando reglas de Firestore en el emulador =="
cd seguridad/pruebas && npm install --silent --no-audit --no-fund
npm test 2>&1 | tail -15
