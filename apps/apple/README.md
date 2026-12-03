# CollectZ for Mac — server-connected preview

A native SwiftUI window around your server's existing CollectZ interface. This is a development preview, not a notarized public release. Native shell version: **0.1.2**, build **3**; shell updates are independent of the server's version.

## Build and open

Requires macOS 14 or later and Xcode with Swift 5.9 or later. The package has no third-party Swift dependencies. Build on the Mac host; the existing application server remains on the canonical Docker stack.

From the repository root:

```bash
apps/apple/scripts/test-macos.sh
apps/apple/scripts/build-macos.sh
open apps/apple/dist/CollectZ.app
```

Alternatively, open `apps/apple/Package.swift` in Xcode to edit/debug the executable. The build script assembles the `.app` bundle with its Info.plist and an ad-hoc development signature. It does not install dependencies, start containers, modify server data, or install into Applications. The initial bundle contains the host architecture only; it is not an Intel/Apple silicon universal binary.

To use the app, click **Add Server**, enter a name and the HTTPS origin you normally open in a browser, then sign in using the server's own page. The canonical local development origin is `http://localhost:3201`. No database credentials are needed. To try an existing homelab installation, use its normal HTTPS address.

## Connections and browser sessions

- Saved profiles contain a name, validated origin, and random UUID in this app's UserDefaults domain (`org.collectz.mac`). No app-owned password/token fields are stored there.
- Connections enter through `/dashboard`, allowing the server to restore an existing session or redirect to login. Opening the origin root would display the explicit login page even when a valid session cookie exists.
- Each profile UUID identifies a separate persistent `WKWebsiteDataStore`, including cookies, local storage, and cache. Two profiles for the same origin can therefore use different accounts. These sessions are separate from Safari. Browser session data persists across app restarts.
- **Clear Session** clears that profile's website data and reloads its login page. This is local sign-out, not a server-wide session revocation. Use the server's logout/security controls when revocation is required.
- **Remove Connection** removes its profile and clears its website data without deleting server records. Quit the app before manually removing its preferences or WebKit data; do not remove another application's browser data.
- Switch connections in the sidebar. Back, Forward, Reload, native file upload panels, and download Save panels are available. Downloads require a new destination filename. Existing destinations are rejected with an explanation while the Save panel remains open; the target is never silently overwritten. Pending file dialogs are cancelled when changing connections. Downloads already saved remain on disk when you clear a session.

## Server authorization certification

Two independently signed-in localhost profiles passed identity, restart, and logout-isolation checks. The original workspace-viewer write failure is preserved in the verification history, and server point revision `3.34.1` repairs it with a shared server-side permission guard. Native readback against `3.34.1` now shows mutation controls for the writable local session and no Add or rating mutation controls for the same-workspace viewer; the canonical regression independently proves viewer writes return `403` with no persisted or file side effects.

## Security and supported workflows

Remote origins require HTTPS. Only literal `localhost`, `127.0.0.1`, and `[::1]` origins accept HTTP for local development. URL userinfo, query strings, fragments, and non-root paths are rejected so credentials cannot be saved in the server address. Path-prefixed deployments are not supported in this preview.

WebKit performs standard certificate validation; there is no trust bypass, JavaScript-to-native bridge, injected authentication, or file-URL access. The app does not change server CORS, cookies, CSRF, reauthentication, or RBAC. Native main-window navigation stays on the selected origin; explicit external HTTP(S) links open in the default browser. Non-user-initiated cross-origin redirects are blocked. Embedded resources retain normal browser CORS/content rules; this is not a network egress sandbox.

External OAuth/SSO redirects and custom callback schemes are **not certified or implemented**. Use the web browser for those flows until a bounded authentication integration is selected. Camera/microphone permissions, native scanning, and browser-companion extension injection are also outside this preview. The wrapper is not a general-purpose browser or offline client.

The server supplies the web UI and API together; server features update when the server updates. No native API data models are required yet. A supported-version/capability contract remains necessary before native API-backed screens ship. The old `artifacts/apple-platform-model-boundaries.md` is historical offline-model research, not the implementation contract for this shell.

## Verification and remaining gates

Focused server verification and its 2026-12-03 closeout are recorded in [verification/2026-12-02.md](verification/2026-12-02.md). Same-origin signed-in/signed-out isolation, cold relaunch, clearing/removal boundaries, authenticated CSV and Blob downloads, duplicate-name recovery, staging-only uploads, cancellation, certificate rejection/recovery, reauthentication, invalid-login rejection, clock-driven expiry, and member/viewer authorization now have recorded evidence. Connection-generation tests prove interrupted callbacks cannot attach to a replacement profile, and the native shell exposes labeled controls and keyboard-reachable server content.

Automated connection-policy and filesystem tests cover origin normalization, loopback-only HTTP, origin/port/downgrade boundaries, rejection of secret-bearing addresses, profile identity, protected dashboard entry, validation on preference decoding, and non-destructive download destination validation (including dangling symlinks). `apple-macos.yml` runs these tests, builds/verifies the app, and uploads a zipped development bundle on a macOS runner. It does not certify authenticated UI workflows or notarize the app.

The completed foundation was verified against the canonical `collectz-private` stack on port 3201 using this matrix:

1. Login/logout, CSRF-protected edits, expiry, recent reauthentication, and workspace/library permissions with authorized disposable fixtures.
2. Two profiles for one server and profiles for two servers: cookies, local storage, history, and downloads must not cross connections. Confirm persistence after quitting/reopening, clearing one session, and removing one profile.
3. Representative CSV import/file upload and file/blob exports through the native dialogs, including cancel, existing filename, interrupted download, and connection switching during a dialog.
4. Bad certificate rejection, unreachable-server retry, HTTP rejection for non-loopback hosts, external links, and blocked sign-in redirects. Do not weaken TLS or server auth to make a test pass.
5. macOS accessibility labels, keyboard navigation, app suspension/relaunch, and the hosted macOS toolchain. The selected distribution boundary is a downloadable development artifact only: Developer ID signing, notarization, automatic updates, and App Store distribution remain a later Apple distribution phase.

Record pass/fail evidence without credentials, cookie values, sensitive query strings, or authenticated screenshots. Existing release gates remain required for server releases; this workflow supplements them. Public distribution must not reuse the current ad-hoc signature.

## Deferred phases

The selected roadmap slice is `3.34.0 — Server-Connected Mac App Foundation`. iPhone/iPad, Mac standalone Apple containers, and a native tvOS browser remain unscheduled in `docs/wiki/08-Backlog.md`. This app does not implement offline synchronization, SwiftData storage, PostgreSQL replacement, local containers, automatic updates, or public signing/notarization.
