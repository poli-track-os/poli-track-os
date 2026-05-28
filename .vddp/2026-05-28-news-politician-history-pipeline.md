# News-Sourced Politician History Pipeline

Profile: ENGINEERING (with a bounded RESEARCH sub-phase for LLM extraction tuning, see Phase E)

Date: 2026-05-28
Author: agent-led plan; human review required before any `--apply` run.

## 0. Problem statement

Build an end-to-end pipeline that ingests reporting from a curated allowlist of
top-tier news outlets, extracts structured **events**, **relationships**, and
**claims** about tracked politicians, and lands them on the platform with full
per-row provenance so users can always click back to the original article and
see the model/prompt that produced the extraction.

Scope of the resulting history line, per politician:

1. **Events** — votes, speeches, appointments, resignations, scandals, court
   cases, foreign/lobbying meetings, donations, statements, media appearances
   (`political_event_type` enum already covers all of these).
2. **Relationships** — politician→politician (ally, opponent, family,
   ex-colleague), politician→company (board seat, equity, paid speech,
   consulting), politician→gov_decision (sponsor of, voted for, named-in,
   abstained), politician→party (member, donor, leadership), politician→media
   (interviewed by, criticized by).
3. **Claims** — point-in-time factual attributes that don't fit the event or
   relationship shape (e.g. declared net worth, residence change, party
   leadership role) — written into the existing `claims` bitemporal table.

## 1. Success criteria

A run is "done" when **all** of these hold:

1. `data/source-catalog/news-outlets-tier1.json` exists, is schema-validated,
   and lists every outlet that may write to `political_events` /
   `relationships` / `claims` via this pipeline. No outlet outside that file
   may produce a row. Each entry carries: name, country, language, URL, RSS
   feed(s), publisher, ownership, license terms, and the three external
   reliability scores used (NewsGuard, RSF Press Freedom country rank, Ad
   Fontes factual reliability) with capture dates.
2. The collector edge function `scrape-news-outlets` reads only from feeds in
   that catalog, writes one row per article into a new staging table
   `raw_news_articles`, records a `sources` row, records a `scrape_runs` row,
   honours `robots.txt`, respects per-outlet rate limits, and stores only
   metadata + headline + RSS-provided summary + URL (no full-text scraping
   without a written license).
3. The processor `scripts/extract-news-events.ts` reads unprocessed
   `raw_news_articles`, runs the versioned prompt
   `prompts/event-extraction-news-v1.md` against Claude with `tool_use`
   structured output, and writes:
   - `political_events` rows with `data_source='news'`, `source_url` set,
     `extraction_model`, `extraction_confidence`, raw prompt hash in
     `raw_data.extraction_prompt_hash`, and trust derived from outlet tier.
   - `relationships` rows for each emitted subject→predicate→object edge.
   - `claims` rows for each emitted point-in-time fact.
   The processor is gated by a required `MAX_USD_PER_RUN` env var and a
   `--dry-run` default (mirrors `scripts/llm-extract-events.ts`).
4. Items above a configurable impact threshold (event_type ∈ {`scandal`,
   `court_case`, `corporate_event`, `donation_received`, `lobbying_meeting`})
   land in a `pending_review` state and are not exposed to the public read
   policy until a reviewer flips a flag. Everything else is published with
   the source tier visibly attached.
5. The UI surfaces, for every event/relationship/claim: source publisher,
   outlet tier, link to the article, extraction model, extraction confidence,
   and (if applicable) the number of corroborating sources. The existing
   provenance UI components in `src/components/` are extended, not replaced.
6. A new transparency page lists the outlet allowlist with live last-sync
   timestamps from `data_sources.last_synced_at`, the score thresholds, and
   a link to the source catalog JSON in the repo.
7. End-to-end smoke test: at least one extracted event from one Tier-1 outlet
   appears on a politician's timeline locally, with a working
   "view source" link and a visible provenance chip.

## 2. Failure criteria

- Any outlet not in the allowlist appears as a `data_source` for a written
  row.
- A run writes events without a `source_url`, without an `extraction_model`,
  or without a populated `raw_data.extraction_prompt_hash`.
- A run ingests full article text from a paywalled or unlicensed source.
- A run exposes high-impact events publicly without passing through the
  reviewer queue.
- Cost ceiling is breached without a hard stop and a recorded `scrape_runs`
  error.
- A change to the prompt is shipped without bumping its filename version and
  hash.

## 3. Explicit approvals required before this plan is executed

Per `~/.claude/CLAUDE.md` → `AGENTS.md`:

- Any `--apply` run that writes to Supabase production.
- The first commit that adds the new `data_source` enum value
  `tier1_news` (DDL change, needs migration).
- Any change to `RLS` policies that would expose `pending_review` rows.
- Setting `ANTHROPIC_API_KEY` and `MAX_USD_PER_RUN` as repo secrets.
- Increasing per-outlet crawl frequency above the floor defined in §6.2.

## 4. Source allowlist methodology — "top of the line only"

Three independent signals must agree before an outlet enters Tier 1. None of
them is sufficient alone; all are recorded with capture date so the threshold
can be re-applied later.

| Signal | Threshold | Why this signal |
|---|---|---|
| NewsGuard nutrition label | Score ≥ 80/100 AND green rating | Per-outlet, criteria-published, manual reviewer-graded factual standards. |
| RSF Press Freedom Index — country rank | Outlet's country in top 30 of current year's index | Filters out outlets operating under structural press-freedom constraints. |
| Ad Fontes Media — factual reliability | ≥ 40 on the 0–64 reliability axis | Independent, methodology-published, US/UK/EU coverage. |

Tie-break / additional gates:

- Must publish a public **corrections policy** and visible correction log.
- Must be a member of either IPSO/IMPRESS (UK), the local press council, or
  the Trust Project / Journalism Trust Initiative.
- Investigative consortia (ICIJ, OCCRP, Bellingcat, ProPublica) are admitted
  with a stricter cite-rule: their findings must also be reported by at
  least one Tier-1 mainstream outlet before a row is published. (They feed
  the pipeline but never single-source a public claim.)
- Wire services (Reuters, AP, AFP) are admitted at the top of Tier 1 with
  no consortium-style restriction.
- Fact-checkers (PolitiFact, Full Fact, FactCheck.org, AFP Fact Check) are
  ingested as **corroborators only**: they can raise or lower the trust
  level of an existing event but cannot create one.

Initial Tier-1 candidate set (each must be re-verified against the three
signals on the day the catalog is committed; do not trust this list blindly):

- Wire: Reuters, Associated Press, Agence France-Presse.
- Anglophone records of record: BBC News, The Guardian, Financial Times,
  The Economist, The New York Times, The Washington Post, The Wall Street
  Journal.
- EU-affairs specialists: Politico Europe, EUobserver.
- National records of record (one or two per major EU country): Le Monde
  (FR), Süddeutsche Zeitung / Frankfurter Allgemeine Zeitung / Der Spiegel
  (DE), El País (ES), La Repubblica / Corriere della Sera (IT), NRC
  Handelsblad (NL), Público / Expresso (PT), Politiken (DK), Dagens
  Nyheter (SE), Helsingin Sanomat (FI).
- Cross-border investigative: ICIJ, OCCRP, Bellingcat, ProPublica (with
  consortium rule above).
- Fact-checkers (corroboration only): IFCN-signatory verifiers.

The catalog file shape is fixed at commit time as
`data/source-catalog/news-outlets-tier1.json`:

```json
{
  "schema_version": 1,
  "updated_at": "YYYY-MM-DD",
  "purpose": "Tier-1 international news outlet allowlist for politician event extraction.",
  "evidence_policy": {
    "trust_1": "Wire service or official record.",
    "trust_2": "Tier-1 mainstream outlet single-sourced.",
    "trust_3": "Investigative consortium without mainstream corroboration — pending_review only.",
    "trust_4": "Anything else — never written by this pipeline."
  },
  "outlets": [
    {
      "id": "reuters",
      "name": "Reuters",
      "country": "GB",
      "language": "en",
      "publisher": "Thomson Reuters",
      "ownership_note": "Thomson Reuters Corporation, publicly listed (TRI:NYSE).",
      "license_note": "Headlines + RSS summaries permitted under fair use; full text not redistributed.",
      "rss_feeds": ["https://www.reutersagency.com/feed/"],
      "robots_txt": "https://www.reuters.com/robots.txt",
      "corrections_policy_url": "https://www.reuters.com/about/standards-values/",
      "scores": {
        "newsguard": {"score": null, "captured_at": null},
        "rsf_country_rank": {"rank": null, "captured_at": null},
        "ad_fontes_reliability": {"score": null, "captured_at": null}
      },
      "tier": 1,
      "kind": "wire",
      "consortium_corroboration_required": false,
      "enabled": false
    }
  ]
}
```

`enabled: false` is the safety default; flipping any outlet to `enabled: true`
must (a) populate every `scores` field with non-null values and capture
dates, (b) appear in a reviewed PR, and (c) be reflected in a `data_sources`
seed row.

## 5. Data model — what we'll reuse, what we'll add

### 5.1 Reuse (no DDL)

- `entities (person, party, company, committee, proposal, gov_agency, media_outlet, document, event)`
- `relationships (subject_id, predicate, object_id, valid_from, valid_to, strength, role, context, data_source, source_url, trust_level, observed_at)`
- `claims (entity_id, key, value, value_type, valid_from, valid_to, data_source, source_url, trust_level, extraction_model, extraction_confidence, observed_at, superseded_by)`
- `sources (url, title, publisher, published_at, fetched_at, content_hash, data_source, mime_type)`
- `political_events (politician_id, hash, event_type, title, description, source, source_url, source_handle, entities, evidence_count, valid_from, valid_to, extraction_model, extraction_confidence, event_timestamp, raw_data, created_at)`
- `data_sources` and `scrape_runs` for observability.

### 5.2 Additions (require DDL migration, separate critique-and-patch)

- New enum value: `ALTER TYPE public.data_source_type ADD VALUE IF NOT EXISTS 'tier1_news';`
  Rationale: keeps the existing `news` value untouched (some rows already
  use it from `scrape-twitter`/`scrape-press-rss`), and lets RLS / UI
  filters target only the curated tier without backfilling old rows.
- New table `public.raw_news_articles` mirroring `raw_tweets`:
  ```sql
  CREATE TABLE public.raw_news_articles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    outlet_id text NOT NULL,              -- matches news-outlets-tier1.json id
    source_id uuid REFERENCES public.sources(id) ON DELETE SET NULL,
    url text NOT NULL UNIQUE,
    title text NOT NULL,
    summary text,                          -- RSS description / og:description only
    published_at timestamptz,
    fetched_at timestamptz NOT NULL DEFAULT now(),
    candidate_politician_ids uuid[] DEFAULT '{}',  -- name-match shortlist
    processed_at timestamptz,
    processing_error text,
    raw_payload jsonb NOT NULL DEFAULT '{}'
  );
  CREATE INDEX raw_news_articles_unprocessed_idx ON public.raw_news_articles (fetched_at)
    WHERE processed_at IS NULL;
  ```
- New column on `political_events` and `relationships`:
  `pending_review boolean NOT NULL DEFAULT false`
  plus an RLS policy that hides `pending_review = true` rows from the
  public read role. The existing public read policies stay in place but
  are tightened with `USING (pending_review = false)`.
- New table `public.review_queue` for human flips, with `reviewed_by`,
  `reviewed_at`, `decision (approve|reject|escalate)`, `notes`.
- New `politician_aliases` view (or materialized view) joining
  `politicians`, `entity_aliases` and Wikidata QIDs for the name-matcher.

### 5.3 Versioned prompts (file, not DDL)

- `prompts/event-extraction-news-v1.md` — derived from
  `event-extraction-v1.md`, extended to emit `relationships` and `claims`
  alongside `events`. Filename version + content hash are stored on every
  written row.

## 6. Workflow phases

### Phase A — Gathering (catalog + secrets)

A.1 Build `data/source-catalog/news-outlets-tier1.json` per §4. Every outlet
starts with `enabled: false`.
A.2 Commit the JSON schema validator in `scripts/validate-source-catalog.ts`
(reuse the existing pattern from `build-influence-public-record-source-catalog.ts`).
A.3 Add `data_sources` seed rows for each outlet flipped to `enabled: true`.
A.4 Verify `robots.txt` for each outlet at the point of enablement; capture
the snapshot path.
A.5 Document each outlet's RSS/Atom feed URL and content license; reject
any feed whose terms forbid automated reuse of titles/links.

### Phase B — Collecting (edge function `scrape-news-outlets`)

B.1 New edge function under `supabase/functions/scrape-news-outlets/`
modeled on `supabase/functions/scrape-press-rss/index.ts` but:
   - Loads the outlet allowlist from a sibling JSON included at deploy
     time (not from `data/source-catalog/` — edge functions can't read
     repo files), regenerated by `scripts/build-news-outlet-bundle.ts`.
   - Iterates only `enabled: true` outlets.
   - For each outlet: GET the RSS, parse, capture `(url, title, summary,
     published_at, raw_xml_item)`.
   - For each item: insert/upsert into `sources` (by URL), then insert into
     `raw_news_articles` (UNIQUE on url ⇒ idempotent).
   - Pre-shortlist politicians whose normalized full name appears in
     `title + summary` (reuse `matchesPolitician` from
     `src/lib/gdelt-helpers.ts`). Store the matched politician UUIDs in
     `candidate_politician_ids`.
   - Hard-rate-limit: max 1 request / 2 s per outlet host; aborts after
     20 s per fetch via `AbortSignal.timeout`.
   - Writes a `scrape_runs` row with `source_type='tier1_news'`,
     `records_fetched`, `records_created`, `error_message`.
B.2 Schedule in `.github/workflows/ingest.yml` at the daily/weekly cadence
agreed in §6.2.
B.3 Manual invocation contract identical to other ingesters
(see `wiki/Ingestion-Pipeline.md`).

### Phase C — Processing (extractor `scripts/extract-news-events.ts`)

C.1 Derive from `scripts/llm-extract-events.ts` (same env loading, same
cost ceiling, same checkpoint pattern).
C.2 Loads unprocessed `raw_news_articles` with non-empty
`candidate_politician_ids`.
C.3 For each (article, candidate politician): build the user message from
`title + summary + published_at`, call Claude with the
`event-extraction-news-v1.md` system prompt, parse the tool-use response
into `events`, `relationships`, `claims`.
C.4 Write each emitted row:
   - `events` → `political_events`, `data_source='tier1_news'`, `source` =
     enum mapping, `source_url` = article URL, `event_timestamp` =
     `claimed_at` or `published_at` fallback, `extraction_model`,
     `extraction_confidence`, `raw_data.extraction_prompt_hash`,
     `pending_review` = true iff event_type is in the impact set.
   - `relationships` → upsert with `subject_id` = politician entity,
     `object_id` = looked-up entity (politician/company/committee/proposal/
     party/media_outlet — create entity if missing only for `company` and
     `media_outlet` kinds; never auto-create `person` entities — those
     stay in a "needs disambiguation" log).
   - `claims` → write with `key` from prompt vocabulary, `value` typed per
     `value_type`, `extraction_model` / `extraction_confidence` set.
C.5 On successful write, set `raw_news_articles.processed_at = now()`.
C.6 On error, set `processing_error` and continue (do not block the batch).
C.7 Track Anthropic input/output tokens; abort batch if running USD spend
exceeds `MAX_USD_PER_RUN`.
C.8 Default mode is dry-run; `--apply` required to write.

### Phase D — Uploading / publishing (RLS + UI)

D.1 Migration: add `pending_review` column with default `false`, then
update existing public-read policies on `political_events` and
`relationships` to `USING (pending_review = false)`. New rows written by
this pipeline default to `pending_review = true` for the impact set and
`false` otherwise.
D.2 Build `src/pages/Review.tsx` (operator-only) gated by an existing
`api_keys` row check; lists pending rows, lets reviewer
approve / reject / escalate; writes `review_queue`.
D.3 Extend `src/components/` provenance chip to show outlet name + tier +
extraction confidence + "view source" link. Add a tooltip with extraction
model + prompt version.
D.4 Add `src/pages/Sources.tsx` (or extend the existing Data page) with a
table of outlets from the deployed allowlist + `data_sources.last_synced_at`.
D.5 Wire the politician detail page (`src/pages/Actor.tsx` or wherever the
timeline currently renders) to render the new relationship/claim rows
inline with events, sorted by `event_timestamp` / `valid_from`.

### Phase E — Extraction quality evaluation (bounded RESEARCH sub-phase)

This is the one place where the plan switches to PROFILE: RESEARCH, per
`AGENTS.md`. The goal is to fix the extraction prompt and model choice
before opening the spigot — not to do open-ended research.

E.1 Build a labelled evaluation set: 100 articles sampled across the
Tier-1 outlets and across event types, with ground-truth events,
relationships, and claims labelled by the human reviewer.
E.2 Run the extractor against the eval set with each candidate model
(`claude-haiku-4-5-20251001` as cost baseline; `claude-sonnet-4-6` as
quality candidate). Record precision, recall, and F1 per event type, plus
per-article extraction cost in USD.
E.3 Set the published thresholds: minimum extraction_confidence below
which a row is dropped (target: precision ≥ 0.9 at the chosen threshold).
E.4 Keep or discard the candidate model based on the rule in `AGENTS.md`
§Research: at least two confirming runs, effect size > observed noise.
E.5 Record the chosen model + threshold in the prompt file's
versioning section.

## 7. TODO triage (mandatory four-question pass per item)

The following table answers the four required triage questions for each
major work item before any implementation begins.

### TODO 1 — Build the outlet allowlist file

1. Gold standard: a JSON catalog of 20–30 outlets, each carrying three
   independently captured reliability scores with dates, plus license and
   robots.txt references, validated by a schema script before commit.
2. Existing code: `data/source-catalog/influence-public-record-sources.json`
   is the exact local pattern — same shape (`schema_version`, `updated_at`,
   `evidence_policy`, per-source definitions); reuse it.
3. Online check: REQUIRED — capture the current NewsGuard score, RSF rank,
   and Ad Fontes rating per outlet at the day of commit; these are
   external/versioned and will drift.
4. Literature check: not required. Journalistic reliability rubrics are
   already operationalized by the three rating bodies.

### TODO 2 — `raw_news_articles` staging table + RLS

1. Gold standard: a staging table with a unique URL key, a processed-at
   checkpoint, RLS that hides raw payloads from the public read role.
2. Existing code: `raw_tweets` (migration `20260415060000_raw_tweets.sql`)
   is the exact pattern — copy it.
3. Online check: not required; DDL pattern is local.
4. Literature check: not required.

### TODO 3 — `scrape-news-outlets` edge function

1. Gold standard: an idempotent RSS poller that respects robots.txt and
   per-host rate limits, writes one `sources` row per article, one
   `raw_news_articles` row per article, and one `scrape_runs` row per run.
2. Existing code: `supabase/functions/scrape-press-rss/index.ts` already
   demonstrates the Deno-side RSS fetch + parse + insert pattern. Reuse.
3. Online check: not required.
4. Literature check: not required.

### TODO 4 — Versioned extraction prompt v1 for news

1. Gold standard: a Markdown file under `prompts/` with input shape,
   tool-use schema, skip rules, confidence floor, examples, and a content
   hash baked into every written row.
2. Existing code: `prompts/event-extraction-v1.md` is the exact pattern —
   extend, don't replace.
3. Online check: not required.
4. Literature check: not required (engineering prompt, not novel method).

### TODO 5 — `scripts/extract-news-events.ts`

1. Gold standard: a script gated by `MAX_USD_PER_RUN`, defaulting to
   dry-run, resumable from a `processed_at` checkpoint, writing events +
   relationships + claims atomically per article with full provenance.
2. Existing code: `scripts/llm-extract-events.ts` is the exact pattern —
   reuse its env loader, Anthropic call signature, cost ledger, and
   checkpoint mechanism.
3. Online check: not required (Anthropic SDK / pricing already captured
   in the existing script).
4. Literature check: not required.

### TODO 6 — `pending_review` flag + review UI + reviewer-only RLS

1. Gold standard: a boolean column on `political_events` and
   `relationships`, RLS that hides pending rows from the public role, an
   operator-only review page that writes a `review_queue` row on each
   decision.
2. Existing code: `api_keys` migration (`20260415150000_api_keys.sql`) is
   the operator-auth pattern; existing public-read policies in
   `20260410090851_*.sql` are the policies to amend.
3. Online check: not required.
4. Literature check: not required.

### TODO 7 — Provenance UI extension

1. Gold standard: each event / relationship / claim card on the
   politician timeline displays the outlet name, tier, confidence, model,
   prompt version, and an external "view source" link.
2. Existing code: `src/components/` already has provenance chip patterns
   (see existing `Actor` / detail pages). Extend, don't replace.
3. Online check: not required.
4. Literature check: not required.

### TODO 8 — Public Sources transparency page

1. Gold standard: a public page that lists every enabled Tier-1 outlet,
   the three reliability scores with capture dates, the last-sync
   timestamp, and a link to the in-repo catalog JSON.
2. Existing code: `src/pages/Data.tsx` is the closest pattern for a
   data-observatory style page; reuse layout primitives.
3. Online check: not required.
4. Literature check: not required.

### TODO 9 — End-to-end smoke verification

1. Gold standard: an executed run that demonstrates one Tier-1 outlet
   surfacing one extracted event on a politician's local timeline with a
   working source link and visible provenance chip.
2. Existing code: `npm run check` is the canonical gate; targeted Vitest
   files in `src/test/` are the per-feature gate pattern.
3. Online check: not required (local verification).
4. Literature check: not required.

## 8. Required task-loop choreography per AGENTS.md

For each TODO above, on the day of implementation:

1. Orient (inspect local pattern, define success/failure).
2. Implement the smallest possible change.
3. Verify with the profile-appropriate commands (see §10).
4. Assess (gold-standard, least-intrusive, side-effects, redundancy,
   failure modes).
5. Critique Pass 1 → Patch Todo → re-verify.
6. Critique Pass 2 → Patch Todo → re-verify.
7. Write the provenance block (§9) into a `.vddp/` iteration log.

Only then move to the next TODO.

## 9. Required provenance block (per iteration)

Every iteration must append the following to its `.vddp/` log entry:

- `goal`
- `changes` (files touched)
- `commands` (exact CLI invocations)
- `exit_codes`
- `artifacts` (paths to generated logs, migrations, screenshots)
- `observations` (key numbers from the run: rows fetched/created,
  USD spent, eval F1)
- `decision` (`keep` | `discard` | `rollback`)
- `risks`
- `next_todo`

## 10. Verification commands

Local quality gates (must all exit 0 before commit):

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

Pipeline-specific gates:

```bash
# Catalog schema validation
node --experimental-strip-types scripts/validate-source-catalog.ts \
  data/source-catalog/news-outlets-tier1.json

# Dry-run the collector against staging
curl -fsSL -X POST "$SUPABASE_URL/functions/v1/scrape-news-outlets" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -d '{"dryRun": true, "outletIds": ["reuters"]}'

# Dry-run the extractor (no writes, cost ceiling enforced)
ANTHROPIC_API_KEY=... MAX_USD_PER_RUN=2.00 \
  node --experimental-strip-types scripts/extract-news-events.ts \
    --model claude-haiku-4-5-20251001 --limit 10

# Inspect run log
psql "$SUPABASE_DB_URL" -c \
  "SELECT source_type, status, records_fetched, records_created, error_message,
          started_at, completed_at
     FROM scrape_runs
    WHERE source_type = 'tier1_news'
    ORDER BY started_at DESC LIMIT 20;"
```

## 11. Cadence and rate limits (§6.2)

| Outlet kind | RSS poll cadence | Per-fetch timeout | Per-host concurrency |
|---|---|---|---|
| Wire (Reuters, AP, AFP) | every 6 h | 20 s | 1 |
| Records of record (NYT, FT, BBC, …) | every 12 h | 20 s | 1 |
| EU specialists (Politico EU, EUobserver) | every 6 h | 20 s | 1 |
| Investigative consortia (ICIJ, OCCRP, …) | every 24 h | 20 s | 1 |
| Fact-checkers (IFCN) | every 24 h | 20 s | 1 |

These are floors. Reducing the interval requires an approved PR. Increasing
to anything sub-hourly requires the outlet's explicit permission.

## 12. Copyright, license, paywall posture

- Store only: URL, headline, RSS-provided summary, publication date,
  publisher. Do **not** fetch the article body unless the outlet's terms
  explicitly permit redistribution of full text.
- The extracted summary that ends up in `political_events.description`
  must be the model's paraphrased synthesis, capped at 280 characters, and
  must always be displayed beside a link to the source.
- For paywalled outlets, the pipeline operates from RSS only (RSS items
  are explicitly intended for syndication).
- For any takedown request from an outlet, the operator runs
  `scripts/disable-outlet.ts <outlet_id>` which flips `enabled: false`,
  hides the outlet's pending rows, and records the request in
  `data_sources.notes`.

## 13. De-duplication and corroboration

- An event is considered the same as another if `(politician_id, event_type,
  date_bucket(event_timestamp, '1 day'), hash(normalize(title)))` matches.
  When a second source corroborates an event, increment
  `political_events.evidence_count` and append the new `source_url` to
  `raw_data.corroborating_source_urls` instead of inserting a new row.
- Fact-checker output (PolitiFact, Full Fact, …) can only attach to an
  existing event by setting `political_events.raw_data.factcheck =
  {url, verdict, captured_at}`; it cannot create one.

## 14. Risks register

| Risk | Impact | Mitigation |
|---|---|---|
| Outlet rating drift (NewsGuard / RSF / Ad Fontes change scores) | An outlet silently falls below threshold | `scripts/refresh-outlet-scores.ts` runs quarterly; failing outlets auto-flip to `enabled: false` with a notice on the Sources page. |
| LLM hallucination (false events / fake relationships) | Reputational damage to a real person | (a) confidence floor in the prompt, (b) `pending_review` gate for the impact event set, (c) only `company` / `media_outlet` entities auto-created, never `person`. |
| Defamation exposure | Legal | Source-cite every claim; show the article URL on the timeline; ship a public correction-request form linked from the Sources page. |
| Name collision (e.g. two politicians with the same name) | Wrong event attached to wrong person | Name match requires Wikidata QID confirmation when more than one politician matches; ambiguous matches go to a "needs disambiguation" log, not to `political_events`. |
| Cost overrun on Anthropic API | Budget | Required `MAX_USD_PER_RUN` env var, per-batch ledger, hard abort. |
| Robots.txt or ToS violation | Outlet blocks us / legal | Verify robots at enablement; per-host rate cap; only RSS, not full-page scraping. |
| Public exposure of pending or rejected rows | Trust damage | Public-read RLS includes `pending_review = false`; reviewer UI requires `api_keys` row; all writes are auditable via `review_queue`. |
| Foreign-language outlets degrade extraction quality | False negatives | Phase E evaluates F1 per language; enable an outlet only when its eval F1 ≥ the threshold set in §6.E.3. |

## 15. Out of scope (explicitly)

- Full-text article ingestion or storage.
- Sentiment analysis (the `scrape-press-rss` decision in P2.3 already
  removed the substring lexicon; this pipeline does not add one).
- Image, audio, or video extraction.
- Real-time/sub-hourly polling.
- Social-media-sourced events (handled by the existing `scrape-twitter`
  + `llm-extract-events` path).
- Non-Tier-1 news. Any expansion to a second tier is a separate VDDP plan
  and requires its own approval round.

## 16. Iteration log skeleton (to be filled on the day of implementation)

```
## Iteration N
goal:
changes:
commands:
exit_codes:
artifacts:
observations:
decision:
risks:
next_todo:

## Critique Pass N.1
flaws:
patch todo:

## Iteration N+1
goal: address patch todo from N.1
...
```

Two full critique-and-patch passes per major TODO before moving on.

## 17. Done definition

The pipeline ships when:

- The smoke test in §1.7 passes against staging Supabase.
- `npm run check` exits 0 on `main` after the merged PRs.
- The Sources transparency page renders the live allowlist in production.
- At least one reviewer has approved or rejected ten or more rows via
  the review queue (i.e. the gate is proven to work end-to-end).
- A short post-merge note is written to `INGESTION.md` documenting the
  new `tier1_news` data source and linking back to this VDDP file.
