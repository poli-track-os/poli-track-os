# Lobby and influence data restoration

## Orientation and authorization gate

### TODO triage

1. **Gold standard:** restore source-linked public influence records through the existing idempotent ingestion boundary, keep raw evidence out of browser projections, and prove the real pages and database contents.
2. **Existing implementation:** `scripts/apply-influence-bundle.ts` delegates to the shared `applyInfluenceBundle` upsert pipeline; three preserved normalized bundles contain official/structured source records.
3. **Authoritative online check:** not required for restoring preserved artifacts because the repository has a canonical importer and the task does not require calling a changing external API. A later live refresh must follow each connector's current official contract and the Tor policy.
4. **Literature check:** not required; this is an engineering restoration and access-control defect, not a research-method change.

### Provenance

- `goal`: Explain and restore the empty lobby and global influence views without bypassing access controls or recollecting sources over the operator's direct IP.
- `changes`: No application or database changes. Diagnosed the empty tables, inspected the canonical importer and public read surface, audited role privileges, and validated preserved bundle schemas, hashes, source distributions, and dry-run counts.
- `commands`: `git status --short`; targeted `rg`/`sed` reads; PostgreSQL `has_table_privilege` and row-count queries through the local Supabase database container; SHA-256 checks; Node 22 dry runs of all three normalized bundles; bounded schema/source/sample inspection.
- `exit_codes`: All diagnostic and Node 22 validation commands exited 0. An initial Node 20 invocation exited non-zero because that runtime does not support `--experimental-strip-types`; it was rerun under the repository-declared Node 22.22.2 and passed.
- `artifacts`: `/tmp/poli-track-lobby.png`; `/tmp/poli-track-influence.png`; `data/influence/live/2026-04-28/normalized/combined-bundle.json`; `data/influence/public-records/live/2026-04-30/normalized/public-record-influence-bundle.json`; `data/influence/public-records/live/2026-04-30-fec-bulk/normalized/fec-bulk-influence-bundle.json`.
- `observations`: All lobby/influence destination tables contain zero rows. `service_role` has SELECT but lacks INSERT and UPDATE on every destination. Preserved bundles dry-run to 1,479 actors, 54 companies, 1,200 clients, 949 filings, 476 contacts, and 711 money rows before cross-bundle deduplication. Representative records are source-linked US LDA, EU Transparency Register/LobbyFacts, SEC EDGAR, USAspending, expert-group/advisory records, and FEC bulk contribution records. Public hooks select explicit non-raw columns.
- `decision`: `keep`
- `risks`: Granting write permissions is a security/infra change and requires explicit owner approval. Applying the global bundles will populate the global sections of `/lobby` and `/influence`; the separate legacy LobbyFacts tables will remain empty until a privacy-safe legacy backfill is available.
- `next_todo`: After approval, add and test the narrow service-role ingestion grant, apply the three preserved bundles idempotently, inspect complete representative database rows through safe projections, run targeted/full quality gates, and drive both pages with screenshots and logs through two critique and two adversarial rounds.
