#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# YNK · start (Linux / macOS / WSL)
# One command to bring the whole local stack up and wait for health.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "→ .env not found, creating from .env.example"
  cp .env.example .env
  echo "  !! edit .env (passwords, APP_ORIGIN) before exposing this to a network"
fi

PROFILE_ARGS=()
if [ "${YNK_GPU:-0}" = "1" ]; then PROFILE_ARGS=(--profile gpu); fi

echo "→ Building and starting YNK (docker compose)…"
docker compose "${PROFILE_ARGS[@]}" up -d --build

echo "→ Waiting for the API to become healthy…"
for i in $(seq 1 60); do
  if curl -fsS http://localhost:${HTTP_PORT:-8080}/api/health >/dev/null 2>&1; then
    echo "✓ YNK is up: http://localhost:${HTTP_PORT:-8080}"
    echo "  API docs:  http://localhost:${HTTP_PORT:-8080}/api/swagger"
    echo "  MinIO:     http://localhost:${MINIO_CONSOLE_HOST_PORT:-59001}"
    echo "  Login:     ${YNK_BOOTSTRAP_EMAIL:-owner@ynk.local} (see .env)"
    exit 0
  fi
  sleep 3
done

echo "! API did not report healthy in time. Recent logs:"
docker compose logs --tail=80 ynk-api
exit 1
