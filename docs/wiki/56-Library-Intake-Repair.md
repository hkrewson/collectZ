# Library intake repair

The December 15, 2026 audit of production workspace 1, library 5 used scoped library readback and a read-only database inventory. It found 3,493 media rows and nine reviewed Editions and Owned Copies, all from Blu-ray.com.

| Finding | Root cause and repair | Production dry run |
| --- | --- | --- |
| BookOrbit | The workspace had zero BookOrbit connections, sync targets, jobs, identities, or observations. The scheduler requires an enabled target on an active connection. The existing writer saves identity and observation together. MCP previously treated bare `bookorbit:` as ordinary text search. Configure a connection, preview exact ISBN links, then seed observations or import. The sync now handles valid ISBNs stored only as barcodes and leaves ambiguous matches for review. | 37 eligible local ISBN book rows. Match and write counts require a BookOrbit connection. |
| Metron | Older imports retained `metron_issue_id` and the provider issue field but predated authoritative attachment. The MCP allowlist omitted the legacy key. Current sync already writes the authoritative identity. It now rejects contradictory stored claims. | 238 exact registry attachments, zero ambiguous claims. No cover scraping needed. |
| Kavita | Chapter fan-out used Kavita's raw chapter title and read year from the date fields. Story lists were supplied as titles. The same series ID 1138 underlies media 5043 and its chapter 3610 underlies media 5233. The spelling mismatch comes from the different source titles. | 7 year-prefix repairs and 6 long collection-title repairs, including X-Men volumes 9–13. One shorter semicolon title and the two Hogs records stay for review. Correct the series spelling at the source or in a reviewed CollectZ edit. Preserve chapter identity and reader state. |
| Ownership | Legacy/manual book paths write media rows and compatibility formats. Capture lookup defaulted unspecified format to Digital. MCP reads actual reviewed Editions and copies. A format does not identify a release, owned copy, or quantity. | 16 books have format but no owned formats. Zero inventory writes. Require explicit ownership evidence, a specific Edition, and reviewed copy creation. |
| Classification and titles | Media 4963 entered through the manual book path. Media 8592 came from Plex, whose mapper imports the supplied display title alongside the original title. The TMDB request builders use no explicit language or region for these lookup paths. | Two individual review candidates, zero automatic writes. Review Books → Comics for 4963. Prefer a verified US title at the Plex source for 8592 or apply a title override. A future TMDB locale setting should request US English without replacing manually controlled titles. |
| Covers and timestamps | Google Books mapping returned the source thumbnail URL unchanged. Migration 126 backfilled canonical UUIDs and the update trigger assigned the transaction timestamp. | 31 eligible Google Books HTTPS replacements. 3,456 rows share the migration timestamp. Zero historical timestamp rewrites. Preserve semantic timestamps in a future data-only migration when the old value is available. Local cover caching is a separate intake change. |

Run from the existing backend container. The actor must be an owner of the specified library.

```sh
node scripts/library-intake-repair.js --space 1 --library 5 --actor ACTOR_ID
node scripts/library-intake-repair.js --space 1 --library 5 --actor ACTOR_ID --bookorbit CONNECTION_UUID
```

The first preview lists approved repair candidates and counts. The second adds a bounded OPDS catalog cross-check. It matches one unlinked local book and one provider book by a valid ISBN, flags ambiguous matches, and excludes provider IDs already assigned in the workspace. The preview covers the connection's configured page limit. Comic candidates require explicit issue evidence or an ordinary reviewed BookOrbit sync.

Before an approved Apply, retain a database backup and a fresh dry run. Pass the ordinary fingerprint with `--apply` to repair eligible Kavita display metadata and Google Books cover URLs and attach legacy Metron IDs. Use `--bookorbit CONNECTION_UUID --apply-bookorbit FINGERPRINT` in a separate run to attach approved BookOrbit links and append OPDS observations. A changed plan rolls back. The BookOrbit repair creates no media, inventory, or canonical field changes. Native metadata can be observed on the subsequent configured sync.

The repair script has no delete or merge path. No Apply command was run against production during this audit.

## Reviewed BookOrbit comics

Open **Dashboard → Review → BookOrbit comic links** and select **Find matches** to compare unlinked comics by series and issue. Review the two titles, publication data, IDs, and alternative matches. Select **Confirm link** for each verified pair. This uses the saved OPDS and native API credentials independently of the automatic sync setting.
