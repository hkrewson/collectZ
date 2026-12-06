# Transport and vendor compatibility

## Production evidence · December 5, 2026

| Connection | Evidence | Follow-up |
| --- | --- | --- |
| Public client → Cloudflare | The canonical CollectZ backend verified the certificate for `collect.krewson.org` with TLS 1.3 and `X25519MLKEM768`. A separate TLS 1.3 `X25519` probe and TLS 1.2 compatibility probe also passed. | Recheck after edge or certificate changes. The [baseline](production-edge-evidence-2026-12-04.json) separately records the edge certificate signature. |
| Cloudflare → `cloudflared` | The operator supplied a baseline scrape with four active HA connections, four successful registrations, four QUIC connections initiated, and smoothed RTT on indices 0–3. The operator subsequently confirmed post-quantum enforcement was enabled and all published hosts responded. | Take a fresh local scrape and verify all routes after connector updates. The baseline metrics precede the enforcement confirmation and carry no key-exchange labels. |
| `cloudflared` → CollectZ HTTPS origin | The [origin verification record](production-origin-evidence-2026-12-05.json) confirms trusted certificate and hostname validation and direct TLS 1.3 support. | Recheck the connector-facing address and certificate before renewal or proxy moves. The key-exchange group negotiated by the connector on this hop is unverified. |

## Check a TLS endpoint

From the canonical development backend, run the probe against the address reachable by the client you are modeling.

```sh
docker exec collectz-private-backend-1 node scripts/probe-tls-transport.js \
  --host collect.krewson.org --profile hybrid --profile classical --profile tls12
```

Each requested profile opens its own connection and returns a certificate validation result, exact protocol, negotiated group and cipher, or a sanitized error code. The default profile is `hybrid`. Both TLS 1.3 profiles constrain the offered group to the named algorithm. Request `tls12` explicitly to check compatibility on an authorized endpoint. An unsuccessful profile makes the command exit nonzero.

For an origin addressed by IP, pass `--host` with the address, `--port` if needed, and `--server-name` with a DNS name in the certificate. For a private CA, use `--ca-file` with the trusted PEM bundle at a path readable inside the container. An explicit CA file replaces the default trust roots for that probe. Use Node 24 with OpenSSL 3.5 or newer, and check from the connector network if it differs from the development network.

Run the rejection suite with a one-day loopback certificate. The fixture key passes directly into the test process via a pipe.

```sh
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc -days 1 \
  -subj /CN=tls-fixture.example -addext subjectAltName=DNS:tls-fixture.example \
  -keyout /dev/stdout -out /dev/stdout |
  docker exec -i collectz-private-backend-1 node scripts/tls-transport-probe-tests.js
```

The suite verifies hybrid and classical TLS 1.3, rejects wrong names and untrusted chains, and confirms the hybrid probe fails when the server supports only classical TLS 1.3 or TLS 1.2.

## Cloudflare Tunnel on Synology or Docker

1. Confirm the DNS record for each published application is proxied and points to the intended Tunnel. Check the zone TLS settings, including TLS 1.3 and Full (strict) where appropriate. Zone settings and the connector's published-route TLS settings are configured separately.
2. For each HTTPS route, install a valid certificate and chain on the actual TLS terminator. On Synology, assign the certificate to the reverse proxy or service answering that port. A publicly trusted certificate can use a Synology-managed hostname. Alternatively, generate a Cloudflare Origin CA certificate matching the intended origin name, install the certificate, private key and required chain on the terminator, and configure the connector CA Pool if it needs the Origin CA trust root. A privately issued certificate similarly requires the issuing CA in the connector's trust configuration. For a containerized connector, mount the CA bundle at the path set in CA Pool. Keep private keys on the terminator.
3. Set **Origin Server Name** to a DNS name covered by that certificate. Keep **Match SNI to host** off when a shared origin certificate uses a different name from the public route. Turn **Disable TLS certificate verification** off and verify each route through its normal entry point. For a 502, inspect the connector error and the certificate served on the configured address and port with that SNI.
4. Confirm UDP 7844 egress for each connector. Set `TUNNEL_TRANSPORT_PROTOCOL=quic` and `TUNNEL_POST_QUANTUM=true` in Synology Container Manager or the Docker service, then recreate the connector to load the environment. Stage the change per connector where redundant instances are available. Cloudflare documents that post-quantum-only operation requires QUIC and disallows classical key exchange for that connector. Test every published hostname, including routes that expect an authentication challenge.
5. Confirm successful registrations using redacted info-level lines showing `protocol=quic`, or inspect the connector-local metrics endpoint. Adjust the port for the listener and keep it off public interfaces.

```sh
curl -fsS http://127.0.0.1:20241/metrics |
  grep -E '^(cloudflared_tunnel_ha_connections|cloudflared_tunnel_tunnel_register_success|quic_client_total_connections|quic_client_smoothed_rtt)'
```

The HA gauge counts active connections. Registration and QUIC initiation counters accumulate over the process lifetime, so also check current HA count and per-connection RTT. Record the effective enforcement setting and route results alongside the scrape. A UDP receive-buffer warning is a separate operating-system tuning observation. If strict mode prevents connectivity, restore the previous connector transport configuration and keep origin certificate verification enabled while diagnosing the network.

See [Tunnel run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/), [origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/), [Tunnel metrics](https://developers.cloudflare.com/tunnel/observability/), [Cloudflare Origin CA](https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/).

## Self-hosted reverse proxies and database transport

Terminate remote HTTPS at the operator's maintained proxy and keep the application ports private. Use the proxy's supported TLS configuration and certificate renewal workflow. For a deployment that requires hybrid negotiation, verify the proxy with the hybrid-only probe. Check the classical TLS 1.3 and TLS 1.2 profiles separately against the deployment's intended client compatibility policy. Run the rejection suite and confirm the deployed proxy rejects the protocols or groups excluded by policy before switching clients. Treat TLS between separately hosted proxies and origins as its own connection with explicit trust and hostname verification.

Canonical single-host Compose uses a private network and has PostgreSQL TLS disabled. For multi-host or public SaaS, verify PostgreSQL TLS and certificate identity from the application runtime with the actual database driver's verification settings. Record the topology, renewed trust material, and a rejected untrusted connection. Use a PostgreSQL client for that verification. Keep runtime and migration identities separate and retain the deployment's database access controls.

## Provider and release vendor reviews

The December 5 public TLS checks are from the canonical development backend. These observations cover the indicated TLS listener and use no application credentials. Treat regional endpoints, token services, and private deployments as separate destinations.

| Boundary | Current evidence | Owner and next review |
| --- | --- | --- |
| TMDB, Google Books, IGDB, eBay Browse | `api.themoviedb.org`, `www.googleapis.com`, `api.igdb.com`, and `api.ebay.com` accepted both TLS 1.3 profiles. | Backend maintainers · January 31, 2027. Recheck on endpoint changes and cover configured OAuth and redirect destinations before enforcing any stricter client policy. |
| BookOrbit, Plex, OPDS, and custom providers | Transport depends on the operator-configured endpoint and proxy. | Deployment operator · January 31, 2027. Test the actual routes from the backend and retain certificate verification. |
| Registry and GitHub publishing | Docker Hub's public registry accepted both TLS 1.3 profiles. GHCR verified with the classical profile. Its hybrid-only handshake failed from this runtime. Registry transport observations and OCI digests cover different checks. | Release maintainers · January 31, 2027. Review signing or attestations, publisher account controls, and installer enforcement separately. |
| SSH to deployment hosts and GitHub | OpenSSH supports hybrid key exchange. GitHub publishes its server host-key fingerprints. Production negotiated key exchange and operator key inventory remain open. | Deployment operator · January 31, 2027. On normal authorized connections use `ssh -v` and retain the negotiated KEX and host-key algorithm only. Use `ssh -Q kex` to inspect client capability. Preserve known-host verification. |
| Chrome Web Store and Apple distribution | Chrome's managed distribution is separate from the CollectZ fallback ZIP. Apple Developer ID signing and notarization are separate from CollectZ's update contract. | Companion release maintainers · January 31, 2027. Review publisher access, vendor signing requirements, and production key custody. Verify signing and notarization on the actual Mac release candidate. |

See [OpenSSH post-quantum guidance](https://www.openssh.org/pq.html), [GitHub SSH fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints), [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

## Mac standalone and public SaaS readiness

Before production distribution, verify the transport profile for each supported network topology, activate the [signed manifest contract](release-manifest.md) with the intended publisher trust and rollback state, record the [encrypted backup and recovery policy](../wiki/08-Backup-and-Restore.md), and exercise the [credential key lifecycle](credential-key-rotation.md). Capture configured policies and observed results separately and record the owner and due date for any accepted compatibility exception.
