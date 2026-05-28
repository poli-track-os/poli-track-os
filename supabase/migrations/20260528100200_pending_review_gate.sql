-- Reviewer gate for high-impact rows written by the news ingestion pipeline.
--
-- Adds `pending_review boolean DEFAULT false` to political_events and
-- relationships, then tightens their public-read RLS policies so rows with
-- pending_review = true are invisible to the anon role until a reviewer
-- flips the flag. The default of `false` preserves existing behavior for
-- every existing row.
--
-- The companion `review_queue` table records each reviewer decision so we
-- have an audit trail. Only the service role can read or write
-- review_queue (issued via the existing api_keys + edge-function pattern).
--
-- The news extractor (scripts/extract-news-events.ts) writes
-- pending_review=true for event_type IN (
--   'scandal','court_case','corporate_event','donation_received','lobbying_meeting'
-- )
-- and pending_review=false otherwise. The set is hard-coded on the
-- extractor side, not the DB, so we can tune it without DDL.

ALTER TABLE public.political_events
  ADD COLUMN IF NOT EXISTS pending_review boolean NOT NULL DEFAULT false;

ALTER TABLE public.relationships
  ADD COLUMN IF NOT EXISTS pending_review boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS political_events_pending_review_idx
  ON public.political_events (pending_review)
  WHERE pending_review = true;

CREATE INDEX IF NOT EXISTS relationships_pending_review_idx
  ON public.relationships (pending_review)
  WHERE pending_review = true;

-- Tighten the existing public-read policies. The original names are
-- preserved in the prior migrations:
--   political_events: "Events are publicly readable"
--   relationships:    "Relationships are viewable by everyone"
-- We DROP then CREATE rather than ALTER POLICY to make the change
-- explicit in the migration history.

DROP POLICY IF EXISTS "Events are publicly readable" ON public.political_events;
CREATE POLICY "Events are publicly readable"
  ON public.political_events
  FOR SELECT
  USING (pending_review = false);

DROP POLICY IF EXISTS "Relationships are viewable by everyone" ON public.relationships;
CREATE POLICY "Relationships are viewable by everyone"
  ON public.relationships
  FOR SELECT
  USING (pending_review = false);

-- Reviewer audit trail. Service-role only.

CREATE TABLE IF NOT EXISTS public.review_queue (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_table       text NOT NULL
                     CHECK (target_table IN ('political_events', 'relationships', 'claims')),
  target_id          uuid NOT NULL,
  decision           text NOT NULL
                     CHECK (decision IN ('approve', 'reject', 'escalate', 'pending')),
  reviewed_by        text,
  reviewed_at        timestamptz,
  reviewer_notes     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (target_table, target_id)
);

CREATE INDEX IF NOT EXISTS review_queue_decision_idx
  ON public.review_queue (decision);
CREATE INDEX IF NOT EXISTS review_queue_target_idx
  ON public.review_queue (target_table, target_id);

ALTER TABLE public.review_queue ENABLE ROW LEVEL SECURITY;

-- No SELECT/INSERT/UPDATE policies are created. anon and authenticated
-- roles cannot see this table. Reviewer flips happen via a dedicated
-- edge function that runs with the service role and authenticates the
-- operator via the existing api_keys table.

COMMENT ON TABLE public.review_queue IS
  'Audit trail of reviewer decisions on news-sourced rows. Service-role only.';
COMMENT ON COLUMN public.political_events.pending_review IS
  'When true, the row is hidden from the public read policy until a reviewer approves it. Defaults to false to preserve existing behavior.';
COMMENT ON COLUMN public.relationships.pending_review IS
  'When true, the row is hidden from the public read policy until a reviewer approves it. Defaults to false to preserve existing behavior.';
