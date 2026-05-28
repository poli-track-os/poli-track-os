-- Raw archived news articles from the Tier-1 outlet allowlist.
--
-- Populated by `supabase/functions/scrape-news-outlets` from RSS feeds in
-- `data/source-catalog/news-outlets-tier1.json`. Body text is fetched
-- separately when the outlet's `permit_body_storage` flag is true; for
-- outlets where that flag is false (paywalled, restrictive ToS) the
-- ingester stores only headline + summary and `body_text` stays NULL.
--
-- LLM extraction (`scripts/extract-news-events.ts`) reads from this table
-- and writes structured events, relationships, and claims to
-- `political_events`, `relationships`, and `claims` with
-- `data_source='tier1_news'`. The raw row stays here forever as
-- provenance. `processed_at` is the checkpoint; the extractor resumes from
-- the oldest unprocessed row.
--
-- IMPORTANT: `body_text` is NEVER exposed to the public. RLS below grants
-- SELECT to everyone for the *metadata columns* via a view, but the table
-- itself denies SELECT to anon. The full body is for service-role
-- consumption (LLM extraction) only.

CREATE TABLE IF NOT EXISTS public.raw_news_articles (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outlet_id                 text NOT NULL,
  outlet_country            text,
  outlet_tier               smallint NOT NULL DEFAULT 1
                            CHECK (outlet_tier BETWEEN 1 AND 3),
  url                       text NOT NULL UNIQUE,
  source_id                 uuid REFERENCES public.sources(id) ON DELETE SET NULL,
  title                     text NOT NULL,
  summary                   text,
  body_text                 text,
  body_fetched_at           timestamptz,
  body_license_note         text,
  body_content_hash         text,
  language                  text,
  published_at              timestamptz,
  fetched_at                timestamptz NOT NULL DEFAULT now(),
  candidate_politician_ids  uuid[] NOT NULL DEFAULT '{}',
  candidate_entity_ids      uuid[] NOT NULL DEFAULT '{}',
  processed_at              timestamptz,
  processing_error          text,
  raw_payload               jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS raw_news_articles_outlet_idx
  ON public.raw_news_articles (outlet_id);
CREATE INDEX IF NOT EXISTS raw_news_articles_published_idx
  ON public.raw_news_articles (published_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS raw_news_articles_unprocessed_idx
  ON public.raw_news_articles (fetched_at)
  WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS raw_news_articles_candidates_idx
  ON public.raw_news_articles USING GIN (candidate_politician_ids);

ALTER TABLE public.raw_news_articles ENABLE ROW LEVEL SECURITY;

-- No SELECT policy is created intentionally. anon / authenticated roles
-- cannot read this table at all. Only service_role (which bypasses RLS)
-- can see it. The body_text column would leak full article text otherwise.
-- A future migration may add a public view that exposes only the
-- non-body columns, but defaults stay restrictive.

COMMENT ON TABLE public.raw_news_articles IS
  'Raw news articles from Tier-1 outlets. body_text is service-role-only; do not expose publicly.';
COMMENT ON COLUMN public.raw_news_articles.body_text IS
  'Full article text. NEVER exposed to anon; used only by the LLM extractor.';
COMMENT ON COLUMN public.raw_news_articles.body_license_note IS
  'Free-text note on the legal basis for storing the body (e.g. license terms, robots.txt timestamp, fair-use rationale).';
COMMENT ON COLUMN public.raw_news_articles.candidate_politician_ids IS
  'Name-match shortlist computed at ingest time. Used by the extractor to scope which politician(s) to extract events for.';
