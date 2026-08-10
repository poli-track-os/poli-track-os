-- Initial server-searchable scenes must pass the same immutable-reference
-- authorization and projection boundary as every later saved version.

CREATE OR REPLACE FUNCTION public.newsroom_diagram_create(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_title text,
  p_scene_json jsonb,
  p_scene_ciphertext text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_mode text;
  v_title text := btrim(p_title);
  v_diagram_id uuid;
  v_version_id uuid;
  v_hash text;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:write');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT encryption_mode INTO v_mode FROM public.investigations WHERE id = p_investigation_id;
  IF v_mode NOT IN ('server_searchable', 'end_to_end')
     OR length(v_title) NOT BETWEEN 1 AND 240
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR num_nonnulls(p_scene_json, p_scene_ciphertext) <> 1
     OR (v_mode = 'server_searchable' AND p_scene_json IS NULL)
     OR (v_mode = 'end_to_end' AND p_scene_ciphertext IS NULL)
     OR (p_scene_ciphertext IS NOT NULL AND octet_length(p_scene_ciphertext) NOT BETWEEN 1 AND 15728640) THEN
    RAISE EXCEPTION 'diagram payload does not match investigation encryption mode' USING ERRCODE = '22023';
  END IF;
  v_hash := encode(extensions.digest(convert_to(
    CASE WHEN p_scene_json IS NOT NULL THEN p_scene_json::text ELSE p_scene_ciphertext END,
    'UTF8'
  ), 'sha256'), 'hex');
  v_request_hash := encode(extensions.digest(convert_to(
    v_title || '|' || v_hash || '|' || p_investigation_id::text, 'UTF8'
  ), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'diagram_create'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  INSERT INTO public.investigation_diagrams (
    investigation_id, title, current_version, active_editor_id,
    editor_lease_expires_at, created_by_editor_id
  ) VALUES (
    p_investigation_id, v_title, 1, v_editor_id, now() + interval '10 minutes', v_editor_id
  ) RETURNING id INTO v_diagram_id;
  INSERT INTO public.investigation_diagram_versions (
    diagram_id, version, scene_json, scene_ciphertext, scene_sha256, created_by_editor_id
  ) VALUES (v_diagram_id, 1, p_scene_json, p_scene_ciphertext, v_hash, v_editor_id)
  RETURNING id INTO v_version_id;
  IF p_scene_json IS NOT NULL THEN
    -- Creation intentionally has no separate reference payload. Therefore an
    -- initial scene may contain ordinary shapes and safe external links, but
    -- all internal evidence/entity/assertion links must be added by a later
    -- versioned save carrying the exact reference set.
    PERFORM public.newsroom_diagram_reference_set(
      p_investigation_id, v_version_id, p_scene_json, '[]'::jsonb
    );
  END IF;
  v_response := jsonb_build_object(
    'diagram_id', v_diagram_id, 'diagram_version_id', v_version_id,
    'version', 1, 'scene_sha256', v_hash, 'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'diagram_create', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('diagram', v_diagram_id, 'diagram.created', v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'diagram_created', v_editor_id, p_oauth_client_id,
    p_request_id, 'diagram', v_diagram_id, v_response
  );
  RETURN v_response;
END;
$$;

COMMENT ON FUNCTION public.newsroom_diagram_create(text, text, uuid, text, jsonb, text, text, text) IS
  'Creates a versioned canvas; initial server scenes cannot bypass immutable internal-reference authorization.';
