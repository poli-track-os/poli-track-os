# MCP and onion-gateway audit — 2026-08-02

## Iteration 1 — baseline and orientation

- `goal`: Determine whether a usable MCP, edit-key path, and operator-IP protection already exist.
- `changes`: None; read-only audit.
- `commands`: `rg --files`; targeted source reads; `npm test -- --run src/test/mcp-tools.test.ts`; `npm ci && npm run build` in `mcp-server`; SDK client-to-stdio `tools/list`; live HTTP requests to the documented Supabase MCP endpoint; npm registry lookup.
- `exit_codes`: Source inspection 0; targeted tests 0; MCP build 0; stdio client 0; npm lookup 1 (404); both live MCP requests 22 (HTTP 404).
- `artifacts`: `mcp-server/dist/` (ignored build output); terminal output captured in the agent session.
- `observations`: The source-checkout stdio MCP works and lists 11 read-only tools. The npm package is not published. The documented hosted MCP endpoint returned `NOT_FOUND`. `POLI_TRACK_API_KEY` is merely forwarded. `api_keys` has no scopes and is explicitly unenforced. No MCP write tools exist.
- `decision`: keep — retain the working read-only MCP; do not represent the dormant API key as an edit key.
- `risks`: Stale 2025 protocol implementation, duplicated tool registries, no remote auth, no evidence-quarantine writer path, misleading plug-and-play documentation.
- `next_todo`: Add a bounded onion-only ingress option and document its exact threat boundary; do not add direct writes.

## Iteration 2 — onion privacy implementation

- `goal`: Provide an opt-in onion ingress that does not expose a host port or claim broader anonymity than it supplies.
- `changes`: Added hardened Tor/Caddy Compose files, deployment instructions, operator threat model, and corrected MCP/key status documentation.
- `commands`: Pending verification.
- `exit_codes`: Pending verification.
- `artifacts`: `infrastructure/onion/`; `docs/operator-privacy.md`; `docs/mcp.md`; `README.md`.
- `observations`: Pending verification.
- `decision`: keep — pending validation and adversarial review.
- `risks`: Upstream sees direct gateway egress; Tor-capable MCP client required; hosted Supabase MCP is currently absent; onion key backup remains an operator duty.
- `next_todo`: Validate Compose/Caddy/Tor, start the stack, inspect actual hostname and container exposure, then run two critique-and-patch passes.

## Iteration 2 completion addendum

- `goal`: Complete the onion privacy implementation with executed, user-style proof.
- `changes`: Replaced the container-network onion target with a permissioned Unix socket; made both images non-root; removed all capabilities; made root filesystems read-only; disabled Tor SOCKS/control listeners; bounded the MCP route; rejected browser-originated requests; removed forwarding and provider-identifying response headers; pinned base image digests and Tor; retained onion keys only in a named Docker volume.
- `commands`: `docker compose config --quiet`; Caddy `validate`; image builds; `docker compose up`; container `id`, `/proc/1/status`, `/proc/net/unix`, `/proc/net/tcp*`, mount and Docker-inspect checks; a fresh Tor SOCKS client followed by onion `GET /healthz` and `POST /mcp`; `npm run lint`; `npm run typecheck`; `npm test -- --reporter=dot`; `npm run build`; MCP-targeted tests; real SDK stdio `tools/list`; production and full npm audits; `git diff --check`.
- `exit_codes`: Compose/config/build/runtime inspections 0; onion health and proxied MCP requests 0; lint 0 with 158 existing warnings and no errors; typecheck 0; 85 test files/416 tests 0; production build 0; MCP targeted 10 tests 0; stdio client 0; production dependency audit 0; full dependency audit 1 for one low development-only advisory; diff check 0.
- `artifacts`: `infrastructure/onion/`; `docs/operator-privacy.md`; `docs/mcp.md`; `mcp-server/README.md`; `mcp-server/package-lock.json`; this run log.
- `observations`: Both services ran without root, capabilities, writable root filesystems, or host port mappings. Tor reached Caddy only through `/run/poli-track/mcp.sock` and bootstrapped to 100%. A new Tor client received `ok` from the onion health route. The onion MCP request reached Supabase and received the real `404 {"code":"NOT_FOUND","message":"Requested function was not found"}` with provider cookies, `Via`, `Server`, `CF-*`, and `Sb-*` response headers absent.
- `decision`: keep — the onion boundary is operational and accurately scoped, while the absent hosted MCP and absent writer authorization remain explicit blockers rather than being papered over.
- `risks`: Supabase still observes gateway egress; other accounts and metadata can identify the operator; clients need Tor support; the onion private key requires secure backup; remote MCP remains undeployed; Deno MCP remains protocol 2025-06-18; one low dev-only esbuild advisory remains.
- `next_todo`: Finish two explicit critique passes and two hostile adversarial rounds, then stop containers without deleting volumes.

## Critique pass 1 and patch todo

- `goal`: Attack configuration correctness and remove first-pass deployment defects.
- `changes`: Copied Caddy without its low-port file capability; fixed Caddyfile structure; corrected Tor UID/GID mounts; stripped provider response metadata; replaced a container-DNS target with the official Unix-socket onion target so gateway replacement cannot stale the hidden-service destination.
- `commands`: Caddy config adaptation/validation; container rebuilds; Tor logs; socket permission `stat`; gateway-only force recreation; repeated onion request; response-header reads.
- `exit_codes`: Initial capability launch, malformed config, wrong UID, and stale route probes failed as expected; every repaired build, validation, restart, and onion request exited 0.
- `artifacts`: `infrastructure/onion/Dockerfile.gateway`; `infrastructure/onion/Caddyfile`; `infrastructure/onion/torrc`; `infrastructure/onion/compose.yaml`.
- `observations`: The original official Caddy binary requested an unavailable capability; Tor runs as UID 100/GID 101; a container-network onion target retained a stale gateway address after replacement; the Unix socket remained valid across gateway replacement.
- `decision`: keep — all confirmed defects were fixed and re-proved through the onion route.
- `risks`: A syntactically valid proxy can still reorder directives or forward attacker-controlled metadata.
- `next_todo`: Perform the second critique against runtime containment, health semantics, logs, and restart behavior.

## Critique pass 2 and patch todo

- `goal`: Verify containment and failure behavior rather than trusting Compose metadata.
- `changes`: Strengthened gateway health from a filesystem-only socket check to a kernel-listener check; added explicit timeouts and documented the distinction between image-exposed ports and host-published ports.
- `commands`: Read actual `/proc/1/status`, `/proc/net/unix`, and `/proc/net/tcp*`; attempted writes to both read-only root filesystems; searched logs for bearer/key/hostname sentinels; inspected host port bindings; restarted only the gateway; repeated onion request.
- `exit_codes`: Containment assertions, log searches, restart, health, and onion routing 0; attempted forbidden writes failed as expected.
- `artifacts`: `infrastructure/onion/compose.yaml`; `infrastructure/onion/README.md`.
- `observations`: `CapInh`, `CapPrm`, `CapEff`, and `CapBnd` were all zero; `NoNewPrivs` was 1; neither service published a host port; Tor had no SOCKS listener; gateway health represented an actual Unix listener; configured sensitive sentinels did not appear in logs.
- `decision`: keep — runtime state matched the intended containment boundary.
- `risks`: Header policy and body-size edge behavior still required hostile upstream inspection.
- `next_todo`: Run adversarial round 1 with an echo upstream, forged headers, browser origins, wrong methods, and size boundaries.

## Adversarial review round 1

- `goal`: Treat the onion gateway as attacker-controlled input and prove its route policy at the real upstream boundary.
- `changes`: Wrapped policy handlers in a Caddy `route` to prevent directive reordering; changed the body limit from ambiguous `1MB` to binary `1MiB`.
- `commands`: Temporarily used Postman Echo; sent a complete MCP-shaped body with bearer auth and forged `Forwarded`, `X-Forwarded-*`, `X-Real-IP`, `CF-Connecting-IP`, and `True-Client-IP`; sent an `Origin`; sent an unsupported method/path; sent 1,048,576- and 1,048,577-byte bodies; read the full echo object and statuses; restored the real upstream.
- `exit_codes`: Echo route 0; origin/route/size probes 0 with expected HTTP statuses; restoration 0.
- `artifacts`: `infrastructure/onion/Caddyfile`.
- `observations`: The first Origin probe exposed a real ordering bug and reached the upstream. After `route`, Origin returned 403 and unsupported requests returned 404. The full upstream echo retained required `Authorization` and MCP headers but contained none of the forged client-IP values. Exactly 1 MiB reached the upstream; one extra byte returned local 413.
- `decision`: keep — confirmed policy bypass and boundary ambiguity were fixed and re-tested.
- `risks`: Image defaults, package claims, protocol claims, and dependency state could still diverge from the Compose-only happy path.
- `next_todo`: Run adversarial round 2 against image defaults, release claims, protocol versions, dependency audit, and actual MCP entry points.

## Adversarial review round 2

- `goal`: Find plausible-but-false release/security claims and half-wired behavior outside the Compose happy path.
- `changes`: Set the gateway image's default user instead of relying only on Compose; corrected source-checkout versus npm/remote documentation; documented the Deno handler's real 2025-06-18 protocol; updated the MCP SDK within major v1 and refreshed vulnerable transitive packages without attempting the approval-gated v2 migration.
- `commands`: Inspected image and runtime user; rebuilt and validated Caddy; queried the npm registry and live Supabase endpoint; searched all MCP tool registration and auth/key paths; built MCP; drove `tools/list` with the real SDK stdio client; ran targeted and full repository tests; ran production/full npm audits; read all changed configuration and documentation; searched for test secrets and the generated onion hostname.
- `exit_codes`: Image/config/runtime checks 0; npm lookup 1 (expected 404); live endpoint HTTP 404; MCP build/client 0; targeted tests 0; full tests/typecheck/lint/build 0; production audit 0; full audit 1 (one low dev-only advisory); secret search 0 with no matches.
- `artifacts`: `infrastructure/onion/Dockerfile.gateway`; `docs/mcp.md`; `mcp-server/README.md`; `docs/operator-privacy.md`; `mcp-server/package.json`; `mcp-server/package-lock.json`.
- `observations`: The rebuilt image reports user `65532:101`; the real stdio client lists exactly 11 read-only tools; the npm package and hosted endpoint are not available; no write tools or edit-key validation path exist; production dependencies have zero known audit findings; the remaining low advisory concerns an esbuild development server on Windows.
- `decision`: keep — concrete security defects and misleading release claims were corrected without adding a dangerous direct-write path or attempting the major SDK/transport migration without approval.
- `risks`: The hosted MCP and scoped writer workflow remain future implementation work; upstream/operator metadata remains outside the onion boundary.
- `next_todo`: Run final diff hygiene, shut the stack down while preserving named volumes, and report the honest deployment boundary.

## Iteration 3 — final hygiene and shutdown

- `goal`: Leave a verified patch and no unintentionally running test service.
- `changes`: Documentation-only correction stating that Caddy listens on a Unix socket, not a TCP port; no runtime behavior changed.
- `commands`: Final gateway rebuild; Caddy validation; `git diff --check`; bounded reads of every changed source/config/doc; secret and sentinel search; file line counts; `docker compose down`; Compose process listing; Docker named-volume listing.
- `exit_codes`: All commands 0.
- `artifacts`: This log and the file set recorded above; preserved Docker volumes `poli-track-onion_onion-keys`, `poli-track-onion_tor-data`, and `poli-track-onion_onion-socket`.
- `observations`: No generated onion hostname, test bearer sentinel, onion private-key material, or test IP sentinel is present in the patch. Every changed hand-authored file is below 1,500 lines. No onion containers remain running. The identity, Tor data, and socket named volumes still exist; Compose shutdown did not delete them.
- `decision`: keep — the patch is internally consistent, tested, and leaves no live test deployment.
- `risks`: Named volumes remain administrator-readable; no hosted MCP or write authorization was deployed; future deployment must repeat the threat-model and end-to-end checks in its real environment.
- `next_todo`: With explicit approval, implement the separate MCP 2026-07-28/OAuth proposal-only writer milestone; otherwise retain the verified read-only source server and onion deployment option.
