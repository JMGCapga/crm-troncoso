#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Instalando y probando Cloud Functions =="
cd functions && npm ci --no-audit --no-fund
npm test 2>&1 | grep -E "^# (pass|fail)"
