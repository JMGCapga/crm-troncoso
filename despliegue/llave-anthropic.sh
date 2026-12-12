#!/usr/bin/env bash
bash "$(dirname "$0")/_guardar-secreto.sh" ANTHROPIC_API_KEY '^sk-ant-[A-Za-z0-9_-]{20,}$' "la llave de Anthropic (empieza con sk-ant-)"
