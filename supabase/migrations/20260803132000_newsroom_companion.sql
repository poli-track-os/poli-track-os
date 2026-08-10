-- Signed local-companion pairing and capability-bound connector execution.
--
-- The companion never receives table privileges or a database credential. An
-- Edge adapter verifies each Ed25519 signature, then invokes only these
-- object-authorizing functions with the service role.

ALTER TABLE public.device_pairing_challenges
  ADD COLUMN device_id uuid UNIQUE
    REFERENCES public.editor_devices(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX device_pairing_code_global_idx
  ON public.device_pairing_challenges (code_sha256);

CREATE TABLE public.companion_request_nonces (
  device_id uuid NOT NULL REFERENCES public.editor_devices(id) ON DELETE RESTRICT,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{32,128}$'),
  signed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, nonce)
);

ALTER TABLE public.companion_request_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.companion_request_nonces FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.companion_request_nonces FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.connector_accounts
  ADD COLUMN local_device_id uuid
    REFERENCES public.editor_devices(id) ON DELETE RESTRICT;

CREATE INDEX connector_accounts_local_device_idx
  ON public.connector_accounts (local_device_id, status)
  WHERE execution_mode = 'local_companion';

CREATE OR REPLACE FUNCTION public.protect_connector_account_credentials()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'connector accounts are revoked, never deleted' USING ERRCODE = '55000';
  END IF;
  IF current_setting('newsroom.connector_mutation', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'connector accounts are writable only by connector domain transactions'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  IF NEW.investigation_id <> OLD.investigation_id
     OR NEW.connector_type <> OLD.connector_type
     OR NEW.execution_mode <> OLD.execution_mode
     OR NEW.created_by_editor_id <> OLD.created_by_editor_id
     OR NEW.local_root_id IS DISTINCT FROM OLD.local_root_id
     OR (
       NEW.local_device_id IS DISTINCT FROM OLD.local_device_id
       AND NOT (
         OLD.local_device_id IS NULL AND NEW.local_device_id IS NOT NULL
         AND current_setting('newsroom.connector_device_bind', true) = 'allowed'
       )
     ) THEN
    RAISE EXCEPTION 'connector identity, local root, and device binding are immutable'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_device_pairing_begin(
  p_subject text,
  p_oauth_client_id text,
  p_key_id text,
  p_request_public_key text,
  p_age_recipient text,
  p_fingerprint text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_device_id uuid;
  v_challenge_id uuid;
  v_code text;
  v_request_hash text;
  v_response jsonb;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(
    p_subject, p_oauth_client_id, 'connectors:write'
  );
  IF coalesce(p_key_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$'
     OR coalesce(p_request_public_key, '') !~ '^ed25519-spki:[A-Za-z0-9_-]{59,128}$'
     OR coalesce(p_age_recipient, '') !~ '^age1[0-9a-z]{20,100}$'
     OR coalesce(p_fingerprint, '') !~ '^[0-9a-f]{64}$'
     OR length(coalesce(p_idempotency_key, '')) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid device pairing request' USING ERRCODE = '22023';
  END IF;

  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'key_id', p_key_id, 'request_public_key', p_request_public_key,
    'age_recipient', p_age_recipient, 'fingerprint', p_fingerprint
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'device_pairing_begin'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.editor_devices
    WHERE fingerprint = p_fingerprint AND status IN ('pending', 'active')
  ) THEN
    RAISE EXCEPTION 'device fingerprint is already registered' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.editor_devices (
    editor_profile_id, key_id, request_public_key, age_recipient, fingerprint, status
  ) VALUES (
    v_editor_id, p_key_id, p_request_public_key, p_age_recipient, p_fingerprint, 'pending'
  ) RETURNING id INTO v_device_id;

  v_code := encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO public.device_pairing_challenges (
    editor_profile_id, device_id, code_sha256, requested_fingerprint, expires_at
  ) VALUES (
    v_editor_id, v_device_id,
    encode(extensions.digest(convert_to(v_code, 'UTF8'), 'sha256'), 'hex'),
    p_fingerprint, now() + interval '10 minutes'
  ) RETURNING id INTO v_challenge_id;

  v_response := jsonb_build_object(
    'challenge_id', v_challenge_id, 'device_id', v_device_id,
    'pairing_code', v_code, 'fingerprint', p_fingerprint,
    'expires_at', now() + interval '10 minutes', 'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (
    v_editor_id, 'device_pairing_begin', p_idempotency_key, v_request_hash, v_response
  );
  PERFORM public.newsroom_append_audit(
    NULL, 'device_pairing_started', v_editor_id, p_oauth_client_id, p_request_id,
    'device', v_device_id,
    jsonb_build_object('challenge_id', v_challenge_id, 'fingerprint', p_fingerprint)
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_pairing_material(
  p_pairing_code_sha256 text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF coalesce(p_pairing_code_sha256, '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid pairing proof' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'challenge_id', c.id, 'device_id', d.id, 'request_public_key', d.request_public_key,
    'fingerprint', d.fingerprint, 'expires_at', c.expires_at
  ) INTO v_result
  FROM public.device_pairing_challenges c
  JOIN public.editor_devices d ON d.id = c.device_id
  WHERE c.code_sha256 = p_pairing_code_sha256
    AND c.consumed_at IS NULL AND c.expires_at > now() AND d.status = 'pending';
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'invalid pairing proof' USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_pairing_complete(
  p_pairing_code_sha256 text,
  p_device_id uuid,
  p_fingerprint text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_challenge public.device_pairing_challenges%ROWTYPE;
  v_device public.editor_devices%ROWTYPE;
  v_challenge_found boolean;
  v_device_found boolean;
BEGIN
  SELECT * INTO v_challenge FROM public.device_pairing_challenges
  WHERE code_sha256 = p_pairing_code_sha256 FOR UPDATE;
  v_challenge_found := FOUND;
  SELECT * INTO v_device FROM public.editor_devices WHERE id = p_device_id FOR UPDATE;
  v_device_found := FOUND;
  IF NOT v_challenge_found OR NOT v_device_found
     OR v_challenge.device_id IS DISTINCT FROM p_device_id
     OR v_challenge.requested_fingerprint IS DISTINCT FROM p_fingerprint
     OR v_challenge.consumed_at IS NOT NULL OR v_challenge.expires_at <= now()
     OR v_device.status <> 'pending' OR v_device.fingerprint <> p_fingerprint THEN
    RAISE EXCEPTION 'invalid pairing proof' USING ERRCODE = '42501';
  END IF;
  UPDATE public.device_pairing_challenges SET consumed_at = now() WHERE id = v_challenge.id;
  UPDATE public.editor_devices SET status = 'active', paired_at = now(), last_used_at = now()
  WHERE id = p_device_id;
  PERFORM public.newsroom_append_audit(
    NULL, 'device_paired', v_device.editor_profile_id, 'companion:' || p_device_id::text,
    p_request_id, 'device', p_device_id,
    jsonb_build_object('challenge_id', v_challenge.id, 'fingerprint', p_fingerprint)
  );
  RETURN jsonb_build_object(
    'device_id', p_device_id, 'status', 'active', 'fingerprint', p_fingerprint
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_auth_material(
  p_device_id uuid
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
    'device_id', d.id, 'editor_profile_id', d.editor_profile_id,
    'request_public_key', d.request_public_key, 'fingerprint', d.fingerprint
  ) INTO v_result
  FROM public.editor_devices d
  JOIN public.editor_profiles ep ON ep.id = d.editor_profile_id
  WHERE d.id = p_device_id AND d.status = 'active'
    AND ep.disabled = false AND ep.mfa_state = 'active'
    AND (ep.expires_at IS NULL OR ep.expires_at > now());
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'active paired device is required' USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_request_accept(
  p_device_id uuid,
  p_nonce text,
  p_signed_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_material jsonb;
BEGIN
  v_material := public.newsroom_companion_auth_material(p_device_id);
  IF coalesce(p_nonce, '') !~ '^[A-Za-z0-9_-]{32,128}$'
     OR p_signed_at IS NULL
     OR p_signed_at < clock_timestamp() - interval '5 minutes'
     OR p_signed_at > clock_timestamp() + interval '1 minute' THEN
    RAISE EXCEPTION 'stale or invalid companion request' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.companion_request_nonces (device_id, nonce, signed_at)
  VALUES (p_device_id, p_nonce, p_signed_at);
  UPDATE public.editor_devices SET last_used_at = now() WHERE id = p_device_id;
  RETURN jsonb_build_object('device_id', p_device_id, 'accepted', true);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'companion request was replayed' USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_connector_authorize_bound(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_connector_type text,
  p_execution_mode text,
  p_pkce_code_challenge text,
  p_display_name text,
  p_local_root_id text,
  p_selected_remote_ids text[],
  p_device_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_device_editor_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_connector_id uuid;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  IF p_execution_mode = 'local_companion' THEN
    SELECT editor_profile_id INTO v_device_editor_id FROM public.editor_devices
    WHERE id = p_device_id AND status = 'active';
    IF v_device_editor_id IS DISTINCT FROM v_editor_id THEN
      RAISE EXCEPTION 'local connector requires this editor''s active paired device'
        USING ERRCODE = '42501';
    END IF;
  ELSIF p_device_id IS NOT NULL THEN
    RAISE EXCEPTION 'server connector cannot be bound to a local device' USING ERRCODE = '22023';
  END IF;

  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'investigation_id', p_investigation_id, 'connector_type', p_connector_type,
    'execution_mode', p_execution_mode, 'pkce_code_challenge', p_pkce_code_challenge,
    'display_name', p_display_name, 'local_root_id', p_local_root_id,
    'selected_remote_ids', to_jsonb(coalesce(p_selected_remote_ids, '{}')),
    'device_id', p_device_id
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'connector_authorize_bound'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  v_response := public.newsroom_connector_authorize(
    p_subject, p_oauth_client_id, p_investigation_id, p_connector_type,
    p_execution_mode, p_pkce_code_challenge, p_display_name, p_local_root_id,
    p_selected_remote_ids, p_idempotency_key, p_request_id
  );
  v_connector_id := (v_response->>'connector_id')::uuid;
  IF p_execution_mode = 'local_companion' THEN
    PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
    PERFORM set_config('newsroom.connector_device_bind', 'allowed', true);
    UPDATE public.connector_accounts SET local_device_id = p_device_id
    WHERE id = v_connector_id AND local_device_id IS NULL;
    PERFORM set_config('newsroom.connector_device_bind', '', true);
    PERFORM set_config('newsroom.connector_mutation', '', true);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'connector device binding failed' USING ERRCODE = '42501';
    END IF;
  END IF;
  v_response := v_response || jsonb_build_object('device_id', p_device_id);
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (
    v_editor_id, 'connector_authorize_bound', p_idempotency_key, v_request_hash, v_response
  );
  RETURN v_response;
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
  WHERE j.id = p_job_id AND j.job_type IN ('connector_browse', 'connector_sync')
    AND j.state IN ('leased', 'running')
    AND j.lease_owner = 'device:' || p_device_id::text AND j.lease_expires_at > now()
    AND j.lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token)
    AND c.local_device_id = p_device_id AND c.status = 'active'
    AND c.execution_mode = 'local_companion' AND c.investigation_id = j.investigation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'companion job capability is unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN v_job;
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
    'local_root_id', v_connector.local_root_id, 'investigation_id', v_job.investigation_id,
    'investigation_slug', v_slug, 'direction', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.direction END,
    'plan_id', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.id END,
    'plan_hash', CASE WHEN v_job.job_type = 'connector_sync' THEN v_plan.plan_hash END,
    'query', CASE WHEN v_job.job_type = 'connector_browse' THEN v_job.input->'input' ELSE NULL END,
    'items', v_items
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_start(
  p_device_id uuid, p_job_id uuid, p_lease_token text, p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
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
  RETURN public.newsroom_worker_fail(
    p_job_id, 'device:' || p_device_id::text, p_lease_token,
    p_error, p_retryable, p_retry_delay_seconds
  );
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_connector_authorize(
  text, text, uuid, text, text, text, text, text, text[], text, text
) FROM service_role;

REVOKE ALL ON FUNCTION public.newsroom_device_pairing_begin(text,text,text,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_pairing_material(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_pairing_complete(text,uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_auth_material(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_request_accept(uuid,text,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_connector_authorize_bound(text,text,uuid,text,text,text,text,text,text[],uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_lease(uuid,text[],integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_assert_job(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_job_context(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_start(uuid,uuid,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_complete(uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_fail(uuid,uuid,text,jsonb,boolean,integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.newsroom_device_pairing_begin(text,text,text,text,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_pairing_material(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_pairing_complete(text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_auth_material(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_request_accept(uuid,text,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_connector_authorize_bound(text,text,uuid,text,text,text,text,text,text[],uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_lease(uuid,text[],integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_job_context(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_start(uuid,uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_complete(uuid,uuid,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_fail(uuid,uuid,text,jsonb,boolean,integer) TO service_role;

COMMENT ON TABLE public.companion_request_nonces IS
  'Replay ledger for short-lived Ed25519-authenticated local companion requests.';
COMMENT ON FUNCTION public.newsroom_connector_authorize_bound(text,text,uuid,text,text,text,text,text,text[],uuid,text,text) IS
  'The only runtime connector authorization path; local connectors are immutably bound to an active device.';
