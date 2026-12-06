#!/usr/bin/env bash
set -euo pipefail
umask 077

project=collectz-private
backend="${project}-backend-1"
db="${project}-db-1"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/czbackup.XXXXXXXX")
suffix=$(basename "$scratch" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')
source_db="cz_backup_src_${suffix}"
restored_db="cz_backup_dst_${suffix}"
key_dir=
source_created=false
restore_created=false
cli=/backend/scripts/encrypted-postgres-backup.js

db_exec() {
  docker exec -i "$db" sh -ec 'program=$1; shift; exec "$program" -U "${POSTGRES_USER:-postgres}" "$@"' sh "$@"
}

cleanup() {
  local status=$?
  trap - EXIT
  if [[ "$restore_created" == true ]]; then db_exec dropdb -- "$restored_db" || status=1; fi
  if [[ "$source_created" == true ]]; then db_exec dropdb -- "$source_db" || status=1; fi
  if [[ -n "$key_dir" ]]; then
    docker exec "$backend" node -e '
      const fs = require("node:fs");
      const dir = process.argv[1];
      if (!/^\/tmp\/cz-backup-rehearsal-[A-Za-z0-9]+$/.test(dir)) process.exit(1);
      fs.unlinkSync(dir + "/right");
      fs.unlinkSync(dir + "/wrong");
      fs.rmdirSync(dir);
    ' "$key_dir" || status=1
  fi
  rm -f -- "$scratch/archive.czb" "$scratch/tampered.czb" "$scratch/truncated.czb" "$scratch/negative.out"
  rmdir -- "$scratch" || status=1
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[[ "$suffix" =~ ^[a-z0-9]{8}$ ]]
key_dir=$(docker exec "$backend" node -e '
  const fs = require("node:fs");
  const { randomBytes } = require("node:crypto");
  const dir = fs.mkdtempSync("/tmp/cz-backup-rehearsal-");
  for (const name of ["right", "wrong"]) fs.writeFileSync(dir + "/" + name, randomBytes(48), { mode: 0o600 });
  console.log(dir);
')

db_exec createdb --template=template0 -- "$source_db"
source_created=true
db_exec createdb --template=template0 -- "$restored_db"
restore_created=true

# Use the migration container's owner connection without logging or passing its value as an argument.
export DATABASE_MIGRATION_URL
DATABASE_MIGRATION_URL=$(docker inspect "${project}-migrate-1" --format '{{range .Config.Env}}{{println .}}{{end}}' |
  sed -n 's/^DATABASE_MIGRATION_URL=//p')
[[ -n "$DATABASE_MIGRATION_URL" ]]
docker exec -e DATABASE_MIGRATION_URL "$backend" node -e '
  const { Client } = require("pg");
  const { runMigrationsForClient, getExpectedMigrationVersion } = require("./db/migrations");
  (async () => {
    const db = new URL(process.env.DATABASE_MIGRATION_URL);
    db.pathname = "/" + process.argv[1];
    const client = new Client({ connectionString: db.toString() });
    await client.connect();
    try {
      await runMigrationsForClient(client);
      const { rows: [row] } = await client.query("SELECT max(version)::int AS version FROM schema_migrations");
      if (row.version !== getExpectedMigrationVersion()) throw Error("migration_version_mismatch");
      await client.query("CREATE TABLE backup_rehearsal (id integer PRIMARY KEY, title text NOT NULL, bytes bytea NOT NULL)");
      await client.query("INSERT INTO backup_rehearsal VALUES (1, $1, $2), (2, $3, $4)",
        ["Example Movie", Buffer.from([0, 255]), "Example Book", Buffer.from([42])]);
    } finally { await client.end(); }
  })().catch(() => { console.error("scratch_migration_or_fixture_failed"); process.exitCode = 1; });
' "$source_db" >/dev/null
unset DATABASE_MIGRATION_URL

db_exec pg_dump --format=custom --dbname="$source_db" |
  docker exec -i "$backend" node "$cli" encrypt "$key_dir/right" > "$scratch/archive.czb"
docker exec -i "$backend" node "$cli" verify "$key_dir/right" < "$scratch/archive.czb"
docker exec -i "$backend" node "$cli" recover "$key_dir/right" < "$scratch/archive.czb" |
  db_exec pg_restore --single-transaction --exit-on-error --dbname="$restored_db"

readback() {
  db_exec psql -XAt --set=ON_ERROR_STOP=1 --dbname="$1" <<'SQL'
SELECT string_agg(version::text, ',' ORDER BY version) FROM schema_migrations;
SELECT c.relname || ':' || c.relkind::text || ':' || c.relrowsecurity || ':' || pg_get_userbyid(c.relowner)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'S')
  ORDER BY c.relname;
SELECT tablename || ':' || policyname || ':' || cmd FROM pg_policies
  WHERE schemaname = 'public' ORDER BY tablename, policyname;
SELECT id || ':' || title || ':' || encode(bytes, 'hex') FROM backup_rehearsal ORDER BY id;
SELECT count(*) FROM pg_constraint WHERE conrelid = 'backup_rehearsal'::regclass AND contype = 'p';
SQL
}

baseline=$(readback "$source_db")
[[ "$(readback "$restored_db")" == "$baseline" ]]
echo 'Verified migration history, catalog and row-security policy parity, fixture rows, binary values, and primary key'

# Change ciphertext near the tail and remove bytes from a second copy. No credentials enter host files.
docker exec -i "$backend" node -e '
  const fs = require("node:fs");
  const archive = fs.readFileSync(0);
  archive[archive.length - 17] ^= 1;
  fs.writeFileSync(1, archive);
' < "$scratch/archive.czb" > "$scratch/tampered.czb"
dd if="$scratch/archive.czb" of="$scratch/truncated.czb" bs=1 count=512 2>/dev/null

reject() {
  local label=$1 archive=$2 key=$3
  if docker exec -i "$backend" node "$cli" recover "$key_dir/$key" < "$archive" > "$scratch/negative.out"; then
    echo "Unexpected successful recovery: $label" >&2
    return 1
  fi
  [[ ! -s "$scratch/negative.out" ]]
  [[ "$(readback "$restored_db")" == "$baseline" ]]
  echo "Rejected $label with zero restore bytes and unchanged database"
}
reject wrong-passphrase "$scratch/archive.czb" wrong
reject tampering "$scratch/tampered.czb" right
reject truncation "$scratch/truncated.czb" right
