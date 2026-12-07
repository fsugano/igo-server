#!/usr/bin/env bash
# Restores a backup made by backup.sh. Everything in the database is replaced by the backup.
#   DATABASE_URL=postgres://... scripts/restore.sh backups/igo-20261207-030000.dump [backups/uploads-....tar.gz]
# Stop the app first (docker compose stop app), restore, then start it again.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is not set}"
dump="${1:?usage: restore.sh <igo-....dump> [uploads-....tar.gz]}"
uploads="${2:-}"
[[ -f "$dump" ]] || { echo "no such file: $dump" >&2; exit 1; }

if [[ "${RESTORE_YES:-}" != "1" ]]; then
  read -r -p "データベースの中身を $dump で置き換えます。よろしいですか？ [yes/NO] " answer
  [[ "$answer" == "yes" ]] || { echo "中止しました"; exit 1; }
fi

pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$DATABASE_URL" "$dump"
echo "database restored from $dump"

if [[ -n "$uploads" ]]; then
  : "${UPLOAD_DIR:?UPLOAD_DIR is not set (where to put the pictures)}"
  mkdir -p "$UPLOAD_DIR"
  tar -xzf "$uploads" -C "$UPLOAD_DIR"
  echo "pictures restored into $UPLOAD_DIR"
fi
