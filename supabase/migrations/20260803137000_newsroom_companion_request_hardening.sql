-- Bound the signed-request replay ledger and keep one-use pairing material out
-- of durable idempotency responses.

CREATE INDEX companion_request_nonces_created_idx
  ON public.companion_request_nonces (created_at);

UPDATE public.newsroom_idempotency_records
SET response = (response - 'pairing_code') || jsonb_build_object('pairing_code_available', false)
WHERE operation = 'device_pairing_begin' AND response ? 'pairing_code';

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
  v_persisted_response jsonb;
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
    'pairing_code', v_code, 'pairing_code_available', true,
    'fingerprint', p_fingerprint,
    'expires_at', now() + interval '10 minutes', 'idempotent_replay', false
  );
  v_persisted_response := (v_response - 'pairing_code')
    || jsonb_build_object('pairing_code_available', false);
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (
    v_editor_id, 'device_pairing_begin', p_idempotency_key, v_request_hash,
    v_persisted_response
  );
  PERFORM public.newsroom_append_audit(
    NULL, 'device_pairing_started', v_editor_id, p_oauth_client_id, p_request_id,
    'device', v_device_id,
    jsonb_build_object('challenge_id', v_challenge_id, 'fingerprint', p_fingerprint)
  );
  RETURN v_response;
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
  DELETE FROM public.companion_request_nonces
  WHERE created_at < clock_timestamp() - interval '10 minutes';
  INSERT INTO public.companion_request_nonces (device_id, nonce, signed_at)
  VALUES (p_device_id, p_nonce, p_signed_at);
  UPDATE public.editor_devices SET last_used_at = now() WHERE id = p_device_id;
  RETURN jsonb_build_object('device_id', p_device_id, 'accepted', true);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'companion request was replayed' USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_device_pairing_begin(text,text,text,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_companion_request_accept(uuid,text,timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_device_pairing_begin(text,text,text,text,text,text,text,text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_companion_request_accept(uuid,text,timestamptz)
  TO service_role;

COMMENT ON TABLE public.companion_request_nonces IS
  'Short replay-prevention ledger. Rows older than the authorization window are pruned by accepted requests.';
