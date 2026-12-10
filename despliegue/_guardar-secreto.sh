#!/usr/bin/env bash
# Uso: _guardar-secreto.sh NOMBRE_SECRETO "patrón regex del formato" "descripción"
# Lee la llave sin mostrarla (read -s), limpia espacios/saltos y valida el formato antes de guardarla.
set -euo pipefail
cd "$(dirname "$0")/.."
NOMBRE="$1"; PATRON="$2"; DESC="$3"
echo "Pega $DESC y presiona Enter (no se verá lo que pegas):"
IFS= read -rs VALOR; echo
VALOR="$(printf '%s' "$VALOR" | tr -d '[:space:]')"
if ! printf '%s' "$VALOR" | grep -Eq "$PATRON"; then
  echo "❌ Eso no parece $DESC (largo ${#VALOR}, empieza con '${VALOR:0:6}'). No se guardó nada. Vuelve a intentarlo."
  exit 1
fi
printf '%s' "$VALOR" | firebase functions:secrets:set "$NOMBRE" --data-file=- --non-interactive >/dev/null
unset VALOR
echo "✅ $NOMBRE guardado (formato correcto). Recuerda redesplegar: bash despliegue/redesplegar.sh"
