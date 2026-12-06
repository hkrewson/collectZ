# CollectZ Post-Quantum Readiness Baseline

## Recommendation

CollectZ should treat cryptographic agility—not a wholesale primitive replacement—as the immediate objective. Keep current symmetric encryption, password hashing, token generation, and integrity fingerprints. Prioritize application-owned format versioning, production origin verification, long-lived backup/export protection, and release/update authenticity while adopting PQ algorithms only through maintained platforms and vendors.

This baseline reflects repository revision `702196e2a06cde43032eeca6971a16bb574d9a11` and live public-edge observation on December 4, 2026. The machine-readable inventory is `docs/security/cryptographic-inventory-v1.json`.

## External guidance

- NIST's migration guidance starts with cryptographic discovery/inventory, risk prioritization, and crypto agility: <https://pages.nist.gov/nccoe-migration-post-quantum-cryptography/>.
- NIST IR 8547 identifies public-key key establishment and signatures as the transition target and notes that symmetric standards do not require replacement solely for PQ migration: <https://csrc.nist.gov/pubs/ir/8547/final>.
- NIST's crypto-agility guidance defines the operational ability to replace algorithms without breaking security or continuity: <https://csrc.nist.gov/pubs/cswp/39/upd1/considerations-for-achieving-crypto-agility/final>.
- Cloudflare documents standardized hybrid `X25519MLKEM768` support for TLS 1.3 and separate client-to-edge versus edge-to-origin boundaries: <https://developers.cloudflare.com/ssl/post-quantum-cryptography/>.

## Architecture and trust boundaries

Protected assets include account credentials, provider credentials, bearer capabilities, collection/export data, database backups, release artifacts, update authority, and administrative access. The relevant boundaries are:

1. Browser/native client to public or self-hosted edge.
2. Cloudflare edge to the production origin.
3. Backend to PostgreSQL and external providers.
4. Application-owned encrypted database fields and plaintext portability exports.
5. Maintainer/GitHub/registry/store/Apple release supply chains.
6. Future standalone launcher to downloaded runtime and update metadata.

Realistic attackers include a passive network collector preserving long-lived ciphertext, a stolen backup reader, a compromised release mirror or registry credential, an attacker with a leaked bearer token, and a future attacker able to break classical public-key key establishment or signatures. This baseline does not assume compromise of Cloudflare, GitHub, Apple, Google, or a deployment operator; those are vendor/operational dependencies whose capabilities must be observed and monitored.

## Verified facts

- Production client-to-edge TLS negotiated TLS 1.3, `TLS_AES_256_GCM_SHA384`, and hybrid `X25519MLKEM768`. TLS 1.2 with classical X25519 remains available. The observed public certificate uses ECDSA P-256/SHA-256. See `docs/security/production-edge-evidence-2026-12-04.json`.
- The canonical backend runs Node `24.22.1` with OpenSSL `3.5.9`; the frontend Nginx runtime is `1.31.10` with OpenSSL `3.5.9`; PostgreSQL is `16.11` with `scram-sha-256` password encryption.
- Integration credentials use AES-256-GCM, but the persistent tuple does not identify its format, algorithm, or key.
- Passwords use bcrypt cost 12. Session, one-time, API, mobile, display, webhook, and device tokens use high-entropy randomness and stored SHA-256 digests.
- Portability JSON/CSV exports are plaintext after download. Whole-database and uploads backup encryption is operator-owned and not evidenced by the application.
- OCI releases have content digests, scanning, and SBOMs but no CollectZ-enforced image-signature policy. The Chrome fallback ZIP has a SHA-256 checksum but no CollectZ signature/expiry/rollback contract. The current Mac artifact is ad-hoc signed and explicitly development-only.

## Inference and unknowns

- Cloudflare owns the observed public edge. Public observation cannot establish the edge-to-origin TLS group, origin certificate validation mode, Tunnel use, or origin-side signature. The [transport compatibility profile](transport-compatibility-profile.md) records the later operator evidence and the origin key exchange still to verify.
- Provider TLS, SSH, GitHub, GHCR, Chrome Web Store, and future Apple signing transitions depend on vendor/runtime support and account configuration not fully represented in this repository.
- Canonical local PostgreSQL has TLS disabled on its private Compose network. That does not establish production network exposure, but standalone and multi-host designs must make the database transport boundary explicit.

## Prioritized risk register

| ID | Priority | Risk | Current control | Required decision |
| --- | --- | --- | --- | --- |
| PQ-01 | Monitor | The public edge, Tunnel QUIC, and connector HTTPS origin have separate transport controls. | Public hybrid TLS and private origin certificate validation were verified. The operator supplied QUIC baseline metrics and later confirmed enforcement and healthy published routes. | Repeat route and transport checks after changes. Record the group on the HTTPS origin hop before making a hybrid claim for that hop. |
| PQ-02 | Resolved | Legacy ciphertext could not name its algorithm/key or support bounded rotation. | `3.35.1` activates `collectz.encrypted-secret.v1`, context authentication, bounded previous keys, legacy reads, atomic rewrap, and lifecycle evidence. | Retain the compatibility reader through the measured migration window and use the documented plan/Apply workflow. |
| PQ-03 | Operator choice | Plaintext remains available for compatibility, so storage protection depends on the chosen export and backup mode. | The opt-in PostgreSQL backup and browser JSON/CSV workflows use authenticated encryption and verified recovery. | Keep passphrases separate from archives and rehearse recovery with the deployed version. |
| PQ-04 | P1 before standalone | First-party fallback/update/runtime clients still need production trust provisioning. | `3.35.2` provides signed manifests, expiry and persistent rollback verification. Vendor signing and OCI digests remain separate. | Provision publisher keys and client trust before enabling enforcement on a production channel. |
| PQ-05 | P1 | Release/admin trust depends on vendor-managed GitHub, registry, SSH, Chrome, and future Apple algorithms. | Account controls and vendor signing exist at separate boundaries. | Follow the compatibility profile’s vendor review dates to record account-level algorithms and capabilities. |
| PQ-06 | P2 | Self-hosted proxy/provider/database transport varies by operator and may not be hybrid-capable. | Remote Apple clients require HTTPS and reject bad certificates; local containers are not publicly exposed by default. | Qualify each deployed topology with the compatibility profile and record the supported profiles. |
| PQ-07 | Monitor | Current symmetric primitives, password hashing, random tokens, and SHA-256 integrity identifiers may be incorrectly replaced in reaction to PQ headlines. | Purpose-specific implementations are established and tested. | Retain them; revisit only with reviewed evidence or a purpose change. |

## Remediation roadmap

### 3.35.1 — Credential envelope and origin verification

- Implement the versioned AES-256-GCM envelope, key registry/configuration, legacy reader, atomic re-encryption, recovery behavior, and credential-lifecycle evidence.
- Verify the production edge-to-origin transport using Cloudflare zone/origin evidence without recording private keys or credentials.

### 3.35.2 — Release and update authenticity

- Implement the signed manifest verifier/publisher using maintained platform primitives, rollback state, expiry, overlapping keys/signatures, negative tests, and release evidence.
- Decide OCI signing/attestation, browser fallback, GitHub tag, and Apple distribution ownership without conflating their vendor trust roots.

### 3.35.3–3.35.4 — Encrypted backups and exports

- Add an opt-in versioned encrypted portability/archive format, authenticated manifest, restore verification, rotation/recovery documentation, and explicit key-loss behavior.
- Keep plaintext portability as an explicit compatibility choice and never claim recoverability without the required key/passphrase.

### 3.35.5 — Transport and vendor compatibility profile

- Add repeatable hybrid/classical TLS probes, certificate-failure and downgrade tests, self-hosted proxy guidance, provider capability tracking, and SSH/vendor review dates.
- Use the [transport compatibility profile](transport-compatibility-profile.md) as a release prerequisite for Mac standalone and public SaaS, alongside signed manifests, backup encryption decisions, and key lifecycle evidence.

## Acceptance boundary for 3.35.0

This milestone is complete when the inventory and live edge evidence are versioned and validated, the two application-owned format contracts are documented, the risk register assigns every gap to a numbered remediation slice or vendor review, and Mac standalone/public SaaS criteria reference these results. It does not deploy new cryptography, claim end-to-end PQ transport, or weaken compatibility and certificate validation.
