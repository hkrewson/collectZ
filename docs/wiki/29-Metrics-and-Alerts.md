# Metrics and Alerts

`2.6.0` begins the observability rollout with a small Prometheus-style metrics surface.

## Metrics Endpoint

- `/api/metrics`

Current access rules:

- authenticated admin user
- or `Authorization: Bearer <METRICS_SCRAPE_TOKEN>` for trusted internal scrapers
- `DEBUG>=1`
- Metrics integration setting enabled in `Admin -> Integrations`

If the gate is not satisfied, the endpoint returns `404`.

Fast diagnosis:

- start in `Admin -> Integrations -> Metrics`
- compare the UI toggle against the runtime check for:
  - `DEBUG` level
  - scrape-token presence
  - `TRUST_PROXY`
  - effective metrics state

That usually explains an unexpected `404` faster than debugging Prometheus first.

Exposure boundary reminder:

- if the runtime check shows metrics `Ready`, `/api/metrics` is now reachable to:
  - an authenticated admin session, or
  - a valid `METRICS_SCRAPE_TOKEN`
- keep that route on an internal network or a protected reverse-proxy path
- do not publish it as a general public endpoint just because the token path exists

## Current Exported Signals

- `collectz_build_info`
- `collectz_http_requests_total`
- `collectz_http_request_failures_total`
- `collectz_http_request_duration_ms`
- `collectz_auth_events_total`
- `collectz_import_jobs_total`
- `collectz_import_enrichment_total`
- `collectz_provider_requests_total`
- `collectz_provider_identity_compatibility_total`
- `collectz_mcp_tool_calls_total`
- `collectz_mcp_tool_duration_ms`
- `collectz_admin_actions_total`
- `collectz_sync_jobs`

## Current Coverage

The first rollout focuses on:

- API request volume and failure shape
- request latency buckets by route
- auth success/failure outcomes
- import queue/success/failure lifecycle
- import enrichment outcomes by provider and enrichment kind
- import quality ratios for Delicious and future provider-specific signals
- provider error detail for non-success TMDB, Plex, and Metron outcomes
- provider-identity migration evidence for legacy match reads/writes and authoritative compatibility projections
- provider request outcomes for TMDB, Plex, and Metron
- bounded read-only MCP tool call outcomes and duration without arguments, titles, identifiers, or credentials
- admin mutation success/failure counts
- live sync-job status counts from the database

`collectz_provider_identity_compatibility_total` uses bounded `provider`, `operation`, and `outcome`
labels. It never includes an external id, endpoint, title, or credential. During the provider-identity
migration, a compatibility-read cutover is not ready while `legacy_read_*` or `legacy_write` series
continue to increase for a provider. `authoritative_projection` should instead show `written` while
older rows are filled, then settle on `aligned`; any `conflict` outcome requires review.

A provider-specific cutover proposal requires all of the following evidence from the durable metrics
store and the legacy-identity inventory:

- a continuous observation window of at least seven days
- at least two successful provider syncs during that window
- zero increases for every `legacy_read_*` and `legacy_write` series
- zero `authoritative_projection{outcome="conflict"}` increases
- at least one authoritative projection and at least one repeat `aligned` projection
- zero legacy-only, ambiguous, conflicting, or unbound-connection inventory rows

Run `npm --prefix backend run test:provider-identity-cutover-diagnostics` to verify the deterministic
decision contract. The evaluator consumes only bounded counts; it never accepts or returns external ids,
titles, endpoints, or credentials. Passing this diagnostic makes a provider eligible for a separately
reviewed cutover proposal. It does not remove compatibility fields.

`collectz_mcp_tool_calls_total` and `collectz_mcp_tool_duration_ms` use only the maintained bounded tool
name. The call counter adds `success` or `failure`; neither metric includes tool arguments, search text,
record identifiers, titles, provider payloads, workspace/library ids, or credential values.

## Initial Alert Thresholds

These are starting thresholds, not final SLOs.

Use a rolling 5-minute window unless otherwise noted.

### API failure rate

Alert when either condition is true:

- `collectz_http_request_failures_total` shows sustained `5xx` growth on the same route for 5 minutes
- failure ratio exceeds `5%` for a high-traffic route

Suggested first focus routes:

- `/api/auth/login`
- `/api/auth/me`
- `/api/media`
- `/api/media/import-plex`
- `/api/media/sync-jobs/:id`

### API latency

Alert when:

- p95 of `collectz_http_request_duration_ms` exceeds `1000ms` for read-heavy routes for 10 minutes
- p95 exceeds `2500ms` for mutating admin/import routes for 10 minutes

### Auth failures

Alert when:

- `collectz_auth_events_total{action="login",outcome="failed"}` spikes sharply relative to recent baseline
- password reset consume failures grow continuously for 10 minutes

This is primarily a credential-stuffing, client breakage, or token misuse signal.

### Import degradation

Alert when:

- `collectz_import_jobs_total{status="failed"}` increases for the same provider more than `3` times in `15` minutes
- `collectz_sync_jobs{status="running"}` remains elevated without corresponding success completions for `15` minutes
- `collectz_sync_jobs{status="queued"}` keeps growing for `10` minutes

Observed baseline from a successful Delicious import:

- `1282` pipeline `enriched`
- `257` pipeline `no_match`
- `0` hard import errors

Interpretation:

- a meaningful `no_match` count is normal for Delicious imports
- do not treat raw `no_match` totals as an incident by themselves
- prefer ratio-based warning thresholds after at least `100` processed items
- a starter warning threshold of roughly `35%` `no_match` is reasonable until we gather more samples
- use a compact dashboard row for tracked quality ratios so provider-specific signals stay visible as we add more of them

### Admin mutation failures

Alert when:

- `collectz_admin_actions_total{outcome="failed"}` grows for the same route more than `5` times in `10` minutes

This is usually configuration drift, validation breakage, or permission regression.

## Dashboards

The first dashboard should include:

1. total API traffic by route/status class
2. API failure count by route/status
3. API request duration by route
4. auth success vs failure counts
5. import queued/succeeded/failed counts by provider
6. import enrichment outcomes by provider/kind/outcome
7. import quality ratios for Delicious and future provider-specific signals
8. top provider error outcomes by provider/operation/outcome
9. provider request outcomes by provider/operation/outcome
10. current sync-job status gauge
11. admin mutation success vs failure counts

For low-frequency background work like imports, enrichment, and provider API activity:

- prefer windowed `increase(...)` panels over short `rate(...[5m])` panels
- use `rate(...)` mainly for high-volume request traffic
- expect `15m` views to look quiet after a completed batch import; `1h` and `24h` are more informative

Dashboard spec:

- `docs/wiki/31-Observability-Dashboard-Spec.md`
- baseline tuning log:
  - `docs/wiki/34-Observability-Baseline-Tuning-Log.md`
- stack integration:
  - `docs/wiki/33-Prometheus-and-Grafana-Integration-Guide.md`

## Triage

Use:

- `docs/wiki/30-Observability-Triage-Runbook.md`
- `docs/wiki/32-Alert-Rules-Spec.md`
- `docs/wiki/33-Prometheus-and-Grafana-Integration-Guide.md`

## Planned Follow-Up

Later `2.6.0` slices should add:

- tuned thresholds after a baseline observation period
