# CI/CD and Registry Deploy (Homelab-Friendly)

This project now supports a simple runtime deploy flow using prebuilt images.

## Goal

Homelab users should not need to build images locally.

Expected operator flow:

1. Start from the generated public `docker-compose.yml` and adjust env names/values if needed.
2. Copy and modify `.env` from `env.example`.
3. Pull and run containers with `docker compose up -d`.

## GitHub Actions Pipeline

Workflow file:

- `.github/workflows/docker-publish.yml`

Pipeline behavior:

- Reads version from `app-meta.json` and validates it matches:
  - `backend/package.json`
  - `frontend/package.json`
- Fails if any version value is out of sync.
- On tag builds (`v*`), validates tag version equals `app-meta.json` version.
- Builds and pushes images to GHCR:
  - `ghcr.io/<owner>/collectz-backend`
  - `ghcr.io/<owner>/collectz-frontend`
- Tags include:
  - `<semver>` (example `1.6.5-r1`)
  - `<major.minor>` (example `1.6`)
  - `sha-<commit>`
  - `latest` (default release channel)
- Release channel meaning:
  - Exact semver tags such as `3.4.110` are immutable release pins.
  - Moving minor tags such as `3.4` point to the newest published release in that minor line.
  - `latest` points to the default release.
  - `stable` is retained as a compatibility tag for older deployments that explicitly use it.
  - `stable-<major.minor>` points to the promoted stable release for that minor line.
- Injects build metadata during build:
  - backend image: `APP_VERSION` and `GIT_SHA`
  - frontend image: `VITE_APP_VERSION`, `VITE_GIT_SHA`, and `VITE_BUILD_DATE`
  - `GIT_SHA` is injected as short SHA for cleaner UI display where surfaced.

Result: nav/version + `/api/health` build fields come from image build, not operator runtime commands.

### Docker Hub mirror

On a successful main or version-tag push in the upstream repository, the **Mirror release images to Docker Hub** job copies the scanned GHCR manifests to `docker.io/hkrewson/collectz-backend` and `docker.io/hkrewson/collectz-frontend` by digest. It uses the repository variable `DOCKERHUB_USERNAME` and the Actions secret `DOCKERHUB_TOKEN`, whose account must have write access to both repositories.

The job verifies each copied tag against its build digest and prints that result in the job log. It copies the version and commit tags. It also copies the minor and latest tags when their GHCR digests still match the current release, so a late job skips a moving tag that has already advanced. Stable tags continue through separate GHCR promotion.

If publishing fails, check the mirror job's login, copy, or digest verification step and rerun the failed job. A mirror failure is reported separately from the already-published GHCR images.

Supported Node baseline:

- The supported Node 24 maintenance-LTS baseline is `24.22.1` or a later Node 24 security patch. Production images use the exact patch tag `node:24.22.1-alpine`; update the Dockerfiles, operational helper images, CI selectors, `.nvmrc`, and engine range together when the baseline advances.
- The frontend uses Node 24.22.1 only for dependency installation and the Vite build; the shipped frontend runtime remains static assets served by Nginx.
- Backend `package.json` declares `>=24.22.1 <25` so unsupported local installs fail visibly instead of silently drifting from CI and production.
- Node runtime advisories are separate from npm package audits. Keep the Node base image and CI runtime on a fixed upstream security release even when `npm audit` reports no package vulnerabilities.
- Backend development uses Node's built-in `--watch` mode so a separate file watcher package is not needed in the backend dependency tree.
- Release `dependency-scan` audits production dependencies with `--omit=dev`; it does not cover development/build tools such as Vite or source-map consumers. When a tooling advisory is reported, run full `npm audit` in both application directories and review Dependabot's lockfile path in addition to the release gate.

Migration safety in CI:

- `migration-check` runs schema migrations against ephemeral Postgres.
- Validates the OpenAPI baseline contract with `npm run test:openapi`.
- Treats the empty-database append-only migration result as the only fresh-install authority. The legacy-named `test:init-parity`/`init-parity-evidence` compatibility surface now proves the complete migration sequence, inventories relations, columns, indexes, constraints, triggers, functions, scope-security objects, migration rows, feature flags, and required bootstrap rows, and fails if the retired hand-maintained `init.sql` reappears.
- Verifies critical columns expected by current release.
- Runs restore-based rollback and latest-schema authority rehearsal (`npm run test:migration-rehearsal`). The harness first restores the pre-upgrade snapshot and requires baseline row-count/version parity. It separately restores a database-native PostgreSQL template snapshot of the fully upgraded migration-built database, provisions an ephemeral non-owner runtime/broker pair, and requires exact post-upgrade counts plus all migration versions, required bootstrap rows, external migration mode, and non-owner runtime authority. The artifact names this restore method explicitly; portable dump/restore remains an operator rehearsal responsibility.
- The generic rehearsal selects the newest real upgrade boundary: it uses the lesser of the reviewed identity-certification marker and `latest migration - 1`. This prevents a current certification marker from collapsing the rehearsal into an invalid `latest -> latest` run. Identity certification still evaluates its reviewed marker independently and may correctly report `not_required` when no newer identity-sensitive migration exists.
- Evaluates migrations after the selected baseline for identity-sensitive tables, roles, ownership, encryption, or audit storage. When matched, `npm run test:identity-upgrade-certification` creates a runtime-only synthetic identity and proves password, concurrent-session, workspace/library-role, personal API credential, and service credential behavior through the real HTTP server before upgrade, after the production migration runner, and after snapshot restore.
- Uploads artifact `migration-rehearsal-evidence.json` for generic schema, row-count, rollback, and restored-runtime authority traceability. Hosted and local release preflight reject a missing/failed top-level status, count drift, stale migration version, incomplete restored chain, missing bootstrap state, owner runtime credential, unredacted principal, or a restore method other than the documented PostgreSQL template snapshot.
- Uploads artifact `identity-upgrade-certification-evidence.json`, whose `status` is `passed` when certification was required or `not_required` with the evaluated migration versions when it was not. Exact identity and credential continuity is compared with runtime-keyed fingerprints held only in memory; the written artifact contains identifiers, presence flags, and policy results, and rejects fingerprints, usable fixture credentials, and credential-bearing commands.
- Starts the migration-check PostgreSQL container inside the job with a runtime-generated masked credential, exports the connection URLs only through the job environment, and removes the container in an `always()` cleanup step.
- `backend/config/identity-upgrade-policies.json` is the reviewed source for the last certified migration version, default preservation behavior, and exact migration-version overrides that intentionally revoke existing sessions or API credentials or clear active scope. CI evaluates every migration newer than `certifiedThroughVersion`, so a release containing multiple migrations cannot hide an earlier identity-sensitive change behind an unrelated final migration. Advance the marker only after that range has passed certification and becomes the established release baseline.
- Uploads `init-parity-evidence.json` with explicit migration-authority version checks, schema/bootstrap inventory counts, positive `init.sql` retirement evidence, and no database credentials or row payloads. The artifact name is retained for release-tool compatibility; it no longer represents a second schema comparison.
- Certifies the non-owner runtime database role (`npm run test:runtime-role-certification`, since `3.24.14`): in a scratch database it migrates a legacy owner-created install to `latest - 1`, runs the same migrate-and-provision path as the Compose `migrate` service, and proves with raw SQL that the runtime role can perform application DML and read legacy rows but cannot create, alter, drop, truncate, index, or disable triggers on tables, write `schema_migrations`, create schemas/roles/databases, grant itself `BYPASSRLS`, or assume the owner role; that future migration-created tables inherit runtime grants; and that the startup guard rejects the owner credential and owner-role members. Its redacted provisioning inventory also requires exact runtime/broker role attributes, zero inherited memberships, bounded database/schema/table/sequence/function grants, the owner-scoped default privileges needed by later migrations, one broker mapping, and no public execution on scope-control functions. Role names and passwords are ephemeral and are never written to the uploaded `runtime-role-certification-evidence.json`. Hosted release preflight downloads and validates this artifact against the same run's migration rehearsal; a missing, stale, non-redacted, or contract-drifted inventory is blocking.

Compose-backed jobs (`compose-smoke`, `rbac-regression`, `browser-regression`, and the hosted Core `runtime-smoke`) generate both `DB_PASSWORD` and `DB_RUNTIME_PASSWORD`. The stack starts the one-shot `migrate` service with the owner credential first; the backend receives only the runtime credential under `DATABASE_RUNTIME_ROLE_POLICY=enforce`, so in-container smoke scripts run with DML-only privileges. If the backend never becomes healthy, check `docker compose logs migrate` before the backend logs.

The Core `compose-smoke` also runs `backend/scripts/bluray-consolidation-replay-smoke.js` in the backend container. The 300 fixture verifies capture and import replay through Work consolidation and Undo. Counts and IDs prove replay preserves the existing catalog row, Edition, copy, observation, and variant. The fixture also submits fresh collection batches and verifies ordinary Include, explicit extra-copy confirmation, separate releases, and the restored Work after Undo. Test failures include the expected and actual scoped API response status or record counts.

Core `compose-smoke` runs `backend/scripts/plex-work-consolidation-smoke.js` against the running Core app with a loopback Plex fixture and an isolated test workspace. The smoke checks media, identity, variant, Edition, and copy IDs and verifies that the refreshed metadata reaches the correct movie through two successive Work merges and staged Undo. It replays the Blu-ray.com capture at each hop and compares scoped library state before and after a rejected out-of-order Undo. It also checks the chronological Work history, affected Editions and copy counts, and the restored Undo target. Core browser regression exercises those Undo actions from the final Work's drawer. A failure reports the scoped response status, failed state assertion, or browser trace. The fixture removes its integration settings and retains its isolated append-only identity history until the CI database is discarded.

Core `compose-smoke` also runs `backend/scripts/bookorbit-merge-resync-smoke.js`. An isolated workspace uses a loopback BookOrbit OPDS feed and native metadata endpoint. The fixture reads its seeded workspace ID directly because Core hides that ID in the auth scope response. It verifies the session’s active library against the seeded library. The check asserts repeated sync targets, stable identity and provider IDs, immutable observations, and an Undo conflict when a lock changes. Failures report the scoped HTTP status or assertion. The fixture archives its connection and retires its actor because the identity and source observation history is append-only.

The same BookOrbit smoke runs print book, digital book, and comic Edition Apply and Undo, with repeated re-sync in each state. The digital fixture keeps the PDF and unspecified digital Editions separate from two matching EPUB copies. The comic fixture requires the complete barcode, checks equivalent UPC-A and EAN-13 forms, and keeps the alternate cover separate. Browser regression verifies the corresponding previews and confirmation in the Books and Comics drawers.

The Core CSV browser regression stages an EPUB and then a PDF with the same ISBN. It checks that mismatched Edition and copy selections are rejected, links the PDF as a separate Edition under the existing Work, and verifies that replay preserves both copies.

The same gate checks that selecting a copy under a grouped Edition updates its original source Edition. It rejects the preview saved before grouping, applies a refreshed review, and checks the original copy and Edition IDs after Undo and Apply replay.

The Core library lifecycle browser suite verifies Search on desktop and mobile. It checks current-library title, ISBN, and UPC lookup, opens a matched record in its drawer, and verifies that older libraries in the same workspace do not expose a switcher. A two-user fixture verifies that search results and direct record reads respect each user's library and that client-supplied library scope is rejected. Mixed collection results open the existing Art, Collectibles, and Events drawers, and archived records and disabled domains are excluded. Failure evidence includes the browser trace and scoped HTTP status. The fixtures clean up test records and restore any temporary feature flag changes. Consolidation browser fixtures enter the Library using the authenticated session established during API setup.

Provider ID coverage seeds the same numeric ID for BookOrbit and Blu-ray.com, including a Blu-ray.com release in a separate user's library. The suite checks exact-match ranking against text matches, provider prefixes, and the desktop and mobile drawers for same-title records. The Import suite establishes the library scope before opening Calibre staging or Blu-ray comparison and holds the Calibre error response until the pending state is verified.

The Integrations browser suite verifies category and provider navigation, including the mobile category selector, existing provider bookmarks, and provider-specific test feedback after switching tabs. It exercises the shared workspace settings view against the running stack and checks the existing Platform runtime tabs separately. The BookOrbit fixture verifies that a new schedule uses the authenticated library, a failed schedule request can be retried without recreating the connection, and turning off automatic sync retains the existing destination. Credential actions use an intercepted response and an ephemeral password fixture so no real provider keys are required.

The consolidation smoke clients share the job's default production API request budget. They send the current CSRF cookie as the matching header for mutations and fetch a token only when the cookie is missing. If this sequence reports HTTP 429, inspect the failing path and the limiter headers before changing any thresholds. Never include cookie values in the failure evidence.

Core `compose-smoke` runs `backend/scripts/edition-chain-http-smoke.js` in the backend container. The same loopback Plex fixture used by the Work smoke refreshes the playback file and overview after each Edition merge and Undo. The test checks stable Plex identity and variant IDs, the complete physical inventory, and Blu-ray.com replay to the visible Edition. It compares scoped state after rejected Undo and checks the migration guard directly. The history assertions cover chronological readback, grouped Edition IDs, historical copy counts, the next Undo, summary immutability, and earlier receipts without summaries. A second chain exercises fresh batch Include, explicit extra-copy confirmation, and stale confirmation rejection, including the new copy in its Undo count. Failures report the scoped HTTP status or failed assertion. The test removes integration settings, retires its actor, and retains scoped append-only identity history until the CI database is discarded.

Core browser regression verifies that Library suggestion decisions hide the unordered pair after refresh, that either movie can restore a dismissed or deferred suggestion, and that the original Work, Edition, and Owned Copy IDs survive every decision. It checks reviewer, date, and reason readback and confirms that an earlier Workspace Merge Review deferral stays active when its paired dismissal is restored. The same suite checks that the Library API rejects a decision targeting a sibling-library movie. The shared Workspace Merge Review smoke covers compatibility with the existing feedback records.

Core browser regression also enters distinct reasons for Work and Edition Apply and Undo on the 300 fixtures and checks that the matching history rows render those reasons. API and browser assertions check the sanitized history and preserve the existing Work, Edition, and Owned Copy behavior.

Security and release gates in CI:

- `rbac-regression` also runs the machine-checked workspace ownership contract, the production-shaped workspace authorization certification smoke, the sensitive-operation inventory contract, and live recent-reauthentication non-mutation proof. The ownership snapshot must classify every table and route declaration and certify maintained job/provider/search/export/audit paths; its table names are checked directly against the live migration-built PostgreSQL catalog rather than parsed from a duplicate schema file. The authorization smoke proves anonymous, read-only, sibling-workspace, identifier-tampering, provider, and durable-job denial. Its durable-job fixture must use a production-allowlisted job type with matching relational workspace/library ownership so the readback assertion certifies authorization rather than bypassing the supported job contract. The sensitive-operation checks prove safe credential status readback plus CSRF, stale-session, sibling-session, non-session credential, password-proof, credential mutation, support-delegation, and audit-retention behavior without retaining fixture secrets.
- `rbac-regression` runs the external identity registry certification under the provisioned non-owner runtime role and uploads `external-identity-certification-evidence`. Release preflight requires its migration version to match the latest migration in the same run's migration-rehearsal evidence, at least 15 passed checks, and no failed UUID, provider-instance, cross-workspace, lifecycle, credential-separation, append-only-event, or unscoped-read assertion.

- Local CI/CD release gate (`npm run release:local-gate`) for pre-push maintainer validation before public CI runs.
- Frontend quality gate: Vitest plus ESLint and Prettier enforcement on files changed by the pushed commit. The existing report-first full-source baseline remains available through `npm run quality:frontend`; new changes may not add formatting or lint failures.
- CodeQL code scanning for JavaScript/TypeScript source analysis.
- Secret leak scan (gitleaks) against repository history and current tree.
- Dependency vulnerability scan (`npm audit`) on backend/frontend dependencies under Node 24.22.1 so each committed lockfile is validated against the supported runtime baseline; this does not scan Node's bundled OpenSSL, c-ares, certificate store, or Undici components.
- Dependency Watch runs weekly, on demand, and for pull requests that change root/backend/frontend dependency manifests, lockfiles, or the workflow itself. It clean-installs root tooling plus both applications under Node 24.22.1, reports root tooling and production dependency audit counts, and uploads partial summaries/artifacts even when one ecosystem's clean install fails.
- RBAC regression gate (API-level ownership/role/scope allow-deny checks), including the live Postgres auth-token abuse smoke for reset/invitation/verification replay, concurrency, CSRF non-mutation, session revocation, invalid token states, enumeration resistance, audit allowlist/value-leakage checks, focused reset rate limiting, and the dedicated invitation mutation limiter.
- Playwright browser-regression gate against the live compose stack for the maintained Core regression set, including auth, events/collectibles, shared Help behavior, imports, integrations, library lifecycle, multiformat browsing, and now-playing behavior.
- Hosted `runtime-smoke` job (`core-runtime-smoke`) with a `Core runtime` step that first proves `schema_migrations` is absent from its new database, then starts the one-shot migration/provisioning service and verifies the running non-owner backend sees every migration, required bootstrap rows, external migration mode, and the append-only migration chain as its authority. It invokes the evidence script directly with `node` because the production backend image deliberately removes `npm`/`npx`, uploads `runtime-migration-authority-evidence.json`, and then verifies shared surfaces still work while control-plane-only APIs stay unmounted. A missing empty-database observation, incomplete migration chain, owner runtime credential, missing bootstrap state, unavailable production-image command, or edition-boundary failure is blocking and is investigated from the artifact, Compose logs, and failing step output.
- Required control-plane runtime certification uses `backend/scripts/control-plane-runtime-authority-certification.js` inside the existing canonical backend container. The caller passes the canonical migration service's maintenance URL without logging it. The harness creates an empty scratch database inside the existing PostgreSQL service, applies every migration, provisions ephemeral runtime/broker roles, starts a production-mode Platform backend on an unpublished container-local port, runs the complete Platform edition boundary smoke, writes `backend/artifacts/control-plane-runtime-authority-evidence.json`, and removes the temporary process, database, and roles. It does not start another Compose project, publish another port, create another volume, or touch retained application rows.
- The committed control-plane artifact is release-preflight input because the private Platform/Cairn environment is unavailable to the public workflow. The `prepare` job uploads it as `control-plane-runtime-authority-evidence`, and release preflight downloads that artifact explicitly because the preflight job does not check out repository files. It must match the current migration rehearsal, identify the append-only migration chain and empty database origin, preserve bootstrap rows, use the redacted non-owner runtime credential under external migration mode, load the Platform workspace contract, and pass all startup/boundary checks. A missing upload/download is blocking. On failure, preserve the failed phase, canonical backend/database logs, and scratch cleanup readback; never retain credential-bearing commands or URLs.
- The hosted Core check and canonical control-plane certification are complementary. The Core artifact proves fresh migration-built Core runtime origin; the local control-plane artifact proves the Platform runtime can start from the same authority inside the canonical stack. The ordinary retained-stack Platform boundary smoke remains useful after rebuilds, but it no longer substitutes for migration-built origin evidence.
- Core runtime also runs the MCP SDK contract check in its disposable database. It verifies exact BookOrbit book and comic lookup, proposal scope and replay, sibling-library denial, and unchanged canonical metadata through submission until session-based review and Apply. Failures appear in the Core runtime step output with HTTP statuses and assertion context.
- The MCP runtime fixture checks proposal readback as Pending, Stale after an intervening canonical edit, and Decided after human approval. Core browser regression starts at the local administrator sidebar and verifies that Review opens the exact observation in Books or Comics. The failed browser step includes the locator and uploads the trace and screenshot.
- Import browser coverage checks the file-first landing, separate intake lists, Activity job and file readback, and legacy routes. Review coverage starts from the bell or Dashboard and checks the exact observation and removal of pending indicators after a decision. Core and Platform MCP smoke verify that Dashboard attention readback excludes sibling-library records.
- OpenAPI contract validation gate for key auth/admin/media endpoints.
- Container image vulnerability scan (Trivy) for backend/frontend images.
- SBOM generation (CycloneDX JSON) for backend/frontend images, uploaded as CI artifacts.
- Release preflight runs on `main` release-candidate pushes before auto-tagging and on explicit `v*` tag pushes; it generates a go/no-go checklist artifact and fails if required evidence artifacts are missing.
- Runtime topology policy check (blocks undeclared Redis/runtime drift).
- Compose smoke check:
  - stack boots,
  - backend/frontend health checks pass,
  - `/api/health` version matches release version,
  - security headers (`x-content-type-options`, `x-frame-options`, `strict-transport-security`) are present,
  - CSRF/session cookies are issued with secure attributes (`Secure`, `SameSite=Strict`, and `HttpOnly` for session),
  - unauthenticated `/api/auth/me` returns `401`.

Source code scanning:

- `.github/workflows/codeql.yml` runs CodeQL for JavaScript/TypeScript on pushes, pull requests, a weekly schedule, and manual dispatch.
- Public repositories run the job by default. For a private repository with GitHub Code Security and advanced code scanning enabled, set the repository Actions variable `CODEQL_ENABLED` to `true`. Otherwise the analysis job is skipped.
- CodeQL is an advisory source-analysis layer at introduction; it does not replace dependency scanning, gitleaks, Trivy, SBOM, RBAC, browser regression, or runtime-smoke gates.
- Maintain `docs/wiki/49-Dependency-PR-and-CI-Security-Coverage.md` as the coverage map for dependency PR disposition and CI security posture.
- Use `npm run release:local-gate:full` when local CodeQL, secret scan, runtime smoke, browser regression, and image/SBOM readiness should be attempted before push.

Playwright packaging boundary:

- The root-level Playwright package is tracked in git as test infrastructure and installed in CI for browser-regression jobs.
- Browser workflows pin `ubuntu-24.04`, which is supported by the lockfile-pinned Playwright `1.59.1` browser toolchain. Do not move these jobs back to `ubuntu-latest` while it resolves to Ubuntu 26.04: Playwright refuses the Chromium install before application tests start. The workflows install Chromium without `--with-deps` because the pinned hosted image provides the required system libraries and this avoids making the gate depend on optional APT/font-package mirrors. An install or launch failure still fails the gate and must be treated as evidence that the runner/toolchain assumption needs review; preserve the install log when no Playwright artifact bundle is produced.
- It is not part of the production runtime images.
- Saved Playwright auth/session bootstrap state must stay outside uploaded CI artifact paths.
- CI should use per-run random browser-regression bypass credentials, not fixed shared token strings.
- Runtime containers are still built only from:
  - `backend/package*.json` via `backend/Dockerfile`
  - `frontend/package*.json` via `frontend/Dockerfile`
- Browser tests run alongside the compose stack, not inside the shipped app images.

Default blocking threshold:

- Any detected committed secret blocks CI.
- `critical` vulnerabilities block CI.
- `high` findings are triaged and tracked for remediation.

Release preflight runs additionally block on missing required preflight evidence artifacts before `main` auto-tagging or explicit tagged release confirmation.

Observability release evidence:

- Local/release-shaped closeout should run:
  - `npm --prefix backend run test:observability-evidence`
- The local runner defaults to the retained `collectz-private` project, `docker-compose.localhost.yml`, and `http://localhost:3201`; it fails before mutation if the canonical database, backend, frontend, application network, or health endpoint is unavailable.
- Prometheus/Grafana, Graylog, Loki, and syslog resources use fixed isolated `collectz-observability-*` projects and ephemeral host ports so retained operator stacks can remain online. The runner removes those auxiliary containers and volumes after the rehearsal and never uses cleanup against the canonical application project.
- `RELEASE_COMPOSE_PROJECT`, `RELEASE_COMPOSE_EXTRA_FILES`, and `OBSERVABILITY_HEALTH_URL` are explicit overrides for hosted or maintainer-authorized noncanonical environments, not ordinary local defaults.
- That writes:
  - `artifacts/observability-evidence/observability-release-evidence.json`
- The current intent is release evidence first:
  - canonical topology preflight runs before any fixture or rebuild action,
  - persistence/recreate rehearsals run automatically there,
  - supported collector-path smokes and intentional bad-collector drills now run automatically there,
  - isolated auxiliary cleanup, backend configuration restore, and final stack health are also captured there,
  - and this should not be treated as an every-PR blocking gate by default.

## Homelab Deploy Using Registry Images

1. Prepare `.env`:

```bash
cp env.example .env
```

2. Set required secrets in `.env`:

- `DB_PASSWORD`
- `DB_RUNTIME_PASSWORD`
- `SESSION_SECRET`
- `INTEGRATION_ENCRYPTION_KEY`

For optional deployment settings, use `docs/wiki/48-Deployment-Environment-Reference.md`. Keep `env.example` limited to the small startup surface.

3. Deploy:

```bash
docker compose --env-file .env pull
docker compose --env-file .env up -d
```

## Upgrade Process (Homelab)

```bash
# update repo files

docker compose --env-file .env pull
docker compose --env-file .env up -d
```

## Maintainer Release Process

For provisioned first-party download channels, follow the [signed release manifest operator guide](../security/release-manifest.md). Backend unit checks exercise signing and verification with ephemeral keys. Retain the report-only verifier result and exit status for a signing rehearsal. Production signing keys belong on the signing machine under operator control.

1. Update `app-meta.json` version.
2. Run `node scripts/sync-app-meta.js` to sync backend/frontend package versions.
3. Run `node backend/scripts/export-release-feed.js` so the in-app `Help > Releases` snapshot includes the new semver.
4. Run `npm --prefix backend run test:release-preflight-local` to generate local dependency-audit artifacts and `preflight-go-no-go.md` before the tagged release handoff.
5. Commit and push.
6. CI builds and publishes images with embedded build metadata.
7. Optionally create git tag `vX.Y.Z` (or pre-release like `v1.6.5-r1`).

## Release Cadence and Stable Promotion

- `latest` is published at least weekly when `main` is green, typically as the Sunday release train.
- Additional `latest` releases may be cut during the week for security fixes, important runtime fixes, or completed feature slices.
- `stable` is promoted manually from an already-published exact release after at least seven days of clean maintainer homelab use and no known blocker.
- Stable promotion is handled by `.github/workflows/promote-stable.yml`. It verifies the git tag, release note, successful release workflow, and backend/frontend exact-version images before retagging those images as `stable` and `stable-<major.minor>`.
- Stable promotion retags existing image digests; it does not rebuild images.

Browser-regression expectation:

- Maintain the root Playwright manifest and lockfile in git.
- Run `npm run release:local-gate` before push, or install the opt-in hook with `npm run release:install-hooks`.
- Keep `.github/workflows/docker-publish.yml` running `test:browser:core-regression` before publish/release jobs; the smaller `test:browser:core` target remains a focused local convenience target.
- Keep `.github/workflows/docker-publish.yml` running the hosted Core `runtime-smoke` gate before publish/release jobs, and keep canonical-stack control-plane runtime certification in the release closeout so both edition contracts remain enforced at their available boundaries.
- Keep `.github/workflows/browser-captures.yml` as a separate manual screenshot-generation path for support/docs visuals instead of folding capture mode into the blocking regression gate.
- Do not add Playwright browsers or the root test harness as dependencies of the shipped backend/frontend runtime images.

## Saved-view RLS pilot certification (3.26.0)

`migration-check` runs `test:saved-view-rls-certification` using its masked PostgreSQL admin URL and uploads `saved-view-rls-evidence/saved-view-rls-evidence.json`. The check uses scratch databases and ephemeral runtime/broker roles, verifies raw-SQL CRUD isolation and scope spoof denial, blocks parent-delete cascade bypass, certifies migration/backfill and fail-closed ambiguous ownership, and restores a database snapshot. Runtime SQL alone cannot mint the transaction grants. Failure labels identify the denied operation or migration/restore assumption; the artifact contains only labels, booleans, and the migration number, never fixture credentials. Hosted preflight requires a passed artifact with at least 15 checks.

Migrations 157 through 159 add the durable staged-import and editable-review boundary. The relevant migration and RBAC gates must verify exact-library RLS, immutable batch/row ownership, cancellation and expiry cleanup, optimistic review revisions, sibling review-write denial, stale target fingerprints, and that HTTP staging/review does not create canonical media. Diagnostic artifacts may contain batch counts and check labels only; they must not retain uploaded CSV rows, candidate titles or identifiers, filenames beyond sanitized fixtures, session cookies, passwords, or database URLs.

The `rbac-regression` job also runs `test:saved-view-rls-http-smoke` against its running backend. It proves authenticated CRUD, committed readback, peer/sibling-workspace denial, and request scope-spoof denial. Local equivalents use the existing canonical backend container and scratch databases inside the existing PostgreSQL service; no parallel Compose project or volume is needed.

Migration `137` adds the first legacy-family expansion after the pilot. Dashboard review-decision routes execute through the authorized transaction broker, while `test:media-review-decision-rls-smoke` proves the running non-owner role cannot read the family without a grant or cross workspace boundaries with a valid sibling grant. Migration-authority inventory must include the policy, immutable-owner trigger, guarded-delete trigger, composite foreign keys, and RLS flag. The smoke creates two ephemeral workspace ownership trees so clean hosted databases and retained local databases exercise the same boundary, removes decisions through the scoped path, removes every fixture parent, and outputs check labels only.

Migration `138` adds exact-library protection for merge-recommendation feedback. `core-rbac-regression` runs `test:media-merge-feedback-rls-smoke` after the review-decision smoke. The new check must pass eight labels covering authorized insert, unscoped and workspace-only grant denial, sibling-library and sibling-workspace isolation, cross-library write denial, immutable ownership, and guarded parent cascade. Migration-authority inventory must include the five composite ownership foreign keys, exact-library policy, scope predicate, immutable trigger, cascade guard, and RLS flag. Failure or incomplete fixture cleanup is blocking; the smoke output must remain identifier- and credential-free.

Migration `139` protects event exclusive sources at exact library scope. `core-rbac-regression` runs both `test:event-exclusive-sources-rls-smoke` and `test:event-exclusive-sources-http-smoke`. The raw-SQL smoke must pass ten labels covering grant isolation, parent/target scope, linked-target move denial, immutable ownership, and guarded cascade; the HTTP smoke must pass authenticated list, scoped update, atomic Wishlist promotion, and committed protected readback. Migration-authority inventory includes all four composite same-scope constraints, target-validation trigger, exact-library policy, cascade guard, and RLS flag. Any missing label, retained fixture, unexpected database error, or credential-bearing output is blocking.

Migration `140` protects object relationships at workspace scope while preserving intentional sibling-library links. `core-rbac-regression` runs both `test:object-relationships-rls-smoke` and `test:object-relationships-http-smoke`. The raw-SQL smoke must pass twelve labels covering workspace visibility, cross-library behavior, sibling-workspace isolation, cross-workspace denial, immutable endpoints, owner move/delete guards, and unscoped archive denial; the HTTP smoke must prove authenticated cross-library create, scoped list, archive, and committed protected readback. Migration-authority inventory includes the library/workspace constraint, polymorphic validation function, four owner guards, workspace policy, and RLS flag. Missing labels, incomplete cleanup, unexpected errors, or secret-bearing output are blocking.

Migration `141` adds the bounded durable-worker transaction grant foundation; migration `144` activates the resulting `sync_jobs` policies. `core-rbac-regression` runs `test:worker-scope-broker-smoke` and uploads `worker-scope-broker-evidence`. The smoke creates and removes its own actor, workspace, and library so it remains valid on a fresh CI database after earlier certification cleanup. Its current twenty-two labels cover broker least privilege, private-table denial, unscoped table invisibility, separate claim/recovery/observe/maintain/ingest authority, lifecycle worker/workspace/library/job-type binding, replay denial, complete and targeted authorized worker execution, actor-authorized request paths, actor/exact-scope inline-import transitions, authenticated creator/workspace readback, exact-scope webhook ingestion/processing, allowlisted legacy repair, terminal tombstone visibility, and cleanup. The observation label must show the allowlisted row is readable but not updatable. Migration-authority inventory must fingerprint the table policies and lifecycle-scope predicate; runtime-role certification must provision only intended function grants. A missing artifact, failed label, incomplete fixture cleanup, broker table access, unscoped job visibility, observer mutation, unexpected runtime grant, or secret-bearing evidence is blocking.

`test:tenancy-platform-boundary` additionally proves authenticated job readback stays inside the selected workspace: the ephemeral owner selects its test workspace, receives the same workspace from `/api/dashboard/summary`, receives an array from `/api/spaces/:id/activity`, and cleanup removes the entire fixture scope. Dashboard and activity SQL must remain relational-first with structured-scope compatibility fallback and execute inside actor-authorized transactions. A scope mismatch, unavailable activity route, retained fixture, or direct ungranted workspace activity query is blocking. This does not authorize global metrics, webhook/import processing, or startup maintenance.

Migration `142` adds distinct allowlisted `observe` and `maintain` background actions. The canonical broker smoke expands to fourteen labels: an observation grant must not satisfy maintenance or claim, and the service store must observe then repair a real allowlisted legacy fixture while leaving no row or grant behind. Running metrics must still emit `collectz_sync_jobs`, and normal startup must complete under the non-owner runtime role. The identity-upgrade harness deliberately boots its maintained historical baseline with later migrations disabled, so that explicit certification mode must also skip post-baseline broker-backed maintenance rather than requiring migration `142` on the baseline database. Init parity, migration rehearsal, identity-upgrade certification, and broker function/constraint fingerprints must include the appropriate boundary. Missing metrics, cross-action authority, unknown unclassified job types, incomplete cleanup, secret-bearing evidence, or post-baseline maintenance running against the historical certification schema is blocking. This does not by itself certify the later inline-import adoption, authenticated legacy readback, or final table RLS.

Migration `143` adds exact workspace/library webhook-ingest authorization. The canonical broker smoke first expands to sixteen labels for exact ingest isolation and relational enqueue/deduplication, then to eighteen when webhook processing adopts claim/lifecycle/recovery grants, to twenty-one as valuation, preview, and inline-import adopters join, and to twenty-two when authenticated numeric-id readback joins. The processing adapter must admit only Plex webhook jobs with active exact relational ownership and matching compatibility scope; progress, settlement, and recovery repeat provider, type, workspace, and library bounds. Inline import and legacy readback routes contain no direct job lifecycle/read SQL. Migration `144` then activates the table policies after certification-only SQL is moved behind actor grants. Fresh init, the `143 -> 144` rehearsal, runtime-role provisioning, identity-upgrade certification, and the live non-owner stack must pass. Missing ownership, unscoped visibility/claim/recovery, duplicate rows, direct ungranted certification access, retained fixtures, or secret-bearing evidence is blocking.

## Apple Mac client development artifacts

`.github/workflows/apple-macos.yml` runs on a macOS host for changes to `apps/apple/` or its workflow. It tests the shared connection policy, builds the native executable and `.app` bundle, verifies an ad-hoc local signature, and uploads `collectz-mac-development-preview` as a zipped app. It requires the runner's Xcode/Swift toolchain; it does not need a new Docker stack or signing secrets.

This is separate from GHCR image publication. A green job proves native compilation, policy tests, and bundle/signature structure, not authenticated WebKit UI behavior, public trust/notarization, or server release readiness. Preserve the failed job's test/build/signature output; do not upload browser profiles, authenticated screenshots, or raw credentials. Native manual acceptance and remaining distribution prerequisites are in `apps/apple/README.md` and roadmap `3.34.0`.
