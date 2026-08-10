-- Bind every internal diagram link to an authorized immutable target and expose
-- only verified, bounded image evidence to the trusted browser renderer.

CREATE OR REPLACE FUNCTION public.newsroom_diagram_reference_set(
  p_investigation_id uuid,
  p_diagram_version_id uuid,
  p_scene_json jsonb,
  p_references jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reference jsonb;
  v_element jsonb;
  v_match text[];
  v_locator jsonb;
  v_target_id uuid;
  v_target_type text;
BEGIN
  IF jsonb_typeof(p_references) <> 'array'
     OR jsonb_array_length(p_references) > 1000
     OR p_scene_json IS NULL THEN
    RAISE EXCEPTION 'invalid diagram references' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_references) <> (
    SELECT count(*) FROM jsonb_array_elements(p_scene_json->'elements') AS item
    WHERE coalesce(item->>'link', '') ~* '^poli-track://'
  ) OR jsonb_array_length(p_references) <> (
    SELECT count(DISTINCT item->>'element_id') FROM jsonb_array_elements(p_references) AS item
  ) THEN
    RAISE EXCEPTION 'diagram references do not match internal scene links' USING ERRCODE = '22023';
  END IF;

  FOR v_reference IN SELECT value FROM jsonb_array_elements(p_references)
  LOOP
    IF jsonb_typeof(v_reference) <> 'object'
       OR v_reference - ARRAY['element_id', 'target_type', 'target_id', 'locator']::text[] <> '{}'::jsonb
       OR coalesce(v_reference->>'element_id', '') !~ '^[A-Za-z0-9_-]{1,100}$'
       OR coalesce(v_reference->>'target_type', '') NOT IN ('entity', 'assertion', 'evidence')
       OR coalesce(v_reference->>'target_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR jsonb_typeof(v_reference->'locator') <> 'object'
       OR octet_length((v_reference->'locator')::text) > 8192 THEN
      RAISE EXCEPTION 'invalid diagram reference' USING ERRCODE = '22023';
    END IF;
    SELECT item INTO v_element
    FROM jsonb_array_elements(p_scene_json->'elements') AS item
    WHERE item->>'id' = v_reference->>'element_id';
    IF v_element IS NULL THEN
      RAISE EXCEPTION 'diagram reference element not found' USING ERRCODE = '22023';
    END IF;
    v_match := regexp_match(
      coalesce(v_element->>'link', ''),
      '^poli-track://(entity|assertion|evidence)/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:\?locator=([A-Za-z0-9._~-]+))?$',
      'i'
    );
    IF v_match IS NULL
       OR lower(v_match[1]) <> v_reference->>'target_type'
       OR lower(v_match[2]) <> lower(v_reference->>'target_id') THEN
      RAISE EXCEPTION 'diagram reference does not match its scene link' USING ERRCODE = '22023';
    END IF;
    v_locator := CASE WHEN v_match[3] IS NULL
      THEN jsonb_build_object('whole_artifact', true)
      ELSE jsonb_build_object('token', v_match[3]) END;
    IF v_reference->'locator' IS DISTINCT FROM v_locator THEN
      RAISE EXCEPTION 'diagram reference locator does not match its scene link' USING ERRCODE = '22023';
    END IF;
    v_target_type := v_reference->>'target_type';
    v_target_id := (v_reference->>'target_id')::uuid;
    IF v_target_type = 'entity' THEN
      IF NOT EXISTS (SELECT 1 FROM public.entities WHERE id = v_target_id) THEN
        RAISE EXCEPTION 'diagram entity reference not found' USING ERRCODE = '22023';
      END IF;
    ELSIF v_target_type = 'assertion' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.published_assertion_versions a
        JOIN public.publication_changesets c ON c.id = a.changeset_id
        WHERE a.id = v_target_id AND c.investigation_id = p_investigation_id
      ) THEN
        RAISE EXCEPTION 'diagram assertion reference denied' USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM public.investigation_evidence_versions ev
        JOIN public.investigation_evidence e ON e.id = ev.evidence_id
        WHERE ev.id = v_target_id AND e.investigation_id = p_investigation_id
          AND (v_element->>'type' <> 'image' OR (
            ev.verification_state = 'verified'
            AND ev.encryption_mode = 'server_searchable'
            AND ev.media_type IN ('image/png', 'image/jpeg', 'image/webp')
          ))
      ) THEN
        RAISE EXCEPTION 'diagram evidence reference denied' USING ERRCODE = '42501';
      END IF;
    END IF;
    INSERT INTO public.diagram_evidence_links (
      diagram_version_id, element_id, target_type, target_id, locator
    ) VALUES (
      p_diagram_version_id, v_reference->>'element_id', v_target_type, v_target_id, v_locator
    );
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_diagram_save(
  p_subject text,
  p_oauth_client_id text,
  p_diagram_id uuid,
  p_expected_version bigint,
  p_scene_json jsonb,
  p_scene_ciphertext text,
  p_references jsonb,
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
     OR jsonb_typeof(p_references) <> 'array'
     OR (v_mode = 'server_searchable' AND p_scene_json IS NULL)
     OR (v_mode = 'end_to_end' AND (p_scene_ciphertext IS NULL OR p_references <> '[]'::jsonb))
     OR (p_scene_ciphertext IS NOT NULL AND octet_length(p_scene_ciphertext) NOT BETWEEN 1 AND 15728640) THEN
    RAISE EXCEPTION 'diagram payload does not match investigation encryption mode' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'diagram_id', p_diagram_id, 'expected_version', p_expected_version,
    'scene_json', p_scene_json, 'scene_ciphertext', p_scene_ciphertext,
    'references', p_references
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
  IF p_scene_json IS NOT NULL THEN
    PERFORM public.newsroom_diagram_reference_set(
      v_diagram.investigation_id, v_version_id, p_scene_json, p_references
    );
  END IF;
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
    'conflict_copy', v_is_conflict, 'scene_sha256', v_hash,
    'reference_count', jsonb_array_length(p_references)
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

CREATE OR REPLACE FUNCTION public.newsroom_diagram_image_candidates(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_limit integer DEFAULT 50
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF p_limit NOT BETWEEN 1 AND 100
     OR (SELECT encryption_mode FROM public.investigations WHERE id = p_investigation_id) <> 'server_searchable' THEN
    RAISE EXCEPTION 'invalid diagram image candidate request' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb))
  INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'evidence_id', e.id, 'evidence_version_id', ev.id, 'version', ev.version,
      'label', e.label, 'media_type', ev.media_type, 'size_bytes', ev.size_bytes,
      'source_type', ev.source_type, 'source_uri', ev.source_uri,
      'source_record_id', ev.source_record_id, 'plaintext_sha256', ev.plaintext_sha256,
      'verification_state', ev.verification_state
    ) AS item, ev.created_at
    FROM public.investigation_evidence e
    JOIN public.investigation_evidence_versions ev
      ON ev.evidence_id = e.id AND ev.version = e.current_version
    WHERE e.investigation_id = p_investigation_id
      AND e.status = 'available' AND ev.verification_state = 'verified'
      AND ev.encryption_mode = 'server_searchable'
      AND ev.media_type IN ('image/png', 'image/jpeg', 'image/webp')
      AND ev.size_bytes <= 10485812
    ORDER BY ev.created_at DESC
    LIMIT p_limit
  ) candidates;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_diagram_image_authorize(
  p_subject text,
  p_oauth_client_id text,
  p_evidence_version_id uuid,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_result jsonb;
  v_investigation_id uuid;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:read');
  SELECT e.investigation_id, jsonb_build_object(
    'evidence_id', e.id, 'evidence_version_id', ev.id, 'blob_path', ev.blob_path,
    'wrapped_key_ref', ev.wrapped_key_ref,
    'encryption_context', ev.derivation->>'envelope_context',
    'plaintext_sha256', ev.plaintext_sha256, 'ciphertext_sha256', ev.ciphertext_sha256,
    'media_type', ev.media_type, 'size_bytes', ev.size_bytes
  ) INTO v_investigation_id, v_result
  FROM public.investigation_evidence_versions ev
  JOIN public.investigation_evidence e ON e.id = ev.evidence_id
  WHERE ev.id = p_evidence_version_id
    AND ev.version = e.current_version AND e.status = 'available'
    AND ev.verification_state = 'verified' AND ev.encryption_mode = 'server_searchable'
    AND ev.media_type IN ('image/png', 'image/jpeg', 'image/webp')
    AND ev.size_bytes <= 10485812
    AND ev.plaintext_sha256 IS NOT NULL AND ev.wrapped_key_ref IS NOT NULL
    AND coalesce(ev.derivation->>'envelope_context', '') ~* '^[0-9a-f-]{36}$';
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'verified diagram image not found' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  PERFORM public.newsroom_append_audit(
    v_investigation_id, 'diagram_image_retrieved', v_editor_id, p_oauth_client_id,
    p_request_id, 'evidence_version', p_evidence_version_id,
    jsonb_build_object('evidence_version_id', p_evidence_version_id,
      'media_type', v_result->>'media_type', 'size_bytes', v_result->>'size_bytes')
  );
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_diagram_reference_set(uuid, uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, text, text)
  FROM service_role;
REVOKE ALL ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, jsonb, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_image_candidates(text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_image_authorize(text, text, uuid, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, jsonb, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_image_candidates(text, text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_image_authorize(text, text, uuid, text)
  TO service_role;

COMMENT ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, jsonb, text, text) IS
  'Save an immutable diagram version and atomically bind every internal link to an authorized target.';
COMMENT ON FUNCTION public.newsroom_diagram_image_candidates(text, text, uuid, integer) IS
  'List current verified image evidence that an authorized newsroom canvas may attach.';
COMMENT ON FUNCTION public.newsroom_diagram_image_authorize(text, text, uuid, text) IS
  'Authorize one bounded verified image decryption; sensitive material remains service-only.';
