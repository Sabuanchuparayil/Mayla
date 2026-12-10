#!/bin/sh
# Restore a PostgreSQL backup into a database that is NOT production.
#   restore.sh <dump file | s3 key> <target database URL>
# The target must already exist (with the postgis extension available). Refuses
# to run against a database that already has tables unless FORCE=1.
set -eu

SRC="${1:?usage: restore.sh <dump file | s3 key> <target database URL>}"
TARGET="${2:?usage: restore.sh <dump file | s3 key> <target database URL>}"
TARGET="${TARGET%%\?*}"

if [ ! -f "$SRC" ]; then
  : "${BACKUP_BUCKET:?BACKUP_BUCKET is required to fetch $SRC}"
  aws s3 cp "s3://$BACKUP_BUCKET/$SRC" /tmp/restore.dump --region "${AWS_REGION:-me-central-1}" --only-show-errors
  SRC=/tmp/restore.dump
fi

TABLES="$(psql "$TARGET" -Atc "select count(*) from information_schema.tables where table_schema='public'")"
if [ "$TABLES" != "0" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "target already has $TABLES tables; set FORCE=1 to restore over it" >&2
  exit 1
fi

psql "$TARGET" -qc "CREATE EXTENSION IF NOT EXISTS postgis"
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$TARGET" "$SRC"
echo "restored $SRC"
psql "$TARGET" -Atc "select 'users', count(*) from users union all select 'profiles', count(*) from profiles union all select 'matches', count(*) from matches"
