# Backups and restore drill

## What runs

The `backup` service in `docker-compose.yml` runs `ops/backup/backup.sh` every
day at `BACKUP_HOUR_UTC` (default 02:00 UTC):

| Data | How | Object key |
|---|---|---|
| PostgreSQL / PostGIS | `pg_dump --format=custom`, verified with `pg_restore --list` | `postgres/<UTC stamp>.dump` |
| MongoDB (chat) | `mongodump --archive --gzip` | `mongo/<UTC stamp>.archive` |

Objects go to `s3://$BACKUP_BUCKET` in `me-south-1` with server-side encryption.
Redis is not backed up: it holds sessions, OTPs, rate limits and caches only.

## One-time setup (not done by the code)

1. Create a **private** S3 bucket in `me-south-1`, versioning on, public access blocked.
2. Add a lifecycle rule expiring `postgres/` and `mongo/` objects after **30 days**.
3. Create an IAM user for backups with `s3:PutObject` on that bucket **only**
   (no read, no delete: a compromised app host must not be able to destroy backups).
   Set `BACKUP_BUCKET`, `BACKUP_AWS_ACCESS_KEY_ID`, `BACKUP_AWS_SECRET_ACCESS_KEY`.
4. Create a heartbeat monitor (e.g. healthchecks.io) expecting one ping a day and
   paging on silence; set `BACKUP_HEARTBEAT_URL`. This is what tells you the
   container stopped or the job has been failing, which logs alone never will.
5. Use a *separate* read-only IAM identity for restores.

## Restore drill (do this once before inviting real users, then quarterly)

A backup you have not restored is a hope, not a backup.

```sh
# 1. Fetch the newest dump and restore it into a scratch database — never production.
createdb restore_drill
BACKUP_BUCKET=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
  ops/backup/restore.sh postgres/<stamp>.dump postgresql://USER:PASS@HOST:5432/restore_drill

# 2. Check the row counts printed at the end against production, and spot-check
#    a recent user and a match. Confirm the spatial index came across:
psql restore_drill -c "select indexname from pg_indexes where indexname = 'profiles_location_idx'"

# 3. MongoDB:
mongorestore --uri "mongodb://.../restore_drill" --archive=mongo/<stamp>.archive --gzip

# 4. Drop the scratch databases.
```

Record the date, the stamp restored and how long it took. If any step needed
guessing, fix this document.

## Verified here

Postgres backup -> restore round trip (rows, tables and the GiST index) and the
refusal to restore over a non-empty database were exercised against a local
PostGIS database. The S3 upload, MongoDB dump/restore, the daily loop in the
container and the heartbeat were **not** run — there was no AWS account or
MongoDB available — so run the drill above against the real bucket first.
