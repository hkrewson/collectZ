# Credential Key Rotation

CollectZ stores new credentials in `collectz.encrypted-secret.v1`. The envelope identifies AES-256-GCM and a deployment-controlled key ID, and authenticates the credential's workspace, provider, and purpose. Key material remains in deployment configuration.

## Configuration

- `INTEGRATION_ENCRYPTION_KEY` is the active key material.
- `INTEGRATION_ENCRYPTION_KEY_ID` is its stable, non-secret identifier.
- `INTEGRATION_ENCRYPTION_PREVIOUS_KEYS` is a JSON object mapping up to eight previous key IDs to their material during a rotation/recovery window.

Never reuse a key ID for different material. Never put key material in logs, screenshots, lifecycle evidence, release notes, or committed configuration.

## Rotation sequence

1. Take and verify a recoverable database backup. Preserve the currently active key outside that backup.
2. Deploy the dual reader while the current key remains active. Confirm normal credential-backed integrations still load.
3. Generate new random key material and a new key ID. Make it active and place the former ID/material in `INTEGRATION_ENCRYPTION_PREVIOUS_KEYS`.
4. Recreate the backend with the new configuration, then run the `credential-rotation-plan` operations profile. Require `blocked: 0`; investigate error classes without extracting ciphertext or record identifiers.
5. Run `credential-rotation-apply`. It locks credential rows, rewraps every legacy or prior-key value with a fresh IV, verifies readback, records lifecycle events where supported, and commits once. Any failure rolls the entire transaction back.
6. Run the plan again. Require `rotationRequired: 0`, `blocked: 0`, and `current` equal to the inspected credential count. Verify representative integrations through their ordinary Test actions.
7. Retain the previous key through the documented recovery window and at least one verified post-rotation backup. Remove it only after restore/readback evidence no longer depends on it.

## Recovery

- If planning reports a malformed value, unknown key, context mismatch, or authentication failure, do not run Apply. Restore the missing prior key or repair the specific credential through its normal settings workflow.
- If Apply fails, the database transaction rolls back. Keep both keys configured, inspect the aggregate error class, and rerun plan after remediation.
- If the backend cannot read credentials after configuration rollout, restore the former active key and ID, retain the new key in the previous-key registry if it wrote any new envelopes, then restart and verify before attempting another rotation.
- Database restore alone is not sufficient when the corresponding key material is unavailable. CollectZ cannot recover ciphertext without a configured matching key.

The production image intentionally omits package-manager tooling. The two Compose operations services call the rotation script directly and receive the maintenance database credential; the ordinary backend does not.
