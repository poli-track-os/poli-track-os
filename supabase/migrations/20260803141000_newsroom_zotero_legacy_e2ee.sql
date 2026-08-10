-- Prevent connector rows created before the E2EE authorization guard from
-- reaching the plaintext companion path. Revocation remains possible so old
-- rows can be safely disabled without weakening immutable identity fields.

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
  END IF;
  RETURN NEW;
END;
$$;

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
  JOIN public.investigations i ON i.id = j.investigation_id
  WHERE j.job_type = ANY(p_job_types)
    AND j.owner_editor_id = (v_material->>'editor_profile_id')::uuid
    AND j.attempts < j.max_attempts AND j.cancel_requested_at IS NULL
    AND j.available_at <= now()
    AND (j.state = 'created' OR (j.state IN ('leased', 'running') AND j.lease_expires_at <= now()))
    AND c.status = 'active' AND c.execution_mode = 'local_companion'
    AND c.local_device_id = p_device_id AND c.investigation_id = j.investigation_id
    AND i.encryption_mode = 'server_searchable'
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

CREATE OR REPLACE FUNCTION public.newsroom_companion_assert_job(
  p_device_id uuid,
  p_job_id uuid,
  p_lease_token text
) RETURNS public.newsroom_jobs
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
BEGIN
  PERFORM public.newsroom_companion_auth_material(p_device_id);
  SELECT j.* INTO v_job
  FROM public.newsroom_jobs j
  JOIN public.connector_accounts c ON c.id = (j.input->>'connector_id')::uuid
  JOIN public.investigations i ON i.id = j.investigation_id
  WHERE j.id = p_job_id AND j.job_type IN ('connector_browse', 'connector_sync')
    AND j.state IN ('leased', 'running')
    AND j.lease_owner = 'device:' || p_device_id::text AND j.lease_expires_at > now()
    AND j.lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token)
    AND c.local_device_id = p_device_id AND c.status = 'active'
    AND c.execution_mode = 'local_companion' AND c.investigation_id = j.investigation_id
    AND i.encryption_mode = 'server_searchable';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'companion job capability is unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN v_job;
END;
$$;
