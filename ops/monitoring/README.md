# Monitoring Stack Example

This directory contains a minimal Prometheus + Grafana example for the `2.6.0` observability rollout.

## What It Includes

- Prometheus scrape config for collectZ metrics
- Prometheus rule loading for:
  - `../../docs/alerts/collectz-alert-rules.yaml`
- Grafana datasource provisioning for Prometheus
- Grafana dashboard provisioning for:
  - `grafana/dashboards/collectz-overview.json`

## What It Does Not Include

- collectZ application containers
- prebuilt Grafana dashboard JSON
- ingress/auth hardening for production monitoring

## Assumptions

This example assumes:

- collectZ backend is already running in Docker
- the collectZ app network is reachable as:
  - `collectz_internal`
  - or another name provided through `APP_DOCKER_NETWORK`
- collectZ metrics are enabled:
  - `DEBUG>=1`
  - `metrics_enabled=true`
- collectZ backend has `METRICS_SCRAPE_TOKEN` set
- `ops/monitoring/prometheus/collectz-metrics-token.txt` contains the same token value

## Release Evidence Runner

For release-shaped local verification, prefer:

```bash
npm --prefix backend run test:observability-evidence
```

The runner first verifies the retained `collectz-private` application stack and port `3201`. It runs the monitoring persistence rehearsal under the isolated `collectz-observability-monitoring` Compose project with ephemeral host ports, attaches it only to the detected canonical application network, and removes its auxiliary containers and volumes afterward. It stops before mutation when the canonical topology is unavailable. The manual commands below remain appropriate when retained monitoring history is intentional.

## Start

Before starting:

1. set `METRICS_SCRAPE_TOKEN` in your collectZ backend environment
2. create:
   - `ops/monitoring/prometheus/collectz-metrics-token.txt`
3. put the same token value in that file
4. if your app Docker network is not `collectz_internal`, set:
   - `APP_DOCKER_NETWORK=your_actual_network_name`

You can start from:

```bash
cp ops/monitoring/prometheus/collectz-metrics-token.example.txt \
  ops/monitoring/prometheus/collectz-metrics-token.txt
```

Then replace the placeholder with your real token.

Start the monitoring stack:

```bash
docker compose -f ops/monitoring/docker-compose.monitoring.yml up -d
```

To rehearse persistence across a normal stack recreate:

```bash
bash ops/monitoring/verify-monitoring-persistence.sh
```

That script verifies the named `prometheus_data` and `grafana_data` volumes survive:

- `docker compose down`
- followed by:
  - `docker compose up -d`

It intentionally does **not** prove `down -v`, because removing volumes is the destructive reset path.

## Endpoints

- Prometheus:
  - `http://localhost:9090`
- Grafana:
  - `http://localhost:3002`

Default Grafana credentials:

- username:
  - `admin`
- password:
  - `admin`

Override with:

- `GRAFANA_ADMIN_USER`
- `GRAFANA_ADMIN_PASSWORD`

## Next Steps

1. Verify Prometheus can scrape `collectz` at `http://localhost:9090/targets`
2. Build the first dashboard using:
   - the pre-provisioned `collectZ Overview` dashboard
   - `../../docs/wiki/31-Observability-Dashboard-Spec.md` for further tuning
3. Review and adapt alert expressions from:
   - `../../docs/alerts/collectz-alert-rules.yaml`
4. Tune thresholds after baseline collection

## Troubleshooting

If Prometheus is healthy but expected series are missing:

- first check `Admin -> Integrations -> Metrics` in the running app so you can confirm the live backend still has both:
  - the Metrics Export toggle enabled
  - `DEBUG>=1`
  - the `TRUST_PROXY` posture you expect for your reverse-proxy topology
- verify the running backend container was rebuilt/restarted after the metric was added
- check the raw metrics text from the running stack before assuming Grafana is the problem

Example symptoms of a stale backend image:

- `collectz_import_jobs_total` shows `plex` or `metron` but not `csv_delicious`
- `collectz_provider_requests_total` is absent even though TMDB/Plex/Metron activity occurred
- `collectz_provider_identity_compatibility_total` is absent even though a provider-id import or authoritative reconciliation ran

When that happens, rebuild and restart the backend container before tuning dashboards or alerts.

## Production Note

This is a starter example for local or protected internal use.

For production, add:

- private networking or protected ingress
- persistent secret management
- hardened Grafana auth
- explicit `TRUST_PROXY` handling that matches your reverse-proxy hop count
- backups for Prometheus/Grafana data if needed

For the bundled example stack, the durable data you may need to preserve is:

- Prometheus TSDB data
- Grafana provisioning/auth state, depending on your deployment model

If you recreate the monitoring stack without preserving those paths, expect dashboard history and alerting state to reset even when collectZ itself is still exporting metrics correctly.

Practical restore note:

- `docker compose down` keeps the named volumes
- `docker compose down -v` removes them

Treat `down -v` as a deliberate reset or disaster-recovery step, not as a routine restart.
