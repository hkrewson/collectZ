# Backlog

This file is the staging area for work that has not yet been assigned a release version. Items stay here until they are selected for a numbered milestone.

## How to use the backlog

- Keep backlog items versionless until they are promoted.
- Treat tags as metadata only.
- Keep each item clearly scoped as a task, bug, discussion, or deferred milestone.
- Each backlog item should include enough context to judge status later: a one-line goal, current state or why it exists, intended scope, candidate subtasks when useful, and acceptance criteria.
- If an item is clearly a release candidate, mark it as such in the backlog, but do not assign a version number yet.
- When a backlog item is selected for work, move it into the roadmap as a numbered milestone instead of copying it.
- Keep the roadmap focused on milestone work only.
- Update the roadmap, release notes, release feed, and verification steps together when a backlog item is promoted.

## Architecture Modernization Priorities

These items capture the practical lessons from building CollectZ and TekDocs. They describe incremental improvements to the existing product, not permission to begin a broad rewrite. When an item is selected, move the selected slice into the roadmap and leave the rest here.

Priority meaning for this section:

- `P0` — security, data ownership, or upgrade-integrity work that should be considered before additional architectural expansion in the affected area.
- `P1` — foundational work with material runtime or operational value; schedule after its named P0 dependencies or alongside compatible feature work.
- `P2` — strategic product/data-model evolution that should proceed through additive slices when concrete workflows need it.
- `P3` — maintainability improvement to adopt opportunistically; it must not displace higher-value product, security, or reliability work.

Program sequencing:

1. Complete authentication hardening, identity-preserving upgrade certification, and the workspace ownership inventory.
2. Use the certified ownership model to introduce the non-owner runtime database role and pilot RLS safely.
3. Make migrations authoritative for fresh installation after identity-preserving upgrade and restore evidence is stable.
4. Continue Core/Cairn API extraction and introduce common durable-job/provider mechanics without making Core depend on Cairn.
5. Evolve URL-derived workspace context and the work/edition/copy model additively, with compatibility paths for existing clients and data.
6. Introduce managed asset records and search/read projections only when concrete backup, lifecycle, or measured query-scale needs justify their selected slices.
7. Decompose oversized route implementations incrementally around adopted domain workflows; do not schedule a broad route or framework rewrite.

Explicit non-goals for this program:

- Do not rewrite CollectZ in another framework or replace working authentication solely to match TekDocs' implementation stack.
- Do not split Core into domain microservices; keep it a modular, independently deployable application.
- Do not convert every existing primary key to UUID or introduce a universal entity/EAV abstraction without a concrete cross-domain requirement.
- Do not perform a big-bang RLS activation, frontend TypeScript conversion, route rewrite, or collection-schema replacement.
- Do not let Cairn share or mutate the CollectZ database.

### Backlog Item: Durable Workspace-Aware Job and Provider Adapter Contract
**Type:** Runtime reliability architecture
**Tags:** `jobs`, `integrations`, `providers`, `webhooks`, `imports`, `idempotency`, `workspace`
**Priority:** `P1`
**Status:** The relational job envelope, shared lifecycle module, Plex reconciliation, scheduled BookOrbit adoption, OPDS comic-series/index fidelity, classification-move proof, and unified safe operator readback/cancellation are implemented through `3.28.0`; rich normalized BookOrbit comic-series metadata shipped in `3.28.1`. Atomic scheduled BookOrbit target advancement and job creation shipped in `3.29.2`. The immutable source-observation foundation and BookOrbit adoption shipped in `3.29.3`, the second materially different Kavita series/chapter adopter shipped in `3.29.4`, review/apply behavior including credential-safe covers shipped through `3.29.11`, and read-only BookOrbit identity-rematch candidate preview shipped in `3.29.12`. Actual rematch decisions/mutation, other mutation-plus-enqueue workflows, additional adopters, and later standardization remain backlog scope.

**Goal:** Standardize the safe mechanics of asynchronous and provider-driven work while preserving provider-specific matching and domain behavior.

**Why this work exists**
- Imports, scanner lookup, Plex events, reconciliation, OCR, valuations, reminders, and future notifications need the same durable ownership and failure guarantees.
- Existing provider corrections show that implicit active scope, global credential fallback, and unscoped scheduler execution are recurring hazards.
- A generic provider domain model would erase important differences; the useful shared layer is job mechanics, provenance, security, and outcome reporting.

**Scope**
- Extend the atomic enqueue pattern proven by `3.29.2` only to other workflows where a committed database mutation must cause background work; use a separate outbox table only when the durable job row cannot be created in the owning transaction.
- After the read-only comparison preview selected for `3.29.7`, extend observation writes only to another workflow with a concrete provenance/rematching need; keep provider-specific schemas, matching, review, and apply behavior explicit.
- Require every adapter to declare supported source identities, idempotency rules, workspace ownership, rate-limit behavior, redacted diagnostics, and contract fixtures.
- Migrate Plex webhook hints, watched/rating refresh, and additional provider/import workflows only after `3.28.0` proves the lifecycle with Plex reconciliation and BookOrbit.

**Relationship to existing backlog**
- `Draft-First Async Scan Queue` should become one consumer of this contract, not a separate queue architecture.
- Completed roadmap slice `3.24.7 — Workspace-Owned Valuation and OCR Integrations` supplies the valuation/OCR ownership corrections this contract must preserve.
- Planned roadmap slices `3.27.1` and `3.27.3` through `3.27.5` establish synchronous provider identity and explicit BookOrbit/CWA/Kavita adapters without claiming durable scheduling, retry, or job ownership. Those remaining mechanics stay in this backlog item; `3.27.2` is an isolated dependency-maintenance release.

**Out of scope**
- Do not introduce Kafka, RabbitMQ, or another broker without measured scale or reliability need; PostgreSQL-backed durable work remains acceptable.
- Do not force every synchronous request into a job.
- Do not flatten provider-specific candidate, matching, or writeback semantics into one generic payload.

**Acceptance Criteria**
- Retried or concurrently delivered work cannot create duplicate canonical mutations for the same documented idempotency identity.
- Every job executes with explicit workspace ownership and can never resolve another workspace's credentials or records.
- Process interruption, lease expiry, provider throttling, permanent failure, cancellation, and manual retry have deterministic tested behavior.
- Operators and users receive useful sanitized state without raw provider payloads, credentials, or stack traces.
- At least two materially different workflows adopt the contract before it is declared the standard.

### Backlog Item: URL-Derived Workspace Context Migration
**Type:** Product and authorization architecture
**Tags:** `workspace`, `routing`, `authorization`, `frontend`, `api`, `multi-tab`
**Priority:** `P2`
**Status:** Strategic backlog; current active space/library state remains persisted and widely consumed, so this must be an additive compatibility migration.

**Goal:** Make the workspace requested by the URL/API path the explicit scope for each operation so bookmarks, history, multiple tabs, jobs, and authorization do not depend on a globally mutable active-workspace selection.

**Why this work exists**
- Mutable active scope can let one tab or request change the context assumed by another.
- Explicit routes make scope reviewable in logs, API contracts, tests, deep links, browser history, and background operation creation.
- Workspace selection should choose context, not grant permission; every route must still resolve membership and required permission independently.

**Dependencies**
- Complete the workspace ownership/route inventory first.
- Establish a central scope resolver and compatibility behavior for existing API and Apple/mobile clients before removing active-scope APIs.

**Scope**
- Define canonical workspace-prefixed frontend and API route shapes and a shared resolver that validates the requested workspace against the authenticated user and permission policy.
- Derive new record ownership from the authorized route scope rather than accepting workspace identifiers from request bodies.
- Clear or cancel stale frontend data when route scope changes; ensure simultaneous tabs can remain in different workspaces.
- Include explicit workspace identity in job creation, provider operations, search, export, audit, and generated links.
- Retain active workspace/library fields temporarily for default landing and legacy compatibility, but stop treating them as authoritative authorization context.
- Migrate one feature family at a time with redirects/adapters, telemetry or diagnostics for legacy use, and a documented removal threshold.

**Out of scope**
- Do not remove active-scope compatibility in the first slice.
- Do not make library selection a separate tenant boundary.
- Do not infer authorization merely because a workspace ID appears in a valid URL.

**Acceptance Criteria**
- Two browser tabs can operate in different authorized workspaces without changing each other's data scope.
- Direct links, refresh, history navigation, API calls, jobs, search, exports, and audits preserve the explicit workspace.
- Unauthorized and nonexistent workspace routes return one non-disclosing failure shape and never fall back to another workspace.
- New scoped routes no longer depend on `users.active_space_id` for authorization, while documented compatibility clients continue working during migration.

### Backlog Item: Work, Edition, Owned Copy, and External Observation Model
**Type:** Strategic collection data-model program
**Tags:** `identity`, `media`, `editions`, `copies`, `providers`, `provenance`, `imports`, `valuation`
**Priority:** `P2`
**Status:** Active program. Canonical UUID/external identity shipped through `3.27.x`; immutable source observations and reviewed apply shipped through `3.29.x`; BookOrbit Provider Edition Group evidence shipped in `3.30.0`; and the first CollectZ-owned Work, Edition, Owned Copy adoption is active as roadmap milestone `3.31.0`. Later adoption, rematch mutation, and broader provenance remain backlog work.

**Goal:** Evolve collection identity so CollectZ can distinguish what a title/object is, which edition or release exists, which copy the user owns, and what an external provider observed without overwriting one concept with another.

**Why this work exists**
- Physical release dates, canonical work dates, formats, regions, packaging, ISBNs, pressings, platform releases, multiple owned copies, condition, provenance, and valuations have different lifecycles.
- Plex, Blu-ray.com, Books, Kavita, comic providers, storefronts, and valuation sources identify different layers of the same collection.
- Flattening these facts into one media row creates duplicate ambiguity, provider overwrite risk, and difficulty representing multiple copies or editions.

**Scope**
- Define explicit concepts and invariants for `work/title`, `edition/release`, `owned copy/item`, `source observation`, and typed relationship after the external-identity foundation proves compatibility with current media rows.
- Preserve and safely project source observations with provider, observed timestamp, normalized facts, safe source reference, and provenance so later rematching does not require trusting the latest flattened row. The initial projection shipped in `3.29.5`, explicit BookOrbit selected-provider attribution shipped in `3.29.6`, read-only comparison shipped in `3.29.7`, deliberate reviewed apply shipped in `3.29.10`, reviewed cover apply shipped in `3.29.11`, and BookOrbit rematch candidate preview shipped in `3.29.12`; actual rematch decisions/mutation remain backlog work.
- Define conflict/overwrite policy among manual data, reviewed imports, provider refreshes, locked fields, and newer observations.
- `3.31.0` introduces work/edition/copy tables additively through reviewed single-title Blu-ray intake and preserves compatibility projections for current APIs/UI.
- Start with a workflow that materially needs the distinction, such as Blu-ray physical releases and owned copies, then prove the model with a different family such as books, games, or audio before generalizing.

**Relationship to existing backlog**
- Planned roadmap slices `3.27.1` and `3.27.3` own canonical public UUIDs, provider connections, external-identity uniqueness, compatibility dual-write, matching, and merge/revert integration. Do not duplicate that selected scope here.
- `Physical Media Edition and Variant Modeling` and `Library-Specific Edition Editors` provide product-facing edition requirements and should become slices of this broader identity model.
- `Native Blu-ray Collection Intake, Edition Review, and Upgrade Discovery` provides a concrete initial ingestion/review workflow.
- Certification, provenance, bundles, and valuation work should attach to the owned copy or edition level deliberately rather than adding more ambiguous fields to a canonical title.

**Out of scope**
- Do not create a universal EAV/custom-object store for built-in domains.
- Do not migrate every media row or provider in one release.
- Do not automatically split ambiguous existing records.
- Do not remove existing API fields until compatibility projections and client migrations are complete.

**Acceptance Criteria**
- The model can represent one work with multiple releases and multiple owned copies without duplicating the canonical work.
- Canonical dates, release dates, acquisition data, condition, provenance, provider identities, and valuation observations remain attached to the correct layer.
- Repeated provider imports update or link through stable identity and do not silently overwrite manual/locked facts.
- Migration and browser/API evidence prove existing collections remain readable and editable throughout additive adoption.
- At least two different domain/provider families validate the abstractions before the model is generalized further.

### Backlog Item: Library-Native Work, Edition, and Owned Copy Consolidation
**Type:** Product, identity, and data-repair program
**Tags:** `library`, `merge`, `dedupe`, `identity`, `works`, `editions`, `owned-copies`, `provenance`, `revert`
**Priority:** `P2` under `Work, Edition, Owned Copy, and External Observation Model`
**Status:** Unscheduled. The operator/admin pairwise media merge workflow, repair history, revert path, recommendation outcomes, and provider-alias preservation shipped through `3.2.x`. Work/Edition/Owned Copy records and reviewed Blu-ray identity promotion shipped through `3.31.x`. The remaining product work is to bring consolidation into the Library and make it understand those layers instead of treating every case as two flat media rows.

**Goal:** Let an authorized reviewer resolve duplicate-looking Library records where the collection is understood, while preserving distinct Editions, every Owned Copy, provider identities, observations, relationships, and a reversible audit trail.

**Why this work exists**
- The current Merge Review surface is an operator-oriented Workspace tool separated from the Library records people are comparing.
- A pair of titles may be duplicate Works, duplicate Editions, distinct Editions of one Work, or genuinely different titles. A flat row merge cannot safely express all four outcomes.
- The additive Work/Edition/Owned Copy model now provides the target structure needed to consolidate records without flattening a DVD, Blu-ray, 4K release, or second physical copy into title metadata.
- Existing collections contain historical media rows that predate normalized Editions and may already represent different formats of the same Work.

**Canonical decisions and invariants**
- Call the user-facing workflow **Library Consolidation**. A **Canonical Merge** remains the lower-level reversible identity operation used only when two Canonical Objects truly represent the same object.
- `Same Work, distinct Editions` attaches or moves Editions under one surviving Work; it does not merge those Editions or discard either release.
- `Same Edition` consolidates duplicate Edition records while preserving all distinct Owned Copies and immutable Edition Source Observations.
- `Duplicate Owned Copy receipt` may be deduplicated only when idempotency or explicit reviewer evidence proves both rows describe the same physical copy. Two legitimate copies remain two Owned Copies.
- `Not duplicates` records a dismiss/reject outcome so the same weak suggestion does not repeatedly interrupt review.
- Every operation is exact-library, preview-first, transactional, activity-audited, and revert-safe. No cross-library or cross-workspace move is inferred from matching text or identifiers.
- Strong Work or Edition identifier collisions stop apply for review. No merge, move, or reassignment silently chooses a winner.
- Provider/source observations remain immutable evidence; consolidation changes their reviewed target relationship only through an explicit, auditable operation.

**Relationship to shipped behavior**
- Reuse the existing `3.2.x` manual merge preview/apply/revert, repair-history, recommendation outcome, and absorbed-identity alias contracts rather than creating another merge engine.
- Extend `docs/wiki/54-Work-Edition-Owned-Copy-Contract.md` when this item is promoted so Work, Edition, Owned Copy, observation, identifier, and compatibility-projection behavior is normative before mutation ships.
- Keep the existing admin/operator Merge Review available during rollout until the Library workflow proves feature parity and recovery safety.
- Use the `300` production shape as a regression scenario: two historical 2007 movie rows, one older DVD-shaped record, one Blu-ray/Digital-shaped record, and a reviewed Blu-ray.com Edition with its own Owned Copy and identifiers.

**Candidate delivery slices and tasks**

1. **Domain contract and consolidation planner**
   - Define the supported decisions: `same_work_distinct_editions`, `same_edition`, `same_owned_copy`, `canonical_duplicate`, and `not_duplicates`.
   - Define canonical-selection rules without making the older row, newest row, or most populated row automatically authoritative.
   - Produce a read-only plan that names the surviving Work and shows every affected Work, Edition, Owned Copy, identifier, observation, variant, relationship, list/collection membership, watch state, valuation, asset, and compatibility field.
   - Mark every proposed action as move, preserve, fill, choose, conflict, or no-op.

2. **Library candidate discovery and entry points**
   - Add `Find possible duplicate` and `Consolidate records` actions to the Library record drawer and supported multi-select surfaces.
   - Search only within the active exact library and the same supported media family in the first slice.
   - Rank exclusive identifiers and provider identities above normalized title/year evidence; expose the reason and confidence instead of a generic duplicate score.
   - Reuse suppressed/rejected recommendation history so dismissed pairs stay quiet unless materially stronger evidence arrives.

3. **Comparison and preview experience**
   - Compare the proposed surviving record and candidate side by side, including covers, canonical metadata, identifiers, Editions, Owned Copies, acquisition/condition/location, watch state, valuation, relationships, provider sources, and merge history.
   - Let the reviewer distinguish `one Work with multiple Editions` from `duplicate Edition` before any apply action is available.
   - Show the exact post-consolidation hierarchy and dependent rewiring count.
   - Require an explicit confirmation containing the operation and affected counts; never label a multi-record mutation with only a generic `Merge` button.
   - Meet keyboard, screen-reader, mobile drawer, focus-return, and reduced-motion expectations.

4. **Work consolidation apply and revert**
   - Reuse or extend the authorized merge transaction so the surviving Canonical Object retains moved External Identities, aliases, field controls, relationships, and repair history.
   - Move distinct Editions to the surviving Work without merging them.
   - Define conflict handling for Work-level posters, titles, dates, ratings, notes, watch state, taxonomy, collections, and manually locked fields.
   - Preserve the exact moved identity and dependent sets in an event-shaped history record sufficient for targeted revert.
   - Prove that reverting one consolidation does not disturb later identities, Editions, or relationships added to the surviving Work.

5. **Edition consolidation apply and revert**
   - Consolidate only Editions proven to represent the same release through reviewed provider product identity or explicit reviewer confirmation.
   - Move every distinct Owned Copy, immutable observation, object identifier, technical fact, valuation observation, asset, and source link to the surviving Edition.
   - Reject incompatible exclusive provider/product identities unless the reviewer first resolves the identity conflict through the supported identity workflow.
   - Keep copy counts stable across apply and revert; an Edition merge must never turn two legitimate physical copies into one.

6. **Legacy media-row adoption**
   - Plan how historical flat media rows become Works and Editions before or during consolidation without pretending every format label identifies an exact release.
   - Allow a reviewer to create a minimally identified legacy Edition when the record clearly represents a distinct format but lacks a stable product identifier.
   - Keep ambiguous legacy ownership visible and reviewable rather than manufacturing Owned Copies automatically.
   - Preserve current APIs and Library readback through compatibility projections throughout the additive migration.

7. **Authorization, safety, and recovery**
   - Start with the existing admin/support-admin authority unless a promoted milestone explicitly broadens the role contract.
   - Require recent authentication for apply/revert if the security policy classifies consolidation as sensitive.
   - Use exact-library authorization and RLS for preview, apply, history, and revert; never trust client-supplied workspace or library ids alone.
   - Add dry-run fingerprints or equivalent stale-plan protection so apply fails when either record changed after preview.
   - Keep apply idempotent and make partial cross-table mutation impossible.

8. **Import, sync, and capture durability**
   - Prove Blu-ray.com, Plex, BookOrbit, Kavita, Metron, OPDS/CWA, CSV, scanner, and other adopted provider identities resolve to the surviving target after consolidation where their contracts apply.
   - Prevent a later provider refresh or Capture Inbox apply from recreating an absorbed Work or Edition.
   - Preserve exact-Edition intake semantics: an existing Work match may create a new Edition and Owned Copy without being treated as a duplicate Work import.
   - Add multi-hop and revert re-sync proofs for Work and Edition targets, extending the existing Canonical Object alias coverage.

9. **Audit, provenance, and operator visibility**
   - Show consolidation history in the normal Library drawer with who/when, decision type, reason, affected record counts, and revert state.
   - Keep internal snapshots and actor identifiers out of ordinary API readback while exposing enough sanitized evidence to understand the result.
   - Record rejected and deferred suggestions separately from applied consolidation events.
   - Add metrics and bounded structured logs for preview, apply, conflict, revert, and provider reappearance without logging collection content or credentials unnecessarily.

10. **Testing, rollout, and retirement of the separate surface**
    - Add unit, API, migration/init-parity, Core RBAC, browser, accessibility, runtime, and retained-data rehearsal coverage for every supported decision and revert path.
    - Seed fixtures for one Work with two Editions, duplicate Editions with two legitimate copies, duplicate receipt replay, exclusive-identifier collision, changed-after-preview, multi-hop merge, and scoped same-title records in another library.
    - Pilot with movies and physical editions before adopting books, comics, games, audio, collectibles, or Events.
    - Compare Library and existing Merge Review plans/results during a transition period.
    - Retire or redirect the Workspace Merge Review entry only after Library parity, operator recovery, and provider re-sync durability are proven in the running stack.

**Open product decisions for promotion**
- Whether the first Library action remains admin/support-admin only or is also available to library owners/managers.
- Whether field-level winner selection is required in the first slice or the first slice allows only conflict-free/fill-only plans.
- How to represent legacy ownership when an old media row implies a format but does not identify an exact Edition or physical copy.
- Whether normal users may view consolidation history and suggestions even when they cannot apply or revert them.
- Whether revert remains available indefinitely or becomes restricted after later dependent changes, with operator-assisted recovery thereafter.

**Out of scope**
- Automatic or bulk mutation based only on title/year, format labels, fuzzy similarity, or recommendation confidence.
- Cross-library, cross-workspace, or cross-media-family consolidation in the initial program.
- Destructive deletion of Source Observations, identifier lifecycle evidence, repair history, or legitimate Owned Copies.
- Treating a box set, franchise wrapper, season, volume, adaptation, remake, or similarly named title as the same Work without explicit supported identity evidence.
- Replacing provider-specific import semantics with one generic merge policy.

**Acceptance Criteria**
- An authorized reviewer can start from a Library record, compare a same-library candidate, understand why it was suggested, and preview the exact post-consolidation hierarchy before mutation.
- The workflow correctly distinguishes duplicate Works, distinct Editions of one Work, duplicate Editions, duplicate copy receipts, and not-duplicate outcomes.
- Consolidating two Works with distinct DVD and Blu-ray Editions produces one Work with both Editions and preserves every legitimate Owned Copy.
- Consolidating duplicate Editions preserves all Owned Copies, immutable observations, identifiers, valuations, assets, and source links without changing their library scope.
- Every apply is atomic, stale-plan protected, activity-audited, idempotent, and revertible through the existing repair-history model or its documented additive extension.
- Strong identifier conflicts fail closed with actionable review evidence.
- Provider re-sync and Capture Inbox replay resolve to the surviving Work/Edition and do not recreate absorbed records.
- The running stack proves the `300` regression scenario without creating a third movie row, flattening the DVD and Blu-ray Editions, or losing the reviewed Blu-ray.com Owned Copy and identifiers.
- The existing Workspace Merge Review remains available until the Library workflow has verified parity and a documented retirement path.

### Backlog Item: Contract and Build Metadata Source Consolidation
**Type:** Maintainability and release architecture
**Tags:** `openapi`, `typescript`, `frontend`, `versions`, `release-feed`, `ci`, `generated-artifacts`
**Priority:** `P3`
**Status:** Opportunistic backlog; current version synchronization and release gates are reliable, but several derived files and handwritten client contracts still require coordinated maintenance.

**Goal:** Reduce synchronization work by making API types, version/build metadata, and release-feed data derive from clear authoritative sources without turning this into a frontend or build-system rewrite.

**Scope**
- Keep backend OpenAPI as the supported API contract and introduce generated client/types for newly touched frontend feature modules first.
- Define one authoritative application version/build input and derive backend/frontend metadata during the existing sync/build process while preserving runtime readback and published image tags.
- Continue treating human-authored release notes as authoritative; generate the in-app release feed during build/release or verify committed output deterministically until runtime packaging no longer requires a committed snapshot.
- Distinguish durable repository documentation from transient CI evidence; retain required evidence as uploaded CI artifacts where policy permits rather than committing noisy machine output solely for traceability.
- Adopt TypeScript only for new or materially rewritten frontend modules when it improves contract safety; migrate shared boundaries before leaf UI and keep mixed JS/TS builds supported during transition.

**Out of scope**
- Do not rewrite the frontend in TypeScript.
- Do not weaken version, release-note, Help > Releases, dependency, migration, browser, runtime, image, secret, or SBOM gates.
- Do not make builds depend on an unavailable external schema registry.

**Acceptance Criteria**
- Newly generated API types come from the maintained OpenAPI contract and fail CI when regeneration is required.
- Version/build metadata has one authoritative input and all runtime/package representations remain deterministically verifiable.
- Release-feed generation is deterministic from release notes and cannot drift silently.
- Any change to evidence storage preserves the exact release-gate proof, retention, and failure-diagnostic requirements documented by CI policy.

### Backlog Item: Managed Workspace Asset Registry
**Type:** Storage and data-lifecycle architecture
**Tags:** `assets`, `uploads`, `storage`, `backup`, `restore`, `workspace`, `integrity`
**Priority:** `P2`
**Status:** Unscheduled. Local and S3-compatible storage adapters exist, while domain rows currently retain upload paths and portability exports require upload binaries to be backed up separately.

**Goal:** Give uploaded covers, capture images, event attachments, signature proofs, and future provenance documents stable workspace-owned identity and lifecycle without turning storage paths into domain identity.

**Scope**
- Add a workspace-owned asset record with immutable public ID, storage provider, opaque storage key, content type, byte size, content hash, created/retired timestamps, and sanitized source/original-name metadata.
- Link assets to supported domain records through concrete typed relations or deliberately constrained attachment records; do not make arbitrary paths or external URLs authoritative ownership references.
- Make replacement and retirement transactional, retain references needed by audit/provenance workflows, and add safe orphan detection before any garbage collection.
- Extend backup, restore, portability, and storage-provider migration evidence so database references and binary inventory can be reconciled without exposing signed URLs, credentials, or local filesystem paths.
- Adopt the registry with two materially different workflows before declaring it the standard, such as capture images and signature/provenance proofs.

**Out of scope**
- Do not store large binary payloads in PostgreSQL by default.
- Do not introduce a separate media-processing platform, CDN requirement, or automatic destructive garbage collection.
- Do not migrate every existing image/path in one release or treat remote provider artwork as an owned upload without an explicit ingest operation.

**Acceptance Criteria**
- Asset ownership cannot cross workspaces, and deleting or archiving a domain record cannot silently orphan or destroy an asset still referenced elsewhere.
- Backup/restore evidence detects missing, extra, or hash-mismatched owned binaries and provides a safe reconciliation report.
- Storage-provider changes do not alter asset identity or domain references.
- Browser/API responses expose stable safe asset references without leaking storage credentials, bucket internals, or server filesystem paths.

### Backlog Item: Workflow-Oriented Backend Module Decomposition
**Type:** Maintainability and testability architecture
**Tags:** `backend`, `modules`, `routes`, `workflows`, `testing`, `maintainability`
**Priority:** `P2`
**Status:** Unscheduled and incremental. High-traffic route files currently contain multiple catalog, import, merge, asset, and provider workflows; selected helpers already demonstrate that behavior can move behind smaller interfaces without changing routes wholesale.

**Goal:** Move cohesive business behavior behind deep workflow-oriented module interfaces while keeping HTTP routes thin, stable, and compatible.

**Scope**
- Extract only from workflows being materially changed, beginning with identity/import/merge behavior touched by `3.27.x`; keep request parsing, authorization, and response shaping at the HTTP adapter seam.
- Prefer operation interfaces such as resolve identity, apply import result, merge canonical records, or attach an asset over generic table repositories and one-method pass-through wrappers.
- Centralize invariants, transaction ownership, idempotency, conflict outcomes, and sanitized diagnostics inside the owning module.
- Test through the same module interface used by callers, with database-backed contract coverage where constraints or concurrency are material.
- Track route-size and duplication trends as diagnostics, not release targets; delete superseded inline implementations after each adopted slice proves parity.

**Out of scope**
- Do not rewrite all routes, change frameworks, split Core into microservices, or introduce a universal repository/domain layer.
- Do not move authorization into generic persistence modules or conceal provider-specific behavior behind a lowest-common-denominator interface.
- Do not measure module quality by file count or lines of code alone.

**Acceptance Criteria**
- At least two materially different callers or adapters gain leverage from each declared shared interface.
- Deleting an extracted module would reintroduce meaningful invariant/transaction/conflict logic across callers rather than merely remove a pass-through.
- Existing HTTP/OpenAPI/browser contracts remain compatible while focused module tests cover the moved behavior.
- Subsequent fixes to an adopted invariant are localized to one module and its interface-level tests.

## UI/UX Refinement Backlog

These are unscheduled interface cleanup tasks discovered during the `3.10.x` mobile header and search work. Keep them versionless until selected and moved into the roadmap as numbered UI/UX milestones.

### Backlog Item: Header and Search Surface Refinement
**Type:** UI/UX refinement
**Tags:** `ui`, `ux`, `mobile`, `headers`, `search`, `filters`, `density`
**Status:** Completed across the `3.10.x` UI/UX line. Closed as a backlog item; add a new specific backlog item if a future header/search regression or polish target appears.

**Goal:** Completed the broad mobile and desktop header/search refinement pass by making the surfaces compact, predictable, and deliberate without hiding important controls.

**Why this work exists**
- The `3.10.x` UI/UX line stabilized mobile shell/page headers, fixed utility-page headers, introduced shared page-header/search primitives, normalized live search, compacted utility filters, moved library filtering into funnel menus, and replaced grid/list button pairs with a layout menu.
- The broad "headers are too large and inconsistent" problem is no longer open-ended backlog work.
- This task is closed so future work starts from a concrete page/screenshot/regression instead of reopening the original broad cleanup frame.

**Completed intent**
- Primary actions and search stay easy to reach.
- Secondary filter detail moved behind compact readback where it helped density.
- Repeated header/search behavior moved into shared primitives instead of page-specific one-off hiding rules.
- Desktop clarity was preserved while mobile density improved.

**Closed scope**
- Mobile app/header stability was completed.
- Utility-page fixed headers were completed for Wishlist, Import, Integrations, Capture Inbox, and Loans.
- Shared page-header/search primitives were added for library-style and utility pages.
- Search behavior was normalized to live updates instead of explicit Search buttons.
- Secondary filters were compacted into funnel menus where useful.
- Library layout controls were consolidated into a layout menu.
- Desktop header copy was cleaned up so library-style pages use compact section-specific headings.
- Mobile section icons and accessibility labels were added for the header/search surfaces.

**Future work rule**
- Do not reopen this broad task for general polish.
- If more work is needed, add a new backlog item with the affected surface, observed problem, intended behavior, and acceptance criteria.

**Completion criteria**
- Mobile pages expose primary search/actions without forcing every secondary filter to stay visible.
- Filter state remains readable before the user opens the secondary controls.
- Search behavior is consistent enough that users do not wonder whether they need to press a Search button.
- Desktop surfaces remain readable and do not inherit mobile-only compaction compromises.
- Shared primitives carry the repeated behavior where possible.

### Backlog Item: Sidebar Hamburger Removal and Brand Collapse Affordance
**Type:** UI/UX refinement
**Tags:** `ui`, `ux`, `sidebar`, `navigation`, `accessibility`, `density`
**Status:** Completed as a navigation density refinement. Closed; add a new sidebar-specific backlog item if future shell behavior needs more polish.

**Goal:** Remove the standalone hamburger button from the sidebar header and make the top brand/header area the clear, accessible collapse/expand control.

**Why this work exists**
- The `3.16.x` navigation cleanup made sidebar selection, hover states, workspace/platform separation, and brand alignment much quieter.
- After that cleanup, the hamburger button started to feel visually heavier and less integrated than the rest of the navigation language.
- The collapsed rail already treats the brand mark as the visual clue for the app shell; the expanded header could become the intentional collapse target if the affordance is obvious enough.
- The desktop sidebar header now uses the brand/header row as the expand/collapse control, while the mobile drawer keeps an explicit close button.

**Intent**
- Reduce top-sidebar chrome without hiding navigation behavior.
- Make the brand/header area behave as a deliberate button, not a mystery click target.
- Preserve keyboard, pointer, screen-reader, and mobile drawer behavior.
- Keep the sidebar mark aligned with the navigation icon column in both expanded and collapsed states.

**Current state**
- `3.16.19` removed the visible version number from the sidebar header.
- `3.16.20` centered the collapsed sidebar mark with the icon rail and preserved accessible labels for collapsed icon-only nav items.
- The hamburger button still owns the visible expand/collapse action in the expanded sidebar.
- The collapsed rail can expand from the rail area, but the expanded header still relies on the hamburger as the explicit collapse control.

**Scope**
- Remove the standalone hamburger icon/button from the desktop sidebar header.
- Make the sidebar brand/header area the expand/collapse button on desktop.
- Keep `aria-label`, `aria-expanded`, title text, keyboard activation, focus-visible styling, and pointer cursor behavior explicit.
- Add hover/focus treatment that makes the clickable header area discoverable without returning to a large gray block style.
- Preserve mobile drawer close/open behavior; do not remove the mobile close affordance unless a separate mobile-safe pattern replaces it.
- Keep Help > Releases as the version/build readback location.

**Candidate subtasks**
- Decide the exact desktop header affordance: full brand row button, mark-only button, or compact brand group with a subtle underline/chevron cue.
- Audit current collapsed-rail click behavior and make it consistent with the expanded header button.
- Add browser coverage for mouse click, keyboard activation, accessible name, and collapsed/expanded visual state.
- Verify desktop and mobile separately so mobile users still have an obvious way to close the drawer.
- Confirm sidebar header height and icon alignment remain stable after removing the button.
- Completed: the desktop standalone hamburger was removed, the brand/header button owns collapse/expand, mobile close remains separate, and browser coverage verifies the interaction.

**Out of scope**
- Do not reintroduce the version number in the sidebar header.
- Do not move search or page controls into the sidebar.
- Do not change workspace/platform navigation ownership.
- Do not redesign the account/profile menu as part of this task.

**Acceptance Criteria**
- The standalone hamburger button is gone from the desktop sidebar header.
- The brand/header area clearly communicates and performs expand/collapse.
- The control is accessible by screen reader and keyboard.
- Mobile drawer behavior remains obvious and usable.
- Collapsed and expanded sidebar marks remain aligned with the nav icon column.
- Browser coverage proves the new collapse/expand affordance.

### Backlog Item: Drawer Metadata Registry
**Type:** UI/UX architecture refinement
**Tags:** `ui`, `ux`, `drawers`, `metadata`, `library`, `primitives`, `density`
**Status:** Completed as an architecture backlog item. Closed; add a new specific backlog item if a future drawer surface needs optional metadata registry work.

**Goal:** Finish the Option 4 drawer metadata direction by making optional drawer metadata a shared registry-driven primitive instead of page-specific rendering decisions.

**Why this work exists**
- Library drawers now have compact optional metadata rows and a first extracted metadata builder module.
- The current media drawer path is cleaner, but other drawers can still drift in spacing, helper copy, ordering, and visual weight.
- Optional details such as edition, condition/grading, proof, related records, and loans should feel consistent and secondary across all drawers that use them.
- This should be bounded architecture work, not an open-ended drawer redesign.

**Current state**
- `AppPrimitives.jsx` owns the compact row/edit UI primitives.
- `drawerMetadata.js` owns the current media metadata builders for edition, condition/grading/authentication, proof, related records, and loans.
- `DrawerMetadataList` can accept an ordered item array and sort by `displayPriority`.
- `LibraryView` uses the item-array path for media drawer metadata.
- Collectibles and Art detail drawers use the registry-backed path for shared optional rows such as condition/grading/authentication, proof, and related records.
- Media, Collectibles, and Art use shared object metadata record construction through `buildObjectDrawerMetadataRecords`.
- Media, Collectibles, and Art use shared object metadata editor mapping through `buildObjectDrawerMetadataEditorNodes`.
- Loan metadata uses the shared registry shape for label, priority, and compact readback, but the loan editor remains drawer-local in `LibraryView` because loan history, reminders, and focused loan detail state are not shared metadata concerns.
- Events was audited and left out of the registry path for now because its drawer sections are event workflows and primary details, not optional object metadata.
- Wishlist was audited and left out of the registry path for now because it does not expose the same detail-drawer optional metadata pattern.

**Scope**
- Define a declarative drawer metadata registry with stable fields such as `id`, `label`, `summary`, `emptyLabel`, `form`, `displayPriority`, `appliesTo(context)`, and `build(context)`.
- Move the current media drawer metadata builders behind the registry without changing user-visible behavior.
- Add type-aware applicability so metadata can be renamed or hidden by object/media type.
- Centralize form-to-editor mapping where doing so removes repeated drawer-specific render code.
- Migrate other applicable drawer surfaces to `DrawerMetadataList` only when they already have optional metadata sections that match the primitive.
- Keep optional metadata compact by default; helper copy belongs in edit/add state, not the default drawer readback.

**Candidate subtasks**
- Promote the current builder functions in `drawerMetadata.js` into registry entries. Completed for the current shared metadata set.
- Add builder-level tests for ordering, applicability, labels, summaries, and hidden states. Completed for the current registry behavior.
- Audit Art, Events, Collectibles, Wishlist, and other drawers for optional metadata sections that should use the shared primitive. Completed for the current drawer set.
- Migrate matching drawers one surface at a time with browser checks for drawer density. Completed for Media, Collectibles, and Art.
- Centralize shared object metadata record construction so matching drawers do not each assemble edition, condition/grading/authentication, proof, and related rows by hand. Completed for Media, Collectibles, and Art.
- Centralize form-to-editor mapping where it removes repeated drawer-specific render code. Completed for Media, Collectibles, and Art.
- Decide whether loans remain drawer-local state metadata or become a first-class registry item. Decision: keep the editor drawer-local while retaining the registry metadata shape.

**Out of scope**
- Do not redesign the full drawer shell.
- Do not add new metadata concepts solely because the registry exists.
- Do not force every drawer section into the metadata registry; primary object details should stay primary.
- Do not move platform/cairn-specific settings or admin surfaces into this Core drawer metadata system.

**Acceptance Criteria**
- Optional metadata rendering has one shared primitive path for ordering, compact readback, add/edit action placement, and empty state labels.
- Registry entries define applicability and display priority without each drawer hand-sorting sections.
- Media drawer behavior remains unchanged except for internal structure.
- Other migrated drawers preserve their existing data behavior while becoming visually consistent with the shared primitive.
- Tests cover registry ordering, type-aware labels, applicability, and at least one migrated non-media drawer if one is in scope.
- Events and Wishlist remain out of scope until they gain optional metadata sections that match the shared primitive.
- Loan editor behavior remains drawer-local unless another drawer gains the same loan workflow and makes centralization worthwhile.
- This item is complete because the matching optional metadata surfaces are registry-backed. Future drawer polish must be filed as specific new backlog items.

### Backlog Item: Collapsible Drawer Overview
**Type:** UI/UX refinement
**Tags:** `ui`, `ux`, `drawers`, `overview`, `density`, `library`
**Status:** Completed as a drawer density refinement. Closed; add a new surface-specific backlog item if another drawer needs prose compaction.

**Goal:** Keep long drawer overview text from pushing practical object details too far down the drawer by collapsing long overviews by default.

**Why this work exists**
- Some media/library overviews can be long enough to dominate the first visible drawer content.
- The overview is useful context, but it should not crowd out title details, ownership details, optional metadata, or edit actions.
- The behavior should be a reusable drawer text primitive instead of a one-off media drawer truncation.
- Media drawers now use the shared `DrawerOverview` primitive instead of the previous comic-only overview clamp.
- Long rendered overviews collapse to four lines by default and expose an accessible expand/collapse control only when the text overflows.

**Scope**
- Add a compact overview/read-more primitive for drawer overview text.
- Collapse long overview text by default to a small number of lines, likely 4 lines unless visual testing suggests 3 or 5 is better.
- Provide a simple expand/collapse action with accessible labels and keyboard behavior.
- Preserve full text in the expanded state without changing saved overview data.
- Apply first to media/library drawers, then reuse on other drawer surfaces only where long prose has the same density problem.

**Out of scope**
- Do not rewrite overview content or summarize it automatically.
- Do not hide short overviews behind an extra control.
- Do not add rich text, markdown, or provider-specific formatting as part of this task.
- Do not make the drawer header or primary details collapsible in this task.

**Acceptance Criteria**
- Long overviews display in a compact collapsed state by default.
- Users can expand and collapse the full overview in place.
- Short overviews render without unnecessary controls.
- The control is accessible by screen reader and keyboard.
- Drawer layout remains stable and does not push primary details below optional metadata without user action.
- Browser coverage verifies collapsed, expanded, and short-overview states for media drawers.

## Product-Level Feature Gaps

These are product-level capability gaps discovered from the current shape of the app. They are not immediate implementation commitments and should stay versionless until one is selected and moved into the roadmap as a numbered milestone.

### Backlog Item: Dashboard Review Rules and Drawer-First Resolution
**Type:** Product/UI maintenance track
**Tags:** `dashboard`, `review`, `collection-health`, `metadata`, `identifiers`, `ux`
**Status:** Completed across `3.11.0` and `3.12.1` through `3.12.14`. Closed as a backlog item; add a new specific backlog item if future real data exposes a review-rule false positive, missing drawer action, or repair flow gap.

**Goal:** Completed the Dashboard Review row/drawer resolution model so collection review work stays inside Dashboard Review, and common review rows guide users toward app-assisted repair before manual provider matching.

**Why this work exists**
- Dashboard Review has proven to be the useful surface for collection cleanup.
- A separate Review page/nav item duplicated Dashboard and Library review filters without adding enough value.
- The drawer model is the right resolution surface, but the rules and available drawer actions still need iteration by media type and source.
- Some missing-identifier rows may reflect provider enrichment gaps, weak imported titles, or source-specific repair needs rather than missing data the user should manually know.

**Completed state**
- `3.11.0` separated true identifier gaps from sparse metadata so digital/manual records are not pushed toward impossible identifiers.
- `3.12.1` removed the standalone Review page/nav item and made Dashboard Review rows open inline drawers.
- `3.12.2` through `3.12.14` added assisted resolution, identifier rule tuning, type-specific drawer actions, defer/dismiss, title cleanup hints, hidden decision readback, decision history, known identity, pending updates, save readiness, manual fallback guidance, sparse metadata lookup, and the standard tabbed Dashboard layout.
- The product rule is now proven: collection-health review work belongs in Dashboard Review rows and drawers unless a future workflow clearly cannot fit there.

**Completed intent**
- Treat Dashboard Review as the primary collection-health review surface.
- Resolve review findings from rows and drawers instead of adding new top-level pages.
- Prefer app-assisted lookup, enrichment, upload, title cleanup, and source repair before manual identifier entry.
- Keep manual fields available as fallback controls, not the main interaction.

**Closed scope**
- True identifier gaps were separated from sparse metadata review findings.
- Standalone Review page/nav behavior was removed.
- Dashboard Review rows open inline drawers for the exact row.
- Missing-cover rows support upload and fallback cover path repair.
- Missing-identifier rows support assisted lookup and candidate apply behavior.
- Sparse-metadata rows support assisted lookup while preserving manual fallback fields.
- Identifier rules were tuned for digital/manual/source-linked records.
- Drawer guidance is media-aware and treats manual entry as fallback.
- Defer, dismiss, restore, hidden decision readback, and decision history were added inside Dashboard Review.
- Known identity, pending updates, and save-readiness readback were added to drawers.
- Dashboard Review now uses the standard tabbed Dashboard layout.

**Future work rule**
- Do not reopen this broad task for general review polish.
- Do not reintroduce a standalone Review page/nav item unless a future workflow clearly cannot fit inside Dashboard Review rows/drawers.
- If more work is needed, add a new backlog item with the affected review category, observed false positive or missing action, intended repair path, and acceptance criteria.

**Completion criteria**
- Future review work starts by asking what the Dashboard row/drawer cannot solve before proposing a new page.
- Missing-identifier findings distinguish true identity absence from provider enrichment gaps.
- Drawer actions are specific to the media type and review reason.
- Users can resolve common review rows without needing to manually research provider IDs.
- Dismiss/defer, if added, is scoped to the row/drawer workflow and does not create a separate review destination.

### Backlog Item: Collection Health and Audit Dashboard
**Type:** Deferred milestone
**Tags:** `product`, `health`, `audit`, `metadata`, `maintenance`
**Status:** Partially served by Dashboard Review and the `3.11`/`3.12` review-rule work; full trend/audit workflow is not implemented.

**Goal:** Show collection maintenance health across libraries and workspaces.

**Intent**
- Make collection maintenance visible and actionable without turning the Dashboard into a giant error log.
- Separate "things need attention" from "the collection has measurable health gaps over time."

**Current state**
- Dashboard Review can surface counts and sample lists for missing covers, missing identifiers, sparse metadata, failed syncs, and Plex conflicts.
- Dashboard Review rows now have row-level clues, inline drawers, assisted repair, defer/dismiss, hidden decision readback, known identity, pending updates, and save-readiness controls.
- Provider health and recent activity exist as operational readback.
- There is no dedicated health/audit view with severity, source, trend, cross-library filtering, or longitudinal repair status.

**Scope**
- Surface missing identifiers, missing covers, duplicate candidates, stale syncs, failed imports, unlinked provider rows, and low-confidence metadata.
- Keep health findings explainable and actionable instead of presenting a vague score.
- Support workspace/library/type/provider filters.
- Include enough source context to explain why a finding exists and where to fix it.

**Candidate subtasks**
- Define health finding categories and severity rules.
- Reuse Dashboard Review findings where possible instead of creating a second review destination.
- Add trend/history readback only if the Dashboard Review snapshot is not enough to understand health over time.
- Add stale-sync and failed-import diagnostics that link back to sync job/activity evidence.
- Add a maintenance history/readback path so dismissed or resolved findings do not reappear without context.

**Acceptance Criteria**
- Users can identify the most important collection maintenance issues.
- Health findings can be filtered by library, media type, provider, and severity.
- Each finding links to a repair, review, or source record where available.

### Backlog Item: Import Workspace, Source Health, and Staged Review
**Type:** Product workflow and import reliability program
**Tags:** `imports`, `capture`, `review`, `integrations`, `sync`, `csv`, `health`, `provenance`
**Status:** Active program. Milestones `3.32.0` through `3.32.6` completed the shared shell, operational readback, durable staging, editable review, and selected Apply/recovery. Staged-review alignment, Delicious normalization, shared field promotion, compact proposal navigation, provider suggestions, supported-media CSV templates, and non-Plex cadence readback shipped through `3.33.11`. Manual Kavita and Metron source actions are promoted to `3.33.12`; automatic scheduling, event/collectible import contracts, and broader queue unification remain unscheduled here.

**Goal:** Replace the button-oriented Import page with a route-aware workspace that explains intake health and activity, keeps unresolved decisions in one review queue, supports automated connected sources, and stages file imports for safe row-level review before mutation.

**Product model and navigation**
- Use one shared, left-aligned Import page shell with route-aware tabs so navigating to review work never recenters the page or removes the path back to the other Import surfaces.
- Make `Overview` the default landing tab instead of selecting the first configured provider.
- Use these top-level areas:
  - `Overview` for aggregate intake health, recent activity, running work, failures, and review counts.
  - `Review Queue` for pending, processing, completed, and batch-level decisions. Preserve `Capture Inbox` as a source/filter label where useful instead of using it as the name for every kind of import review.
  - `Connected Sources` for operational readback and controls for automated collection sources and enrichment services.
  - `File Import` for preset and custom mapped file workflows.
- Preserve deep links, browser history, active-tab state, keyboard/focus behavior, mobile layout, and consistent fixed-header behavior across every area.

**Overview and import health**
- Show items awaiting review, jobs running, recent successful and failed activity, and bounded counts for created, matched, updated, unchanged, skipped, rejected, and conflicted rows.
- Begin with explainable states such as `Healthy`, `Attention needed`, `Stale`, `Paused`, and `Never run`; do not introduce one opaque health score until the underlying signals and user value are proven.
- Derive status from configured expectations such as connection/authentication validity, automation state, last success, failure streak, queue age, expected cadence, webhook receipt where applicable, and unresolved job failures.
- Show the reason, evidence time, and repair destination for every non-healthy state.
- Keep collection-quality findings in Dashboard Review/Collection Health; this workspace owns intake pipeline health and import decisions rather than becoming a second general metadata-cleanup dashboard.

**Review Queue**
- Present durable review work with sub-navigation for `Needs review`, `Processing`, `Completed`, and `Batches`, plus filters for source, media type, status, decision reason, workspace, and library where authorized.
- Bring browser capture, Blu-ray.com collection batches, scanner/OCR intake, file-import staging, and future provider conflicts into one navigable queue only when their provider-specific decisions remain explicit.
- Keep compact list/batch readback in the queue and use the standard drawer for detailed comparison, mapping, provenance, and apply decisions.
- Preserve independent row outcomes, failed-only retry, incremental batch apply, explicit Include/Skip decisions, and the existing rule that unapplied rows do not disappear when another row succeeds.
- Do not flatten Plex reconciliation conflicts, Dashboard Review findings, or merge/consolidation decisions into a generic row shape merely to place every review task on one page. Link to their owning workflow when their decision contract materially differs.

**Connected Sources**
- Treat this as an operational status and history surface, not a collection of primary `Import now` buttons.
- Group sources by role:
  - `Collection sources` such as Plex, BookOrbit, Kavita/CWA, inbound OPDS connections, and future collection services.
  - `Enrichment services` such as TMDB, Books, Comic Vine/Metron, games, valuation, OCR/vision, and future metadata providers.
  - Keep outbound catalogs or distribution endpoints separate from inbound OPDS collection connections so transport direction is clear.
- For each configured source, show connection/configuration state, automation status, last successful activity, last failure with a safe reason, next expected run, recent outcome counts, pending/failed job counts, and webhook status when the provider supports it.
- Provide secondary actions such as `View history`, `Configure`, `Sync now`, `Retry`, and `Pause`. Manual sync remains a bootstrap, recovery, or explicit refresh control rather than the purpose of the page.
- Reuse sanitized durable-job, activity, webhook, and provider-diagnostic evidence. Never expose credentials, private provider URLs, raw payloads, private network details, or filesystem paths.
- Keep provider-specific cadence, matching, writeback, and mutation semantics explicit even when the cards share visual structure.

**File Import**
- Replace separate button-only Calibre, generic CSV, and Delicious Library pages with one `New file import` workflow while retaining every supported parser and endpoint.
- Offer presets for CollectZ CSV, Calibre, Delicious Library, and future known formats, plus a custom mapped-file path.
- Maintain downloadable templates for supported library/media types and show the expected destination library before upload is committed.
- Detect file format, encoding, headers, likely field mappings, and row-level validation issues before any canonical mutation.
- Let users review and adjust column-to-field mapping, default values, media/library destination, identifier interpretation, and duplicate policy.

**Durable staging and preview**
- Use workspace/library-owned durable staging records rather than database-session temporary tables so review can safely span sessions, devices, retries, and worker restarts.
- Retain a bounded source upload reference, detected schema, mapping revision, normalized proposed rows, match candidates, reviewer decisions, and sanitized validation evidence according to an explicit retention policy.
- For each staged row, show source values, normalized proposed values, destination library/type, likely existing Work/Edition/Owned Copy, explainable confidence and match reasons, warnings, and the planned outcome: create, link, update, skip, or conflict.
- Support row selection, bulk include/exclude for safe rows, per-row editing before import, and re-evaluation after a mapping or row value changes.
- Preview exact field and relationship effects before commit; a numeric confidence value alone must never authorize mutation.
- Fingerprint the reviewed plan or otherwise detect stale targets so apply fails safely if relevant records or mappings changed after preview.

**Apply, history, and recovery**
- Commit only explicitly selected and currently valid rows, with workspace/library authorization, idempotency, and provider/import identity rules enforced in the backend.
- Preserve row-level outcomes so one invalid row does not erase successful work or make unresolved rows disappear.
- Provide batch history with actor, source/preset, target library, timing, outcome counts, mapping version, failure reasons, and safe links to affected records.
- Support retry of failed rows and intentional cancellation of uncommitted staging without pretending applied canonical changes were rolled back.
- Define staging/upload retention and deletion separately from canonical record deletion, immutable provenance, audit evidence, logs, and backups.

**Relationship to existing backlog and shipped work**
- `Imports and Sync Cadence Expansion` supplies type-specific CSV templates and non-Plex cadence controls to this workspace; when selected, those capabilities should be promoted as slices of this program rather than creating another import UI.
- `Durable Workspace-Aware Job and Provider Adapter Contract` owns shared job lifecycle, retry, cancellation, workspace ownership, and sanitized operator evidence.
- `Draft-First Async Scan Queue` owns scanner lookup execution and should surface its durable receipts and failures through Review Queue.
- `Native Blu-ray Collection Intake, Edition Review, and Upgrade Discovery` provides the proven batch, enrichment, row-review, incremental apply, and Work/Edition/Owned Copy behavior that Review Queue must preserve.
- `Collection Health and Audit Dashboard` remains responsible for collection maintenance quality after intake; this program reports the health of intake sources and jobs.
- `Plex True Sync Workflow` remains the provider-specific source of truth for Plex setup, webhook, reconciliation, readback, and writeback controls.

**Candidate delivery slices**
1. **Completed locally as `3.32.0`: shared shell and route correction.** The roadmap slice adds route-aware Import navigation, makes Overview the default, moves current Capture Inbox behavior into the same left-aligned shell as Review Queue, preserves deep links, and keeps every existing import capability reachable without backend behavior changes. Hosted certification remains pending an authorized push.
2. **Completed locally as `3.32.1`: Overview and source health readback.** The roadmap owns the completed scope and hosted-certification status; keep deeper Connected Sources consolidation and history in the remaining program below.
3. **Completed locally as `3.32.2`: Connected Sources consolidation.** The roadmap owns the completed role-aware status, history, and safe configuration-navigation scope; keep new schedulers and mutations outside this slice.
4. **Completed locally as `3.32.3`: File Import preset consolidation.** The roadmap owns the one-preset/one-action presentation over the existing generic CSV, Calibre, and Delicious parsers; durable staging and custom mapping remain outside this slice. Hosted certification remains pending an authorized push.
5. **Promoted to roadmap milestone `3.32.4`: Durable staged import foundation.** The roadmap owns its acceptance criteria and implementation status; this backlog retains only the remaining later slices below.
6. **Promoted to roadmap milestone `3.32.5`: Matching and editable staged review.** The roadmap owns explainable Work/Edition/Owned Copy candidates, confidence reasons, row selection/editing, mapping revision, target-library preview, and stale-plan detection; this backlog retains only the later slices below.
7. **Promoted to roadmap milestone `3.32.6`: Selected apply and recovery.** The roadmap owns idempotent selected-row commit, independent outcomes, failed-only retry, activity/history readback, and safe staging cancellation; this backlog retains only later slices below.
8. **Promoted to roadmap milestone `3.33.3`: Staged review workspace alignment.** The roadmap owns compact status metrics, bounded row navigation, responsive review presentation, and the standard detail drawer without changing import semantics.
9. **Promoted through roadmap milestones `3.33.4` and `3.33.7`: Delicious normalization, complete review, and shared field promotion.** The roadmap owns canonical item-type mapping, server-side row paging/search, visible source-to-normalized derivation evidence, and parity with the richer CollectZ CSV field contract.
10. **Promoted to roadmap milestone `3.33.5`: Tabbed import row review and explicit target intent.** The roadmap owns the standard `Proposed`, `Source`, and `All Fields` comparison tabs plus the reviewed `New record` versus `Merge with existing` choice; matching and Apply semantics remain unchanged.
11. **Promoted to roadmap milestone `3.33.8`: Compact proposal navigation and canonical editors.** The roadmap owns nested `Record`, `Metadata`, `Edition`, and `Identifiers` proposal tabs plus canonical media-type and format editing controls.
12. **Promoted to roadmap milestone `3.33.9`: Staged import enrichment suggestions.** The roadmap owns on-demand single-row provider preview, field-level provenance/confidence, and explicit acceptance into the unsaved proposal without automatic Include, target selection, Save, or Apply.
13. **Promoted to roadmap milestone `3.33.10`: Type-specific File Import templates.** The roadmap owns mixed-media, movies/TV, books/comics, audio, and game templates for the media families already supported by staged import.
14. **Promoted to roadmap milestone `3.33.12`: Manual Kavita and Metron sync controls.** The roadmap owns authorized `Sync now` actions that reuse the existing durable jobs and readback; CWA and automatic scheduling remain outside the slice.
15. **Automatic cadence and remaining domains:** define durable provider-specific scheduling plus event and non-media collectible import contracts before adding those capabilities.

**Open product decisions for promotion**
- Whether the user-facing label should remain `Review Queue` after usability testing or use a similarly action-oriented term; do not use `Recent Imports` for unresolved decisions.
- Which completed/history records remain visible by default and how long staged source files and row data are retained.
- Which import decisions ordinary members may apply versus library managers, workspace owners, or administrators.
- Whether custom mapping supports CSV only in the first staged slice or also accepts spreadsheet formats after bounded parser/security review.
- Which enrichment providers have enough durable activity evidence to show health rather than only `Configured`/`Not configured`.

**Out of scope**
- Removing existing import parsers or supported source options merely because they are infrequently used.
- Treating every metadata provider as a collection source or every OPDS endpoint as inbound ingestion.
- Inventing scheduled imports for providers that do not yet have a safe, workspace-owned cadence contract.
- Automatically committing low-confidence, ambiguous, stale, or identifier-conflicting rows.
- Replacing provider-specific conflict resolution, Dashboard Review, or Library Consolidation with one generic decision model.
- Claiming complete rollback of canonical imports when later edits, provider syncs, audit retention, or immutable observations make that untrue.

**Acceptance Criteria**
- Import opens on an Overview tab and every top-level area shares one stable, left-aligned, route-aware page shell with a visible path among Overview, Review Queue, Connected Sources, and File Import.
- Capture/Blu-ray batches and other supported intake decisions remain reachable through Review Queue without losing existing row/batch behavior or making pending rows disappear after partial apply.
- Connected Sources explains whether configured integrations are healthy, stale, paused, failing, or never run and links each state to safe evidence and an appropriate action.
- Plex, BookOrbit, OPDS-backed connections, and enrichment providers are presented according to their actual roles and automation capabilities rather than as equivalent import buttons.
- Generic CSV, Calibre, and Delicious Library remain supported through one preset-based File Import flow.
- A custom file can be staged, mapped, normalized, matched, edited, filtered, and previewed without changing canonical collection data.
- Apply affects only selected valid rows, preserves independent outcomes and provenance, detects stale plans, and supports failed-only recovery.
- API/UI/activity/history readback remains workspace/library scoped and does not disclose credentials, private provider endpoints, raw sensitive payloads, private network details, or filesystem paths.

### Backlog Item: Plex Playback Readiness and Streamability Assessment
**Type:** Deferred product and provider-integration milestone
**Tags:** `plex`, `media`, `playback`, `transcoding`, `bandwidth`, `client-profiles`, `analysis`
**Priority:** `P2`
**Status:** Active backlog; research direction is documented, but no playback-readiness contract or UI has been implemented.

**Goal:** Tell a user whether a specific movie or episode version is likely to Direct Play, Direct Stream, require audio or video transcoding, burn subtitles, exceed a network budget, or remain unknown for a named Plex playback target.

**Why this work exists**
- collectZ currently normalizes useful Plex variant fields such as container, video codec, audio codec, resolution, dimensions, channel count, and duration, but does not expose enough first-class file, stream, network, client, or server-capacity data to make a dependable playback decision.
- Movie variants currently retain more technical detail than the TV season summary, while the TV summary reduces episode evidence primarily to resolution and dimensions.
- Average bitrate alone is not a safe network requirement. Plex can use deep-analysis bandwidth requirements to account for bitrate spikes and otherwise applies a more conservative estimate.
- A file is not simply "streamable" or "not streamable." The result changes with the selected media version, audio and subtitle tracks, Plex app and device capabilities, display/audio chain, app settings, LAN/WAN location, bandwidth limit, and current server transcoding capability.

**Authoritative Plex behavior**
- Use Plex PMS `GET /video/:/transcode/universal/decision` as the authoritative preflight when a Plex-linked item and a credible target profile/scenario are available. The endpoint evaluates a requested item against a client profile plus settings such as bandwidth, resolution, stream selection, Direct Play, and Direct Stream.
- Treat the response as a decision for that exact request, not a permanent property of the file. Preserve overall, media, part, and stream decisions and Plex's reason/code text where returned.
- Do not describe the endpoint as automatic client detection. Plex documents `X-Plex-Client-Profile-Name` primarily for the built-in Generic profile and supports capability augmentation through `X-Plex-Client-Profile-Extra`; a friendly label such as "Apple TV" does not by itself supply the complete Plex app capability profile.
- Use `GET /status/sessions` as empirical evidence from real playback. It exposes the active player's identity/context and the actual media, part, and stream decisions, but it must not be presented as an API that enumerates every rule in the client's internal profile.

**Client-profile discovery and confidence model**
- Add a workspace-scoped `playback target` concept such as "Living Room Apple TV" with device, model, platform, platform/app version, LAN/WAN location, display capability, audio-output capability, and optional user-entered bandwidth constraints.
- Prefer targets learned from a real Plex session. Offer a calibration flow that asks the user to start playback on the intended client, observes the matching active session, and records sanitized device/app characteristics plus the actual Direct Play/Direct Stream/transcode outcome.
- Never persist a Plex access token, IP address, raw client identifier, raw session identifier, or media file path in the target, assessment result, activity text, logs, or browser payload. Store only the minimum normalized capability and provenance data needed for future comparisons.
- If Plex exposes enough request headers/capability augmentation data to reproduce the observed target, use it for later decision preflights. If it does not, retain the observation as evidence and mark future predictions as inferred; do not invent or scrape an undocumented built-in profile.
- Allow an explicitly user-defined Generic target with documented profile augmentations for preflight experimentation. Label it `configured heuristic`, not `observed device` or `Plex-authoritative client profile`.
- Record assessment provenance and confidence as one of: `plex_decision` for a complete decision request, `observed_session` for an actual playback result, `metadata_heuristic` for a local compatibility estimate, or `unknown` when required evidence is missing.
- Invalidate or age confidence when the Plex app/platform version, target settings, selected tracks, media analysis, server capabilities, or relevant network settings change.

**Normalized media evidence**
- Preserve every Plex `Media`, `Part`, and `Stream` row for movies and episodes instead of basing readiness on only the first media/part or a season-level maximum.
- Add first-class part evidence for file size, duration, container, overall/average bitrate, Plex deep-analysis bandwidth requirements when available, analysis timestamp/version, and Plex media/part identity.
- Add first-class video stream evidence for codec, profile, level, bitrate, dimensions, frame rate, scan type, bit depth, chroma subsampling, HDR format, Dolby Vision profile/level, and default/selected state where Plex supplies it.
- Add first-class audio stream evidence for codec, profile, bitrate, channel count/layout, sample rate, language, object-audio indicators where available, and default/selected state.
- Add first-class subtitle evidence for format/codec, language, forced/default/selected state, embedded versus external delivery, and whether the decision requires burn-in.
- Keep provider payloads available for diagnostics, but do not make `raw_json` the frontend/API contract for playback readiness.
- For TV, calculate readiness per episode media version. A season/show surface may summarize the worst or unknown cases only when it links back to the underlying episode evidence.

**Bandwidth assessment**
- Prefer the bandwidth reserved/reported by a Plex decision for the exact scenario.
- Otherwise prefer Plex deep-analysis required-bandwidth values appropriate to the relevant buffer window.
- If neither is available, estimate average bitrate as `file_size_bytes * 8 / duration_seconds` and apply Plex's documented conservative fallback of approximately twice average bitrate. Clearly label this result as estimated.
- Compare required bandwidth with a scenario budget. For remote playback, account for Plex's effective server upload allowance, any configured per-stream limit, the client's stated download limit, and concurrent-session reservation when reliable data exists. For LAN playback, allow an explicit measured or configured link budget rather than assuming Wi-Fi or Ethernet speed from the device name.
- Present separate results for compatibility and throughput: a compatible file can still be network-risky, and an incompatible file can be made playable by a capable transcoder.
- Initial UI language should be `comfortable`, `borderline`, `too large for this network budget`, or `unknown`, with the exact required/available estimates and source of each value visible. Any safety margin beyond Plex's documented behavior must be configurable and labeled as a collectZ policy rather than a Plex fact.

**Server transcoding capacity**
- Read Plex server capability indicators and configured transcoding/hardware-acceleration state where supported, but do not equate a capability flag with guaranteed capacity.
- Distinguish audio remux/transcode, video transcode, HDR tone mapping, and subtitle burn-in because their resource costs differ materially.
- Base stronger capacity predictions on observed Plex transcode-session speed and relevant concurrent load over time. A transcode speed above real time is necessary; retain a configurable safety reserve instead of promising success from a CPU model or RAM total.
- Treat CPU/GPU support, hardware-transcode availability, tone-mapping support, temporary-transcode storage, current load, and observed speed as primary evidence. RAM may be shown as supporting telemetry but must not be the principal pass/fail rule.
- When only compatibility is known, report `transcode required; server capacity unverified` rather than guessing that the stream will succeed.

**Product surface**
- Add a compact `Playback readiness` section to movie and episode drawers that starts with the selected source version and its normalized technical summary.
- Let the user choose a saved playback target/scenario and selected audio/subtitle tracks before evaluating.
- Show the predicted path (`Direct Play`, `Direct Stream`, `audio transcode`, `video transcode`, `subtitle burn-in`, `cannot play`, or `unknown`), the main reasons, required versus available bandwidth, server-capacity confidence, assessment provenance, and freshness.
- Support multiple media versions independently and explain when Plex would choose a different version for the scenario.
- Keep raw Plex decision payloads and profile augmentation syntax in admin diagnostics; ordinary users should see plain-language reasons and evidence.

**Phased delivery**
1. **Media inventory and bandwidth evidence:** normalize all media/part/stream data, preserve per-episode evidence, expose file size/bitrate/deep-analysis requirements, and deliver read-only bandwidth-risk summaries without claiming device compatibility.
2. **Observed Plex target and decision preflight:** add the sanitized target/calibration workflow, support one proven target class such as an observed Apple TV Plex session, call the universal decision endpoint with selected tracks and scenario constraints, and cache provenance-aware results.
3. **Capacity forecasting:** add live/observed transcoder evidence, concurrency and tone-mapping distinctions, history-based confidence, and capacity warnings after real-session telemetry proves the model.
4. **Non-Plex fallback:** optionally use `ffprobe` only for files collectZ is explicitly authorized to read, then apply a clearly labeled metadata heuristic. Never accept arbitrary request paths or shell fragments as probe input.

**Out of scope**
- Do not maintain a hand-written universal device compatibility matrix as the primary source of truth.
- Do not promise that all devices with the same retail name behave identically across Plex app versions, settings, operating-system versions, displays, receivers, or selected tracks.
- Do not trigger a real transcode merely to answer a library-list or drawer request.
- Do not automatically change Plex client quality, Direct Play, subtitle, server-transcoder, or network settings.
- Do not expose Plex tokens, private network details, client identifiers, session identifiers, or raw filesystem paths.
- Do not collapse playback readiness into one unexplained green/red score.

**Research anchors**
- [Plex PMS API: playback decision, profile augmentation, sessions, and server capabilities](https://developer.plex.tv/pms/)
- [Plex: Streaming Media — Direct Play and Direct Stream](https://support.plex.tv/articles/200250387-streaming-media-direct-play-and-direct-stream/)
- [Plex: Bandwidth and Transcoding Limits](https://support.plex.tv/articles/227715247-server-settings-bandwidth-and-transcoding-limits/)
- [Plex: Investigate Media Information and Formats](https://support.plex.tv/articles/201998867-investigate-media-information-and-formats/)
- [Plex: Using Hardware-Accelerated Streaming](https://support.plex.tv/articles/115002178853-using-hardware-accelerated-streaming/)
- [Plex: Why Is My Video Stream Buffering?](https://support.plex.tv/articles/201575036-why-is-my-video-stream-buffering/)
- [FFmpeg: ffprobe Documentation](https://ffmpeg.org/ffprobe.html)

**Acceptance Criteria**
- A movie or episode with multiple Plex versions and streams retains normalized evidence for every relevant media, part, audio, video, and subtitle stream.
- A user can create or learn a sanitized playback target and can tell whether its evidence is observed, Plex-decision-based, heuristic, stale, or unknown.
- For a Plex-linked item with a sufficiently described target, selected tracks, and network scenario, collectZ can request and explain Plex's Direct Play/Direct Stream/transcode decision without starting playback.
- The same file can produce different, correctly scoped results for different targets, locations, bandwidth budgets, and subtitle selections.
- Required network throughput is sourced from Plex decision/deep-analysis evidence when available and otherwise displays the documented conservative estimate with an `estimated` label.
- A required transcode is reported separately from whether the server has enough verified capacity to sustain it.
- Missing target, network, deep-analysis, or transcoder evidence produces an actionable `unknown`/`unverified` result rather than a false assurance.
- TV summaries are traceable to episode/version evidence and no longer discard the technical fields needed for readiness assessment.
- API, activity, logs, and browser payloads do not expose Plex tokens, private network details, raw client/session identifiers, or media filesystem paths.
- Unit/integration coverage exercises Direct Play, container-only Direct Stream, audio transcode, video transcode, subtitle burn-in, insufficient bandwidth, multiple versions, stale target evidence, and unknown server capacity; browser coverage verifies understandable provenance and reason readback.

### Backlog Item: Universal Search
**Type:** Deferred milestone
**Tags:** `product`, `search`, `navigation`, `identifiers`
**Status:** Active backlog; current search remains section-specific plus scanner/provider lookup flows.

**Goal:** Search across media, books, comics, games, art, collectibles, events, people, vendors, identifiers, and provider IDs.

**Intent**
- Let users find an object without remembering which library, provider, event, or workflow owns it.
- Make barcode/ISBN/UPC/provider-id lookups a normal navigation path, not only an import/capture path.

**Current state**
- Library search, provider lookup, scanner barcode/ISBN lookup, event search, and admin/search-like workflows exist separately.
- The first selected slice, `3.19.2 — Library Identifier Search`, promotes identifier-aware matching inside the existing Library search box before adding a global command/search surface.
- There is no app-wide command/search surface that returns typed destinations across collection objects and operational records.
- Existing catalog queries combine PostgreSQL full-text expressions, `ILIKE`, JSON extraction, and offset pagination. This remains adequate at current scale but should not be copied into every domain or treated as the final global-search read model.

**Scope**
- Include barcode, ISBN, UPC, provider identity, artist, vendor, event, and object-title lookups.
- Provide direct navigation to matched records.
- Keep search scoped to the user's accessible workspace and library permissions.
- Start with a PostgreSQL-owned search projection/read model containing normalized searchable text, typed identifiers, destination metadata, workspace/library scope, source-row revision, and deterministic ranking inputs.
- Use maintained/generated search documents with GIN full-text indexes and targeted trigram indexes where substring behavior is required; add indexes only with realistic query-plan/latency evidence.
- Prefer keyset pagination with stable rank/type/id tie-breakers for deep result sets; retain offset pagination only for bounded compatibility surfaces.
- Update the projection transactionally with canonical writes or through the durable outbox/job contract when asynchronous refresh is justified, with observable lag and rebuild behavior.

**Candidate subtasks**
- Define a shared search result shape with object type, title, subtitle, source, destination, and match reason.
- Add a backend global-search endpoint that fans out to existing scoped object queries.
- Compare fan-out against a unified PostgreSQL search projection using realistic mixed-domain fixtures; adopt the projection only when it improves interface consistency or measured query behavior.
- Add identifier-first matching for ISBN/UPC/provider IDs before title search.
- Add a compact command/search UI that can navigate directly to records.
- Later: include review queue findings, activity entries, people/places, and provider sync records.

**Acceptance Criteria**
- Users can find known records without knowing which section owns them.
- Identifier searches return direct object matches where possible.
- Search results clearly show object type and destination.
- Search remains permission-correct under direct SQL/runtime-role tests and cannot return another workspace's projection rows or stale destinations after archival/removal.
- Realistic large-library benchmarks record query plans, latency, and pagination stability before a separate search engine is considered.

**Out of scope**
- Do not introduce Elasticsearch, OpenSearch, or another separately operated search service until measured PostgreSQL limits and a concrete self-hosted operating model justify it.
- Do not make raw provider payloads or unvalidated JSON blobs the search contract.
- Do not use a search projection as the authoritative canonical record or authorization source.

### Backlog Item: Draft-First Async Scan Queue
**Type:** Deferred milestone
**Tags:** `product`, `scanner`, `barcode`, `capture`, `imports`, `queue`, `enrichment`, `metadata-quality`
**Priority:** `P2` under `Durable Workspace-Aware Job and Provider Adapter Contract`
**Status:** Active backlog; scanner lookup, Capture Inbox review rows, and direct barcode import APIs exist, but there is no durable async scan queue and scanner import can still create/update canonical media directly.

**Goal:** Build a draft-first, backend-owned scan queue that lets users continue scanning while barcode/ISBN/provider lookups run, without reducing match quality compared with the individual add/capture workflows.

**Intent**
- Treat every scan as a persisted reviewable draft/capture first, including web scanner, mobile browser, and future scanner clients.
- Use the higher-quality individual add/capture workflows as the model for shared matching and enrichment.
- Avoid standardizing on the current import queue behavior when it produces fewer or poorer matches than individual add surfaces.
- Keep model-specific lookup behavior visible instead of flattening books, movies/TV, music, games, comics, and other item types into one generic resolver.
- Make provider failures, ambiguous matches, duplicate candidates, no-match outcomes, and partial enrichment observable and recoverable.

**Current state**
- Capture Inbox stores reviewable `capture_items` with barcode/photo/OCR/manual-note fields, `review_decision` JSON, source context, review reasons, and explicit import/link actions.
- `POST /api/media/lookup/barcode` provides a backend-owned scanner lookup path with catalog matches, provider candidates, ISBN-direct Books lookup, and type-aware enrichment.
- `POST /api/media/import-barcode` can still create or update canonical media directly from a selected scanner match.
- Capture Inbox batch scan exists, but lookup work is still synchronous request/response behavior rather than a durable worker-backed scan queue.
- Import queue behavior has produced poorer matching in real use than individual add surfaces, so the shared backend should be validated against those better workflows before replacing them.

**Scope**
- Add a durable scan queue/draft model with explicit states such as `queued`, `looking_up`, `needs_review`, `no_match`, `failed`, `retrying`, `cancelled`, `linked`, and `imported`.
- Route scanner submissions into draft/queue rows before canonical media creation.
- Reuse the best individual add/capture lookup and enrichment paths as the shared backend contract.
- Preserve type-specific provider handling: ISBN-aware Books lookup, title/provider enrichment for movies/TV/music/games/comics, and explicit fallback behavior.
- Persist sanitized lookup attempts, provider status, candidate lists, confidence/readback, selected candidate, import/link result, and activity evidence.
- Support continued scanning while lookups run, plus retry and failure recovery from the queue.

**Candidate subtasks**
- Compare current import queue matching against individual add/edit/capture lookup behavior and document the better backend paths to reuse.
- Define scan draft and queue API contracts, including status, candidate, provider-attempt, and error shapes.
- Add a worker or background processor for provider lookups with bounded retries and cancellation.
- Move scanner direct-import clients toward draft creation plus explicit review/import.
- Add candidate confidence/readback fields such as match reason, identifier basis, provider, model type, and ambiguity flags.
- Add queue and activity filters for barcode, model, provider, status, date, action, and capture/job id.
- Add browser/mobile regression coverage for manual barcode entry, camera capture fallback, batch scan, duplicate replay, no-match, ambiguous-match, provider-error, and exact ISBN flows.

**Out of scope**
- Do not remove individual add surfaces until the shared backend proves equal or better matching quality.
- Do not use the current import queue as the matching-quality baseline if it performs worse than individual add workflows.
- Do not build a native companion app before the web/mobile browser path is proven.
- Do not expose provider secrets to scanner/browser clients.
- Do not auto-import ambiguous UPC/provider matches without explicit user review.

**Acceptance Criteria**
- Every scan creates or updates a persisted draft/queue row before any canonical media mutation.
- Users can continue scanning while lookup/enrichment work runs.
- The shared queue backend matches or exceeds the match quality of the best existing individual add/capture workflows for representative books, movies/TV, music, games, comics, and no-match cases.
- Queue states, provider attempts, retries, failures, duplicate handling, and selected candidates are visible through API and GUI.
- Canonical import/link/update requires an explicit review action unless a narrowly defined safe exact-match rule is documented and tested.
- Activity records are searchable, sanitized, and tied back to the scan draft/job.

### Backlog Item: Native Blu-ray Collection Intake, Edition Review, and Upgrade Discovery
**Type:** Product/import architecture milestone candidate
**Tags:** `imports`, `capture`, `browser-extension`, `blu-ray`, `movies`, `editions`, `review`, `pricing`, `ratings`, `notifications`, `plex`, `provenance`
**Priority:** `P2` under the active `Work, Edition, Owned Copy, and External Observation Model` program.
**Status:** The reviewed single-title, authenticated traversal, exact-product enrichment, resilient review/apply, identifier promotion, Edition metadata/price evidence, and collection-status mapping work moved through roadmap milestones `3.31.0`–`3.31.10`. Upgrade discovery, notifications, normalized price history, Plex watched-state propagation, and broader provider adoption stay here unscheduled.

**Goal:** Make Blu-ray.com intake a native CollectZ review-and-upsert workflow, using the browser extension only where an authenticated browser session is required, while preserving edition identity, useful source metadata, user control over conflicts, and reliable downstream Plex watched-state synchronization.

**Why this work exists**
- The first browser-extension capture successfully created a `manual_note` Capture Inbox row, and CollectZ can now convert that title-only capture after the user selects a supported library type.
- A title-only capture does not provide enough information for a high-quality edition import, and the current Capture Inbox row is too terse to explain every proposed update.
- Blu-ray.com public title pages expose useful release, technical, pricing, rating, and edition information; authenticated collection pages can additionally expose the user's owned, wishlist, ordered, loaned, trade/sell, rented, and watched state.
- CollectZ should own matching, review, conflict handling, canonical/edition upserts, history, and persistence. The browser companion should capture authenticated page evidence, not become a second implementation of CollectZ's import rules.
- The long-term product direction is native CollectZ intake. Retain the extension as a narrow authenticated-session bridge until CollectZ can safely obtain equivalent data without storing third-party credentials.

**Evidence gathered during discovery**
- The supplied complete-collection page represented `198` movies but rendered `40` entries on the first page across a five-page collection, proving that a complete sync must traverse pagination rather than parse only the initially captured HTML.
- The collection list exposes useful canonical movie-level identity and status context, while linked product/category/detail pages provide the stronger release/product identifiers needed to distinguish physical editions.
- A tested Blu-ray.com detail capture for the Dune 4K release proved that the extension can submit structured title, release, technical, source, and nested pricing evidence, including `pricing.used.amount`, for CollectZ-side mapping.
- The current CollectZ schema and mapping service already have a Blu-ray.com edition-source identity path and used-valuation mapping foundation; this backlog expands it into a complete reviewed collection workflow rather than replacing it.

**Settled product and architecture decisions**
- Keep a review step initially; do not silently import an authenticated Blu-ray.com collection.
- Use a hybrid architecture:
  - CollectZ owns normalization, matching, review, decisions, imports, retries, activity, and source history.
  - The extension reads pages available in the user's existing authenticated Blu-ray.com browser session and submits structured capture evidence.
  - CollectZ may fetch public title/detail pages natively when no authenticated browser context is required.
- Keep private Blu-ray.com synchronization read-only. Do not write collection state back to Blu-ray.com.
- Do not store Blu-ray.com credentials in CollectZ for the initial implementation. Direct credential retention could theoretically enable native sync, but browser-session capture avoids credential/cookie custody and is the preferred first boundary.
- Authenticate the extension to CollectZ with a revocable capture-specific, least-privilege credential/channel rather than the user's reusable password. Finalize its exact PAT/session contract in the first implementation slice.
- Begin with manual collection sync only. Do not schedule or background-drive authenticated collection traversal initially.
- A durable extension outbox is not required for the first slice because the Capture Inbox already provides server-side durable receipt. Revisit a client-side outbox only if offline capture, browser shutdown, intermittent delivery, or resumable upload evidence proves it necessary.
- Treat CollectZ as one shared library per installation for this workflow. Do not ask users to select among multiple library destinations. Multiple users and role-aware access may remain.
- Keep the browser extension alongside the CollectZ integration contract and tests when practical, but keep provider extraction isolated from canonical persistence so a native handler can replace it later.

**Capture and authenticated collection traversal**
- Support single-title captures and complete authenticated collection-list captures.
- A collection capture creates one batch/session row in the Capture Inbox rather than one noisy row per title.
- The batch row opens a drawer that lists the captured titles and their review state.
- For complete collection capture, traverse all available pages/categories sequentially rather than assuming the current HTML page contains the full collection.
- Use bounded, human-like randomized delays between page requests/clicks, rate-limit-aware backoff, and conservative concurrency.
- Pause rather than evade when authentication expires or Blu-ray.com returns CAPTCHA, `403`, or `429`; require the user to resolve the condition and explicitly resume.
- Persist traversal progress sufficiently to resume a paused manual batch without duplicating already captured rows.
- Read collection statuses when the page exposes them; do not infer a status that is absent from the source.
- Exact edition matches may skip redundant detail retrieval and expose an optional Refresh action.

**Review workflow and drawer information architecture**
- The Capture Inbox remains the intake ledger, but detailed decisions move into the standard CollectZ slide-over drawer so the Inbox itself stays compact.
- A collection session appears as one batch row. Selecting Review opens a tabbed title review and defaults to items with conflicts or decisions required.
- Provide a control to switch from the conflict/review subset to the full captured set.
- Forward/back arrow buttons automatically traverse the currently selected set.
- Stage decisions without mutating canonical records, then provide one Apply batch action.
- Apply accepted items in independent transactions: successful items remain committed, while failed items remain in the batch with a plain-language failure reason and Retry action.
- Remove a fully successful batch from the active Inbox and retain it in import history/audit readback.
- Use the normal title drawer structure as the basis for review and later title editing:
  - `Overview`: title, owned formats, current prices/valuation, cast/author/artist, and loan state.
  - `Editions`: editions owned and the proposed edition addition/update.
  - `Technical`: runtime, dates, HDR, video/audio tracks, subtitles, discs, and comparable release details.
  - `Source`: capture source per owned edition, provider IDs such as IMDb/TMDB/Discogs where present, observations, and change history.
  - `Provenance`: signatures, images, proofs, condition, grading, acquisition evidence, and related collectible facts.
- Keep the default review concise. Surface conflict/new-detail indicators and place the full editable field set behind the appropriate tabs/More details path.
- All captured fields should ultimately be user-editable, but the initial UI must avoid presenting every field as one overwhelming form. A future data-table library view may complement, but does not replace, the drawer review.

**Matching, editions, and field decisions**
- Match to the canonical CollectZ movie first, then match the specific physical/digital edition using the strongest available identifiers and release attributes.
- When the canonical title exists but the edition is new, default to `Add as an edition` and merge the edition's formats into the title's owned-format readback; let the reviewer choose a different disposition.
- When the edition is identical, update that edition rather than creating a duplicate.
- Preserve and upsert against the same canonical title when an owned digital or other-format edition already exists.
- For an empty CollectZ field with a captured value, accept the proposed value by default.
- For a populated field that conflicts with a captured value, preserve the existing value by default and flag it for review.
- Provide `Accept all non-conflicting` behavior plus field-level accept/revert choices for conflicts.
- Record accepted and rejected decisions sufficiently to explain the resulting record and avoid repeatedly proposing the same rejected observation without new source evidence.
- Apply imports to the one installation library; do not expose legacy multiple-library destination selection in this workflow.

**Blu-ray.com status mapping**
- `Owned`: add or update the owned edition and canonical owned formats.
- `Wishlist` / `Want to buy`: create or update the native CollectZ Wishlist intent while reusing the canonical title and existing editions.
- `Ordered`: create a pending-acquisition state attached to the canonical title and intended edition; continue to respect existing digital/other editions.
- `Loaned`: flag for review and ask the user how to map borrower/loan detail rather than guessing.
- `For trade` / `Want to sell`: flag for review and ask the user how to proceed.
- `Rented`: do not import.
- `Watched`: mark the canonical CollectZ movie watched.
- A missing or negative watched flag from Blu-ray.com must not clear an existing CollectZ or Plex watched state.

**Plex watched-state propagation and retry behavior**
- When Blu-ray.com newly marks a canonical movie watched, update CollectZ even if Plex is unavailable.
- If the title is linked to Plex and the administrator has enabled Plex watched-state writeback, automatically mark it watched in Plex; do not require a second review checkbox or manual title action.
- Keep Plex writeback opt-in at the integration/admin level. Enabling it authorizes automatic positive watched-state propagation from an applied Blu-ray.com import.
- Make propagation idempotent and loop-safe using canonical title, target watched state, source observation/change, destination, and timestamps or equivalent durable identity.
- Queue failed Plex writebacks durably and retry automatically with increasing delays.
- A Plex failure must not roll back or fail the Blu-ray.com/CollectZ import.
- On repeated/permanent failure, retain a retryable job and notify the admin/owner with the reason.
- Show the failure primarily in the global notification inbox with Retry and Dismiss actions, and show a quiet `Plex sync pending` or `Plex sync failed` status with Retry in the affected title's Overview or Source area.
- Do not add persistent warning badges to every library card. Remove/resolve the title status and notification automatically after successful retry.

**Provider data mapping and history**
- Map every reliable Blu-ray.com field that has an appropriate current CollectZ destination, including canonical title data, edition/release identifiers, formats, UPC where available, release dates, studios/distributors, regions, packaging/edition labels, runtime, video/HDR, audio, subtitles, disc/feature information, covers/images, credits, and source URLs.
- Store Blu-ray.com identifiers and URLs as source/provider identity on the applicable canonical title or edition; do not flatten edition IDs onto the canonical record when they identify a specific release.
- Parse Blu-ray.com's `pricing.used.amount` value and store it as a Blu-ray.com used-price observation rather than an unqualified canonical value.
- Model pricing as related observations linked to the canonical CollectZ ID and edition where known. Include source/seller, condition (`new`/`used`), amount, currency, shipping when available, availability, URL, observation time, and capture method.
- Record a new price-history observation only when the relevant observed value changes. Preserve enough timestamp/source evidence to explain current and historical new/used values.
- Show current new/used values in Overview with visible source tags. Prefer showing every current source initially; revisit a `best`-price summary only if the UI becomes too noisy.
- Allow later Amazon and eBay handlers to append source-specific observations without replacing Blu-ray.com history.
- Store external review scores as source-specific observations with source and timestamp. Keep the user's CollectZ rating visually and semantically primary.
- Use a normalized related history/observation model rather than one long formatted text/JSON field for prices, ratings, or field changes. Raw source payload snapshots may be retained separately for audit/debugging with size, privacy, and retention limits.

**Global notifications and upgrade discovery**
- Add a global bell notification inbox with per-user read/dismiss state.
- Include brief operational events such as capture added, import/sync completed, failures needing attention, and metadata-review needs. Do not include routine price changes by default.
- Administrators may view notifications across users; ordinary users see their own notifications.
- Route collection-upgrade notifications to the admin/owner only.
- Add a native, public RSS monitor for `https://www.blu-ray.com/rss/reviewfeed.xml`; it does not require the authenticated extension session.
- Compare reviewed releases with owned canonical titles/editions and notify about plausible upgrades:
  - higher format/transfer quality, such as SD/DVD or HD/Blu-ray to 4K/UHD;
  - same-format collector upgrades such as Criterion/restoration, SteelBook, improved transfer/audio, packaging, or meaningful extras.
- Let an administrator configure which upgrade classes matter for the installation.
- Default an upgrade/review conflict toward adding a distinct edition or asking the user how to proceed rather than silently replacing an owned edition.
- Keep price tracking separate from upgrade discovery. A self-hosted price tracker may later augment the price-observation model, but is not required for the first Blu-ray intake slice.

**Provider sequence and future handlers**
- Stabilize the Blu-ray.com single-title and collection import before adding another provider.
- Goodreads is the preferred next handler after Blu-ray.com reaches reliable mapped-field and edition-upsert parity.
- Amazon and eBay are expected future capture/price sources.
- An IMDb handler remains undecided and requires a value/terms discussion before selection.
- A Discogs handler remains undecided until its concrete value beyond existing music/provider identity is established.

**Security, privacy, and operating constraints**
- Never send Blu-ray.com credentials or session cookies to CollectZ. Submit only the minimum extracted collection/detail evidence needed for review.
- Sanitize captured HTML/source payloads, errors, activity, and retry evidence; do not retain unrelated account or page data.
- Respect authenticated-user intent, provider rate limits, and manual pause/resume boundaries. Do not attempt CAPTCHA bypass or stealth automation.
- Scope batches, decisions, notifications, and imported records to authorized CollectZ users/roles even though the installation uses one shared library.
- Keep source evidence sufficient for provenance and troubleshooting without treating scraped raw HTML as the canonical data model.

**Candidate implementation slices**
- Shipped in `3.31.0`: reviewed single-title Work/Edition/Owned Copy creation, exact-product upsert, immutable normalized Edition Source Observation, compatibility projection, and pre-apply outcome review.
- Selected for `3.31.1`: batch/session and normalized collection-item contracts, authenticated paginated traversal, duplicate-safe delivery, conflict-first batch review, staged Include/Skip decisions, and independent owned-item apply.
1. Completed through `3.31.6`: exact-product detail enrichment, identity validation, visible edition/identifier/technical/provenance review, numeric collection pagination, explicit reviewer Include before apply, challenge-aware adaptive retry, failed-only recovery, deterministic format fallback, alarm-backed traversal recovery, honest partial-completion reporting, safe incremental apply that retains unapplied review rows, and reviewed identifier promotion at Work/Edition scope.
2. Shipped in `3.31.7`–`3.31.9`: reliable native Edition facts, source-specific rating and asking-price evidence, post-Apply readback, and automatic configured valuation refresh.
3. Shipped in `3.31.10`: exact-Edition Wishlist/Ordered intent, positive Work watched state, Owned-only inventory projection, review flags for Loaned/trade/sell, and Rented exclusion.
4. Add normalized price/rating/source history and current per-source Overview readback.
5. Add the per-user global notification inbox plus admin/owner aggregate visibility and title-local sync warnings.
6. Add automatic positive watched-state propagation to Plex with durable retry, idempotency, activity evidence, notification failure handling, and title-local status.
7. Add the public Blu-ray review RSS monitor and administrator-configured collector/quality upgrade matching.
8. Evaluate retiring more extension behavior into native CollectZ only after authenticated-session requirements and provider constraints are proven.

**Out of scope for the initial milestone**
- Writing any state back to Blu-ray.com.
- Storing Blu-ray.com usernames, passwords, session cookies, or browser storage in CollectZ.
- Scheduled/background authenticated collection crawling.
- Treating absent provider state as an instruction to delete, unown, unwatch, or overwrite user-entered data.
- Automatic import of unresolved canonical/edition conflicts.
- Routine price-change bell notifications, automated purchasing, or a full self-hosted price-tracker deployment.
- Simultaneous Goodreads, IMDb, Discogs, Amazon, or eBay handler implementation.
- Removing the Capture Inbox ledger before batch review/history has a proven replacement.
- Building a separate browser-specific product for every browser in the first slice; keep extraction WebExtension-compatible where practical and validate additional browsers later.

**Acceptance Criteria**
- A manual authenticated Blu-ray.com collection capture produces one durable Capture Inbox batch row, traverses all collection pages safely, and can pause/resume without duplicate title rows.
- The batch drawer defaults to conflicts/review-required titles, can show the full batch, supports arrow traversal, and exposes the agreed Overview, Editions, Technical, Source, and Provenance tabs.
- Users can accept all non-conflicting proposals, decide individual conflicts, and Apply batch; successes commit independently and only failed items remain retryable with reasons.
- Exact canonical and edition matches update rather than duplicate; new editions default to edition creation and merge owned formats while preserving the user's ability to choose otherwise.
- Owned, Wishlist, Ordered, Loaned, trade/sell, Rented, and Watched source states follow the settled mapping and review rules.
- Every reliable Blu-ray.com value with an appropriate CollectZ field is mapped at the correct canonical or edition scope, including used-price observations and source-specific ratings.
- Current per-source new/used pricing is visible in Overview, while normalized history records only actual changes.
- Applying a positive Blu-ray.com watched state updates CollectZ and automatically queues Plex writeback when enabled; Plex failure never rolls back the import and remains durably retryable with notification and title-local readback.
- The global bell provides per-user state, admin aggregate visibility, operational outcomes, and admin/owner-only upgrade alerts without routine price-change noise.
- Public review-feed monitoring can identify configurable format and collector-edition upgrades for owned titles without using private Blu-ray.com credentials.
- Tests cover payload normalization, mapping, canonical/edition matching, conflict defaults, status handling, pagination/resume, batch transaction boundaries, price-change deduplication, watched-state idempotency/loop prevention, Plex retry recovery, notification permissions, and upgrade matching.

### Backlog Item: Nod-Assisted Pricing Comparables and Metadata Enrichment
**Type:** Discussion and product experiment
**Tags:** `ai`, `agents`, `nod`, `valuation`, `ebay`, `enrichment`, `editions`, `provenance`
**Status:** Unscheduled; evaluate Nod against a simpler structured model call before selecting an implementation or promoting a numbered milestone.

**Goal:** Improve pricing evidence and metadata quality through intelligent, explainable matching that preserves CollectZ ownership, identity, and review rules.

**Why this work exists**
- The current eBay valuation path in `backend/services/valuations.js` summarizes returned listing prices without first establishing that each listing is a comparable edition, format, bundle, or condition.
- Enrichment can require investigating missing identifiers, resolving conflicting provider metadata, and distinguishing a Work from an Edition or Owned Copy.
- [Nod](https://github.com/n8n-io/nod) is a candidate agent runtime with tools, saved tasks, browser capabilities, and model connections. Its suitability, integration boundaries, license/dependency obligations, and operational cost must be evaluated rather than assumed.

**Proposed first experiment**
- Use representative eBay result fixtures and human-reviewed expected matches to compare existing behavior, a structured model call, and Nod-assisted selection.
- Return included, excluded, and uncertain candidates with evidence references and reasons; exercise wrong formats, releases, bundles, empty cases, incomplete copies, condition differences, and insufficient evidence.
- Keep arithmetic, currency and shipping handling, and price-range calculation in deterministic application code after comparable selection.
- Distinguish asking-price observations from confirmed sales; agent reasoning must not invent sale evidence or compensate for unavailable provider data.
- Measure matching precision, false inclusions, abstentions, latency, and model cost against predeclared acceptance thresholds before recommending adoption.

**Intended scope after evaluation**
- Prefer a replaceable external adapter using narrow authenticated API/MCP tools over coupling CollectZ to Nod internals; validate private-network connectivity and supported unattended execution before committing to that architecture.
- Submit structured proposals through CollectZ with target identity, evidence, explanation, uncertainty, model/version, and review status; retain accepted and rejected decisions and define when new evidence may reopen review.
- Reuse the Work/Edition/Owned Copy contract, immutable source observations, and durable workspace-aware job mechanics rather than introducing competing identity or queue models.
- Start with reviewed pricing proposals; consider missing-identifier investigation, conflicting metadata resolution, and edition matching only after the first workflow demonstrates value.
- Enforce workspace/library authorization, field locks, validation, and idempotent apply inside CollectZ. Scope agent retrieval, memory, credentials, and task history so they cannot mix workspace data.
- Bound retries, execution time, provider traffic, and model spending; redact credentials and treat retrieved listing/document content as untrusted input.

**Out of scope**
- Automatic canonical metadata or valuation replacement in the first experiment.
- Broad agent database access, a required AI dependency for ordinary CollectZ operation, or an immediate fork/embedding of Nod.
- TekDocs relationship discovery implementation; it is a related opportunity for that project's own backlog.

**Acceptance Criteria**
- A reproducible reviewed evaluation demonstrates whether Nod adds value over both existing matching and a simpler model call; a no-adoption result is valid.
- Proposals explain exclusions and uncertainty with inspectable evidence and preserve exact edition/copy context where available.
- A later pilot, if selected, provides authorized review/apply, replay safety, audit history, workspace isolation, and visible cost/failure behavior without overwriting locked fields.
- Runtime selection, provider-data limitations, deployment requirements, evaluation results, and follow-up scope are documented before promotion.

### Backlog Item: CollectZ MCP Server and Reviewed Agent Tools
**Type:** Platform capability and external-agent integration
**Tags:** `mcp`, `agents`, `api`, `openapi`, `automation`, `auth`, `workspaces`, `review`, `audit`
**Status:** The read-only foundation shipped in `3.33.0`, and provider-observation review planning moved to roadmap milestone `3.33.1`; durable proposal submission, reviewed mutation, and operational automation remain unscheduled here.

**Goal:** Let approved MCP clients such as Claude, ChatGPT, n8n, and local agent tools inspect CollectZ safely and submit reviewable, idempotent changes without direct database access or cross-workspace leakage.

**Remaining delivery order**
1. **Durable proposal submission:** after the `3.33.1` read-only provider-observation planning seam is proven, let clients submit bounded metadata, identity, Edition, valuation, or import proposals with evidence, explanation, uncertainty, and expected revisions; proposals must not mutate canonical records.
2. **Reviewed mutation tools:** expose explicit Apply operations only where CollectZ already owns validation, authorization, optimistic concurrency, idempotency, independent outcomes, safe retry, audit history, and human review.
3. **Operational automation:** add narrowly scoped durable-job controls only after read/proposal/Apply boundaries are proven; keep schedules, provider credentials, and cost-bearing execution governed by CollectZ.

**Protocol and deployment direction**
- Support authenticated remote HTTP transport for hosted/self-hosted clients and an optional STDIO entry point for local use, with one shared tool contract and authorization layer.
- Derive tools from maintained application services and OpenAPI contracts instead of duplicating business rules inside an MCP-only implementation.
- Publish server version, protocol capabilities, tool schemas, compatibility expectations, and actionable safe errors; do not expose internal SQL, filesystem paths, private network details, credentials, raw provider payloads, or stack traces.
- Keep MCP optional. Ordinary CollectZ operation, imports, provider syncs, and review workflows must continue without an agent or model dependency.

**Authorization and safety requirements**
- Authenticate remote clients with revocable service-account or personal credentials carrying explicit MCP/tool scopes; never reuse browser cookies as unattended agent credentials.
- Resolve workspace and library scope server-side for every call, enforce existing RLS and field locks, and deny ambiguous, sibling, unscoped, or unsupported targets.
- Separate read, propose, Apply, and operations permissions so a discovery client cannot mutate data and an Apply-capable client cannot administer credentials or platform state.
- Require expected revisions and idempotency keys for mutations, retain bounded per-tool audit evidence, rate-limit calls, and redact credentials and sensitive provider content from responses and logs.
- Treat tool arguments, retrieved provider content, and model-authored explanations as untrusted input. Numeric confidence alone must never authorize mutation.

**Boundary for remaining work**
- Do not expose generic SQL, arbitrary HTTP fetching, filesystem access, credential management, user/session administration, unrestricted batch mutation, automatic merge, or autonomous metadata replacement.
- Do not add a second identity, proposal, queue, or job model solely for MCP; reuse CollectZ-owned Work/Edition/Owned Copy, provenance, staged review, and durable job contracts.

**Acceptance Criteria**
- Proposal tools, when promoted, create reviewable evidence without canonical mutation. Apply tools, when promoted separately, prove human authorization, revision checks, idempotent replay, independent row outcomes, failed-only retry, and durable audit readback.
- OpenAPI/service behavior, MCP schemas, authorization inventory, security documentation, metrics, release evidence, and client examples remain synchronized before each promoted slice closes.
- Threat modeling covers prompt/tool injection, confused-deputy scope changes, credential theft, excessive data extraction, replay, denial of service, malicious provider content, and unsafe mutation before remote write tools are enabled.

### Backlog Item: Saved Views and Smart Collections
**Type:** Deferred milestone
**Tags:** `product`, `saved-views`, `smart-collections`, `filters`
**Status:** Active backlog; no durable saved-view model exists yet.

**Goal:** Let users save reusable filtered views across collection data.

**Intent**
- Turn repeated filters into named, reusable views without requiring users to rebuild them every time.
- Start as saved filters before adding rule automation or collection-like ownership semantics.

**Current state**
- Many library screens have filters and sort state.
- Dashboard and provider surfaces expose some fixed views.
- The first selected slice, `3.19.3 — Local Saved Library Views`, added browser-local Library saved views to prove the filter snapshot shape.
- The second selected slice, `3.19.4 — Durable Library Saved Views`, adds private, user-owned backend persistence for Library saved views while keeping local storage as a fallback.
- The third selected slice, `3.19.5 — Saved Views Navigation`, adds a Library navigation entry point for private durable saved views.
- Users cannot share workspace-scoped smart views or define automated smart-collection rules yet.

**Scope**
- Support views such as unread Kavita comics, signed art, missing ISBNs, event-purchased items, recent imports, watched but unowned media, and needs-review items.
- Keep saved views as user/workspace-scoped filters before introducing heavier rule automation.

**Candidate subtasks**
- Define saved view storage: owner, workspace/library scope, object type, filters, sort, display mode, and visibility. Completed for private Library saved views in `3.19.4`.
- Add create/update/delete/list endpoints for saved views. Completed for private Library saved views in `3.19.4`.
- Add UI affordances to save the current library filter state. Completed for Library saved views across `3.19.3` and `3.19.4`.
- Add a "Saved Views" entry point in the library/dashboard navigation. Completed for private Library saved views in `3.19.5`.
- Later: support smart collection badges, shared workspace views, and review/health-driven views.

**Acceptance Criteria**
- Users can save, name, open, and update reusable filtered views.
- Saved views preserve the relevant filters and sort choices.
- Views remain permission-aware across workspaces and libraries.

### Backlog Item: People and Places Model
**Type:** Deferred milestone
**Tags:** `product`, `people`, `places`, `identity`, `events`
**Status:** Partially implemented for Art artist records and event-local attendees; broader scoped identity model remains backlog.

**Goal:** Introduce reusable scoped identities for creators, vendors, venues, friends, publishers, stores, and event-related people.

**Intent**
- Reduce repeated free-text names where reuse has real value, while keeping lightweight one-off entry intact.
- Keep identity scoped to a workspace unless a later milestone explicitly defines a broader boundary.

**Current state**
- Reusable Artist records for Art shipped in `3.4.152`, including inline creation, reuse, links, notes, role readback, and other-works navigation.
- Event attendees can be linked to app users for current-user/self attendee behavior, and event-local people/group/meetup readback exists from the event social planning work.
- Vendor, venue, publisher, store, friend/contact, and broader creator identities are still mostly free text or object-local fields.

**Scope**
- Keep this distinct from a social network or broad friend graph.
- Support reusable people/place references for artists, vendors, venues, publishers, stores, attendees, and event contacts where useful.
- Preserve workspace ownership and privacy boundaries.

**Candidate subtasks**
- Inventory existing person/place-like fields and decide which should stay free text.
- Define scoped people/place records with roles, aliases, links, and source provenance.
- Extend artwork artists only after proving migration/backfill behavior.
- Add vendor and venue reuse for events/convention purchases if it reduces repeated entry.
- Keep "friends" limited to event-local coordination/contact records unless a later friend graph is selected.

**Acceptance Criteria**
- People and places can be reused without duplicating plain-text fields everywhere.
- Existing item-local text remains usable where a reusable record is unnecessary.
- The model does not imply cross-workspace identity or social graph behavior by default.

### Backlog Item: Reusable Collectible Traits Across Libraries
**Type:** Promoted milestone
**Tags:** `product`, `collectibles`, `metadata`, `traits`, `cross-library`
**Status:** Promoted to `3.14.0 — Reusable Collectible Traits Readback Foundation` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Goal:** Add reusable collectible traits that can be surfaced in existing object drawers without creating new top-level libraries for every collectible category.

**Why this work exists**
- Many collectible concepts apply across Books, Comics, Games, Art, Media, and Collectibles: signed, numbered, graded, certified, variant, bundled, and event-acquired.
- Modeling each category as its own library would make the app heavier and harder to maintain.
- Shared traits let collectZ improve specificity while keeping existing library surfaces intact.

**Current state**
- Art already has item-local signature, print number/run, dimensions, linked event, vendor/booth, exclusive, and reusable artist behavior.
- Some libraries have local format/source/signature-like fields, but there is no shared trait schema or shared drawer behavior across Books, Comics, Games, Media, Art, and Collectibles.
- This task should not restart the already-shipped Art-specific work; it should decide what becomes reusable outside Art.
- The first selected slice is intentionally readback-only: it derives shared trait summaries from existing fields and signature records before adding new trait persistence.

**Intent**
- Treat traits as optional object capabilities shown only when useful for the selected library/type.
- Preserve lightweight manual entry and avoid forcing every row into collectible-level detail.
- Make future UI drawers explain what makes an item special without burying users in fields.

**Scope**
- Define reusable trait families:
  - `signed/autographed`: signer, date, event/location, personalization, witnessed/authenticated.
  - `numbered/limited`: item number, run size, artist proof, printer proof, remarque, limited edition.
  - `graded`: grading company, grade, certificate number, slab/case notes.
  - `certificate/provenance`: COA present, issuer, certificate number, document/image attachment, source/vendor.
  - `edition/variant`: format, platform, region, printing, package variant, collector edition, promo/demo/screener/ARC.
  - `bundle/related item`: included with, part of box set, came with collector edition, linked companion object.
  - `event acquired`: event, vendor, booth, exclusive status, pickup notes.
- Decide which traits appear for each library surface and item type.
- Keep this as a model/UI capability task, not enrichment or valuation work.

**Candidate subtasks**
- Promoted in `3.14.0`: inventory current fields for signed, numbered, event-linked, edition, variant, and collectible category data.
- Promoted in `3.14.0`: define a read-only trait schema that can be attached to existing object types without duplicating whole records.
- Promoted in `3.14.0`: add compact readback badges/metadata lines and drawer sections where they improve recognition.
- Follow-up: promote the explicit backlog objects below as separate slices when selected:
  - Reusable Collectible Trait Persistence.
  - Collectible Grading Editors.
  - COA and Provenance Editing.
  - Bundle Relationship Workflows.
  - Library-Specific Edition Editors.

**Out of scope**
- Do not create new top-level libraries for every collectible type.
- Do not automatically duplicate media rows into Collectibles.
- Do not add valuation, external registry enrichment, or marketplace pricing in this first trait-model task.
- Do not make traits required for normal media/book/game entry.

**Acceptance Criteria**
- Users can mark relevant rows as signed, numbered, graded, certified/provenance-backed, variant/edition-specific, bundled/related, or event-acquired.
- Trait fields are available where useful and hidden or lightweight where irrelevant.
- Existing library objects remain the canonical records unless a later relationship task intentionally links a companion object.
- The UI makes special collectible details readable without making ordinary add/edit flows feel heavier.

### Backlog Item: Reusable Collectible Trait Persistence
**Type:** Promoted milestone
**Tags:** `product`, `collectibles`, `metadata`, `traits`, `schema`, `cross-library`
**Status:** Promoted to `3.14.1 — Reusable Collectible Trait Persistence` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Goal:** Add a durable trait storage model so signed, numbered, certified, graded, variant, bundled, and event-acquired details can be edited consistently across libraries instead of only being derived from existing fields.

**Why this work exists**
- `3.14.0` proved that shared trait readback is useful, but it intentionally did not introduce a trait table or generalized trait editing contract.
- Existing fields are uneven by library: Art has rich numbered/event context, signatures use shared signature records, and other libraries mostly have format/source/provider fields.
- Future grading, COA, bundle, and edition workflows need a stable persistence layer so they do not each invent their own storage shape.

**Intent**
- Treat traits as optional capabilities attached to existing canonical objects.
- Keep ordinary add/edit flows lightweight; only show trait editors when a user chooses to add those details or the library/type naturally supports them.
- Preserve compatibility projections from existing fields while making the shared trait model the durable source for new generalized trait data.

**Scope**
- Define a shared trait persistence contract for supported owner types: media titles, books, comics, games, art, collectibles, and any future object types selected deliberately.
- Support trait family, trait payload, source/provenance, visibility/readback labels, and archived/deleted state.
- Backfill or project existing Art numbered/event fields and signature records only where it reduces duplication and does not risk data loss.
- Add API and OpenAPI shapes for reading and updating trait records.
- Update drawer/readback components to prefer persisted traits while preserving the derived `collectible_traits` response contract.

**Candidate subtasks**
- Design migration and rollback behavior for a shared trait table or equivalent scoped storage.
- Define per-family validation for signed, numbered, graded, certificate/provenance, edition/variant, bundle/relationship, and event-acquired traits.
- Add service helpers that merge persisted traits with derived compatibility traits.
- Add API tests for create, update, archive, owner scoping, and cross-workspace isolation.
- Add UI smoke coverage that proves existing readback still works after persistence is introduced.

**Out of scope**
- Do not build grading, COA, bundle, or library-specific edition editors in the persistence slice unless explicitly promoted together.
- Do not create new top-level libraries or duplicate canonical objects.
- Do not add external registry, valuation, or marketplace enrichment.

**Acceptance Criteria**
- A future trait editor can persist data without creating a one-off table per library.
- Existing 3.14.0 trait readback remains compatible.
- Trait records are scoped, auditable, and safe across workspaces.
- Existing manually entered Art/signature data is not lost or silently reinterpreted.

### Backlog Item: Collectible Grading Editors
**Type:** Promoted milestone
**Tags:** `collectibles`, `comics`, `games`, `cards`, `grading`, `ui`
**Status:** Promoted to `3.14.2 — Collectible Grading Editors` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Goal:** Let users record and read back grading details for collectible-like objects such as slabbed comics, graded cards, graded games, and other certified items.

**Why this work exists**
- Grading is a common collectible trait, but it should not be represented as a generic note or badge-only UI.
- Grading details need structured fields: grader/company, grade, certificate number, slab/case notes, cert link/image, and optional grading date.
- The UI should help users distinguish grading from ordinary condition, rating, or personal quality scores.

**Intent**
- Build grading as a structured trait editor on top of explicit trait persistence once that exists.
- Keep grading available only where it makes sense for the library/type.
- Make grading readable in drawers and list/poster surfaces without crowding ordinary non-graded items.

**Scope**
- Add compact drawer controls for grading company, grade, certificate number, slab/case notes, and cert reference.
- Support known grader labels where useful, while allowing custom text.
- Surface grade/cert summaries in object drawers and compact row/card readback.
- Consider optional grade overlay/badge treatment only after structured readback is in place.

**Candidate subtasks**
- Define grade field validation and display formatting.
- Add editor/readback for Comics, Collectibles/cards, Games, and selected Art/media objects.
- Add tests for graded comic, graded card, graded game, and custom grader entry.
- Verify grade readback does not conflict with personal star ratings or media ratings.

**Out of scope**
- Do not integrate with CGC, CBCS, PSA, Beckett, WATA, VGA, or registry APIs in the first grading editor slice.
- Do not calculate valuation from grade.
- Do not require grades for any object type.

**Acceptance Criteria**
- Users can add, edit, and remove grading details on supported objects.
- Grading readback is distinct from condition, ratings, and notes.
- Non-graded objects remain visually quiet.
- Stored grade data can support future registry lookup or valuation work without another schema redesign.

### Backlog Item: COA and Provenance Editing
**Type:** Deferred milestone
**Tags:** `collectibles`, `art`, `books`, `comics`, `signatures`, `coa`, `provenance`, `attachments`
**Status:** Promoted to `3.14.3 — COA and Provenance Editing` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Goal:** Add a structured way to record certificate of authenticity and provenance details for signed, numbered, limited, certified, or otherwise evidence-backed items.

**Why this work exists**
- Users need to distinguish "I entered this manually" from "this has a COA, witnessed signature, receipt, event source, or supporting document."
- Existing signature proof support is useful but too narrow for COAs, receipts, provenance documents, and authenticated non-signature collectibles.
- Provenance should improve confidence without forcing users to expose private file paths or secret storage details.

**Intent**
- Build COA/provenance as an evidence trait that can attach to supported objects and other trait records.
- Keep it human-readable: issuer/source, certificate number, proof type, event/vendor context, attachment/reference, notes.
- Use clear readback rather than decorative badges as the primary trust surface.

**Scope**
- Add COA/provenance editor fields for issuer, certificate number, proof type, source/vendor, event, proof URL or uploaded attachment, and notes.
- Support provenance attached to signatures, numbered/limited runs, grading, Art, Collectibles, Comics, Books, Games, and selected Media objects.
- Redact or abstract stored file paths where user-facing readback does not need raw storage details.
- Add drawer summaries that explain what evidence exists.

**Candidate subtasks**
- Define a shared evidence/provenance payload shape.
- Decide whether proof attachments live in the existing upload/proof model or a new trait attachment helper.
- Add create/edit/remove controls with compact default state.
- Add tests for signed book with COA, certified art print, authenticated collectible, and event/vendor provenance.

**Out of scope**
- Do not verify authenticity with external services in the first slice.
- Do not estimate value from provenance.
- Do not require COA/provenance for signed items.
- Do not expose private local paths, credentials, or raw storage implementation details.

**Acceptance Criteria**
- Users can record COA/provenance details where relevant.
- Drawer readback explains evidence without making unsupported claims.
- Attachments/references can be added without leaking sensitive storage paths.
- Existing signature proof workflows remain compatible.

### Backlog Item: Bundle Relationship Workflows
**Type:** Deferred milestone
**Tags:** `collections`, `relationships`, `bundles`, `box-sets`, `collectibles`, `events`, `cross-library`
**Status:** Promoted to `3.14.4 — Bundle Relationship Workflows` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Goal:** Give users a deliberate workflow for linking bundled or companion objects without duplicating canonical records across libraries.

**Why this work exists**
- Box sets, collector editions, bundled trading cards, soundtrack inserts, strategy guides, posters, pins, merch, and event pickup extras often belong together.
- Automatically copying rows into Collectibles creates ambiguous ownership and duplicate editing paths.
- A relationship workflow lets collectZ show "included with" and "part of" context while keeping each item in its natural library.

**Intent**
- Treat bundles as relationships, not as hidden synced duplicates.
- Make relationship direction and meaning clear from both sides where useful.
- Keep the first workflow simple enough for manual linking before considering automated bundle extraction.

**Scope**
- Support relationship types such as `part_of`, `includes`, `included_with`, `companion_to`, `purchased_with`, and `event_acquired_with`.
- Add link/unlink controls from object drawers.
- Add readback sections such as "Included items", "Part of box set", or "Related collectibles".
- Support cross-library links among Media, Books, Comics, Games, Art, Collectibles, and Events where useful.

**Candidate subtasks**
- Inventory current event/art/media link behavior and avoid duplicating existing relationships.
- Define relationship table/API shape, direction labels, and delete/archive behavior.
- Add drawer controls for creating and removing relationships.
- Add tests for bundled card, box set child/parent, game strategy guide, and poster linked to movie/comic/event.

**Out of scope**
- Do not automatically create Collectibles rows when a box-set checkbox is selected.
- Do not add ownership hierarchy accounting, quantity management, or valuation rollups in the first slice.
- Do not turn object relationships into a social graph or broad knowledge graph.

**Acceptance Criteria**
- Users can link related objects without duplicating canonical records.
- Relationship direction is clear and reversible.
- Editing or deleting one object does not silently destroy another.
- Bundle context is visible from both sides where it helps.

### Backlog Item: Library-Specific Edition Editors
**Type:** Deferred milestone
**Tags:** `media`, `books`, `games`, `comics`, `editions`, `variants`, `ui`
**Status:** Promoted to `3.14.5 — Library-Specific Edition Editors` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Goal:** Add practical edition/variant editors tailored to each library so users can distinguish physical/digital copies, printings, platform variants, limited releases, ARCs, screeners, and collector editions.

**Why this work exists**
- Edition and variant details are not the same across libraries: book printings, game platforms, movie formats, comic variants, and Art print runs need different labels and controls.
- A single generic "variant" field would be easy to add but hard to use consistently.
- Users should be able to identify what they own without turning every record into a collectible object.

**Intent**
- Build edition editors that use shared trait/readback patterns while respecting library-specific language.
- Keep variants attached to the canonical library record unless a separate related object is intentionally created.
- Make edition details visible enough to distinguish owned copies, not so loud that ordinary records look overdesigned.

**Scope**
- Books: edition, printing, ARC/advance reader copy, first edition, limited/numbered release, publisher line.
- Comics: variant cover, printing, issue/run context, graded/slab compatibility, signed/COA compatibility.
- Games: platform, region, physical/digital source, collector edition, limited-run release, promo/demo state.
- Movies/TV/Audio: format/package variants such as SteelBook, slipcover, screener, promo disc, vinyl variant, limited release.
- Art: print/edition fields that build on existing numbered-run behavior without regressing the Art workflow.

**Candidate subtasks**
- Inventory current format/platform/edition fields by library.
- Define per-library editor controls and compact readback labels.
- Add API validation and OpenAPI examples for supported edition details.
- Add tests for book printing/ARC, comic variant, game platform/region, media SteelBook/screener, and art print run.

**Out of scope**
- Do not build direct provider syncs or storefront account integrations.
- Do not add hardware/peripheral inventory here.
- Do not create duplicate Collectibles rows for ordinary variants.
- Do not add valuation, scarcity scoring, or marketplace pricing.

**Acceptance Criteria**
- Users can record edition/variant details in the language of the selected library.
- Edition details are visible in drawers and compact list/card readback.
- Ordinary records remain easy to create and edit.
- Edition data can support future bundle/provenance/valuation work without another model reset.

### Backlog Item: Physical Media Edition and Variant Modeling
**Type:** Deferred milestone
**Tags:** `media`, `games`, `books`, `variants`, `editions`, `physical-media`
**Priority:** `P2` under `Work, Edition, Owned Copy, and External Observation Model`
**Status:** Active backlog; retained as the broader discovery umbrella for `Library-Specific Edition Editors`.

**Goal:** Improve how collectZ represents physical media variants such as SteelBooks, slipcovers, screeners, promo/demo discs, limited-run releases, collector editions, ARCs, and book printings.

**Why this work exists**
- SteelBooks, slipcovers, DVD/Blu-ray/VHS variants, and limited packaging should generally stay in the same media/library family as the owned title.
- Games need platform/source behavior similar to movie/TV format, plus region, publisher line, collector edition, promo/demo, and limited-run distinctions.
- Books need edition/printing and limited-run fields for first editions, later printings, ARCs, advance reader copies, and numbered editions.

**Current state**
- Media rows can already carry formats and source/provider identity, and Art can carry numbered-print details.
- Games, Books, Movies/TV, and Audio do not yet share a deliberate edition/variant vocabulary.
- This item should not create duplicate Collectibles rows for ordinary format variants.

**Scope**
- Treat SteelBook, slipcover, screener, promo disc, and packaging variants as edition/format metadata on media rows.
- Treat game platform as a format-like ownership dimension while also supporting region, digital/physical source, collector edition, promo/demo, and limited-run details.
- Treat book edition, printing, ARC/advance-reader-copy state, and limited-numbered runs as book-specific edition metadata.
- Keep screeners and promo/demo discs close to their media/game record instead of forcing them into Collectibles.

**Candidate subtasks**
- Inventory current format/platform fields for Movies, TV, Games, Books, and Audio.
- Define a shared edition/variant readback vocabulary with library-specific labels.
- Add add/edit drawer controls for variant fields only where the selected type supports them.
- Update list/detail surfaces to show variant labels compactly.
- Add tests for media, game, and book variant entry and repeat editing.

**Out of scope**
- Do not build direct storefront/game-platform syncs here.
- Do not add hardware/peripheral inventory to Games in this task.
- Do not convert every box set into a separate Collectibles row.
- Do not add external valuation or market rarity scoring.

**Acceptance Criteria**
- Media variants can be tracked without leaving the owning media library.
- Game platform/edition/region/source details are visible enough to distinguish owned copies.
- Book edition, printing, ARC, and limited-run details can be recorded and read back.
- Variant modeling does not create confusing duplicate canonical records.

### Backlog Item: Certification, Grading, and Provenance Traits
**Type:** Deferred milestone
**Tags:** `collectibles`, `comics`, `books`, `art`, `grading`, `coa`, `provenance`
**Status:** Active backlog; retained as the broader discovery umbrella for `Collectible Grading Editors` and `COA and Provenance Editing`.

**Goal:** Add consistent certificate, grading, and provenance support across collectible-like objects without tying it to one category.

**Why this work exists**
- CGC/CBCS graded comics, graded cards, graded games, signed books/comics, COAs, witnessed signatures, authenticated autographs, and provenance documents share a common evidence model.
- Users need to know whether a signature or collectible claim is self-entered, witnessed, certified, or backed by a document/image.
- Grading overlays and badges may be useful, but the underlying data should come first.

**Current state**
- Art can record signed/numbered/event/vendor context, but it does not provide a reusable certificate/provenance attachment model.
- Comics, Books, Games, Collectibles, and Media do not yet share grade, cert number, issuer, COA, slab/case, or provenance readback.
- Any future visual badge/overlay should follow stored data rather than define the data model.

**Scope**
- Support grading company, grade, cert number, slab/case notes, and optional cert URL/image.
- Support COA/provenance issuer, certificate number, source/vendor, event, and attachment linkage.
- Support signed/autographed readback with signer, date, event/location, personalization, and authentication state.
- Consider visual grade/cert badges or overlays for poster/card/grid views after data and readback are proven.

**Candidate subtasks**
- Define the shared certification/provenance data shape.
- Map where it applies: Comics, Books, Art, Collectibles, Games, and selected Media items.
- Add UI controls in drawers with compact default state and expanded details when a cert/grade is present.
- Add detail/list readback for grade, cert, signed, and COA indicators.
- Add tests for graded comic, signed book with COA, certified art print, and authenticated collectible flows.

**Out of scope**
- Do not integrate with CGC, CBCS, PSA, JSA, Beckett, or other registry APIs in the first slice.
- Do not estimate value from grade or certification.
- Do not require certificates for signed/autographed items.
- Do not silently upgrade user-entered provenance with provider data.

**Acceptance Criteria**
- A user can record grade/cert/provenance details where relevant.
- Signed and certified states are distinguishable in readback.
- Attachments or certificate references can be linked without exposing private files unintentionally.
- Visual badges/overlays, if added, reflect stored data and do not replace detail readback.

### Backlog Item: Related Object and Bundle Relationships
**Type:** Deferred milestone
**Tags:** `collections`, `relationships`, `bundles`, `box-sets`, `collectibles`, `events`
**Status:** Active backlog; retained as the broader discovery umbrella for `Bundle Relationship Workflows`.

**Goal:** Link items that belong together, such as box sets, bundled trading cards, collector-edition extras, strategy guides, soundtrack inserts, posters, pins, and event-acquired companion objects.

**Why this work exists**
- Some objects naturally belong to another owned item without becoming the same record.
- Automatic duplication into another library would create "which row is canonical?" confusion.
- A relationship model can show "included with" or "part of" context while preserving each object's owning library.

**Current state**
- Art and event workflows can carry event/vendor/booth context, and event social planning has its own local relationship/readback model.
- There is no general relationship model for "included with," "part of box set," "companion to," or linked cross-library extras.
- The previously discussed "replicate/sync into Collectibles" idea should remain out of scope unless a later milestone proves duplication is truly needed.

**Scope**
- Support relationships such as `part_of`, `includes`, `included_with`, `companion_to`, `purchased_with`, and `event_acquired_with`.
- Allow a media/game/book/comic row to link to Art or Collectibles rows for posters, cards, signed prints, guides, tickets, merch, or extras.
- Support box-set parent/child readback without requiring every child to be entered immediately.
- Preserve event/vendor/booth context where the relationship came from a convention or purchase.

**Candidate subtasks**
- Inventory current event/art/media link behavior and avoid duplicating existing relationships.
- Define relationship types, direction, display labels, and delete behavior.
- Add simple link/unlink UI from detail drawers.
- Add readback sections such as "Included items", "Part of box set", or "Related collectibles".
- Add tests for bundled card, box set, strategy guide linked to game, and poster linked to movie/comic/event.

**Out of scope**
- Do not automatically create duplicate rows in Collectibles when a box set is checked.
- Do not add inventory quantity, valuation rollups, or ownership hierarchy accounting in the first slice.
- Do not turn relationships into a social graph or broad knowledge graph.

**Acceptance Criteria**
- Users can link related objects without duplicating canonical records.
- Relationship direction and meaning are clear in the UI.
- Deleting or editing one object does not silently destroy another related object.
- Bundled/extras context is visible from both sides where useful.

### Backlog Item: Collectible Type Taxonomy Expansion
**Type:** Task
**Tags:** `collectibles`, `taxonomy`, `events`, `music`, `memorabilia`
**Status:** Active backlog; small taxonomy/UI cleanup candidate after trait direction is stable.

**Goal:** Expand the existing Collectibles type dropdown for common memorabilia that belongs in Collectibles rather than Media or Art.

**Why this work exists**
- Several collectible categories can be supported as selectable types without new schema-heavy modeling.
- Badges, lanyards, pins, patches, stickers, tickets, setlists, programs, merch, props, figures, cards, and hardware/peripherals need consistent labels.
- Posters, one-sheets, lobby cards, tour posters, original pages, and display-focused prints may belong better in Art, so taxonomy should not overreach.

**Scope**
- Add or normalize dropdown options for convention/event items, music memorabilia, pop-culture memorabilia, hardware/peripherals, props/replicas, cards, and merch.
- Keep Art-oriented print/display objects in Art unless a later milestone intentionally changes that boundary.
- Add optional notes or type descriptions where labels could be ambiguous.
- Preserve existing collectible rows and current dropdown values.

**Candidate subtasks**
- Inventory current collectible type values and real user-entered examples.
- Define additions and aliases for event, music, memorabilia, hardware/peripheral, and merch categories.
- Add migration/backfill only if current values need normalization.
- Update add/edit UI and tests for the expanded dropdown.

**Out of scope**
- Do not add reusable traits, grading, COA, bundle relationships, or valuation in this taxonomy-only task.
- Do not move existing Art records into Collectibles automatically.
- Do not rename top-level Collectibles unless a separate naming review is promoted.

**Acceptance Criteria**
- Common convention, music, memorabilia, hardware/peripheral, prop, card, and merch items have clear type choices.
- Existing rows keep working.
- The taxonomy does not blur Art and Collectibles boundaries without an explicit future decision.

### Backlog Item: Homelab Custom Objects Registry Foundation
**Type:** Deferred milestone
**Tags:** `homelab`, `custom-objects`, `extensions`, `registry`, `collectibles`, `metadata`
**Status:** Active backlog; not yet promoted or versioned.

**Goal:** Let homelab admins define custom object collections, such as board games, trading cards, hardware, props, memorabilia, or other household collection types, without turning them into built-in media types.

**Why this work exists**
- collectZ's built-in media model is intentionally stable around Movies, TV, Books, Comics, Audio, and Games.
- Some homelab collections need structured fields but do not belong cleanly in Media, Art, or the current Collectibles taxonomy.
- A Custom Objects surface gives these records separation without loosening `media.media_type` or creating a new top-level app section for every category.
- Provider customization should start with manifests and diagnostics before allowing mounted executable adapters.

**Intent**
- Add a hidden-by-default Custom Objects section that appears only when custom definitions exist.
- Store records as custom object records with common fields plus definition-specific `custom_details`.
- Keep existing Media and Collectibles behavior stable.
- Treat provider SDK support as a later phase.

**Scope**
- Add a backend extension registry for custom object definitions and provider manifests.
- Load shipped and homelab-mounted manifests from a documented extension directory.
- Validate manifests, reject duplicate keys, and expose admin diagnostics.
- Add scoped Custom Objects APIs and a generic UI surface.
- Add templates for custom object definitions and future provider manifests.
- Document Docker volume mounting and reload behavior.

**Out of scope**
- Do not loosen `media.media_type` constraints in the first slice.
- Do not execute homelab-mounted JavaScript provider adapters in v1.
- Do not merge Custom Objects into the normal Library media tabs.
- Do not replace existing Collectibles, Art, or trait workflows.

**Acceptance Criteria**
- Custom Objects nav is hidden when no valid definitions exist.
- A valid mounted definition makes the Custom Objects surface available.
- Users can create, edit, list, search, and delete records for a custom definition.
- Custom fields are validated against the definition.
- Admin diagnostics show valid and rejected definitions with sanitized errors.
- Existing Media, Collectibles, Art, and provider flows keep working unchanged.

### Backlog Item: Platform vs Workspace Boundary Clarification
**Type:** Deferred milestone
**Tags:** `platform`, `workspace`, `navigation`, `settings`, `integrations`, `backup`, `portability`
**Status:** Promoted to the `3.16.x` Platform vs Workspace boundary line in [07-Release-Roadmap.md](07-Release-Roadmap.md). Visible navigation, platform/workspace mode separation, workspace-owned integrations, workspace portability, and platform runtime copy have been completed through `3.16.5`.

**Goal:** Make the app’s navigation and settings model clearly separate workspace-owned collection work from platform-level setup.

**Why this work exists**
- The current nav has both `Workspace > Settings` and `Admin > Settings`, which makes it unclear whether settings apply to a workspace, a personal library, or the whole platform.
- Provider integrations are especially confusing because workspace-scoped integration settings exist, but the platform-level Admin nav also exposes an editable integrations surface.
- Platform admins need a clear path between their own workspace/library work and platform setup without accidentally configuring the wrong scope.

**Intent**
- Rename the current `Admin` nav group to `Platform`.
- Treat `Workspace` as the home for library work, workspace settings, workspace members, workspace data backup/export/portability, and workspace-owned provider integrations.
- Treat `Platform` as the home for platform setup: email delivery, self-registration, all workspaces, all members, platform activity, platform/runtime settings, and instance-wide backup/export.
- Remove editable provider/data-sync integration overlap from the Platform nav.
- Keep provider integrations operationally workspace-owned while allowing platform-provided inherited defaults for keyless or low-cost providers.

**Current state**
- `Workspace > Integrations` uses workspace-scoped endpoints such as `/api/spaces/:spaceId/integrations` and shows whether a provider is workspace-configured, inherited from defaults, or unavailable.
- `Platform > Runtime` keeps platform-only Logs and Metrics controls while editable data-sync providers are hidden from the platform control plane.
- Platform admins can explicitly switch between Workspace mode and Platform mode instead of seeing both object spaces mixed together.
- Workspace backup/export/portability appears under Workspace Settings, while Platform Settings remains instance-wide.
- Internal route IDs and component names still use some legacy `admin-*` / integrations naming; this is code-level debt, not a current user-facing ownership issue.

**Scope**
- Rename the nav group from `Admin` to `Platform`.
- Clarify settings page titles and helper text so every settings surface says whether it is workspace-scoped or platform-scoped.
- Move or expose workspace backup/export/portability under `Workspace`.
- Keep platform backup/export/portability under `Platform`, explicitly labeled as instance/platform-wide.
- Remove editable data-sync provider sections from the Platform nav.
- Keep true platform/runtime integration controls, such as logs and metrics, in Platform under clearer runtime/observability language.
- Add inherited provider-default readback so workspace admins can tell whether a provider is workspace-configured, inherited from platform defaults, or not configured.
- Allow keyless/low-cost providers such as UPCItemDB to be inherited by new or existing workspaces while remaining workspace-owned operationally.

**Completed subtasks**
- Renamed the visible admin nav group to `Platform` and updated active-page titles/accessibility text.
- Added a Workspace/Platform mode switch for platform admins.
- Moved Merge Review into the Workspace group.
- Split settings copy and layout into explicit Workspace vs Platform language.
- Added workspace-scoped portability endpoints and UI, reusing the JSON/CSV export behavior while filtering records to the active workspace.
- Updated platform portability copy to clarify it is instance-wide.
- Hid editable data-sync provider sections from Platform Runtime while preserving platform-only Logs and Metrics controls.
- Added integration readback fields such as `effective_source`, `workspace_configured`, `inherited_default`, and `workspace_can_override`.
- Added browser and source-level checks for the revised nav and workspace/platform settings boundaries.

**Remaining candidate subtasks**
- Rename legacy internal route IDs and component names such as `admin-integrations` / `AdminIntegrationsView` only if the churn becomes worth it.
- Add more explicit fixture coverage proving workspace integration overrides beat inherited defaults.
- Continue copy audits if a future surface still says Admin or Integrations when it is really Platform Runtime.

**Out of scope**
- Do not remove platform admin access to personal/workspace library work; platform admins should reach it by selecting/managing a workspace.
- Do not make all libraries platform-global.
- Do not build billing/subscription licensing in this task.
- Do not remove workspace member/invite management.
- Do not turn provider defaults into forced global provider configuration.

**Acceptance Criteria**
- Users can tell from nav labels and page copy whether they are changing workspace settings or platform settings.
- Platform nav no longer exposes editable workspace/data-sync integration setup.
- Workspace integrations are the clear place to configure Plex, Kavita, barcode, books, audio/music, games, comics, CWA, TMDB, and similar data providers.
- Platform settings clearly contain platform-only setup and instance-wide backup/export.
- Workspace settings clearly contain workspace-scoped preferences, members, integrations, and workspace export/portability.

### Backlog Item: Homelab-Only Workspace SMTP Override
**Type:** Deferred milestone
**Tags:** `homelab`, `workspace`, `smtp`, `email`, `notifications`, `security`

**Goal:** Allow a homelab workspace to configure its own SMTP delivery without exposing workspace-controlled mail transport in the hosted platform runtime.

**Intent**
- Keep Cairn-owned SMTP as the only editable mail-delivery configuration for hosted/platform installs.
- Expose `Workspace > Notifications > Email Delivery` only when the backend advertises a homelab-only `workspace_smtp_override` capability.
- Enforce the runtime boundary in the API as well as the frontend; platform runtimes must reject or omit workspace SMTP mutation endpoints.
- Store workspace SMTP credentials encrypted and return only secret-free configured/masked readback.
- Resolve homelab delivery as workspace SMTP first, then local environment SMTP, then unavailable.
- Include a scoped test-delivery action, audit events, rate limiting, OpenAPI coverage, and secret-leak regression checks.

**Acceptance Criteria**
- Homelab workspace administrators can configure and test SMTP under Workspace Notifications.
- Hosted/platform workspace administrators cannot see or call workspace SMTP configuration endpoints.
- Cairn remains the platform authority for hosted email delivery.
- Passwords are encrypted at rest and absent from API readback, activity logs, and validation artifacts.
- Invitations, reminders, notifications, and other supported homelab mail use the documented workspace-first resolution order.
- Keyless provider defaults can be inherited without making users think the platform owns every workspace’s provider setup.

### Backlog Item: Backup, Export, and Portability UX
**Type:** Promoted milestone
**Tags:** `product`, `backup`, `export`, `portability`
**Status:** Foundation completed in `3.13.0`; one-click export archive follow-up promoted to `3.15.0 — One-Click Backup Export Archive`; JSON/CSV format choice promoted to `3.15.1 — JSON and CSV Export Format Choice`; browser-friendly export download packaging promoted to `3.15.2 — Browser-Friendly Backup Export Downloads`; backup freshness readback promoted to `3.15.3 — Backup Freshness Readback`; restore rehearsal readiness promoted to `3.15.4 — Restore Rehearsal Readiness` in [07-Release-Roadmap.md](07-Release-Roadmap.md).

**Promotion note**
- The first selected slice is now tracked in the roadmap rather than duplicated here.
- `3.13.0` is intentionally read-only: admin-facing database/storage/export capability readback, restore guidance, runbook readback, and portability checks.
- `3.15.0` promotes the first manual export action: a downloadable, redacted `.json.gz` export bundle with manifest, record tables, uploads manifest, restore guidance, and freshness readback.
- `3.15.1` adds explicit JSON-vs-CSV export choice; CSV downloads as a zip with manifest, restore guidance, uploads manifest, and one CSV per exported table.
- `3.15.2` removes unnecessary archive wrappers for browser friendliness: JSON downloads as one plain `.json` file, and CSV mode lists separate downloadable CSV files instead of one zip or one unwieldy CSV.
- `3.15.3` adds optional external-backup freshness readback through a marker-file contract.
- `3.15.4` adds non-destructive restore rehearsal readiness readback and UI checklist.
- Remaining follow-up work such as downloadable image binary bundles and workspace-scoped portability placement should be added as new backlog items after the manual export, freshness, and rehearsal shapes are verified.

### Backlog Item: Apple/iTunes Wishlist Price Watch Follow-ups
**Type:** Deferred milestone
**Tags:** `wishlist`, `apple-itunes`, `price-watch`, `notifications`, `review`
**Status:** Mostly completed for search/save/refresh/history/scheduler/target-hit workflow; remaining work is optional notification and richer price-history polish only.

**Goal:** Preserve future Apple/iTunes Wishlist price-watch ideas without treating them as current priority work.

**Why this work exists**
- The Apple/iTunes Wishlist foundation can already search, save, refresh prices, store history, run an opt-in scheduler, surface target-price hits, and mark hits ordered or dismissed.
- The remaining work is useful only if Apple/iTunes price watching becomes personally or product-significant later.

**Scope**
- Add optional price-drop notification behavior for target-price hits.
- Improve price-history UX with trends, lowest-seen readback, or compact charts.
- Research better Apple movie/catalog matching only if Apple/iTunes movie acquisition tracking becomes important.
- Keep scheduled polling conservative, opt-in, and rate-limit aware.
- Keep target-price hit handling inside Wishlist unless a future Dashboard Review or notification workflow proves it needs a broader routing surface.

**Out of scope**
- Do not add auto-purchase behavior.
- Do not make Apple/iTunes the default Wishlist acquisition path.
- Do not prioritize this ahead of higher-value collection, capture, import, or review workflows unless explicitly selected.

**Acceptance Criteria**
- Users can opt into any alerting or polling behavior.
- Price-watch decisions remain explainable from stored price history and provider metadata.
- Target-price hits can be reviewed or dismissed without creating noisy duplicate work.

## Security Maintenance Backlog

These are unscheduled security-maintenance tasks discovered from advisory scanning and release-gate follow-through. Keep them versionless until selected and moved into the roadmap as numbered milestones.

### Backlog Item: Cryptographic Inventory and Post-Quantum Readiness
**Type:** Security architecture and migration readiness
**Tags:** `cryptography`, `post-quantum`, `tls`, `signing`, `backups`, `updates`, `apple`, `saas-readiness`
**Priority:** `P1`, with the first complete readiness and remediation slice targeted no later than **2027-01-31**.
**Status:** Unscheduled but time-bounded. NIST transition guidance and the December 2026 government/industry acceleration call make inventory and cryptographic agility near-term work. No verified evidence currently indicates that CollectZ's AES-256-GCM secret storage, bcrypt password hashing, or high-entropy token generation is broken. The production edge's actual post-quantum or hybrid TLS capability remains unverified.

**Goal:** Identify every cryptographic dependency and trust boundary used by CollectZ, make application-owned formats and workflows algorithm-agile, and produce an evidence-backed migration plan before the end of January 2027 without introducing custom or prematurely PQ-only cryptography.

**Why this work exists**
- Public-key cryptography used by TLS, SSH, certificates, code signing, container/update signatures, and device pairing needs a planned transition to standardized post-quantum or hybrid algorithms.
- Long-lived encrypted traffic and backups face “harvest now, decrypt later” risk even before a cryptographically relevant quantum computer exists.
- The server-connected Apple client, future Mac standalone runtime, hosted SaaS planning, self-hosted deployment, browser extension, and release supply chain depend on different vendors and cryptographic owners; CollectZ must know which changes it controls and which it inherits.
- Cryptographic agility is the immediate product requirement: stored envelopes, manifests, certificates, and verification paths must identify versions and algorithms so later transitions do not require destructive data conversion or trust bypasses.

**Initial scope due by 2027-01-31**
- Inventory TLS, SSH, certificate, password, token, field-encryption, backup/export, code-signing, extension-signing, OCI image, update-manifest, webhook-signature, and device-pairing boundaries. Record the active algorithm/protocol, key length, library/provider, owner, rotation path, stored format, compatibility requirement, and data-longevity risk for each.
- Verify the production ingress path rather than inferring from repository Nginx examples: record the client-visible TLS versions, certificate/signature chain, key exchange, CDN/reverse-proxy ownership, and whether a standards-based hybrid TLS 1.3 group such as ECDHE with ML-KEM is negotiated or available.
- Classify dependencies and runtimes including Apple/WebKit, Node/OpenSSL, Nginx or the selected edge provider, PostgreSQL, SSH, GitHub, GHCR/OCI, Chrome Web Store signing, Apple Developer ID/notarization, and future standalone runtime distribution.
- Define a versioned encryption envelope and key-rotation contract for application-owned encrypted integration credentials and future encrypted backups. Preserve AES-256 authenticated encryption unless reviewed evidence requires a change; add algorithm/key versioning, rotation/re-encryption behavior, and failure-safe read compatibility.
- Define a signed update/runtime manifest contract that supports an algorithm identifier, key identifier, expiration, content digests, rollback protection, and overlapping signatures during migration. Do not invent a CollectZ-specific post-quantum primitive.
- Add a compatibility and rollout plan for hybrid TLS, including self-hosted environments whose proxy or client does not yet support the selected group. Do not require PQ-only transport in the first slice.
- Record prioritized remediation slices, owners, dependencies, test evidence, deprecation dates, and vendor-blocked items. Promote concrete implementation into numbered roadmap milestones rather than implementing the entire migration under this backlog entry.

**Explicit boundaries**
- Do not claim that current asymmetric cryptography is already practically broken without verifiable public evidence.
- Do not replace AES-256-GCM, bcrypt, SHA-256 integrity fingerprints, or high-entropy random tokens solely because of post-quantum headlines; assess each primitive according to its actual purpose and threat model.
- Do not implement ML-KEM, ML-DSA, SLH-DSA, hybrid TLS, certificate validation, or signing primitives directly in application code when maintained platform/runtime implementations exist.
- Do not weaken TLS validation, accept self-signed production certificates, silently downgrade transport, or bypass Apple/browser trust handling to improve compatibility.
- Do not treat repository Nginx configuration as proof of the production edge configuration.
- Do not widen this readiness item into public SaaS launch, Mac standalone delivery, or comprehensive privacy-erasure work; provide requirements and dependencies to those programs.

**Acceptance Criteria**
- A versioned, non-secret cryptographic inventory covers every maintained application, deployment, release, backup, and client boundary and names an accountable owner for each entry.
- Live production-edge evidence identifies the negotiated TLS/key-exchange behavior and distinguishes supported, enabled, unavailable, and vendor-blocked hybrid PQ capability.
- Every application-owned encrypted or signed persistent format has either a documented algorithm/key version and rotation path or a numbered remediation milestone with a January target decision.
- The plan prioritizes long-lived sensitive data and externally exposed key exchange/signature paths without misclassifying symmetric encryption, password hashing, or content fingerprints.
- Compatibility tests cover current and selected hybrid-capable clients/servers, downgrade and failure behavior, certificate validation, key rotation, rollback rejection, backup restore, and unreadable-key recovery without exposing credentials.
- Mac standalone and public SaaS release criteria reference the resulting TLS, update-signature, backup-encryption, and key-lifecycle requirements before either program can claim production readiness.
- The initial inventory, production-edge verification, risk register, and selected remediation roadmap are completed by **January 31, 2027**; any externally blocked migration records the exact vendor dependency and next review date.

### Backlog Item: CodeQL Baseline Remediation
**Status:** Active remediation is being promoted into numbered roadmap slices, including `3.16.21 — CodeQL Backend Input Boundary Hardening`, `3.16.22 — CodeQL SQL and URL Host Remediation`, `3.16.23 — CodeQL Log Hygiene and Unused Finding Triage`, `3.16.24 — CodeQL Sanitizer and Runtime Helper Remediation`, `3.16.26 — CodeQL Media Title Sanitizer Precision`, `3.16.27 — CodeQL Request Forgery Boundary Triage`, `3.16.28 — CodeQL Clean-Checkout Baseline Parity Policy`, `3.16.29 — CodeQL Maintained-Source Unused Finding Triage`, `3.16.30 — CodeQL Maintained-Source Quality Finding Triage`, `3.16.31 — CodeQL File, Template, and Connector Boundary Hardening`, `3.16.32 — CodeQL Graylog Digest Boundary Hardening`, `3.16.33 — CodeQL Registration Boundary Hardening`, `3.16.34 — CodeQL CSRF Middleware Modeling`, and `3.16.35 — CodeQL HTTP-to-File Disposition`.

**Unused-variable working rule:** Do not delete unused variables only to quiet CodeQL. For each unused-variable finding, consult repo docs, the roadmap/backlog, nearby code, and existing tests first. Classify the finding as generated-artifact noise, intended behavior that needs wiring or implementation, intentionally retained behavior that needs coverage, or true dead code. Implement or cover intended behavior when project intent exists, as with the Delicious `PLATFORM_KEYS` alias ordering, and remove only verified dead code.

## UI/UX Cleanup Working Plan

These tasks are intentionally ordered so quick hygiene work does not get buried under larger UI refactors.

### Active UI/UX Review Callouts
**Status:** Mostly completed through the `3.10.x` UI/UX line; keep as a historical working frame and only reopen with a concrete page-level issue.

**Goal:** Keep the remaining high-value webapp polish findings visible while continuing focused page-by-page UI/UX cleanup.

**Current verified context**
- Running-stack visual review at `3.10.6` showed the mobile library headers were much improved: no horizontal overflow, compact page chrome, stable pagination, and cleaner search/filter/action placement.
- Later `3.10.x` patches added shared header/search primitives, utility-page header compaction, live search normalization, Capture Inbox filter compaction, icon-led mobile library headers, desktop header cleanup, funnel filters, and layout-menu controls.
- The active broad UI/UX round is effectively closed; future UI work should be promoted from concrete page-level issues, not from this general callout list.

**Important follow-up tasks**
- `Mobile Page Title Deduplication for Non-Library Pages`
  - Dashboard, Wishlist, Import, Integrations, and Loans still show the compact mobile shell title and then repeat the same page title below.
  - Bring these pages into the same deduped mobile-title pattern used by the library pages.
  - Preserve desktop page headings unless a specific desktop simplification is selected.
- `Wishlist Mobile Density and Apple/iTunes Utility Compression`
  - Wishlist is still the busiest mobile surface.
  - Compress Apple/iTunes search and price-refresh controls so the actual wishlist is reachable sooner.
  - Make `Refresh saved prices`, `Auto refresh off`, and `Run auto refresh now` feel like a coherent compact utility control group rather than loose text.
- `Desktop Sidebar Growth and Bottom Account Area Review`
  - Desktop sidebar is close to crowding lower navigation/admin content when the account area, help counts, and expanded groups are all visible.
  - Review sidebar scroll behavior, bottom padding, and account menu anchoring before adding more permanent nav items.
- `Dashboard Top Summary Row Purpose Review`
  - Dashboard Review panel is now stronger than the top metrics row.
  - Revisit whether `Items`, `Missing covers`, and `Missing identifiers` should remain as top-row metrics, become more action-oriented, or be visually subordinated.
  - Avoid turning Dashboard into database telemetry when the Review panel already provides the actionable path.

**Working rule**
- When selecting the next UI/UX patch, check these callouts first and either promote one into the roadmap or explicitly state why another page issue is more urgent.
- Do not let these become vague backlog memory; close or revise the callout when each issue is fixed and verified.

1. Promote and complete `Release Evidence Token Hygiene Cleanup` by redacting fixed Playwright token examples and adding a guard against reintroducing them.
2. `Shared Detail Drawer Shell Primitive` and `Mobile Drawer Density Audit and Follow-up` were promoted together as `3.4.26`; continue with image/proof parity next.
3. `Image and Proof Control Language Parity` was promoted as `3.4.27`; finish that parity pass before moving to API/provider search work.
4. `TMDB Rate-Limit Investigation and Search Optimization` was promoted as `3.4.28`; keep remaining naming/social items separate after this provider/search slice.
5. `Collectibles Naming Review` was promoted as `3.4.29`; keep the current Collectibles name unless a later milestone intentionally revisits it.
6. `Event Social Planning Foundation` was promoted as `3.4.30`; keep `Event Social Planning Mobile Web Experience` queued behind the durable event-social data model.
7. `Personal Sched ICS Schedule Sync` was promoted as `3.4.31`; keep full schedule catalog/Now-Next discovery separate from personal selected-session sync.
8. The schedule-readability slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.33`; keep the broader mobile/social companion experience queued behind this drawer polish.
9. The day navigation and current/next readability slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.34`; keep the remaining schedule polish follow-ups queued as separate patch-sized tasks.
10. `Event Schedule Expanded Row Detail Polish` was promoted as `3.4.35`; keep quiet remove actions and Sched feed failure state queued separately.
11. `Event Schedule Quiet Remove Actions` was promoted as `3.4.36`; keep Sched feed failure state queued separately.
12. `Event Sched Feed Failure State Polish` was promoted as `3.4.37`; keep full schedule catalog and native companion sync visibility separate.
13. The mobile overview slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.38`; keep fast meetup updates, shared schedule item editing, and native companion behavior separate.
14. The fast meetup status and notes slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.39`; keep shared schedule editing, notifications, and native companion behavior separate.
15. The shared schedule item editing slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.40`; keep notifications, full schedule catalog discovery, and native companion behavior separate.
16. The private/shared visual treatment slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.41`; keep vendor/booth/location notes, notifications, full schedule catalog discovery, and native companion behavior separate.
17. The vendor/booth/location notes slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.42`; keep notifications, full schedule catalog discovery, and native companion behavior separate.
18. The compact contract slice of `Event Social Planning Platform Companion Contract` was promoted as `3.4.43`; keep native UI, push notifications, full schedule catalog discovery, offline mutation queues, realtime location, and broad social discovery separate.
19. `Platform Companion Personal Sched ICS Sync Visibility` was promoted as `3.4.44`; keep native UI, full schedule catalog discovery, background polling, push notifications, and offline mutation queues separate.
20. `Platform Companion Offline Event Packet` was promoted as `3.4.45`; keep full schedule catalog discovery, native UI, background polling, push notifications, realtime location, and offline mutation queues separate.
21. The shared session presence slice of event-local social discovery polish was promoted as `3.4.76`; keep event-local editing, cross-event identity, and delivery/provider work separate.
22. The social discovery readback slice of event-local social discovery polish was promoted as `3.4.77`; keep inline attendee/group/meetup editing, global friend graph work, and realtime presence separate.
23. The event-local social editability slice was promoted as `3.4.78`; keep cross-event identity, realtime presence, native companion social mutation UX, and true friend-graph work separate.
24. The self-attendee auto-link and `Add me` flow slice was promoted as `3.4.79`; keep external contact identities, cross-event identity, and broader friend graph work separate.
25. The self-attendee header-affordance polish slice was promoted as `3.4.80`; keep external contact identities, cross-event identity, and broader friend graph work separate.
26. The self-attendee default-creation slice was promoted as `3.4.81`; keep external contact identities, cross-event identity, and broader friend graph work separate.
27. The attendee duplicate guardrails slice was promoted as `3.4.82`; keep external contact identities, cross-event identity, Discord delivery, and broader friend graph work separate.
28. The mobile day-of social summary slice of `Event Social Planning Mobile Web Experience` was promoted as `3.4.83`; keep native companion behavior, push/Discord/email delivery, cross-event identity, external contacts, realtime presence, and broader friend graph work separate.
29. The mobile time-window filter slice of `Event Schedule Catalog Now/Next Follow-ups` was promoted as `3.4.84`; keep full catalog discovery redesign, native companion behavior, push/Discord/email delivery, cross-event identity, realtime presence, and broader friend graph work separate.
30. `Kavita Digital Library Integration` was promoted as `3.4.85`; keep metadata writeback, in-app/embedded reading, full import/sync, cross-provider digital-library abstractions, and reading-progress workflows separate.
31. The Kavita import/sync foundation, metadata mapping, and volume/chapter enrichment slices were promoted as `3.4.86`, `3.4.87`, and `3.4.88`; keep reader launch/progress discovery, metadata writeback, chapter-as-issue row fan-out, per-space Kavita administration, and shared provider abstractions as versionless backlog tasks until selected.
32. `Kavita External Reader Launch Contract` was promoted as `3.4.89`; keep embedded iframe reading, page streaming, reading progress sync, metadata writeback, and per-space Kavita administration separate.
33. `Kavita Reader and Progress Contract Discovery` was promoted as `3.4.91`; keep embedded iframe reading, page streaming, reading progress writeback, and per-space Kavita administration as separate backlog tasks until selected.
34. `Kavita Chapter-as-Issue Row Fan-out` was promoted as `3.4.92`; keep embedded reading, progress sync, metadata writeback, per-space Kavita administration, and shared provider abstractions separate until selected.
35. `Kavita Chapter-as-Issue Row Fan-out Implementation` was promoted as `3.4.93`; keep embedded reading, progress sync, metadata writeback, per-space Kavita administration, and shared provider abstractions separate.
36. `Kavita Workspace-Owned Integration Administration Contract` was promoted as `3.4.94`; keep implementation, embedded reading, progress sync, metadata writeback, and shared provider abstractions separate.
37. `Kavita Workspace-Owned Integration Administration Implementation` was promoted as `3.4.95`; keep embedded reading, progress sync, metadata writeback, special-chapter import, and shared provider abstractions separate.
38. `Kavita Metadata Writeback Contract` was promoted as `3.4.96`; keep actual writeback preview/apply UI, progress sync, external enrichment writeback, and shared provider abstractions separate.
39. `Kavita Metadata Writeback Preview and Diff` was promoted as `3.4.97`; keep actual writeback apply, progress sync, external enrichment writeback, locked-field override, and shared provider abstractions separate.
40. `Kavita Metadata Writeback Apply` was promoted as `3.4.98`; keep background sync, progress sync, external enrichment writeback, locked-field override, and shared provider abstractions separate.
41. `Kavita Writeback Field Selection UI` was promoted as `3.4.99`; keep background sync, progress sync, external enrichment writeback, locked-field override, and shared provider abstractions separate.
42. `Kavita Reading Progress Sync Contract` was promoted as `3.4.100`; keep actual progress UI/read implementation, progress writeback, embedded reading, page proxying, and shared provider abstractions separate.
43. `Kavita Read-Only Progress Visibility` was promoted as `3.4.101`; keep progress writeback, mark read/unread, embedded reading, page proxying, background polling, and shared provider abstractions separate.
44. `Kavita Progress Writeback and Page Proxy Reader` was promoted as `3.4.102`; keep mark read/unread, iframe/full embedded reader ownership, PDF/raw chapter file proxying, background polling, KOReader sync, and shared provider abstractions separate.
45. `Kavita Mark Read/Unread Contract` was promoted as `3.4.103`; keep runtime mark read/unread implementation, full embedded reader ownership, PDF/raw chapter file proxying, background polling, KOReader sync, and shared provider abstractions separate.
46. `Kavita Chapter Mark-Read Implementation` was promoted as `3.4.104`; keep series-wide mark read/unread, volume-wide mark read, chapter unread, full embedded reader ownership, PDF/raw chapter file proxying, background polling, KOReader sync, and shared provider abstractions separate.
47. `Kavita Chapter Unread Contract` was promoted as `3.4.105`; the reset-progress runtime proof was promoted as `3.4.106`; the explicit reset-progress implementation was promoted as `3.4.107`; reader-control polish was promoted as `3.4.108`; keep true chapter unread, full embedded reader ownership, PDF/raw chapter file proxying, background polling, KOReader sync, and shared provider abstractions separate.
48. `Plex PMS API Modernization Foundation` was promoted as `3.4.111`; the provider-discovery runtime proof was promoted as `3.4.112`; real-server provider discovery readback was promoted as `3.4.113`; Now Playing provider proof was promoted as `3.4.114`; Now Playing readback endpoint was promoted as `3.4.115`; Now Playing UI readback was promoted as `3.4.116`; real PMS Now Playing runtime proof was promoted as `3.4.117`; Now Playing Viewer was promoted as `3.4.118`; Now Playing Display Token was promoted as `3.4.119`; Now Playing Display Preferences was promoted as `3.4.120`; Plex Now Playing Vertical Poster Display was promoted as `3.4.121`; Plex Webhook and Ratings Sync Contract was promoted as `3.4.122`; Plex Webhook Receiver Administration Contract was promoted as `3.4.123`; Plex Webhook Receiver Processing and Import Enqueue Contract was promoted as `3.4.124`; Plex Single-Rating-Key Import Processing from Webhook Hints was promoted as `3.4.125`; Plex Webhook Import Hint Auto-Processor was promoted as `3.4.126`; Plex Webhook Existing Receiver Readback was promoted as `3.4.127`; Plex Watch-State Sync Cadence Contract was promoted as `3.4.128`; Plex Watched-State Apply Implementation was promoted as `3.4.129`; Plex Watched-State Scheduled Refresh was promoted as `3.4.130`; Plex Rating Readback Apply Implementation was promoted as `3.4.131`; Plex Watched-State Writeback Contract was promoted as `3.4.132`; Plex Watched-State Writeback Implementation was promoted as `3.4.133`; Plex Rating Writeback to Plex was promoted as `3.4.134`; Plex Writeback UI Controls was promoted as `3.4.135`; Plex Full-Library Reconciliation Contract was promoted as `3.4.136`; Plex Scheduled Reconciliation Preview Job was promoted as `3.4.137`; User Rating Scale Normalization was promoted as `3.4.138`; Temporary Reconciliation Review UI was promoted as `3.4.139`; Plex Reconciliation Auto-Sync and Conflict Review was promoted as `3.4.140`; Plex Reconciliation Full-Scan and Scheduler Automation was promoted as `3.4.141`; Plex Episode-Aware TV Sync and Writeback was promoted as `3.4.142`; Plex Reconciliation Conflict Review and Resolution was promoted as `3.4.143`; Plex Attach-Existing Conflict Resolution Contract was promoted as `3.4.144`; Plex Provider/API Import Parity Contract was promoted as `3.4.145`; Plex Provider Item-Listing API Discovery was promoted as `3.4.146`; Plex Real PMS Provider Item-Row Parity Proof was promoted as `3.4.147`; Plex Now Playing Multi-Session Display Polish was promoted as `3.4.148`; Plex Provider-Advertised Path Import Migration Contract was promoted as `3.4.149`; Plex Provider-Advertised Sections Root Runtime Migration was promoted as `3.4.150`; keep broad import rewrites separate.
49. `Kavita Comic Series Title Normalization and Issue Mapping` was promoted as `3.4.153`; `Kavita Comic Issue Coverage Guardrails` was promoted as `3.4.154`; `Kavita Numeric Comic Library Type Fan-out Fix` was promoted as `3.4.155`; `Kavita Chapter Issue Cover Proxy` was promoted as `3.4.156`; keep true chapter unread, embedded reader ownership, PDF/raw chapter file proxying, background polling, KOReader sync, repair of older already-imported rows, cover 404 recovery for missing Kavita source images, issue coverage audit, and shared provider abstractions separate.
50. `Barcode Scanner Backend Import API` was promoted as `3.4.157`; keep native scanner UI changes, public lookup exposure, bulk scanning queues, and frontend-mediated scanner flows separate.

### Backlog Item: Kavita True Chapter Unread Runtime Support
**Type:** Task
**Tags:** `kavita`, `reading-progress`, `read-state`, `comics`

**Goal:** Add real chapter unread behavior only if Kavita exposes a safe runtime contract for reversing chapter read state.

**Why this work exists**
- The first Kavita read-state work proved chapter mark-read and reset-progress behavior.
- True unread remains separate because the available runtime behavior needs proof before exposing UI that claims to reverse read state.

**Scope**
- Re-probe Kavita runtime behavior for chapter unread or equivalent reverse-read semantics.
- Add backend support only for a verified, chapter-scoped operation.
- Keep reset-progress behavior distinct from true unread in API and UI copy.
- Preserve workspace-owned Kavita credential boundaries and secret-free readback.

**Acceptance Criteria**
- Runtime smoke proves the exact Kavita call used for unread behavior.
- The UI does not label reset-progress as unread.
- If Kavita does not expose a safe operation, the slice closes with documented unsupported behavior instead of adding a misleading control.

### Backlog Item: Kavita Embedded Reader Ownership and File Proxying
**Type:** Deferred milestone
**Tags:** `kavita`, `reader`, `proxy`, `pdf`, `comics`, `books`

**Goal:** Decide whether collectZ should own a fuller embedded Kavita reading experience beyond current launch/page-control behavior.

**Scope**
- Evaluate full iframe ownership, chapter page proxying, PDF/raw chapter file proxying, and browser security constraints.
- Keep external Kavita launch behavior intact.
- Keep reading progress writeback explicit and user-controlled.
- Avoid exposing Kavita credentials, download URLs, or raw file paths to the frontend.

**Acceptance Criteria**
- The reader ownership boundary is documented.
- Any proxy endpoint is authenticated, workspace-scoped, and secret-free in browser-visible payloads.
- Existing external launch and page-control behavior keep working.

### Backlog Item: Kavita Background Progress Polling and KOReader Sync
**Type:** Deferred milestone
**Tags:** `kavita`, `sync`, `progress`, `koreader`, `background-jobs`

**Goal:** Explore recurring read-progress sync from Kavita and possible KOReader interoperability without making foreground import flows heavier.

**Scope**
- Define safe polling cadence and workspace ownership rules.
- Track progress changes without creating noisy writeback loops.
- Evaluate KOReader sync inputs and conflict behavior separately from Kavita-native progress.
- Keep manual import/sync and explicit progress writeback behavior intact.

**Acceptance Criteria**
- Background polling has clear cadence, ownership, and failure behavior.
- Progress conflicts are observable and do not silently overwrite newer user state.
- KOReader sync is represented as a separate provider path if it proves viable.

### Backlog Item: Kavita External Enrichment Writeback and Locked-Field Overrides
**Type:** Deferred milestone
**Tags:** `kavita`, `metadata`, `writeback`, `metron`, `google-books`, `enrichment`

**Goal:** Extend Kavita metadata writeback beyond manual field selection by safely using external enrichment sources and explicit locked-field decisions.

**Scope**
- Compare collectZ-enriched metadata from comics/books providers against Kavita fields.
- Add explicit locked-field override decisions before changing Kavita-owned metadata.
- Keep preview/diff and manual apply behavior as the required safety layer.
- Avoid automatic background writeback until conflicts and ownership are well understood.

**Acceptance Criteria**
- External enrichment candidates are shown with provenance before writeback.
- Locked Kavita fields require an explicit user override.
- Writeback remains auditable and workspace-scoped.

### Backlog Item: Kavita Special-Chapter Import Handling
**Type:** Task
**Tags:** `kavita`, `imports`, `comics`, `metadata`

**Goal:** Handle Kavita special chapters, annuals, one-shots, and non-standard issue numbering without corrupting normal series or chapter-as-issue rows.

**Scope**
- Identify Kavita chapter records that do not map cleanly to ordinary issue numbers.
- Preserve source identity and title metadata for specials.
- Keep normal series-level and opt-in chapter-as-issue imports stable.
- Avoid broad external comic registry matching in this first slice.

**Acceptance Criteria**
- Special chapters can be imported or skipped with clear readback.
- Non-standard numbering does not collapse into issue `1` or overwrite standard issue rows.
- Repeat sync remains idempotent.

### Backlog Item: Playnite Game Library Intake
**Type:** Deferred milestone
**Tags:** `games`, `playnite`, `imports`, `providers`, `digital-library`, `sync`
**Status:** Active backlog; not yet promoted or versioned.

**Goal:** Use Playnite as the preferred source for digital game library intake instead of building separate direct syncs for each storefront or platform.

**Why this work exists**
- Playnite already aggregates many PC and console-adjacent game sources through its library model and extension ecosystem.
- Direct collectZ syncs for Steam, GOG, Epic, Xbox, PlayStation, Ubisoft, Battle.net, itch.io, Amazon, Humble, Rockstar, and similar services would duplicate fragile provider-specific auth and API work.
- A Playnite-first path lets collectZ focus on collection ownership, metadata, review, and repeat import behavior while treating Playnite as the user-managed game-library aggregator.

**Intent**
- Make Playnite the canonical digital game intake bridge for collectZ.
- Avoid adding direct syncs for services that Playnite already covers unless a future milestone proves Playnite cannot support a required use case.
- Preserve source/provider identity so repeat imports update existing game rows cleanly.

**Current state**
- collectZ supports games as a library type, but there is no dedicated digital game library intake workflow.
- The backlog has shared provider/import abstraction work, but no Playnite-specific plan.
- Playnite source and extension documentation suggest practical options for export/import or a lightweight collectZ companion extension.

**Scope**
- Start with Playnite export/import support before building a live companion extension.
- Accept a Playnite-exported library file or documented payload shape.
- Normalize game rows with title, platform/source, provider identity, ownership/install status when available, artwork metadata, release/year metadata, tags/categories, and source links.
- Match repeat imports by stable Playnite/source identifiers before falling back to title/platform matching.
- Surface import results with created, updated, skipped, duplicate, and needs-review counts.
- Keep conflicts reviewable rather than silently overwriting uncertain existing rows.

**Candidate subtasks**
- Inspect Playnite export formats and extension APIs to choose the first supported intake shape.
- Define collectZ's Playnite import contract and OpenAPI request/response shapes.
- Add backend parsing, normalization, dedupe, and update behavior for Playnite game rows.
- Add a compact Import UI path for Playnite files or payloads.
- Add tests for first import, repeat import, changed metadata, missing identifiers, duplicate candidates, and unsupported rows.
- Later: evaluate a Playnite companion extension that can push library snapshots to collectZ without manual export/import.

**Out of scope**
- Do not build direct Steam, Xbox, PlayStation, GOG, Epic, Ubisoft, Battle.net, itch.io, Amazon, Humble, or Rockstar syncs in this task.
- Do not implement storefront auth scraping or launcher credential storage.
- Do not build price tracking, achievement sync, playtime sync, or install-state automation in the first slice.
- Do not require Playnite to replace manually entered physical game records.

**Acceptance Criteria**
- The backlog clearly names Playnite as the preferred digital game library intake source.
- A future implementer can tell that direct provider syncs are intentionally deferred/avoided.
- The first promoted slice has a concrete path: Playnite export/import, stable identity, repeat updates, conflict readback, and UI import entry.
- Existing games remain manually manageable even if no Playnite source is connected.

### Backlog Item: Artwork Edition Registry and Valuation Enrichment
**Type:** Deferred milestone
**Tags:** `artwork`, `prints`, `valuation`, `edition-series`, `metadata`

**Goal:** Build on item-local numbered print metadata with optional enrichment for edition-series details, external registries, certificates, and valuation providers.

**Scope**
- Explore whether numbered print runs can be linked to a reusable edition-series concept without making manual art entry heavier.
- Evaluate external print registries or certificate/provenance sources where available.
- Add valuation-provider enrichment only when provenance and confidence can be shown clearly.
- Keep current per-item print number, print run, signed state, and medium entry intact.

**Acceptance Criteria**
- Existing item-local print metadata continues to work without external enrichment.
- Any external edition or valuation data includes source/provenance readback.
- Certificate or registry data never silently overwrites user-entered art details.


### Backlog Item: Phased Apple Apps and Mac Standalone Distribution
**Type:** Deferred product and distribution program
**Tags:** `apple`, `ios`, `ipados`, `macos`, `tvos`, `openapi`, `releases`, `contract`, `containerization`
**Status:** Mac server-connected foundation moved to roadmap `3.34.0` on 2026-12-02; iPhone/iPad, Mac standalone, and Apple TV remain unscheduled. No later-phase runtime compatibility is certified by this entry. Supersedes the separate-repository assumption in the former Apple Platform App Contract Publishing item while retaining its versioned API-contract requirements.

**Goal:** Offer easy-to-install CollectZ clients for Mac, iPhone, and iPad connected to an existing server, followed by optional Mac standalone operation and a focused Apple TV client.

**Architecture and ownership**
- Keep the Apple application in this repository, provisionally under `apps/apple/`, with an Xcode project and shared Swift packages where useful. A separate product repository is not required.
- Reuse the existing web interface through `WKWebView` on Mac, iPhone, and iPad initially. Swift owns the native shell, connection settings, and selected device integrations; a full SwiftUI rewrite is not the assumed destination.
- In server-connected mode, load the chosen server's interface so frontend and backend versions stay paired. The existing server remains authoritative for authentication, workspace/library authorization, data, integrations, and business rules. Clients never connect directly to PostgreSQL or need local containers in this mode.
- Keep the existing backend and PostgreSQL for Mac standalone mode using Apple's Containerization tooling/framework on supported Apple silicon/macOS versions. Validate exact requirements when that phase is selected. Mobile and Apple TV clients do not run Linux containers.
- Build a native SwiftUI interface for tvOS because the web-view approach is unavailable there; share API models and connection behavior where practical.
- Produce separate macOS, iOS/iPadOS, and tvOS builds from the shared project. Evaluate signing, entitlements, notarization, TestFlight/App Store distribution, and universal purchase explicitly; do not assume the standalone runtime can ship through every distribution channel.

**Phased scope and exit criteria**

1. **Remaining server-connected iPhone/iPad apps**
   - Build on the Mac foundation selected in roadmap `3.34.0`; the native Mac shell, saved connections, WebKit partitions, desktop navigation, and desktop file panels are owned there rather than duplicated here.
   - Add the iOS/iPadOS app build and shared connection components. Verify HTTPS trust, login/logout, cookies, CSRF, expiry, reauthentication, supported external authentication redirects, and workspace/library boundaries on mobile without weakening server security.
   - Adapt the existing web frontend for touch, safe areas, keyboard behavior, mobile file selection/uploads, downloads, accessibility, and app suspension/resume. Bound optional camera/share-sheet features to selected workflows.
   - Exit: signed test builds on iPhone and iPad can connect, authenticate, browse, and perform representative authorized edits/uploads; switching servers isolates sessions/data, and unreachable or unsupported servers produce actionable errors.

2. **Mac standalone mode using Apple containers**
   - Add an explicit local-collection option alongside saved remote connections; keep the two modes and their data separate without implying synchronization.
   - Reuse matching frontend/backend OCI images and PostgreSQL. Implement networking, readiness, separate migration/provisioning, non-owner database access, start/stop, sanitized logs, and crash recovery in the launcher; do not assume Docker Compose runs unchanged on Apple's runtime.
   - Store database, uploads, and configuration outside the application bundle; generate secrets securely and protect key material without leaking it into diagnostics.
   - Add version-pinned update manifests, pre-update backups, migration failure recovery, and explicit export/import covering database, uploads, and required encryption keys. Preserve data across app replacement and document uninstall behavior.
   - Exit: a supported clean Mac can install and launch a local collection without manually managing Docker; data survives restart/update, backup/restore and migration failure recovery are demonstrated, and local/remote switching keeps collections separate.

3. **Apple TV client**
   - Build native collection browsing, cover galleries, search, and item details using the existing server API and remote/focus navigation.
   - Define TV-appropriate authentication/pairing without exposing credentials; preserve permissions and exact workspace/library scope.
   - Treat full editing/admin tools and media playback as separate decisions. Collection browsing does not imply a Plex replacement or new playback capability.
   - Exit: a signed tvOS test build can authenticate, browse/search the correct collection, display details, recover from connection/session loss, and work with the physical remote and accessibility controls.

**Build alignment and API-contract work**
- Keep `backend/openapi/openapi.yaml` as the source-of-truth API contract and publish a pinned, versioned contract artifact on tagged backend releases for native clients and other consumers.
- Define supported client/server versions or capabilities, clear incompatibility handling, and native model generation/validation before API-backed screens ship. Support older self-hosted releases within a documented range rather than requiring lockstep upgrades.
- Retain existing GHCR image publishing. Standalone manifests pin compatible frontend/backend images and the PostgreSQL major version instead of following `latest` blindly.
- Add Apple build/signing jobs and focused simulator/device checks alongside existing CI. Re-run relevant backend/API, RBAC, browser, migration, and runtime gates when those surfaces change; retain Docker-first verification of the canonical development stack.
- Keep native-shell releases independently versionable while recording the supported server range and standalone runtime version. Document signing ownership, distribution prerequisites, expected artifacts, and upgrade/recovery evidence for each promoted phase.

**Out of scope**
- No backend rewrite in Swift, replacement of PostgreSQL with SwiftData/Core Data, or automatic migration to a fully native interface.
- No offline replica, queued remote edits, bidirectional local/server synchronization, conflict resolution, or iCloud data sharing. Offline features need their own ownership and synchronization design.
- Recording this plan does not authorize implementation, a parallel development stack, a release assignment, or delivery-date commitments.

**Acceptance Criteria**
- Move each selected phase into a numbered roadmap milestone; leave unscheduled phases here.
- Complete the selected server-connected Mac foundation and remaining iPhone/iPad clients before Mac standalone mode, followed by Apple TV, with each phase exit criterion demonstrated before closeout.
- Preserve one backend/business-rule implementation and reuse the web interface wherever planned, with explicit native-only scope and compatibility evidence.
- Users can distinguish local and remote collections, understand where data lives, and update or transfer standalone data safely without an implied synchronization promise.
- API contracts, release manifests, platform documentation, signed builds, and relevant regression/recovery evidence stay aligned for each selected phase.

### Backlog Item: Canonical Public Core and Platform Extraction
**Type:** Deferred infrastructure milestone
**Tags:** `public-repo`, `open-source`, `platform-extraction`, `cairn`, `ci`, `security`, `docs`, `subscription-readiness`
**Priority:** `P1`; continue through bounded API-contract and dead-surface cleanup slices after P0 security/ownership work where dependencies overlap.
**Status:** The canonical public-source transition and Core-side platform extraction are complete. Cairn recovery, security, and its standalone UI are owned by the Cairn repository. Any future Core compatibility work must be a bounded patch-level revision within the active Core minor line; the exact version remains unscheduled until a concrete Cairn slice is promoted.

**Goal:** Make collectZ the canonical public open-source Core repository again, retire the generated mirror workflow, and extract SaaS/platform behavior into a separate service named `cairn`.

**Why this work exists**
- The generated public mirror model conflicts with the goal of making collectZ genuinely open source.
- Public workflows, CI, CodeQL, dependency review, and source-level safety should run against the canonical source repository.
- SaaS/platform behavior needs a cleaner module boundary so collectZ Core can stay self-hostable and public.
- The platform service can begin privately while extraction and review are in progress, then become public after the boundary is clean.

**Intent**
- Treat collectZ as the public, self-contained Core app for homelab/self-hosted collection management.
- Treat `cairn` as the platform control plane required for the full SaaS/platform product: email-first routing, platform admins, workspace/Core instance directory, support workflows, platform docs, and platform API contracts.
- Keep Core runnable without `cairn`.
- Use API-only integration from `cairn` to collectZ in v1.
- Design `cairn` for many Core app instances, while allowing v1 to deploy one Core stack plus one platform service.

**Current state**
- The old public mirror repository has been archived or renamed, and the canonical collectZ source repository is now public.
- The active source tree has removed the public export builder, public export validator, public export manifest, generated compose script, and `public-mirror/` automation.
- Active GitHub workflows now provide the public-source CI posture: backend tests, frontend build, OpenAPI validation, Docker build/publish, CodeQL, dependency audit/watch, secret scan, runtime smoke, browser regression, and image security/SBOM gates.
- `docs/architecture/public-core-platform-extraction-plan.md` records the extraction plan, current progress, and remaining `cairn`/Core split boundaries.
- The current homelab/platform edition boundary identifies backend bridge candidates that should stay in Core only when they are Core operation contracts for `cairn`.

**Completed scope**
- Archived or renamed the old public mirror repository before promoting the canonical source repository.
- Promoted the canonical collectZ repository publicly.
- Removed active mirror-model scripts, generated manifests, generated compose behavior, workflow references, and package commands.
- Replaced the old mirror workflow with public-source CI on the canonical repository.
- Created private-first `cairn` with its own service, database, OpenAPI, health/config surface, CI, platform directory model, and email-first routing contract.
- Moved platform docs/metrics, support queue APIs, global workspace/member administration, platform settings diagnostics, platform activity, and platform operations readbacks to `cairn` or blocked their old Core routes.
- Removed the old unreachable Core handlers/modules and obsolete smoke coverage for support request APIs, platform docs/metrics, global admin spaces/users/email-delivery, and platform-only integration diagnostics after confirming those paths are blocked or owned by `cairn`.
- Removed the Core-hosted platform frontend shells, platform bridge API routing, `VITE_PLATFORM_API_URL` frontend runtime wiring, embedded support request UI, dormant platform email/analytics settings controls, frontend support-session plumbing, support-session banner, platform Help Admin copy, and stale workspace-manager browser shell coverage tied to moved global workspace/user administration routes.
- Kept Core OpenAPI focused on Core/self-host APIs by removing the moved platform paths.

**Remaining 3.x closeout scope**
- Keep historical release notes intact, but clean up active roadmap/backlog/architecture text when it still describes the retired mirror model as current work.
- Remove or quarantine dead/unreachable backend platform route code from Core after each route is confirmed blocked or moved. No known executable diagnostic/platform-admin dead handlers remain after the latest pass; continue checking per route before any future removals.
- Keep service-account key storage and `/api/auth/service-account-keys` management in Core as Core API key / machine-token support.
- Keep support-session and scoped workspace APIs in Core unless `cairn` needs a cleaner documented operation bridge.
- Continue using documented Core APIs only for `cairn`; do not share collectZ internals or database access.
- Keep paired-service compose examples and Core/`cairn` network configuration out of the public Core repository; document those in `cairn` only.
- Keep Core runtime, homelab smoke, public-source CI, and `cairn` platform contracts aligned after each remaining extraction slice.
- If Cairn needs a Core change, promote only the smallest compatibility interface as a patch-level Core revision: a non-secret Cairn navigation URL, a documented Core operation, or a narrowly reviewed handoff adapter. Select its exact semver only when scheduled rather than assigning one from backlog.

**Related Cairn-owned hosted workspace program**
- The Cairn repository's `docs/backlog.md` is the single source of truth for the unified hosted workspace lifecycle, passwordless customer portal, per-workspace Core fleet, infrastructure/envelope encryption, deployment orchestration, and legacy production split-migration program.
- That program is unscheduled behind active `3.28.0` and already-queued `3.28.1`; it is not part of either milestone. Cairn P0 containment remains an immediate security prerequisite while broader product work waits.
- Core participation is limited to separately promoted patch-revision interfaces that may include instance identity/readiness, public-base or reserved-path compatibility, owner activation/recovery, support grants, workspace-scoped export/import, entitlement readback, and migration validation.
- The current production deployment contains two independently owned, mutually isolated workspaces plus test/incidental accounts requiring a read-only ownership inventory before any split or cleanup. Do not infer database separation from container-volume layout and do not delete test-looking accounts without evidence and explicit approval.

**Out of scope**
- Do not rewrite repository history unless a separate secret-exposure review requires it.
- Do not implement billing or subscription enforcement in this transition.
- Do not make `cairn` required for self-hosted collectZ Core.
- Do not let `cairn` patch collectZ source or write directly to the collectZ database in v1.
- Do not move Cairn UI, authentication, sessions, roles, directory state, deployment topology, or platform workflows back into Core.
- Do not expand an active Core feature milestone to carry the Cairn recovery program; Core participation remains revision-sized and independently releasable.

**Acceptance Criteria**
- collectZ remains public as the canonical source repository.
- The old generated mirror workflow is absent from active scripts, docs, package commands, and workflows.
- collectZ Core runs without `cairn`.
- Public CI validates Core source, contracts, builds, runtime behavior, dependency/security checks, and image/SBOM gates.
- `cairn` owns platform API/docs/metrics/admin/support surfaces that have moved out of Core.
- `cairn` can model one configured Core instance and route users by email.
- Core users authenticate in Core; platform admins authenticate in `cairn`.
- Support access is explicit, audited, and time-bound.
- Any required Core compatibility change ships as a bounded patch-level revision and leaves the Cairn product implementation in Cairn.
- Core compatibility preserves self-hosted operation, current workspace isolation, scheduled jobs without interactive login, and independently verifiable workspace export/restore.
- Remaining work is tracked as concrete Core/`cairn` extraction slices, not as a broad public-repository transition.

### Backlog Item: Privacy Data Requests and Verified Data Disposition
**Type:** Deferred milestone — low priority until public SaaS release planning
**Tags:** `privacy`, `data-requests`, `export`, `correction`, `erasure`, `retention`, `saas-readiness`

**Goal:** Give a person and the responsible CollectZ operator a truthful, auditable way to identify, export, correct, restrict, and dispose of data associated with that person before CollectZ is offered as a public SaaS product.

**Release-intent boundary:** Pair selection of this backlog item with public SaaS release intent. It is not required for ordinary self-hosted use, and the current public privacy policy must continue to disclose that comprehensive verified erasure is not yet available until this work is complete. Public SaaS launch planning must promote this item into the numbered roadmap rather than treating a support mailbox or manual database work as sufficient implementation.

**Relationship to existing work:** This item owns the end-to-end data-request contract and verification evidence. `Personal Workspace Offboarding, Archive Retention, and Recovery` owns account/workspace lifecycle, recovery windows, and Core/Cairn execution boundaries. Implement them together where deletion or anonymization depends on workspace offboarding, without duplicating lifecycle state or retention workers.

**Scope**
- Build and maintain a processing inventory covering account/profile fields, authentication and session records, personal API and service credentials, memberships, collection and event content, capture batches, source observations, identifiers, provenance, jobs, activity/audit records, uploads, generated exports, operational logs, metrics labels, support metadata, and backups.
- Define which system is the controller/operator for hosted Cairn, hosted Core, and independently self-hosted Core data, including where a request must be redirected to an instance operator.
- Add authenticated request types for access, portable export, correction, restriction, membership removal, account closure, and deletion/anonymization, with identity verification appropriate to the request risk.
- Provide request receipt, status, cancellation where applicable, operator review, completion, denial/partial-completion reasons, and non-secret audit evidence without copying requested personal data into the request log.
- Map every inventory category to a supported disposition: delete, anonymize, detach, retain with justification, expire by policy, or declare outside CollectZ control.
- Revoke sessions, extension-scoped tokens, personal/service credentials, password-reset and verification tokens, and provider secrets when account erasure reaches its irreversible phase.
- Distinguish removal of membership or account credentials from disposition of workspace content, provenance, audit/security evidence, logs, uploads, and backups.
- Define backup retention and an erasure ledger or equivalent restore-time mechanism so restoring an older backup does not silently make erased identities active again.
- Give self-hosted operators documented commands and UI/API controls that produce the same disposition report without requiring Cairn.
- Keep the public privacy policy, in-product disclosures, request UI, operator runbook, and actual retention configuration generated from or checked against the same reviewed data inventory.

**Acceptance Criteria**
- A request produces a versioned inventory report showing every in-scope storage category, selected disposition, execution result, retained-data reason, and responsible operator without exposing secrets or unrelated users' data.
- Access/export returns the requester's supported data in a documented portable format and excludes sibling-workspace data.
- Correction and restriction requests have explicit supported-field and lifecycle behavior rather than untracked manual edits.
- Verified deletion/anonymization removes active credentials and personal data eligible for erasure while preserving necessary workspace integrity through reviewed anonymization or detachment rules.
- Workspace content is never described as erased merely because membership, credentials, or the primary user row was removed.
- Upload, log, audit/provenance, and backup handling is tested explicitly; retained categories disclose their reason and retention boundary.
- A restore rehearsal proves erased accounts cannot silently regain active credentials, memberships, or direct identifiers.
- Self-hosted and hosted responsibility boundaries are visible to the requester before submission.
- Browser, API, worker, migration/restore, and operator-runbook tests cover request intake, verification, export, correction, cancellation, partial completion, final disposition, and cross-workspace isolation.
- Only after these checks pass may the public policy replace the current limitation disclosure with a claim of comprehensive verified erasure.

### Backlog Item: Personal Workspace Offboarding, Archive Retention, and Recovery
**Type:** Deferred milestone
**Tags:** `workspace`, `lifecycle`, `retention`, `recovery`

**Goal:** Define the SaaS account and workspace offboarding path for personal workspaces.

**Ownership note:** Cairn owns hosted customer cancellation, subscription state,
provisioning/deployment lifecycle, and the retention clock. Core owns the
workspace-scoped export, archive, restore, anonymization, and erasure operations
that Cairn invokes through documented, revision-sized interfaces. Self-hosted
Core retains a complete local offboarding path without Cairn.

**Scope**
- Separate workspace membership removal from account/workspace offboarding.
- Keep ordinary workspace admin actions limited to `Remove from Workspace`.
- Use an inactive/archive lifecycle instead of immediate hard deletion by default.
- Define recovery behavior when the same user later re-registers.
- Preserve content attribution even if the original account no longer exists.
- Define retention classes for account data, auth/session records, invite records, email/password-reset tokens, activity/audit rows, support/session metadata, export artifacts, uploads, backups, and personal workspace content.
- Add lifecycle state to the user/personal-workspace model, including deletion request, scheduled deletion, archive, anonymization, and completed erasure states.
- Add a retention worker or scheduled command that purges expired auth/session/token records, transitions personal workspaces through the retention windows, removes upload binaries, and records non-secret erasure evidence.
- Separate shared-workspace integrity from personal account erasure by anonymizing deleted users in shared content instead of deleting shared workspace records owned by other members.
- Define backup and export handling so live deletion does not promise impossible instant removal from retained backups, and restored systems do not silently resurrect erased users.
- Provide export-before-delete, cancel-within-window, and admin review affordances before permanent erasure.

**Acceptance Criteria**
- Workspace admins remove members from shared workspaces without deleting shared content.
- Personal workspace offboarding uses a documented inactive/archive/deletion lifecycle.
- Re-registration with the same email can recover an archive-eligible personal workspace during the retention window.
- The `0-30 / 31-90 / 91+ day` retention behavior is documented, implemented, and auditable.
- Retention limits are configured and enforced for sessions, invites, verification/reset tokens, audit/activity logs, support metadata, generated exports, and deleted personal workspace data.
- Full deletion/anonymization removes account credentials, active sessions, tokens, provider secrets, personal workspace content, and upload binaries while preserving shared workspace referential integrity.
- Activity/audit trails keep only the minimum defensible evidence after erasure, with email/name/IP/detail fields removed or anonymized where the policy requires.
- Backup-retention behavior is documented clearly, including the window in which erased data may remain in encrypted backups and the restore procedure needed to avoid reintroducing erased accounts.
- Browser/API/admin tests cover deletion request, cancellation during recovery, archive transition, final purge, same-email recovery during the allowed window, and shared-workspace attribution after erasure.

### Backlog Item: Optional Build: Cost Model and Billing Readiness
**Type:** Deferred milestone
**Tags:** `cost-model`, `billing`, `hosted`, `metering`

**Goal:** Prepare a data-backed cost model before any hosted subscription offering.

**Scope**
- Add usage metering primitives for provider calls, sync jobs, and storage.
- Build a cost estimation model with low, mid, and high bands.
- Add a read-only admin cost estimate view for hosted-mode planning.
- Define deployment profiles for self-hosted and hosted subscription usage.
- Document break-even and guardrail thresholds for enabling paid integrations by default in hosted mode.

**Acceptance Criteria**
- Cost estimates can be generated from real usage telemetry.
- Top cost drivers are visible and attributable.
- The self-hosted profile remains fully functional with paid-provider integrations disabled.

### Backlog Item: Subscription Entitlement Contract and Tier Model
**Type:** Deferred milestone
**Tags:** `subscriptions`, `entitlements`, `billing`, `license`, `hosted`
**Status:** Active backlog; not yet promoted or versioned. Hosted customer,
payment, subscription, invoice, and plan-assignment ownership has moved to the
Cairn-owned unified hosted workspace program. Core retains only local
entitlement projection, enforcement, usage readback, and self-hosted behavior.

**Goal:** Define the Core entitlement contract that a future Cairn-owned hosted
subscription can project into one workspace without making Core dependent on
Cairn for startup or ordinary self-hosted use.

**Why this work exists**
- collectZ needs a free tier that remains useful forever and at least one paid tier that unlocks heavier capabilities.
- The first subscription slice should be an entitlement/license contract, not Stripe checkout or live payment collection.
- The existing `platform` / `homelab` product-edition boundary is a shell/runtime boundary, not a subscription tier model, and must not be reused as Free vs Paid.
- Individual users should work from a normal user license that hides platform/admin capabilities regardless of tier.

**Tier intent**
- Free should support real personal collection work: manual collection management, Dashboard, Wishlist, Loans, Activity, basic review surfaces, manual add/edit, manual image upload, manual CSV/import paths where cost is local, barcode/ISBN lookup and scanner intake with conservative usage tracking, basic low-cost provider lookup, and export/portability trust features.
- Paid should focus first on automation: scheduled provider syncs, Apple/iTunes price watch automation, future Playnite automation, background enrichment jobs, cover/metadata refresh, valuation refresh, OCR/photo/capture automation beyond basic barcode capture, advanced/batch review helpers, duplicate automation, collection-health automation, and higher soft limits for storage, provider calls, sync frequency, and capture processing.
- Future paid tiers may add collaboration/team features, but collaboration should not be the first paid boundary.

**Intended first implementation slice**
- Add a local license/entitlement projection keyed to the canonical workspace UUID; Cairn remains authoritative for hosted customer, billing email, payment, subscription, and plan assignment.
- Give every workspace a default `free` entitlement projection when no hosted plan is attached.
- Keep payment-provider customer, subscription, invoice, current-period, and payment-status identifiers in Cairn rather than copying them into Core.
- Add a backend entitlement registry with named capabilities such as:
  - `automation.provider_sync`
  - `automation.price_watch`
  - `automation.ocr`
  - `automation.valuation_refresh`
  - `review.advanced_queue`
  - `limits.storage.soft`
  - `limits.provider_calls.soft`
- Add authenticated license readback through a workspace-level endpoint such as `GET /api/workspace/license`.
- Return plan key, status, billing email, entitlements, soft-limit usage, and upgrade-readable reasons.
- Add enforcement helpers so paid automation endpoints can return a clear `upgrade_required` response when blocked.
- Keep manual features available on Free.
- Track usage for cost modeling, but do not hard-block soft limits in the first slice except for explicitly paid automation.
- Add Account/Settings UI readback for current plan, included automation, and locked automation.
- Ensure subscription state never exposes platform/admin menus, labels, or controls.

**Payment-provider follow-up**
- Keep the payment provider selection open until the Cairn program is promoted.
- Implement checkout, customer billing portal, invoices/receipts, and webhook-driven subscription status in Cairn only after the Core entitlement contract exists.
- Do not add live checkout, payment-provider customer records, a billing portal, or payment webhooks to Core.

**Related work**
- `Optional Build: Cost Model and Billing Readiness` should remain related but separate. Cost modeling can use entitlement/usage data later, but it is not required before the entitlement contract is defined.
- `Personal Workspace Offboarding, Archive Retention, and Recovery` should inform future paid cancellation, retention, and recovery behavior.

**Acceptance Criteria**
- Backlog and roadmap clearly distinguish subscription tiers from product editions/platform capabilities.
- A future implementation can add Free and Paid readback without exposing platform/admin surfaces.
- Free remains a useful personal collection tier rather than a short trial.
- Paid is defined around automation and cost-bearing work first.
- Payment-provider selection and collection remain Cairn-owned later work.

### Backlog Item: Plex True Sync Workflow
**Type:** UI/UX and sync workflow refinement
**Tags:** `plex`, `sync`, `imports`, `webhooks`, `ratings`, `activity`, `workflow`
**Status:** Active plan; the workflow UI and controls shipped across `3.20.0` through `3.20.9`, and the documented multipart receiver plus active inbound event processing has been promoted as `3.24.3`.

**Goal:** Turn Plex from a long settings surface into a true sync workflow with clear setup, sync, webhook, and advanced diagnostics areas.

**Current state**
- The detailed plan lives in [52-Plex-True-Sync-Workflow-Plan.md](52-Plex-True-Sync-Workflow-Plan.md).
- `3.20.0` begins the UI restructure by removing the separate operating-model explainer and splitting Plex settings into `Setup`, `Sync`, `Webhook`, and `Advanced`.
- `3.20.1` persists automatic Plex reconciliation sync enablement, interval, and default scan limit.
- `3.20.2` validates Plex webhook receiver setup and records latest validation readback.
- `3.20.3` shows selected Plex libraries and media types before queuing initial import work.
- `3.20.4` improves workspace activity summaries for Plex imports, webhooks, and webhook processing.
- `3.20.5` adds status and match-reason filters to Plex reconciliation conflict review.
- `3.20.6` adds explicit rating and watched-state writeback opt-ins, hides disabled drawer actions, and blocks direct writeback API calls while disabled.
- `3.20.7` surfaces watched-state/rating readback refresh status and manual run controls in Plex Sync.
- `3.20.8` persists watched-state/rating readback refresh enablement, interval, and max-items settings while preserving env overrides.
- `3.20.9` moves Plex conflict review match-reason filtering into the backend query and returns reason counts for the current status.
- `3.24.3` accepts Plex's documented multipart webhook delivery, queues new-title/watched/rating events durably, applies watched/rating readback automatically, records delivery failures, and activates scheduled inbound fallbacks for configured Plex connections.
- Existing Plex import, reconciliation, provider discovery, and webhook behavior remains intact.

**Remaining subtasks**
- Persist sync cadence and expose it from the Sync section. Completed in `3.20.1`.
- Add an initial import flow that makes selected libraries and media types explicit before queuing work. Completed in `3.20.3`.
- Add webhook setup validation and reachability readback. Completed in `3.20.2` for receiver existence and local-only host warning readback.
- Add scheduled pull sync controls for new items, watched state, and rating readback. Library reconciliation cadence completed in `3.20.1`; watched-state/rating readback refresh status and manual run completed in `3.20.7`; persisted readback refresh cadence completed in `3.20.8`.
- Add explicit opt-in writeback controls for ratings and watched state. Completed in `3.20.6`.
- Add activity entries for import, sync, webhook, and writeback outcomes. Existing Plex event readability improved in `3.20.4`; add new backend activity only when new scheduler/writeback controls are promoted.
- Accept and process real Plex multipart webhook deliveries for new titles, watched state, and ratings. Promoted as `3.24.3`.
- Add reconciliation review filters for Plex conflicts, skipped items, and provider errors. Conflict review status and initial match-reason filters completed in `3.20.5`; server-backed match-reason filtering and counts completed in `3.20.9`.

**Acceptance Criteria**
- Plex setup, sync, webhook, and advanced diagnostics have distinct, compact surfaces.
- The UI teaches the operating model through control placement and readback instead of a separate explanatory panel.
- Writeback remains explicit and opt-in.
- Future Plex sync work points to the true-sync plan instead of reopening broad completed Plex modernization work.

### Backlog Item: Imports and Sync Cadence Expansion
**Type:** Deferred milestone
**Tags:** `imports`, `csv`, `calibre`, `kavita`, `metron`, `sync`
**Status:** Active supporting backlog for non-Plex provider cadence and import domains outside the staged media contract. Supported-media CSV templates are promoted to `3.33.10`; truthful non-Plex cadence readback and Metron collection health are promoted to `3.33.11`; Plex broad modernization remains closed and new Plex workflow refinements are tracked separately.

**Goal:** Expand import templates and synchronization cadence controls across the supported non-Plex import sources.

**Parent product workflow**
- Treat this item as the parser/template/cadence capability track under `Import Workspace, Source Health, and Staged Review`, not as authority for another parallel Import page.
- Promote selected templates and cadence controls into the roadmap with the corresponding File Import or Connected Sources slice, and remove the promoted scope from this item instead of copying it.

**Current state**
- Plex import/reconciliation/scheduler/writeback modernization work is closed and should not be reopened under this broad item. New Plex workflow refinements belong in `Plex True Sync Workflow`.
- Kavita has substantial import/sync behavior, issue fan-out, covers, progress, writeback, and workspace-owned administration, but still has separate backlog for special chapters, background progress polling, and shared provider abstraction.
- Barcode/ISBN scanner API and Capture Inbox paths exist.
- Multiple type-specific CSV templates and non-Plex cadence controls are not yet formalized as a shared import operating model.

**Promoted scope**
- Roadmap milestone `3.33.10` owns downloadable staged-import templates for games, movies/TV, audio, and books/comics, plus the backward-compatible mixed-media template.
- Roadmap milestone `3.33.11` owns read-only provider-specific cadence descriptions for current collection sources and Metron collection activity in Connected Sources.

**Remaining scope**
- Define import/template contracts for events and non-media collectibles against their actual canonical models instead of representing them as unsupported media types.
- Define cadence for updates from:
  - Calibre
  - Kavita
  - Metron

**Remaining subtasks**
- Inventory event and non-media collectible import mappings and identify the correct staging boundary for each domain.
- Define safe per-provider cadence controls for Calibre/CWA, Kavita, and Metron where durable scheduling is applicable after the `3.33.11` readback foundation.
- Route failed/stale import cadence states into Dashboard/health or the future Unified Review Queue.
- Keep provider-specific metadata behavior documented instead of hiding it behind one generic sync label.

**Plex modernization status**
- Plex import, provider discovery, provider-advertised sections-root resolution, webhook receipt/processing, new-title hints, watched-state sync/writeback, rating readback/writeback, reconciliation, conflict review, scheduled/full-scan behavior, and the old operating-model UI/docs cleanup were promoted and closed across `3.4.111` through `3.4.151`.
- Plex now uses `/media/providers` as capability discovery and resolves provider-advertised `/library/...` roots where proven safe. Current item import remains on documented Plex library paths because real-PMS provider item-row proof did not expose a better provider item-listing candidate.
- Do not reopen broad Plex provider item-listing migration unless a future Plex PMS shape exposes richer provider-advertised item rows and a new runtime proof shows identity, metadata, and repeat-sync parity.

**Acceptance Criteria**
- The named CSV templates are available for the supported library types.
- Update cadence can be described and configured for Calibre, Kavita, and Metron sources.
- Broad Plex modernization remains represented by completed promoted milestones instead of stale future-work bullets. New Plex workflow refinements remain scoped under `Plex True Sync Workflow`.

### Backlog Item: Support Metrics and Satisfaction Surveys
**Type:** Task
**Tags:** `support`, `metrics`, `csat`, `nps`, `survey`

**Goal:** Add support metrics and a post-close satisfaction survey path.

**Scope**
- Track support metrics for CSat.
- Track support metrics for Promoter-style feedback.
- When a support request is closed, optionally send a satisfaction survey.

**Acceptance Criteria**
- Support metrics can capture satisfaction and promoter-style feedback.
- Closed support requests can trigger an optional survey.
- The survey flow stays aligned with the support request lifecycle.


### Backlog Item: Event Social Planning Mobile Web Experience
**Type:** Task
**Tags:** `events`, `mobile`, `ui`, `social`, `meetups`, `schedule`
**Status:** Mostly completed across `3.4.33` through `3.4.84`; keep only for new mobile-web polish discovered through real use.

**Goal:** Make the web app's event social planning views useful on a phone during a con before building native companion surfaces.

**Current state**
- The Event drawer now includes mobile schedule readability, day navigation, compact social overview, fast meetup/status updates, shared schedule editing, private/shared treatment, vendor/booth/location notes, day-of social summary, and mobile time-window filters.
- `3.22.0` promoted the Comic-Con field-test slice for event-linked hunt items, quick haul capture, and post-con cleanup.
- Event-local attendee, group, meetup, schedule, notification draft/history/inbox, and delivery-attempt readback foundations are present.
- The broad "make it usable on mobile" intent is no longer a blank backlog item; future work should be specific polish found during real event use.

**Scope**
- Continue the mobile-first event social view beyond the completed `3.4.38` through `3.4.42` slices when new small mobile-social polish needs appear.
- Optimize the view for quick day-of-con scanning rather than admin-heavy editing.
- Keep the UI privacy-aware so private and shared items are visually distinct.
- Preserve desktop planning views for richer pre-con editing.

**Remaining subtasks**
- Record concrete mobile friction from actual con/day-of use instead of inventing broad UI work.
- Promote only narrow slices such as "reduce drawer scrolling for X," "make Y action thumb-reachable," or "clarify Z privacy readback."
- Keep native companion work in the platform-app backlog items instead of widening this web task.

**Acceptance Criteria**
- A user can open an event on mobile and quickly see who/when/where for social plans.
- Meetups and schedule plans are readable without excessive drawer scrolling.
- Private vs shared records are visually clear.
- The mobile web surface is good enough to validate the workflow before native/platform implementation.

### Backlog Item: Event Schedule Catalog Now/Next Follow-ups
**Type:** Deferred milestone
**Tags:** `events`, `schedule`, `discovery`, `sched`, `calendar`, `mobile`
**Status:** Mostly completed for web/backend catalog discovery; remaining work should be narrow import/provider polish or native-companion-specific.

**Goal:** Build on the `3.4.46` and `3.4.47` schedule catalog foundation/entry work with import, discovery, and richer quick planning flows for sessions happening during a con.

**Why this work exists**
- Sched-style full event calendars are useful, but mobile discovery is often weak when a user needs to decide what to do right now.
- collectZ can make event calendars more actionable by combining session discovery with planned attendance, friends, groups, meetups, and collection/event context.
- The `3.4.46` foundation added canonical catalog storage that is distinct from a user's personal plan.
- The `3.4.47` polish slice added manual catalog entry/editing plus guarded catalog-to-schedule creation.
- The `3.4.48` read-only slice is promoted to add the first compact Now / Next view from existing catalog sessions.
- The `3.4.49` quick-state slice is promoted to let catalog and Now / Next sessions create or update linked personal plan states.
- The `3.4.50` conflict-detection slice is promoted to show read-only overlap warnings before replacement or notification workflows.
- The `3.4.51` conflict-resolution slice is promoted to make local keep/backup/skip choices explicit before notification workflows.
- The `3.4.52` attendance-readback slice is promoted to show visibility-aware shared schedule context before selected-recipient notifications.
- The `3.4.53` catalog-filter slice is promoted to make long event catalogs scannable before selected-recipient notifications or native companion work.
- The `3.4.54` catalog-metadata-filter slice is promoted to add track, category, and room/location filters to the web catalog before selected-recipient notifications or native companion work.
- The `3.4.55` catalog-ICS-import slice is promoted to seed canonical catalog sessions from provider calendar feeds without recurring sync or personal-plan side effects.
- The `3.4.56` catalog-to-personal matching slice is promoted to connect confident personal Sched plans back to matching catalog sessions without rewriting personal source identity.
- The `3.4.57` selected-recipient change-preview slice is promoted to preview affected people/groups and conflicts before real notification delivery work.
- The `3.4.58` selected-recipient notification contract slice is promoted to persist draft/sent Event-local schedule notifications without push/device delivery.
- The `3.4.59` notification history slice is promoted to read back those Event-local draft/sent schedule notification records in the drawer.
- The `3.4.60` notification inbox/readback slice is promoted to add Event-local recipient rows with read/acknowledged state before push, email, or native device delivery.
- The `3.4.61` user-linked attendee identity slice is promoted to connect Event attendees to the current app user for "mine" inbox filtering without broad friend identity or native delivery.
- The `3.4.62` My Notifications filter UI slice is promoted to expose the current-user inbox filter in the Event drawer.
- The `3.4.63` shared-attendance card slice is promoted to show visibility-safe people/group context directly on session cards.
- The `3.4.64` join/leave/replace action slice is promoted to turn session-card readback into quick plan-change intent.
- The `3.4.65` change-template slice is promoted to seed selected-recipient local notification drafts from schedule action intent.
- The `3.4.66` template-picker slice is promoted to let users choose and edit Event-local notice text before save/send.
- The `3.4.67` recipient-selection UI polish slice is promoted to let users trim eligible people/groups before saving or sending an Event-local notice.
- The `3.4.68` draft-management slice is promoted to edit, send, or discard Event-local schedule notification drafts.
- The `3.4.69` delivery-boundary slice is promoted to give platform/native clients a stable Event-local delivery contract before any push, email, or device-provider work exists.
- The `3.4.70` provider-prep slice is promoted to describe disabled push/email/platform-device providers without creating delivery attempts or enabling external delivery.
- The `3.4.71` delivery-attempt model slice is promoted to define the future attempt audit shape while keeping attempt creation disabled.
- The `3.4.72` delivery-attempt persistence slice is promoted to create/read Event-local attempt audit rows without enabling external providers.
- The `3.4.73` delivery-attempt readback UI slice is promoted to surface Event-local attempt audit evidence in notification history.
- Later slices added platform companion Now/Next contracts (`3.4.74` and `3.4.75`), social discovery/readback, attendee duplicate guardrails, mobile day-of social summary, and mobile time-window filters through `3.4.84`.
- The original broad web/backend catalog intent is mostly shipped; this item remains only as a parking place for specific catalog import/provider or day-of-discovery polish.

**Scope**
- Support importing or manually entering an event's full schedule catalog.
- Add a mobile-friendly "Now / Next" view for sessions happening now, starting soon, and optionally later today.
- Add filters for time window, track/category, location/room, planned status, friend/group attendance, and conflicts.
- Add session states such as planned, maybe, skipped, backup, and unavailable where useful.
- Keep Sched ingestion conservative: prefer supported export/import paths over brittle scraping.

**Remaining subtasks**
- Identify any missing provider import path beyond current ICS/manual entry.
- Add only concrete catalog discovery improvements that cannot be solved by the existing filters and Now/Next readback.
- Keep push/email/device-provider delivery outside this item unless a delivery provider task is explicitly selected.
- Move native Swift/UI work to the platform companion backlog items.

**Acceptance Criteria**
- Catalog import flows build on `event_schedule_sessions` instead of personal selected schedule plans.
- The web app can show sessions happening now and starting soon.
- A user can quickly mark a session as planned, maybe, skipped, or backup.
- Overlapping sessions are detectable as conflicts.
- The schedule catalog can later be cached by a platform companion app.

### Backlog Item: Friend-Aware Session Changes and Notifications
**Type:** Deferred milestone
**Tags:** `events`, `social`, `schedule`, `notifications`, `friends`, `groups`
**Status:** Backend/local event notification workflow mostly shipped; remaining work is external delivery and/or native app UX.

**Goal:** Let users quickly change session choices and notify selected friends or groups about the plan change.

**Current state**
- Join/leave/replace/backup intent, selected-recipient drafts, templates, recipient trimming, draft management, notification history/inbox/readback, delivery attempt audit rows, and platform companion contracts have shipped.
- Delivery providers are intentionally described but disabled; there is no push/email/device delivery.
- No broad friend graph exists; the model remains event-local and visibility-aware.

**Scope**
- Add explicit actions for joining, leaving, replacing, or marking backup sessions. The first web-card slice is promoted as `3.4.64`.
- When a change affects shared plans, offer selected-recipient notifications instead of broadcasting by default. The first action-template slice is promoted as `3.4.65`; picker/edit UI is promoted as `3.4.66`; recipient-selection polish is promoted as `3.4.67`; draft-management UI is promoted as `3.4.68`; the delivery-boundary/platform contract is promoted as `3.4.69`; provider-prep metadata is promoted as `3.4.70`; the delivery-attempt model contract is promoted as `3.4.71`; Event-local delivery-attempt persistence/readback is promoted as `3.4.72`; delivery-attempt readback UI is promoted as `3.4.73`.
- A session-presence polish slice is promoted as `3.4.76` to make shared attendance readback clearer on cards and in expanded detail without adding a friend graph or delivery behavior.
- An Event-social discovery readback slice is promoted as `3.4.77` to make People, Groups, and Meetups feel more connected in the drawer without widening the backend social model.
- Support message templates such as:
  - "I'm switching to this session"
  - "Anyone want to join?"
  - "Meet outside this room"
  - "I'm dropping this session"
- Show friend/group attendance on session cards when visibility allows.
- Handle conflicts by offering replace, keep as backup, or keep both tentative.
- Respect privacy levels from the event social planning model.

**Remaining subtasks**
- Pick an actual delivery provider path, such as email, push, platform-device, or Discord, before adding real outbound delivery.
- Keep delivery opt-in per change and selected-recipient by default.
- Add provider-specific failure/readback only after external delivery is enabled.
- Keep any native Apple session-change UI in the platform companion backlog.

**Acceptance Criteria**
- A user can change session plans from a quick event/session view.
- The app can notify selected friends or groups about the change.
- Friend/group visibility is permission-aware.
- Session conflicts are handled intentionally instead of silently overwriting plans.

### Backlog Item: Platform Companion Now/Next Schedule Experience
**Type:** Deferred milestone
**Tags:** `apple`, `platform-app`, `xcode`, `events`, `schedule`, `offline`, `notifications`
**Status:** Backend/API contract shipped as `3.4.74`; remaining work is native app implementation outside this repo plus any contract gaps found by that app.

**Goal:** Make the Apple/Xcode app a useful day-of-con companion for fast schedule discovery and plan changes while the web app remains the canonical planning surface.

**Why this work exists**
- The platform app should be most useful when a user is already on the convention floor and needs to decide what is happening now, what is next, and whether a session switch is worth it.
- Personal Sched ICS sync should inform the user's plan state, but it should not masquerade as the full event calendar.
- The native app should consume versioned backend/OpenAPI behavior instead of depending on web frontend files, layouts, or source sharing.

**Scope**
- Consume the backend event schedule catalog, personal planned schedule state, and relevant location metadata through versioned API/OpenAPI behavior.
- Show a fast "Now / Next" surface for current, upcoming, and nearby sessions for the active event.
- Clearly distinguish full catalog sessions from the user's personal planned or ICS-synced sessions.
- Support quick actions for `planned`, `maybe`, `skipped`, and `backup` when the backend contract allows them.
- Surface conflict state and replacement choices when a user changes from one overlapping session to another.
- Optimize the native view for convention-floor speed rather than admin-heavy editing.
- Keep the platform app positioned as a companion surface; setup and broader planning still happen primarily on the web.

**Acceptance Criteria**
- The platform app is useful during the con even when setup and planning happened on the web.
- Current, upcoming, and nearby sessions are readable with minimal navigation friction.
- Catalog sessions and personal planned sessions are visually distinct.
- Quick plan-change actions and conflict cues are available without requiring web-specific UI assumptions.
- The app consumes versioned backend/OpenAPI behavior and does not depend on web frontend files.

**Promotion**
- The backend/API companion contract slice for this work is promoted as `3.4.74`. Native Swift UI implementation remains outside this webapp repo.
- Do not promote more backend work from this item until the native client identifies a concrete contract gap.

### Backlog Item: Platform Companion Friend-Aware Session Changes
**Type:** Deferred milestone
**Tags:** `apple`, `platform-app`, `xcode`, `events`, `social`, `schedule`, `notifications`, `privacy`
**Status:** Backend/API contract shipped as `3.4.75`; remaining work is native app implementation and future real delivery-provider integration.

**Goal:** Let the Apple/Xcode app handle quick session plan changes with opt-in, privacy-aware friend and group notifications.

**Why this work exists**
- Session switching often happens in motion, and the day-of-con device is the right place to send a fast update to a selected set of people.
- Notifications should help coordination without becoming noisy or broadcast-by-default.
- Privacy and visibility rules must stay backend-owned so the native app does not invent weaker sharing behavior.

**Scope**
- Let users notify selected friends or groups when changing plans from the native app.
- Support opt-in message templates such as:
  - `I'm switching to this session`
  - `Anyone want to join?`
  - `Meet outside this room`
  - `I'm dropping this session`
- Default to selected-recipient notifications instead of broad broadcast behavior.
- Respect backend privacy and visibility rules for friend/group/session-sharing state.
- Show enough context around the session change to understand who will be notified and whether a conflict or replacement is occurring.

**Acceptance Criteria**
- Plan changes can trigger selected-recipient notifications from the platform app.
- Message templates support common day-of-con coordination cases without requiring freeform social discovery features.
- Notification behavior is opt-in per change and not broadcast by default.
- Backend privacy and visibility rules are enforced consistently by the platform app.

**Promotion**
- The backend/API companion contract slice for this work is promoted as `3.4.75`. Native Swift UI implementation remains outside this webapp repo.
- Do not promote more backend work from this item until the native client or a selected delivery provider exposes a concrete contract gap.
