-- Capability-bound leased worker lifecycle for private newsroom jobs.
--
-- Runtime workers receive no table privileges. They can only lease and move a
-- job through these SECURITY DEFINER functions while holding the opaque token
-- issued for the current attempt. Stale attempts cannot complete newer work.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newsroom_worker') THEN
    CREATE ROLE newsroom_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END;
$$;

ALTER TABLE public.newsroom_jobs
  ADD COLUMN lease_token_sha256 text
    CHECK (lease_token_sha256 IS NULL OR lease_token_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN max_attempts smallint NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN last_error jsonb CHECK (last_error IS NULL OR jsonb_typeof(last_error) = 'object'),
  ADD CONSTRAINT newsroom_jobs_lease_shape CHECK (
    (state IN ('leased', 'running')) = (
      lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL AND lease_token_sha256 IS NOT NULL
    )
  );

CREATE INDEX newsroom_jobs_available_lease_idx
  ON public.newsroom_jobs (available_at, created_at, id)
  WHERE state IN ('created', 'leased', 'running');

CREATE OR REPLACE FUNCTION public.newsroom_worker_token_hash(p_token text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex')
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
    'evidence_compare', 'entity_resolve_candidates', 'case_graph_trace',
    'case_timeline_build', 'contradictions_find', 'dossier_build'
  ];
  v_terminal public.newsroom_jobs%ROWTYPE;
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

  -- Terminalize bounded batches of work that can no longer be attempted. This
  -- prevents dead workers and pre-lease cancellation from leaving immortal
  -- nonterminal receipts.
  FOR v_terminal IN
    SELECT * FROM public.newsroom_jobs
    WHERE (
      (state = 'created' AND cancel_requested_at IS NOT NULL)
      OR (
        state IN ('leased', 'running') AND lease_expires_at <= now()
        AND attempts >= max_attempts
      )
    )
    ORDER BY created_at, id
    FOR UPDATE SKIP LOCKED
    LIMIT 20
  LOOP
    IF v_terminal.cancel_requested_at IS NOT NULL THEN
      UPDATE public.newsroom_jobs SET
        state = 'cancelled', result = jsonb_build_object('reason', 'cancel_requested'),
        lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
        updated_at = now()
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
        lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
        updated_at = now()
      WHERE id = v_terminal.id;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_terminal.id, 'job.failed', jsonb_build_object(
        'job_id', v_terminal.id, 'job_type', v_terminal.job_type,
        'worker_identity', p_worker_identity, 'code', 'MAX_ATTEMPTS_EXHAUSTED'
      ));
      PERFORM public.newsroom_append_audit(
        v_terminal.investigation_id, 'job_failed', v_terminal.owner_editor_id,
        'worker:' || p_worker_identity, NULL, 'job', v_terminal.id,
        jsonb_build_object(
          'job_type', v_terminal.job_type, 'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'attempts', v_terminal.attempts
        )
      );
    END IF;
  END LOOP;

  SELECT * INTO v_job
  FROM public.newsroom_jobs
  WHERE job_type = ANY(p_job_types)
    AND attempts < max_attempts
    AND cancel_requested_at IS NULL
    AND available_at <= now()
    AND (
      state = 'created'
      OR (state IN ('leased', 'running') AND lease_expires_at <= now())
    )
  ORDER BY available_at, created_at, id
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN RETURN NULL; END IF;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  UPDATE public.newsroom_jobs SET
    state = 'leased', lease_owner = p_worker_identity,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    lease_token_sha256 = public.newsroom_worker_token_hash(v_token),
    attempts = attempts + 1,
    progress = jsonb_build_object('stage', 'leased', 'attempt', attempts + 1),
    updated_at = now()
  WHERE id = v_job.id
  RETURNING * INTO v_job;

  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_leased', v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'job', v_job.id,
    jsonb_build_object(
      'job_type', v_job.job_type, 'attempt', v_job.attempts,
      'lease_expires_at', v_job.lease_expires_at
    )
  );
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'investigation_id', v_job.investigation_id,
    'job_type', v_job.job_type, 'input', v_job.input,
    'attempt', v_job.attempts, 'max_attempts', v_job.max_attempts,
    'lease_token', v_token, 'lease_expires_at', v_job.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_start(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.state <> 'leased'
     OR v_job.lease_owner IS DISTINCT FROM p_worker_identity
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= now()
     OR v_job.lease_token_sha256 IS DISTINCT FROM public.newsroom_worker_token_hash(p_lease_token)
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 300 THEN
    RAISE EXCEPTION 'job lease is absent, expired, or owned by another attempt' USING ERRCODE = '42501';
  END IF;
  IF v_job.cancel_requested_at IS NOT NULL THEN
    UPDATE public.newsroom_jobs SET
      state = 'cancelled', result = jsonb_build_object('reason', 'cancel_requested'),
      lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
      progress = jsonb_build_object('stage', 'cancelled', 'attempt', attempts),
      updated_at = now()
    WHERE id = p_job_id;
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', p_job_id, 'job.cancelled', jsonb_build_object(
      'job_id', p_job_id, 'job_type', v_job.job_type,
      'worker_identity', p_worker_identity, 'reason', 'cancel_requested'
    ));
    PERFORM public.newsroom_append_audit(
      v_job.investigation_id, 'job_cancelled', v_job.owner_editor_id,
      'worker:' || p_worker_identity, NULL, 'job', p_job_id,
      jsonb_build_object('job_type', v_job.job_type, 'reason', 'cancel_requested')
    );
    RETURN jsonb_build_object('job_id', p_job_id, 'state', 'cancelled', 'cancel_requested', true);
  END IF;
  UPDATE public.newsroom_jobs SET
    state = 'running', lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    progress = jsonb_build_object('stage', 'running', 'attempt', attempts), updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_job;
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'state', v_job.state,
    'attempt', v_job.attempts, 'lease_expires_at', v_job.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_heartbeat(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_progress jsonb,
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.state <> 'running'
     OR v_job.lease_owner IS DISTINCT FROM p_worker_identity
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= now()
     OR v_job.lease_token_sha256 IS DISTINCT FROM public.newsroom_worker_token_hash(p_lease_token)
     OR p_progress IS NULL OR jsonb_typeof(p_progress) IS DISTINCT FROM 'object'
     OR p_progress - ARRAY['stage', 'current', 'total', 'message']::text[] <> '{}'::jsonb
     OR coalesce(p_progress->>'stage', '') !~ '^[a-z][a-z0-9_.:-]{0,79}$'
     OR coalesce(p_progress->>'current', '0') !~ '^[0-9]{1,12}$'
     OR coalesce(p_progress->>'total', '0') !~ '^[0-9]{1,12}$'
     OR length(coalesce(p_progress->>'message', '')) > 500
     OR octet_length(p_progress::text) > 32768
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 300 THEN
    RAISE EXCEPTION 'invalid worker heartbeat' USING ERRCODE = '42501';
  END IF;
  IF v_job.cancel_requested_at IS NOT NULL THEN
    UPDATE public.newsroom_jobs SET
      state = 'cancelled', result = jsonb_build_object('reason', 'cancel_requested'),
      lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
      progress = p_progress, updated_at = now()
    WHERE id = p_job_id;
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', p_job_id, 'job.cancelled', jsonb_build_object(
      'job_id', p_job_id, 'job_type', v_job.job_type,
      'worker_identity', p_worker_identity, 'reason', 'cancel_requested'
    ));
    PERFORM public.newsroom_append_audit(
      v_job.investigation_id, 'job_cancelled', v_job.owner_editor_id,
      'worker:' || p_worker_identity, NULL, 'job', p_job_id,
      jsonb_build_object('job_type', v_job.job_type, 'reason', 'cancel_requested')
    );
    RETURN jsonb_build_object('job_id', p_job_id, 'state', 'cancelled', 'cancel_requested', true);
  END IF;
  UPDATE public.newsroom_jobs SET
    progress = p_progress,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_job;
  RETURN jsonb_build_object(
    'job_id', p_job_id, 'state', 'running', 'cancel_requested', false,
    'lease_expires_at', v_job.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_complete(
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
  v_state text;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.state <> 'running'
     OR v_job.lease_owner IS DISTINCT FROM p_worker_identity
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= now()
     OR v_job.lease_token_sha256 IS DISTINCT FROM public.newsroom_worker_token_hash(p_lease_token)
     OR p_result IS NULL OR jsonb_typeof(p_result) IS DISTINCT FROM 'object'
     OR octet_length(p_result::text) > 1048576 THEN
    RAISE EXCEPTION 'invalid or stale worker completion' USING ERRCODE = '42501';
  END IF;
  v_state := CASE WHEN v_job.cancel_requested_at IS NULL THEN 'completed' ELSE 'cancelled' END;
  UPDATE public.newsroom_jobs SET
    state = v_state,
    result = CASE WHEN v_state = 'completed' THEN p_result ELSE jsonb_build_object('reason', 'cancel_requested') END,
    progress = jsonb_build_object('stage', v_state, 'attempt', attempts),
    lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
    updated_at = now()
  WHERE id = p_job_id;
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', p_job_id, 'job.' || v_state, jsonb_build_object(
    'job_id', p_job_id, 'job_type', v_job.job_type,
    'state', v_state, 'worker_identity', p_worker_identity
  ));
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_' || v_state, v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'job', p_job_id,
    jsonb_build_object('job_type', v_job.job_type, 'attempt', v_job.attempts)
  );
  RETURN jsonb_build_object('job_id', p_job_id, 'state', v_state);
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_fail(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_error jsonb,
  p_retryable boolean,
  p_retry_delay_seconds integer DEFAULT 30
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_retry boolean;
  v_state text;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.state NOT IN ('leased', 'running')
     OR v_job.lease_owner IS DISTINCT FROM p_worker_identity
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= now()
     OR v_job.lease_token_sha256 IS DISTINCT FROM public.newsroom_worker_token_hash(p_lease_token)
     OR p_error IS NULL OR jsonb_typeof(p_error) IS DISTINCT FROM 'object'
     OR p_error - ARRAY['code', 'message']::text[] <> '{}'::jsonb
     OR octet_length(p_error::text) > 32768
     OR coalesce(p_error->>'code', '') !~ '^[A-Z][A-Z0-9_]{2,79}$'
     OR length(coalesce(p_error->>'message', '')) NOT BETWEEN 1 AND 1000
     OR p_error->>'message' ~ '[[:cntrl:]]'
     OR p_retryable IS NULL
     OR p_retry_delay_seconds IS NULL OR p_retry_delay_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'invalid or stale worker failure' USING ERRCODE = '42501';
  END IF;
  v_retry := p_retryable AND v_job.attempts < v_job.max_attempts
    AND v_job.cancel_requested_at IS NULL;
  v_state := CASE
    WHEN v_job.cancel_requested_at IS NOT NULL THEN 'cancelled'
    WHEN v_retry THEN 'created'
    ELSE 'failed'
  END;
  UPDATE public.newsroom_jobs SET
    state = v_state,
    result = CASE
      WHEN v_state = 'failed' THEN jsonb_build_object('error', p_error)
      WHEN v_state = 'cancelled' THEN jsonb_build_object('reason', 'cancel_requested')
      ELSE NULL
    END,
    last_error = p_error,
    progress = jsonb_build_object('stage', v_state, 'attempt', attempts),
    available_at = CASE WHEN v_state = 'created'
      THEN now() + make_interval(secs => p_retry_delay_seconds) ELSE available_at END,
    lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
    updated_at = now()
  WHERE id = p_job_id;
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', p_job_id, CASE WHEN v_retry THEN 'job.retry_scheduled' ELSE 'job.' || v_state END,
    jsonb_build_object(
      'job_id', p_job_id, 'job_type', v_job.job_type, 'state', v_state,
      'worker_identity', p_worker_identity, 'attempt', v_job.attempts,
      'retryable', v_retry, 'error_code', p_error->>'code'
    ));
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, CASE WHEN v_retry THEN 'job_retry_scheduled' ELSE 'job_' || v_state END,
    v_job.owner_editor_id, 'worker:' || p_worker_identity, NULL, 'job', p_job_id,
    jsonb_build_object(
      'job_type', v_job.job_type, 'attempt', v_job.attempts,
      'retryable', v_retry, 'error_code', p_error->>'code'
    )
  );
  RETURN jsonb_build_object(
    'job_id', p_job_id, 'state', v_state, 'retry_scheduled', v_retry,
    'available_at', CASE WHEN v_retry THEN now() + make_interval(secs => p_retry_delay_seconds) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_evidence_context(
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
  v_result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'job_id', j.id, 'investigation_id', j.investigation_id,
    'evidence_id', e.id, 'evidence_version_id', ev.id,
    'encryption_mode', ev.encryption_mode, 'blob_path', ev.blob_path,
    'plaintext_sha256', ev.plaintext_sha256,
    'ciphertext_sha256', ev.ciphertext_sha256,
    'size_bytes', ev.size_bytes, 'media_type', ev.media_type,
    'wrapped_key_ref', ev.wrapped_key_ref, 'locators', ev.locators
  ) INTO v_result
  FROM public.newsroom_jobs j
  JOIN public.investigation_evidence_versions ev
    ON ev.id = (j.input->>'evidence_version_id')::uuid
  JOIN public.investigation_evidence e ON e.id = ev.evidence_id
  WHERE j.id = p_job_id AND j.job_type = 'evidence_verify'
    AND j.state IN ('leased', 'running')
    AND j.lease_owner = p_worker_identity AND j.lease_expires_at > now()
    AND j.lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token);
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'evidence job context is unavailable to this lease' USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

-- Created jobs cancel immediately; running jobs retain cooperative cancellation.
CREATE OR REPLACE FUNCTION public.newsroom_job_cancel(
  p_subject text,
  p_oauth_client_id text,
  p_job_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_job public.newsroom_jobs%ROWTYPE;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'jobs:cancel');
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(
    jsonb_build_object('job_id', p_job_id)::text, 'UTF8'
  ), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'job_cancel'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id AND owner_editor_id = v_editor_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'job not found for this principal' USING ERRCODE = '42501';
  END IF;
  IF v_job.state IN ('completed', 'failed', 'cancelled') THEN
    v_response := jsonb_build_object('job_id', p_job_id, 'state', v_job.state, 'changed', false);
  ELSIF v_job.state = 'created' THEN
    UPDATE public.newsroom_jobs SET
      state = 'cancelled', cancel_requested_at = now(),
      result = jsonb_build_object('reason', 'cancel_requested'),
      progress = jsonb_build_object('stage', 'cancelled'), updated_at = now()
    WHERE id = p_job_id;
    v_response := jsonb_build_object('job_id', p_job_id, 'state', 'cancelled', 'changed', true);
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', p_job_id, 'job.cancelled', v_response);
  ELSE
    UPDATE public.newsroom_jobs SET cancel_requested_at = now(), updated_at = now()
    WHERE id = p_job_id;
    v_response := jsonb_build_object('job_id', p_job_id, 'state', v_job.state, 'changed', true);
  END IF;
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'job_cancel', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id,
    CASE WHEN v_response->>'state' = 'cancelled' THEN 'job_cancelled' ELSE 'job_cancel_requested' END,
    v_editor_id, p_oauth_client_id, p_request_id, 'job', p_job_id, v_response
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_worker_token_hash(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_lease(text, text[], integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_start(uuid, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_heartbeat(uuid, text, text, jsonb, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_complete(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_fail(uuid, text, text, jsonb, boolean, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_evidence_context(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.newsroom_worker_token_hash(text) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_lease(text, text[], integer) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_start(uuid, text, text, integer) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_heartbeat(uuid, text, text, jsonb, integer) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_complete(uuid, text, text, jsonb) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_fail(uuid, text, text, jsonb, boolean, integer) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_evidence_context(uuid, text, text) TO newsroom_worker;

COMMENT ON ROLE newsroom_worker IS
  'NOLOGIN capability role for newsroom executors. Provision a separate LOGIN member per deployment; never grant table privileges.';
COMMENT ON FUNCTION public.newsroom_worker_lease(text, text[], integer) IS
  'Atomically leases one supported job with SKIP LOCKED and returns a one-attempt opaque capability.';
