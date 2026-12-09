#!/bin/sh
# Runs backup.sh every day at BACKUP_HOUR_UTC (default 02) and keeps going after
# a failure, so one bad night does not stop the next.
set -u
HOUR="${BACKUP_HOUR_UTC:-02}"
while true; do
  now="$(date -u +%s)"
  next="$(date -u -d "$(date -u +%Y-%m-%d) $HOUR:00:00" +%s 2>/dev/null || echo 0)"
  [ "$next" -le "$now" ] && next=$((next + 86400))
  [ "$next" -gt "$now" ] || next=$((now + 86400))
  sleep $((next - now))
  /opt/backup/backup.sh || echo "backup FAILED at $(date -u +%FT%TZ)" >&2
done
