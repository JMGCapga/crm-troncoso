#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== Acceso a Firebase =="
firebase projects:list
