# CollectZ for Mac — server-connected preview

A native SwiftUI window around your server's existing CollectZ interface. This is a development preview, not a notarized public release. Native shell version: **0.1.0**, build **1**; shell updates are independent of the server's version.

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
- Each profile UUID identifies a separate persistent `WKWebsiteDataStore`, including cookies, local storage, and cache. Two profiles for the same origin can therefore use different accounts. These sessions are separate from Safari. Browser session data persists across app restarts.
- **Clear Session** clears that profile's website data and reloads its login page. This is local sign-out, not a server-wide session revocation. Use the server's logout/security controls when revocation is required.
- **Remove Connection** removes its profile and clears its website data without deleting server records. Quit the app before manually removing its preferences or WebKit data; do not remove another application's browser data.
- Switch connections in the sidebar. Back, Forward, Reload, native file upload panels, and download Save panels are available. Downloads require a new destination filename and never silently overwrite a file. Downloads already saved remain on disk when you clear a session.

## Security and supported workflows

Remote origins require HTTPS. Only literal `localhost`, `127.0.0.1`, and `[::1]` origins accept HTTP for local development. URL userinfo, query strings, fragments, and non-root paths are rejected so credentials cannot be saved in the server address. Path-prefixed deployments are not supported in this preview.

WebKit performs standard certificate validation; there is no trust bypass, JavaScript-to-native bridge, injected authentication, or file-URL access. The app does not change server CORS, cookies, CSRF, reauthentication, or RBAC. Native main-window navigation stays on the selected origin; explicit external HTTP(S) links open in the default browser. Non-user-initiated cross-origin redirects are blocked. Embedded resources retain normal browser CORS/content rules; this is not a network egress sandbox.

External OAuth/SSO redirects and custom callback schemes are **not certified or implemented**. Use the web browser for those flows until a bounded authentication integration is selected. Camera/microphone permissions, native scanning, and browser-companion extension injection are also outside this preview. The wrapper is not a general-purpose browser or offline client.

The server supplies the web UI and API together; server features update when the server updates. No native API data models are required yet. A supported-version/capability contract remains necessary before native API-backed screens ship. The old `artifacts/apple-platform-model-boundaries.md` is historical offline-model research, not the implementation contract for this shell.

## Verification and remaining gates

Automated connection-policy tests cover origin normalization, loopback-only HTTP, origin/port/downgrade boundaries, rejection of secret-bearing addresses, profile identity, and validation on preference decoding. `apple-macos.yml` runs these tests, builds/verifies the app, and uploads a zipped development bundle on a macOS runner. It does not certify authenticated UI workflows or notarize the app.

Before calling the Mac phase complete, verify against the canonical `collectz-private` stack on port 3201:

1. Login/logout, CSRF-protected edits, expiry, recent reauthentication, and workspace/library permissions with authorized disposable fixtures.
2. Two profiles for one server and profiles for two servers: cookies, local storage, history, and downloads must not cross connections. Confirm persistence after quitting/reopening, clearing one session, and removing one profile.
3. Representative CSV import/file upload and file/blob exports through the native dialogs, including cancel, existing filename, interrupted download, and connection switching during a dialog.
4. Bad certificate rejection, unreachable-server retry, HTTP rejection for non-loopback hosts, external links, and blocked sign-in redirects. Do not weaken TLS or server auth to make a test pass.
5. macOS accessibility, keyboard navigation, app suspension/relaunch, and another supported Mac/toolchain. Archive/sign with Developer ID and notarize only after choosing a public distribution channel and provisioning the proper account.

Record pass/fail evidence without credentials, cookie values, sensitive query strings, or authenticated screenshots. Existing release gates remain required for server releases; this workflow supplements them.

## Deferred phases

The selected roadmap slice is `3.34.0 — Server-Connected Mac App Foundation`. iPhone/iPad, Mac standalone Apple containers, and a native tvOS browser remain unscheduled in `docs/wiki/08-Backlog.md`. This app does not implement offline synchronization, SwiftData storage, PostgreSQL replacement, local containers, automatic updates, or public signing/notarization.
