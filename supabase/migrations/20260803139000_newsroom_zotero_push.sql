-- Managed Zotero notes use deterministic official-format object keys, local
-- write authorization, and the same confirmed-plan/mapping/audit transaction.

CREATE OR REPLACE FUNCTION public.newsroom_zotero_managed_remote_id(p_local_object_id uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = extensions
AS $$
  WITH material AS (
    SELECT extensions.digest(convert_to(
      'poli-track-zotero-note-v1' || chr(10) || lower(p_local_object_id::text), 'UTF8'
    ), 'sha256') AS bytes
  )
  SELECT 'item:' || string_agg(
    substr('23456789ABCDEFGHIJKLMNPQRSTUVWXYZ', (get_byte(bytes, position) % 32) + 1, 1),
    '' ORDER BY position
  )
  FROM material, generate_series(0, 7) position;
$$;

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
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = v_plan.connector_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync plan connector is missing' USING ERRCODE = '23503';
  END IF;
  IF v_connector.connector_type = 'zotero' THEN
    IF NEW.remote_id !~ '^item:[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$'
       OR NEW.remote_revision IS NOT NULL
          AND NEW.remote_revision !~ '^zotero-local-v3:(0|[1-9][0-9]*):[0-9a-f]{64}$'
       OR v_plan.direction = 'pull' AND (
         NEW.action IN ('add', 'update') AND NEW.remote_revision IS NULL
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
         )
       )
       OR v_plan.direction = 'push' AND (
         NEW.action NOT IN ('add', 'update', 'unchanged', 'conflict')
         OR NEW.local_object_type <> 'note' OR NEW.local_object_id IS NULL
         OR NEW.remote_id <> public.newsroom_zotero_managed_remote_id(NEW.local_object_id)
         OR coalesce(NEW.detail->>'managed_destination', 'false') <> 'true'
         OR coalesce(NEW.detail->>'local_version', '') !~ '^[1-9][0-9]*$'
         OR NEW.action = 'add' AND NEW.remote_revision IS NOT NULL
         OR NEW.action = 'update' AND NEW.remote_revision IS NULL
       ) THEN
      RAISE EXCEPTION 'Zotero plan item escapes the selected or managed destination contract'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_apply_zotero_push_result(
  p_device_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_plan public.sync_plans%ROWTYPE;
  v_result_item jsonb;
  v_plan_item public.sync_plan_items%ROWTYPE;
  v_mapping public.connector_sync_mappings%ROWTYPE;
  v_note public.investigation_notes%ROWTYPE;
  v_revision text;
  v_status text;
  v_applied integer := 0;
  v_conflicts integer := 0;
BEGIN
  v_job := public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  IF v_job.job_type <> 'connector_sync' OR v_job.state <> 'running'
     OR p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
     OR p_result - 'items' <> '{}'::jsonb OR jsonb_typeof(p_result->'items') <> 'array'
     OR jsonb_array_length(p_result->'items') > 100 OR octet_length(p_result::text) > 1048576 THEN
    RAISE EXCEPTION 'invalid Zotero push result' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = (v_job.input->>'connector_id')::uuid FOR SHARE;
  SELECT * INTO v_plan FROM public.sync_plans
  WHERE id = (v_job.input->>'plan_id')::uuid FOR SHARE;
  IF NOT FOUND OR v_connector.connector_type <> 'zotero' OR v_plan.direction <> 'push'
     OR v_plan.connector_account_id <> v_connector.id
     OR v_plan.plan_hash <> v_job.input->>'plan_hash' OR v_plan.consumed_at IS NULL THEN
    RAISE EXCEPTION 'Zotero push plan no longer matches the job' USING ERRCODE = '40001';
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
       OR v_result_item - ARRAY[
         'remote_id', 'status', 'remote_revision', 'source_local_version'
       ]::text[] <> '{}'::jsonb
       OR coalesce(v_result_item->>'remote_id', '') !~ '^item:[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$'
       OR coalesce(v_result_item->>'status', '') NOT IN ('applied', 'unchanged', 'conflict')
       OR length(coalesce(v_result_item->>'remote_revision', '')) > 512 THEN
      RAISE EXCEPTION 'invalid Zotero push result item' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_plan_item FROM public.sync_plan_items
    WHERE sync_plan_id = v_plan.id AND remote_id = v_result_item->>'remote_id';
    IF NOT FOUND THEN RAISE EXCEPTION 'Zotero result contains an unplanned item' USING ERRCODE = '22023'; END IF;
    v_status := v_result_item->>'status';
    IF (v_plan_item.action = 'conflict' AND v_status <> 'conflict')
       OR (v_plan_item.action = 'unchanged' AND v_status <> 'unchanged')
       OR (v_plan_item.action IN ('add', 'update') AND v_status NOT IN ('applied', 'conflict')) THEN
      RAISE EXCEPTION 'Zotero result contradicts the confirmed push plan' USING ERRCODE = '40001';
    END IF;
    IF v_status = 'conflict' THEN v_conflicts := v_conflicts + 1; CONTINUE; END IF;
    IF v_status = 'unchanged' THEN CONTINUE; END IF;

    v_revision := nullif(v_result_item->>'remote_revision', '');
    IF v_revision !~ '^zotero-local-v3:(0|[1-9][0-9]*):[0-9a-f]{64}$'
       OR v_plan_item.local_object_type <> 'note' OR v_plan_item.local_object_id IS NULL
       OR v_plan_item.remote_id <> public.newsroom_zotero_managed_remote_id(v_plan_item.local_object_id)
       OR coalesce(v_plan_item.detail->>'managed_destination', 'false') <> 'true'
       OR coalesce(v_plan_item.detail->>'local_version', '') !~ '^[1-9][0-9]*$'
       OR coalesce(v_result_item->>'source_local_version', '') !~ '^[1-9][0-9]*$'
       OR (v_plan_item.detail->>'local_version')::bigint
          <> (v_result_item->>'source_local_version')::bigint THEN
      RAISE EXCEPTION 'Zotero push is not bound to the confirmed managed note version'
        USING ERRCODE = '40001';
    END IF;
    SELECT * INTO v_note FROM public.investigation_notes
    WHERE id = v_plan_item.local_object_id AND investigation_id = v_job.investigation_id FOR SHARE;
    IF NOT FOUND OR v_note.current_version <> (v_plan_item.detail->>'local_version')::bigint THEN
      RAISE EXCEPTION 'local note changed after Zotero preview' USING ERRCODE = '40001';
    END IF;
    SELECT * INTO v_mapping FROM public.connector_sync_mappings
    WHERE connector_account_id = v_connector.id AND remote_id = v_plan_item.remote_id FOR UPDATE;
    IF v_plan_item.action = 'add' AND FOUND THEN
      RAISE EXCEPTION 'Zotero managed add already has a mapping' USING ERRCODE = '40001';
    END IF;
    IF v_plan_item.action = 'update' AND (
      NOT FOUND OR NOT v_mapping.managed_destination
      OR v_mapping.local_object_type <> 'note'
      OR v_mapping.local_object_id IS DISTINCT FROM v_plan_item.local_object_id
      OR v_mapping.remote_revision IS DISTINCT FROM v_plan_item.remote_revision
    ) THEN
      RAISE EXCEPTION 'Zotero managed mapping changed after preview' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.connector_sync_mappings (
      connector_account_id, remote_id, local_object_type, local_object_id,
      remote_revision, local_version, managed_destination, tombstoned_at, updated_at
    ) VALUES (
      v_connector.id, v_plan_item.remote_id, 'note', v_plan_item.local_object_id,
      v_revision, v_note.current_version, true, NULL, now()
    ) ON CONFLICT (connector_account_id, remote_id) DO UPDATE SET
      remote_revision = EXCLUDED.remote_revision, local_version = EXCLUDED.local_version,
      managed_destination = true, tombstoned_at = NULL, updated_at = now();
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
    jsonb_build_object('plan_id', v_plan.id, 'direction', 'push', 'connector_type', 'zotero',
      'applied', v_applied, 'conflicts', v_conflicts, 'tombstones', 0)
  );
  RETURN jsonb_build_object('applied', v_applied, 'conflicts', v_conflicts, 'tombstones', 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_complete(
  p_device_id uuid, p_job_id uuid, p_lease_token text, p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_connector_type text;
  v_plan_direction text;
  v_summary jsonb;
BEGIN
  v_job := public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  IF v_job.job_type = 'connector_sync' THEN
    SELECT c.connector_type, p.direction INTO v_connector_type, v_plan_direction
    FROM public.connector_accounts c
    JOIN public.sync_plans p ON p.id = (v_job.input->>'plan_id')::uuid
    WHERE c.id = (v_job.input->>'connector_id')::uuid;
    IF v_connector_type = 'zotero' AND v_plan_direction = 'push' THEN
      v_summary := public.newsroom_companion_apply_zotero_push_result(
        p_device_id, p_job_id, p_lease_token, p_result
      );
    ELSIF v_connector_type = 'zotero' THEN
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

REVOKE ALL ON FUNCTION public.newsroom_zotero_managed_remote_id(uuid)
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_companion_apply_zotero_push_result(uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
