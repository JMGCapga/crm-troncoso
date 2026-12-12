#!/usr/bin/env bash
bash "$(dirname "$0")/_guardar-secreto.sh" OPENAI_API_KEY '^sk-[A-Za-z0-9_-]{20,}$' "la llave de OpenAI (empieza con sk-)"
