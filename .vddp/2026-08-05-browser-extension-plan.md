# Browser extension planning provenance — 2026-08-05

## Iteration 1 — repository orientation

- `goal`: Determine whether Poli-Track already has a browser extension or only adjacent integrations.
- `changes`: No implementation changes; inspected repository manifests, packages, source references, routes, MCP tools, companion modules, newsroom clients, privacy documentation, and public page/domain APIs.
- `commands`: `rg --files` for manifests/extension/browser terms; `rg` over extension APIs; read `package.json`, `src/App.tsx`, newsroom clients, MCP read/newsroom tools, companion contracts/device code, and operator/newsroom architecture documents.
- `exit_codes`: All repository inspection commands exited 0.
- `artifacts`: `docs/browser-extension-plan.md` records the resulting inventory and plan.
- `observations`: No WebExtension manifest, extension service worker, side panel, popup, content script, or extension build exists. The MCP server and local companion are not browser extensions. Existing public reads, newsroom actions, device pairing, age encryption, local FTS, Excalidraw, jobs, and TUF node code are reusable boundaries.
- `decision`: `keep` — plan a new thin browser package instead of mislabelling MCP/companion code or duplicating the app.
- `risks`: “Extension” was ambiguous; the plan explicitly fixes the assumption to Chrome/Edge/Firefox.
- `next_todo`: Validate current browser APIs and choose the least-privileged architecture.

## Iteration 2 — authoritative platform check and first plan

- `goal`: Base the plan on current Manifest V3, Chrome, Firefox, and cross-browser build behavior.
- `changes`: Added `docs/browser-extension-plan.md` with product modes, architecture, permissions, authentication, evidence contracts, repository layout, phases, tests, and release gates.
- `commands`: Browsed current official Chrome extension, Mozilla WebExtension, W3C Web Annotation, and WXT documentation; read the returned source material.
- `exit_codes`: All web lookups and document reads exited 0.
- `artifacts`: `docs/browser-extension-plan.md`.
- `observations`: Chrome and Firefox use incompatible side-panel/sidebar APIs; `activeTab` provides gesture-bound temporary access; Manifest V3 service-worker memory is not durable; browser identity APIs support OAuth web flows; session extension storage is in-memory; optional native messaging is supported.
- `decision`: `keep` — use a browser-specific MV3 manifest generated from one WXT/React/TypeScript codebase.
- `risks`: Browser/store behavior is versioned and must be reverified at implementation and release time.
- `next_todo`: Critique broad access, duplicated application logic, evidence semantics, and anonymity claims.

## Iteration 3 — critique and patch pass 1

- `goal`: Remove unsafe or redundant product assumptions.
- `changes`: Rejected an embedded full app, permanent all-site access, background scanning, automatic relationship claims, extension-side publication, durable editor login, extension-held E2EE keys, and browser-anonymity claims. Required a thin user-invoked panel, `activeTab`, candidate-only matching, canonical server authorization, and companion-only E2EE.
- `commands`: Compared the draft against existing public/MCP/newsroom/companion boundaries and current Chrome messaging/permission guidance.
- `exit_codes`: All checks exited 0.
- `artifacts`: `docs/browser-extension-plan.md`, especially Product boundary, Permissions, and Explicit critique.
- `observations`: A browser extension cannot hide the connection already made to the source site or canonical API. Installing a custom extension in Tor Browser can itself add fingerprinting. MCP belongs behind AI clients, not inside ordinary extension flows.
- `decision`: `keep` — the plan now preserves the existing three-plane trust model.
- `risks`: User convenience is intentionally traded for explicit gestures and session reauthentication.
- `next_todo`: Attack E2EE storage wording, raw URL handling, mirror verification, and source-network behavior.

## Iteration 4 — critique and patch pass 2

- `goal`: Find technically plausible but semantically wrong security guarantees.
- `changes`: Corrected E2EE storage to allow opaque ciphertext while forbidding plaintext; prohibited retaining or hashing raw secret-bearing URLs; required bundled TUF root verification for public nodes; disabled Firefox sidebar auto-open; prohibited extension refetches of arbitrary source URLs; required bounded page/domain APIs rather than direct Supabase table queries; made rendered-DOM and screenshot capture disabled by default in the editor canary.
- `commands`: Read the complete 535-line plan in two bounded sections; ran structural, URL, whitespace, and diff checks.
- `exit_codes`: All final plan-content and formatting checks exited 0.
- `artifacts`: `docs/browser-extension-plan.md`.
- `observations`: Hashing a credential-bearing URL does not make it safe; release IDs without TUF metadata do not authenticate mirrors; rendered DOM is not original HTTP evidence; E2EE servers may validly retain ciphertext.
- `decision`: `keep` — confirmed semantic errors were patched.
- `risks`: Screenshot/DOM capture remains legally and operationally source-policy dependent.
- `next_todo`: Perform hostile-page and compromised-client adversarial rounds.

## Iteration 5 — adversarial round 1

- `goal`: Break the extension from a malicious active webpage.
- `changes`: Added tab/frame-bound one-use gesture nonces, read-only/no-DOM-mutation capture, no external web messaging, no web-accessible capture code, inert text rendering, no remote source assets, and explicit private/incognito refusal.
- `commands`: Ran a Node 22 plan-invariant attack over permissions, auth, capture, and release sections; checked required local tool/action contracts.
- `exit_codes`: Initial combined audit exited 1 because the audit expected local search to be imported by `runner.ts`; direct inspection confirmed the implemented FTS module at `companion/src/local-search.ts`. The corrected repository audit exited 0.
- `artifacts`: `docs/browser-extension-plan.md`; `companion/src/local-search.ts`.
- `observations`: The page must never select network destinations, receive API responses, load tracking assets through extension UI, or replay a capture command.
- `decision`: `keep` — hostile-page mitigations are explicit and testable.
- `risks`: Browser-engine isolation is defense in depth, not a substitute for message validation.
- `next_todo`: Attack profile theft, OAuth compromise, native bridge abuse, malicious mirrors, and update compromise.

## Iteration 6 — adversarial round 2

- `goal`: Break the plan through a compromised extension profile, token, mirror, companion connection, or store update.
- `changes`: Required trusted-context access for every storage area, separately revocable OAuth clients, server-side blocked/minimum versions, staged canary updates, no private cross-origin retry, exact native-host extension IDs, and TUF-verified read-only mirrors.
- `commands`: Ran the corrected Node 22 plan-invariant verifier and repository contract audit; checked formatting with trailing-whitespace and `git diff --check` guards.
- `exit_codes`: Repository reuse audit 0; hostile-page round 0; compromised-client round 0; formatting/diff checks 0.
- `artifacts`: `docs/browser-extension-plan.md`.
- `observations`: Twelve high-value adversarial mitigations were present. All named public tools, private newsroom tools, age encryption, local FTS, and TUF update code were confirmed locally.
- `decision`: `keep` — the plan is ready for user review; no extension implementation was created.
- `risks`: OAuth registration, store signing, production API origins, legal/privacy review, and independent security review remain external gates.
- `next_todo`: If approved, implement only Phase 0 and Phase 1 first: shared contracts plus a read-only owner canary.

## Iteration 7 — Aristotle and product-intent orientation

- `goal`: Refine the earlier thin-panel plan into a standalone encrypted investigative workbench and inspect the user-named Aristotle extension before specifying reuse.
- `changes`: No implementation code changed. Located and read the Aristotle prototype on `home-desktop`, inspected its tracked React/content/background/backend paths at commit `74e6fd6`, and locked user choices: browser-local library, panel plus full board tab, two-layer links, passphrase/recovery, reviewed two-way sync, gesture-only page access, and local-first/opt-in analysis.
- `commands`: Local `find`/`rg` searches; read-only `ssh home-desktop` inventory, `git status`, `git log`, source reads, and security-pattern greps; repository reads of evidence, annotation, diagram, Excalidraw, MCP, and sync contracts.
- `exit_codes`: Local name searches 0 with no match; desktop discovery and all bounded source reads 0.
- `artifacts`: `docs/browser-extension-plan.md`; remote source remained unchanged.
- `observations`: Aristotle usefully anchors a result to the selected `Range` and exposes selectable analysis lenses, but requests `<all_urls>`, injects persistently, stores a provider key in plaintext, uses `dangerouslyAllowBrowser`, lacks strict schemas/tests, and has no tracked license.
- `decision`: `keep` — clean-room reimplement the interaction ideas, not the prototype security/data paths or source text.
- `risks`: Ownership/licensing must be confirmed before any future verbatim reuse; the specification assumes idea-level reuse only.
- `next_todo`: Specify the local vault, canonical case graph, capture contract, and safe provider bridge.

## Iteration 8 — explicit extension specification

- `goal`: Produce a decision-complete build specification for local research, arbitrary current-page capture, cross-page linking, a spider-web board, agent assistance, and newsroom sync.
- `changes`: Replaced the prior thin-client plan with an explicit 911-line specification covering UX, IndexedDB encryption/recovery, capture/locator semantics, structured case items/links, Excalidraw bindings, agent tools/proposals, companion BYOK, newsroom tables/actions, permissions, delivery, tests, and release gates.
- `commands`: Read current Chrome/Firefox/W3C/Zotero sources; installed the official OpenAI documentation MCP; ran the OpenAI latest-model resolver; read official OpenAI model, Responses/API-key, and data-control guidance; queried current WXT/idb/hash-wasm package metadata under the declared Node target.
- `exit_codes`: Documentation MCP install 0; model resolver 0; browser/standards/package lookups 0; direct markdown fetch returned an unsupported-content-type error and the required official-domain search fallback succeeded.
- `artifacts`: `docs/browser-extension-plan.md`; global Codex MCP entry `openaiDeveloperDocs` (requires Codex restart before its tools become callable).
- `observations`: OpenAI explicitly warns not to expose API keys in client-side code, so BYOK belongs in the companion OS keychain. Current guidance selects the Responses API and GPT-5.6 family for tool-using workflows. WXT 0.21.3 requires Node 22, matching the repository runtime once `.nvmrc` is used.
- `decision`: `keep` — the assistant is proposal-only and the provider key never enters the extension.
- `risks`: Model/provider defaults are release-time configuration and require representative evals; provider retention/IP disclosures remain mandatory.
- `next_todo`: Run two critique-and-patch passes.

## Iteration 9 — critique and patch pass 1

- `goal`: Attack browser/platform feasibility and local-file safety.
- `changes`: Required `StorageManager.persist()` from a visible extension document; added inert/non-executable local file/DOM/SVG/PDF policy; defined the exact companion provider command surface; added extension detectability/fingerprinting disclosure; verified and constrained Excalidraw `customData` bindings.
- `commands`: Read Chrome extension CSP/storage guidance; searched installed Excalidraw 0.18.1 declarations for `customData`; ran structural plan checks and read the patched sections.
- `exit_codes`: Excalidraw/package inspection 0; patched structural audit 0.
- `artifacts`: `docs/browser-extension-plan.md`; installed Excalidraw declaration evidence under `node_modules/@excalidraw/excalidraw/dist/types`.
- `observations`: `persist()` is unavailable in workers; Excalidraw 0.18.1 preserves `customData`; local files require a non-execution boundary even before newsroom malware scanning.
- `decision`: `keep` — all confirmed critique findings were patched.
- `risks`: Packaged Argon2id/WASM and file decoders still require dependency/security review during implementation.
- `next_todo`: Run critique pass 2 for internal contradictions and evidence semantics.

## Iteration 10 — critique and patch pass 2

- `goal`: Find contradictions between vault usability, release gates, and evidentiary language.
- `changes`: Removed the unlocked LMK from `storage.session`; confined it to a non-extractable in-memory key in an unlocked visible surface; clarified that new surfaces unlock independently; added encrypted library-local actor identity; redefined `source_observed` as observation of a captured representation, never real-world truth; reconciled the release gate with short-lived OAuth session storage.
- `commands`: Searched the complete specification for LMK/storage/secret statements, source-observation semantics, and release-gate contradictions; applied targeted patches and reran the invariant audit.
- `exit_codes`: Contradiction search 0; final critique-patch audit 0.
- `artifacts`: `docs/browser-extension-plan.md` key hierarchy, graph semantics, and release gates.
- `observations`: Keeping an LMK in extension session storage contradicted the zero-secret claim. A direct locator proves what a captured representation contains, not objective truth.
- `decision`: `keep` — the stronger memory-only LMK boundary and precise evidence language replace the flawed draft.
- `risks`: Separate panel/board unlocks trade convenience for a simpler cross-browser key boundary in v1.
- `next_todo`: Run two hostile adversarial rounds.

## Iteration 11 — adversarial round 1

- `goal`: Break the design through a service-worker crash/compromise and test whether it is genuinely Zotero-like.
- `changes`: Moved encrypted-vault transactions to unlocked panel/board documents; made the worker a bounded transport only; added DOI/Highwire/COinS/schema.org citation capture and CSL-JSON/BibTeX export; added a human-approved research queue for model-suggested queries/source leads.
- `commands`: Executed a Node 22 attack asserting worker/vault ownership, citation coverage, human source queue, model direct-write prevention, and permission invariants; read and patched the failing sections.
- `exit_codes`: Initial attack 0 with expected failing assertions reported as data; post-patch structural audit 0.
- `artifacts`: `docs/browser-extension-plan.md` architecture, capture, library, and assistant sections.
- `observations`: A worker without the LMK cannot own vault transactions. Citation handling and a source-lead queue are core researcher workflows, not optional polish.
- `decision`: `keep` — data flow and researcher utility are now coherent.
- `risks`: Citation metadata is source-declared and must remain attributed/untrusted.
- `next_todo`: Attack model proposals, source-lead exfiltration, and native-message replay.

## Iteration 12 — adversarial round 2

- `goal`: Use a hostile page/model/provider response to exfiltrate case data or upgrade an unsupported inference.
- `changes`: Forced every model edge to `llm_suggestion`; required a human/versioned conversion for another basis; prohibited query/fragment/credential/private-host/high-entropy payloads in model source URLs; separated search-query disclosure; added 256 KiB hash/signature/nonce-bound native chunks with replay/order/expiry cleanup; required transient worker plaintext disposal.
- `commands`: Executed a Node 22 attack for forced proposal basis, URL exfiltration constraints, native chunk integrity/replay, plaintext disposal, LMK isolation, and direct-mutation blocking; applied every confirmed finding.
- `exit_codes`: Initial attack 0 with expected missing controls shown; patch 0; final coverage/contradiction audit 0.
- `artifacts`: `docs/browser-extension-plan.md` research queue, agent loop, native bridge, and worker trust rules.
- `observations`: A model-controlled URL is an exfiltration channel, and accepting a model batch must never silently upgrade epistemic basis. Native-message bounds need whole-payload integrity, not only per-message JSON validation.
- `decision`: `keep` — both adversarial findings are explicit, bounded, and testable.
- `risks`: DNS-rebinding and malicious destinations still require ordinary browser/user caution because v1 deliberately does not fetch or resolve model URLs itself.
- `next_todo`: Run the final specification invariant audit and hand off the plan.

## Iteration 13 — final specification verification

- `goal`: Prove the final artifact is structurally valid, internally coherent, and covers every locked product/security decision.
- `changes`: No further content changes after the two critique and two adversarial rounds.
- `commands`: Node 22 invariant audit over title, fences, headings, capture kinds, citation metadata, structured graph, LMK isolation, proposal-only assistant, URL/native/sync safety, permissions, and review rounds; URL parsing; trailing-whitespace check; bounded reads of every substantive section; `git status` scoped to task artifacts.
- `exit_codes`: Final invariant audit 0; all file reads/status checks 0.
- `artifacts`: `docs/browser-extension-plan.md` (45,023 bytes, 911 lines); `.vddp/2026-08-05-browser-extension-plan.md`.
- `observations`: Eight code fences balanced; zero missing assertions, malformed HTTPS references, duplicate headings, trailing whitespace, worker-vault access, or positive `<all_urls>` declarations.
- `decision`: `keep` — the extension specification is ready for implementation planning/execution.
- `risks`: No extension code exists yet; production readiness depends on implementing and executing every delivery/verification gate.
- `next_todo`: Begin delivery phase 1 only when implementation is requested: shared contracts, threat model, generated manifests, vault crypto, backup, and recovery proof.
