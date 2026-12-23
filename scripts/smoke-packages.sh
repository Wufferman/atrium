#!/usr/bin/env bash
# Packs the publishable packages, installs them in an empty project (no workspace links), and runs the
# packed `atrium check` against hello-system. Catches packaging mistakes that workspace tests cannot see.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
# hello runs as its own process group (setsid), so the trap stops pnpm and the node process under it.
trap 'kill -- "-${hello_pid:-0}" 2>/dev/null || kill "${hello_pid:-}" 2>/dev/null || true; rm -rf "$work"' EXIT

pnpm --dir "$root" run build >/dev/null
for p in contract sdk cli; do
  (cd "$root/packages/$p" && pnpm pack --pack-destination "$work/packs" >/dev/null)
done

mkdir "$work/app"
cd "$work/app"
npm init -y >/dev/null
npm install --no-audit --no-fund "$work"/packs/*.tgz >/dev/null
node -e 'import("@atrium/sdk").then((m) => { if (m.registry.list().length < 5) process.exit(1); })'

port=4199
if curl -fs "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
  echo "Port $port is already in use; stop what runs there first." >&2
  exit 1
fi
HELLO_TOKEN=smoke PORT=$port ATRIUM_URL=https://atrium.example.com setsid pnpm --dir "$root" run hello >"$work/hello.log" 2>&1 &
hello_pid=$!
for _ in $(seq 1 50); do
  curl -fs "http://127.0.0.1:$port/api/health" >/dev/null 2>&1 && break
  sleep 0.2
done

npx --no-install atrium check "http://127.0.0.1:$port" --token smoke --atrium-origin https://atrium.example.com
echo "Packed packages work."
