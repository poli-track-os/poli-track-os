# Scheduled ingestion option B production-readiness log

## TODO triage

1. `gold_standard`: A clean deployment runs the checked-in scheduled collectors with the least effective PostgreSQL privileges, keeps browser roles read-only, preserves RPC-only newsroom access, fails future tables closed, and cannot schedule derived seed writers that bypass canonical review.
2. `existing_code`: Reuse the explicit grant/revoke migration pattern, transaction-rolled-back pgTAP canaries, existing service-role clients, workflow target boundary, and publication-gate source tests. Do not introduce a second ingestion role or duplicate collector path in this authorization unit.
3. `authoritative_online_sources`: Not required before implementation. The checked-in workflow and clients plus the running clean PostgreSQL/Supabase schema are the authoritative versioned contracts; external API behavior is not being changed.
4. `books_or_papers`: Not required for this privilege/workflow change. The derived-position methodology remains withheld because it lacks the canonical evidence/reviewer lifecycle already defined in the repository.

- `goal`: Implement the user-approved option B contract: allow only the direct table operations required by retained scheduled collectors, make the position model read-only, keep inferred associations inaccessible, and remove both derived seed targets from production scheduling.
- `changes`: None yet; orientation only.
- `commands`: Read the complete production ingestion workflow, the scheduled service-role call graph, all nine relevant table schemas and later constraints, existing privilege migrations and pgTAP patterns, public page reads of political positions, current effective role capabilities, and PostgreSQL default ACLs on the preserved disposable clean database.
- `exit_codes`: All orientation and database inspection commands `0`.
- `artifacts`: `.vddp/artifacts/service-role-write-contract.md`; this append-only task log; retained disposable database `supabase_db_poli-read-contracts-final`.
- `observations`: Six retained scheduled tables require `SELECT/INSERT/UPDATE`; `data_sources` is read-only because its count mutation is already behind a definer RPC. `politician_positions` must retain `SELECT` for public page handlers but must lose write and owner-style capabilities. `politician_associations` has no retained runtime reader. PostgreSQL currently gives future postgres-owned public tables `TRUNCATE/REFERENCES/TRIGGER/MAINTAIN` to `service_role`, so option B is not fail-closed unless those default owner-style capabilities are also revoked.
- `decision`: `keep` — implement one exact migration, remove the two workflow entry points, lock both decisions with database and source contracts, and update only directly affected documentation.
- `risks`: The retained legacy collectors still publish into legacy public tables; this authorization unit does not yet convert all collectors to the canonical changeset/reviewer pipeline. Applying the migration to hosted production remains blocked on Supabase management authorization.
- `next_todo`: Add the migration and tests, then run targeted clean-schema and user-entry-point verification before critique pass 1.

## Implementation baseline

- `goal`: Encode the exact option B writer surface and remove the two derived writers from the production workflow.
- `changes`: Added `20260803158000_scheduled_ingest_writer_contract.sql`; added a 26-assertion pgTAP contract; removed `seed-positions` and `seed-associations` from dispatch and scheduled execution; added an exact scheduled-source relation-union test; corrected the declaration collector documentation and documented both withheld seeders.
- `commands`: Applied the migration to the preserved disposable database; ran `supabase test db`; ran the targeted Vitest source contract under Node 22; ran workflow syntax and diff checks.
- `exit_codes`: Initial targeted database and Node 22 source checks `0`; an accidental Node 20 source run failed to create workers and was discarded as a runtime mismatch.
- `artifacts`: `supabase/migrations/20260803158000_scheduled_ingest_writer_contract.sql`; `supabase/tests/scheduled-ingest-writer.sql`; `src/test/pending-review-edge-functions.test.ts`; `.vddp/logs/scheduled-ingest-option-b-targeted-db.log`; `.vddp/logs/scheduled-ingest-option-b-targeted-source-node22.log`.
- `observations`: The retained collectors need exactly `SELECT/INSERT/UPDATE` on six tables. The source-count update remains service-only through `increment_total_records`; the derived position table is read-only; inferred associations are inaccessible.
- `decision`: `keep` — the change extends the existing grant/revoke, pgTAP, and source-contract patterns without adding another writer path.
- `risks`: Existing retained collectors still write legacy public projections directly; option B only constrains that interim surface and does not claim canonical-review integration is complete.
- `next_todo`: Run critique pass 1 against replay, column-ACL, and workflow-drift failure modes.

## Critique-and-patch pass 1

- `goal`: Attack the first implementation for incomplete authorization proof and workflow drift.
- `changes`: Replaced weak workflow string checks with the exact dispatch-target list and exact literal `.from()` relation union; added a real association write denial; removed legacy column-specific grants during migration; added a pgTAP column-ACL assertion.
- `commands`: Injected legacy service-role column grants into the disposable database; applied the migration twice; ran the 25-assertion intermediate pgTAP contract and the 12-test source contract; ran diff checks.
- `exit_codes`: First ACL query `1` because `aclexplode(coalesce('{}'::aclitem[]))` created a multidimensional-array error; corrected query and final database/source checks `0`.
- `artifacts`: `.vddp/logs/scheduled-ingest-option-b-critique1-db.log`; `.vddp/logs/scheduled-ingest-option-b-critique1-db-final.log`; `.vddp/logs/scheduled-ingest-option-b-critique1-source-final.log`.
- `observations`: Table-level revocation alone does not remove column-level grants. The corrected query must call `aclexplode(attribute.attacl)` only when `attacl IS NOT NULL`.
- `decision`: `keep` — confirmed migration idempotence and removed a concrete authorization bypass class.
- `risks`: The pass still used an already-running database; a genuinely clean supported-runtime bootstrap remained necessary.
- `next_todo`: Run critique pass 2 from zero state on the CLI/runtime versions declared by CI and exercise a real collector and browser journey.

## Critique-and-patch pass 2

- `goal`: Prove the contract from a fresh database and through actual ingestion and browser entry points.
- `changes`: Globally revoked service-role DML and owner-style table privileges from existing public tables; changed postgres public-table defaults to fail future service-role tables closed; added the exact no-DML-outside-allowlist assertion. No unsupported-runtime compatibility patch was added.
- `commands`: Booted disposable zero-state stacks with CLI 2.101 and the authoritative CI/deploy pin 2.111.0; applied all migrations; ran all pgTAP files; called `sync-country-metadata` through the Edge gateway; inserted one official synthetic Swiss fixture through the approved writer surface; reran the collector; queried the exact output rows; ran `npm run check`; ran all 27 frozen Deno function checks plus MCP JWT auth; served the production build; drove 20 routes against the fresh API with a real browser and captured every response, body, error channel, and screenshot.
- `exit_codes`: Supported CLI 2.111.0 bootstrap, 13 database files/398 assertions, Edge checks, JWT test, final Node 22 gate, and browser journey all `0`. CLI 2.101 exposed legacy automatic grant behavior and is recorded as an unsupported-runtime attack, not accepted as the production baseline.
- `artifacts`: `.vddp/logs/scheduled-ingest-option-b-critique2-current-start-safe.log`; `.vddp/logs/scheduled-ingest-option-b-critique2-current-all-pgtap.log`; `.vddp/artifacts/scheduled-ingest-option-b-live-response-with-fixture.json`; `.vddp/logs/scheduled-ingest-option-b-critique2-live-rows-with-fixture.log`; `.vddp/logs/scheduled-ingest-option-b-critique2-root-check-final.log`; `.vddp/logs/scheduled-ingest-option-b-critique2-edge-check.log`; `.vddp/logs/scheduled-ingest-option-b-critique2-edge-auth.log`; `.vddp/logs/scheduled-ingest-option-b-critique2-browser.json`; `.vddp/artifacts/scheduled-ingest-option-b-critique2-browser/`.
- `observations`: The real collector created sourced Switzerland metadata and a completed scrape run (`fetched=1`, `created=1`, `failed=0`). All 20 browser routes returned HTTP 200; 70 API calls succeeded; console, page, request, and HTTP error arrays were empty. The UI visibly rendered the fixture and real Switzerland metadata while withheld derived relationships remained absent.
- `decision`: `keep` — the supported runtime proves the clean-deployment contract and the real user path.
- `risks`: The Edge runtime logged one wall-clock-duration warning after the successful external metadata request; it then performed normal isolate termination and produced no application error. The root lint baseline still contains 147 pre-existing warnings and zero errors.
- `next_todo`: Complete two hostile rounds against live HTTP authorization, legacy upgrade ACLs, workflow bypasses, visual output, logs, and secret hygiene.

## Hostile adversarial round 1

- `goal`: Break the service-role boundary through real HTTP mutations and legacy upgrade state.
- `changes`: Expanded migration column-ACL normalization from nine named relations to every public table/partition/view/materialized view/foreign table; expanded the regression assertion to the same full relation surface.
- `commands`: Sent live service-role writes to `politician_positions`, `politician_associations`, `data_sources`, `review_queue`, and politician deletion; sent an anon politician insert; sent and read back an approved politician update; enumerated effective DML/default/column ACLs; injected `INSERT(id)` on unrelated `review_queue`, reapplied the migration, and reran all 26 writer assertions.
- `exit_codes`: First two HTTP probes returned `400` because the hostile payload used nonexistent columns and were discarded as non-authorization proof; schema inspection `0`; corrected probes returned expected `403/42501`; all other forbidden probes returned expected `401/403/42501`; approved update/read returned `200`; injected-upgrade cleanup and pgTAP returned `0`.
- `artifacts`: `.vddp/logs/scheduled-ingest-option-b-hostile1-http.log`; `.vddp/logs/scheduled-ingest-option-b-hostile1-http-corrected.log`; `.vddp/logs/scheduled-ingest-option-b-hostile1-target-columns.log`; `.vddp/logs/scheduled-ingest-option-b-hostile1-acl-universe.log`; `.vddp/logs/scheduled-ingest-option-b-hostile1-column-upgrade.log`; `.vddp/artifacts/scheduled-ingest-option-b-hostile1/`.
- `observations`: The final effective DML universe is exactly `INSERT/UPDATE` on six approved tables (12 grants), postgres future-table defaults contain no service-role grant, all public column ACLs are clear, and every forbidden HTTP response contains the expected PostgreSQL `42501 permission denied` body.
- `decision`: `keep` — fixed a real upgraded-installation bypass that the initial table-level checks could miss.
- `risks`: Direct table writes remain intentionally available only to the six retained collectors; their semantic publication quality remains a later canonical-review migration.
- `next_todo`: Attack workflow/runtime integration, inspect the rendered pixels and real logs, run secret hygiene, and repeat supported-runtime regressions.

## Hostile adversarial round 2

- `goal`: Find half-wired workflow paths, UI defects, hidden runtime errors, leaked credentials, and verification false positives.
- `changes`: Replaced the unused `for i in $(seq 1 20)` workflow loop with `for _ in {1..20}` after pinned Actionlint 1.7.7 confirmed ShellCheck SC2034.
- `commands`: Read the entire ingestion workflow and exact seeder/reference scan; visually opened the full home, Switzerland, relationships, and sources screenshots; read complete Edge/PostgREST logs and the relevant Kong/database spans; scanned task artifacts for the exact service-role key, JWT secret, API secret, and private-key blocks; ran pinned Actionlint; reran all 13 database files/398 assertions; ran the app test alone and the complete Node 22 gate sequentially; ran `git diff --check`, file-size, TODO-marker, and touched-content reviews.
- `exit_codes`: Pinned Actionlint first returned `1` with SC2034 and final returned `0`. A deliberately parallel full Node gate returned `1` on one loading-state timeout; the same app test immediately passed 3/3 in isolation and the sequential full gate passed `0` with 109/109 files and 525/525 tests. Final database suite `0`; secret scan and hygiene checks `0`.
- `artifacts`: `.vddp/logs/scheduled-ingest-option-b-hostile2-bypass-scan.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-runtime-findings.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-{db,rest,edge_runtime,kong}.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-secret-scan.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-actionlint-final.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-all-pgtap-final.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-app-repro.log`; `.vddp/logs/scheduled-ingest-option-b-hostile2-root-check-sequential-final.log`.
- `observations`: Pixel inspection showed a coherent fixture on home, real Swiss metadata and Bern on `/country/ch`, an explicit zero-derived-data state on relationships, and the complete source policy/catalog. Runtime logs contained only expected startup races, the successful metadata request followed by normal isolate termination, and the deliberate `42501` probes; no unexplained application failure appeared. No task artifact contains the current service-role key, JWT secret, API secret, or a private-key block.
- `decision`: `keep` — every confirmed hostile finding was fixed, and the final supported-runtime/user-path evidence is clean.
- `risks`: Build output still reports existing chunks above 500 kB, especially the visual-editor bundle. This is a performance follow-up, not an Option B authorization failure. Parallel full-suite execution can exceed the current app test's one-second async wait under contention; the CI path is sequential and passed, but future intentional parallelization should first characterize and harden that timeout.
- `next_todo`: Preserve evidence, stop only disposable services, confirm the main node remains healthy, then choose the next production-readiness gate.

## Cleanup and completion assessment

- `goal`: Leave the workstation in a recoverable state without touching the user's main Supabase project or dirty worktree.
- `changes`: No repository code change; stopped the disposable preview and the `scheduled-ingest-option-b-current` stack with Supabase volume backup enabled.
- `commands`: Queried main Auth health and `get_public_country_stats`; stopped preview with SIGINT; ran pinned `supabase stop` against the explicit disposable workdir; inspected listeners; queried main Auth health again.
- `exit_codes`: Main Auth and public RPC returned HTTP `200` before cleanup; preview SIGINT returned expected `1`; disposable stop returned `0`; main Auth returned HTTP `200` after cleanup.
- `artifacts`: `.vddp/artifacts/scheduled-ingest-option-b-main-auth-health.json`; `.vddp/artifacts/scheduled-ingest-option-b-main-public-rpc.json`; `.vddp/artifacts/scheduled-ingest-option-b-main-auth-health-after-cleanup.json`; `.vddp/logs/scheduled-ingest-option-b-cleanup.log`.
- `observations`: Only the user's main ports `54321/54322` remain listening. The disposable database was backed up by the CLI and can be resumed; the main public RPC body remains the actual bounded value `[]`.
- `decision`: `keep` — Option B is production-quality at the local schema/workflow gate and all required critique/adversarial rounds are complete.
- `risks`: Hosted deployment is not performed because valid Supabase management authorization is still external to this workspace. A local pass does not substitute for a hosted migration smoke test, key-management setup, mirror operators, or legal review.
- `next_todo`: Audit the remaining production-readiness ledger and advance the highest-value gate that does not require external credentials or operator decisions.
