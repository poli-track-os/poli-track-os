# Investigative newsroom and resilient node network

## Task start and TODO triage

- `goal`: Implement the private newsroom, evidence-bound publisher, connector/canvas workflows, and verified read-only public-node distribution while preserving the dirty worktree.
- `changes`: Selected `PROFILE: ENGINEERING`; defined release boundaries and retained production deployment as an external credential/operator gate.
- `commands`: Repository status, architecture reads, baseline root/MCP test suites, local Supabase startup/reset, schema and function inspection.
- `exit_codes`: Baseline root tests `0` (89 files/432 tests); initial local database reset and tests `0`; Node 22 availability probe showed the host remains Node 20.
- `artifacts`: This append-only log; existing `.vddp/2026-08-02-mcp-writer-seed.md` provides inherited MCP/seed provenance.
- `observations`: The closest canonical paths are the existing Supabase SECURITY DEFINER RPC boundary, SDK-v2 MCP adapters, pending-review publication filters, React lazy routes, and hardened onion Compose package. Remote Supabase authorization is invalid, so source implementation and local proof are possible but hosted deployment is not.
- `decision`: `keep` — extend those paths; do not create a second auth/database stack or misrepresent local proof as production deployment.
- `risks`: The requested system is safety- and legally-sensitive; provider OAuth, KMS/Vault, offline TUF keys, independent mirrors, and SecureDrop hardware require external operator action.
- `next_todo`: Complete the security/data foundation, then connectors, canvas, and release-node packages in bounded major items.

### Mandatory TODO triage answers

1. **Security/data foundation** — Gold standard: forced-RLS private tables plus narrow transactional domain functions, immutable versions, evidence checks, idempotency, independent review, and executable restore/audit tests. Existing code: the MCP proposal quarantine and pending-review gates are reusable. Online sources: required for versioned MCP/Supabase behavior and checked against installed official SDKs. Literature: no separate papers are required; this is production security engineering rather than a scientific novelty claim.
2. **Connector/sync plane** — Gold standard: least-privilege provider capabilities, previewable deterministic plans, managed push only, no deletion propagation, explicit conflicts, cursors, and local path confinement. Existing code: connector tables exist but no executable domain functions/adapters do. Online sources: required for current Drive and Zotero contracts; use official provider documentation. Literature: not required.
3. **Visual newsroom** — Gold standard: authenticated lazy route, self-hosted Excalidraw component/assets, version-checked saves/conflict copies, evidence-only image ingestion, and E2EE local boundary. Existing code: React lazy routing and diagram RPCs are reusable; no visual editor exists. Online sources: required for the current Excalidraw component API and package compatibility. Literature: not required.
4. **Public releases/nodes** — Gold standard: deterministic bundles, TUF rollback/freeze/mix-and-match defenses, content hashes/CIDs, staged verified import, atomic switch, prior-release fallback, strict public-only allowlist, onion/local modes, and failover tests. Existing code: hardened onion gateway is reusable; no release builder/node package exists. Online sources: required for TUF and Kubo versioned behavior. Literature: not required.
5. **SecureDrop boundary** — Gold standard: documentation and handoff validation only; absolutely no API, credential, count, log, or document bridge. Existing code: none. Online sources: official SecureDrop operational documentation is required before operator deployment. Literature: not required.

## Iteration 1 — private security and publication core

- `goal`: Establish the database boundary before adding UI or third-party integrations.
- `changes`: Added editor/device identity, investigations/memberships, immutable notes/evidence/diagrams, AES/KMS versus age-recipient modes, leased jobs/outbox, audit chain, evidence attestations, search, analysis jobs, risk-tiered changesets/reviews/disputes, and the narrow public projection.
- `commands`: Repeated `npx --yes supabase@2.101.0 db reset --local --no-seed`; `npx --yes supabase@2.101.0 test db`.
- `exit_codes`: Final reset and 22 database assertions `0`.
- `artifacts`: `supabase/migrations/20260803120000_newsroom_core.sql` through `20260803124000_newsroom_queries.sql`; `supabase/tests/newsroom-security.sql`.
- `observations`: Tests exercise cross-investigation denial, E2EE plaintext exclusion, re-encryption receipt activation, exact locator attestation, diagram conflict copies, publication attribution, immutable transitions, outbox emission, and public/private grants.
- `decision`: `keep` — the database is fail-closed and locally reproducible.
- `risks`: KMS/Vault and worker executors remain external services; database functions cannot prove the correct remote infrastructure is configured.
- `next_todo`: Implement and attack the browser, local MCP, and remote MCP adapters.

## Critique pass 1 — API contracts

- `goal`: Find state-changing calls without replay safety, stale approvals, upload races, and weak OAuth challenge behavior.
- `changes`: Bound reviews to exact preview hashes; made preview and cancellation idempotent; required exact uploaded-object size before commit; rejected expired upload allocations; added per-tool OAuth challenges; tightened evidence source URLs; aligned Node 22 lock metadata.
- `commands`: Clean local database reset/tests; `npm run build && npm test` in `mcp-server`; official SDK-v2 HTTP client against local Edge MCP; unauthenticated newsroom HTTP call.
- `exit_codes`: Database 22 assertions `0`; MCP 3 end-to-end tests `0`; HTTP MCP smoke `0`; newsroom denial returned expected HTTP 401.
- `artifacts`: `supabase/functions/_shared/evidence-storage.ts`; `supabase/functions/mcp/newsroom.ts`; `supabase/functions/newsroom/index.ts`; MCP newsroom tool registry.
- `observations`: Anonymous MCP exposes exactly 11 reads; an unauthenticated `changeset_publish` receives `invalid_token`; a browser action without a session receives `AUTH_REQUIRED`; stale review approval no longer authorizes a changed preview.
- `decision`: `keep` — confirmed authorization and race defects were closed.
- `risks`: Authenticated remote testing awaits a real OAuth issuer/JWKS and owner-issued editor grants.
- `next_todo`: Complete API critique pass 2 with static contract parity and malicious input probes.

## Critique pass 2 — API payload and scope parity

- `goal`: Attack half-wired schemas, payload limits, scope-map drift, and drawing-code exposure across the browser, stdio, and remote MCP adapters.
- `changes`: Made analysis OAuth challenges match the database's actual `evidence:read` scope; removed full Excalidraw scene JSON from MCP canvas creation; bounded optional initial E2EE ciphertext to 64 KiB; generated empty server-side scenes; raised the browser-only bounded scene-save envelope to 20 MiB; added real-client schema assertions.
- `commands`: `npm test` in `mcp-server`; protected MCP call without authorization; Edge runtime hot reload/bundle observation.
- `exit_codes`: Four MCP end-to-end tests `0`; protected call returned expected HTTP 401; Edge runtime reloaded without bundle errors.
- `artifacts`: `mcp-server/test/stdio-e2e.test.ts`; aligned browser/remote/local newsroom registries.
- `observations`: The earlier MCP schema advertised a 15 MiB arbitrary scene even though the HTTP MCP ingress caps bodies at 1 MiB and the plan assigns scene editing to the UI. The corrected schema has no `scene_json`; preview and cancel schemas visibly require idempotency keys.
- `decision`: `keep` — all three transports now honor the drawing/security boundary without weakening browser canvas saves.
- `risks`: Full authenticated Edge parity still needs a real OAuth issuer and provisioned aal2 editor; this cannot be fabricated in a local anonymous smoke test.
- `next_todo`: Implement deterministic connector authorization/sync functions and a confined local companion.

## Connector major item — implementation

- `goal`: Make Drive/Obsidian/Zotero handshakes and pull/push previews executable without broad scopes, arbitrary URLs, arbitrary roots, silent overwrites, or propagated deletion.
- `changes`: Added connector account lifecycle, short-lived state plus client-held PKCE challenge, Vault-reference-only server completion, provider capability registry, authorization-bound browse jobs, deterministic expiring sync plans, explicit confirmation/hash consumption, watch configuration, revocation outbox, and local Obsidian/Zotero companion modules.
- `commands`: Read current official Google Drive and Zotero API documentation; repeated clean database reset/tests; MCP build/client tests; companion typecheck and Node tests.
- `exit_codes`: Database 26 assertions `0`; MCP four end-to-end tests `0`; companion build and five tests `0`.
- `artifacts`: `supabase/migrations/20260803125000_newsroom_connectors.sql`; connector tools in all API adapters; `companion/`.
- `observations`: Drive is fixed to `drive.file`; Zotero is pinned to local API v3 with monotonic-version/backoff helpers; Obsidian reads skip symlinks/hidden directories and writes only atomically beneath `Poli-Track/<investigation>/`; remote absence is retained as a tombstone, never executed as deletion.
- `decision`: `keep` — the sync transaction is preview/hash/confirm/job rather than direct provider mutation.
- `risks`: Google token exchange and long-term secrets require the declared external OAuth callback and Vault; no provider token is accepted by MCP or the browser action API.
- `next_todo`: Complete exactly two connector critique passes before beginning the visual workspace.

## Connector critique pass 1 — transaction-guard attack

- `goal`: Attempt direct service-role credential, connector, plan, and transition mutations after legitimate domain calls.
- `changes`: Replaced nullable GUC comparisons with fail-closed checks across all newsroom guards; clear one-operation capabilities after the guarded DML; require connector-domain capability for every account insert/update; require planning capability for plan/item inserts; added direct-forgery tests.
- `commands`: Clean database rebuild; 26 pgTAP assertions including direct mutation probes.
- `exit_codes`: Initial forged credential probe exposed a check-constraint path and exited `1`; fixed clean rebuild and suite exited `0`.
- `artifacts`: Hardened core/publication/integrity/connector migrations and `newsroom-security.sql`.
- `observations`: SQL `NULL <> 'allowed'` is not true, so it is unsafe in a fail-closed trigger. `IS DISTINCT FROM 'allowed'` plus immediate capability clearing closes both missing-setting and same-transaction reuse cases.
- `decision`: `keep` — confirmed cross-cutting database authorization defect fixed at its root.
- `risks`: PostgreSQL superusers remain outside in-database controls; operational access must remain restricted and audited.
- `next_todo`: Attack local filesystem races, canonical-plan logic, provider URL construction, and OAuth downgrade behavior.

## Connector critique pass 2 — local/provider attack

- `goal`: Break path confinement, conflict detection, temp-file cleanup, deterministic planning, Zotero loopback pinning, and Drive authorization scope.
- `changes`: Added no-follow file reads, hidden/traversal/cross-platform path rejection, managed-parent checks, atomic exclusive temp writes with cleanup, accurate last-synced-version conflicts, undefined-safe canonical hashing, encoded-dot Zotero path checks, bounded backoff, and mandatory client-held S256 PKCE for server Drive.
- `commands`: Companion typecheck plus five hostile filesystem/plan/provider tests; database reset/26 assertions; four real-client MCP tests.
- `exit_codes`: All final commands `0`.
- `artifacts`: `companion/src/obsidian.ts`; `sync-plan.ts`; `zotero.ts`; `contracts.ts`; `companion/test/companion.test.ts`.
- `observations`: Symlinked evidence and `.obsidian` metadata are not read; stale managed-note writes leave original bytes unchanged; encoded Zotero traversal is rejected; OAuth cannot start without an S256 challenge and configured HTTPS callback.
- `decision`: `keep` — confirmed first-pass sync and cleanup defects were repaired.
- `risks`: A malicious local process with permission to replace vault directories can race path checks; the companion should run under a dedicated user with the selected root not writable by untrusted processes.
- `next_todo`: Integrate the authenticated newsroom shell and self-hosted Excalidraw route through the existing diagram RPCs.

## Visual workspace major item — implementation

- `goal`: Provide a private, evidence-linked Excalidraw workspace without exposing arbitrary drawing code or a third-party collaboration service.
- `changes`: Added the authenticated canvas route, lazy-loaded self-hosted `@excalidraw/excalidraw`, immutable expected-version scene saves, conflict copies, diagram list/get/create/export contracts, evidence/entity internal links, restricted CSP assets, and E2EE fail-closed behavior.
- `commands`: Node 22 root typecheck; targeted newsroom routing and diagram tests; production Vite build.
- `exit_codes`: Typecheck, four diagram tests, two route tests, and production build all `0`.
- `artifacts`: `src/pages/NewsroomCanvas.tsx`; `src/lib/newsroom-diagram.ts`; `src/lib/newsroom-diagram-policy.ts`; `supabase/functions/_shared/diagram-scene.ts`; `public/excalidraw-assets/`.
- `observations`: Production output contains the lazy newsroom/canvas chunks and self-hosted Excalidraw assets. Server and client reject embedded binary/image elements until the evidence malware/MIME/KMS worker exists.
- `decision`: `keep` — the visual editor is wired through the existing immutable diagram path and fails closed at the unresolved evidence-image boundary.
- `risks`: Secure image drop is intentionally unavailable until the external KMS and malware-scanning worker are deployed; real-time multiplayer remains deferred.
- `next_todo`: Run exactly two visual critique-and-patch passes.

## Visual critique pass 1 — link and scene-boundary attack

- `goal`: Try route injection, malformed evidence/entity links, embedded images, and arbitrary Excalidraw element types.
- `changes`: Upgraded internal identifiers to strict UUIDs on both client and server; validated the investigation route before navigation; rejected image and embeddable elements before storage.
- `commands`: Targeted `newsroom-diagram.test.ts` and production typecheck.
- `exit_codes`: Four tests and typecheck `0`.
- `artifacts`: `src/lib/newsroom-diagram-policy.ts`; `src/lib/newsroom-diagram.ts`; `supabase/functions/_shared/diagram-scene.ts`.
- `observations`: Malformed internal IDs and non-UUID investigation routes no longer reach navigation; raw image/iframe-like scene content cannot bypass evidence ingestion.
- `decision`: `keep` — confirmed route and scene-boundary gaps were closed.
- `risks`: Excalidraw's browser serializer still needs to be treated as third-party input on every save.
- `next_todo`: Attack schema drift and actual package/runtime integration.

## Visual critique pass 2 — strict-schema and runtime attack

- `goal`: Detect extra top-level fields, malformed elements, hallucinated package APIs, and a half-wired browser-only integration.
- `changes`: Enforced strict top-level scene fields/source, object-shaped app state, an explicit stored-element type set, bounded valid element IDs, and no files; added malformed-field/element tests.
- `commands`: Targeted diagram tests; root typecheck; real production Vite build with 4,664 transformed modules. A direct Node ESM serializer experiment was also attempted.
- `exit_codes`: Product tests/typecheck/build `0`; the isolated direct-Node Excalidraw experiment failed on Excalidraw's browser-oriented `roughjs/bin/rough` resolution and was discarded without product changes.
- `artifacts`: Strict scene validator and production `dist/assets/Newsroom-*.js`/Excalidraw chunks.
- `observations`: The supported browser build resolves the installed component; the unsupported direct Node import does not. No test was kept that pretended the package has a Node serializer contract.
- `decision`: `keep` — browser integration is proven through the real app entry point and server input remains independently validated.
- `risks`: A browser end-to-end screenshot/interaction run still requires a provisioned AAL2 editor and production SSO.
- `next_todo`: Implement the E2EE local companion boundary.

## E2EE companion major item — implementation

- `goal`: Make end-to-end investigations cryptographically usable without server plaintext, server search, or server rendering.
- `changes`: Added official age-format streaming encryption to all authorized device recipients plus a distinct offline recovery recipient; private atomic writes; no-follow regular-file reads; exact size bounds and SHA-256 receipts; and a per-case Node SQLite FTS5 index with extensions disabled and mode `0600`.
- `commands`: Checked the official age implementation/format and official-author TypeScript package; Node 22 companion build; seven real filesystem/crypto/SQLite tests; production dependency audit.
- `exit_codes`: Build, seven tests, and audit `0`.
- `artifacts`: `companion/src/e2ee.ts`; `companion/src/local-search.ts`; `companion/test/companion.test.ts`; exact `age-encryption@0.3.0` lock.
- `observations`: Recovery-key decryption reproduces the complete source text; the ciphertext does not contain the sensitive sample; a wrong identity creates no output; local FTS returns the expected full evidence locator and removes stale text after update.
- `decision`: `keep` — cryptography and local search run through executable local primitives rather than server placeholders.
- `risks`: Device identities must be stored in an OS keychain and local plaintext/index storage requires full-disk encryption; downloaded keys cannot be revoked retroactively.
- `next_todo`: Run exactly two E2EE critique-and-patch passes.

## E2EE critique pass 1 — local-filesystem attack

- `goal`: Break no-clobber behavior, permissions, secure deletion, symlink handling, recipient recovery, and SQLite query bounds.
- `changes`: Used exclusive temporary files plus hard-link publication, rejected symlinked plaintext, required a distinct recovery recipient, enabled SQLite secure deletion/full sync/trusted-schema off, bounded IDs/content/queries, and verified directory/file modes.
- `commands`: Companion typecheck and seven hostile tests including wrong identity, existing output, symlink input, duplicate FTS update, empty operator-only query, and permissions.
- `exit_codes`: All `0`.
- `artifacts`: Hardened companion source and tests.
- `observations`: Failed decryptions leave no plaintext; stale output is never overwritten; evidence index files are not group/world accessible.
- `decision`: `keep` — confirmed local disclosure and overwrite risks were closed.
- `risks`: A same-user malicious process may still race local paths; run the companion under a dedicated account and do not place case roots in untrusted writable directories.
- `next_todo`: Attack receipt-to-ciphertext binding and runtime compatibility.

## E2EE critique pass 2 — cryptographic receipt attack

- `goal`: Prove the reported hashes describe the exact bytes encrypted/decrypted rather than a pathname reopened later.
- `changes`: Replaced post-operation pathname hashing with SHA-256 transform streams directly before and after age; pinned the companion to Node `>=22.22.2 <23` while `node:sqlite` remains experimental; asserted matching encryption/decryption receipts against independently computed hashes.
- `commands`: Full Node 22 companion build, seven tests, and dependency audit after the patch.
- `exit_codes`: All `0`; zero dependency findings.
- `artifacts`: Stream-bound digest implementation in `companion/src/e2ee.ts` and receipt assertions in `companion/test/companion.test.ts`.
- `observations`: The prior code reopened the source/output paths after crypto, so a local rename could make the receipt describe different bytes. The fixed digest is computed over the exact stream consumed/emitted by age.
- `decision`: `keep` — confirmed provenance-binding flaw repaired at the stream boundary.
- `risks`: Node's SQLite API emits an experimental warning; the upper engine bound forces an explicit compatibility review before Node 23.
- `next_todo`: Implement and attack deterministic public releases and the read-only mirror.

## Public node major item — implementation

- `goal`: Build a read-only volunteer mirror that verifies deterministic signed public releases, stages imports, survives interrupted updates, and offers public API/MCP/app access without newsroom data.
- `changes`: Added deterministic release/CID builder, TUF client verification, staged PostgreSQL import, app integrity marker and atomic switch, current/previous release retention, Kubo modes, safe HTTPS/onion fetch policy, public-only HTTP/MCP server, Caddy/Tor/Compose packaging, and node configuration UI/docs.
- `commands`: Node 22 node-agent build/tests; disposable PostgreSQL import and live HTTP/MCP integration; Compose/Caddy validation; generated local/public mode configuration probes.
- `exit_codes`: Ten node tests, live integration, build, audit, Caddy validation, and configuration probes `0`.
- `artifacts`: `infrastructure/poli-node/`; `src/pages/Newsroom.tsx` node configuration surface; `docs/operator-privacy.md`.
- `observations`: The integration imports a signed release, serves a real search and graph response, rejects cross-origin browser MCP, detects replay, repairs a tampered app tree, and recovers local state from PostgreSQL after a simulated cross-system interruption.
- `decision`: `keep` — one node can safely verify and serve a public release; network resilience itself still requires independent operators.
- `risks`: No production trust root, release signing keys, or three independent hosts are available locally; public DHT mode discloses the operator's network address by design.
- `next_todo`: Run exactly two public-node critique-and-patch passes.

## Public-node critique pass 1 — exposure and crash attack

- `goal`: Attack IP/port exposure, private SPA routing, integrity-marker disclosure, excessive database privilege, malicious archives, Tor proxy downgrade, and cross-system crash recovery.
- `changes`: Bound plaintext gateway HTTP to loopback and documented external TLS; reserved `0.0.0.0` only for opted-in public IPFS swarm; blocked `/newsroom*` and the app integrity marker; changed importer to `NOCREATEDB`; bounded zstd output; rejected unsafe archive types/paths; restricted Tor to credential-free local `socks5h`; added PostgreSQL-led reconciliation and tamper repair.
- `commands`: Live Compose/Caddy probes; role query; Kubo config query; generated mode inspection; node-agent unit/integration tests.
- `exit_codes`: All final checks `0`.
- `artifacts`: Hardened `configure.sh`, `Caddyfile`, `compose.yaml`, `app-release.ts`, `reconcile.ts`, `fetcher.ts`, and integration test.
- `observations`: `/newsroom/investigations` and `/.poli-track-integrity.json` return 404; local archive has no swarm/bootstrap/routing; runtime roles are not superuser/createdb/createrole; a damaged active app is restored from the verified archive.
- `decision`: `keep` — confirmed exposure, privilege, and interrupted-update gaps were repaired.
- `risks`: Onion anonymity depends on correct host/container routing and operational discipline; it cannot make a public-DHT node anonymous.
- `next_todo`: Attack irreversible release contents and future schema drift.

## Public-node critique pass 2 — irreversible-data attack

- `goal`: Try to replicate raw news, unreviewed/beneficial relationships, pending events, raw provider payloads, internal reviewer IDs, and future sensitive columns.
- `changes`: Removed raw-news, beneficial-ownership, and unevidenced association tables; replaced column denylisting with an explicit per-table column allowlist; removed raw/source payloads and Wikipedia blobs; filtered `pending_review` political events; retained only the evidence-bound public assertion projection for canonical newsroom publications.
- `commands`: Real local database export; full schema read; forbidden-field scan; complete sample-record reads; fresh disposable-PostgreSQL node test/integration; node dependency audit.
- `exit_codes`: Export and audit `0`; ten of ten node tests `0`.
- `artifacts`: `/tmp/poli-public-export-final.0lfJKE`; `infrastructure/poli-node/agent/src/database-export.ts`; release-policy regression test.
- `observations`: The real export contains 31 explicitly contracted tables and no `raw_data`, `raw_payload`, `source_payload`, `wikipedia_data`, processing errors, or candidate IDs. The sampled public assertion names `Alice Reporter`, carries the exact `{page: 1, heading: "Appointments"}` locator, registry URL/record, and `publication-v1` policy.
- `decision`: `keep` — future table columns are excluded until explicitly reviewed, closing the irreversible replication drift path.
- `risks`: Legacy public tables remain governed by their existing public-data semantics; legal/source-policy review is still required before producing a real P2P release.
- `next_todo`: Run the final whole-system adversarial rounds.

## Final adversarial round 1 — authorization, recovery, and entry-point attack

- `goal`: Assume the implementation is half-wired and attack production auth, database test isolation, mirror recovery, private routes, container ports, and real client contracts.
- `changes`: Enabled browser PKCE; made production newsroom auth fail closed without an owner-configured SSO provider while keeping password only in Vite development; wrapped pgTAP scripts in rollback transactions; corrected mirror reconciliation and exposure defects recorded above.
- `commands`: Full root Node 22 typecheck/438 tests/build/lint; MCP four real-client tests; companion seven tests; repeated pgTAP MCP `3/3` and newsroom `24/24` twice on clean PostgreSQL; live mirror HTTP/MCP/PostgreSQL checks.
- `exit_codes`: All product commands `0`; lint reports zero errors and 158 existing warnings.
- `artifacts`: Production `dist/`; transaction-isolated `supabase/tests/*.sql`; all package `dist/` trees.
- `observations`: Production newsroom chunk contains the disabled-until-SSO message and not the development password form; anonymous/protected MCP surfaces match scopes; repeated pgTAP runs no longer collide on committed fixtures.
- `decision`: `keep` — confirmed auth downgrade, fixture leakage, and recovery/exposure issues fixed.
- `risks`: Authenticated production smoke still needs valid Supabase/OAuth management authorization and an AAL2 editor.
- `next_todo`: Conduct the second independent hostile review focused on secrets, irreversible data, cryptographic binding, and dependency state.

## Final adversarial round 2 — secrets, irreversible release, crypto, and dependency attack

- `goal`: Search for leaked credentials/private bytes, fail-open export drift, unbound E2EE receipts, stale artifacts, and dependency claims that would require unsafe upgrades.
- `changes`: Added explicit release column contracts/pending-row filter and stream-bound age receipts; preserved the configured production SSO failure; made no major-version dependency changes.
- `commands`: Scoped secret scan; `git diff --check`; production-bundle auth string inspection; real public export and complete sample reads; full companion/node tests and audits; root production audit.
- `exit_codes`: Secret scan/diff/package tests/companion-node-MCP audits `0`; root audit `1` due six known moderate advisories with breaking fixes.
- `artifacts`: Final source and build outputs; public export at `/tmp/poli-public-export-final.0lfJKE`.
- `observations`: No key/token pattern was found. Root audit reports `fast-xml-parser`, nested Excalidraw `nanoid`, and React Router advisories; suggested remediations include breaking major/downgrade changes and were not applied without explicit approval.
- `decision`: `keep` — all confirmed implementation flaws were fixed; the dependency findings are transparently retained as a release blocker rather than silently forcing major upgrades.
- `risks`: Production release remains gated on dependency triage approval, OAuth/KMS/TUF operations, independent hosts, legal review, and separate SecureDrop readiness.
- `next_todo`: Remove disposable test infrastructure, capture final status, and hand off without claiming external deployment completion.

## Final verification and cleanup

- `goal`: Leave reproducible evidence, no synthetic infrastructure, and an honest production-readiness boundary.
- `changes`: Stopped and removed the disposable `poli-track-db-tests` container; retained the user's normal local Supabase and unrelated containers; made no commit, push, reset, stash, or production mutation.
- `commands`: `docker stop poli-track-db-tests`; `git diff --check`; temporary-file search; final Docker/status inspection.
- `exit_codes`: All `0`.
- `artifacts`: This append-only task log; final workspace source/build outputs.
- `observations`: The synthetic database no longer exists; no `.env.mcp-local` or task temporary files remain; the pre-existing dirty worktree is preserved.
- `decision`: `keep` — local implementation and verification are complete within the available credentials/infrastructure.
- `risks`: Production deployment is not complete and must not be represented as anonymous, resilient, or SecureDrop-ready until the external gates in the architecture documentation are satisfied.
- `next_todo`: Obtain owner approval for the moderate dependency remediation strategy, then provision production OAuth/KMS/TUF keys and three independently administered mirrors for authenticated/failover smoke tests.
