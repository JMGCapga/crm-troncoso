#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."
echo "== Instalando y probando Cloud Functions (node $(node -v)) =="
cd functions && npm ci --no-audit --no-fund --loglevel=error
npm test 2>&1 | grep -vE "^\s+(duration_ms|type|location|\.\.\.|---)" | tail -40
