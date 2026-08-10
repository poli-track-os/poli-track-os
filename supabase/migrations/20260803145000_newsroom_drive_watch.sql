-- Renewable, selected-file Google Drive notification channels.
--
-- Raw callback tokens exist only in the worker and provider request. PostgreSQL
-- retains their SHA-256 digests. Provider callbacks can enqueue bounded browse
-- work but cannot publish, propose, or directly synchronize any record.

CREATE TABLE public.connector_watch_channels (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connector_account_id     uuid NOT NULL REFERENCES public.connector_accounts(id) ON DELETE RESTRICT,
  remote_id                text NOT NULL CHECK (length(remote_id) BETWEEN 1 AND 1024),
  channel_id               uuid NOT NULL UNIQUE,
  token_sha256             text NOT NULL CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  resource_id              text NOT NULL CHECK (
                             length(resource_id) BETWEEN 1 AND 1024
                             AND resource_id !~ '[[:cntrl:]]'
                           ),
  expires_at               timestamptz NOT NULL,
  status                   text NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'stopping', 'replaced', 'stopped', 'expired')),
  last_message_number      numeric(20,0) CHECK (last_message_number IS NULL OR last_message_number > 0),
  last_resource_state      text CHECK (
                             last_resource_state IS NULL OR length(last_resource_state) BETWEEN 1 AND 80
                           ),
  last_notified_at         timestamptz,
  stopped_at               timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('active', 'stopping')) = (stopped_at IS NULL))
);

CREATE UNIQUE INDEX connector_watch_one_active_remote_idx
  ON public.connector_watch_channels (connector_account_id, remote_id)
  WHERE status = 'active';
CREATE INDEX connector_watch_expiry_idx
  ON public.connector_watch_channels (expires_at)
  WHERE status = 'active';

ALTER TABLE public.connector_watch_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connector_watch_channels FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.connector_watch_channels
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;

CREATE OR REPLACE FUNCTION public.newsroom_sync_watch_set(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid,
  p_enabled boolean,
  p_interval_seconds integer,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_job_id uuid;
  v_next_version bigint;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR v_connector.status <> 'active' OR p_interval_seconds NOT BETWEEN 60 AND 86400
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid sync watch request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'connector_id', p_connector_id, 'enabled', p_enabled,
    'interval_seconds', p_interval_seconds
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'sync_watch_set'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  v_next_version := v_connector.version + 1;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    watch_config = jsonb_build_object('enabled', p_enabled, 'interval_seconds', p_interval_seconds),
    version = v_next_version, updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);

  -- Only server Drive watches execute here. Paired local connectors retain the
  -- same declarative configuration and schedule through their companion.
  IF v_connector.connector_type = 'google_drive' AND v_connector.execution_mode = 'server' THEN
    IF NOT p_enabled THEN
      UPDATE public.connector_watch_channels SET status = 'stopping', updated_at = now()
      WHERE connector_account_id = p_connector_id AND status = 'active';
    END IF;
    UPDATE public.newsroom_jobs SET cancel_requested_at = coalesce(cancel_requested_at, now()), updated_at = now()
    WHERE (
        job_type = 'connector_watch_renew'
        OR (job_type = 'connector_browse' AND input->>'watch_poll' = 'true')
      )
      AND input->>'connector_id' = p_connector_id::text
      AND state IN ('created', 'leased', 'running');

    INSERT INTO public.newsroom_jobs (
      investigation_id, owner_editor_id, job_type, input, idempotency_key
    ) VALUES (
      v_connector.investigation_id, v_editor_id, 'connector_watch_renew',
      jsonb_build_object(
        'connector_id', p_connector_id, 'connector_version', v_next_version,
        'execution_mode', 'server', 'enabled', p_enabled
      ), p_idempotency_key
    ) RETURNING id INTO v_job_id;
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', v_job_id, 'connector.watch_requested', jsonb_build_object(
      'job_id', v_job_id, 'connector_id', p_connector_id, 'enabled', p_enabled
    ));
  END IF;

  v_response := jsonb_strip_nulls(jsonb_build_object(
    'connector_id', p_connector_id, 'enabled', p_enabled,
    'interval_seconds', p_interval_seconds, 'version', v_next_version,
    'job_id', v_job_id, 'state', CASE WHEN v_job_id IS NULL THEN NULL ELSE 'created' END
  ));
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'sync_watch_set', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'sync_watch_changed', v_editor_id,
    p_oauth_client_id, p_request_id, 'connector', p_connector_id, v_response
  );
  RETURN v_response;
END;
$$;

-- Keep watch registration mutually exclusive with browse and synchronization
-- for the same connector. The advisory lock closes concurrent lease races;
-- the live-row check preserves serialization after the transaction commits.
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
    IF v_candidate.job_type IN ('connector_browse', 'connector_sync', 'connector_watch_renew')
       AND nullif(v_candidate.input->>'connector_id', '') IS NOT NULL THEN
      IF NOT pg_try_advisory_xact_lock(hashtextextended(
        'newsroom-drive-connector:' || (v_candidate.input->>'connector_id'), 0
      )) THEN
        CONTINUE;
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.newsroom_jobs AS active
        WHERE active.id <> v_candidate.id
          AND active.job_type IN ('connector_browse', 'connector_sync', 'connector_watch_renew')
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

CREATE OR REPLACE FUNCTION public.newsroom_worker_drive_watch_context(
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
  v_channels jsonb;
  v_enabled boolean;
  v_interval integer;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND job_type = 'connector_watch_renew'
    AND state = 'running' AND lease_owner = p_worker_identity
    AND lease_expires_at > now()
    AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token);
  IF NOT FOUND THEN RAISE EXCEPTION 'Drive watch capability is unavailable' USING ERRCODE = '42501'; END IF;

  SELECT c.* INTO v_connector FROM public.connector_accounts c
  JOIN public.investigations i ON i.id = c.investigation_id
  WHERE c.id = (v_job.input->>'connector_id')::uuid
    AND c.connector_type = 'google_drive' AND c.execution_mode = 'server'
    AND c.status = 'active' AND c.investigation_id = v_job.investigation_id
    AND i.encryption_mode = 'server_searchable';
  IF NOT FOUND OR v_connector.secret_reference IS NULL
     OR cardinality(v_connector.selected_remote_ids) NOT BETWEEN 1 AND 100
     OR coalesce(v_job.input->>'connector_version', '') !~ '^[1-9][0-9]*$'
     OR (v_job.input->>'connector_version')::bigint <> v_connector.version THEN
    RAISE EXCEPTION 'active selected-file Drive watch is unavailable' USING ERRCODE = '40001';
  END IF;
  v_enabled := coalesce((v_connector.watch_config->>'enabled')::boolean, false);
  v_interval := coalesce((v_connector.watch_config->>'interval_seconds')::integer, 300);
  IF v_job.input->>'enabled' IS DISTINCT FROM v_enabled::text
     OR v_interval NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'Drive watch configuration changed before execution' USING ERRCODE = '40001';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'channel_id', channel_id, 'resource_id', resource_id,
    'remote_id', remote_id, 'expires_at', expires_at
  ) ORDER BY remote_id, channel_id), '[]'::jsonb) INTO v_channels
  FROM public.connector_watch_channels
  WHERE connector_account_id = v_connector.id AND status IN ('active', 'stopping');
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'investigation_id', v_job.investigation_id,
    'job_type', v_job.job_type, 'connector_id', v_connector.id,
    'connector_version', v_connector.version,
    'secret_reference', v_connector.secret_reference,
    'selected_remote_ids', to_jsonb(v_connector.selected_remote_ids),
    'enabled', v_enabled, 'interval_seconds', v_interval,
    'existing_channels', v_channels
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_drive_watch_complete(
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
  v_item jsonb;
  v_enabled boolean;
  v_channel_count integer;
  v_expires_at timestamptz;
  v_earliest timestamptz;
  v_renew_at timestamptz;
  v_renew_job_id uuid;
  v_poll_job_id uuid;
  v_interval integer;
  v_completion jsonb;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND job_type = 'connector_watch_renew';
  IF NOT FOUND THEN RAISE EXCEPTION 'Drive watch completion is unavailable' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = (v_job.input->>'connector_id')::uuid
    AND connector_type = 'google_drive' AND execution_mode = 'server'
    AND status = 'active' AND investigation_id = v_job.investigation_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Drive watch completion is unavailable' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND job_type = 'connector_watch_renew'
    AND state = 'running' AND lease_owner = p_worker_identity
    AND lease_expires_at > now() AND cancel_requested_at IS NULL
    AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token)
    AND input->>'connector_id' = v_connector.id::text
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Drive watch completion is unavailable' USING ERRCODE = '42501'; END IF;
  v_enabled := coalesce((v_connector.watch_config->>'enabled')::boolean, false);
  v_interval := coalesce((v_connector.watch_config->>'interval_seconds')::integer, 300);
  IF NOT FOUND OR v_connector.version::text IS DISTINCT FROM v_job.input->>'connector_version'
     OR p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
     OR p_result - ARRAY['connector_type', 'enabled', 'channels']::text[] <> '{}'::jsonb
     OR p_result->>'connector_type' <> 'google_drive'
     OR p_result->>'enabled' IS DISTINCT FROM v_enabled::text
     OR jsonb_typeof(p_result->'channels') <> 'array'
     OR v_interval NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'invalid Drive watch result' USING ERRCODE = '40001';
  END IF;
  v_channel_count := jsonb_array_length(p_result->'channels');
  IF (v_enabled AND v_channel_count <> cardinality(v_connector.selected_remote_ids))
     OR (NOT v_enabled AND v_channel_count <> 0)
     OR octet_length(p_result::text) > 262144
     OR (SELECT count(DISTINCT value->>'remote_id') <> count(*)
         FROM jsonb_array_elements(p_result->'channels'))
     OR (SELECT count(DISTINCT value->>'channel_id') <> count(*)
         FROM jsonb_array_elements(p_result->'channels')) THEN
    RAISE EXCEPTION 'Drive watch result does not match the selected file set' USING ERRCODE = '22023';
  END IF;

  UPDATE public.connector_watch_channels SET
    status = CASE WHEN v_enabled THEN 'replaced' ELSE 'stopped' END,
    stopped_at = now(), updated_at = now()
  WHERE connector_account_id = v_connector.id AND status = 'active';
  UPDATE public.connector_watch_channels SET
    status = 'stopped', stopped_at = now(), updated_at = now()
  WHERE connector_account_id = v_connector.id AND status = 'stopping';

  IF v_enabled THEN
    UPDATE public.newsroom_jobs SET
      cancel_requested_at = coalesce(cancel_requested_at, now()), updated_at = now()
    WHERE id <> p_job_id AND job_type = 'connector_browse'
      AND input->>'watch_poll' = 'true'
      AND input->>'connector_id' = v_connector.id::text
      AND state IN ('created', 'leased', 'running');
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_result->'channels')
    LOOP
      IF jsonb_typeof(v_item) <> 'object'
         OR v_item - ARRAY[
           'remote_id', 'channel_id', 'token_sha256', 'resource_id', 'expires_at'
         ]::text[] <> '{}'::jsonb
         OR coalesce(v_item->>'remote_id', '') <> ALL(v_connector.selected_remote_ids)
         OR coalesce(v_item->>'channel_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR coalesce(v_item->>'token_sha256', '') !~ '^[0-9a-f]{64}$'
         OR length(coalesce(v_item->>'resource_id', '')) NOT BETWEEN 1 AND 1024
         OR v_item->>'resource_id' ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid Drive watch channel' USING ERRCODE = '22023';
      END IF;
      v_expires_at := (v_item->>'expires_at')::timestamptz;
      IF v_expires_at <= now() + interval '5 minutes'
         OR v_expires_at > now() + interval '25 hours' THEN
        RAISE EXCEPTION 'invalid Drive watch expiration' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.connector_watch_channels (
        connector_account_id, remote_id, channel_id, token_sha256, resource_id, expires_at
      ) VALUES (
        v_connector.id, v_item->>'remote_id', (v_item->>'channel_id')::uuid,
        v_item->>'token_sha256', v_item->>'resource_id', v_expires_at
      );
      v_earliest := least(coalesce(v_earliest, v_expires_at), v_expires_at);
    END LOOP;
    v_renew_at := greatest(now() + interval '5 minutes', v_earliest - interval '30 minutes');
    INSERT INTO public.newsroom_jobs (
      investigation_id, owner_editor_id, job_type, input, idempotency_key, available_at
    ) VALUES (
      v_connector.investigation_id, v_job.owner_editor_id, 'connector_watch_renew',
      jsonb_build_object(
        'connector_id', v_connector.id, 'connector_version', v_connector.version,
        'execution_mode', 'server', 'enabled', true
      ), 'watch-renew:' || p_job_id::text,
      v_renew_at
    ) RETURNING id INTO v_renew_job_id;
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', v_renew_job_id, 'connector.watch_renewal_scheduled', jsonb_build_object(
      'job_id', v_renew_job_id, 'connector_id', v_connector.id, 'available_at', v_renew_at
    ));
    INSERT INTO public.newsroom_jobs (
      investigation_id, owner_editor_id, job_type, input, idempotency_key, available_at
    ) VALUES (
      v_connector.investigation_id, v_job.owner_editor_id, 'connector_browse',
      jsonb_build_object(
        'connector_id', v_connector.id, 'connector_version', v_connector.version,
        'execution_mode', 'server', 'watch_poll', true,
        'query', jsonb_build_object('maximum_files', cardinality(v_connector.selected_remote_ids))
      ), 'watch-poll:' || p_job_id::text,
      now() + make_interval(secs => v_interval)
    ) RETURNING id INTO v_poll_job_id;
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', v_poll_job_id, 'connector.watch_poll_scheduled', jsonb_build_object(
      'job_id', v_poll_job_id, 'connector_id', v_connector.id,
      'interval_seconds', v_interval
    ));
  END IF;
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_watch_registered', v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'connector', v_connector.id,
    jsonb_build_object(
      'enabled', v_enabled, 'channel_count', v_channel_count,
      'earliest_expiry', v_earliest, 'renewal_job_id', v_renew_job_id,
      'poll_job_id', v_poll_job_id, 'poll_interval_seconds', v_interval
    )
  );
  v_completion := jsonb_strip_nulls(jsonb_build_object(
    'connector_type', 'google_drive', 'enabled', v_enabled,
    'channel_count', v_channel_count, 'earliest_expiry', v_earliest,
    'renewal_job_id', v_renew_job_id, 'poll_job_id', v_poll_job_id
  ));
  RETURN public.newsroom_worker_complete(
    p_job_id, p_worker_identity, p_lease_token, v_completion
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_watch_receive(
  p_channel_id uuid,
  p_channel_token text,
  p_resource_id text,
  p_resource_state text,
  p_message_number text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_channel public.connector_watch_channels%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_connector_id uuid;
  v_number numeric(20,0);
  v_job_id uuid;
  v_queued boolean := false;
  v_known_state boolean;
BEGIN
  IF coalesce(p_channel_token, '') !~ '^[0-9a-f]{64}$'
     OR length(coalesce(p_resource_id, '')) NOT BETWEEN 1 AND 1024
     OR p_resource_id ~ '[[:cntrl:]]'
     OR length(coalesce(p_resource_state, '')) NOT BETWEEN 1 AND 80
     OR p_resource_state ~ '[[:cntrl:]]'
     OR coalesce(p_message_number, '') !~ '^[1-9][0-9]{0,19}$' THEN
    RETURN jsonb_build_object('accepted', false, 'queued', false);
  END IF;
  v_number := p_message_number::numeric(20,0);
  SELECT connector_account_id INTO v_connector_id FROM public.connector_watch_channels
  WHERE channel_id = p_channel_id AND status = 'active' AND expires_at > now()
    AND resource_id = p_resource_id
    AND token_sha256 = encode(extensions.digest(convert_to(p_channel_token, 'UTF8'), 'sha256'), 'hex');
  IF NOT FOUND THEN RETURN jsonb_build_object('accepted', false, 'queued', false); END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = v_connector_id AND status = 'active'
    AND connector_type = 'google_drive' AND execution_mode = 'server'
  FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('accepted', false, 'queued', false); END IF;
  SELECT * INTO v_channel FROM public.connector_watch_channels
  WHERE channel_id = p_channel_id AND connector_account_id = v_connector.id
    AND status = 'active' AND expires_at > now() AND resource_id = p_resource_id
    AND token_sha256 = encode(extensions.digest(convert_to(p_channel_token, 'UTF8'), 'sha256'), 'hex')
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('accepted', false, 'queued', false); END IF;
  IF v_channel.last_message_number IS NOT NULL AND v_number <= v_channel.last_message_number THEN
    RETURN jsonb_build_object('accepted', true, 'queued', false, 'duplicate', true);
  END IF;

  UPDATE public.connector_watch_channels SET
    last_message_number = v_number, last_resource_state = p_resource_state,
    last_notified_at = now(), updated_at = now()
  WHERE id = v_channel.id;
  v_known_state := p_resource_state IN ('sync', 'add', 'remove', 'update', 'trash', 'untrash', 'change');
  IF v_known_state AND p_resource_state <> 'sync' THEN
    SELECT id INTO v_job_id FROM public.newsroom_jobs
    WHERE job_type = 'connector_browse' AND state = 'created'
      AND input->>'connector_id' = v_connector.id::text
      AND input ? 'watch_channel_id'
    ORDER BY created_at, id LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.newsroom_jobs (
        investigation_id, owner_editor_id, job_type, input, idempotency_key
      ) VALUES (
        v_connector.investigation_id, v_connector.created_by_editor_id, 'connector_browse',
        jsonb_build_object(
          'connector_id', v_connector.id, 'execution_mode', 'server',
          'query', jsonb_build_object('maximum_files', cardinality(v_connector.selected_remote_ids)),
          'watch_channel_id', v_channel.channel_id, 'watch_remote_id', v_channel.remote_id,
          'watch_message_number', p_message_number, 'watch_resource_state', p_resource_state
        ), 'watch-notify:' || v_channel.channel_id::text || ':' || p_message_number
      ) RETURNING id INTO v_job_id;
      v_queued := true;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_job_id, 'connector.watch_change_received', jsonb_build_object(
        'job_id', v_job_id, 'connector_id', v_connector.id,
        'channel_id', v_channel.channel_id, 'resource_state', p_resource_state
      ));
    END IF;
  END IF;
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_watch_notified', v_connector.created_by_editor_id,
    'google-drive-notification', NULL, 'connector', v_connector.id,
    jsonb_build_object(
      'channel_id', v_channel.channel_id, 'message_number', p_message_number,
      'resource_state', p_resource_state, 'recognized', v_known_state,
      'queued', v_queued, 'job_id', v_job_id
    )
  );
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'accepted', true, 'queued', v_queued, 'duplicate', false, 'job_id', v_job_id
  ));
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
  WHERE id = p_job_id AND job_type IN ('connector_browse', 'connector_sync', 'connector_watch_renew')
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

REVOKE ALL ON FUNCTION public.newsroom_sync_watch_set(text,text,uuid,boolean,integer,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_sync_watch_set(text,text,uuid,boolean,integer,text,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.newsroom_worker_drive_watch_context(uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_drive_watch_complete(uuid,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_drive_watch_receive(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_worker_drive_secret_rotate(uuid,text,text,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.newsroom_worker_drive_watch_context(uuid,text,text) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_drive_watch_complete(uuid,text,text,jsonb) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_drive_secret_rotate(uuid,text,text,uuid,text,text)
  TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_watch_receive(uuid,text,text,text,text) TO service_role;

COMMENT ON TABLE public.connector_watch_channels IS
  'Private hashed-token registry for short-lived selected-file Google Drive notification channels.';
COMMENT ON FUNCTION public.newsroom_drive_watch_receive(uuid,text,text,text,text) IS
  'Authenticates and monotonically deduplicates one Drive callback, then coalesces bounded exact-selection browse work.';
