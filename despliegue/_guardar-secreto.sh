#!/usr/bin/env bash
# Uso: _guardar-secreto.sh NOMBRE_SECRETO "patrón regex del formato" "descripción"
# Lee la llave sin mostrarla, limpia espacios/saltos y valida el formato antes de guardarla.
# Cloud Shell a veces pega DOS veces: el eco queda apagado hasta tragarse el segundo pegado,
# así nunca aparece la llave en pantalla ni en el historial.
set -euo pipefail
cd "$(dirname "$0")/.."
NOMBRE="$1"; PATRON="$2"; DESC="$3"
restaurar() { stty echo 2>/dev/null || true; }
trap restaurar EXIT
echo "Pega $DESC y presiona Enter (no se verá lo que pegas):"
stty -echo 2>/dev/null || true
IFS= read -r VALOR
sleep 1.5
while IFS= read -r -t 0.3 _sobra; do :; done   # descarta el pegado repetido
restaurar
echo
VALOR="$(printf '%s' "$VALOR" | tr -d '[:space:]')"
if ! printf '%s' "$VALOR" | grep -Eq "$PATRON"; then
  echo "❌ Eso no parece $DESC (largo ${#VALOR}). No se guardó nada. Vuelve a intentarlo."
  exit 1
fi
printf '%s' "$VALOR" | firebase functions:secrets:set "$NOMBRE" --data-file=- --non-interactive >/dev/null
unset VALOR
echo "✅ $NOMBRE guardado (formato correcto, no se mostró en pantalla)."
