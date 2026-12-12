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
echo
VALOR="$(printf '%s' "$VALOR" | tr -d '[:space:]')"
if ! printf '%s' "$VALOR" | grep -Eq "$PATRON"; then
  sleep 2; while IFS= read -r -t 1 _sobra; do :; done; restaurar; clear 2>/dev/null || true
  echo "❌ Eso no parece $DESC (largo ${#VALOR}). No se guardó nada. Vuelve a intentarlo."
  exit 1
fi
printf '%s' "$VALOR" </dev/null | firebase functions:secrets:set "$NOMBRE" --data-file=- --non-interactive >/dev/null </dev/null
unset VALOR
# El eco sigue apagado: cualquier pegado repetido que llegue tarde se descarta aquí, sin verse.
sleep 2
while IFS= read -r -t 1 _sobra; do :; done
restaurar
clear 2>/dev/null || true
echo "✅ $NOMBRE guardado (formato correcto, no se mostró en pantalla)."
