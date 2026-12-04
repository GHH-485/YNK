#!/usr/bin/env bash
# YNK · stop (Linux / macOS / WSL). Data volumes under ./data are preserved.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose down "$@"
echo "✓ YNK stopped. Data in ./data is untouched."
