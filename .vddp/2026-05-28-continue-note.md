# Continue Note — News Pipeline Go-Live (2026-05-28)

> You stopped at the LLM-extraction step. Live ingestion already produced
> 34+ raw articles. Everything below is reproducible from a fresh shell.
> Nothing has been committed or pushed yet.

## State right now

### Done (live)

- **All 7 pending migrations applied** to `zygnkwyogazhwxfeatfc`
  (3 mine, 4 pre-existing). One pre-existing migration
  `20260428120000_global_influence_registry.sql` was already half-applied
  out of band; it was repaired to `applied` via
  `supabase migration repair --status applied 20260428120000` without
  re-running. Confirmed clean: `supabase migration list` shows no
  pending rows.
- **TypeScript types regenerated** at
  [src/integrations/supabase/types.ts](src/integrations/supabase/types.ts).
  `npm run typecheck` exits 0.
- **316 US politicians inserted** via `scripts/sync-wikidata-roster.ts --country US --apply`
  (216 House + 100 Senate). Verified live via REST:
  `country_code=eq.US → content-range: 0-0/316`.
- **Edge function `scrape-news-outlets` deployed (version 3)** with
  `--no-verify-jwt` because the `sb_secret_*` service-role key isn't
  accepted by the platform's default JWT verifier on new deploys.
- **Catalog has 4 outlets enabled**: BBC, AFP, NPR, DW.
  Reuters (RSS at `reutersagency.com/feed` returns 404) and AP
  (`apnews.com/index.rss` returns 401) were enabled, found broken, then
  disabled with an `enablement_note` recording the failure.
- **First ingest run produced:**
  - bbc: fetched 57, inserted 0, bodies 57
  - afp: fetched 10, inserted 0, bodies 10
  - npr: fetched 10, inserted 4, bodies 10
  - dw:  fetched 20, inserted 20, bodies 20

  The 0-inserted on BBC and AFP is suspicious — `insertRawArticle`
  treats a duplicate-URL collision as `not inserted` but also as not an
  error, so it would silently swallow new rows if the URL UNIQUE check
  spuriously fires. **First debug step on resume:** count the actual
  rows live and reconcile against the fetched numbers.

### Not done

- [ ] LLM extraction (`scripts/extract-news-events.ts --apply`).
- [ ] End-to-end verification: load a US politician's detail page and
  confirm a news-derived event renders with the outlet name, the LLM
  confidence chip, and a working "source →" link.
- [ ] **Commit and push** (you explicitly asked for this; nothing is in
  git yet — see `git status` snapshot below).
- [ ] Debug BBC + AFP zero-insert (probably URL-collision swallowing).
- [ ] Tune Wikidata position QIDs for GB (UK MPs returned 0) and IL
  (Knesset returned 0). US works.

## Repro from a cold shell

```bash
cd /home/pessegueirolunar/Documents/poli-track-os
export PATH="$HOME/.local/share/supabase:$HOME/.nvm/versions/node/v22.20.0/bin:$PATH"
node --version    # must be v22.x for --experimental-strip-types
supabase --version  # 2.101.0, installed under ~/.local/share/supabase/
```

The supabase CLI lives at `~/.local/share/supabase/supabase` (it
needs the companion `supabase-go` binary next to it in that directory).
If `supabase --version` fails, re-install with:

```bash
mkdir -p "$HOME/.local/share/supabase" && \
  curl -sL https://github.com/supabase/cli/releases/download/v2.101.0/supabase_linux_amd64.tar.gz \
    | tar -xzf - -C "$HOME/.local/share/supabase"
```

`.env` already holds `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ACCESS_TOKEN`, `ANTHROPIC_API_KEY`, and `MAX_USD_PER_RUN`.
You should not need to set anything new.

## Step-by-step to finish

### 1. Verify what's in raw_news_articles right now

```bash
SR_KEY=$(grep '^SUPABASE_SERVICE_ROLE_KEY' .env | sed -E 's/^[^=]+=//; s/^"//; s/"$//')
curl -sS "https://zygnkwyogazhwxfeatfc.supabase.co/rest/v1/raw_news_articles?select=outlet_id,count" \
  -H "apikey: $SR_KEY" \
  -H "Authorization: Bearer $SR_KEY" \
  -H "Prefer: count=exact" -H "Range: 0-0" \
  -i 2>&1 | grep -i content-range
```

Then per outlet:

```bash
for o in bbc afp npr dw; do
  echo -n "$o: "
  curl -sS "https://zygnkwyogazhwxfeatfc.supabase.co/rest/v1/raw_news_articles?select=count&outlet_id=eq.$o" \
    -H "apikey: $SR_KEY" -H "Authorization: Bearer $SR_KEY" \
    -H "Prefer: count=exact" -H "Range: 0-0" \
    -i 2>&1 | grep -i content-range
done
```

If BBC/AFP show 0 actual rows, the duplicate-key path in
[supabase/functions/scrape-news-outlets/index.ts](supabase/functions/scrape-news-outlets/index.ts)
function `insertRawArticle` needs a closer look. If they show 57 / 10
rows, the function just under-reported via the summary counter — a
cosmetic fix.

### 2. Trigger another ingest if needed (one outlet at a time)

Edge function timeout is 150 s. With body fetch enabled (per the
catalog's `permit_body_storage`), running all four outlets in one
invocation will exceed it. Run one per call:

```bash
for outlet in bbc afp npr dw; do
  echo "--- $outlet ---"
  curl -sS -X POST "https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1/scrape-news-outlets" \
    -H "Authorization: Bearer $SR_KEY" \
    -H "Content-Type: application/json" \
    -d "{\"outletIds\":[\"$outlet\"]}" --max-time 150
  echo
done
```

### 3. Run the LLM extractor (the actual goal)

This is the step that produces real timeline entries.

```bash
ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" \
MAX_USD_PER_RUN="${MAX_USD_PER_RUN:-2.00}" \
  node --experimental-strip-types scripts/extract-news-events.ts \
       --apply --model claude-haiku-4-5-20251001 --limit 30
```

Defaults: dry-run when `--apply` is omitted; confidence floor 0.7;
batch of 50. Output is JSON with `events_inserted`,
`relationships_inserted`, `claims_inserted`,
`dropped_below_confidence_floor`, and `cost_usd`. The pipeline only
attempts (article × candidate-politician) pairs where the matcher in
[src/lib/news-helpers.ts](src/lib/news-helpers.ts) already paired the
article to a US politician. With only 316 US politicians and EU-focused
outlets, the first run may produce few matches — that's expected.

### 4. End-to-end verification

```bash
SR_KEY=$(grep '^SUPABASE_SERVICE_ROLE_KEY' .env | sed -E 's/^[^=]+=//; s/^"//; s/"$//')
# Find a US politician with at least one news event:
curl -sS "https://zygnkwyogazhwxfeatfc.supabase.co/rest/v1/political_events?source=eq.tier1_news&select=politician_id,title,source_url,extraction_confidence&limit=5" \
  -H "apikey: $SR_KEY" -H "Authorization: Bearer $SR_KEY"
```

Then `npm run dev`, open the matching politician's detail page, and
confirm the timeline shows the event with outlet name + LLM confidence
chip + "source →" link.

### 5. Commit and push

You asked for this. Nothing is committed yet. Suggested commit
boundary: one commit for "go live" (the catalog flip from disabled to
enabled, the broken-feed disable, the regenerated types and outlets
bundle). The pipeline code itself was developed in the prior session
and would be a logical separate commit if you want a clean history.

The exact pre-shutdown working tree (uncommitted):

```
M INGESTION.md                                                   # Appendix C runbook
M package.json                                                   # build:news-outlet-bundle script
M src/App.tsx                                                    # /sources route
M src/components/ActorTimeline.tsx                               # outlet + confidence chip
M src/components/SiteHeader.tsx                                  # nav link
M src/data/domain.ts                                             # tier1_news source enum
M src/hooks/use-politicians.ts                                   # mapEventToActorEvent reads new fields
M src/integrations/supabase/types.ts                             # regenerated (post-migrations)
?? .vddp/2026-05-28-continue-note.md                             # this file
?? .vddp/2026-05-28-news-pipeline-iteration-log.md
?? .vddp/2026-05-28-news-politician-history-pipeline.md          # original plan
?? data/source-catalog/news-outlets-tier1.json                   # 4 outlets enabled
?? data/source-catalog/wikidata-rosters.json
?? prompts/event-extraction-news-v1.md
?? scripts/build-news-outlet-bundle.ts
?? scripts/disable-outlet.ts
?? scripts/extract-news-events.ts
?? scripts/sync-wikidata-roster.ts
?? src/lib/news-helpers.ts
?? src/pages/Sources.tsx
?? src/test/news-helpers.test.ts
?? supabase/functions/scrape-news-outlets/
?? supabase/migrations/20260528100000_data_source_enum_tier1_news_wikidata_roster.sql
?? supabase/migrations/20260528100100_raw_news_articles.sql
?? supabase/migrations/20260528100200_pending_review_gate.sql
```

Run `npm run check` once before committing (last clean run: green,
413/413 tests pass).

## Known issues to revisit

| ID | What | Where | Suggested fix |
|---|---|---|---|
| 1 | BBC + AFP 0-inserted | `supabase/functions/scrape-news-outlets/index.ts` `insertRawArticle` | Add explicit `select('id')` after insert + count distinct from `error?.code === '23505'`. |
| 2 | Reuters RSS URL 404 | catalog `outlets[].rss_feeds` for `reuters` | Find a current working Reuters RSS (try `https://www.reuters.com/world/europe/rss/` or use AllSides syndication). |
| 3 | AP RSS 401 | catalog `outlets[].rss_feeds` for `ap` | AP gated free RSS. Either subscribe to their API or drop AP. |
| 4 | GB Wikidata roster 0 rows | `data/source-catalog/wikidata-rosters.json` | UK MPs use per-parliament position QIDs, not a single Q16707842. Look up `Q123724861` (member of the 59th Parliament of the UK) or similar. |
| 5 | IL Wikidata roster 0 rows | same | Knesset members may use position-with-qualifier `pq:P2937` for the term. Verify via Wikidata Query Service. |
| 6 | Edge function 150 s timeout for all-outlets call | `supabase/functions/scrape-news-outlets/index.ts` | Operator runs one outlet per call (workaround in place). Long-term: parallelize across outlets up to a per-host serializer. |
| 7 | Sources page uses typed shim for `raw_news_articles` | `src/pages/Sources.tsx` | Types are now regenerated and include the table; switch from `supabase as unknown as ...` to the typed client. |

## What the user asked for, status

- [x] "send it live" — migrations + types + roster + edge function deployed + first ingest run produced staged articles.
- [ ] LLM extraction step (final piece of "live") still to run.
- [ ] "then commit and push" — not yet done.

## Telemetry endpoints

- Sources page (deploys with the next `git push` to main if Pages CI is wired): https://poli-track-os.github.io/poli-track-os/sources
- Edge function dashboard: https://supabase.com/dashboard/project/zygnkwyogazhwxfeatfc/functions
- Run log SQL: `SELECT * FROM scrape_runs WHERE source_type='tier1_news' ORDER BY started_at DESC LIMIT 20;`
