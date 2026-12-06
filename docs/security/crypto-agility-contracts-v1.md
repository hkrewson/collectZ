# CollectZ Cryptographic Agility Contracts v1

These contracts define application-owned formats. `collectz.encrypted-secret.v1` is active as of `3.35.1`. The signed-update CLI ships in `3.35.2` with opt-in channel provisioning. The backup/export format remains a future contract.

## Encrypted secret envelope

`collectz.encrypted-secret.v1` wraps existing AES-256-GCM credential ciphertext with explicit metadata:

```json
{
  "format": "collectz.encrypted-secret.v1",
  "algorithm": "A256GCM",
  "key_id": "deployment-primary-2027-01",
  "iv": "base64url",
  "ciphertext": "base64url",
  "tag": "base64url",
  "created_at": "RFC3339 timestamp",
  "context": "workspace-integration:provider:credential-kind"
}
```

Required behavior:

- `algorithm` and `key_id` are allowlisted identifiers, never executable configuration.
- The authenticated context binds workspace/provider/credential purpose and is reproduced exactly during decryption.
- Writers emit the newest supported envelope. Readers accept the current envelope and the legacy `iv:tag:ciphertext` tuple during a bounded migration window.
- Rotation decrypts with the identified old key, re-encrypts with a fresh IV and the active key, verifies readback, and commits atomically with credential-lifecycle evidence.
- Unknown algorithms, unknown keys, malformed payloads, authentication failure, or context mismatch fail closed without clearing or overwriting ciphertext.
- Key material remains deployment configuration or a future KMS reference. It is never stored in the envelope, inventory, logs, backup manifest, or audit record.
- AES-256-GCM remains the first implementation. This contract supplies agility; it does not claim a need to replace the symmetric primitive for PQ readiness.

## Encrypted backup/export envelope

The 3.35.3 backup slice implements `collectz.encrypted-export.v1` for the `postgresql-custom` payload. The binary layout is four ASCII bytes `CZB1`, a two-byte unsigned big-endian JSON header length, the UTF-8 header, AES-256-GCM ciphertext, and a 16-byte authentication tag. The exact compact JSON header uses these fields in order: `format`, `payload`, `cipher` (`A256GCM`), `kdf` ({`name`: `scrypt`, `N`: 131072, `r`: 8, `p`: 1}), `salt`, and `nonce`. Salt and nonce are random for each archive and encoded as lowercase hex (32 and 12 bytes respectively). The entire framed header is associated data. The Node cryptography library derives a 32-byte key from the exact passphrase-file bytes and the salt.

The browser uses the same layout for `portability-json` and `portability-csv`, with an exact KDF object of `{"name":"PBKDF2","hash":"SHA-256","iterations":600000}`. Web Crypto derives a non-extractable 256-bit key from the exact UTF-8 passphrase bytes in a secure browser context. The export endpoint receives the existing JSON/CSV request and never receives the passphrase. Encrypt the response bytes as-is, with the framed header as associated data. The offline reader requires an explicit portability recovery mode, which rejects the PostgreSQL profile.

Reject unrecognized profiles or headers before deriving a key. Cap the PostgreSQL payload at 32 GiB and portability payloads at 64 MiB. Authenticate to EOF before releasing decrypted bytes. The [backup and restore runbook](../wiki/08-Backup-and-Restore.md) describes temporary storage, credential recovery, passphrase loss, and plaintext compatibility.

## Signed update/runtime manifest

`collectz.signed-update-manifest.v1` authenticates first-party downloads and can serve a future standalone launcher:

```json
{
  "format": "collectz.signed-update-manifest.v1",
  "product": "collectz",
  "channel": "latest",
  "version": "X.Y.Z",
  "release_sequence": 1,
  "issued_at": "RFC3339 timestamp",
  "expires_at": "RFC3339 timestamp",
  "minimum_launcher_version": "X.Y.Z",
  "artifacts": [
    {
      "name": "artifact-name",
      "media_type": "application/octet-stream",
      "size": 0,
      "digest": {"algorithm": "sha256", "value": "hex"}
    }
  ],
  "signatures": [
    {"algorithm": "Ed25519", "key_id": "release-key-id", "value": "base64url"}
  ]
}
```

Required behavior:

- Verification covers a deterministic canonical encoding of every field except `signatures`.
- V1 signs UTF-8 JSON with lexically sorted object keys at each depth, preserved array order, and no whitespace between tokens. The exact schema allows bounded ASCII tokens, plain semver, safe integers, and UTC timestamps in JavaScript ISO format with milliseconds. SHA-256 digests are lowercase hexadecimal and Ed25519 signatures use unpadded canonical base64url.
- The verifier requires an allowlisted algorithm/key pair, an unexpired manifest, matching product/channel, artifact size and digest, and a strictly non-decreasing persisted release sequence.
- A lower sequence, expired manifest, unknown algorithm, unknown/revoked key, missing required signature, or digest mismatch fails closed.
- Key rotation uses overlapping signatures and a separately reviewed trust update. A manifest cannot silently add its own trusted key.
- The signature list permits a classical signature and a future platform-supported PQ signature to overlap during migration. No CollectZ-specific signature construction is permitted.
- OCI registry digests, Chrome Web Store signing, Apple Developer ID/notarization, and GitHub attestations remain distinct vendor trust boundaries; this manifest supplements rather than impersonates them.

See the [release manifest operator guide](release-manifest.md) for CLI inputs, rollback state, and key rotation.

## Compatibility and rollout

1. Inventory and monitor before enforcement.
2. Add readers/verifiers and negative tests before changing writers or release publication.
3. Dual-read legacy and versioned encrypted credentials during a measured migration; never dual-write two authoritative ciphertexts.
4. Introduce signed manifests in report-only mode, then require signatures only for channels whose publishers and clients have completed key provisioning.
5. Keep TLS hybrid deployment opportunistic until every supported proxy/client path is observed; never fall back by disabling certificate validation.
6. Record vendor-blocked capabilities and a review date rather than implementing PQ primitives in application code.
