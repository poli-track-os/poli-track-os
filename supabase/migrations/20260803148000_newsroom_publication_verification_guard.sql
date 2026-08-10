-- Human review may contextualize sensitive or inferred assertions, but it must
-- never replace the evidence verification pipeline.

CREATE OR REPLACE FUNCTION public.require_verified_publication_evidence()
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
    FROM public.publication_change_items item
    JOIN public.investigation_evidence_versions evidence
      ON evidence.id = item.evidence_version_id
    WHERE item.changeset_id = NEW.id
      AND evidence.verification_state <> 'verified'
  ) THEN
    RAISE EXCEPTION 'all publication evidence must complete verification before publication'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER publication_changesets_verified_evidence_guard
  BEFORE UPDATE ON public.publication_changesets
  FOR EACH ROW EXECUTE FUNCTION public.require_verified_publication_evidence();

REVOKE ALL ON FUNCTION public.require_verified_publication_evidence()
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;

COMMENT ON FUNCTION public.require_verified_publication_evidence() IS
  'Prevents review decisions from overriding pending or rejected evidence verification.';
