-- Close cross-layer gaps found in the first Zotero adversarial review.

CREATE OR REPLACE FUNCTION public.validate_connector_remote_selection()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_encryption_mode text;
BEGIN
  SELECT encryption_mode INTO v_encryption_mode
  FROM public.investigations WHERE id = NEW.investigation_id;
  IF v_encryption_mode = 'end_to_end' THEN
    RAISE EXCEPTION 'connector sync for E2EE investigations requires the encrypted local-sync phase'
      USING ERRCODE = '0A000';
  END IF;
  IF NEW.connector_type = 'zotero' THEN
    IF cardinality(NEW.selected_remote_ids) NOT BETWEEN 1 AND 32
       OR cardinality(NEW.selected_remote_ids) <> cardinality(ARRAY(
         SELECT DISTINCT value FROM unnest(NEW.selected_remote_ids) value
       ))
       OR EXISTS (
         SELECT 1 FROM unnest(NEW.selected_remote_ids) value
         WHERE value IS NULL
           OR value !~ '^collection:[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$'
       ) THEN
      RAISE EXCEPTION 'Zotero requires one to thirty-two unique selected collections'
        USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_zotero_plan_budget()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_connector_type text;
  v_direction text;
  v_item_count integer;
  v_total_bytes bigint;
BEGIN
  SELECT c.connector_type, p.direction INTO v_connector_type, v_direction
  FROM public.sync_plans p
  JOIN public.connector_accounts c ON c.id = p.connector_account_id
  WHERE p.id = NEW.sync_plan_id;
  IF v_connector_type <> 'zotero' THEN RETURN NEW; END IF;
  IF v_direction = 'pull' AND NEW.action <> 'tombstone' AND (
    SELECT count(*) <> count(DISTINCT value)
    FROM jsonb_array_elements_text(NEW.detail->'collection_ids') selected(value)
  ) THEN
    RAISE EXCEPTION 'Zotero plan collection attribution must be unique'
      USING ERRCODE = '22023';
  END IF;
  SELECT count(*), coalesce(sum(byte_size), 0)
  INTO v_item_count, v_total_bytes
  FROM public.sync_plan_items WHERE sync_plan_id = NEW.sync_plan_id;
  IF v_item_count > 100 OR v_total_bytes > 921600 THEN
    RAISE EXCEPTION 'Zotero sync plan exceeds the atomic companion result budget'
      USING ERRCODE = '54000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER zotero_plan_budget_guard
  AFTER INSERT ON public.sync_plan_items
  FOR EACH ROW EXECUTE FUNCTION public.validate_zotero_plan_budget();

REVOKE ALL ON FUNCTION public.validate_zotero_plan_budget() FROM PUBLIC;
