# Backup and Restore (Postgres)

This runbook covers safe backup/restore for self-hosted deployments.

## Backup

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

## Restore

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
