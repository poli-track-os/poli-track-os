-- Add two new data_source_type enum values.
--
-- `tier1_news` is written by the news ingestion pipeline (edge function
-- `scrape-news-outlets` -> script `scripts/extract-news-events.ts`). Rows
-- with this source come from the curated allowlist at
-- `data/source-catalog/news-outlets-tier1.json`.
--
-- `wikidata_roster` is written by `scripts/sync-wikidata-roster.ts`, the
-- universal legislator roster ingester used to backfill non-EU countries
-- whose national parliament APIs are not yet wired up individually.

ALTER TYPE public.data_source_type ADD VALUE IF NOT EXISTS 'tier1_news';
ALTER TYPE public.data_source_type ADD VALUE IF NOT EXISTS 'wikidata_roster';
