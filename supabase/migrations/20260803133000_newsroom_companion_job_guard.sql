-- Prevent the generic server worker capability from claiming device-local work.
-- Companion wrappers set a transaction-local device marker only after their
-- own active-device, connector-binding, and lease-token checks succeed.

CREATE OR REPLACE FUNCTION public.protect_local_companion_job_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_device_id uuid;
  v_marker text;
BEGIN
  IF coalesce(NEW.input->>'execution_mode', '') <> 'local_companion'
     OR NEW.job_type NOT IN ('connector_browse', 'connector_sync')
     OR (
       NEW.state IS NOT DISTINCT FROM OLD.state
       AND NEW.lease_owner IS NOT DISTINCT FROM OLD.lease_owner
       AND NEW.lease_expires_at IS NOT DISTINCT FROM OLD.lease_expires_at
       AND NEW.lease_token_sha256 IS NOT DISTINCT FROM OLD.lease_token_sha256
     ) THEN
    RETURN NEW;
  END IF;
  SELECT local_device_id INTO v_device_id FROM public.connector_accounts
  WHERE id = (NEW.input->>'connector_id')::uuid
    AND execution_mode = 'local_companion' AND status = 'active';
  v_marker := current_setting('newsroom.companion_transition', true);
  IF v_device_id IS NULL OR v_marker IS DISTINCT FROM v_device_id::text
     OR NEW.lease_owner IS NOT NULL
        AND NEW.lease_owner IS DISTINCT FROM 'device:' || v_device_id::text THEN
    RAISE EXCEPTION 'device-local job transition requires its bound companion'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER newsroom_local_companion_job_guard
  BEFORE UPDATE ON public.newsroom_jobs
  FOR EACH ROW EXECUTE FUNCTION public.protect_local_companion_job_transition();

CREATE OR REPLACE FUNCTION public.newsroom_companion_mark_transition(p_device_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.newsroom_companion_auth_material(p_device_id);
  PERFORM set_config('newsroom.companion_transition', p_device_id::text, true);
END;
$$;

-- Recreate only the companion functions that move lease state so every path
-- sets the marker immediately before the guarded transition.
CREATE OR REPLACE FUNCTION public.newsroom_companion_lease(
  p_device_id uuid,
  p_job_types text[],
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_material jsonb;
  v_job public.newsroom_jobs%ROWTYPE;
  v_token text;
  v_identity text := 'device:' || p_device_id::text;
BEGIN
  v_material := public.newsroom_companion_auth_material(p_device_id);
  IF p_job_types IS NULL OR cardinality(p_job_types) NOT BETWEEN 1 AND 2
     OR NOT p_job_types <@ ARRAY['connector_browse', 'connector_sync']::text[]
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 300 THEN
    RAISE EXCEPTION 'invalid companion lease request' USING ERRCODE = '22023';
  END IF;

  SELECT j.* INTO v_job
  FROM public.newsroom_jobs j
  JOIN public.connector_accounts c ON c.id = (j.input->>'connector_id')::uuid
  WHERE j.job_type = ANY(p_job_types)
    AND j.owner_editor_id = (v_material->>'editor_profile_id')::uuid
    AND j.attempts < j.max_attempts AND j.cancel_requested_at IS NULL
    AND j.available_at <= now()
    AND (j.state = 'created' OR (j.state IN ('leased', 'running') AND j.lease_expires_at <= now()))
    AND c.status = 'active' AND c.execution_mode = 'local_companion'
    AND c.local_device_id = p_device_id AND c.investigation_id = j.investigation_id
  ORDER BY j.available_at, j.created_at, j.id
  FOR UPDATE OF j SKIP LOCKED
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  PERFORM public.newsroom_companion_mark_transition(p_device_id);
  UPDATE public.newsroom_jobs SET
    state = 'leased', lease_owner = v_identity,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    lease_token_sha256 = public.newsroom_worker_token_hash(v_token),
    attempts = attempts + 1,
    progress = jsonb_build_object('stage', 'leased', 'attempt', attempts + 1),
    updated_at = now()
  WHERE id = v_job.id RETURNING * INTO v_job;
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_leased', v_job.owner_editor_id,
    'companion:' || p_device_id::text, NULL, 'job', v_job.id,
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

CREATE OR REPLACE FUNCTION public.newsroom_companion_start(
  p_device_id uuid, p_job_id uuid, p_lease_token text, p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  PERFORM public.newsroom_companion_mark_transition(p_device_id);
  RETURN public.newsroom_worker_start(
    p_job_id, 'device:' || p_device_id::text, p_lease_token, p_lease_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_complete(
  p_device_id uuid, p_job_id uuid, p_lease_token text, p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  PERFORM public.newsroom_companion_mark_transition(p_device_id);
  RETURN public.newsroom_worker_complete(
    p_job_id, 'device:' || p_device_id::text, p_lease_token, p_result
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_fail(
  p_device_id uuid, p_job_id uuid, p_lease_token text, p_error jsonb,
  p_retryable boolean, p_retry_delay_seconds integer DEFAULT 30
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  PERFORM public.newsroom_companion_mark_transition(p_device_id);
  RETURN public.newsroom_worker_fail(
    p_job_id, 'device:' || p_device_id::text, p_lease_token,
    p_error, p_retryable, p_retry_delay_seconds
  );
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_companion_mark_transition(uuid)
  FROM PUBLIC, anon, authenticated, service_role, newsroom_worker;
