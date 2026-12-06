# Backup and Restore (Postgres)

This runbook covers safe backup/restore for self-hosted deployments.

## Encrypted PostgreSQL backup

Use a CollectZ source checkout with Node 24 on the Docker host, and target your existing Compose project. The CLI reads a private passphrase file and uses its exact bytes, including any trailing newline. Keep the file outside the checkout, with permissions `0600` or stricter. Use a high-entropy passphrase managed separately from the archive.

```bash
(
set -euo pipefail
umask 077
passphrase_file=/path/to/private/backup-passphrase
mkdir -p backups
archive="backups/collectz_$(date -u +%Y%m%dT%H%M%SZ).czb"
staged=$(mktemp "backups/.collectz-pending.XXXXXXXX")
trap 'rm -f -- "$staged"' EXIT
docker compose --env-file .env exec -T db sh -ec '
  exec pg_dump --format=custom -U "$POSTGRES_USER" --dbname="${POSTGRES_DB:-$POSTGRES_USER}"
' | node backend/scripts/encrypted-postgres-backup.js encrypt "$passphrase_file" > "$staged"
node backend/scripts/encrypted-postgres-backup.js verify "$passphrase_file" < "$staged"
node -e 'require("node:fs").linkSync(process.argv[1], process.argv[2])' "$staged" "$archive"
)
```

Keep the backup directory private and on a filesystem that supports hard links. The temporary file contains only encrypted data. The script publishes the archive after both pipeline commands and authentication succeed. A failed dump, full disk, missing passphrase, or existing output file prevents publication. Update backup freshness only after publication succeeds. A successful `verify` proves authentication and the expected dump signature. Run a restore rehearsal to verify the PostgreSQL contents.

## Encrypted restore to a new database

Use the same PostgreSQL major version as the source for the initial rehearsal. On a different cluster, provision the original owner, runtime, and broker roles and install required extensions before restoring. Use only an archive from a trusted operator. A PostgreSQL dump can contain executable database definitions.

```bash
(
set -euo pipefail
passphrase_file=/path/to/private/backup-passphrase
archive=/path/to/collectz_backup.czb
target=collectz_restore_rehearsal
[[ "$target" =~ ^[a-z][a-z0-9_]{0,62}$ ]]
node backend/scripts/encrypted-postgres-backup.js verify "$passphrase_file" < "$archive"
docker compose --env-file .env exec -T db sh -ec '
  exec createdb -U "$POSTGRES_USER" --template=template0 -- "$1"
' sh "$target"
node backend/scripts/encrypted-postgres-backup.js recover "$passphrase_file" < "$archive" |
  docker compose --env-file .env exec -T db sh -ec '
    exec pg_restore -U "$POSTGRES_USER" --single-transaction --exit-on-error --dbname="$1"
  ' sh "$target"
)
```

An existing target causes `createdb` to fail. Keep the target disconnected from the running app until you validate the migration history, record counts, permissions, sample library items, and integration credential presence. The restore uses a single PostgreSQL transaction. Ownership and grants are retained by default.

Recovery delays all plaintext output until the entire archive authenticates. It stages the decrypted dump in a private temporary directory and cleans it up after normal completion or handled interruption. Set `TMPDIR` to a protected encrypted disk or sufficiently large RAM-backed filesystem before starting. An abrupt system stop can leave the temporary dump on disk. Plan for up to one dump's worth of temporary space. V1 accepts PostgreSQL custom dumps up to 32 GiB.

The archive contains one database dump. Back up media files or object storage, cluster-wide roles and deployment configuration separately. Preserve the original CollectZ integration encryption key and any required previous keys to read restored provider credentials. Keep the archive passphrase separately as well. If it is lost, the archive cannot be decrypted. To change a passphrase, create and independently verify a new archive with the new passphrase before retiring older recovery material.

Maintainers can run `bash ops/backup/rehearse-encrypted-postgres.sh` against the canonical `collectz-private` stack. It creates two scratch databases inside the existing PostgreSQL container, restores a migration-built fixture, checks binary values and schema readback, then exercises wrong-passphrase, tampering, and truncation rejection. It removes the scratch databases and temporary files on exit.

## Recover encrypted JSON and CSV exports

In **Settings → Export**, choose JSON or a CSV file. Select **Encrypt download**, enter a unique passphrase twice, and download the selected file. Each CSV file is encrypted separately. The export passphrase stays in the browser and is separate from the database backup passphrase and integration encryption key. HTTPS or localhost is required for browser encryption. Plaintext remains available through the same controls when encryption is unchecked.

Encrypted exports end in `.json.czb` or `.csv.czb`. They contain the same redacted export data as the corresponding plaintext file. Browser encryption supports files up to 64 MiB. Use a smaller CSV selection when a file exceeds that limit.

To recover offline, put the exact UTF-8 passphrase in a private file outside the checkout, with permissions `0600` or stricter. Avoid adding a newline unless it was part of the passphrase. Use a protected working directory and set `TMPDIR` to protected encrypted storage or a RAM-backed filesystem. The recovery tool authenticates the entire file before writing recovered content to standard output.

```bash
(
set -euo pipefail
umask 077
passphrase_file=/path/to/private/export-passphrase
archive=/path/to/collectz-export.json.czb
output=collectz-recovered.json
staged=$(mktemp "./.collectz-recover.XXXXXXXX")
trap 'rm -f -- "$staged"' EXIT
node backend/scripts/encrypted-postgres-backup.js recover-export "$passphrase_file" < "$archive" > "$staged"
node -e 'require("node:fs").linkSync(process.argv[1], process.argv[2])' "$staged" "$output"
)
```

For CSV, choose the `.csv.czb` input and a `.csv` output name. Use `verify-export` with the same passphrase file and encrypted input to check authentication without producing plaintext. A lost passphrase makes the encrypted file unrecoverable.

## Plaintext backup

From repo root on your Docker host:

```bash
mkdir -p backups
BACKUP_FILE="backups/collectz_$(date -u +%Y%m%dT%H%M%SZ).sql"
docker compose --env-file .env exec -T db \
  pg_dump -U "${DB_USER:-collectz}" -d "${POSTGRES_DB:-collectz}" \
  > "$BACKUP_FILE"
```

Optional compressed backup:

```bash
gzip -f "$BACKUP_FILE"
```

## Plaintext restore

Warning: this overwrites data in the target database.

1. Stop app services (keep DB running):

```bash
docker compose --env-file .env stop frontend backend
```

2. Restore SQL dump file:

```bash
BACKUP_FILE="backups/collectz_YYYYMMDDTHHMMSSZ.sql"
docker compose --env-file .env exec -T db \
  psql -U "${DB_USER:-collectz}" -d "${POSTGRES_DB:-collectz}" \
  < "$BACKUP_FILE"
```

If using `.sql.gz`:

```bash
gunzip -c backups/collectz_YYYYMMDDTHHMMSSZ.sql.gz | \
  docker compose --env-file .env exec -T db \
  psql -U "${DB_USER:-collectz}" -d "${POSTGRES_DB:-collectz}"
```

3. Restart app services:

```bash
docker compose --env-file .env start backend frontend
```

## Validate

```bash
docker compose --env-file .env ps
docker compose --env-file .env logs --tail=100 backend frontend db
curl -s http://localhost:3000/api/health
```

## Suggested Retention

- Keep daily backups for 7 days.
- Keep weekly backups for 4 weeks.
- Keep monthly backups for 3-6 months.

Store backups off-host if possible.

## Backup Freshness Readback

collectZ can show whether your external backup job has reported a recent successful run. The app does not perform scheduled backups itself; your host backup job writes a small JSON marker file, and the backend reads it.

Set these backend environment variables when you want the app to read backup freshness:

```bash
COLLECTZ_BACKUP_STATUS_PATH=/app/backup-status/collectz-backup-status.json
COLLECTZ_BACKUP_FRESHNESS_HOURS=24
```

Example marker file:

```json
{
  "status": "ok",
  "last_success_at": "2026-06-06T06:00:00.000Z",
  "last_started_at": "2026-06-06T05:59:00.000Z",
  "backup_file": "collectz_20260606T060000Z.sql.gz",
  "size_bytes": 12345678
}
```

If the most recent job failed, write:

```json
{
  "status": "failed",
  "last_started_at": "2026-06-06T06:00:00.000Z",
  "message": "pg_dump exited non-zero"
}
```

Mount the marker file into the backend container read-only if the backup job runs on the Docker host. If no marker is configured, the app reports backup freshness as not connected.

## Restore Rehearsal

collectZ shows restore rehearsal readiness, but it does not restore live data from the app. A trustworthy restore plan should be rehearsed in a separate test stack before it is needed.

Recommended rehearsal:

1. Download a current JSON export from Admin Settings.
2. Create a database dump with `pg_dump` from the Docker host.
3. Copy the uploads volume or object storage bucket separately. The app export includes an uploads manifest only, not uploaded image binaries.
4. Start a separate test stack with its own database volume.
5. Restore the SQL dump into the test database.
6. Copy uploaded image binaries into the test uploads volume or connect the test stack to the restored object-storage copy.
7. Start backend and frontend in the test stack.
8. Validate `/api/health`, backend logs, Help > Releases, sample library records, sample uploaded images, and at least one provider-linked record.
9. Compare the value-redacted provider credential presence and lifecycle counts shown in Backup before and after the restore. The restored copy should retain the same configured-slot and lifecycle-event counts for the selected workspace.

## Provider Credential Recovery

CollectZ records provider credential lifecycle evidence without storing credential plaintext, ciphertext, masks, endpoint values, usernames, or request payloads in the lifecycle ledger. The Backup surface reports configured-slot and lifecycle-event counts only.

Use one of these explicit recovery paths:

1. **Verified database restore:** restore a trusted database backup, then confirm that the selected workspace has the expected credential-presence and lifecycle counts. Test the integration normally after the restore.
2. **Credential re-entry:** obtain a current credential from the provider and save it through the owning integration settings. This creates or replaces the encrypted credential and records a new lifecycle event.

Re-entry is not a restoration of the previous secret. Never attempt to reconstruct a credential from a masked suffix, audit entry, lifecycle event, screenshot, log, or backup-status marker. If presence counts decrease unexpectedly and there is no explicit `cleared` lifecycle event, treat the condition as a data-integrity incident: preserve the database backup and sanitized lifecycle evidence before changing the affected integration.

Do not rehearse against the live database or live uploads volume. The app's Restore rehearsal readback is intentionally non-destructive and should be treated as a checklist, not as restore automation.

For version upgrades that change workspace/library ownership or visibility, run the [Upgrade Preservation Audit](50-Upgrade-Preservation-Audit.md) against the restored copy before and after the target backend applies migrations.
