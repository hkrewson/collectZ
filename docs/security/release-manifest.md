# Signed release manifest operator guide

CollectZ 3.35.2 ships an offline publisher and verifier for first-party release files. It uses Node's Ed25519 implementation and SHA-256. The publisher runs on a trusted signing machine. The verifier takes trust policy and artifacts from separate inputs.

## Publish

Create a metadata JSON file with `channel`, `version`, `release_sequence`, `issued_at`, `expires_at`, `minimum_launcher_version`, and `artifacts`. Each artifact entry contains a plain filename and its `media_type`. Use UTC timestamps such as `2027-01-01T12:00:00.000Z` and plain numeric three-part versions. Allocate a monotonically increasing positive sequence per channel from the publisher's release ledger. Re-signing the exact payload may reuse its sequence. Any payload change, including expiry renewal, needs a new sequence.

Create a signing configuration JSON object mapping key IDs to paths to Ed25519 PKCS#8 private PEM files readable only by the signing operator. Keep the private files on the signing machine and outside source control, CI artifacts, and the download directory.

```sh
node backend/scripts/release-manifest.js publish metadata.json signers.json ./staged-artifacts > release-manifest.json
```

Check that publishing exits successfully before transferring the manifest and its exact artifact files to the release destination. Keep the staged directory private and immutable while signing and verifying. The CLI computes artifact byte counts and digests from the staged files.

## Verify

Provision a separately authenticated trust JSON with `keys` (key IDs mapped to Ed25519 SPKI public PEM strings) and `required_key_ids` (a list of mandatory signers). An empty list permits any trusted signer. At least one signature is required and every signature present must validate with a currently trusted key. Provision the trust file independently of the download channel.

```sh
node backend/scripts/release-manifest.js report release-manifest.json trust.json ./downloads latest 1.2.0
node backend/scripts/release-manifest.js initialize release-manifest.json trust.json ./downloads latest 1.2.0 ./state/latest.json
node backend/scripts/release-manifest.js verify release-manifest.json trust.json ./downloads latest 1.2.0 ./state/latest.json
```

- `report` checks signatures, validity window, launcher compatibility and artifact bytes without enforcing or updating rollback state. Use it during initial publisher rehearsals.
- `initialize` establishes rollback state once from an independently confirmed current release. Create the protected state directory before using it. Use one state file per channel. Protect the directory against modification by download sources or other untrusted users.
- `verify` requires existing state. A lower sequence, lower version or different payload at the same sequence fails. Verification checks all files before replacing state atomically. Use a trusted local filesystem. Keep verified downloads in a protected staging directory until consumed.
- Preserve the highest state across reinstalls. If state is lost, recover a trusted copy of the highest accepted state or have an operator confirm a trusted current release before initializing again. If an interrupted process leaves a lock directory, confirm no verifier is running before removing that lock.
- Successful verification emits only channel, version, sequence, payload hash, and counts. Capture that output with the process exit status as release evidence. Error output uses fixed labels.

## Rotate and distribute

Distribute updated trust containing both keys before publishing a manifest with both signatures. Require both IDs when overlap is mandatory. Move to a manifest signed by the new key and remove the old key from trust at retirement. If a key is compromised, distribute the revocation through the trusted policy channel and issue a replacement manifest. Old manifests carrying a revoked signature will fail verification.

The initial production rollout is opt-in and key provisioning is an operator action. Normal GHCR publication keeps using OCI digests and its existing CI controls. GitHub tags and attestations, Chrome Web Store signing, and Apple Developer ID and notarization each retain their vendor trust mechanisms. Use the manifest for first-party fallback files and future standalone runtime packages once their publishers and consumers are provisioned. Production key custody and any automated publisher integration require a separately approved deployment decision.
