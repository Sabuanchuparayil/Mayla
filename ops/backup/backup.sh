#!/bin/sh
# One backup run: PostgreSQL (custom format) and MongoDB (gzipped archive).
#
# Every backup is written to TWO places in different regions: BACKUP_BUCKET (the
# UAE region the app runs in) and BACKUP_COPY_BUCKET (a region outside the Gulf).
# Two zones in one region are not a backup — a regional event can take both, and
# did, in Bahrain. With only one bucket configured the run fails rather than
# quietly keeping a single copy; BACKUP_ALLOW_SINGLE_REGION=1 overrides that
# knowingly.
#
# BACKUP_DIR (and BACKUP_COPY_DIR) write to local directories instead of S3,
# which is how the restore drill is rehearsed without AWS. Retention is each
# bucket's lifecycle rule (see docs/RUNBOOK-backups.md), or `find -mtime` for a
# local directory.
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

LOCAL_MODE=0
[ -n "${BACKUP_DIR:-}" ] && LOCAL_MODE=1

if [ "$LOCAL_MODE" = 0 ]; then
  : "${BACKUP_BUCKET:?BACKUP_BUCKET is required (or set BACKUP_DIR)}"
  if [ -z "${BACKUP_COPY_BUCKET:-}" ] && [ "${BACKUP_ALLOW_SINGLE_REGION:-0}" != "1" ]; then
    echo "BACKUP_COPY_BUCKET is required: backups must also live in a second region outside the Gulf." >&2
    echo "(Set BACKUP_ALLOW_SINGLE_REGION=1 only if you accept losing them with the region.)" >&2
    exit 1
  fi
elif [ -z "${BACKUP_COPY_DIR:-}" ] && [ "${BACKUP_ALLOW_SINGLE_REGION:-0}" != "1" ]; then
  echo "BACKUP_COPY_DIR is required in local mode too, so the two-copy path is what gets rehearsed." >&2
  exit 1
fi

# put <local file> <object key> <bucket> <region> <kms key id, may be empty>
put_s3() {
  if [ -n "$5" ]; then
    aws s3 cp "$1" "s3://$3/$2" --region "$4" --sse aws:kms --sse-kms-key-id "$5" --only-show-errors
  else
    aws s3 cp "$1" "s3://$3/$2" --region "$4" --sse AES256 --only-show-errors
  fi
}

put_dir() { # put_dir <local file> <object key> <directory>
  mkdir -p "$3/$(dirname "$2")"
  cp "$1" "$3/$2"
}

store() { # store <local file> <object key>
  if [ "$LOCAL_MODE" = 1 ]; then
    put_dir "$1" "$2" "$BACKUP_DIR"
    [ -n "${BACKUP_COPY_DIR:-}" ] && put_dir "$1" "$2" "$BACKUP_COPY_DIR"
  else
    put_s3 "$1" "$2" "$BACKUP_BUCKET" "${AWS_REGION:-me-central-1}" "${BACKUP_KMS_KEY_ID:-}"
    if [ -n "${BACKUP_COPY_BUCKET:-}" ]; then
      : "${BACKUP_COPY_REGION:?BACKUP_COPY_REGION is required with BACKUP_COPY_BUCKET}"
      put_s3 "$1" "$2" "$BACKUP_COPY_BUCKET" "$BACKUP_COPY_REGION" "${BACKUP_COPY_KMS_KEY_ID:-}"
    fi
  fi
  rm -f "$1"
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

if [ "$LOCAL_MODE" = 1 ]; then
  for dir in "$BACKUP_DIR" "${BACKUP_COPY_DIR:-}"; do
    [ -n "$dir" ] && find "$dir" -type f -mtime "+${BACKUP_RETENTION_DAYS:-30}" -delete
  done
fi

# Dead-man's switch: a monitor that expects this ping pages when it stops
# arriving, which also catches the container not running at all.
if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then
  wget -q -O /dev/null --timeout=10 "$BACKUP_HEARTBEAT_URL" || echo "heartbeat failed" >&2
fi
echo "backup $STAMP complete"
