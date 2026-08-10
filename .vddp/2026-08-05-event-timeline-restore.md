# Event Timeline restoration — 2026-08-05

## Iteration 1 — orient and characterize

- `goal`: Find the root cause of the empty `/timeline` page without disturbing the dirty worktree.
- `changes`: No source changes. Traced `src/pages/Timeline.tsx` to `political_events`, inspected grants/migrations, inspected the production availability snapshot, and audited the live Parltrack activity-dump schema.
- `commands`: Local PostgreSQL counts and grants; `rg`/`sed` over the timeline, importer, migrations, and workflow; Tor-routed HEAD/download checks; full raw-dump category/date/source audit.
- `exit_codes`: All diagnostic commands exited 0.
- `artifacts`: `.vddp/artifacts/timeline-restore/ep_mep_activities-2026-07-24.json.zst`; `.vddp/artifacts/timeline-restore/parltrack-candidate-audit.json`.
- `observations`: The local table initially had 0 events. The reviewed source artifact is 49,746,437 compressed bytes, SHA-256 `99803cfac3abeb37c7250d5b2c02104e75ca3eebfa941e7f93969f1b3d4f1e9b`, and 469,597,665 decompressed bytes. The live dump uses `date` and current categories such as `CRE`, `WQ`, `OQ`, `MINT`, `COMPARL`, and `COMPARL-SHADOW`; the old parser expected mostly legacy fields/categories.
- `decision`: `keep` — repair the canonical importer and seed from the reviewed immutable artifact.
- `risks`: Upstream schemas remain mutable; unlinked activity rows cannot support exact evidence provenance.
- `next_todo`: Make source collection fail closed through Tor, update live-schema normalization, and run a full dry plan.

## Iteration 2 — implement and apply

- `goal`: Restore source-backed events through the existing ingestion path while protecting the operator's residential IP.
- `changes`: Added bounded binary Tor download support to `scripts/tor-curl.ts`; made `scripts/sync-parltrack.ts` require loopback Tor, an explicit direct-network override, or a reviewed offline artifact; added SHA-256 reporting, bounded streaming, current category/date handling, deterministic UTC parsing, direct HTTPS evidence requirements, representative dry-run samples, and idempotent apply reporting.
- `commands`: Started `collector-tor`; checked `https://check.torproject.org/api/ip`; downloaded and validated the Parltrack dump; ran a complete offline dry run; applied `node --experimental-strip-types scripts/sync-parltrack.ts --apply --activities --input-dump ...` under Node 22.
- `exit_codes`: Tor verification 0; dump validation 0; full dry run 0; apply 0.
- `artifacts`: `.vddp/artifacts/timeline-restore/parltrack-corrected-full-dry-run.log`; `.vddp/artifacts/timeline-restore/parltrack-apply.log`; `.vddp/artifacts/timeline-restore/parltrack-candidate-audit.json`.
- `observations`: Tor reported `IsTor: true`. The corrected plan contained 81,745 rows / 81,744 unique event keys, one harmless exact duplicate, zero conflicting keys, zero invalid/non-HTTPS source URLs, and zero unknown dates. Apply created 81,744 events. The public table then contained 108,869 rows because 27,125 previously restored historical public rows were also present.
- `decision`: `keep` — the importer restored the page without deleting or rewriting unrelated historical data.
- `risks`: 17,146 older restored rows retain a 1970 unknown-date sentinel. They sort last and were not created by this import; deleting or rewriting them would be a separate data-destructive decision.
- `next_todo`: Inspect the actual rendered page, repair scheduled recurrence, and attack retries/failures.

## Critique pass 1 — schema, recurrence, and verification discipline

- `goal`: Challenge whether the restoration was complete, evidence-bound, and reproducible rather than a one-off seed.
- `changes`: Added current Parltrack category coverage and exact sample output; rejected non-HTTPS evidence outside the known European Parliament upgrade path; replaced the scheduled legacy `scrape-mep-reports` call with the canonical `--activities` importer while keeping the existing dispatch target; updated the publication-gate test to inspect the actually scheduled activity function; renamed the workflow job; documented Tor/offline/direct-runner privacy modes.
- `commands`: Full corrected dry run; raw-schema audit; focused Vitest; ESLint; actionlint; failed test rerun under `set -euo pipefail` after correcting the function-boundary matcher.
- `exit_codes`: Initial new static guard failed 1 because its matcher was wrong; patched rerun exited 0 with 36/36 focused tests and actionlint success.
- `artifacts`: `.vddp/artifacts/timeline-restore/parltrack-corrected-full-dry-run.log`; focused command output retained in the session transcript.
- `observations`: The initial verification shell could allow a later successful command to mask an earlier test failure. All subsequent multi-gate commands use fail-fast/pipefail semantics. The canonical scheduled importer is now statically asserted and the legacy HTTP edge-function call is absent from the workflow.
- `decision`: `keep` — confirmed issues were fixed rather than waived.
- `risks`: The workflow has not been pushed or executed on GitHub; remote execution still depends on configured repository secrets and the runner containing `zstd`.
- `next_todo`: Attack corrupt archives and partial-ingestion atomicity.

## Critique pass 2 — corrupt archive atomicity

- `goal`: Prove a bad or truncated source archive cannot partially populate the event table.
- `changes`: Added a complete `zstd -t` preflight before parsing, so no batch can be emitted before the entire compressed stream validates. Added a deliberately corrupt private test artifact and retained its rejection log.
- `commands`: Ran the corrupt offline artifact while comparing PostgreSQL counts before/after; replayed the full valid artifact after the preflight change.
- `exit_codes`: Corrupt importer exited 1 as required; assertion harness exited 0; valid replay exited 0.
- `artifacts`: `.vddp/artifacts/timeline-restore/corrupt-parltrack-dump.zst`; `.vddp/artifacts/timeline-restore/parltrack-corrupt-input.log`; `.vddp/artifacts/timeline-restore/parltrack-post-validation-replay.log`.
- `observations`: Corrupt input produced `zstd validation failed with exit code 1`; event count remained exactly 108,869. The valid 49.7 MB artifact passed complete-stream validation, planned 81,745 events, created 0 on replay, and left the count unchanged.
- `decision`: `keep` — closes the confirmed partial-write risk.
- `risks`: Database/network failure during a valid multi-batch upsert can still leave an incomplete but safely retryable import; uniqueness keys make the next run converge.
- `next_todo`: Perform independent hostile replay and anonymous-boundary rounds, then run repository-wide gates.

## Adversarial round 1 — duplicate/replay attack

- `goal`: Attempt to duplicate the entire restored dataset by replaying the exact hash-verified input.
- `changes`: No additional source changes.
- `commands`: Re-ran the full valid artifact with `--apply --activities --input-dump` and compared database counts.
- `exit_codes`: Importer 0; count assertions 0.
- `artifacts`: `.vddp/artifacts/timeline-restore/parltrack-idempotency-replay.log`; `.vddp/artifacts/timeline-restore/parltrack-post-validation-replay.log`.
- `observations`: Both replays planned 81,745 events, created 0, and preserved the table at 108,869 rows.
- `decision`: `keep` — duplicate resistance is proven on the full source, not a sample.
- `risks`: A future change to the event uniqueness contract must retain this replay test.
- `next_todo`: Attack public/private response separation and drive the UI as an anonymous user.

## Adversarial round 2 — public boundary and real-user runtime

- `goal`: Try to exfiltrate private event payloads anonymously and prove the intended public view remains functional end to end.
- `changes`: No additional runtime changes; removed one Markdown trailing-space defect found by final `git diff --check`.
- `commands`: Anonymous REST request for `raw_data`; anonymous request for explicit public event columns; Playwright Chrome drive of `/timeline` and filtered URL; service status/journal inspection; `npm run typecheck`; `npm run lint`; full `npm test -- --run`; `npm run build`; actionlint; focused ESLint; `git diff --check`.
- `exit_codes`: Anonymous private read HTTP 401 as required; public projection HTTP 200; browser smoke 0; service/log checks 0; typecheck 0; lint 0; full tests 0; build 0; actionlint 0; diff check 0.
- `artifacts`: `.vddp/artifacts/timeline-restore/security/anonymous-raw-data.json`; `.vddp/artifacts/timeline-restore/security/anonymous-public-events.json`; `.vddp/artifacts/timeline-restore/timeline-browser-smoke.json`; `.vddp/artifacts/timeline-restore/browser/timeline-populated.png`; `.vddp/artifacts/timeline-restore/browser/timeline-filtered.png`; `.vddp/artifacts/timeline-restore/quality/typecheck.log`; `.vddp/artifacts/timeline-restore/quality/lint.log`; `.vddp/artifacts/timeline-restore/quality/test.log`; `.vddp/artifacts/timeline-restore/quality/build.log`; `.vddp/artifacts/timeline-restore/quality/poli-track-local-journal.log`.
- `observations`: Chrome rendered 108,869 total events and 100 first-page rows; first item was a 2026 Parliament budget opinion attributed to Tomáš ZDECHOVSKÝ with an official HTTPS PDF. Czech + parliamentary-record + legislation filters produced 100 rows and page 1/25. Browser console errors, page errors, request failures, and HTTP errors were all empty. The suite passed 537/537 tests. Lint reported 0 errors and 147 pre-existing warnings. The production build completed with existing large-chunk warnings. The local service remained active and its inspected journal contained no error markers.
- `decision`: `keep` — the empty-timeline failure is fixed locally and protected against the tested regression/failure modes.
- `risks`: GitHub scheduling is source-ready but not remotely exercised or deployed in this session. Existing lint and build-size warnings remain outside this timeline-specific scope. The historical 1970 sentinel rows remain a separate correction project.
- `next_todo`: Hand off the working local URL; seek explicit approval separately for the pending budget/influence database permission changes.
