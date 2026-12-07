#!/usr/bin/env bash
# Backs up the database (and the profile pictures) into BACKUP_DIR, keeping BACKUP_KEEP_DAYS days.
#   DATABASE_URL=postgres://... BACKUP_DIR=/backups UPLOAD_DIR=/data/uploads scripts/backup.sh
# Restore with scripts/restore.sh. Copy BACKUP_DIR off the server too: a backup on the same disk
# does not survive losing that disk.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is not set}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
stamp="$(date -u +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

fail() {
  echo "backup failed: $1" >&2
  # Tell the operators when a webhook is set and curl is available.
  if [[ -n "${ALERT_WEBHOOK_URL:-}" ]] && command -v curl >/dev/null; then
    msg="[囲碁対局場] バックアップに失敗しました：$1"
    curl -fsS -m 10 -H 'content-type: application/json' \
      -d "{\"text\":\"$msg\",\"content\":\"$msg\"}" "$ALERT_WEBHOOK_URL" >/dev/null || true
  fi
  exit 1
}

# Database: custom format (compressed; pg_restore can restore all or part of it).
db_file="$BACKUP_DIR/igo-$stamp.dump"
pg_dump --format=custom --no-owner --file="$db_file.part" "$DATABASE_URL" || fail "pg_dump"
# A dump that pg_restore cannot read is no backup.
pg_restore --list "$db_file.part" | grep -q 'TABLE DATA public users' || fail "the dump has no users table"
mv "$db_file.part" "$db_file"
echo "database: $db_file ($(du -h "$db_file" | cut -f1))"

# Profile pictures.
if [[ -n "${UPLOAD_DIR:-}" && -d "$UPLOAD_DIR" ]]; then
  up_file="$BACKUP_DIR/uploads-$stamp.tar.gz"
  tar -czf "$up_file.part" -C "$UPLOAD_DIR" . || fail "tar uploads"
  mv "$up_file.part" "$up_file"
  echo "pictures: $up_file ($(du -h "$up_file" | cut -f1))"
fi

# Older backups go (the one just made always stays).
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'igo-*.dump' -o -name 'uploads-*.tar.gz' \) -mtime +"$KEEP_DAYS" \
  ! -name "igo-$stamp.dump" ! -name "uploads-$stamp.tar.gz" -print -delete
