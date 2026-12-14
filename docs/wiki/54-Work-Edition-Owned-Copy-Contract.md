# Work, Edition, and Owned Copy Contract

## Purpose

CollectZ must distinguish a creative title from a market release and from the physical or digital instance a library owns. The first adopter is reviewed Blu-ray.com intake, including single-title review and a manual authenticated collection batch. Existing `media` and `media_variants` behavior remains compatible while this model proves itself.

## Domain boundaries

- A **Work** is the creative movie title. In the first slice, one Work is anchored to one existing movie Canonical Object in one library.
- An **Edition** is one exact Blu-ray.com product/release of that Work. Its stable release key is the provider plus Blu-ray.com product id.
- An **Owned Copy** is one library-owned instance of that Edition. The first intake path creates one copy per reviewed Capture Inbox item.
- An **Acquisition Intent** is a Wishlist or Ordered plan linked to an exact Edition. It is not an Owned Copy.
- A **Positive Watched State** is a user-scoped affirmative state on the Work and never implies ownership.
- An **Edition Source Observation** is immutable normalized release evidence retained from the reviewed capture. It is evidence for the Edition, not current Work metadata and not a raw browser payload.
- `media` remains the compatibility projection used by existing title APIs and UI.
- `media_variants` remains a compatibility projection for existing Blu-ray and Plex consumers. It is not authoritative ownership state.
- `collection_object_identifiers` is the reviewed identity registry for Work- and Edition-scoped schemes. Raw identifiers remain in Edition Source Observations as evidence; category IDs remain classification evidence.

## First workflow invariants

1. Only an explicit Capture Inbox import of a supported Blu-ray.com movie capture creates these records.
2. A reviewed capture reuses the Work for its exact scoped Canonical Object.
3. `(workspace, library, provider, provider item id)` identifies one Edition. An Edition already attached to another Work fails for review; intake never silently reassigns it.
4. Only an Owned source state creates an Owned Copy. One Owned Capture Inbox item creates at most one copy. A fresh scan of an Edition with existing copies requires explicit confirmation before increasing inventory.
5. Every successful reviewed intake retains a normalized Edition Source Observation. Exact replay is idempotent; changed normalized evidence appends a new observation.
6. Work, Edition, Owned Copy, capture, and compatibility media rows must share the same workspace and library.
7. The runtime can read or write the new records only inside an authorized exact-library database transaction.
8. Deleting a converted Capture Inbox receipt retains its Edition Source Observation and clears only the receipt pointer. Direct observation mutation/deletion remains forbidden; an authorized Work/Edition deletion may remove dependent evidence through the normal cascade.
9. Apply promotes supported reviewed identifiers atomically: IMDb title ID to the Work; Blu-ray product, content, global grouping, UPC/EAN, and ASIN values to the Edition. Strong cross-target collisions reject the item; corroborating values may be shared.
10. Apply promotes reliable exact-release current state to the Edition: release title/date, format, country, studio label, content rating, cover/source links, and bounded video/audio/subtitle/disc/digital/packaging/playback facts. Provider ratings remain source-specific observation evidence and never replace Work or user ratings.

## Collection batch invariants

1. A user starts collection traversal explicitly in the browser companion while already signed in to Blu-ray.com. CollectZ never stores or receives the provider password, cookie, or session token.
2. One client batch id identifies one exact-library traversal receipt. One provider product key identifies at most one child capture inside that batch, so retrying a batch or page is duplicate-safe.
3. Traversal is sequential and bounded. Authentication prompts, challenges, forbidden or rate-limited responses, empty result pages, and network failures pause the batch instead of triggering bypass behavior.
4. An explicit provider row status establishes its collection-state evidence. A verified provider `My Collection` page may supply the Owned fallback only when the row has no explicit state. The status-evidence basis is retained separately from detail-page edition evidence.
5. An exact-product detail page must be identity-validated and normalized into Edition Enrichment Evidence before a row can be staged for Include. Failed or partial enrichment remains visible but ineligible for import.
6. Every enriched importable row begins Pending. Only an explicit reviewer Include decision makes it eligible for apply. Loaned, trade/sell, and unknown states remain visible for review but cannot be included; Rented is skipped automatically.
7. Page replay may refresh automatic classification evidence, but it cannot overwrite an explicit reviewer Include or Skip decision.
8. Batch review defaults to review-required items while retaining a full-set view and exposes edition identity, format, label, identifiers, release facts, technical details, source links, and provenance before apply.
9. Apply processes included rows independently through the reviewed single-title path. A successful row remains committed when another row fails, and the failed row remains retryable with its review evidence.
10. Traversal completion and detail-enrichment completion are distinct. A batch with any failed detail evidence is `ready_with_issues` even when every collection page was received.
11. Edition labels are not assumed to contain media format. Exact-product format parsing falls back from the edition label to the release title and then to the bounded collection-row format; deterministic parser misses do not consume transient retries.
12. Collection traversal is a persisted sequence of duplicate-safe page deliveries. The browser companion schedules each next page through a browser alarm so extension-worker suspension or update can resume the active batch without duplicating review rows.
13. Provider challenge, throttling, transport, identity, and incomplete-evidence failures retain distinct bounded reasons. Raw provider HTML and session material are never stored.
14. A failed-only retry reuses the same batch and provider item keys, updates only resubmitted failed evidence, and preserves converted or reviewer-controlled decisions.
15. Batch child captures stay grouped under the batch receipt and do not appear as duplicate rows in the ordinary Capture Inbox list.
16. Apply is permitted only after traversal reaches `ready`. Applying a reviewed subset commits those rows independently but keeps the batch `ready` and visible while pending decisions or failed enrichment remain; terminal completion means the review work is actually exhausted.

## Review and compatibility behavior

Before import, the Capture Inbox names the planned Work, Edition, and collection-state outcome in plain language. Every supported Apply returns the Work and Edition result. Owned additionally returns its Owned Copy or reports reuse of existing inventory; Wishlist/Ordered return the exact-Edition Acquisition Intent; Watched returns the positive Work state. The scoped Edition read API and movie drawer expose reviewed current Edition facts, correctly scoped identifiers, Owned Copy counts, and latest provider rating and asking-price evidence without returning raw captures or actor/internal idempotency data. Captured Blu-ray.com used pricing remains immutable Edition evidence, is labeled as an asking price rather than a confirmed sale, and projects into the compatibility valuation floor only for Owned intake. Successful Owned Apply also requests the existing workspace-owned market valuation worker when configured; the queue outcome is additive and cannot invalidate an otherwise successful Apply.

## Deferred program scope

- Multiple copies of one Edition outside distinct reviewed capture receipts.
- Borrower-aware Loaned mapping and native trade/sale workflows.
- Automatic positive watched-state propagation to Plex.
- Edition editing, upgrade discovery, price/rating history, alerts, and Plex watched-state propagation.
- Backfill or automatic splitting of existing `media_variants`.
- Work sharing across libraries or adoption by books, games, audio, comics, or other providers.
- Removal of compatibility projections.


## Library consolidation preview

The movie Library can preview one Work with distinct Editions. Both records must belong to the same authorized library and media family. The reviewer chooses the proposed surviving record. The plan carries forward every reviewed Edition, Owned Copy, and Edition identifier under its existing Edition. Edition records from the compared Work are marked for reassignment in the hypothetical hierarchy. A legacy format label alone establishes neither an exact Edition nor an Owned Copy.

Work-level exclusive identifier disagreements remain explicit conflicts. Provider and Edition Source Observations retain their provenance, and the preview shows their counts alongside legacy dependencies. This read-only endpoint performs no redirects or data mutation. Future Apply must independently validate authorization, compare revisions, and preserve the complete dependent set and revert history.

The Library comparison offers **Not duplicates** and **Defer**. Both actions save feedback against the unordered pair in its exact library and suppress the suggestion from either movie. The Library drawer lists dismissed and deferred suggestions separately with the reviewer display name, date, and saved reason. Reviewers can restore either decision from either movie in the exact library. Restoring one decision preserves any other active decision on the same pair. Workspace Merge Review uses the same feedback records. These actions do not move or merge Works, Editions, Owned Copies, or provider identities.

## Library and Workspace Merge Review coverage

| Task | Available workflow |
| --- | --- |
| Compare two movies, consolidate their Works or reviewed Editions, and undo the change | Library Consolidation and Edition Consolidation drawers |
| Compare a BookOrbit-linked comic issue with a same-library comic record and consolidate their Works | Library Consolidation drawer |
| Group duplicate records for a reviewed print Book Edition within one Work and undo the grouping | Edition Consolidation drawer in the Books detail view |
| Dismiss, defer, or restore suggestions for a particular movie | Library Consolidation drawer and Workspace Merge Review, using shared feedback |
| Search or filter recommendations and suppressed pairs across the active review scope | Workspace Merge Review |
| Review comic candidates or merge duplicate collection containers | Workspace Merge Review |
| Inspect or revert a prior flat-record merge | Workspace Merge Review repair history |

Keep Workspace Merge Review available for these operator tasks. Work field conflicts, dependent relationships, overlapping watch state, and duplicate Owned Copy resolution need separate review contracts before the Library handles those cases.


## Work Apply and Undo

Apply keeps the selected movie as the compatibility record and reassigns the reviewed Editions at their existing IDs. Canonical field values default to the surviving values. A reviewer can explicitly adopt a non-empty original title or overview from the compared Work when neither side has a canonical field control for that field. The same preview cannot be retried with different choices. The repair receipt keeps the previous and applied values for the selected fields. Undo restores those values and refuses to overwrite a later value or canonical field control. Owned Copies, per-Edition identifiers, and immutable observations stay attached to their Edition. Undo restores the compared record and moves only recorded links back, leaving later Editions on the surviving Work.

Movie identity disagreements, overlapping exclusive Work identifiers or watch states, and attached records with unsupported lifecycle rules require prior review. Apply binds to the current preview and runs in the same exact-library transaction as the repair. Undo binds to the recorded operation and rejects conflicting edits. Both mutations use an authorized, recently reauthenticated session. A legacy format with no reviewed Edition remains a format label.

The Work preview lists the compared movie’s active incoming and outgoing relationships when both endpoints are in the selected library. Self-links, duplicate active links, archived relationships, and relationships outside the selected library block Apply. Archived and other-library relationships contribute only to an aggregate count.

Apply moves the reviewed endpoint from the compared movie to the survivor while retaining the relationship ID, direction, type, label, notes, and creator. The Work receipt records the link and its unchanged counterpart. The database authorizes the endpoint update against an active receipt and an exact-library transaction; ordinary relationship writes cannot change either endpoint. Undo restores the compared movie before moving its links back and fails atomically if a reviewed link has since been archived, retargeted, or moved outside the library. Later label and note edits stay with the same relationship.

## Multi-hop movie Work consolidation

A compared movie Work with its own Work consolidation history can move into a new surviving Work in the same library. Apply stores its prior receipts in the newer receipt before removing the compared movie. Blu-ray.com capture replay and Plex re-sync follow the current catalog record. Editions, copies, identifiers, and observations keep their IDs.

Undo runs from the newest consolidation back. Undo restores the intermediate Work and its previous receipts together, so the earlier operation becomes available again on that Work. Attempting the earlier Undo through the current survivor returns a conflict. An absorbed movie remains unavailable until restored. The existing authorization, preview fingerprint, and linked-record checks apply to each hop.

The Library Work timeline shows both merges and Undo steps oldest first. Each new receipt records the surviving and compared movie, the Editions moved or provisionally adopted, and the count of Owned Copies attached to those Editions. Undo records its own count before restoring the Editions. Earlier receipts retain their recorded Edition count. The final Work's timeline can offer Undo for the exact restored Work in the same library, using the existing authenticated Undo endpoint.

Work and Edition Apply and Undo accept an optional reason. Each event stores its own reason with the reviewer reference in the consolidation transaction. History returns the current reviewer display name when available and the saved reason. It omits internal actor IDs. A retry preserves the first event's details. Earlier events can have no recorded reason, and Work receipts created before this change may lack a reviewer reference.

## Same-release Edition consolidation

- Start in the movie’s Editions section. Compare two reviewed Editions of the same Work, choose which Edition remains visible, and confirm both describe the same release. Incompatible physical formats, conflicting product identifiers, and different known markets stop Apply. Compare a visible Edition or group to a separate Edition you want to keep. Check all source Editions in the group for conflicts.
- Apply records one exact-library receipt bound to the reviewed Edition and evidence fingerprint. The visible Edition includes the copies and identifiers from both source rows. Copies, their individual conditions and locations, source evidence, and provider keys keep their existing IDs and write-side ownership.
- Undo follows the newest receipt first. It restores the compared Edition or group and makes the earlier Undo available. Edits and additions made to either source Edition during consolidation stay with that Edition. A Work operation that would move grouped Editions requires Undo first.
- The regression fixture uses two distinct Owned Copies of one 300 Blu-ray release and a separate DVD. Apply must show two copies on the Blu-ray and one on the DVD. Undo must restore the two Blu-ray Edition entries, one original copy each, and the same DVD Edition and copy.

The three-record 300 fixture consolidates three Blu-ray copies and keeps the DVD separate. Readback resolves each source through the active links to the visible Edition. Blu-ray.com replay returns the saved provider Edition and copy IDs, with `visible_edition_id` when the source appears under another Edition. Out-of-order Undo fails before any source record or receipt changes.

The Books Editions section also supports same-release grouping. Every source in the group must have the same reviewed print format and a shared valid ISBN. Equivalent ISBN-10 and ISBN-13 values are compared using their canonical ISBN-13. Conflicting ISBNs, different known markets, and different formats block Apply. The visible hardcover shows both original copies while an EPUB remains separate. BookOrbit re-sync continues to follow the Work’s catalog identity, and Edition provenance remains attached to the source Edition through Apply and Undo.

Reviewed digital book Editions can be grouped when every source has the same explicit EPUB or PDF format and shares one valid ISBN. The staged import Format selector preserves EPUB and PDF while Owned formats uses Digital. Generic Digital, conflicting format evidence, and conflicting or missing ISBNs block digital grouping. An EPUB and PDF with the same ISBN remain separate. Apply and Undo use the same receipt and retain the original copies and source evidence.

When a staged book or its candidate has an explicit EPUB or PDF format, Work-level ISBN matches remain available across formats. Edition and Owned Copy links require the same explicit file format on both sides. File Import shows incompatible Editions with their recorded format. Selecting the Work can add a separate Edition and copy. Apply rechecks the selected Edition's format and preserves the staged run's idempotent replay.

File Import lists each grouped copy under the visible Edition and names its original Edition. If a reviewer selects an existing copy, the import keeps its ID and writes Edition metadata and identifiers to its original Edition. The transaction checks the Work, group membership, and copy link again. A consolidation or Undo that changes the reviewed target requires a refreshed review. Replaying a completed Apply returns the existing receipt even after Undo.

The Comics Editions section uses the same Apply and Undo workflow for reviewed paper Editions. Each source Edition in the group must carry a valid UPC-A or EAN-13 plus the same five-digit supplement. A UPC-A and its zero-padded EAN-13 equivalent count as one barcode. A shared issue identifier or base barcode alone leaves Apply blocked. Different full barcodes, formats, and known markets block grouping. Reviewers confirm the release because publishers may reuse a barcode across variants. [ComicBase barcode guide](https://www.comicbase.com/mycb/Article.aspx?N=38)

The Library Edition Consolidation drawer lists merge and Undo events oldest first. Each new event stores the Edition labels, participating sources, and number of copies in the group at the time it occurred. If copies are added between merge and Undo, the two events can have different counts. Receipts created before these summaries show their two recorded endpoints and an unavailable historical count. The drawer shows Undo beside the merge that is currently undoable in each active chain. Reads stay in the existing exact-library reviewer scope.

## Reviewed legacy movie adoption

- When one comparison record has reviewed Editions and the other has only a legacy media row, offer a format-only Edition if the legacy row names one supported physical format and reviewed records establish distinct physical formats. The reviewer explicitly opts in as part of Work Apply.
- The adopted Edition uses source provider `legacy_media` and the historical media public UUID as provenance. A historical format establishes neither a product identifier nor a copy. Exact-release consolidation remains blocked for this provisional record.
- Preserve existing Work readback, reviewed Editions, copy IDs, and provider observations. Undo removes the unchanged, unlinked provisional Edition and restores the historical media rows. Later edits, copies, observations, identifiers, wanted links, or Edition receipts stop Undo before any affected record is removed.

## Blu-ray.com capture replay after Work consolidation

Reapplying the same converted owned Blu-ray.com capture resolves the current Work using the capture’s exact-library link. The provider product ID, original capture copy key, and immutable Edition Source Observation must agree with that Work’s Edition. The response reports the current IDs and existing status without updating catalog metadata, ownership, or valuation. A missing or conflicting link requires review.

Apply and Undo for Work consolidation move the capture and compatibility variant together with the reviewed Edition. The original match payload remains historical evidence. Later product refreshes and distinct capture receipts continue through their own review paths.


## Fresh Blu-ray.com scans after Work consolidation

A new receipt resolves its product in the active library at review and again when applied. A different provider product remains a separate Edition, even when the title and year match. Pending batch review shows the currently visible Edition and its grouped copy count. **Include** keeps those copies and records the new observation. **Include and add a copy** confirms the currently visible Edition and binds one extra copy to the original provider Edition. If consolidation or Undo changes the visible Edition before Apply, the confirmation needs review again. After Undo, the added copy and its source observation follow the original provider Edition. If the Edition has zero copies, ordinary Include records the first one.

When Work Undo restores a moved Edition, fresh receipts applied to that Edition during consolidation follow the immutable observation back to the restored Work. A fresh scan after Undo resolves that Work independently of the older receipt.

Pending reviews show the current exact Edition or Work matches. Exact Edition evidence comes from the Blu-ray.com product ID. Work candidates come from the title and available year within the active movie library. When multiple Works match, authorized users can open Library Consolidation to compare the candidates. Closing that comparison refreshes the batch. If a reviewed Work is no longer eligible or the match changes between Work and Edition, Apply keeps the row in review until Include is confirmed again.

The Editions tab opens with the searchable batch list. Match and status filters affect which captures are displayed. Apply includes all staged rows in the batch, including those outside the current filter. Applied captures remain visible under Applied or All statuses. Selecting a row opens its detail and evidence tabs. Returning from Library comparison keeps the filters and selection while refreshing match evidence.

## Plex movie re-sync after Work consolidation

A Plex movie re-sync follows the workspace provider identity to the current Work. It refreshes the associated playback variant and adds the digital format alongside existing physical formats. Reviewed Editions and Owned Copies retain their IDs.

Work Undo restores the original Plex identity and variant links. An observation timestamp from a Plex refresh follows its field control back to the restored Work. A change to the field's authority, provider, lock, or write mode still requires review before Undo can proceed.

## Plex movie re-sync through Edition consolidation

Plex re-sync refreshes the existing Work and playback variant as physical Edition groups change. The Plex provider identity stays attached to the same Work. Physical Editions, Owned Copies, identifiers, and source observations retain their IDs and source associations. Blu-ray.com replay continues to report the currently visible Edition through both merges and newest-first Undo.

## BookOrbit re-sync after canonical merge

Library Work consolidation supports same-library comic pairs with one active BookOrbit catalog identity. Compare the title, year, and any supplied issue, series, volume, or provider identifiers. Conflicts and other provider identities block Apply. The Work receipt retains existing reviewed Editions and Owned Copies and moves the BookOrbit catalog identity and its series memberships with the reviewed Work when needed. BookOrbit edition-group evidence stays in source observations. It does not create Edition or Owned Copy rows.

The same workflow supports BookOrbit-linked books. Match the title and compare author, series position, and provider identifiers. Different publication years are acceptable when both records name the same author. ISBNs identify Editions and can differ between two books that represent the same Work. Conflicting Work evidence, unsupported relationships, and additional active provider identities require separate review. Apply and Undo preserve each reviewed Edition, its identifiers and copies, and its immutable source observations. Re-sync follows the active BookOrbit catalog identity. When Apply moves a provider control that would replace a populated survivor field with the other release’s value, that control preserves the survivor’s value while the Works are consolidated. Undo restores the compared record’s original control.

Undo returns a moved BookOrbit identity and its current series memberships to the restored record. A sync freshness timestamp written under the same provider authority can advance without blocking Undo. Changed provider authority, conflicting field changes, comic relationship moves, and other unsupported dependents require separate review.

For books and comics, the same-library canonical merge reassigns the BookOrbit identity to the surviving record. Subsequent sync uses that identity. Provider observation readback follows the current record and preserves the original observed record UUID, metadata source, provider identifiers, and edition-group evidence.

Undo restores the identity to the original record. Observation timestamps from the reassigned BookOrbit connection can advance without blocking Undo. A change to the moved field control's authority, provider, write mode, or lock still blocks it. Observations collected during the merge stay immutable and follow the restored identity in readback. Merge receipts created in 3.36.7 capture the surviving record’s previous import source so Undo can restore it when no BookOrbit identity remains on that record.
