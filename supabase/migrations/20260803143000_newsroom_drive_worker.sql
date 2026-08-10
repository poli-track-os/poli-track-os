-- Selected-file Drive execution reuses the capability-bound server worker,
-- confirmed sync plans, note versions, mappings, outbox, and audit chain.

-- The original preview hash included the connector version and cursor, but the
-- plan did not retain either value. Persist those snapshots so confirmation and
-- execution can prove that the preview still describes the same capability.
ALTER TABLE public.sync_plans
  ADD COLUMN connector_version bigint CHECK (connector_version IS NULL OR connector_version > 0),
  ADD COLUMN connector_cursor_sha256 text CHECK (
    connector_cursor_sha256 IS NULL OR connector_cursor_sha256 ~ '^[0-9a-f]{64}$'
  );

CREATE OR REPLACE FUNCTION public.protect_sync_plan()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  v_connector public.connector_accounts%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sync plans are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_setting('newsroom.sync_plan_write', true) IS DISTINCT FROM 'allowed' THEN
      RAISE EXCEPTION 'sync plans are writable only by sync planning transactions'
        USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_connector FROM public.connector_accounts
    WHERE id = NEW.connector_account_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'sync plan connector is missing' USING ERRCODE = '23503';
    END IF;
    NEW.connector_version := v_connector.version;
    NEW.connector_cursor_sha256 := encode(extensions.digest(
      convert_to(v_connector.cursor::text, 'UTF8'), 'sha256'
    ), 'hex');
    RETURN NEW;
  END IF;
  IF NEW.connector_account_id <> OLD.connector_account_id
     OR NEW.direction <> OLD.direction OR NEW.plan_hash <> OLD.plan_hash
     OR NEW.summary <> OLD.summary OR NEW.requested_permissions <> OLD.requested_permissions
     OR NEW.estimated_bytes <> OLD.estimated_bytes OR NEW.expires_at <> OLD.expires_at
     OR NEW.created_by_editor_id <> OLD.created_by_editor_id OR NEW.created_at <> OLD.created_at
     OR NEW.connector_version IS DISTINCT FROM OLD.connector_version
     OR NEW.connector_cursor_sha256 IS DISTINCT FROM OLD.connector_cursor_sha256
     OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
     OR current_setting('newsroom.sync_plan_consume', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'sync plans are immutable except for one guarded consumption' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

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
  IF v_encryption_mode = 'end_to_end'
     AND (TG_OP = 'INSERT' OR NEW.status <> 'revoked') THEN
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
  ELSIF NEW.connector_type = 'google_drive' AND NEW.status = 'active' THEN
    IF NEW.execution_mode <> 'server'
       OR cardinality(NEW.selected_remote_ids) NOT BETWEEN 1 AND 100
       OR cardinality(NEW.selected_remote_ids) <> cardinality(ARRAY(
         SELECT DISTINCT value FROM unnest(NEW.selected_remote_ids) value
       ))
       OR EXISTS (
         SELECT 1 FROM unnest(NEW.selected_remote_ids) value
         WHERE value IS NULL OR length(value) NOT BETWEEN 1 AND 256
           OR value !~ '^[A-Za-z0-9_-]+$'
       ) THEN
      RAISE EXCEPTION 'Drive requires one to one hundred unique Picker-selected files'
        USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_managed_remote_id(p_local_object_id uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = public
AS $$
  SELECT 'managed:' || lower(p_local_object_id::text)
$$;

CREATE OR REPLACE FUNCTION public.require_sync_plan_item_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_plan public.sync_plans%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_mapping public.connector_sync_mappings%ROWTYPE;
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
  IF EXISTS (
    SELECT 1 FROM public.sync_plan_items
    WHERE sync_plan_id = NEW.sync_plan_id AND remote_id = NEW.remote_id
  ) THEN
    RAISE EXCEPTION 'sync plan remote identifiers must be unique' USING ERRCODE = '23505';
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
    IF v_plan.direction = 'pull' THEN
      SELECT * INTO v_mapping FROM public.connector_sync_mappings
      WHERE connector_account_id = v_connector.id AND remote_id = NEW.remote_id;
      IF (NEW.action = 'add' AND FOUND)
         OR (NEW.action IN ('update', 'unchanged', 'tombstone') AND (
           NOT FOUND OR v_mapping.managed_destination
           OR v_mapping.local_object_type <> 'note'
           OR NEW.local_object_type <> 'note'
           OR NEW.local_object_id IS DISTINCT FROM v_mapping.local_object_id
           OR coalesce(NEW.detail->>'previous_remote_revision', '')
              IS DISTINCT FROM coalesce(v_mapping.remote_revision, '')
         )) THEN
        RAISE EXCEPTION 'Zotero pull mapping changed before preview creation'
          USING ERRCODE = '40001';
      END IF;
    END IF;
  ELSIF v_connector.connector_type = 'google_drive' THEN
    IF v_plan.direction = 'pull' THEN
      SELECT * INTO v_mapping FROM public.connector_sync_mappings
      WHERE connector_account_id = v_connector.id AND remote_id = NEW.remote_id;
      IF NEW.remote_id <> ALL(v_connector.selected_remote_ids)
         OR NEW.action NOT IN ('add', 'update', 'unchanged', 'conflict', 'tombstone')
         OR NEW.action <> 'tombstone' AND (
           NEW.remote_revision !~ '^drive-v3:[1-9][0-9]{0,19}$'
           OR coalesce(NEW.detail->>'import_mode', '') <> 'note'
           OR length(coalesce(NEW.detail->>'media_type', '')) NOT BETWEEN 3 AND 255
           OR length(coalesce(NEW.detail->>'title', '')) NOT BETWEEN 1 AND 240
           OR NEW.detail->>'title' ~ '[[:cntrl:]]'
         )
         OR NEW.action = 'add' AND (NEW.local_object_id IS NOT NULL OR NEW.local_object_type IS NOT NULL)
         OR NEW.action = 'add' AND FOUND
         OR NEW.action IN ('update', 'unchanged', 'tombstone') AND (
           NOT FOUND OR v_mapping.managed_destination
           OR v_mapping.local_object_type <> 'note'
           OR NEW.local_object_type <> 'note'
           OR NEW.local_object_id IS DISTINCT FROM v_mapping.local_object_id
           OR coalesce(NEW.detail->>'previous_remote_revision', '')
              IS DISTINCT FROM coalesce(v_mapping.remote_revision, '')
         )
      THEN
        RAISE EXCEPTION 'Drive pull plan escapes exact Picker selection or note import policy'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NEW.action NOT IN ('add', 'update', 'unchanged', 'conflict')
         OR NEW.local_object_type <> 'note' OR NEW.local_object_id IS NULL
         OR coalesce(NEW.detail->>'managed_destination', 'false') <> 'true'
         OR coalesce(NEW.detail->>'local_version', '') !~ '^[1-9][0-9]*$'
         OR NEW.action = 'add' AND (
           NEW.remote_id <> public.newsroom_drive_managed_remote_id(NEW.local_object_id)
           OR NEW.remote_revision IS NOT NULL
         )
         OR NEW.action <> 'add' AND NEW.remote_revision !~ '^drive-v3:[1-9][0-9]{0,19}$'
      THEN
        RAISE EXCEPTION 'Drive push plan escapes the managed note destination contract'
          USING ERRCODE = '42501';
      END IF;
      SELECT * INTO v_mapping FROM public.connector_sync_mappings
      WHERE connector_account_id = v_connector.id
        AND local_object_type = 'note' AND local_object_id = NEW.local_object_id;
      IF (NEW.action = 'add' AND FOUND)
         OR (NEW.action IN ('update', 'unchanged', 'conflict') AND (
           NOT FOUND OR NOT v_mapping.managed_destination
           OR v_mapping.remote_id <> NEW.remote_id
           OR v_mapping.remote_revision IS DISTINCT FROM NEW.remote_revision
         )) THEN
        RAISE EXCEPTION 'Drive managed mapping changed before preview creation'
          USING ERRCODE = '40001';
      END IF;
    END IF;
  ELSIF v_connector.connector_type = 'obsidian' AND v_plan.direction = 'pull' THEN
    SELECT * INTO v_mapping FROM public.connector_sync_mappings
    WHERE connector_account_id = v_connector.id AND remote_id = NEW.remote_id;
    IF (NEW.action = 'add' AND FOUND)
       OR (NEW.action IN ('update', 'unchanged', 'tombstone') AND (
         NOT FOUND OR v_mapping.managed_destination
         OR v_mapping.local_object_type <> 'note'
         OR NEW.local_object_type <> 'note'
         OR NEW.local_object_id IS DISTINCT FROM v_mapping.local_object_id
         OR coalesce(NEW.detail->>'previous_remote_revision', '')
            IS DISTINCT FROM coalesce(v_mapping.remote_revision, '')
       )) THEN
      RAISE EXCEPTION 'Obsidian pull mapping changed before preview creation'
        USING ERRCODE = '40001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_sync_run(
  p_subject text,
  p_oauth_client_id text,
  p_plan_id uuid,
  p_plan_hash text,
  p_confirmation boolean,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_plan public.sync_plans%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_cursor_sha256 text;
  v_job_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  IF length(coalesce(p_idempotency_key, '')) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid sync run request' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'plan_id', p_plan_id, 'plan_hash', p_plan_hash, 'confirmation', p_confirmation
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'sync_run'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_plan FROM public.sync_plans WHERE id = p_plan_id FOR UPDATE;
  IF NOT FOUND OR p_confirmation IS DISTINCT FROM true OR v_plan.plan_hash <> p_plan_hash
     OR v_plan.expires_at <= now() OR v_plan.consumed_at IS NOT NULL
     OR v_plan.created_by_editor_id <> v_editor_id
     OR v_plan.connector_version IS NULL OR v_plan.connector_cursor_sha256 IS NULL THEN
    RAISE EXCEPTION 'sync plan is absent, changed, expired, consumed, or unconfirmed' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = v_plan.connector_account_id FOR SHARE;
  IF NOT FOUND OR v_connector.status <> 'active' THEN
    RAISE EXCEPTION 'connector is not active' USING ERRCODE = '42501';
  END IF;
  v_cursor_sha256 := encode(extensions.digest(
    convert_to(v_connector.cursor::text, 'UTF8'), 'sha256'
  ), 'hex');
  IF v_connector.version <> v_plan.connector_version
     OR v_cursor_sha256 <> v_plan.connector_cursor_sha256 THEN
    RAISE EXCEPTION 'connector changed after sync preview' USING ERRCODE = '40001';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']
  );
  PERFORM set_config('newsroom.sync_plan_consume', 'allowed', true);
  UPDATE public.sync_plans SET consumed_at = now() WHERE id = p_plan_id;
  PERFORM set_config('newsroom.sync_plan_consume', '', true);
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (
    v_connector.investigation_id, v_editor_id, 'connector_sync',
    jsonb_build_object(
      'plan_id', p_plan_id, 'plan_hash', p_plan_hash,
      'connector_id', v_connector.id, 'connector_type', v_connector.connector_type,
      'connector_version', v_plan.connector_version,
      'connector_cursor_sha256', v_plan.connector_cursor_sha256,
      'execution_mode', v_connector.execution_mode, 'direction', v_plan.direction
    ), p_idempotency_key
  ) RETURNING id INTO v_job_id;
  v_response := jsonb_build_object(
    'job_id', v_job_id, 'state', 'created', 'plan_id', p_plan_id,
    'plan_hash', p_plan_hash, 'execution_mode', v_connector.execution_mode
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'sync_run', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job_id, 'connector.sync_requested', v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'sync_run_confirmed', v_editor_id,
    p_oauth_client_id, p_request_id, 'sync_plan', p_plan_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_lease(
  p_worker_identity text,
  p_job_types text[],
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_supported constant text[] := ARRAY[
    'evidence_verify', 'diagram_export', 'connector_browse', 'connector_sync',
    'connector_watch_renew', 'evidence_compare', 'entity_resolve_candidates',
    'case_graph_trace', 'case_timeline_build', 'contradictions_find', 'dossier_build'
  ];
  v_terminal public.newsroom_jobs%ROWTYPE;
  v_candidate public.newsroom_jobs%ROWTYPE;
  v_job public.newsroom_jobs%ROWTYPE;
  v_token text;
BEGIN
  IF coalesce(p_worker_identity, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{2,119}$'
     OR p_job_types IS NULL
     OR cardinality(coalesce(p_job_types, '{}')) NOT BETWEEN 1 AND 10
     OR NOT coalesce(p_job_types, '{}') <@ v_supported
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 300 THEN
    RAISE EXCEPTION 'invalid worker lease request' USING ERRCODE = '22023';
  END IF;

  FOR v_terminal IN
    SELECT * FROM public.newsroom_jobs
    WHERE job_type = ANY(p_job_types)
      AND coalesce(input->>'execution_mode', 'server') = 'server'
      AND (
        (state = 'created' AND cancel_requested_at IS NOT NULL)
        OR (state IN ('leased', 'running') AND lease_expires_at <= now() AND attempts >= max_attempts)
      )
    ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 20
  LOOP
    IF v_terminal.cancel_requested_at IS NOT NULL THEN
      UPDATE public.newsroom_jobs SET
        state = 'cancelled', result = jsonb_build_object('reason', 'cancel_requested'),
        lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL, updated_at = now()
      WHERE id = v_terminal.id;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_terminal.id, 'job.cancelled', jsonb_build_object(
        'job_id', v_terminal.id, 'job_type', v_terminal.job_type,
        'worker_identity', p_worker_identity, 'reason', 'cancel_requested'
      ));
      PERFORM public.newsroom_append_audit(
        v_terminal.investigation_id, 'job_cancelled', v_terminal.owner_editor_id,
        'worker:' || p_worker_identity, NULL, 'job', v_terminal.id,
        jsonb_build_object('job_type', v_terminal.job_type, 'reason', 'cancel_requested')
      );
    ELSE
      UPDATE public.newsroom_jobs SET
        state = 'failed',
        result = jsonb_build_object('error', jsonb_build_object(
          'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'message', 'The job exhausted its bounded worker attempts.'
        )),
        last_error = jsonb_build_object(
          'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'message', 'The job exhausted its bounded worker attempts.'
        ),
        lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL, updated_at = now()
      WHERE id = v_terminal.id;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_terminal.id, 'job.failed', jsonb_build_object(
        'job_id', v_terminal.id, 'job_type', v_terminal.job_type,
        'worker_identity', p_worker_identity, 'code', 'MAX_ATTEMPTS_EXHAUSTED'
      ));
      PERFORM public.newsroom_append_audit(
        v_terminal.investigation_id, 'job_failed', v_terminal.owner_editor_id,
        'worker:' || p_worker_identity, NULL, 'job', v_terminal.id,
        jsonb_build_object('job_type', v_terminal.job_type, 'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'attempts', v_terminal.attempts)
      );
    END IF;
  END LOOP;

  FOR v_candidate IN
    SELECT candidate.* FROM public.newsroom_jobs AS candidate
    WHERE candidate.job_type = ANY(p_job_types)
      AND coalesce(candidate.input->>'execution_mode', 'server') = 'server'
      AND candidate.attempts < candidate.max_attempts
      AND candidate.cancel_requested_at IS NULL AND candidate.available_at <= now()
      AND (candidate.state = 'created'
        OR (candidate.state IN ('leased', 'running') AND candidate.lease_expires_at <= now()))
    ORDER BY candidate.available_at, candidate.created_at, candidate.id
    FOR UPDATE OF candidate SKIP LOCKED LIMIT 20
  LOOP
    IF v_candidate.job_type IN ('connector_browse', 'connector_sync')
       AND nullif(v_candidate.input->>'connector_id', '') IS NOT NULL THEN
      IF NOT pg_try_advisory_xact_lock(hashtextextended(
        'newsroom-drive-connector:' || (v_candidate.input->>'connector_id'), 0
      )) THEN
        CONTINUE;
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.newsroom_jobs AS active
        WHERE active.id <> v_candidate.id
          AND active.job_type IN ('connector_browse', 'connector_sync')
          AND active.input->>'connector_id' = v_candidate.input->>'connector_id'
          AND active.state IN ('leased', 'running')
          AND active.lease_expires_at > now()
      ) THEN
        CONTINUE;
      END IF;
    END IF;
    v_job := v_candidate;
    EXIT;
  END LOOP;
  IF v_job.id IS NULL THEN RETURN NULL; END IF;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  UPDATE public.newsroom_jobs SET
    state = 'leased', lease_owner = p_worker_identity,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    lease_token_sha256 = public.newsroom_worker_token_hash(v_token),
    attempts = attempts + 1,
    progress = jsonb_build_object('stage', 'leased', 'attempt', attempts + 1), updated_at = now()
  WHERE id = v_job.id RETURNING * INTO v_job;
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_leased', v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'job', v_job.id,
    jsonb_build_object('job_type', v_job.job_type, 'attempt', v_job.attempts,
      'lease_expires_at', v_job.lease_expires_at)
  );
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'investigation_id', v_job.investigation_id,
    'job_type', v_job.job_type, 'input', v_job.input,
    'attempt', v_job.attempts, 'max_attempts', v_job.max_attempts,
    'lease_token', v_token, 'lease_expires_at', v_job.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_drive_context(
  p_job_id uuid,
  p_worker_identity text,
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
  v_cursor_sha256 text;
  v_slug text;
  v_items jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND job_type IN ('connector_browse', 'connector_sync')
    AND state IN ('leased', 'running') AND lease_owner = p_worker_identity
    AND lease_expires_at > now()
    AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token);
  IF NOT FOUND THEN RAISE EXCEPTION 'Drive job capability is unavailable' USING ERRCODE = '42501'; END IF;
  SELECT c.* INTO v_connector FROM public.connector_accounts c
  JOIN public.investigations i ON i.id = c.investigation_id
  WHERE c.id = (v_job.input->>'connector_id')::uuid
    AND c.connector_type = 'google_drive' AND c.execution_mode = 'server'
    AND c.status = 'active' AND c.investigation_id = v_job.investigation_id
    AND i.encryption_mode = 'server_searchable';
  IF NOT FOUND OR v_connector.secret_reference IS NULL
     OR cardinality(v_connector.selected_remote_ids) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'active selected-file Drive connector is unavailable' USING ERRCODE = '42501';
  END IF;
  IF v_job.job_type = 'connector_browse' AND v_job.input->>'watch_poll' = 'true' AND (
    coalesce((v_connector.watch_config->>'enabled')::boolean, false) <> true
    OR coalesce(v_job.input->>'connector_version', '') !~ '^[1-9][0-9]*$'
    OR (v_job.input->>'connector_version')::bigint <> v_connector.version
  ) THEN
    RAISE EXCEPTION 'Drive watch poll configuration changed before execution' USING ERRCODE = '40001';
  END IF;
  SELECT slug INTO v_slug FROM public.investigations WHERE id = v_job.investigation_id;
  IF v_job.job_type = 'connector_sync' THEN
    SELECT * INTO v_plan FROM public.sync_plans
    WHERE id = (v_job.input->>'plan_id')::uuid
      AND connector_account_id = v_connector.id
      AND plan_hash = v_job.input->>'plan_hash' AND consumed_at IS NOT NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Drive sync plan no longer matches the job' USING ERRCODE = '40001'; END IF;
    v_cursor_sha256 := encode(extensions.digest(
      convert_to(v_connector.cursor::text, 'UTF8'), 'sha256'
    ), 'hex');
    IF v_plan.connector_version IS NULL OR v_plan.connector_cursor_sha256 IS NULL
       OR v_plan.connector_version <> v_connector.version
       OR v_plan.connector_cursor_sha256 <> v_cursor_sha256
       OR v_job.input->>'connector_version' <> v_plan.connector_version::text
       OR v_job.input->>'connector_cursor_sha256' <> v_plan.connector_cursor_sha256 THEN
      RAISE EXCEPTION 'Drive connector changed after confirmed preview' USING ERRCODE = '40001';
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'action', pi.action, 'remote_id', pi.remote_id,
      'local_object_type', pi.local_object_type, 'local_object_id', pi.local_object_id,
      'remote_revision', pi.remote_revision, 'byte_size', pi.byte_size, 'detail', pi.detail,
      'content_markdown', nv.content_markdown, 'current_local_version', n.current_version,
      'local_title', n.title
    ) ORDER BY pi.id), '[]'::jsonb) INTO v_items
    FROM public.sync_plan_items pi
    LEFT JOIN public.investigation_notes n
      ON pi.local_object_type = 'note' AND n.id = pi.local_object_id
      AND n.investigation_id = v_job.investigation_id
    LEFT JOIN public.investigation_note_versions nv
      ON nv.note_id = n.id AND nv.version = n.current_version
    WHERE pi.sync_plan_id = v_plan.id;
  END IF;
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'investigation_id', v_job.investigation_id,
    'investigation_slug', v_slug, 'job_type', v_job.job_type,
    'connector_id', v_connector.id, 'connector_version', v_connector.version,
    'secret_reference', v_connector.secret_reference,
    'selected_remote_ids', to_jsonb(v_connector.selected_remote_ids),
    'query', CASE WHEN v_job.job_type = 'connector_browse' THEN v_job.input->'query' END,
    'direction', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.direction END,
    'plan_id', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.id END,
    'plan_hash', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.plan_hash END,
    'items', v_items
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_drive_apply_sync_result(
  p_job_id uuid,
  p_worker_identity text,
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
  v_local_version bigint;
  v_revision text;
  v_provider_file_id text;
  v_status text;
  v_content text;
  v_cursor_sha256 text;
  v_applied integer := 0;
  v_conflicts integer := 0;
  v_tombstones integer := 0;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND job_type = 'connector_sync' AND state = 'running'
    AND lease_owner = p_worker_identity AND lease_expires_at > now()
    AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token);
  IF NOT FOUND OR p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
     OR p_result - 'items' <> '{}'::jsonb OR jsonb_typeof(p_result->'items') <> 'array'
     OR jsonb_array_length(p_result->'items') > 100 OR octet_length(p_result::text) > 1048576 THEN
    RAISE EXCEPTION 'invalid Drive sync result' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = (v_job.input->>'connector_id')::uuid FOR SHARE;
  SELECT * INTO v_plan FROM public.sync_plans
  WHERE id = (v_job.input->>'plan_id')::uuid FOR SHARE;
  IF v_connector.id IS NULL OR v_plan.id IS NULL
     OR v_connector.connector_type <> 'google_drive'
     OR v_connector.execution_mode <> 'server' OR v_connector.status <> 'active'
     OR v_plan.connector_account_id <> v_connector.id
     OR v_plan.plan_hash <> v_job.input->>'plan_hash' OR v_plan.consumed_at IS NULL THEN
    RAISE EXCEPTION 'Drive sync plan no longer matches the job' USING ERRCODE = '40001';
  END IF;
  v_cursor_sha256 := encode(extensions.digest(
    convert_to(v_connector.cursor::text, 'UTF8'), 'sha256'
  ), 'hex');
  IF v_plan.connector_version IS NULL OR v_plan.connector_cursor_sha256 IS NULL
     OR v_plan.connector_version <> v_connector.version
     OR v_plan.connector_cursor_sha256 <> v_cursor_sha256
     OR v_job.input->>'connector_version' <> v_plan.connector_version::text
     OR v_job.input->>'connector_cursor_sha256' <> v_plan.connector_cursor_sha256 THEN
    RAISE EXCEPTION 'Drive connector changed after confirmed preview' USING ERRCODE = '40001';
  END IF;
  IF jsonb_array_length(p_result->'items') <> (
    SELECT count(*) FROM public.sync_plan_items WHERE sync_plan_id = v_plan.id
  ) OR (
    SELECT count(DISTINCT value->>'remote_id') <> count(*)
    FROM jsonb_array_elements(p_result->'items')
  ) THEN
    RAISE EXCEPTION 'Drive result must match every planned item exactly once' USING ERRCODE = '22023';
  END IF;

  FOR v_result_item IN SELECT value FROM jsonb_array_elements(p_result->'items')
  LOOP
    IF jsonb_typeof(v_result_item) <> 'object'
       OR (CASE WHEN jsonb_typeof(v_result_item) = 'object'
          THEN (SELECT count(*) FROM jsonb_object_keys(v_result_item)) ELSE 0 END) <> 6
       OR v_result_item - ARRAY[
         'remote_id', 'provider_file_id', 'status', 'remote_revision',
         'content_markdown', 'source_local_version'
       ]::text[] <> '{}'::jsonb
       OR length(coalesce(v_result_item->>'remote_id', '')) NOT BETWEEN 1 AND 1024
       OR coalesce(v_result_item->>'status', '') NOT IN ('applied', 'unchanged', 'conflict', 'tombstoned')
       OR length(coalesce(v_result_item->>'remote_revision', '')) > 512 THEN
      RAISE EXCEPTION 'invalid Drive sync result item' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_plan_item FROM public.sync_plan_items
    WHERE sync_plan_id = v_plan.id AND remote_id = v_result_item->>'remote_id';
    IF NOT FOUND THEN RAISE EXCEPTION 'Drive result contains an unplanned item' USING ERRCODE = '22023'; END IF;
    v_status := v_result_item->>'status';
    IF (v_plan_item.action = 'conflict' AND v_status <> 'conflict')
       OR (v_plan_item.action = 'tombstone' AND v_status <> 'tombstoned')
       OR (v_plan_item.action = 'unchanged' AND v_status <> 'unchanged')
       OR (v_plan_item.action IN ('add', 'update') AND v_status NOT IN ('applied', 'conflict')) THEN
      RAISE EXCEPTION 'Drive result contradicts the confirmed plan' USING ERRCODE = '40001';
    END IF;
    IF v_status = 'conflict' THEN
      IF v_result_item->>'content_markdown' IS NOT NULL THEN
        RAISE EXCEPTION 'Drive conflict result cannot carry transferred content' USING ERRCODE = '22023';
      END IF;
      v_conflicts := v_conflicts + 1;
      CONTINUE;
    END IF;
    IF v_status = 'unchanged' THEN
      IF v_result_item->>'remote_revision' IS DISTINCT FROM v_plan_item.remote_revision
         OR v_result_item->>'provider_file_id' IS DISTINCT FROM v_plan_item.remote_id
         OR v_result_item->>'content_markdown' IS NOT NULL THEN
        RAISE EXCEPTION 'unchanged Drive result differs from the confirmed preview' USING ERRCODE = '40001';
      END IF;
      IF v_plan.direction = 'pull' THEN
        IF v_result_item->>'source_local_version' IS NOT NULL THEN
          RAISE EXCEPTION 'Drive pull cannot report a local push version' USING ERRCODE = '22023';
        END IF;
        SELECT * INTO v_mapping FROM public.connector_sync_mappings
        WHERE connector_account_id = v_connector.id AND remote_id = v_plan_item.remote_id FOR SHARE;
        IF NOT FOUND OR v_mapping.managed_destination
           OR v_mapping.local_object_type <> 'note'
           OR v_mapping.local_object_id IS DISTINCT FROM v_plan_item.local_object_id
           OR coalesce(v_mapping.remote_revision, '') IS DISTINCT FROM
              coalesce(v_plan_item.detail->>'previous_remote_revision', '') THEN
          RAISE EXCEPTION 'Drive pull mapping changed after preview' USING ERRCODE = '40001';
        END IF;
        SELECT * INTO v_note FROM public.investigation_notes
        WHERE id = v_mapping.local_object_id AND investigation_id = v_job.investigation_id FOR SHARE;
        IF NOT FOUND OR v_note.current_version <> v_mapping.local_version THEN
          RAISE EXCEPTION 'local note changed after Drive preview' USING ERRCODE = '40001';
        END IF;
      ELSE
        IF coalesce(v_result_item->>'source_local_version', '') !~ '^[1-9][0-9]*$'
           OR coalesce(v_plan_item.detail->>'local_version', '') !~ '^[1-9][0-9]*$'
           OR (v_result_item->>'source_local_version')::bigint <>
              (v_plan_item.detail->>'local_version')::bigint THEN
          RAISE EXCEPTION 'unchanged Drive push is not bound to the confirmed local version'
            USING ERRCODE = '40001';
        END IF;
        SELECT * INTO v_mapping FROM public.connector_sync_mappings
        WHERE connector_account_id = v_connector.id
          AND local_object_type = 'note' AND local_object_id = v_plan_item.local_object_id FOR SHARE;
        IF NOT FOUND OR NOT v_mapping.managed_destination
           OR v_mapping.remote_id <> v_plan_item.remote_id
           OR v_mapping.remote_revision IS DISTINCT FROM v_plan_item.remote_revision
           OR v_mapping.local_version <> (v_plan_item.detail->>'local_version')::bigint THEN
          RAISE EXCEPTION 'Drive managed mapping changed after preview' USING ERRCODE = '40001';
        END IF;
        SELECT * INTO v_note FROM public.investigation_notes
        WHERE id = v_mapping.local_object_id AND investigation_id = v_job.investigation_id FOR SHARE;
        IF NOT FOUND OR v_note.current_version <> v_mapping.local_version THEN
          RAISE EXCEPTION 'local note changed after Drive preview' USING ERRCODE = '40001';
        END IF;
      END IF;
      CONTINUE;
    END IF;
    IF v_status = 'tombstoned' THEN
      IF v_plan.direction <> 'pull' OR v_result_item->>'provider_file_id' IS NOT NULL
         OR v_result_item->>'remote_revision' IS NOT NULL
         OR v_result_item->>'content_markdown' IS NOT NULL
         OR v_result_item->>'source_local_version' IS NOT NULL THEN
        RAISE EXCEPTION 'invalid Drive tombstone result' USING ERRCODE = '22023';
      END IF;
      SELECT * INTO v_mapping FROM public.connector_sync_mappings
      WHERE connector_account_id = v_connector.id AND remote_id = v_plan_item.remote_id FOR UPDATE;
      IF NOT FOUND OR v_mapping.managed_destination
         OR v_mapping.local_object_type <> 'note'
         OR v_mapping.local_object_id IS DISTINCT FROM v_plan_item.local_object_id
         OR coalesce(v_mapping.remote_revision, '') IS DISTINCT FROM
            coalesce(v_plan_item.detail->>'previous_remote_revision', '') THEN
        RAISE EXCEPTION 'Drive tombstone mapping changed after preview' USING ERRCODE = '40001';
      END IF;
      UPDATE public.connector_sync_mappings SET tombstoned_at = now(), updated_at = now()
      WHERE id = v_mapping.id;
      v_tombstones := v_tombstones + 1;
      CONTINUE;
    END IF;
    v_revision := nullif(v_result_item->>'remote_revision', '');
    IF v_revision !~ '^drive-v3:[1-9][0-9]{0,19}$'
       OR v_plan.direction = 'pull' AND v_revision IS DISTINCT FROM v_plan_item.remote_revision THEN
      RAISE EXCEPTION 'applied Drive result requires a provider version' USING ERRCODE = '22023';
    END IF;

    IF v_plan.direction = 'pull' THEN
      IF v_plan_item.remote_id <> ALL(v_connector.selected_remote_ids)
         OR coalesce(v_plan_item.detail->>'import_mode', '') <> 'note'
         OR v_result_item->>'provider_file_id' <> v_plan_item.remote_id
         OR v_result_item->>'source_local_version' IS NOT NULL THEN
        RAISE EXCEPTION 'Drive pull escaped selected note import' USING ERRCODE = '42501';
      END IF;
      v_content := v_result_item->>'content_markdown';
      IF v_content IS NULL OR octet_length(v_content) > 900000 THEN
        RAISE EXCEPTION 'pulled Drive note is absent or oversized' USING ERRCODE = '22023';
      END IF;
      SELECT * INTO v_mapping FROM public.connector_sync_mappings
      WHERE connector_account_id = v_connector.id AND remote_id = v_plan_item.remote_id FOR UPDATE;
      IF v_plan_item.action = 'add' THEN
        IF FOUND THEN RAISE EXCEPTION 'Drive pull add already has a mapping' USING ERRCODE = '40001'; END IF;
        v_note_id := gen_random_uuid();
        INSERT INTO public.investigation_notes (
          id, investigation_id, title, current_version, created_by_editor_id
        ) VALUES (
          v_note_id, v_job.investigation_id, v_plan_item.detail->>'title', 1, v_job.owner_editor_id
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
           OR coalesce(v_mapping.remote_revision, '') IS DISTINCT FROM
              coalesce(v_plan_item.detail->>'previous_remote_revision', '') THEN
          RAISE EXCEPTION 'Drive pull mapping changed after preview' USING ERRCODE = '40001';
        END IF;
        SELECT * INTO v_note FROM public.investigation_notes
        WHERE id = v_mapping.local_object_id AND investigation_id = v_job.investigation_id FOR UPDATE;
        IF NOT FOUND OR v_note.current_version <> v_mapping.local_version THEN
          RAISE EXCEPTION 'local note changed after Drive preview' USING ERRCODE = '40001';
        END IF;
        v_note_id := v_note.id;
        v_local_version := v_note.current_version + 1;
        SELECT id INTO v_note_version_id FROM public.investigation_note_versions
        WHERE note_id = v_note.id AND version = v_note.current_version;
        INSERT INTO public.investigation_note_versions (
          note_id, version, parent_version_id, content_markdown, content_sha256, created_by_editor_id
        ) VALUES (
          v_note.id, v_local_version, v_note_version_id, v_content,
          encode(extensions.digest(convert_to(v_content, 'UTF8'), 'sha256'), 'hex'),
          v_job.owner_editor_id
        );
        UPDATE public.investigation_notes SET current_version = v_local_version, updated_at = now()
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
    ELSE
      v_provider_file_id := v_result_item->>'provider_file_id';
      IF coalesce(v_provider_file_id, '') !~ '^[A-Za-z0-9_-]+$'
         OR length(v_provider_file_id) NOT BETWEEN 1 AND 256
         OR (v_plan_item.action <> 'add' AND v_provider_file_id <> v_plan_item.remote_id)
         OR v_result_item->>'content_markdown' IS NOT NULL
         OR v_plan_item.local_object_type <> 'note' OR v_plan_item.local_object_id IS NULL
         OR coalesce(v_plan_item.detail->>'managed_destination', 'false') <> 'true'
         OR coalesce(v_plan_item.detail->>'local_version', '') !~ '^[1-9][0-9]*$'
         OR coalesce(v_result_item->>'source_local_version', '') !~ '^[1-9][0-9]*$'
         OR (v_plan_item.detail->>'local_version')::bigint
            <> (v_result_item->>'source_local_version')::bigint THEN
        RAISE EXCEPTION 'Drive push is not bound to the confirmed managed note version'
          USING ERRCODE = '40001';
      END IF;
      SELECT * INTO v_note FROM public.investigation_notes
      WHERE id = v_plan_item.local_object_id AND investigation_id = v_job.investigation_id FOR SHARE;
      IF NOT FOUND OR v_note.current_version <> (v_plan_item.detail->>'local_version')::bigint THEN
        RAISE EXCEPTION 'local note changed after Drive preview' USING ERRCODE = '40001';
      END IF;
      SELECT * INTO v_mapping FROM public.connector_sync_mappings
      WHERE connector_account_id = v_connector.id
        AND local_object_type = 'note' AND local_object_id = v_plan_item.local_object_id FOR UPDATE;
      IF v_plan_item.action = 'add' AND FOUND THEN
        RAISE EXCEPTION 'Drive managed add already has a mapping' USING ERRCODE = '40001';
      END IF;
      IF v_plan_item.action = 'update' AND (
        NOT FOUND OR NOT v_mapping.managed_destination
        OR v_mapping.remote_id <> v_provider_file_id
        OR v_mapping.remote_revision IS DISTINCT FROM v_plan_item.remote_revision
      ) THEN
        RAISE EXCEPTION 'Drive managed mapping changed after preview' USING ERRCODE = '40001';
      END IF;
      INSERT INTO public.connector_sync_mappings (
        connector_account_id, remote_id, local_object_type, local_object_id,
        remote_revision, local_version, managed_destination, tombstoned_at, updated_at
      ) VALUES (
        v_connector.id, v_provider_file_id, 'note', v_plan_item.local_object_id,
        v_revision, v_note.current_version, true, NULL, now()
      ) ON CONFLICT (connector_account_id, remote_id) DO UPDATE SET
        remote_revision = EXCLUDED.remote_revision, local_version = EXCLUDED.local_version,
        managed_destination = true, tombstoned_at = NULL, updated_at = now();
    END IF;
    v_applied := v_applied + 1;
  END LOOP;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    cursor = cursor || jsonb_build_object('last_sync_completed_at', now(), 'plan_id', v_plan.id),
    version = version + 1, updated_at = now()
  WHERE id = v_connector.id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'connector_sync_applied', v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'job', p_job_id,
    jsonb_build_object('plan_id', v_plan.id, 'direction', v_plan.direction,
      'connector_type', 'google_drive', 'applied', v_applied,
      'conflicts', v_conflicts, 'tombstones', v_tombstones)
  );
  RETURN jsonb_build_object('applied', v_applied, 'conflicts', v_conflicts, 'tombstones', v_tombstones);
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_drive_complete(
  p_job_id uuid,
  p_worker_identity text,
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
  v_item jsonb;
  v_summary jsonb;
  v_completion_result jsonb;
  v_poll_job_id uuid;
  v_poll_interval integer;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id;
  IF NOT FOUND OR v_job.job_type NOT IN ('connector_browse', 'connector_sync') THEN
    RAISE EXCEPTION 'Drive completion is unavailable' USING ERRCODE = '42501';
  END IF;
  IF v_job.job_type = 'connector_sync' THEN
    v_summary := public.newsroom_worker_drive_apply_sync_result(
      p_job_id, p_worker_identity, p_lease_token, p_result
    );
    SELECT jsonb_build_object(
      'items', coalesce(jsonb_agg(value - 'content_markdown'), '[]'::jsonb),
      'summary', v_summary
    ) INTO v_completion_result
    FROM jsonb_array_elements(p_result->'items');
  ELSE
    SELECT * INTO v_connector FROM public.connector_accounts
    WHERE id = (v_job.input->>'connector_id')::uuid
      AND connector_type = 'google_drive' AND execution_mode = 'server'
      AND status = 'active' AND investigation_id = v_job.investigation_id
    FOR SHARE;
    SELECT * INTO v_job FROM public.newsroom_jobs
    WHERE id = p_job_id AND job_type = 'connector_browse'
      AND state = 'running' AND lease_owner = p_worker_identity
      AND lease_expires_at > now() AND cancel_requested_at IS NULL
      AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token)
      AND input->>'connector_id' = v_connector.id::text
    FOR UPDATE;
    IF NOT FOUND OR p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
       OR p_result - ARRAY['connector_type', 'items', 'selected_count']::text[] <> '{}'::jsonb
       OR p_result->>'connector_type' <> 'google_drive'
       OR jsonb_typeof(p_result->'items') <> 'array'
       OR jsonb_array_length(p_result->'items') NOT BETWEEN 1 AND 100
       OR coalesce(p_result->>'selected_count', '') !~ '^[1-9][0-9]{0,2}$'
       OR (p_result->>'selected_count')::integer <> jsonb_array_length(p_result->'items')
       OR (p_result->>'selected_count')::integer <> cardinality(v_connector.selected_remote_ids)
       OR octet_length(p_result::text) > 1048576
       OR (
         SELECT count(DISTINCT value->>'id') <> count(*)
         FROM jsonb_array_elements(p_result->'items')
       ) THEN
      RAISE EXCEPTION 'invalid Drive browse result' USING ERRCODE = '22023';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_result->'items')
    LOOP
      IF jsonb_typeof(v_item) <> 'object'
         OR (CASE WHEN jsonb_typeof(v_item) = 'object'
            THEN (SELECT count(*) FROM jsonb_object_keys(v_item)) ELSE 0 END) <> 9
         OR v_item - ARRAY[
           'id', 'name', 'mime_type', 'version', 'modified_time', 'size_bytes', 'web_view_link',
           'trashed', 'can_download'
         ]::text[] <> '{}'::jsonb
         OR coalesce(v_item->>'id', '') <> ALL(v_connector.selected_remote_ids)
         OR length(coalesce(v_item->>'name', '')) NOT BETWEEN 1 AND 768
         OR v_item->>'name' ~ '[[:cntrl:]]'
         OR length(coalesce(v_item->>'mime_type', '')) NOT BETWEEN 3 AND 255
         OR coalesce(v_item->>'version', '') !~ '^[1-9][0-9]{0,19}$'
         OR coalesce(v_item->>'modified_time', '') !~
           '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$'
         OR (v_item->'size_bytes' <> 'null'::jsonb AND (
           jsonb_typeof(v_item->'size_bytes') <> 'number'
           OR (v_item->>'size_bytes')::numeric NOT BETWEEN 0 AND 1073741824
         ))
         OR (v_item->'web_view_link' <> 'null'::jsonb AND (
           length(v_item->>'web_view_link') NOT BETWEEN 1 AND 2048
           OR v_item->>'web_view_link' !~ '^https://(drive|docs|sheets|slides)\.google\.com/'
         ))
         OR jsonb_typeof(v_item->'trashed') <> 'boolean'
         OR jsonb_typeof(v_item->'can_download') <> 'boolean' THEN
        RAISE EXCEPTION 'Drive browse item escaped exact Picker selection' USING ERRCODE = '42501';
      END IF;
    END LOOP;
    v_completion_result := p_result;
    IF v_job.input->>'watch_poll' = 'true' THEN
      v_poll_interval := coalesce((v_connector.watch_config->>'interval_seconds')::integer, 0);
      IF coalesce((v_connector.watch_config->>'enabled')::boolean, false) <> true
         OR v_connector.version::text IS DISTINCT FROM v_job.input->>'connector_version'
         OR v_poll_interval NOT BETWEEN 60 AND 86400 THEN
        RAISE EXCEPTION 'Drive watch poll configuration changed before completion' USING ERRCODE = '40001';
      END IF;
      INSERT INTO public.newsroom_jobs (
        investigation_id, owner_editor_id, job_type, input, idempotency_key, available_at
      ) VALUES (
        v_connector.investigation_id, v_job.owner_editor_id, 'connector_browse',
        jsonb_build_object(
          'connector_id', v_connector.id, 'connector_version', v_connector.version,
          'execution_mode', 'server', 'watch_poll', true,
          'query', jsonb_build_object('maximum_files', cardinality(v_connector.selected_remote_ids))
        ), 'watch-poll:' || p_job_id::text,
        now() + make_interval(secs => v_poll_interval)
      ) RETURNING id INTO v_poll_job_id;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_poll_job_id, 'connector.watch_poll_scheduled', jsonb_build_object(
        'job_id', v_poll_job_id, 'connector_id', v_connector.id,
        'interval_seconds', v_poll_interval
      ));
      PERFORM public.newsroom_append_audit(
        v_connector.investigation_id, 'connector_watch_polled', v_job.owner_editor_id,
        'worker:' || p_worker_identity, NULL, 'connector', v_connector.id,
        jsonb_build_object('completed_job_id', p_job_id, 'next_poll_job_id', v_poll_job_id)
      );
    END IF;
  END IF;
  RETURN public.newsroom_worker_complete(
    p_job_id, p_worker_identity, p_lease_token,
    v_completion_result
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_drive_secret_rotate(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_connector_id uuid,
  p_old_reference text,
  p_new_reference text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND job_type IN ('connector_browse', 'connector_sync')
    AND state IN ('leased', 'running') AND lease_owner = p_worker_identity
    AND lease_expires_at > now()
    AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token)
    AND input->>'connector_id' = p_connector_id::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Drive secret rotation capability is unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN public.newsroom_drive_secret_rotate(
    p_connector_id, p_old_reference, p_new_reference,
    'worker:' || p_worker_identity
  );
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_drive_managed_remote_id(uuid)
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_worker_drive_context(uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_drive_apply_sync_result(uuid,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_worker_drive_complete(uuid,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_drive_secret_rotate(uuid,text,text,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.newsroom_drive_secret_rotate(uuid,text,text,text)
  FROM newsroom_worker;

GRANT EXECUTE ON FUNCTION public.newsroom_worker_drive_context(uuid,text,text) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_drive_complete(uuid,text,text,jsonb) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_drive_secret_rotate(uuid,text,text,uuid,text,text)
  TO newsroom_worker;

COMMENT ON FUNCTION public.newsroom_worker_drive_complete(uuid,text,text,jsonb) IS
  'Atomically validates and applies selected-file Drive results before completing the existing capability-bound job.';
