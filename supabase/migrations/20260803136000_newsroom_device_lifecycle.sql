-- Owner-visible device lifecycle and companion lease heartbeat.

CREATE OR REPLACE FUNCTION public.limit_editor_devices()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('pending', 'active') AND (
    SELECT count(*) FROM public.editor_devices
    WHERE editor_profile_id = NEW.editor_profile_id AND status IN ('pending', 'active')
  ) >= 10 THEN
    RAISE EXCEPTION 'editor device limit reached' USING ERRCODE = '54000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER editor_device_limit_guard
  BEFORE INSERT ON public.editor_devices
  FOR EACH ROW EXECUTE FUNCTION public.limit_editor_devices();

CREATE OR REPLACE FUNCTION public.newsroom_device_list(
  p_subject text,
  p_oauth_client_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  RETURN jsonb_build_object('items', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'device_id', d.id, 'key_id', d.key_id, 'fingerprint', d.fingerprint,
      'status', d.status, 'paired_at', d.paired_at, 'last_used_at', d.last_used_at,
      'created_at', d.created_at,
      'active_connector_count', (
        SELECT count(*) FROM public.connector_accounts c
        WHERE c.local_device_id = d.id AND c.status = 'active'
      )
    ) ORDER BY d.created_at DESC)
    FROM public.editor_devices d WHERE d.editor_profile_id = v_editor_id
  ), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_device_revoke(
  p_subject text,
  p_oauth_client_id text,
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
  v_device public.editor_devices%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_job public.newsroom_jobs%ROWTYPE;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_request_hash text;
  v_response jsonb;
  v_connector_count integer := 0;
  v_job_count integer := 0;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  IF length(coalesce(p_idempotency_key, '')) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(
    jsonb_build_object('device_id', p_device_id)::text, 'UTF8'
  ), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'device_revoke'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_device FROM public.editor_devices
  WHERE id = p_device_id AND editor_profile_id = v_editor_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'device is not owned by this editor' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('newsroom.companion_transition', p_device_id::text, true);
  FOR v_job IN
    SELECT j.* FROM public.newsroom_jobs j
    JOIN public.connector_accounts c ON c.id = (j.input->>'connector_id')::uuid
    WHERE c.local_device_id = p_device_id
      AND j.state IN ('created', 'leased', 'running', 'awaiting_review')
    ORDER BY j.created_at, j.id FOR UPDATE OF j
  LOOP
    UPDATE public.newsroom_jobs SET
      state = 'cancelled', cancel_requested_at = now(),
      result = jsonb_build_object('reason', 'device_revoked'),
      progress = jsonb_build_object('stage', 'cancelled'),
      lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
      updated_at = now()
    WHERE id = v_job.id;
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', v_job.id, 'job.cancelled', jsonb_build_object(
      'job_id', v_job.id, 'job_type', v_job.job_type, 'reason', 'device_revoked'
    ));
    PERFORM public.newsroom_append_audit(
      v_job.investigation_id, 'job_cancelled', v_editor_id,
      p_oauth_client_id, p_request_id, 'job', v_job.id,
      jsonb_build_object('job_type', v_job.job_type, 'reason', 'device_revoked')
    );
    v_job_count := v_job_count + 1;
  END LOOP;

  FOR v_connector IN
    SELECT * FROM public.connector_accounts
    WHERE local_device_id = p_device_id AND status <> 'revoked'
    ORDER BY created_at, id FOR UPDATE
  LOOP
    PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
    UPDATE public.connector_accounts SET
      status = 'revoked', revoked_at = now(),
      watch_config = jsonb_build_object('enabled', false),
      version = version + 1, updated_at = now()
    WHERE id = v_connector.id;
    PERFORM set_config('newsroom.connector_mutation', '', true);
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('connector', v_connector.id, 'connector.credential_revocation_requested',
      jsonb_build_object('connector_id', v_connector.id, 'reason', 'device_revoked'));
    PERFORM public.newsroom_append_audit(
      v_connector.investigation_id, 'connector_revoked', v_editor_id,
      p_oauth_client_id, p_request_id, 'connector', v_connector.id,
      jsonb_build_object('reason', 'device_revoked')
    );
    v_connector_count := v_connector_count + 1;
  END LOOP;

  UPDATE public.editor_devices SET status = 'revoked' WHERE id = p_device_id;
  v_response := jsonb_build_object(
    'device_id', p_device_id, 'status', 'revoked',
    'revoked_connectors', v_connector_count, 'cancelled_jobs', v_job_count,
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'device_revoke', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    NULL, 'device_revoked', v_editor_id, p_oauth_client_id, p_request_id,
    'device', p_device_id,
    jsonb_build_object('revoked_connectors', v_connector_count, 'cancelled_jobs', v_job_count)
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_companion_heartbeat(
  p_device_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_progress jsonb,
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.newsroom_companion_assert_job(p_device_id, p_job_id, p_lease_token);
  PERFORM public.newsroom_companion_mark_transition(p_device_id);
  RETURN public.newsroom_worker_heartbeat(
    p_job_id, 'device:' || p_device_id::text, p_lease_token,
    p_progress, p_lease_seconds
  );
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_device_list(text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_device_revoke(text,text,uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_heartbeat(uuid,uuid,text,jsonb,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_device_list(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_device_revoke(text,text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_heartbeat(uuid,uuid,text,jsonb,integer) TO service_role;
