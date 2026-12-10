# Backups and restore drill

## Where data lives, and why (decided December 2026)

| What | Region | Why |
|---|---|---|
| App, databases, photos (S3), primary backups | **UAE — `me-central-1`** | The first market is the UAE, so personal data stays in-country and only the UAE PDPL applies. |
| Backup copy | **A region outside the Gulf** (e.g. `eu-central-1` or `eu-west-1`) | A regional event can take every zone of a region at once. |
| ~~Bahrain `me-south-1`~~ | not used | AWS reported that data hosted only there was permanently lost in 2026 (check the AWS Health Dashboard for the current status). |

Not in the Gulf, and therefore worth a conscious decision: **Rekognition Face
Liveness is not available in the UAE** (nor Bahrain). When liveness is built it
sends a face video to Mumbai or Ireland, which is a cross-border transfer of
biometric (sensitive) data: it needs explicit consent in the app, a processing
agreement with AWS, no retention of the frames, and a lawyer's sign-off — or a
liveness provider that processes inside the Gulf.

Saudi Arabia and Egypt restrict transfers abroad more tightly than the UAE. Do
not launch there on this setup: AWS's Saudi region was due in December 2026
(confirm it is live), and Egypt needs its own legal review first.

## What runs

The `backup` service in `docker-compose.yml` runs `ops/backup/backup.sh` every
day at `BACKUP_HOUR_UTC` (default 02:00 UTC):

| Data | How | Object key |
|---|---|---|
| PostgreSQL / PostGIS | `pg_dump --format=custom`, verified with `pg_restore --list` | `postgres/<UTC stamp>.dump` |
| MongoDB (chat) | `mongodump --archive --gzip` | `mongo/<UTC stamp>.archive` |

Each file is written to **both** `BACKUP_BUCKET` (UAE) and `BACKUP_COPY_BUCKET`
(`BACKUP_COPY_REGION`, outside the Gulf), encrypted with a customer-managed KMS
key per bucket when `BACKUP_KMS_KEY_ID` / `BACKUP_COPY_KMS_KEY_ID` are set. With
no copy bucket the run **fails** instead of keeping one copy;
`BACKUP_ALLOW_SINGLE_REGION=1` is the deliberate override.
Redis is not backed up: it holds sessions, OTPs, rate limits and caches only.

## One-time setup (not done by the code)

1. Enable the **UAE region** in the AWS account (it is an opt-in region), and the
   second region if it is opt-in too.
2. Create two **private** S3 buckets — one in `me-central-1`, one in the second
   region — with versioning on, public access blocked, and **Object Lock**
   (governance mode, 30 days) so a leaked credential cannot delete history.
3. Add a lifecycle rule to each bucket expiring `postgres/` and `mongo/` objects
   after **30 days** (the privacy page promises this).
4. Create a KMS key in each region (customer-managed; the key policy limits who can decrypt).
5. Create an IAM user for backups with `s3:PutObject` and `kms:GenerateDataKey`
   on those two buckets/keys **only** (no read, no delete: a compromised app host
   must not be able to destroy or read backups). Set `BACKUP_BUCKET`,
   `BACKUP_COPY_BUCKET`, `BACKUP_COPY_REGION`, the two key ids and
   `BACKUP_AWS_ACCESS_KEY_ID` / `BACKUP_AWS_SECRET_ACCESS_KEY`.
6. Create a heartbeat monitor (e.g. healthchecks.io) expecting one ping a day and
   paging on silence; set `BACKUP_HEARTBEAT_URL`. This is what tells you the
   container stopped or the job has been failing, which logs alone never will.
7. Use a *separate* read-only IAM identity for restores.
8. Have a UAE-qualified lawyer review the privacy page's wording on the backup
   transfer (and, later, liveness) before launch, and keep the page in step with
   what is really configured here.

## Restore drill (do this once before inviting real users, then quarterly)

A backup you have not restored is a hope, not a backup.

```sh
# 1. Fetch the newest dump and restore it into a scratch database — never production.
#    Do it once from the UAE bucket AND once from the copy outside the Gulf
#    (BACKUP_BUCKET + AWS_REGION of the copy): the second is the one you will
#    need if the region is gone.
createdb restore_drill
BACKUP_BUCKET=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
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

Postgres backup -> restore round trip (rows, tables and the GiST index), the
refusal to restore over a non-empty database, and the two-copy behaviour (both
directories written, and a run with no second copy configured fails) were
exercised against a local PostGIS database. The S3 uploads, KMS encryption,
Object Lock, MongoDB dump/restore, the daily loop in the container and the
heartbeat were **not** run — there was no AWS account or MongoDB available — so
run the drill above against the real buckets first.
