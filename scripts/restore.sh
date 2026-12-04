#!/usr/bin/env bash
# YNK · restore the newest (or a given) backup. DESTRUCTIVE for current data.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; [ -f .env ] && . ./.env; set +a

SRC="${1:-$(ls -1d "${BACKUP_DIR:-./data/backups}"/*/ 2>/dev/null | sort | tail -1)}"
[ -z "${SRC:-}" ] && { echo "No backup found"; exit 1; }
echo "Restoring from: $SRC"
read -r -p "This overwrites the current YNK database. Type 'restore' to continue: " confirm
[ "$confirm" = "restore" ] || { echo "Aborted."; exit 1; }

docker exec -i ynk-db pg_restore -U "${POSTGRES_USER:-ynk}" -d "${POSTGRES_DB:-ynk}" \
  --clean --if-exists --no-owner < "$SRC/ynk-db.dump"

if [ -d "$SRC/minio" ]; then
  docker run --rm --network container:ynk-minio -v "$(cd "$SRC" && pwd)/minio:/restore" \
    --entrypoint /bin/sh minio/mc:latest -c \
    "mc alias set local http://127.0.0.1:9000 '${S3_ACCESS_KEY}' '${S3_SECRET_KEY}' >/dev/null &&
     mc mirror --overwrite /restore local/${S3_BUCKET:-ynk-files}"
fi

docker compose restart ynk-api
echo "✓ Restore complete."
