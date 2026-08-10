-- Bind corrections/retractions to their case and make every adverse review or
-- post-preview dispute a database-enforced publication blocker.

CREATE OR REPLACE FUNCTION public.require_bound_publication_target()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_target public.published_assertion_versions%ROWTYPE;
  v_source_investigation_id uuid;
  v_target_investigation_id uuid;
BEGIN
  IF NEW.operation = 'create' THEN
    RETURN NEW;
  END IF;

  SELECT a.*
  INTO v_target
  FROM public.published_assertion_versions a
  WHERE a.id = NEW.supersedes_assertion_id
    AND a.state = 'published';
  IF FOUND THEN
    SELECT investigation_id INTO v_target_investigation_id
    FROM public.publication_changesets
    WHERE id = v_target.changeset_id;
  END IF;
  SELECT investigation_id INTO v_source_investigation_id
  FROM public.publication_changesets
  WHERE id = NEW.changeset_id;

  IF v_target.id IS NULL
     OR v_source_investigation_id IS NULL
     OR v_target_investigation_id IS DISTINCT FROM v_source_investigation_id
     OR v_target.subject_entity_id IS DISTINCT FROM NEW.subject_entity_id
     OR v_target.predicate IS DISTINCT FROM NEW.predicate THEN
    RAISE EXCEPTION 'correction target is unavailable or outside the changeset authority'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.operation = 'retract' AND (
    v_target.object_entity_id IS DISTINCT FROM NEW.object_entity_id
    OR v_target.object_value IS DISTINCT FROM NEW.object_value
    OR v_target.valid_from IS DISTINCT FROM NEW.valid_from
    OR v_target.valid_to IS DISTINCT FROM NEW.valid_to
  ) THEN
    RAISE EXCEPTION 'retraction must identify the exact active assertion'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER publication_change_items_target_guard
  BEFORE INSERT ON public.publication_change_items
  FOR EACH ROW EXECUTE FUNCTION public.require_bound_publication_target();

CREATE OR REPLACE FUNCTION public.apply_blocking_publication_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.decision = 'changes_requested' THEN
    UPDATE public.publication_changesets
    SET status = 'rejected', updated_at = now()
    WHERE id = NEW.changeset_id AND status = 'awaiting_review';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'changes-requested review cannot transition this changeset'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER publication_reviews_blocking_decision
  AFTER INSERT ON public.publication_reviews
  FOR EACH ROW EXECUTE FUNCTION public.apply_blocking_publication_review();

CREATE OR REPLACE FUNCTION public.require_current_publication_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status <> 'published' OR OLD.status = 'published' THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.publication_reviews r
    WHERE r.changeset_id = NEW.id
      AND r.preview_sha256 = NEW.preview_sha256
      AND r.decision IN ('reject', 'changes_requested')
  ) THEN
    RAISE EXCEPTION 'an adverse review blocks this exact publication preview'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.publication_change_items ci
    JOIN public.published_assertion_versions target
      ON target.id = ci.supersedes_assertion_id
    JOIN public.publication_changesets target_changeset
      ON target_changeset.id = target.changeset_id
    WHERE ci.changeset_id = NEW.id
      AND (
        target_changeset.investigation_id IS DISTINCT FROM NEW.investigation_id
        OR target.subject_entity_id IS DISTINCT FROM ci.subject_entity_id
        OR target.predicate IS DISTINCT FROM ci.predicate
        OR (
          ci.operation = 'retract'
          AND (
            target.object_entity_id IS DISTINCT FROM ci.object_entity_id
            OR target.object_value IS DISTINCT FROM ci.object_value
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'publication contains an unbound correction target'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.publication_change_items ci
    JOIN public.publication_disputes d
      ON d.assertion_id = ci.supersedes_assertion_id
    WHERE ci.changeset_id = NEW.id
      AND d.blocking = true
      AND d.state IN ('challenged', 'under_review')
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(NEW.preview_reasons) AS reasons(reason_item)
        WHERE reason_item->>'ordinal' = ci.ordinal::text
          AND (reason_item->'reasons') ? 'blocking_dispute'
      )
  ) THEN
    RAISE EXCEPTION 'a blocking dispute was absent from the bound preview; preview and review again'
      USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER publication_changesets_current_approval_guard
  BEFORE UPDATE ON public.publication_changesets
  FOR EACH ROW EXECUTE FUNCTION public.require_current_publication_approval();

REVOKE ALL ON FUNCTION public.require_bound_publication_target()
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
REVOKE ALL ON FUNCTION public.apply_blocking_publication_review()
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
REVOKE ALL ON FUNCTION public.require_current_publication_approval()
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;

COMMENT ON FUNCTION public.require_bound_publication_target() IS
  'Prevents correction target IDs from crossing investigation, subject, predicate, or exact-retraction authority.';
COMMENT ON FUNCTION public.require_current_publication_approval() IS
  'Rechecks adverse reviews, correction binding, and blocking disputes at the final publication transition.';
