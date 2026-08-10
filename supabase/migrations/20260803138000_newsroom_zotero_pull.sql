-- Selected-collection Zotero Local API pulls through the existing companion,
-- immutable note-version, mapping, and audit paths.

CREATE OR REPLACE FUNCTION public.validate_connector_remote_selection()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.connector_type = 'zotero' AND (
    cardinality(NEW.selected_remote_ids) NOT BETWEEN 1 AND 32
    OR cardinality(NEW.selected_remote_ids) <> cardinality(ARRAY(
      SELECT DISTINCT value FROM unnest(NEW.selected_remote_ids) value
    ))
    OR EXISTS (
      SELECT 1 FROM unnest(NEW.selected_remote_ids) value
      WHERE value IS NULL OR value !~ '^collection:[A-Z0-9]{8}$'
    )
  ) THEN
    RAISE EXCEPTION 'Zotero requires one to thirty-two unique selected collections'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER connector_remote_selection_guard
  BEFORE INSERT OR UPDATE ON public.connector_accounts
  FOR EACH ROW EXECUTE FUNCTION public.validate_connector_remote_selection();

CREATE OR REPLACE FUNCTION public.require_sync_plan_item_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_plan public.sync_plans%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
BEGIN
  IF current_setting('newsroom.sync_plan_write', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'sync plan items are writable only by sync planning transactions'
      USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_plan FROM public.sync_plans WHERE id = NEW.sync_plan_id;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = v_plan.connector_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync plan connector is missing' USING ERRCODE = '23503';
  END IF;
  IF v_connector.connector_type = 'zotero' THEN
    IF v_plan.direction <> 'pull' THEN
      RAISE EXCEPTION 'Zotero managed push is not enabled until local write authorization is installed'
        USING ERRCODE = '0A000';
    END IF;
    IF NEW.remote_id !~ '^item:[A-Z0-9]{8}$'
       OR NEW.remote_revision IS NOT NULL
          AND NEW.remote_revision !~ '^zotero-local-v3:(0|[1-9][0-9]*):[0-9a-f]{64}$'
       OR NEW.action IN ('add', 'update') AND NEW.remote_revision IS NULL
       OR NEW.action <> 'tombstone' AND (
         jsonb_typeof(NEW.detail->'collection_ids') IS DISTINCT FROM 'array'
         OR jsonb_array_length(NEW.detail->'collection_ids') NOT BETWEEN 1 AND 32
         OR coalesce(NEW.detail->>'media_type', '') <> 'text/markdown'
         OR length(coalesce(NEW.detail->>'title', '')) NOT BETWEEN 1 AND 240
         OR NEW.detail->>'title' ~ '[[:cntrl:]]'
         OR EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(NEW.detail->'collection_ids') selected(value)
           WHERE selected.value <> ALL(v_connector.selected_remote_ids)
         )
       ) THEN
      RAISE EXCEPTION 'Zotero plan item escapes the selected collection contract'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_job_context(
  p_device_id uuid,
  p_job_id uuid,
  p_lease_token text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_plan public.sync_plans%ROWTYPE;
  v_items jsonb := '[]'::jsonb;
  v_slug text;
BEGIN
  v_job := public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = (v_job.input->>'connector_id')::uuid;
  SELECT slug INTO v_slug FROM public.investigations WHERE id = v_job.investigation_id;
  IF v_job.job_type = 'connector_sync' THEN
    SELECT * INTO v_plan FROM public.sync_plans WHERE id = (v_job.input->>'plan_id')::uuid;
    IF NOT FOUND OR v_plan.connector_account_id <> v_connector.id
       OR v_plan.plan_hash <> v_job.input->>'plan_hash' OR v_plan.consumed_at IS NULL THEN
      RAISE EXCEPTION 'sync plan no longer matches the job' USING ERRCODE = '40001';
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'action', spi.action, 'remote_id', spi.remote_id,
      'local_object_type', spi.local_object_type, 'local_object_id', spi.local_object_id,
      'remote_revision', spi.remote_revision, 'byte_size', spi.byte_size, 'detail', spi.detail,
      'content_markdown', CASE
        WHEN v_plan.direction = 'push' AND spi.local_object_type = 'note' THEN (
          SELECT nv.content_markdown FROM public.investigation_notes n
          JOIN public.investigation_note_versions nv
            ON nv.note_id = n.id AND nv.version = n.current_version
          WHERE n.id = spi.local_object_id AND n.investigation_id = v_job.investigation_id
        ) ELSE NULL END,
      'local_version', CASE
        WHEN spi.local_object_type = 'note' THEN (
          SELECT n.current_version FROM public.investigation_notes n
          WHERE n.id = spi.local_object_id AND n.investigation_id = v_job.investigation_id
        ) ELSE NULL END
    ) ORDER BY spi.remote_id), '[]'::jsonb) INTO v_items
    FROM public.sync_plan_items spi WHERE spi.sync_plan_id = v_plan.id;
  END IF;
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'job_type', v_job.job_type,
    'connector_id', v_connector.id, 'connector_type', v_connector.connector_type,
    'local_root_id', v_connector.local_root_id,
    'selected_remote_ids', to_jsonb(v_connector.selected_remote_ids),
    'investigation_id', v_job.investigation_id,
    'investigation_slug', v_slug,
    'direction', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.direction END,
    'plan_id', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.id END,
    'plan_hash', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.plan_hash END,
    'query', CASE WHEN v_job.job_type = 'connector_browse' THEN v_job.input->'input' ELSE NULL END,
    'items', v_items
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_apply_zotero_pull_result(
  p_device_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_plan public.sync_plans%ROWTYPE;
  v_result_item jsonb;
  v_plan_item public.sync_plan_items%ROWTYPE;
  v_mapping public.connector_sync_mappings%ROWTYPE;
  v_note public.investigation_notes%ROWTYPE;
  v_note_id uuid;
  v_note_version_id uuid;
  v_content text;
  v_revision text;
  v_status text;
  v_local_version bigint;
  v_applied integer := 0;
  v_conflicts integer := 0;
  v_tombstones integer := 0;
BEGIN
  v_job := public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  IF v_job.job_type <> 'connector_sync' OR v_job.state <> 'running'
     OR p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
     OR p_result - 'items' <> '{}'::jsonb OR jsonb_typeof(p_result->'items') <> 'array'
     OR jsonb_array_length(p_result->'items') > 100 OR octet_length(p_result::text) > 1048576 THEN
    RAISE EXCEPTION 'invalid Zotero sync result' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = (v_job.input->>'connector_id')::uuid FOR SHARE;
  SELECT * INTO v_plan FROM public.sync_plans
  WHERE id = (v_job.input->>'plan_id')::uuid FOR SHARE;
  IF NOT FOUND OR v_connector.connector_type <> 'zotero' OR v_plan.direction <> 'pull'
     OR v_plan.connector_account_id <> v_connector.id
     OR v_plan.plan_hash <> v_job.input->>'plan_hash' OR v_plan.consumed_at IS NULL THEN
    RAISE EXCEPTION 'Zotero sync plan no longer matches the job' USING ERRCODE = '40001';
  END IF;
  IF jsonb_array_length(p_result->'items') <> (
    SELECT count(*) FROM public.sync_plan_items WHERE sync_plan_id = v_plan.id
  ) OR (
    SELECT count(DISTINCT value->>'remote_id') <> count(*)
    FROM jsonb_array_elements(p_result->'items')
  ) THEN
    RAISE EXCEPTION 'Zotero result must match every planned item exactly once' USING ERRCODE = '22023';
  END IF;

  FOR v_result_item IN SELECT value FROM jsonb_array_elements(p_result->'items')
  LOOP
    IF jsonb_typeof(v_result_item) <> 'object'
       OR v_result_item - ARRAY['remote_id', 'status', 'remote_revision', 'content_markdown']::text[]
          <> '{}'::jsonb
       OR coalesce(v_result_item->>'remote_id', '') !~ '^item:[A-Z0-9]{8}$'
       OR coalesce(v_result_item->>'status', '') NOT IN ('applied', 'unchanged', 'conflict', 'tombstoned')
       OR length(coalesce(v_result_item->>'remote_revision', '')) > 512 THEN
      RAISE EXCEPTION 'invalid Zotero sync result item' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_plan_item FROM public.sync_plan_items
    WHERE sync_plan_id = v_plan.id AND remote_id = v_result_item->>'remote_id';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Zotero result contains an unplanned item' USING ERRCODE = '22023';
    END IF;
    v_status := v_result_item->>'status';
    IF (v_plan_item.action = 'conflict' AND v_status <> 'conflict')
       OR (v_plan_item.action = 'tombstone' AND v_status <> 'tombstoned')
       OR (v_plan_item.action = 'unchanged' AND v_status <> 'unchanged')
       OR (v_plan_item.action IN ('add', 'update') AND v_status NOT IN ('applied', 'conflict')) THEN
      RAISE EXCEPTION 'Zotero result contradicts the confirmed plan' USING ERRCODE = '40001';
    END IF;
    IF v_status = 'conflict' THEN
      v_conflicts := v_conflicts + 1;
      CONTINUE;
    ELSIF v_status = 'unchanged' THEN
      CONTINUE;
    ELSIF v_status = 'tombstoned' THEN
      UPDATE public.connector_sync_mappings SET tombstoned_at = now(), updated_at = now()
      WHERE connector_account_id = v_connector.id AND remote_id = v_plan_item.remote_id;
      v_tombstones := v_tombstones + 1;
      CONTINUE;
    END IF;

    v_revision := nullif(v_result_item->>'remote_revision', '');
    v_content := v_result_item->>'content_markdown';
    IF v_revision !~ '^zotero-local-v3:(0|[1-9][0-9]*):[0-9a-f]{64}$'
       OR v_revision IS DISTINCT FROM v_plan_item.remote_revision
       OR v_content IS NULL OR octet_length(v_content) NOT BETWEEN 1 AND 1048576 THEN
      RAISE EXCEPTION 'Zotero content or revision changed after preview' USING ERRCODE = '40001';
    END IF;
    SELECT * INTO v_mapping FROM public.connector_sync_mappings
    WHERE connector_account_id = v_connector.id AND remote_id = v_plan_item.remote_id FOR UPDATE;
    IF v_plan_item.action = 'add' THEN
      IF FOUND THEN RAISE EXCEPTION 'Zotero pull add already has a mapping' USING ERRCODE = '40001'; END IF;
      v_note_id := gen_random_uuid();
      INSERT INTO public.investigation_notes (
        id, investigation_id, title, current_version, created_by_editor_id
      ) VALUES (
        v_note_id, v_job.investigation_id, left(v_plan_item.detail->>'title', 240),
        1, v_job.owner_editor_id
      );
      INSERT INTO public.investigation_note_versions (
        note_id, version, content_markdown, content_sha256, created_by_editor_id
      ) VALUES (
        v_note_id, 1, v_content,
        encode(extensions.digest(convert_to(v_content, 'UTF8'), 'sha256'), 'hex'),
        v_job.owner_editor_id
      );
      v_local_version := 1;
    ELSE
      IF NOT FOUND OR v_mapping.local_object_type <> 'note'
         OR v_mapping.local_object_id IS DISTINCT FROM v_plan_item.local_object_id
         OR v_mapping.remote_revision IS DISTINCT FROM
            nullif(v_plan_item.detail->>'previous_remote_revision', '') THEN
        RAISE EXCEPTION 'Zotero pull mapping changed after preview' USING ERRCODE = '40001';
      END IF;
      SELECT * INTO v_note FROM public.investigation_notes
      WHERE id = v_mapping.local_object_id AND investigation_id = v_job.investigation_id FOR UPDATE;
      IF NOT FOUND OR v_note.current_version <> v_mapping.local_version THEN
        RAISE EXCEPTION 'local note changed after Zotero preview' USING ERRCODE = '40001';
      END IF;
      v_note_id := v_note.id;
      v_local_version := v_note.current_version + 1;
      SELECT id INTO v_note_version_id FROM public.investigation_note_versions
      WHERE note_id = v_note.id AND version = v_note.current_version;
      INSERT INTO public.investigation_note_versions (
        note_id, version, parent_version_id, content_markdown,
        content_sha256, created_by_editor_id
      ) VALUES (
        v_note.id, v_local_version, v_note_version_id, v_content,
        encode(extensions.digest(convert_to(v_content, 'UTF8'), 'sha256'), 'hex'),
        v_job.owner_editor_id
      );
      UPDATE public.investigation_notes SET
        title = left(v_plan_item.detail->>'title', 240),
        current_version = v_local_version, updated_at = now()
      WHERE id = v_note.id;
    END IF;
    INSERT INTO public.connector_sync_mappings (
      connector_account_id, remote_id, local_object_type, local_object_id,
      remote_revision, local_version, managed_destination, tombstoned_at, updated_at
    ) VALUES (
      v_connector.id, v_plan_item.remote_id, 'note', v_note_id,
      v_revision, v_local_version, false, NULL, now()
    ) ON CONFLICT (connector_account_id, remote_id) DO UPDATE SET
      remote_revision = EXCLUDED.remote_revision, local_version = EXCLUDED.local_version,
      tombstoned_at = NULL, updated_at = now();
    v_applied := v_applied + 1;
  END LOOP;

  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    cursor = jsonb_build_object(
      'last_sync_completed_at', now(), 'plan_id', v_plan.id,
      'zotero_server_partition', v_connector.local_root_id
    ),
    version = version + 1, updated_at = now()
  WHERE id = v_connector.id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'connector_sync_applied', v_job.owner_editor_id,
    'companion:' || p_device_id::text, NULL, 'job', p_job_id,
    jsonb_build_object('plan_id', v_plan.id, 'direction', 'pull', 'connector_type', 'zotero',
      'applied', v_applied, 'conflicts', v_conflicts, 'tombstones', v_tombstones)
  );
  RETURN jsonb_build_object(
    'applied', v_applied, 'conflicts', v_conflicts, 'tombstones', v_tombstones
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_complete(
  p_device_id uuid, p_job_id uuid, p_lease_token text, p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_connector_type text;
  v_summary jsonb;
BEGIN
  v_job := public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  IF v_job.job_type = 'connector_sync' THEN
    SELECT connector_type INTO v_connector_type FROM public.connector_accounts
    WHERE id = (v_job.input->>'connector_id')::uuid;
    IF v_connector_type = 'zotero' THEN
      v_summary := public.newsroom_companion_apply_zotero_pull_result(
        p_device_id, p_job_id, p_lease_token, p_result
      );
    ELSE
      v_summary := public.newsroom_companion_apply_sync_result(
        p_device_id, p_job_id, p_lease_token, p_result
      );
    END IF;
  END IF;
  PERFORM public.newsroom_companion_mark_transition(p_device_id);
  RETURN public.newsroom_worker_complete(
    p_job_id, 'device:' || p_device_id::text, p_lease_token,
    CASE WHEN v_summary IS NULL THEN p_result
      ELSE p_result || jsonb_build_object('summary', v_summary) END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.validate_connector_remote_selection() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.newsroom_companion_apply_zotero_pull_result(uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
