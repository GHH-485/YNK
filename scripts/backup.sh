#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# YNK · backup (Linux / macOS / WSL)
# Dumps PostgreSQL, snapshots MinIO to the host drive and keeps N days.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")/.."

set -a; [ -f .env ] && . ./.env; set +a
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="${BACKUP_DIR:-./data/backups}/$STAMP"
RETAIN="${BACKUP_RETENTION_DAYS:-14}"
mkdir -p "$DEST"

echo "→ Dumping PostgreSQL…"
docker exec ynk-db pg_dump -U "${POSTGRES_USER:-ynk}" -d "${POSTGRES_DB:-ynk}" \
  --format=custom --compress=9 > "$DEST/ynk-db.dump"
# Schema-only copy is handy for restores into a clean box.
docker exec ynk-db pg_dump -U "${POSTGRES_USER:-ynk}" -d "${POSTGRES_DB:-ynk}" \
  --schema-only > "$DEST/ynk-schema.sql"

echo "→ Snapshotting MinIO bucket ${S3_BUCKET:-ynk-files}…"
docker run --rm --network container:ynk-minio \
  -v "$(pwd)/$DEST:/backup" \
  --entrypoint /bin/sh minio/mc:latest -c \
  "mc alias set local http://127.0.0.1:9000 '${S3_ACCESS_KEY}' '${S3_SECRET_KEY}' >/dev/null &&
   mc mirror --overwrite --preserve local/${S3_BUCKET:-ynk-files} /backup/minio" || \
  echo "  ! MinIO snapshot skipped"

echo "→ Writing manifest…"
cat > "$DEST/manifest.json" <<EOF
{"createdAt":"$(date -Is)","db":"${POSTGRES_DB:-ynk}","bucket":"${S3_BUCKET:-ynk-files}","retentionDays":$RETAIN}
EOF

SIZE="$(du -sh "$DEST" | cut -f1)"
echo "✓ Backup written to $DEST ($SIZE)"

echo "→ Pruning backups older than $RETAIN days…"
find "${BACKUP_DIR:-./data/backups}" -maxdepth 1 -type d -mtime +"$RETAIN" -exec rm -rf {} + 2>/dev/null || true
echo "✓ Done."
