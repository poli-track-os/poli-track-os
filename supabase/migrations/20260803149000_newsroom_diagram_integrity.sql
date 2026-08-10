-- Bind diagram lineage, conflict inspection, and browser-rendered derivatives to
-- exact immutable scene versions. E2EE scenes and exports remain local-only.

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

CREATE OR REPLACE FUNCTION public.newsroom_diagram_save(
  p_subject text,
  p_oauth_client_id text,
  p_diagram_id uuid,
  p_expected_version bigint,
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
  v_diagram public.investigation_diagrams%ROWTYPE;
  v_mode text;
  v_parent_version_id uuid;
  v_next_version bigint;
  v_version_id uuid;
  v_is_conflict boolean;
  v_hash text;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:write');
  SELECT * INTO v_diagram FROM public.investigation_diagrams WHERE id = p_diagram_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'diagram not found' USING ERRCODE = '22023'; END IF;
  PERFORM public.newsroom_require_membership(v_diagram.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT encryption_mode INTO v_mode FROM public.investigations WHERE id = v_diagram.investigation_id;
  IF p_expected_version <= 0
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR num_nonnulls(p_scene_json, p_scene_ciphertext) <> 1
     OR (v_mode = 'server_searchable' AND p_scene_json IS NULL)
     OR (v_mode = 'end_to_end' AND p_scene_ciphertext IS NULL)
     OR (p_scene_ciphertext IS NOT NULL AND octet_length(p_scene_ciphertext) NOT BETWEEN 1 AND 15728640) THEN
    RAISE EXCEPTION 'diagram payload does not match investigation encryption mode' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'diagram_id', p_diagram_id, 'expected_version', p_expected_version,
    'scene_json', p_scene_json, 'scene_ciphertext', p_scene_ciphertext
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'diagram_save'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  IF v_diagram.active_editor_id IS DISTINCT FROM v_editor_id
     AND v_diagram.editor_lease_expires_at > now() THEN
    RAISE EXCEPTION 'diagram has an active editor lease' USING ERRCODE = '55P03';
  END IF;
  SELECT id INTO v_parent_version_id
  FROM public.investigation_diagram_versions
  WHERE diagram_id = p_diagram_id AND version = p_expected_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'diagram base version not found' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_next_version
  FROM public.investigation_diagram_versions WHERE diagram_id = p_diagram_id;
  v_is_conflict := v_diagram.current_version <> p_expected_version;
  v_hash := encode(extensions.digest(convert_to(
    CASE WHEN p_scene_json IS NOT NULL THEN p_scene_json::text ELSE p_scene_ciphertext END,
    'UTF8'
  ), 'sha256'), 'hex');
  INSERT INTO public.investigation_diagram_versions (
    diagram_id, version, parent_version_id, scene_json, scene_ciphertext, scene_sha256,
    conflict_of_version, is_conflict_copy, created_by_editor_id
  ) VALUES (
    p_diagram_id, v_next_version, v_parent_version_id, p_scene_json, p_scene_ciphertext, v_hash,
    CASE WHEN v_is_conflict THEN p_expected_version ELSE NULL END,
    v_is_conflict, v_editor_id
  ) RETURNING id INTO v_version_id;
  IF NOT v_is_conflict THEN
    UPDATE public.investigation_diagrams
    SET current_version = v_next_version, active_editor_id = v_editor_id,
        editor_lease_expires_at = now() + interval '10 minutes', updated_at = now()
    WHERE id = p_diagram_id;
  END IF;
  v_response := jsonb_build_object(
    'diagram_id', p_diagram_id, 'diagram_version_id', v_version_id,
    'version', v_next_version,
    'current_version', CASE WHEN v_is_conflict THEN v_diagram.current_version ELSE v_next_version END,
    'conflict_copy', v_is_conflict, 'scene_sha256', v_hash
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'diagram_save', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('diagram', p_diagram_id,
    CASE WHEN v_is_conflict THEN 'diagram.conflict_copy_created' ELSE 'diagram.saved' END,
    v_response);
  PERFORM public.newsroom_append_audit(
    v_diagram.investigation_id,
    CASE WHEN v_is_conflict THEN 'diagram_conflict_copy_created' ELSE 'diagram_saved' END,
    v_editor_id, p_oauth_client_id, p_request_id, 'diagram_version', v_version_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_diagram_get_version(
  p_subject text,
  p_oauth_client_id text,
  p_diagram_id uuid,
  p_version bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_diagram public.investigation_diagrams%ROWTYPE;
  v_selected_version bigint;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:read');
  SELECT * INTO v_diagram FROM public.investigation_diagrams WHERE id = p_diagram_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'diagram not found' USING ERRCODE = '22023'; END IF;
  PERFORM public.newsroom_require_membership(
    v_diagram.investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  v_selected_version := coalesce(p_version, v_diagram.current_version);
  IF v_selected_version <= 0 THEN
    RAISE EXCEPTION 'invalid diagram version' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object(
    'id', d.id, 'investigation_id', d.investigation_id, 'title', d.title,
    'current_version', d.current_version, 'updated_at', d.updated_at,
    'has_conflicts', EXISTS (
      SELECT 1 FROM public.investigation_diagram_versions cv
      WHERE cv.diagram_id = d.id AND cv.is_conflict_copy = true
    ),
    'scene', jsonb_build_object(
      'version_id', v.id, 'version', v.version, 'parent_version_id', v.parent_version_id,
      'is_conflict_copy', v.is_conflict_copy, 'conflict_of_version', v.conflict_of_version,
      'scene_json', v.scene_json, 'scene_ciphertext', v.scene_ciphertext,
      'scene_sha256', v.scene_sha256, 'created_at', v.created_at
    ),
    'conflicts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'version_id', c.id, 'version', c.version, 'scene_sha256', c.scene_sha256,
        'conflict_of_version', c.conflict_of_version,
        'created_by_name', creator.public_name, 'created_at', c.created_at
      ) ORDER BY c.version)
      FROM public.investigation_diagram_versions c
      JOIN public.editor_profiles creator ON creator.id = c.created_by_editor_id
      WHERE c.diagram_id = d.id AND c.is_conflict_copy = true
    ), '[]'::jsonb)
  ) INTO v_result
  FROM public.investigation_diagrams d
  JOIN public.investigation_diagram_versions v
    ON v.diagram_id = d.id AND v.version = v_selected_version
  WHERE d.id = p_diagram_id;
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'diagram version not found' USING ERRCODE = '22023';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_diagram_export(
  p_subject text,
  p_oauth_client_id text,
  p_diagram_id uuid,
  p_format text,
  p_expected_version bigint,
  p_expected_scene_sha256 text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_diagram public.investigation_diagrams%ROWTYPE;
  v_scene public.investigation_diagram_versions%ROWTYPE;
  v_mode text;
  v_job_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:read');
  SELECT * INTO v_diagram FROM public.investigation_diagrams WHERE id = p_diagram_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'diagram not found' USING ERRCODE = '22023'; END IF;
  PERFORM public.newsroom_require_membership(
    v_diagram.investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  SELECT encryption_mode INTO v_mode FROM public.investigations WHERE id = v_diagram.investigation_id;
  IF v_mode = 'end_to_end' THEN
    RAISE EXCEPTION 'E2EE diagram exports must run in the local companion' USING ERRCODE = '0A000';
  END IF;
  IF p_format NOT IN ('svg', 'png')
     OR p_expected_version <= 0
     OR p_expected_scene_sha256 !~ '^[0-9a-f]{64}$'
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid diagram export request' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'diagram_id', p_diagram_id, 'format', p_format,
    'expected_version', p_expected_version,
    'expected_scene_sha256', p_expected_scene_sha256
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'diagram_export'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_scene
  FROM public.investigation_diagram_versions
  WHERE diagram_id = p_diagram_id AND version = v_diagram.current_version;
  IF p_expected_version <> v_diagram.current_version
     OR p_expected_scene_sha256 <> v_scene.scene_sha256 THEN
    RAISE EXCEPTION 'diagram changed before export authorization' USING ERRCODE = '40001';
  END IF;
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (
    v_diagram.investigation_id, v_editor_id, 'diagram_export',
    jsonb_build_object(
      'diagram_id', p_diagram_id, 'version', v_scene.version,
      'scene_sha256', v_scene.scene_sha256, 'format', p_format,
      'renderer', 'trusted_browser_excalidraw'
    ), p_idempotency_key
  ) RETURNING id INTO v_job_id;
  v_response := jsonb_build_object(
    'job_id', v_job_id, 'state', 'created', 'diagram_id', p_diagram_id,
    'version', v_scene.version, 'scene_sha256', v_scene.scene_sha256,
    'format', p_format, 'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'diagram_export', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job_id, 'diagram.export_authorized', v_response);
  PERFORM public.newsroom_append_audit(
    v_diagram.investigation_id, 'diagram_export_authorized', v_editor_id,
    p_oauth_client_id, p_request_id, 'diagram', p_diagram_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_diagram_export_complete(
  p_subject text,
  p_oauth_client_id text,
  p_job_id uuid,
  p_export_sha256 text,
  p_size_bytes bigint,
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
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:read');
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.owner_editor_id <> v_editor_id OR v_job.job_type <> 'diagram_export' THEN
    RAISE EXCEPTION 'diagram export job denied' USING ERRCODE = '42501';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_job.investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF p_export_sha256 !~ '^[0-9a-f]{64}$'
     OR p_size_bytes NOT BETWEEN 1 AND 26214400
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid diagram export completion' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'job_id', p_job_id, 'export_sha256', p_export_sha256, 'size_bytes', p_size_bytes
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'diagram_export_complete'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  IF v_job.state <> 'created' THEN
    RAISE EXCEPTION 'diagram export job is no longer completable' USING ERRCODE = '40001';
  END IF;
  v_response := jsonb_build_object(
    'job_id', v_job.id, 'state', 'completed',
    'diagram_id', v_job.input->>'diagram_id',
    'version', (v_job.input->>'version')::bigint,
    'scene_sha256', v_job.input->>'scene_sha256',
    'format', v_job.input->>'format',
    'export_sha256', p_export_sha256, 'size_bytes', p_size_bytes,
    'idempotent_replay', false
  );
  UPDATE public.newsroom_jobs
  SET state = 'completed', result = v_response - 'idempotent_replay',
      progress = jsonb_build_object('stage', 'completed', 'renderer', 'trusted_browser_excalidraw'),
      updated_at = now()
  WHERE id = v_job.id;
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'diagram_export_complete', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job.id, 'diagram.export_completed', v_response - 'idempotent_replay');
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'diagram_export_completed', v_editor_id,
    p_oauth_client_id, p_request_id, 'job', v_job.id, v_response - 'idempotent_replay'
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_diagram_get_version(text, text, uuid, bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_export(text, text, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_diagram_export(text, text, uuid, text, bigint, text, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_export_complete(text, text, uuid, text, bigint, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_get_version(text, text, uuid, bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_export(text, text, uuid, text, bigint, text, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_export_complete(text, text, uuid, text, bigint, text, text)
  TO service_role;

COMMENT ON FUNCTION public.newsroom_diagram_get_version(text, text, uuid, bigint) IS
  'Retrieves one authorized accepted or immutable conflict-copy scene version with bounded conflict metadata.';
COMMENT ON FUNCTION public.newsroom_diagram_export(text, text, uuid, text, bigint, text, text, text) IS
  'Authorizes a trusted browser derivative only for the exact current server-searchable scene version and hash.';
COMMENT ON FUNCTION public.newsroom_diagram_export_complete(text, text, uuid, text, bigint, text, text) IS
  'Completes one exact browser-rendered diagram derivative with immutable hash, size, version, audit, and outbox metadata.';
