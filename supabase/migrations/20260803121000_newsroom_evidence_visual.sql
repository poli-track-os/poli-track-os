-- Evidence upload allocation, visual workspace, and authorization-bound jobs.

ALTER TABLE public.investigation_evidence_versions
  ADD COLUMN source_type text NOT NULL DEFAULT 'other'
  CHECK (source_type IN (
    'official_registry', 'official_filing', 'parliamentary_declaration',
    'lobby_register', 'procurement_register', 'court_record',
    'sanctions_register', 'reputable_secondary', 'other'
  ));

ALTER TABLE public.investigation_diagram_versions
  ADD COLUMN is_conflict_copy boolean NOT NULL DEFAULT false;

CREATE TABLE public.diagram_evidence_links (
  diagram_version_id       uuid NOT NULL REFERENCES public.investigation_diagram_versions(id) ON DELETE RESTRICT,
  element_id               text NOT NULL CHECK (length(element_id) BETWEEN 1 AND 200),
  target_type              text NOT NULL CHECK (target_type IN ('entity', 'assertion', 'evidence')),
  target_id                uuid NOT NULL,
  locator                  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(locator) = 'object'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (diagram_version_id, element_id, target_type, target_id),
  CHECK (octet_length(locator::text) <= 8192)
);

ALTER TABLE public.diagram_evidence_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diagram_evidence_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.diagram_evidence_links FROM PUBLIC, anon, authenticated;

CREATE TRIGGER diagram_evidence_links_immutable
  BEFORE UPDATE OR DELETE ON public.diagram_evidence_links
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();

CREATE OR REPLACE FUNCTION public.newsroom_evidence_upload_begin(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_idempotency_key text,
  p_metadata jsonb,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_mode text;
  v_evidence_id uuid;
  v_upload_id uuid;
  v_upload_token text;
  v_blob_path text;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:write');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128 OR jsonb_typeof(p_metadata) <> 'object' THEN
    RAISE EXCEPTION 'invalid upload request' USING ERRCODE = '22023';
  END IF;
  IF p_metadata - ARRAY[
    'label', 'sensitivity', 'redistribution_policy', 'retention_policy',
    'ciphertext_sha256', 'plaintext_sha256', 'size_bytes', 'media_type',
    'source_type', 'source_uri', 'source_record_id', 'retrieved_at',
    'observed_at', 'connector_name', 'connector_version', 'parser_version',
    'locators', 'derivation', 'wrapped_key_ref', 'encrypted_provenance'
  ]::text[] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'upload metadata contains unknown fields' USING ERRCODE = '22023';
  END IF;
  SELECT encryption_mode INTO v_mode FROM public.investigations
  WHERE id = p_investigation_id FOR SHARE;
  IF v_mode IS NULL THEN
    RAISE EXCEPTION 'investigation not found' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_metadata->>'ciphertext_sha256', '') !~ '^[0-9a-f]{64}$'
     OR coalesce((p_metadata->>'size_bytes')::bigint, 0) NOT BETWEEN 1 AND 1073741824
     OR length(coalesce(p_metadata->>'label', '')) NOT BETWEEN 1 AND 240
     OR length(coalesce(p_metadata->>'retention_policy', '')) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid upload size, hash, label, or retention policy' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_metadata->>'sensitivity', '') NOT IN ('public', 'restricted', 'confidential', 'source_sensitive')
     OR coalesce(p_metadata->>'redistribution_policy', '') NOT IN ('allowed', 'metadata_only', 'forbidden') THEN
    RAISE EXCEPTION 'invalid evidence policy' USING ERRCODE = '22023';
  END IF;
  IF v_mode = 'server_searchable' AND (
    coalesce(p_metadata->>'plaintext_sha256', '') !~ '^[0-9a-f]{64}$'
    OR coalesce(p_metadata->>'wrapped_key_ref', '') = ''
    OR p_metadata ? 'encrypted_provenance'
  ) THEN
    RAISE EXCEPTION 'server-searchable evidence requires plaintext hash and wrapped key reference'
      USING ERRCODE = '22023';
  END IF;
  IF v_mode = 'end_to_end' AND (
    p_metadata ? 'plaintext_sha256' OR p_metadata ? 'wrapped_key_ref'
    OR coalesce(p_metadata->>'encrypted_provenance', '') = ''
  ) THEN
    RAISE EXCEPTION 'E2EE evidence must not disclose plaintext hash or server key reference'
      USING ERRCODE = '22023';
  END IF;

  v_request_hash := encode(extensions.digest(convert_to(p_metadata::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'evidence_upload_begin'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  INSERT INTO public.investigation_evidence (
    investigation_id, label, sensitivity, redistribution_policy,
    retention_policy, created_by_editor_id
  ) VALUES (
    p_investigation_id, p_metadata->>'label', p_metadata->>'sensitivity',
    p_metadata->>'redistribution_policy', p_metadata->>'retention_policy', v_editor_id
  ) RETURNING id INTO v_evidence_id;
  v_upload_id := gen_random_uuid();
  v_upload_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_blob_path := 'private/' || p_investigation_id::text || '/' || v_evidence_id::text || '/1';
  INSERT INTO public.evidence_uploads (
    id, evidence_id, version, blob_path, upload_token_sha256,
    expected_cipher_sha256, expected_size_bytes, initial_metadata, expires_at
  ) VALUES (
    v_upload_id, v_evidence_id, 1, v_blob_path,
    encode(extensions.digest(convert_to(v_upload_token, 'UTF8'), 'sha256'), 'hex'),
    p_metadata->>'ciphertext_sha256', (p_metadata->>'size_bytes')::bigint,
    p_metadata, now() + interval '15 minutes'
  );
  v_response := jsonb_build_object(
    'upload_id', v_upload_id, 'evidence_id', v_evidence_id, 'version', 1,
    'blob_path', v_blob_path, 'upload_token', v_upload_token,
    'expires_at', now() + interval '15 minutes', 'status', 'uploading',
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'evidence_upload_begin', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'evidence_upload_allocated', v_editor_id, p_oauth_client_id,
    p_request_id, 'evidence', v_evidence_id,
    v_response - ARRAY['upload_token', 'metadata']::text[] || jsonb_build_object(
      'ciphertext_sha256', p_metadata->>'ciphertext_sha256',
      'size_bytes', p_metadata->>'size_bytes'
    )
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_evidence_upload_commit(
  p_subject text,
  p_oauth_client_id text,
  p_upload_id uuid,
  p_upload_token text,
  p_metadata jsonb,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_upload public.evidence_uploads%ROWTYPE;
  v_evidence public.investigation_evidence%ROWTYPE;
  v_mode text;
  v_version_id uuid;
  v_job_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:write');
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'upload_id', p_upload_id, 'metadata', p_metadata
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'evidence_upload_commit'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_upload FROM public.evidence_uploads WHERE id = p_upload_id FOR UPDATE;
  IF NOT FOUND OR v_upload.expires_at <= now() OR v_upload.committed_at IS NOT NULL THEN
    RAISE EXCEPTION 'upload allocation is missing, expired, or already consumed' USING ERRCODE = '22023';
  END IF;
  IF encode(extensions.digest(convert_to(p_upload_token, 'UTF8'), 'sha256'), 'hex') <> v_upload.upload_token_sha256 THEN
    RAISE EXCEPTION 'upload token is invalid' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_evidence FROM public.investigation_evidence WHERE id = v_upload.evidence_id FOR UPDATE;
  PERFORM public.newsroom_require_membership(v_evidence.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT encryption_mode INTO v_mode FROM public.investigations WHERE id = v_evidence.investigation_id;
  IF p_metadata IS DISTINCT FROM v_upload.initial_metadata
     OR p_metadata->>'ciphertext_sha256' <> v_upload.expected_cipher_sha256
     OR (p_metadata->>'size_bytes')::bigint <> v_upload.expected_size_bytes THEN
    RAISE EXCEPTION 'committed upload does not match its allocation' USING ERRCODE = '22000';
  END IF;
  -- The upload remains quarantined. A worker must independently hash and scan
  -- the stored object before setting verification_state=verified.
  INSERT INTO public.investigation_evidence_versions (
    evidence_id, version, encryption_mode, blob_path, plaintext_sha256,
    ciphertext_sha256, size_bytes, media_type, source_type, source_uri,
    source_record_id, retrieved_at, observed_at, connector_name,
    connector_version, parser_version, locators, derivation, wrapped_key_ref,
    encrypted_provenance, created_by_editor_id
  ) VALUES (
    v_evidence.id, v_upload.version, v_mode, v_upload.blob_path,
    CASE WHEN v_mode = 'server_searchable' THEN p_metadata->>'plaintext_sha256' ELSE NULL END,
    p_metadata->>'ciphertext_sha256', (p_metadata->>'size_bytes')::bigint,
    p_metadata->>'media_type', p_metadata->>'source_type', nullif(p_metadata->>'source_uri', ''),
    nullif(p_metadata->>'source_record_id', ''), (p_metadata->>'retrieved_at')::timestamptz,
    nullif(p_metadata->>'observed_at', '')::timestamptz, p_metadata->>'connector_name',
    p_metadata->>'connector_version', nullif(p_metadata->>'parser_version', ''),
    coalesce(p_metadata->'locators', '[]'::jsonb), coalesce(p_metadata->'derivation', '{}'::jsonb),
    CASE WHEN v_mode = 'server_searchable' THEN p_metadata->>'wrapped_key_ref' ELSE NULL END,
    CASE WHEN v_mode = 'end_to_end' THEN p_metadata->>'encrypted_provenance' ELSE NULL END,
    v_editor_id
  ) RETURNING id INTO v_version_id;
  UPDATE public.evidence_uploads SET committed_at = now() WHERE id = p_upload_id;
  UPDATE public.investigation_evidence
  SET current_version = v_upload.version, status = 'quarantined', updated_at = now()
  WHERE id = v_evidence.id;
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (
    v_evidence.investigation_id, v_editor_id, 'evidence_verify',
    jsonb_build_object('evidence_version_id', v_version_id, 'blob_path', v_upload.blob_path),
    p_idempotency_key
  ) RETURNING id INTO v_job_id;
  v_response := jsonb_build_object(
    'evidence_id', v_evidence.id, 'evidence_version_id', v_version_id,
    'version', v_upload.version, 'status', 'quarantined', 'job_id', v_job_id
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (
    v_editor_id, 'evidence_upload_commit', p_idempotency_key,
    v_request_hash, v_response
  );
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('evidence', v_evidence.id, 'evidence.upload_committed', v_response);
  PERFORM public.newsroom_append_audit(
    v_evidence.investigation_id, 'evidence_upload_committed', v_editor_id,
    p_oauth_client_id, p_request_id, 'evidence_version', v_version_id, v_response
  );
  RETURN v_response;
END;
$$;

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
  IF length(p_title) NOT BETWEEN 1 AND 240 OR length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR (v_mode = 'server_searchable' AND num_nonnulls(p_scene_json, p_scene_ciphertext) <> 1)
     OR (v_mode = 'server_searchable' AND p_scene_json IS NULL)
     OR (v_mode = 'end_to_end' AND p_scene_ciphertext IS NULL) THEN
    RAISE EXCEPTION 'diagram payload does not match investigation encryption mode' USING ERRCODE = '22023';
  END IF;
  v_hash := encode(extensions.digest(convert_to(
    CASE WHEN p_scene_json IS NOT NULL THEN p_scene_json::text ELSE p_scene_ciphertext END,
    'UTF8'
  ), 'sha256'), 'hex');
  v_request_hash := encode(extensions.digest(convert_to(
    p_title || '|' || v_hash || '|' || p_investigation_id::text, 'UTF8'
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
    p_investigation_id, p_title, 1, v_editor_id, now() + interval '10 minutes', v_editor_id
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
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR (v_mode = 'server_searchable' AND p_scene_json IS NULL)
     OR (v_mode = 'end_to_end' AND p_scene_ciphertext IS NULL)
     OR num_nonnulls(p_scene_json, p_scene_ciphertext) <> 1 THEN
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
  SELECT coalesce(max(version), 0) + 1 INTO v_next_version
  FROM public.investigation_diagram_versions WHERE diagram_id = p_diagram_id;
  v_is_conflict := v_diagram.current_version <> p_expected_version;
  v_hash := encode(extensions.digest(convert_to(
    CASE WHEN p_scene_json IS NOT NULL THEN p_scene_json::text ELSE p_scene_ciphertext END,
    'UTF8'
  ), 'sha256'), 'hex');
  INSERT INTO public.investigation_diagram_versions (
    diagram_id, version, scene_json, scene_ciphertext, scene_sha256,
    conflict_of_version, is_conflict_copy, created_by_editor_id
  ) VALUES (
    p_diagram_id, v_next_version, p_scene_json, p_scene_ciphertext, v_hash,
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
    'version', v_next_version, 'current_version', v_diagram.current_version,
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

CREATE OR REPLACE FUNCTION public.newsroom_diagram_get(
  p_subject text,
  p_oauth_client_id text,
  p_diagram_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_investigation_id uuid;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:read');
  SELECT investigation_id INTO v_investigation_id FROM public.investigation_diagrams WHERE id = p_diagram_id;
  PERFORM public.newsroom_require_membership(
    v_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  SELECT jsonb_build_object(
    'id', d.id, 'investigation_id', d.investigation_id, 'title', d.title,
    'current_version', d.current_version, 'updated_at', d.updated_at,
    'scene', jsonb_build_object(
      'version_id', v.id, 'version', v.version, 'scene_json', v.scene_json,
      'scene_ciphertext', v.scene_ciphertext, 'scene_sha256', v.scene_sha256
    ),
    'conflicts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'version_id', c.id, 'version', c.version,
        'conflict_of_version', c.conflict_of_version, 'created_at', c.created_at
      ) ORDER BY c.version)
      FROM public.investigation_diagram_versions c
      WHERE c.diagram_id = d.id AND c.is_conflict_copy = true
    ), '[]'::jsonb)
  ) INTO v_result
  FROM public.investigation_diagrams d
  JOIN public.investigation_diagram_versions v
    ON v.diagram_id = d.id AND v.version = d.current_version
  WHERE d.id = p_diagram_id;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_diagram_export(
  p_subject text,
  p_oauth_client_id text,
  p_diagram_id uuid,
  p_format text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_diagram public.investigation_diagrams%ROWTYPE;
  v_job_id uuid;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:read');
  SELECT * INTO v_diagram FROM public.investigation_diagrams WHERE id = p_diagram_id;
  PERFORM public.newsroom_require_membership(
    v_diagram.investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF p_format NOT IN ('svg', 'png') OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'format must be svg or png' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (
    v_diagram.investigation_id, v_editor_id, 'diagram_export',
    jsonb_build_object('diagram_id', p_diagram_id, 'version', v_diagram.current_version, 'format', p_format),
    p_idempotency_key
  )
  ON CONFLICT (owner_editor_id, job_type, idempotency_key) DO UPDATE
  SET updated_at = public.newsroom_jobs.updated_at
  RETURNING id INTO v_job_id;
  v_response := jsonb_build_object('job_id', v_job_id, 'state', 'created');
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job_id, 'diagram.export_requested', v_response);
  PERFORM public.newsroom_append_audit(
    v_diagram.investigation_id, 'diagram_export_requested', v_editor_id,
    p_oauth_client_id, p_request_id, 'diagram', p_diagram_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_job_get(
  p_subject text,
  p_oauth_client_id text,
  p_job_id uuid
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
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'jobs:read');
  SELECT jsonb_build_object(
    'job_id', id, 'job_type', job_type, 'state', state, 'progress', progress,
    'result', result, 'attempts', attempts, 'cancel_requested_at', cancel_requested_at,
    'created_at', created_at, 'updated_at', updated_at
  ) INTO v_result
  FROM public.newsroom_jobs
  WHERE id = p_job_id AND owner_editor_id = v_editor_id;
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'job not found for this principal' USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_job_cancel(
  p_subject text,
  p_oauth_client_id text,
  p_job_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_job public.newsroom_jobs%ROWTYPE;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'jobs:cancel');
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'job_id', p_job_id
  )::text, 'UTF8'), 'sha256'), 'hex');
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
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found for this principal' USING ERRCODE = '42501'; END IF;
  IF v_job.state IN ('completed', 'failed', 'cancelled') THEN
    v_response := jsonb_build_object('job_id', p_job_id, 'state', v_job.state, 'changed', false);
    INSERT INTO public.newsroom_idempotency_records (
      editor_profile_id, operation, idempotency_key, request_sha256, response
    ) VALUES (v_editor_id, 'job_cancel', p_idempotency_key, v_request_hash, v_response);
    RETURN v_response;
  END IF;
  UPDATE public.newsroom_jobs SET cancel_requested_at = now(), updated_at = now()
  WHERE id = p_job_id;
  v_response := jsonb_build_object('job_id', p_job_id, 'state', v_job.state, 'changed', true);
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'job_cancel', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_cancel_requested', v_editor_id, p_oauth_client_id,
    p_request_id, 'job', p_job_id, v_response
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_evidence_upload_begin(text, text, uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_evidence_upload_commit(text, text, uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_create(text, text, uuid, text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_get(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_diagram_export(text, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_job_get(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_job_cancel(text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.newsroom_evidence_upload_begin(text, text, uuid, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_upload_commit(text, text, uuid, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_create(text, text, uuid, text, jsonb, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_get(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_export(text, text, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_job_get(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_job_cancel(text, text, uuid, text, text) TO service_role;

COMMENT ON FUNCTION public.newsroom_evidence_upload_commit(text, text, uuid, text, jsonb, text, text) IS
  'Commits metadata only to quarantine; a worker must independently hash and malware-scan stored ciphertext.';
COMMENT ON FUNCTION public.newsroom_diagram_save(text, text, uuid, bigint, jsonb, text, text, text) IS
  'Saves an accepted version when expected_version matches; otherwise preserves an immutable conflict copy without changing current_version.';
