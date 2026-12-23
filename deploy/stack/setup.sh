#!/bin/sh
# Writes .env from .env.example with fresh connect tokens and client secrets. Keeps an existing .env.
set -eu
cd "$(dirname "$0")"
if [ -e .env ]; then
  echo ".env exists already; delete it first to make new secrets." >&2
  exit 1
fi
rand() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
while IFS= read -r line; do
  case "$line" in
    *=atr_con_change-me) echo "${line%%=*}=atr_con_$(rand)" ;;
    *=atr_cs_change-me) echo "${line%%=*}=atr_cs_$(rand)" ;;
    *=change-me) echo "${line%%=*}=$(rand)" ;;
    *) echo "$line" ;;
  esac
done < .env.example > .env
chmod 600 .env
echo "Wrote .env. Start with: docker compose up -d, then open $(sed -n 's/^ATRIUM_URL=//p' .env)"
