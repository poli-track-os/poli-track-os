# MCP writer and first Wikidata business-link seed

## Iteration 1 — orient and live boundary audit

- `goal`: Establish the real MCP/auth/schema state and a measurable seed baseline before changing code.
- `changes`: None; read-only repository and live Supabase inspection. Tightened the ignored local `.env` mode from `0664` to `0600`.
- `commands`: `rg`/`sed` over MCP, auth, schema, ingestion, and source-catalog paths; Tor-routed PostgREST count queries; Supabase CLI project check.
- `exit_codes`: Repository/live reads `0`; Supabase management API check `1` with HTTP 401.
- `artifacts`: `.vddp/2026-08-02-mcp-writer-seed.md`; local `.env` mode `0600` (ignored).
- `observations`: Live counts included 11,296 politicians, 65,083 relationships, 3,538 claims, 278 politician investments, zero company officers, zero beneficial-ownership rows, and zero review rows. The repository had an unenforced legacy API-key table and a read-only MCP. Existing HATVP/EP investment rows mean this cannot honestly be called the database's literal first seed.
- `decision`: `keep` — use the canonical pending-review path for the live seed; build the new OAuth proposal path but do not claim it is deployed.
- `risks`: Saved Supabase management credential is unauthorized, so migrations/functions cannot be deployed from this session.
- `next_todo`: Implement the SDK v2 proposal-only writer and prove its database boundary locally.

## Iteration 2 — SDK v2 OAuth proposal writer

- `goal`: Add a narrow external contributor surface that can propose evidence-backed relationships but cannot publish or edit graph edges.
- `changes`: Migrated Node and Deno MCP surfaces to official SDK v2/protocol `2026-07-28`; added scoped JWT verification, protected-resource metadata, strict proposal schemas, dedicated REST adapter, immutable evidence/proposal/audit migration, quotas, replay/idempotency checks, and publication-free RPC.
- `commands`: `npm --prefix mcp-server test`; root targeted Vitest; `npx deno@2.5.6 check ...`; disposable PostgreSQL 17 execution of `supabase/tests/mcp-proposal-ingestion.sql`.
- `exit_codes`: All listed verification commands `0`.
- `artifacts`: `mcp-server/src/tools/relationships-propose.ts`; `supabase/functions/mcp/`; `supabase/functions/relationship-proposals/`; `supabase/functions/oauth-protected-resource/`; `supabase/migrations/20260802180000_mcp_proposal_ingestion.sql`; `supabase/tests/mcp-proposal-ingestion.sql`.
- `observations`: Official v2 client negotiated `2026-07-28`; 11 tools appeared without a token and 12 with one; writer calls targeted only the quarantine endpoint. Fresh SQL test ended with one evidence row, one proposal, and one audit row after replay and adversarial cases.
- `decision`: `keep` — source implementation meets the proposal-only boundary.
- `risks`: Remote migration/functions remain undeployed; Supabase OAuth server is beta and does not provide the required machine client-credentials flow.
- `next_todo`: Critique authentication, transport, and database validation assumptions twice.

## Iteration 3 — writer critique pass 1

- `goal`: Attack cross-host authorization, non-text evidence, and transport wiring.
- `changes`: Allowed both configured resource and Supabase hosts; required a deterministic locator for non-text evidence; added HTTP client tests.
- `commands`: Root MCP Vitest; Deno check; PostgreSQL proposal test.
- `exit_codes`: All `0`.
- `artifacts`: `supabase/functions/mcp/auth.ts`; `supabase/migrations/20260802180000_mcp_proposal_ingestion.sql`; `src/test/mcp-api-client.test.ts`.
- `observations`: Wrong-host resources, missing binary locators, replayed challenges, wrong hashes, and unauthorized predicates fail closed.
- `decision`: `keep` — confirmed issues fixed without adding a publication path.
- `risks`: Strict URL and payload rules may reject future source variants until deliberately versioned.
- `next_todo`: Drive the MCP through an official client and attack half-wired protocol behavior.

## Iteration 4 — writer critique pass 2

- `goal`: Detect invented/half-wired SDK behavior and database-schema bypasses.
- `changes`: Replaced direct stdio transport usage with SDK v2 `serveStdio`; added database-level unknown-field rejection and credential-bearing URL rejection; restored all 11 reads and four prompts in the Deno adapter.
- `commands`: `npm --prefix mcp-server test`; targeted root tests; Deno check; PostgreSQL proposal test.
- `exit_codes`: All `0`.
- `artifacts`: `mcp-server/test/stdio-e2e.test.ts`; `supabase/functions/mcp/read-surface.ts`.
- `observations`: The official client initially exposed a modern-negotiation failure that unit mocks missed; the corrected transport passed real `tools/list` and writer invocation.
- `decision`: `keep` — protocol and tool visibility are now exercised through real entry points.
- `risks`: npm publication and remote deployment are still separate unperformed release actions.
- `next_todo`: Build a Tor-only, pending-review seed over the existing roster.

## Iteration 5 — seed design and rejected dry run

- `goal`: Collect direct business-affiliation candidates without equating missing end dates or collaborative data with truth.
- `changes`: Added loopback-only Tor client, curl wrapper, Wikidata extractor, identity-gap report, private artifacts, and pending-review apply path.
- `commands`: Tor bootstrap and `check.torproject.org/api/ip`; multiple 20/100-row pilots; full dry run to `2026-08-02-full-dry-run`; aggregate and full-record `jq` inspection.
- `exit_codes`: Initial Wikidata `maxlag` pilot `1`; corrected pilots/full dry run `0`.
- `artifacts`: `scripts/tor-curl.ts`; `scripts/collect-wikidata-business-links.ts`; `src/lib/wikidata-business-links.ts`; `infrastructure/onion/torrc.client`; rejected dry-run private artifacts.
- `observations`: External-ID parsing initially resolved only 50 politicians; accepting the existing `wikidata:Q...` format and aliases raised deterministic coverage to 10,441. The rejected full dry run produced 1,068 employer and five generic ownership rows; actual ownership objects included pets and a book. Wikidata P3320 was also found to be organization-to-person, not person-to-organization.
- `decision`: `discard` — do not apply the first full bundle.
- `risks`: Collaborative statements are often historical and sparsely referenced; no end qualifier is not proof of current activity.
- `next_todo`: Remove generic ownership, implement inverse board lookup, and repeat the full dry run.

## Iteration 6 — corrected full seed

- `goal`: Seed only correctly oriented employer/career and board-member candidates, with every row hidden for review.
- `changes`: Excluded P1830; added bounded inverse P3320 discovery plus exact organization-statement validation; added deterministic relationship IDs and replay repair; wrote explicit temporal warnings.
- `commands`: Full Tor dry run to `2026-08-02-corrected-full-dry-run`; aggregate/full board-record inspection; live `--apply` run to `2026-08-02-applied`; Tor-routed service/public readback.
- `exit_codes`: All `0`.
- `artifacts`: `data/wikidata-business-links/live/2026-08-02-applied/collection-report.json`; private raw/normalized/unresolved files below that directory; `docs/data-seeding.md`.
- `observations`: 10,441/11,296 politicians scanned; 853 unresolved identity gaps and two missing entity IDs; 1,068 employer plus 14 board candidates across 786 politicians; zero generic ownership and zero duplicate keys. Apply created 1,082 relationships and exactly 1,082 review rows. Anonymous PostgREST returned total zero while service-role readback returned 1,082 pending rows.
- `decision`: `keep` — live rows are useful quarantine candidates, not published claims.
- `risks`: Only 52 candidates have a start qualifier and 51 have a direct reference URL; primary-source review is mandatory. Coverage is not all registries or all politicians.
- `next_todo`: Attack publication-gate bypasses in service-role read functions.

## Iteration 7 — adversarial review round 1

- `goal`: Try to exfiltrate pending rows through read paths that bypass RLS.
- `changes`: Added explicit `pending_review=false` filters to graph traversal, entity relationships/events, actor/proposal/timeline reads, and event counts; added regression tests; fixed nearby Deno query/cast typing exposed by the broader check.
- `commands`: Anonymous live graph request; targeted Vitest; Deno check of seven entry points; MCP official-client E2E.
- `exit_codes`: Live graph request HTTP 404 (function not deployed); final tests/checks `0`.
- `artifacts`: `src/test/pending-review-edge-functions.test.ts`; patched Edge Function sources.
- `observations`: No live graph endpoint was deployed, so it did not expose the seed. Repository code nevertheless had a real service-role/RLS bypass risk; all affected read paths now filter explicitly.
- `decision`: `keep` — confirmed security defect fixed before deployment.
- `risks`: The fix cannot protect a remote deployment until the functions are actually deployed.
- `next_todo`: Replay live writes and confirm no duplication or public visibility.

## Iteration 8 — adversarial review round 2

- `goal`: Break idempotency, review-row consistency, privacy, and documentation truthfulness.
- `changes`: Replayed a 20-politician apply subset; corrected stale MCP/operator docs; documented the source-coverage boundary.
- `commands`: `collect-wikidata-business-links.ts --apply --limit 20 ...`; service/public count queries; complete report and stored-row reads; root and MCP quality gates.
- `exit_codes`: Replay and targeted gates `0`.
- `artifacts`: `data/wikidata-business-links/live/2026-08-02-idempotency-replay/collection-report.json`; `docs/mcp.md`; `docs/operator-privacy.md`; `docs/data-seeding.md`.
- `observations`: Replay recollected one candidate but created zero entities, aliases, relationships, or review rows. Public count remained zero. Documentation no longer calls the source implementation deployed or the proposal writer a direct edit key.
- `decision`: `keep` — idempotency and quarantine survived a user-style replay.
- `risks`: A complete global official-registry crawl remains a multi-source program constrained by identity gaps, source terms, credentials, and unconverted older collectors that are not Tor-safe.
- `next_todo`: Deploy the migration/functions with a valid management credential, register an owner-approved OAuth principal, then migrate official registry collectors one at a time through the Tor transport.

## Iteration 9 — final release gate and live readback

- `goal`: Re-run the complete application, MCP, SQL, Tor, and live-quarantine gates from the restored lockfile and record unresolved release risks.
- `changes`: Restored the root install with `npm ci` after a Deno auto-node-modules check had replaced one locked TanStack package; corrected two documentation phrases so they describe evidence objects and scoped writes precisely. No dependency versions were changed.
- `commands`: `npm run lint -- --quiet && npm run typecheck && npm test -- --run && npm run build`; `npm --prefix mcp-server test`; `npm --prefix mcp-server audit --omit=dev`; disposable PostgreSQL 17 migration plus `supabase/tests/mcp-proposal-ingestion.sql`; Tor-routed `check.torproject.org` and service/anonymous PostgREST readback; `git diff --check` and direct-mutation/publication-filter static checks; `npm audit --omit=dev` and `npm audit fix --dry-run`.
- `exit_codes`: Application lint/type/test/build `0`; MCP tests and production audit `0`; corrected PostgreSQL harness `0`; Tor/live readback `0`; static adversarial checks `0`; root production audit `1` because six existing findings remain. The first disposable PostgreSQL harness exited `3` because stock PostgreSQL lacked Supabase's built-in `supabase_auth_admin`; adding that role to the test fixture made the unchanged migration and assertions pass. An attempted `npm --prefix mcp-server run typecheck` exited `1` because the package intentionally exposes `build` as its TypeScript check; the preceding MCP build/test had passed.
- `artifacts`: `dist/`; `mcp-server/dist/`; `data/wikidata-business-links/live/2026-08-02-applied/collection-report.json`; this append-only run log.
- `observations`: 89 root test files/432 tests passed, two official-client MCP E2E tests passed, the production build completed, and the SQL test finished with one evidence/proposal/audit row after its rejection/replay cases. Tor reported `IsTor=true`; live readback found 1,082 service-visible pending relationships (1,068 employer, 14 board), 1,082 pending review rows, and zero anonymous pending rows. The remote `/functions/v1/mcp` still returns HTTP 404 because the functions and migration are not deployed. The root application audit reports three moderate and three high production findings; non-breaking remediation would touch 22 packages, while full remediation requires major upgrades, so it was not mixed into this feature/security delta without a separate dependency review.
- `decision`: `keep` — the source implementation and first quarantine seed are verified; remote MCP availability is explicitly blocked rather than misreported.
- `risks`: The live remote writer/onion gateway is not operational until an authorized Supabase deployment occurs. Tor hides collector traffic from source/upstream sites but does not erase account, payment, commit, document-metadata, or timing attribution. Root web dependencies and the Node 20 versus declared Node 22 environment mismatch remain separate release risks.
- `next_todo`: Obtain a valid Supabase management session, deploy and smoke-test the migration/functions, configure an owner-approved OAuth principal, remediate the root dependency audit under a reviewed lockfile change, then onboard primary registries one jurisdiction at a time.
