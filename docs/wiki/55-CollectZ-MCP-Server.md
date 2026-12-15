# CollectZ MCP Server

CollectZ provides an optional Model Context Protocol server for approved assistants and automation clients. The endpoint is:

```text
https://your-collectz-host.example/api/mcp
```

It uses stateless Streamable HTTP. CollectZ remains fully usable without an MCP client or model.

## Available tools

The `collectz.mcp.read.v1` contract exposes six tools:

- `collectz_get_context`: server version, capabilities, credential type, and exact active workspace/library.
- `collectz_list_libraries`: libraries the credential owner can access, item counts, and which library is active. It does not change scope.
- `collectz_search_items`: bounded search of only the active library by title, canonical UUID, numeric media id, UPC/ISBN, or reviewed provider identifier.
- `collectz_get_item`: exact active-library readback of canonical media, Work, reviewed Editions, Owned Copies, identifiers, safe provider identities, and bounded provenance summaries.
- `collectz_list_metadata_observations`: bounded normalized Source Observation differences for one exact item, with current human review state but no raw provider payload.
- `collectz_plan_metadata_update`: a current Metadata Review Plan that classifies reviewed fields as eligible or blocked without submitting a decision or applying metadata.

The six discovery and planning tools are read-only, idempotent, non-destructive, and closed-world. Search returns at most 50 rows and observation listing at most 25 rows. Detail and planning output exclude raw provider payloads, provider-connection ids, encrypted settings, credentials, endpoints, internal paths, private network configuration, and stack traces.

The Metadata Review Plan reuses CollectZ's existing Source Observation comparison, field controls, human review decisions, and reviewed Apply preview. `canonical_apply_available` means the current CollectZ browser workflow has at least one still-current human-approved field; it does not grant the MCP client Apply authority. MCP returns the observation fingerprint and a separate `proposal_fingerprint` so a proposal can be checked against the current evidence. The Apply fingerprint stays in the human review flow.

## Submit a book or comic proposal

1. Use `collectz_search_items` with `bookorbit:` to find linked items in the active library, or include the exact BookOrbit ID (for example, `bookorbit:1264`). A workspace needs a configured BookOrbit connection and an imported or reconciled item before a proposal can use its provider evidence.
2. Use `collectz_list_metadata_observations` and `collectz_plan_metadata_update` to select an observation and field.
3. Call `collectz_submit_metadata_proposal` with the canonical item ID, observation ID, field path, `proposal_fingerprint`, a short rationale, and a UUID idempotency key. Reuse that key on retries. A stale plan or a key reused with different inputs returns an error.
4. Open **Dashboard → Review → Metadata proposals** in CollectZ. Pending proposals still match the submitted field. A changed field, lock, or missing link can make a proposal stale. Decided proposals show the matching human decision. **Open observation** takes you to the exact BookOrbit observation and its receipt in **Provider history** in Books or Comics. Confirm Apply after checking the approved values in its preview.

Books and comics support title, year, release date, publisher, series, and series index. Books also support author. Comics also support volume, issue number, and cover date. Each proposal covers one field from saved BookOrbit evidence.

## Create a credential

1. Sign in to CollectZ normally.
2. Open **Settings → Integrations → MCP** and choose **Create MCP token**. You can also open **Profile → Personal access tokens** directly.
3. The shortcut selects `mcp:read`. Select `mcp:propose` if the client should submit proposals, then create the token.
4. Copy the token when CollectZ displays it. It cannot be shown again.
5. Store it in the MCP client's credential/secret manager, not in workflow JSON, source control, screenshots, or chat history.

Administrators may instead create a service-account key with both the `mcp:read` scope and `/api/mcp` allowed prefix. Both credential types are revocable and may have an expiry.

Browser session cookies and mobile access tokens cannot authorize MCP. A client sends the pre-provisioned credential in the HTTP `Authorization: Bearer` header. CollectZ publishes protected-resource metadata at:

```text
https://your-collectz-host.example/.well-known/oauth-protected-resource/api/mcp
```

CollectZ is the protected resource, not an OAuth authorization server: it validates the personal or service-account credential but does not issue one through MCP discovery.

## Connect a client

In a client that supports remote Streamable HTTP MCP servers:

1. Add a custom MCP server using the `/api/mcp` URL.
2. Choose static bearer/API-token authentication if the client offers an authentication mode.
3. Put the CollectZ credential in the client's secret field or secret manager.
4. Connect and confirm the six read tools. Credentials with `mcp:propose` also discover the submission tool.
5. Call `collectz_get_context` first and verify the active library before searching.

For n8n or another automation host, keep the token in an encrypted credential and inject the bearer header at execution time. Do not paste it into an HTTP node, exported workflow, or MCP server definition that will be committed or shared.

The first milestone does not provide an STDIO launcher. Local clients should still use the remote HTTP endpoint; a future STDIO entry point must reuse the same authorization contract and will be promoted separately.

## Scope behavior

Collection tools always use the credential owner's active library stored by CollectZ. Tool arguments cannot provide a workspace id or library id, which removes a common confused-deputy path.

`collectz_list_libraries` can show other libraries the owner may access, but it cannot activate them. Change the active library in CollectZ, then call `collectz_get_context` again before continuing. An item UUID or provider identifier from another library returns a safe not-found result.

The endpoint enforces all of these boundaries:

- personal access token or service-account key only;
- explicit `mcp:read` scope;
- `/api/mcp` service-account prefix permission;
- active workspace/library membership;
- authorized database transaction scope and existing row-level security;
- configured Host/Origin allowlists, a 64 KiB request limit, and a dedicated request-rate limit;
- fresh stateless server handling for every HTTP request.

## Auditing and metrics

Tool calls record bounded `mcp.tool.read` or `mcp.tool.propose` activity. Proposal audit entries also include the receipt ID and whether the request was a replay. Arguments, search text, titles, identifiers, payloads, and credentials are not written to the tool audit event.

When metrics export is enabled, CollectZ publishes:

- `collectz_mcp_tool_calls_total{tool,outcome}`
- `collectz_mcp_tool_duration_ms{tool}`

Normal HTTP request/failure/duration metrics also cover `/api/mcp`. `RATE_LIMIT_MCP_MAX` can override the default request count per standard rate-limit window; the default is 240 in production and 2,000 in development.

## Threat boundary

| Threat | Control |
| --- | --- |
| Prompt or tool injection | Provider text and proposal rationale are untrusted display data. Proposal inputs refer to saved observations and cannot specify executable instructions or arbitrary values. |
| Confused-deputy scope change | Tools accept no workspace/library arguments and use the server-side active exact scope. |
| Credential theft | Opaque, revocable, optionally expiring credentials; no browser cookie reuse; credentials are excluded from logs and responses. |
| Excessive extraction | Exact active-library boundary, search cap, request/body limits, endpoint rate limiting, and bounded detail projections. |
| Replay | The exact-library actor and idempotency key identify a receipt. A request fingerprint rejects conflicting reuse. |
| Denial of service | Global plus MCP-specific rate limits, 64 KiB request cap, bounded result sizes, and stateless handling. |
| Malicious provider content | No raw provider payloads or arbitrary URLs are returned or fetched by MCP tools. Canonical/provider text remains untrusted display data. |
| Unsafe mutation | The proposal tool writes a scoped receipt. Human decisions and the reviewed Apply preview control canonical updates. |

Review expected revisions, independently recoverable outcomes, audit history, cost limits, and prompt/content injection again before adding more mutation capabilities.

## Verification

The canonical-stack contract check is:

```bash
docker compose --env-file .env -p collectz-private exec -T backend node scripts/mcp-read-contract-smoke.js
```

Run the contract check on a disposable migration-built database because it creates immutable provider evidence. It uses generated ephemeral credentials. It proves official SDK discovery/calls, personal-token and service-account authorization, a raw automation initialization request, anonymous/session/insufficient-scope/disallowed-prefix/hostile-origin challenges, active-library search/detail, normalized observation listing, read-only metadata planning, sibling-observation denial, exact BookOrbit lookup, scoped submission, concurrent replay, conflicting keys, stale plans, human approval and Apply, audit evidence, and revoked-credential denial. It never writes a credential into an artifact.

The maintained wire contract is also described in `backend/openapi/openapi.yaml`.

## Protocol references

- [Official TypeScript SDK HTTP serving guidance](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md)
- [Official SDK session, state, and scaling guidance](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/sessions-state-scaling.md)
- [Official SDK package map](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/get-started/packages.md)
