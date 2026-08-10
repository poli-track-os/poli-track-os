-- Evidence-verification attestations and E2EE membership activation.

CREATE TABLE public.evidence_verification_results (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_version_id      uuid NOT NULL REFERENCES public.investigation_evidence_versions(id) ON DELETE RESTRICT,
  check_type               text NOT NULL CHECK (check_type IN (
                             'ciphertext_sha256', 'plaintext_sha256',
                             'malware_scan', 'mime_validation', 'locator_validation'
                           )),
  passed                   boolean NOT NULL,
  actor_type               text NOT NULL CHECK (actor_type IN ('server_worker', 'local_device')),
  worker_identity          text NOT NULL CHECK (length(worker_identity) BETWEEN 3 AND 240),
  device_id                uuid REFERENCES public.editor_devices(id) ON DELETE RESTRICT,
  signed_result            text,
  input_sha256             text NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  detail                   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  CHECK ((actor_type = 'local_device') = (device_id IS NOT NULL)),
  CHECK ((actor_type = 'local_device') = (signed_result IS NOT NULL)),
  UNIQUE (evidence_version_id, check_type, input_sha256)
);

CREATE TABLE public.e2ee_reencryption_receipts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  target_editor_id         uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  device_id                uuid NOT NULL REFERENCES public.editor_devices(id) ON DELETE RESTRICT,
  envelope_count           integer NOT NULL CHECK (envelope_count >= 0),
  evidence_set_sha256      text NOT NULL CHECK (evidence_set_sha256 ~ '^[0-9a-f]{64}$'),
  signed_receipt           text NOT NULL CHECK (length(signed_receipt) BETWEEN 80 AND 16384),
  submitted_by_editor_id   uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (investigation_id, target_editor_id, device_id, evidence_set_sha256)
);

CREATE INDEX evidence_verification_results_version_idx
  ON public.evidence_verification_results (evidence_version_id, check_type, created_at DESC);
CREATE INDEX e2ee_reencryption_receipts_member_idx
  ON public.e2ee_reencryption_receipts (investigation_id, target_editor_id);

ALTER TABLE public.evidence_verification_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_verification_results FORCE ROW LEVEL SECURITY;
ALTER TABLE public.e2ee_reencryption_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.e2ee_reencryption_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.evidence_verification_results FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.e2ee_reencryption_receipts FROM PUBLIC, anon, authenticated;

CREATE TRIGGER evidence_verification_results_immutable
  BEFORE UPDATE OR DELETE ON public.evidence_verification_results
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();
CREATE TRIGGER e2ee_reencryption_receipts_immutable
  BEFORE UPDATE OR DELETE ON public.e2ee_reencryption_receipts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();

CREATE OR REPLACE FUNCTION public.newsroom_record_evidence_check(
  p_evidence_version_id uuid,
  p_check_type text,
  p_passed boolean,
  p_actor_type text,
  p_worker_identity text,
  p_device_id uuid,
  p_signed_result text,
  p_input_sha256 text,
  p_detail jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_version public.investigation_evidence_versions%ROWTYPE;
  v_required text[];
  v_verified boolean;
BEGIN
  SELECT * INTO v_version FROM public.investigation_evidence_versions
  WHERE id = p_evidence_version_id FOR UPDATE;
  IF NOT FOUND OR p_check_type NOT IN (
    'ciphertext_sha256', 'plaintext_sha256', 'malware_scan', 'mime_validation',
    'locator_validation'
  ) OR p_actor_type NOT IN ('server_worker', 'local_device')
     OR p_input_sha256 !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(p_detail) <> 'object' THEN
    RAISE EXCEPTION 'invalid evidence verification result' USING ERRCODE = '22023';
  END IF;
  IF v_version.encryption_mode = 'server_searchable' AND p_actor_type <> 'server_worker' THEN
    RAISE EXCEPTION 'server-searchable evidence checks require a server worker'
      USING ERRCODE = '42501';
  END IF;
  IF v_version.encryption_mode = 'end_to_end' AND p_check_type IN ('plaintext_sha256', 'malware_scan', 'mime_validation')
     AND (p_actor_type <> 'local_device' OR p_device_id IS NULL OR coalesce(p_signed_result, '') = '') THEN
    RAISE EXCEPTION 'E2EE plaintext checks require a signed local-device result'
      USING ERRCODE = '42501';
  END IF;
  IF p_actor_type = 'local_device' AND NOT EXISTS (
    SELECT 1 FROM public.editor_devices d WHERE d.id = p_device_id AND d.status = 'active'
  ) THEN
    RAISE EXCEPTION 'verification device is not active' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.evidence_verification_results (
    evidence_version_id, check_type, passed, actor_type, worker_identity,
    device_id, signed_result, input_sha256, detail
  ) VALUES (
    p_evidence_version_id, p_check_type, p_passed, p_actor_type,
    p_worker_identity, p_device_id, p_signed_result, p_input_sha256, p_detail
  ) ON CONFLICT (evidence_version_id, check_type, input_sha256) DO NOTHING;

  v_required := ARRAY['ciphertext_sha256', 'malware_scan', 'mime_validation'];
  IF v_version.encryption_mode = 'server_searchable' THEN
    v_required := array_append(v_required, 'plaintext_sha256');
  END IF;
  SELECT NOT EXISTS (
    SELECT 1 FROM unnest(v_required) required(check_type)
    WHERE NOT EXISTS (
      SELECT 1 FROM (
        SELECT DISTINCT ON (r.check_type) r.check_type, r.passed
        FROM public.evidence_verification_results r
        WHERE r.evidence_version_id = p_evidence_version_id
          AND r.check_type = required.check_type
        ORDER BY r.check_type, r.created_at DESC, r.id DESC
      ) latest WHERE latest.passed = true
    )
  ) INTO v_verified;

  IF v_verified AND v_version.verification_state NOT IN ('verified', 'rejected') THEN
    PERFORM set_config('newsroom.evidence_verification_transition', 'allowed', true);
    UPDATE public.investigation_evidence_versions
    SET verification_state = 'verified'
    WHERE id = p_evidence_version_id;
    PERFORM set_config('newsroom.evidence_verification_transition', '', true);
    UPDATE public.investigation_evidence e
    SET status = 'available', updated_at = now()
    WHERE e.id = v_version.evidence_id;
  ELSIF NOT p_passed AND v_version.verification_state NOT IN ('verified', 'rejected') THEN
    PERFORM set_config('newsroom.evidence_verification_transition', 'allowed', true);
    UPDATE public.investigation_evidence_versions
    SET verification_state = 'rejected'
    WHERE id = p_evidence_version_id;
    PERFORM set_config('newsroom.evidence_verification_transition', '', true);
    UPDATE public.investigation_evidence e
    SET status = 'rejected', updated_at = now()
    WHERE e.id = v_version.evidence_id;
  END IF;
  RETURN jsonb_build_object(
    'evidence_version_id', p_evidence_version_id,
    'verification_state', CASE
      WHEN v_verified THEN 'verified'
      WHEN NOT p_passed THEN 'rejected'
      ELSE v_version.verification_state
    END,
    'all_required_checks_passed', v_verified
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_e2ee_envelope_add(
  p_subject text,
  p_oauth_client_id text,
  p_evidence_version_id uuid,
  p_device_id uuid,
  p_age_envelope text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_investigation_id uuid;
  v_target_editor_id uuid;
  v_envelope_id uuid;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:write');
  SELECT e.investigation_id INTO v_investigation_id
  FROM public.investigation_evidence_versions ev
  JOIN public.investigation_evidence e ON e.id = ev.evidence_id
  WHERE ev.id = p_evidence_version_id AND ev.encryption_mode = 'end_to_end';
  IF v_investigation_id IS NULL THEN
    RAISE EXCEPTION 'E2EE evidence version not found' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT editor_profile_id INTO v_target_editor_id
  FROM public.editor_devices WHERE id = p_device_id AND status = 'active';
  IF v_target_editor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.investigation_memberships m
    WHERE m.investigation_id = v_investigation_id
      AND m.editor_profile_id = v_target_editor_id
      AND m.access_state IN ('active', 'pending_reencryption')
  ) OR length(p_age_envelope) NOT BETWEEN 80 AND 16384 THEN
    RAISE EXCEPTION 'envelope target is not an authorized active device' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.evidence_recipient_envelopes (
    evidence_version_id, device_id, age_envelope
  ) VALUES (p_evidence_version_id, p_device_id, p_age_envelope)
  ON CONFLICT (evidence_version_id, device_id, recovery_key_id) DO NOTHING
  RETURNING evidence_version_id INTO v_envelope_id;
  v_response := jsonb_build_object(
    'evidence_version_id', p_evidence_version_id, 'device_id', p_device_id,
    'stored', v_envelope_id IS NOT NULL
  );
  PERFORM public.newsroom_append_audit(
    v_investigation_id, 'e2ee_recipient_envelope_added', v_editor_id,
    p_oauth_client_id, p_request_id, 'evidence_version', p_evidence_version_id,
    v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_e2ee_member_activate(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_target_editor_id uuid,
  p_device_id uuid,
  p_evidence_set_sha256 text,
  p_signed_receipt text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_expected_hash text;
  v_evidence_count integer;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'investigations:members');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner']);
  IF NOT EXISTS (
    SELECT 1 FROM public.investigations i
    JOIN public.investigation_memberships m ON m.investigation_id = i.id
    JOIN public.editor_devices d ON d.editor_profile_id = m.editor_profile_id
    WHERE i.id = p_investigation_id AND i.encryption_mode = 'end_to_end'
      AND m.editor_profile_id = p_target_editor_id
      AND m.access_state = 'pending_reencryption'
      AND d.id = p_device_id AND d.status = 'active'
  ) THEN
    RAISE EXCEPTION 'pending E2EE membership and active target device are required'
      USING ERRCODE = '42501';
  END IF;
  SELECT count(*), encode(extensions.digest(convert_to(
    coalesce(string_agg(ev.id::text || ':' || ev.ciphertext_sha256, ',' ORDER BY ev.id), ''),
    'UTF8'
  ), 'sha256'), 'hex')
  INTO v_evidence_count, v_expected_hash
  FROM public.investigation_evidence_versions ev
  JOIN public.investigation_evidence e ON e.id = ev.evidence_id
  WHERE e.investigation_id = p_investigation_id AND ev.encryption_mode = 'end_to_end';
  IF p_evidence_set_sha256 <> v_expected_hash OR length(p_signed_receipt) NOT BETWEEN 80 AND 16384 THEN
    RAISE EXCEPTION 'E2EE evidence-set receipt is invalid or stale' USING ERRCODE = '22000';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.investigation_evidence_versions ev
    JOIN public.investigation_evidence e ON e.id = ev.evidence_id
    WHERE e.investigation_id = p_investigation_id AND ev.encryption_mode = 'end_to_end'
      AND NOT EXISTS (
        SELECT 1 FROM public.evidence_recipient_envelopes env
        WHERE env.evidence_version_id = ev.id AND env.device_id = p_device_id
      )
  ) THEN
    RAISE EXCEPTION 'historical evidence is missing a recipient envelope for the target device'
      USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.e2ee_reencryption_receipts (
    investigation_id, target_editor_id, device_id, envelope_count,
    evidence_set_sha256, signed_receipt, submitted_by_editor_id
  ) VALUES (
    p_investigation_id, p_target_editor_id, p_device_id, v_evidence_count,
    p_evidence_set_sha256, p_signed_receipt, v_editor_id
  );
  UPDATE public.investigation_memberships
  SET access_state = 'active', granted_at = now()
  WHERE investigation_id = p_investigation_id AND editor_profile_id = p_target_editor_id
    AND access_state = 'pending_reencryption';
  v_response := jsonb_build_object(
    'investigation_id', p_investigation_id, 'editor_profile_id', p_target_editor_id,
    'access_state', 'active', 'envelope_count', v_evidence_count,
    'evidence_set_sha256', p_evidence_set_sha256
  );
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'e2ee_membership_activated', v_editor_id,
    p_oauth_client_id, p_request_id, 'editor_profile', p_target_editor_id,
    v_response
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_record_evidence_check(uuid, text, boolean, text, text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_e2ee_envelope_add(text, text, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_e2ee_member_activate(text, text, uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_record_evidence_check(uuid, text, boolean, text, text, uuid, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_e2ee_envelope_add(text, text, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_e2ee_member_activate(text, text, uuid, uuid, uuid, text, text, text) TO service_role;

COMMENT ON TABLE public.evidence_verification_results IS
  'Immutable check attestations. Evidence becomes verified only after every mode-specific required check has a passing latest result.';
