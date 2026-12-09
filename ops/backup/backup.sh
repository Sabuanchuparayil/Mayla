#!/bin/sh
# One backup run: PostgreSQL (custom format) and MongoDB (gzipped archive).
#
# Destination is S3 (me-south-1) by default. Setting BACKUP_DIR writes to a
# local directory instead, which is how the restore drill is rehearsed without
# AWS. Retention is the bucket's lifecycle rule (see docs/RUNBOOK-backups.md),
# or `find -mtime` for a local directory.
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

store() { # store <local file> <object key>
  if [ -n "${BACKUP_DIR:-}" ]; then
    mkdir -p "$BACKUP_DIR/$(dirname "$2")"
    mv "$1" "$BACKUP_DIR/$2"
  else
    : "${BACKUP_BUCKET:?BACKUP_BUCKET is required (or set BACKUP_DIR)}"
    aws s3 cp "$1" "s3://$BACKUP_BUCKET/$2" \
      --region "${AWS_REGION:-me-south-1}" --sse AES256 --only-show-errors
    rm -f "$1"
  fi
  echo "stored $2"
}

# pg_dump rejects Prisma's ?schema=public suffix.
PG_URL="${DATABASE_URL%%\?*}"

pg_dump --format=custom --no-owner --no-privileges --file="$WORK/postgres.dump" "$PG_URL"
# A dump that cannot be listed is not a backup.
pg_restore --list "$WORK/postgres.dump" >/dev/null
store "$WORK/postgres.dump" "postgres/$STAMP.dump"

if [ -n "${MONGODB_URL:-}" ]; then
  mongodump --uri="$MONGODB_URL" --archive="$WORK/mongo.archive" --gzip --quiet
  [ -s "$WORK/mongo.archive" ] || { echo "empty mongo archive" >&2; exit 1; }
  store "$WORK/mongo.archive" "mongo/$STAMP.archive"
fi

if [ -n "${BACKUP_DIR:-}" ]; then
  find "$BACKUP_DIR" -type f -mtime "+${BACKUP_RETENTION_DAYS:-30}" -delete
fi

# Dead-man's switch: a monitor that expects this ping pages when it stops
# arriving, which also catches the container not running at all.
if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then
  wget -q -O /dev/null --timeout=10 "$BACKUP_HEARTBEAT_URL" || echo "heartbeat failed" >&2
fi
echo "backup $STAMP complete"
