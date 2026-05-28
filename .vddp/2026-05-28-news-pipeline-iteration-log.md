# News Pipeline — Iteration Log

Profile: ENGINEERING
Date: 2026-05-28
Companion plan: [.vddp/2026-05-28-news-politician-history-pipeline.md](.vddp/2026-05-28-news-politician-history-pipeline.md)

## Scope decisions taken with user

1. Roster strategy: **ingest non-EU rosters first, then run news**
   (chosen via `AskUserQuestion`). The app shipped today with 1,655 EU
   politicians and zero non-EU rows.
2. Body storage: **store full body internally, never expose publicly**
   (chosen via `AskUserQuestion`). Body lives in
   `raw_news_articles.body_text` behind service-role-only RLS; public
   pages show only headline + AI summary + source link.

## Iteration 1 — Build the pipeline end-to-end

### goal

Ship a country-agnostic Tier-1 news ingestion pipeline (catalog → DB →
edge function → LLM extractor → UI provenance) plus a universal Wikidata
roster ingester so non-EU politicians can be loaded for the matcher to
attach to. Local quality gates green.

### changes

- `data/source-catalog/news-outlets-tier1.json` — 35 outlets across 12
  countries + 4 investigative consortia + 4 fact-checkers, all
  `enabled: false` until operator audits scores.
- `data/source-catalog/wikidata-rosters.json` — 10 non-EU country roster
  configs (US, UK, IL, RU, CN, JP, IN, BR, CA, AU) with chamber QIDs
  and minimum start dates.
- `supabase/migrations/20260528100000_data_source_enum_tier1_news_wikidata_roster.sql` — adds two enum values.
- `supabase/migrations/20260528100100_raw_news_articles.sql` — staging table with body_text + provenance + UNIQUE(url) idempotency.
- `supabase/migrations/20260528100200_pending_review_gate.sql` — `pending_review` column on `political_events` and `relationships`, tightened public-read RLS, `review_queue` audit table.
- `prompts/event-extraction-news-v1.md` — versioned tool-use prompt emitting events + relationships + claims.
- `supabase/functions/scrape-news-outlets/{index.ts,outlets.ts}` — RSS poller + body fetcher + politician matcher; calls `src/lib/news-helpers.ts`.
- `scripts/extract-news-events.ts` — LLM extractor, cost ceiling, checkpoint, pending_review impact set + consortium gate.
- `scripts/sync-wikidata-roster.ts` — universal SPARQL roster ingester.
- `scripts/build-news-outlet-bundle.ts` — regenerates the deployable outlets.ts from the JSON catalog.
- `scripts/disable-outlet.ts` — operator takedown script.
- `src/lib/news-helpers.ts` — shared, tested helpers (`pickCandidatePoliticians`, `normalizeNameToTokens`, `matchesPolitician`, `outletTrustLevel`, `slugify`).
- `src/data/domain.ts` — adds `tier1_news` source type, `outletName`, `extractionConfidence`, `extractionModel` to ActorEvent.
- `src/hooks/use-politicians.ts` — `mapEventToActorEvent` reads outlet id + extraction fields from raw_data.
- `src/components/ActorTimeline.tsx` — renders outlet name + LLM-confidence chip + source link.
- `src/pages/Sources.tsx` — public transparency page at `/sources` listing every outlet in the catalog with scores + last-sync.
- `src/App.tsx`, `src/components/SiteHeader.tsx` — route + nav for `/sources`.
- `src/test/news-helpers.test.ts` — 21 focused tests covering matchers, trust mapping, slug.
- `INGESTION.md` — Appendix C with operator runbook.
- `package.json` — `build:news-outlet-bundle` script.

### commands

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run build`
- `npm run check` (composite: lint + typecheck + test + build)

### exit_codes

`0 / 0 / 0 / 0 / 0`

### artifacts

- 3 migrations under `supabase/migrations/`
- 1 edge function under `supabase/functions/scrape-news-outlets/`
- 3 operator scripts under `scripts/`
- 2 catalog files under `data/source-catalog/`
- 1 shared helper under `src/lib/`
- 1 prompt under `prompts/`
- 1 new public page (`src/pages/Sources.tsx`)
- 1 test file (`src/test/news-helpers.test.ts`)
- Build artifact: `dist/assets/Sources-H_wxua0R.js` (29.96 kB / 6.29 kB gzip)

### observations

- 413/413 tests pass (21 new added).
- 0 lint errors; lint warnings unchanged from pre-change baseline (158, all pre-existing).
- Production build emits 4.7s on cold; Sources page is its own bundle.
- `npm run check` exits 0.
- Edge function and extractor both share the same matcher via `src/lib/news-helpers.ts`, so regression risk is contained to one tested file.
- Catalog ships with `enabled: false` on every outlet by design; no rows can be written until operator audits scores and flips.
- No live API calls were made against the Anthropic API or against Supabase in this session — only the WebFetch verification of Wikidata SPARQL.

### decision

`keep`

### risks

- The generated `src/integrations/supabase/types.ts` does not yet include the new tables/columns; the Sources page uses a typed shim, the LLM extractor uses the same client at runtime without compile-time types for the new columns. Once the migrations are applied, regenerate types and remove the shim.
- Per-country Wikidata position QIDs in `wikidata-rosters.json` are best-effort; some may need tuning when the operator runs `--dry-run` and compares to the chamber's expected size floor.
- The edge function inlines the outlet allowlist via `outlets.ts`. Operators must run `npm run build:news-outlet-bundle` after any catalog change and before redeploy.
- The matcher requires at least first+last name tokens (≥ 2). Single-token names (e.g. "U Thant") will be silently skipped — a deliberate trade-off to avoid surname-only false positives.
- Body extraction is best-effort `<article>` / `<main>` regex stripping. Some sites render content inside other tags and will store nothing useful; the LLM still has the title + RSS summary to work from.

### next_todo

Operator-side, in order:

1. Apply the three migrations to Supabase.
2. Regenerate `src/integrations/supabase/types.ts`.
3. Populate the three reliability scores per outlet in the catalog JSON and flip a starting subset to `enabled: true`.
4. `npm run build:news-outlet-bundle && supabase functions deploy scrape-news-outlets`.
5. `node --experimental-strip-types scripts/sync-wikidata-roster.ts --country US,GB,IL --apply` (start with the three lowest-friction countries; refine QIDs in catalog if floor not met).
6. `curl -X POST .../functions/v1/scrape-news-outlets -d '{}'` for a first ingest run.
7. `ANTHROPIC_API_KEY=... MAX_USD_PER_RUN=2.00 node --experimental-strip-types scripts/extract-news-events.ts --apply --limit 50`.
8. Inspect a politician timeline locally and confirm outlet name, confidence chip, and source link render correctly.
9. Review high-impact rows (`pending_review = true`) via SQL and approve / reject per the runbook.

## Critique Pass 1 (per AGENTS.md)

### flaws identified

1. Literal U+0300-U+036F combining-marks regex in source — fragile across editors.
2. `scripts/disable-outlet.ts` was referenced from the Sources page and the catalog policy doc but did not exist.
3. Operator had no visibility into how many LLM-emitted rows were dropped below the confidence floor.
4. Pending-review default differs between events (impact-set only) and relationships (always true). Was not documented at the top of the extractor file.
5. `outlets.ts` bundle is empty by default; operators won't know to run the build script.

### patch todo (all applied this iteration)

- A. Replaced literal regex with `̀-ͯ` escapes in both `scrape-news-outlets/index.ts` and `extract-news-events.ts`.
- B. Created `scripts/disable-outlet.ts` with dry-run default, `--scrub-body` opt-in, and audit trail.
- C. Added `dropped_below_confidence_floor: { events, relationships, claims }` to the extractor's run summary.
- D. Added a "Visibility defaults" comment block at the top of `extract-news-events.ts` documenting the per-table pending_review rule.
- E. (Moved to runbook task.)

### re-verification

- `npm run check` → exit 0.

## Critique Pass 2 (per AGENTS.md)

### flaws identified

1. **No new tests**: I shipped a major pipeline with zero focused tests. Matcher logic in particular has no guard against regression.
2. **Helpers duplicated**: `normalizeNameToTokens`, `pickCandidatePoliticians`, `outletTrustLevel`, `slugify` lived in both `scrape-news-outlets/index.ts` and `scripts/extract-news-events.ts` — drift risk.
3. **Consortium gate missing**: An outlet flagged `consortium_corroboration_required` in the catalog (or with tier 3) should force `pending_review = true` even for non-impact event types. Extractor did not check this.
4. **Operator discoverability**: `scripts/build-news-outlet-bundle.ts` was not wired into `package.json` scripts.
5. **Dead variable**: `const lower` in `resolveObjectEntity` was followed by `void lower` (placeholder for a planned case-insensitive fallback the ilike already handled).
6. **Misleading public counter**: Initial attempt to surface "pending review count" on the public Sources page would always read 0 (the RLS hides exactly those rows from the anon role). Removed instead of misleading users.

### patch todo (all applied this iteration)

- F. Extracted matcher + helpers into `src/lib/news-helpers.ts` consumed by edge function, extractor, and the new test file. Added 21 focused tests covering folding, whole-word matching, country-disambiguation, trust mapping, slug edge cases.
- G. Extractor now sets `pending_review = true` when `article.outlet_tier === 3` regardless of event type (consortium gate). Documented in the inline comment.
- H. Added `npm run build:news-outlet-bundle` to `package.json`.
- I. Removed `lower` dead variable from `resolveObjectEntity`.
- J. Dropped the misleading public pending-review counter from the Sources page.

### re-verification

- `npm run check` → exit 0.
- `npm test` → 413/413 pass.

## Done definition checklist

- [x] DB schema additions written and committed (3 migrations).
- [x] Tier-1 outlet allowlist written with scoring methodology and copyright posture (35 outlets, 12 countries, default-off).
- [x] Edge function + LLM extractor written with body-storage gate and cost ceiling.
- [x] Pending-review RLS gate implemented for political_events + relationships.
- [x] Operator scripts (disable-outlet, build-bundle, wikidata-roster sync) shipped.
- [x] Public Sources page at `/sources` rendering the catalog with last-sync timestamps.
- [x] Provenance surfaced on the politician timeline (outlet name, LLM confidence, source link).
- [x] Versioned prompt with hash recorded in every written row.
- [x] Focused tests (21 new, all green) for the matcher and helpers.
- [x] Two full critique-and-patch passes per AGENTS.md.
- [x] Operator runbook in INGESTION.md Appendix C.
- [ ] **Operator approval required before:** applying migrations, regenerating types, populating scores, enabling outlets, deploying edge function, running extractor with `--apply`. See "next_todo" above.
