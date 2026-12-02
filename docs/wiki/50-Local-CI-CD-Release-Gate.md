# Local CI/CD Release Gate

This document defines the local release-gate workflow for collectZ maintainers and Codex.

The local gate does not replace GitHub Actions, CodeQL, Dependabot, GHCR publishing, or the tagged release workflow. It gives maintainers one local command to run before pushing, so common release, security, and runtime issues are caught before public CI logs are involved.

## Commands

Standard pre-push gate:

```bash
npm run release:local-gate
```

Full local gate:

```bash
npm run release:local-gate:full
```

Full gate with blocked heavy checks treated as failures:

```bash
npm run release:local-gate:full -- --fail-on-blocked
```

Install the optional pre-push hook:

```bash
npm run release:install-hooks
```

Temporarily bypass the hook only with an explicit reason:

```bash
COLLECTZ_SKIP_LOCAL_GATE="reason here" git push
```

## Standard Profile

The standard profile is intended for ordinary pre-push use. It runs:

- package and app metadata JSON parsing
- version metadata sync
- release note heading check
- Help > Releases feed check
- backend unit tests
- OpenAPI validation
- frontend unit tests
- changed-file ESLint and Prettier enforcement
- frontend production build
- backend production dependency audit
- frontend production dependency audit
- local release preflight helper
- `git diff --check`

The standard profile writes:

- `artifacts/local-ci/local-release-gate.json`
- `artifacts/local-ci/local-release-gate.md`

These reports intentionally avoid writing environment variables and redact common secret-bearing output patterns.

The local preflight portion defaults to the existing canonical `collectz-private` Compose project and host port `3201`. `RELEASE_COMPOSE_PROJECT` and `RELEASE_PREFLIGHT_BASE_URL` remain explicit overrides for hosted or maintainer-authorized environments; ordinary local checks must not silently fall back to a second Compose project.

The separate observability evidence runner follows the same retained-stack boundary. `npm --prefix backend run test:observability-evidence` defaults to `collectz-private`, `docker-compose.localhost.yml`, and port `3201`, verifies the canonical topology before mutation, and uses fixed isolated `collectz-observability-*` projects with ephemeral host ports for collector rehearsals. Its cleanup removes only those auxiliary projects and their ephemeral volumes. Noncanonical overrides must be explicit and reviewed.

## Full Profile

The full profile includes the standard profile plus heavier local checks when the machine has the tools and runtime state available:

- CodeQL maintained-source analysis through `gh codeql`
- gitleaks secret scan
- runtime smoke against isolated throwaway Docker compose projects
- Playwright browser regression
- image security/SBOM readiness

`BLOCKED` means the current machine does not have the needed tool, runtime state, or opt-in environment variable. Use `--fail-on-blocked` when a release handoff should stop on missing heavy gates.

## Tool Expectations

Some full-profile gates depend on optional local tools or runtime state:

- CodeQL requires the GitHub CLI with CodeQL support.
- Secret scanning requires `gitleaks`.
- Runtime smoke requires Docker. The current full-profile runner creates separate throwaway Core and control-plane Compose projects; under the retained-development-stack policy, leave that gate blocked locally unless the user explicitly authorizes that isolated environment. Use the canonical-container boundary checks and hosted runtime smoke otherwise.
- Browser regression requires `PLAYWRIGHT_E2E_BYPASS_TOKEN`.
- Image security/SBOM currently remains CI follow-through unless local Trivy wiring is promoted in a later slice.

## Push Policy

Before pushing ordinary work, run the standard local gate or install the pre-push hook.

Before pushing release-shaped work, run the full profile when practical, then account for any blocked heavy gates in the release closeout. GitHub Actions remains the final hosted confirmation for public CI, image publishing, and any gates that are unavailable locally; the hosted release preflight must pass on the `main` release-candidate run before auto-tagging proceeds.

Do not commit local gate artifacts unless a future release evidence policy explicitly promotes them. They are working evidence for the local machine, not public release notes.

## Apple Mac client checks

For an Apple client slice, additionally run `apps/apple/scripts/test-macos.sh` and `apps/apple/scripts/build-macos.sh` on the Mac host. Swift/AppKit/WebKit and local signature verification are explicit host-tooling exceptions. Keep the application server on the canonical `collectz-private` stack at port `3201`; never add a parallel stack just to test the client.

These commands prove origin-policy/profile validation, native compilation, and `.app` signature structure. They do not certify cookies/CSRF/RBAC in a logged-in WKWebView. Complete the authenticated workflow and per-profile isolation checklist in `apps/apple/README.md`, keeping credentials and browser data out of evidence. The hosted equivalent is `.github/workflows/apple-macos.yml`; it supplements existing server gates. Docker restrictions must be recorded as blocked container checks rather than silently falling back to host backend/database execution.
