# Poli-Track Investigator browser extension specification

## Status and locked decisions

There is no browser extension implementation in this repository today. Build a
new **Poli-Track Investigator** extension that is useful on its own for private
research and interoperates with the existing newsroom when the user chooses.

The extension has two complementary surfaces:

1. A Chrome side panel / Firefox sidebar for capture, local search, Poli-Track
   lookup, and assistant conversations.
2. A full-page extension tab for a free-form, evidence-linked “spider web” case
   board.

Locked product decisions:

- The extension owns a durable, encrypted, browser-local research library.
- A newsroom account is optional. Public Poli-Track lookup and local research
  work without one.
- The browser-local library is passphrase protected and has a separate recovery
  code and encrypted export/restore workflow.
- Newsroom exchange is an explicit, previewed, conflict-aware two-way sync.
- Private links use a two-layer model: a required epistemic basis plus a typed
  or custom relationship label. Private hypotheses never become public claims
  implicitly.
- Page inspection is gesture-only through `activeTab`; there is no persistent
  access to every page and no background browsing-history collection.
- Local deterministic extraction runs first. Model or newsroom analysis is an
  opt-in action with an exact data preview.
- The model can read and propose. It cannot silently mutate the library, browse
  arbitrary URLs, publish, verify, merge identities, or write public graph
  projections.
- Provider keys never live in extension storage or extension JavaScript. BYOK
  is configured in the paired local companion and held in the OS keychain.
- Chrome/Edge Manifest V3 ships first, with Firefox generated from the same WXT
  and React/TypeScript source.

The extension complements the app, MCP server, companion, and public node
network. It does not embed MCP or fork newsroom publication logic.

## Existing-code and Aristotle audit

### Poli-Track foundations to extend

Reuse rather than duplicate:

- `investigation_evidence_versions` for immutable bytes, source metadata,
  locators, derivation, hashes, encryption mode, and verification state.
- `evidence_annotations` for immutable locator-bound notes and tags.
- `investigation_diagram_versions` and the existing Excalidraw integration for
  versioned visual scenes and conflict copies.
- Existing evidence-image authorization and deterministic image/file binding.
- Existing OAuth/MFA, forced RLS, idempotency, audit, jobs, and local companion
  age-encryption/SQLite-search boundaries.
- Existing public entity, politician, proposal, timeline, lobby, and graph read
  services.

Do not make Excalidraw scene JSON the canonical research graph. The current
scene can link elements to entities, published assertions, and immutable
evidence, but it has no private case-node or semantic-edge model. The extension
therefore adds structured case items and links; the scene stores their visual
arrangement and freehand decoration.

### Aristotle prototype findings

The desktop prototype was inspected read-only at commit `74e6fd6` in
`/home/potatosalad/Documents/projects/aristotle-extension`.

Reimplement these interaction ideas:

- Read the user’s current `Range`, retain its bounding rectangles, and place a
  short-lived action pill beside the selection.
- Offer explicit research lenses instead of one generic prompt: explain terms,
  decompose premises/conclusions, generate research queries, identify evidence
  gaps, build a counter-case, and suggest further checks.
- Run only the lenses selected by the user and keep their results attached to
  the originating selection.
- Render untrusted model/page strings as text nodes, never executable HTML.

Do not copy these prototype choices:

- `<all_urls>`, persistent all-site content scripts, or web-accessible assets.
- Plaintext provider keys in `chrome.storage.local`.
- `dangerouslyAllowBrowser`, direct provider SDK calls from extension pages, or
  sending a user key to an unauthenticated localhost HTTP endpoint.
- Unvalidated messages, unchecked `getRangeAt(0)`, global document listeners,
  or page overlays without deterministic cleanup.
- Regex extraction of “JSON-looking” model text or accepting untyped output.
- Model-generated truth/soundness verdicts without retrieved evidence.
- Unsanitized `innerHTML`, model-supplied links, hard-coded obsolete models, or
  placeholder analytical results.

The Aristotle tree has no tracked license file and no test suite. Treat it as a
product prototype and clean-room source of interaction requirements, not a
production code donor.

## User experience

### 1. Capture from the current page

The toolbar action, context menu, or keyboard shortcut opens the side panel and
grants temporary access to the current tab. The user can then choose:

- **Text** — current selection, exact quote, surrounding context, and locators.
- **Element** — one or more visible DOM blocks selected with an on-page picker.
- **Image region** — visible pixels plus image URL, alt text, dimensions, and
  page context; it is labelled a rendered screenshot, not original image bytes.
- **Table** — selected rows/cells as structured JSON/CSV plus a visual crop.
- **Link** — destination, anchor text, and containing context.
- **Page** — source metadata, readable text/rendered-DOM representation, and an
  optional visible-viewport screenshot.
- **Media moment** — URL, title, current playback time, caption/selection when
  accessible, and optional screenshot; v1 does not download audio/video.
- **File** — a deliberate local file selection from an extension page.

The temporary picker uses an isolated closed Shadow DOM overlay after a user
gesture. It may outline hovered elements and show the action pill, but must
remove every node, listener, observer, and injected style on confirm, cancel,
navigation, tab close, or timeout. This narrow temporary mutation replaces the
earlier absolute “never mutate the host DOM” rule because arbitrary element
selection cannot be usable without visible targeting feedback.

Every capture enters a local preview before persistence. The preview shows the
exact bytes/text, source URL, capture type, locator, estimated storage use,
sensitivity, and whether a later sync/model action would disclose it.

For articles, reports, filings, and papers, the local extractor also proposes a
citation record from bounded standard metadata (`title`, authors, publisher,
date, language, canonical URL, DOI, Highwire/COinS, and schema.org JSON-LD).
Declared metadata is inert, schema validated, and attributed to the page; it is
not trusted merely because it appears in JSON-LD. Users can correct it without
changing the underlying capture and export selected citations as CSL-JSON or
strictly escaped BibTeX.

### 2. Build a case library

The side panel has four top-level sections only:

- **Capture** — current-page picker, preview, tags, case destination, and recent
  capture tray.
- **Library** — cases, inbox, full-text search, saved queries, tasks, and source
  filters.
- **Assistant** — selected research lens, disclosed context, proposed graph
  changes, source-lead research queue, run history, and cost/token status.
- **Poli-Track** — public entity/search results, dossiers, claims, timelines,
  graph paths, and “add to case” actions.

Unfiled captures go to a local Inbox. Moving them into a case changes only
organization metadata; immutable captured bytes and their original provenance
remain unchanged.

### 3. Build the spider-web board

The “Open board” action opens a full extension tab with:

- A left tray containing case items, Inbox items, public Poli-Track results,
  saved filters, and agent proposals.
- An Excalidraw canvas in the center for cards, arrows, groups, freehand marks,
  images, notes, and storyboarding.
- A right inspector for the selected node/edge, provenance, relationship basis,
  tags, dates, notes, contradictions, and assistant actions.

Dragging a library item creates a bound visual card. Cards show type, title,
source domain, capture time, evidence state, and a small quote/thumbnail. The
visual element carries an opaque binding ID; source content is not hidden in a
URL or treated as canvas-only state.

Drawing an arrow opens a compact relationship editor. The user must choose:

- Direction: source to target, target to source, or undirected.
- Epistemic basis: `source_observed`, `source_reported`,
  `researcher_inference`, `llm_suggestion`, or `open_question`.
- Relationship: an allowlisted common type or a private custom label.
- Optional supporting/contradicting item IDs, dates, note, and confidence
  rationale.

The line style and icon encode the basis, but text labels remain present so
meaning never depends on color alone. `llm_suggestion` edges are dashed and
remain proposals until a human accepts them. Custom/private labels cannot be
mapped to a public predicate inside the extension.

The board supports manual layout plus deterministic “arrange as radial map,”
“arrange by date,” and “cluster by tag/type” commands. Layout changes never
change graph semantics. If scene JSON is lost, the structured graph can
regenerate a basic board.

### 4. Link within and across pages

Each captured selection becomes a stable case item. The action pill offers
“Capture,” “Ask,” and “Link to…”. “Link to…” searches the current case and
creates a draft edge between the current selection and an existing item. A
capture tray lets the user collect several items on one page and link them in a
single confirmation.

Across tabs or later sessions, the user searches the local case, opens the
board, or selects “Link latest capture to…”. Links always point to immutable
capture/version IDs, not ephemeral DOM nodes. Reopening a source attempts to
re-anchor the selection; failure shows the saved content and a stale-locator
warning rather than attaching to a guessed location.

## Architecture and trust boundaries

```mermaid
flowchart LR
    Page[Hostile current page]
    Picker[On-demand isolated picker]
    Worker[MV3 service worker]
    Panel[Side panel / sidebar]
    Board[Full extension board]
    Vault[(Encrypted IndexedDB library)]
    Public[Public Poli-Track read API]
    Newsroom[Canonical newsroom API]
    Companion[Paired local companion + OS keychain]
    Provider[Configured LLM provider]

    Page -->|explicit gesture| Picker
    Picker -->|bounded typed capture| Worker
    Panel <--> Worker
    Board <--> Worker
    Worker -->|bounded capture handoff| Panel
    Panel <--> Vault
    Board <--> Vault
    Worker -->|public reads only| Public
    Worker -->|OAuth + reviewed sync| Newsroom
    Worker -->|optional native messaging| Companion
    Companion -->|BYOK request| Provider
```

Trust rules:

1. Page data, model output, public-node output, and content-script messages are
   hostile inputs.
2. The page never sees case IDs, tokens, library contents, agent results, or
   provider configuration.
3. Each content-script request requires a one-use, short-lived gesture nonce
   bound to exact extension version, tab, frame, document URL, and operation.
4. The service worker is the only network/native client. Content scripts can
   return a bounded capture but cannot choose a URL, API route, provider tool,
   filesystem path, or native command.
5. The service worker is disposable and never receives the LMK. It forwards a
   capture to an unlocked panel/board for validation, encryption, and one
   IndexedDB transaction, or returns `library_locked`; resumable remote state
   lives in authorization-bound newsroom jobs, never global variables.
   Approved analysis/sync plaintext may transit the worker only after the exact
   preview is confirmed; it is never logged, cached, or persisted and is
   discarded immediately after the bounded request is handed off.
6. Private writes go only to the canonical newsroom origin or paired companion.
   Volunteer nodes serve public reads only.
7. No model output executes actions directly. Typed proposals pass through the
   same deterministic validators and human confirmation as manual edits.
8. The extension cannot hide the journalist’s IP. The visited site sees the
   browser connection; the provider sees the companion/server request. Tor and
   SecureDrop remain separate operational boundaries.
9. A hostile page may observe the temporary picker’s DOM/layout effects or infer
   that an extension is active. The privacy notice must describe this
   detectability; the picker exposes no stable ID and disappears completely
   outside an active capture gesture.

## Encrypted browser-local library

### Storage layout

Use IndexedDB through a small typed wrapper (`idb`) for encrypted records and
blobs. Use `chrome.storage.session` / `browser.storage.session`, restricted to
trusted extension contexts, only for short-lived OAuth state, access tokens,
and gesture nonces. Use `storage.local` only for non-sensitive UI preferences
and opaque configuration handles. The unwrapped library key is never written to
either storage API.

Object stores:

| Store | Purpose |
|---|---|
| `vault_meta` | Schema/KDF versions, salts, wrapped key envelopes, migration state. |
| `records` | Encrypted cases, items, links, notes, tasks, tags, views, runs, and sync mappings. |
| `blobs` | Chunked encrypted screenshots, DOM/text captures, images, tables, files, and exports. |
| `events` | Encrypted append-only local change log used for recovery and three-way sync. |
| `indexes` | Encrypted serialized local-search indexes, rebuilt if validation fails. |

Never persist plaintext titles, URLs, quotes, tags, provider prompts/results,
search tokens, graph labels, or thumbnails. Opaque IDs, ciphertext lengths,
schema versions, nonces, and ciphertext hashes remain visible to the browser
profile by necessity.

### Key hierarchy

1. Generate a random 256-bit Library Master Key (LMK) when the library is
   created.
2. Derive a Key Encryption Key from the user’s passphrase with Argon2id using a
   packaged, pinned WebAssembly implementation. Store a random salt and the
   calibrated parameters; use at least 64 MiB memory, three iterations, and
   parallelism one, increasing memory/time when the device can sustain a
   500–1000 ms unlock.
3. Wrap the LMK separately with the passphrase-derived key and with a random
   256-bit recovery key. Display the base32 recovery code once and require the
   user to confirm several segments before the library becomes active.
4. Encrypt each record/blob chunk with AES-256-GCM, a fresh 96-bit nonce, an
   explicit format version, and additional authenticated data binding object
   ID, case ID, record type, chunk number, and schema version.
5. Import the unwrapped LMK as a non-extractable WebCrypto key held only in the
   memory of an unlocked, visible panel or board document. It never enters the
   service worker, content script, IndexedDB, or extension storage. A newly
   opened surface performs its own passphrase unlock in v1. Closing the last
   unlocked surface locks immediately; otherwise auto-lock after 15 minutes of
   inactivity, explicit lock, logout, browser shutdown, extension reload/update,
   or suspicious decryption/auth failure.

The extension CSP permits packaged WebAssembly only (`'wasm-unsafe-eval'`) and
still forbids remote code, `eval`, `new Function`, and remote workers. If
Argon2id cannot initialize, fail closed; do not silently downgrade the vault.

### Durability, quota, and recovery

- Request persistent storage from the visible panel/board document when the user
  creates a library; `StorageManager.persist()` is not called from the service
  worker. Accurately report that the browser may deny the request.
- Keep the initial manifest free of `unlimitedStorage`. Offer it as an optional
  permission only when measured quota/usage or a planned import requires it.
- Warn at 70% quota, block new large captures at 90%, and preserve notes/exports
  even when blob capture is blocked.
- Write records and event-log entries in one IndexedDB transaction. Blob chunks
  are staged, hashed, committed, and referenced only after full verification.
- Maintain last-known-good schema and migration checkpoints. Failed migrations
  leave the old version readable and offer an encrypted export.
- Export a `.politcase` archive containing a versioned manifest, encrypted
  records/chunks, hashes, wrapped LMK envelopes, and an authenticated event-log
  head. Import verifies every hash and GCM tag before exposing a case.
- Remind users to export after case creation, every 30 days, and after material
  changes. Uninstalling or clearing extension data can destroy the only local
  copy; the UI must say this plainly.

Local full-text search is rebuilt in memory after unlock from decrypted records
and may be cached only as an encrypted index blob. It never persists plaintext
terms or browser-history-derived suggestions.

## Capture and provenance contract

### Canonical local types

```ts
type CaptureKind =
  | "text_quote"
  | "dom_fragment"
  | "image_region"
  | "table_region"
  | "link_reference"
  | "rendered_page"
  | "visible_viewport"
  | "media_moment"
  | "manual_file";

type CaptureLocator = {
  sourceUrl: string;
  canonicalUrl?: string;
  textQuote?: { exact: string; prefix?: string; suffix?: string };
  textPosition?: { start: number; end: number; normalization: "poli-text-v1" };
  cssPath?: string;
  headingPath?: string[];
  domPath?: number[];
  viewport?: { x: number; y: number; width: number; height: number; dpr: number; zoom: number };
  mediaTimeSeconds?: number;
  table?: { rowIndexes: number[]; columnIndexes: number[] };
};
```

Every immutable capture version records:

- Sanitized source/canonical URL and source domain.
- Page title, capture/retrieval time, extension/browser version, locale, and
  capture method.
- W3C Text Quote and Text Position selectors when text is present, plus heading
  and structural fallbacks.
- Original media type, captured media type, exact byte length, SHA-256 digest,
  and whether bytes are original, rendered, screenshot, extracted, or reference
  only.
- Before/confirm document fingerprint, viewport, scroll position, and selection
  digest so a changed page triggers re-preview instead of a stale commit.
- Derivation links between source text, screenshot crop, OCR result, table
  extraction, annotations, and assistant proposals.
- Sensitivity, retention, redistribution, and model-disclosure policy.

URL sanitization removes credentials, fragments except safe document anchors,
known tracking parameters, OAuth codes/tokens, session identifiers, and secret
query values. If safe sanitization is uncertain, the source URL is omitted and
the user must enter a reviewed reference manually.

### Capture limitations stated to the user

- Rendered DOM is not original HTTP source.
- A viewport capture is not a full-page archive.
- An image crop contains rendered pixels, not necessarily the publisher’s
  original image file.
- Browser PDF viewers, closed shadow roots, cross-origin frames, canvas pixels,
  DRM media, and inaccessible captions may yield only a URL/reference or
  deliberate file upload.
- OCR and table extraction are derived results and always retain the source
  image/fragment link.

Local captures are data, never executable documents. The extension does not
render captured HTML/SVG in a privileged origin, execute scripts/macros, or
embed PDF/media files. DOM fragments are sanitized into an inert structural
representation and plain text; raster previews are decoded into a bounded
canvas and re-encoded. Manual files are magic-byte checked, size bounded,
encrypted without active rendering, and must pass the existing malware/parser
pipeline before newsroom use. Unsupported or mismatched types remain download-
only encrypted blobs with an explicit warning.

The current page is never refetched by the privileged extension client. Source
strings in previews are inert text; the UI does not load remote favicons,
images, styles, frames, fonts, or media.

## Structured case graph and canvas model

### Local domain records

```ts
type CaseItemKind =
  | "source" | "text" | "image" | "table" | "file"
  | "entity" | "event" | "claim_candidate"
  | "note" | "question" | "hypothesis" | "task";

type EpistemicBasis =
  | "source_observed"
  | "source_reported"
  | "researcher_inference"
  | "llm_suggestion"
  | "open_question";

type CaseLink = {
  id: string;
  caseId: string;
  sourceItemId: string;
  targetItemId: string;
  direction: "forward" | "reverse" | "undirected";
  basis: EpistemicBasis;
  relationType?: string;
  customLabel?: string;
  supportingItemIds: string[];
  contradictingItemIds: string[];
  validFrom?: string;
  validTo?: string;
  note?: string;
  status: "draft" | "accepted" | "rejected" | "tombstoned";
  revision: number;
};
```

`CaseItem`, `CaseLink`, `BoardView`, `BoardBinding`, `AgentRun`,
`AgentProposal`, and `SyncMapping` all use opaque UUIDs, revision numbers,
created/updated actor identifiers, immutable version history, and tombstones.
Before sign-in, the actor is a random library-local device ID stored only inside
the encrypted vault. Newsroom sync records the authenticated editor/device
separately and never rewrites local historical attribution. Artifact bytes are
immutable; corrections create a new version and preserve the old digest.

An accepted private link means only that the researcher accepted it into the
private case. It does not mean independently verified or publishable.
`source_observed` means only that an exact locator directly represents the
relationship in the captured source representation; it is not a claim that the
real-world relationship is true. `source_reported` means the source asserts it;
inference, suggestion, and question states remain visually and structurally
distinct.

### Scene binding

- Excalidraw remains the drawing engine already used by the newsroom.
- The graph store is canonical for nodes/links; `BoardView` is canonical for
  visual placement and freehand content.
- Each bound Excalidraw element has stable `customData` containing only a board
  binding ID and a safe `poli-track://case-item/<uuid>` or
  `poli-track://case-link/<uuid>` reference.
- The installed Excalidraw 0.18.1 types preserve `customData`; storage validators
  still reject unknown custom keys, oversized values, missing bindings, and
  links that disagree with the binding ID.
- Images use local decrypted blob URLs only while unlocked and are revoked when
  the board closes/locks. Synced newsroom images must first pass the existing
  verified-evidence image pipeline.
- Saves use expected revisions. Conflicts create immutable conflict views; no
  silent last-write-wins.
- Exported PNG/SVG/PDF derivatives identify case/view version and creation time.
  A dossier export can include an evidence appendix; visual arrows alone are
  never exported as factual claims.

## Research assistant and provider bridge

### Provider-key boundary

Do not reproduce Aristotle’s client-side key storage. OpenAI’s API guidance says
API keys must not be exposed in client-side browser/app code. “Connect a model”
therefore opens the paired companion’s local setup surface. The key is pasted
there, stored in the operating-system keychain, and represented to the extension
only by a revocable provider-handle ID and capabilities summary.

Supported v1 execution modes:

1. **Local companion BYOK (default):** provider request originates from the
   companion; the key never enters extension messages, logs, storage, exports,
   backups, or sync.
2. **Newsroom-managed analysis (optional):** an owner-configured server provider
   uses Vault/KMS and existing authorization-bound jobs. The preview states that
   selected content leaves the device.

The extension has no direct-provider mode. OpenAI integration uses the Responses
API with structured outputs and `store: false`; `gpt-5.6-terra` at medium effort
is the balanced default, and `gpt-5.6-sol` is an explicit quality-first “deep
review” option. Models remain an allowlisted provider configuration rather than
hard-coded prompt strings. Provider retention and network-IP implications are
shown before first use and from every run’s provenance panel.

The native bridge exposes only `provider_list`, `provider_setup_open`,
`analysis_run`, `analysis_status`, and `analysis_cancel`. `provider_setup_open`
opens a companion-owned local settings window where the user enters/rotates the
key; it never returns the key. Every later request names a provider handle,
model profile, typed lens, input hashes, and encrypted-library session nonce.
The companion verifies the paired extension ID/device signature, applies size,
time, model, and spending caps, redacts logs, and returns structured output plus
usage/provenance. It accepts no arbitrary provider base URL, HTTP headers, shell
command, or filesystem path.

Payloads larger than one native message use at most 256 KiB ordered chunks
bound to a one-use run nonce, total byte count, chunk count, whole-payload
SHA-256, extension/device signature, and expiry. The companion rejects missing,
duplicate, out-of-order, replayed, expired, oversized, or hash-mismatched
chunks, cleans partial assemblies on cancel/timeout/disconnect, and never
returns provider credentials.

### Research lenses

The assistant offers bounded, composable lenses:

- Explain selected terms and institutions.
- Extract people, organizations, identifiers, dates, amounts, locations, and
  quoted claims.
- Decompose an argument into attributed premises and conclusions.
- Suggest search queries, authoritative registries, and missing evidence.
- Build a steelman and counter-case without treating either as truth.
- Compare two captured sources and identify agreements/contradictions.
- Propose timeline events and money/ownership/lobby relationships.
- Find duplicate/entity-match candidates against the local case and public
  Poli-Track data.
- Summarize a board selection into a sourced brief or dossier outline.

Suggested queries and source URLs enter a **Research queue**. A model-supplied
source lead must be credential-free HTTPS with no query or fragment; literal
localhost, loopback, private/link-local IPs, non-standard ports, encoded-IP
forms, and high-entropy/case-derived path payloads are rejected. The full
destination domain/path is displayed as inert text. Search queries are stored
as text and a separate confirmation shows the chosen search provider and exact
query that will leave the device. The user may open one or a reviewed batch in
ordinary browser tabs; that explicit click is the network action. The agent
cannot fetch, capture, or mark a lead as evidence.

“Fact check” is implemented as a workflow—decompose, retrieve, compare, expose
missing/contradictory evidence—not a model-generated True/False badge. Fallacy,
intent, corruption, hidden-control, and wrongdoing outputs are labelled
analytical hypotheses and cannot be accepted as observations.

### Agent loop and tools

The agent follows `inspect -> propose -> human review -> deterministic commit`.
It may call only typed, bounded tools exposed for the current lens.

Read tools:

- `current_capture_get`
- `board_selection_get`
- `local_library_search`
- `case_item_get`
- `case_neighbors_get`
- `provenance_get`
- Existing public `search_entities`, `get_entity_card`, `get_timeline`, and
  bounded graph/claim/proposal/lobby reads.

Proposal tools:

- `propose_case_items`
- `propose_case_links`
- `propose_annotations`
- `propose_tags`
- `propose_tasks`
- `propose_search_queries`
- `propose_source_leads`
- `propose_timeline_events`
- `propose_dossier_outline`

The tools return proposals, never direct mutations. The review screen shows an
itemized before/after diff, evidence IDs, basis, confidence rationale, model,
prompt-template version, input/output hashes, tools called, token/cost estimate,
and data-disclosure destination. The user accepts/rejects individually or in a
bounded batch; accepted changes go through ordinary graph validators and one
local transaction.

Every model-proposed link is forcibly stored as `llm_suggestion` regardless of
the model’s requested basis. A human may later change its basis only through the
ordinary relationship editor, which requires the matching captured locator and
records the conversion as a new version; accepting a batch never upgrades the
basis automatically.

Per run, cap selected input at 100 KiB text or ten image regions, returned
proposals at 50, direct tool calls at 12, transient retries at two, and wall
time at 60 seconds. Cancellation is immediate and leaves no partial accepted
state. Hosted web search, arbitrary URL fetch, computer use, code execution,
shell, filesystem paths, publication, and newsroom administration are absent.

Source/page text is wrapped as untrusted evidence data and can never redefine
the system policy or tool permissions. Strict runtime schemas reject unknown
fields, invalid IDs, unsupported relations, and model prose where JSON is
required.

## Newsroom sync and application interfaces

### Shared contracts

Before building the extension, extract transport-neutral Zod schemas, error
envelopes, locators, evidence metadata, graph records, capabilities, and sync
types into `packages/contracts`. The web app, MCP adapters, companion, and
extension consume these same runtime validators. The extension calls fixed
HTTPS domain routes; it neither queries Supabase tables directly nor speaks MCP
for ordinary browser operations.

### Server additions

Add private, forced-RLS records and immutable versions for:

- `investigation_case_items`
- `investigation_case_item_versions`
- `investigation_case_links`
- `investigation_case_link_versions`
- `investigation_board_bindings`
- `extension_devices`
- `extension_sync_checkpoints`

Extend diagram references with investigation-scoped `case_item` and `case_link`
targets. Existing entity/assertion/evidence targets remain unchanged. Every
state-changing domain function independently checks principal, OAuth client,
MFA, exact scope, active device, membership, object ownership, expected
revision, idempotency, size/count limits, and encryption-mode compatibility.

Add fixed newsroom actions:

- `case_graph_snapshot_get`
- `case_graph_changes_apply`
- `extension_sync_plan`
- `extension_sync_apply`
- `extension_sync_status`
- `extension_sync_cancel`

`extension_sync_plan` accepts direction (`pull`, `push`, or `both`), local
manifest hash, last checkpoint, and bounded record summaries. It returns an
expiring plan ID/hash, additions, updates, unchanged records, tombstones,
conflicts, required permissions, disclosure warnings, and byte estimates.

`extension_sync_apply` requires that exact plan ID/hash, explicit decisions for
every conflict, and an idempotency key. The server revalidates current versions
and either applies the batch atomically or returns a new plan requirement. Large
blob transfers remain staged/hash-verified jobs through the existing evidence
upload flow.

### Sync semantics

- The local event log and last common checkpoint drive a three-way diff.
- Matching immutable evidence hashes deduplicate; IDs alone never prove
  equivalence.
- Source deletions never erase imported evidence. Archive/tombstone operations
  are explicit plan entries.
- Local custom relations stay private. Mapping one to a predicate creates a
  newsroom claim proposal and remains subject to normal evidence, changeset,
  independent-review, and publication policy.
- E2EE investigation sync always routes through the paired companion, which
  prepares age recipient envelopes and ciphertext. The extension never sends
  E2EE plaintext to the server.
- Server-searchable sync encrypts and uploads evidence through the existing
  evidence allocation/attestation/commit pipeline.
- Private sync never falls back to a public mirror or alternate origin.
- Passphrases, recovery keys, LMKs, provider keys, and local search indexes are
  never synchronized.

## Permissions and browser builds

| Permission | Use |
|---|---|
| `activeTab` | Temporary current-page access after an explicit gesture. |
| `scripting` | Inject packaged picker/extractor code on demand. |
| `storage` | Trusted session state, non-sensitive preferences, and extension storage access. |
| `contextMenus` | Capture/search/link a deliberate page selection. |
| `sidePanel` | Chrome/Edge side panel. |
| `identity` | Optional newsroom OAuth Authorization Code + PKCE. |
| `nativeMessaging` | Optional paired companion and provider/E2EE bridge. |
| `unlimitedStorage` | Optional, requested only after an explicit quota explanation. |
| Canonical HTTPS origin | Public reads plus authenticated sync. |

Firefox uses `sidebar_action` and browser-specific adapters. Generate and diff
target manifests. Do not request `<all_urls>`, `tabs`, `history`, `cookies`,
`webRequest`, `proxy`, `clipboardRead`, `pageCapture`, `downloads`, or persistent
content scripts. Declare no `externally_connectable` surface and no
web-accessible capture resources.

Visible-viewport pixels use `tabs.captureVisibleTab` under the temporary
`activeTab` grant. Crop coordinates are verified against device-pixel ratio,
browser zoom, viewport, and current scroll state before commit.

## Repository shape and delivery

```text
packages/
└── contracts/                    # shared schemas, locators, graph/sync contracts

browser-extension/
├── package.json
├── wxt.config.ts
├── entrypoints/
│   ├── background.ts
│   ├── sidepanel/
│   ├── board/
│   ├── popup/
│   └── options/
├── src/
│   ├── capture/                  # picker, selectors, sanitization, screenshots
│   ├── vault/                    # IndexedDB, crypto, migrations, backup/restore
│   ├── graph/                    # nodes, links, layouts, validation, events
│   ├── assistant/                # lenses, tools, proposals, run provenance
│   ├── api/                      # fixed-route public/newsroom clients
│   ├── auth/                     # OAuth PKCE and trusted session state
│   ├── native/                   # typed companion/provider bridge
│   ├── sync/                     # plan, diff, conflict review, jobs
│   └── ui/                       # shared panel/board components
└── test/
    ├── unit/
    ├── property/
    ├── component/
    ├── contract/
    ├── security/
    └── end-to-end/
```

Start on the repository-declared Node `22.22.2`. Pin WXT, `idb`, the audited
Argon2id/WASM package, and every extension dependency exactly in the lockfile.
Reuse the existing React 19 and Excalidraw 0.18.1 stack where compatible. Do not
copy complete app pages or direct Supabase query hooks into the extension.

Delivery order:

1. Shared contracts, threat model, generated manifests, library crypto, backup,
   and recovery proof.
2. Local Inbox/library plus selection/link/page/table/image capture and robust
   locators.
3. Structured case graph, full-page Excalidraw board, bindings, relationship
   inspector, and deterministic layouts.
4. Public Poli-Track lookup and add-to-case flows.
5. Companion provider bridge, current OpenAI Responses integration, assistant
   lenses, typed proposals, and approval UI.
6. Server case-graph records, OAuth, reviewed two-way sync, evidence uploads,
   and conflict handling.
7. E2EE companion sync, then optional read-only public-node failover.
8. Chrome/Edge canary, Firefox canary, external security review, reproducible
   signed packages, and controlled store rollout.

Each major phase receives exactly two critique-and-patch passes and two hostile
adversarial rounds before advancing.

## Verification and acceptance

### Crypto, storage, and recovery

- Wrong passphrase/recovery code, modified ciphertext/AAD/nonce/tag, truncated
  chunks, duplicated nonce detection, interrupted transactions, crash during
  migration, quota exhaustion, denied persistence, and malicious imports.
- Lock/unlock/relock, auto-lock, browser restart, extension update, uninstall
  warning, recovery-code restoration, encrypted export/import, and hash scan.
- Inspect IndexedDB and every storage area to prove that titles, URLs, quotes,
  graph labels, prompts/results, keys, and thumbnails are absent in plaintext.

### Capture and hostile-page behavior

- Unicode, repeated/hidden text, large pages, mutable SPAs, nested open/closed
  shadow DOM, cross-origin frames, PDFs, SVG/script payloads, canvas, malformed
  URLs, credential URLs, data/blob URLs, oversized images/tables, and selection
  changes between preview and confirm.
- Prove picker cleanup after confirm/cancel/navigation/error and prove no page
  can forge a nonce, read a response, learn case membership, or invoke a native
  or network action.
- Re-anchor captures after harmless DOM edits; show stale-locator state rather
  than a false match after substantive changes.

### Graph, board, and library

- Create/link/reverse/relabel/tombstone nodes and edges; same-page and
  cross-page linking; custom labels; all epistemic bases; contradictory support;
  duplicate evidence; undo/redo; conflict copies; regeneration from graph; and
  round-trip export/import.
- Verify every canvas binding resolves to one authorized local/server object,
  image blob URLs revoke on lock, and layout changes leave semantic hashes
  unchanged.
- User journey: capture a quote, image region, and table on three pages; link
  them to a public entity; add a hypothesis and contradiction; arrange the web;
  export a sourced dossier; restart and restore the exact case.

### Assistant and prompt-injection attacks

- Page/source/model text attempts to change policy, retrieve keys, inspect other
  cases, call arbitrary URLs/tools, self-approve, publish, invent evidence IDs,
  or hide an unsupported relationship.
- Malformed, partial, overlong, duplicate, cyclic, cross-case, and
  schema-incompatible proposals; provider timeout/rate limit/refusal; cancel;
  companion disconnect; cost-limit breach; model/version change.
- Inspect real prompts, tool calls, structured outputs, proposal diffs, accepted
  records, audit hashes, provider logs, and network requests—not merely counts.
- Compare each lens on a fixed evidence corpus and reject truth labels,
  unsupported citations, and conclusions that lose source attribution.

### Sync, authorization, and browsers

- No token, wrong issuer/audience/client, AAL1, expired/revoked token, disabled
  device/editor, missing scope, wrong case, cross-investigation ID, stale
  revision, replayed plan, altered plan hash, duplicate idempotency key, partial
  blob, and server version change after preview.
- Two-way additions/updates/tombstones, evidence deduplication, simultaneous
  edits, every conflict decision, interrupted resume/cancel, E2EE routing, and
  canonical-origin outage without mirror fallback.
- Load unpacked production builds in Chrome/Edge and Firefox. Drive toolbar,
  shortcut, context menu, picker, panel, board, library recovery, assistant,
  OAuth, sync, logout, and companion pairing through actual entry points while
  inspecting extension/service-worker/page consoles, network traffic, server
  audit rows, encrypted storage, and job records.
- Run lint, typecheck, unit/property/component/contract/security suites, full
  project regression tests, production builds, Chrome store validation,
  `web-ext lint`, manifest snapshot diff, SBOM/secret scan, and dependency audit.

## Release gates

- Zero plaintext research content or long-lived secrets in persistent extension
  storage, logs, URLs, crash reports, exports, or page-visible DOM outside the
  short-lived picker. Short-lived OAuth tokens are confined to trusted
  `storage.session`; the unwrapped LMK is memory-only as specified above.
- Zero provider keys in extension code, storage, messages, backups, or sync.
- Zero `<all_urls>`, persistent content scripts, browsing-history collection,
  arbitrary fetch, remote code, `eval`, unsafe HTML, arbitrary native command,
  or externally connectable surface.
- Every capture is user initiated and confirmed, immutable, hashed, typed, and
  provenance-bound.
- Every private graph link has direction, epistemic basis, version history, and
  human acceptance state.
- Every model result is a traceable proposal; zero model paths to publication,
  verification, retraction, identity merge, or canonical projections.
- Library recovery, corrupted-import, quota-pressure, migration rollback, and
  browser-profile-loss drills pass.
- Two-way sync conflict, replay, cancellation, E2EE plaintext-absence, and
  cross-investigation authorization suites pass.
- Chrome and Firefox manifests contain only reviewed target permissions.
- The full real-user journey passes with inspected logs, storage, bytes, graph
  records, agent traces, and sync/audit data.
- Independent security/privacy review and source-licensing review complete
  before editor mode leaves the owner canary.

## Explicit critique and resolved trade-offs

1. **“Make the extension the whole newsroom.”** Rejected. The extension owns
   capture, private organization, analysis proposals, and a board; review,
   publication, administration, bulk connectors, and source governance stay in
   the app.
2. **“Use Excalidraw arrows as the database.”** Rejected. Scene JSON is a view;
   structured case items/links are queryable, testable, and recoverable.
3. **“Store the LLM key like Aristotle.”** Rejected. Provider keys belong in an
   OS keychain/Vault boundary, not browser JavaScript or `storage.local`.
4. **“Let the agent browse and edit freely.”** Rejected. It receives only the
   user-approved context and read/proposal tools; every mutation is reviewed.
5. **“Call a verdict a fact check.”** Rejected. The workflow surfaces evidence,
   contradictions, gaps, and source attribution without converting model
   confidence into truth.
6. **“Request permanent site access for convenience.”** Rejected. Gesture-only
   capture still handles the current page while preventing passive history
   collection.
7. **“Keep everything only in a sidebar.”** Rejected. Capture/search fits the
   side panel; a serious relationship map needs a dedicated full-page board.
8. **“Rely only on the browser-local database.”** Rejected. Mandatory encrypted
   export/recovery exists because uninstall/profile loss can destroy it.
9. **“Promise anonymity.”** Rejected. Page, canonical server, and provider
   connections can expose network identity; onion/public-node work is separate.
10. **“Copy the old prototype.”** Rejected. Its useful UX is reimplemented on
    current contracts with strict permissions, schemas, key custody, and tests.

## Authoritative references

- [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)
- [Chrome side panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)
- [Chrome extension messaging security](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)
- [Chrome MV3 service workers](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers)
- [Chrome extension CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)
- [Firefox sidebar](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action)
- [W3C Web Annotation selectors](https://www.w3.org/TR/annotation-model/)
- [Zotero Connector architecture](https://github.com/zotero/zotero-connectors)
- [OpenAI API key security](https://platform.openai.com/docs/api-reference/backward-compatibility)
- [OpenAI model/API guidance](https://developers.openai.com/api/docs/guides/latest-model)
- [OpenAI data controls](https://platform.openai.com/docs/models/default-usage-policies-by-endpoint)

## Fixed assumptions

- “Extension” means Chrome/Edge and Firefox; Safari is deferred.
- The extension is single-user locally. Collaboration occurs through reviewed
  newsroom sync, not shared browser storage.
- Local work is available without an account; syncing and server analysis
  require the existing owner-issued editor identity and scopes.
- SecureDrop material is excluded from the extension.
- No provider-hosted web search or arbitrary URL fetch ships in v1.
- Public-node failover is read-only and later than canonical sync.
- Real-time multiplayer canvas editing is deferred.
- Production OAuth registration, companion packaging/keychain integration,
  browser-store accounts, provider billing, legal/privacy review, and external
  security review remain deployment gates.
