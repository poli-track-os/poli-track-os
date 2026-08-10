-- Bounded newsroom reads and asynchronous analysis job entry points.

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('newsroom-evidence', 'newsroom-evidence', false, 1073741824)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit;

CREATE TABLE public.investigation_text_chunks (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_version_id      uuid NOT NULL REFERENCES public.investigation_evidence_versions(id) ON DELETE RESTRICT,
  parser_version           text NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 64),
  chunk_index              integer NOT NULL CHECK (chunk_index BETWEEN 0 AND 1000000),
  content                  text NOT NULL CHECK (length(content) BETWEEN 1 AND 32000),
  locator                  jsonb NOT NULL CHECK (jsonb_typeof(locator) = 'object'),
  search_vector            tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evidence_version_id, parser_version, chunk_index),
  CHECK (octet_length(locator::text) <= 8192)
);

CREATE INDEX investigation_text_chunks_search_idx
  ON public.investigation_text_chunks USING gin (search_vector);
CREATE INDEX investigation_text_chunks_evidence_idx
  ON public.investigation_text_chunks (evidence_version_id, chunk_index);

ALTER TABLE public.investigation_text_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.investigation_text_chunks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.investigation_text_chunks FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.protect_newsroom_text_chunk()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'text chunks are immutable' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.investigation_evidence_versions ev
    WHERE ev.id = NEW.evidence_version_id
      AND ev.encryption_mode = 'server_searchable'
      AND ev.verification_state = 'verified'
  ) THEN
    RAISE EXCEPTION 'only verified server-searchable evidence may be indexed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER newsroom_text_chunk_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.investigation_text_chunks
  FOR EACH ROW EXECUTE FUNCTION public.protect_newsroom_text_chunk();

CREATE OR REPLACE FUNCTION public.newsroom_list_investigations(
  p_subject text,
  p_oauth_client_id text,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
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
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'investigations:read');
  IF p_limit NOT BETWEEN 1 AND 100 OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'invalid pagination' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object(
    'items', coalesce(jsonb_agg(item ORDER BY item->>'updated_at' DESC), '[]'::jsonb),
    'limit', p_limit, 'offset', p_offset
  ) INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'id', i.id, 'slug', i.slug, 'title', i.title, 'summary', i.summary,
      'encryption_mode', i.encryption_mode, 'status', i.status,
      'version', i.version, 'role', m.role, 'updated_at', i.updated_at
    ) AS item
    FROM public.investigations i
    JOIN public.investigation_memberships m ON m.investigation_id = i.id
    WHERE m.editor_profile_id = v_editor_id AND m.access_state = 'active'
      AND (m.expires_at IS NULL OR m.expires_at > now())
    ORDER BY i.updated_at DESC, i.id
    LIMIT p_limit OFFSET p_offset
  ) rows;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_evidence_get(
  p_subject text,
  p_oauth_client_id text,
  p_evidence_id uuid,
  p_version bigint DEFAULT NULL,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_evidence public.investigation_evidence%ROWTYPE;
  v_result jsonb;
  v_version_id uuid;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:read');
  SELECT * INTO v_evidence FROM public.investigation_evidence WHERE id = p_evidence_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'evidence not found' USING ERRCODE = '22023'; END IF;
  PERFORM public.newsroom_require_membership(
    v_evidence.investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  SELECT ev.id, jsonb_build_object(
    'id', e.id, 'investigation_id', e.investigation_id, 'label', e.label,
    'sensitivity', e.sensitivity, 'redistribution_policy', e.redistribution_policy,
    'retention_policy', e.retention_policy, 'status', e.status,
    'version', ev.version, 'evidence_version_id', ev.id,
    'encryption_mode', ev.encryption_mode, 'blob_path', ev.blob_path,
    'ciphertext_sha256', ev.ciphertext_sha256, 'size_bytes', ev.size_bytes,
    'media_type', ev.media_type, 'source_type', ev.source_type,
    'source_uri', ev.source_uri, 'source_record_id', ev.source_record_id,
    'retrieved_at', ev.retrieved_at, 'observed_at', ev.observed_at,
    'connector_name', ev.connector_name, 'connector_version', ev.connector_version,
    'locators', ev.locators, 'verification_state', ev.verification_state,
    'recipient_envelopes', CASE WHEN ev.encryption_mode = 'end_to_end' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'device_id', env.device_id, 'age_envelope', env.age_envelope
      ))
      FROM public.evidence_recipient_envelopes env
      JOIN public.editor_devices d ON d.id = env.device_id
      WHERE env.evidence_version_id = ev.id
        AND d.editor_profile_id = v_editor_id AND d.status = 'active'
    ), '[]'::jsonb) ELSE '[]'::jsonb END
  ) INTO v_version_id, v_result
  FROM public.investigation_evidence e
  JOIN public.investigation_evidence_versions ev ON ev.evidence_id = e.id
  WHERE e.id = p_evidence_id
    AND ev.version = coalesce(p_version, e.current_version);
  IF v_result IS NULL THEN RAISE EXCEPTION 'evidence version not found' USING ERRCODE = '22023'; END IF;
  PERFORM public.newsroom_append_audit(
    v_evidence.investigation_id, 'evidence_retrieved', v_editor_id,
    p_oauth_client_id, p_request_id, 'evidence_version', v_version_id,
    jsonb_build_object('evidence_id', p_evidence_id, 'version', p_version)
  );
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_evidence_search(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_query text,
  p_limit integer DEFAULT 20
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
  IF (SELECT encryption_mode FROM public.investigations WHERE id = p_investigation_id) = 'end_to_end' THEN
    RAISE EXCEPTION 'E2EE evidence search must run in the local companion' USING ERRCODE = '0A000';
  END IF;
  IF length(p_query) NOT BETWEEN 2 AND 500 OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid evidence search query' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(item ORDER BY rank DESC), '[]'::jsonb))
  INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'evidence_id', e.id, 'evidence_version_id', ev.id, 'label', e.label,
      'chunk_index', c.chunk_index, 'excerpt', ts_headline(
        'simple', c.content, plainto_tsquery('simple', p_query),
        'MaxFragments=2,MaxWords=40,MinWords=10,StartSel=,StopSel='
      ), 'locator', c.locator, 'source_uri', ev.source_uri,
      'verification_state', ev.verification_state
    ) AS item,
    ts_rank_cd(c.search_vector, plainto_tsquery('simple', p_query)) AS rank
    FROM public.investigation_text_chunks c
    JOIN public.investigation_evidence_versions ev ON ev.id = c.evidence_version_id
    JOIN public.investigation_evidence e ON e.id = ev.evidence_id
    WHERE e.investigation_id = p_investigation_id
      AND c.search_vector @@ plainto_tsquery('simple', p_query)
    ORDER BY rank DESC, c.id
    LIMIT p_limit
  ) matches;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_evidence_annotate(
  p_subject text,
  p_oauth_client_id text,
  p_evidence_version_id uuid,
  p_locator jsonb,
  p_body text,
  p_body_ciphertext text,
  p_tags text[],
  p_supersedes_annotation_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_investigation_id uuid;
  v_mode text;
  v_annotation_id uuid;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:write');
  SELECT e.investigation_id, ev.encryption_mode INTO v_investigation_id, v_mode
  FROM public.investigation_evidence_versions ev
  JOIN public.investigation_evidence e ON e.id = ev.evidence_id
  WHERE ev.id = p_evidence_version_id;
  PERFORM public.newsroom_require_membership(v_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  IF jsonb_typeof(p_locator) <> 'object' OR p_locator = '{}'::jsonb
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR cardinality(p_tags) > 32
     OR (v_mode = 'server_searchable' AND (p_body IS NULL OR p_body_ciphertext IS NOT NULL))
     OR (v_mode = 'end_to_end' AND (p_body_ciphertext IS NULL OR p_body IS NOT NULL)) THEN
    RAISE EXCEPTION 'annotation does not match evidence encryption mode' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'evidence_version_id', p_evidence_version_id, 'locator', p_locator,
    'body', p_body, 'body_ciphertext', p_body_ciphertext, 'tags', p_tags,
    'supersedes_annotation_id', p_supersedes_annotation_id
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'evidence_annotate'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  INSERT INTO public.evidence_annotations (
    evidence_version_id, locator, body, body_ciphertext, tags,
    created_by_editor_id, supersedes_annotation_id
  ) VALUES (
    p_evidence_version_id, p_locator, p_body, p_body_ciphertext,
    coalesce(p_tags, '{}'), v_editor_id, p_supersedes_annotation_id
  ) RETURNING id INTO v_annotation_id;
  v_response := jsonb_build_object(
    'annotation_id', v_annotation_id, 'evidence_version_id', p_evidence_version_id,
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'evidence_annotate', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_investigation_id, 'evidence_annotated', v_editor_id, p_oauth_client_id,
    p_request_id, 'annotation', v_annotation_id,
    v_response || jsonb_build_object('locator_sha256', encode(extensions.digest(
      convert_to(p_locator::text, 'UTF8'), 'sha256'
    ), 'hex'))
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_analysis_job_create(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_job_type text,
  p_input jsonb,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_job_id uuid;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF p_job_type NOT IN (
    'evidence_compare', 'entity_resolve_candidates', 'case_graph_trace',
    'case_timeline_build', 'contradictions_find', 'dossier_build'
  ) OR jsonb_typeof(p_input) <> 'object' OR octet_length(p_input::text) > 65536
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid analysis job' USING ERRCODE = '22023';
  END IF;
  IF (SELECT encryption_mode FROM public.investigations WHERE id = p_investigation_id) = 'end_to_end' THEN
    RAISE EXCEPTION 'E2EE analysis must run in the local companion' USING ERRCODE = '0A000';
  END IF;
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (p_investigation_id, v_editor_id, p_job_type, p_input, p_idempotency_key)
  ON CONFLICT (owner_editor_id, job_type, idempotency_key) DO UPDATE
  SET updated_at = public.newsroom_jobs.updated_at
  RETURNING id INTO v_job_id;
  v_response := jsonb_build_object('job_id', v_job_id, 'state', 'created', 'job_type', p_job_type);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job_id, 'analysis.requested', v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'analysis_requested', v_editor_id, p_oauth_client_id,
    p_request_id, 'job', v_job_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_review_queue_get(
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
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'review:read');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'reviewer']);
  IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023'; END IF;
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(item ORDER BY item->>'created_at'), '[]'::jsonb))
  INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'changeset_id', c.id, 'title', c.title, 'rationale', c.rationale,
      'status', c.status, 'requires_review', c.requires_review,
      'preview_sha256', c.preview_sha256, 'preview_reasons', c.preview_reasons,
      'created_by_editor_id', c.created_by_editor_id,
      'created_by_name', ep.public_name, 'created_at', c.created_at
    ) AS item
    FROM public.publication_changesets c
    JOIN public.editor_profiles ep ON ep.id = c.created_by_editor_id
    WHERE c.investigation_id = p_investigation_id AND c.status = 'awaiting_review'
    ORDER BY c.created_at, c.id LIMIT p_limit
  ) queue;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_list_investigations(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_evidence_get(text, text, uuid, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_evidence_search(text, text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_evidence_annotate(text, text, uuid, jsonb, text, text, text[], uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_analysis_job_create(text, text, uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_review_queue_get(text, text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_list_investigations(text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_get(text, text, uuid, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_search(text, text, uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_annotate(text, text, uuid, jsonb, text, text, text[], uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_analysis_job_create(text, text, uuid, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_review_queue_get(text, text, uuid, integer) TO service_role;

COMMENT ON TABLE public.investigation_text_chunks IS
  'Private FTS chunks for verified server-searchable evidence. E2EE content is rejected by trigger and must stay local.';
