-- Lease-bound evidence verification and indexing capabilities.
--
-- Executors still receive no table privileges. These wrappers bind every
-- mutation to the evidence version named by an active evidence_verify job.

CREATE OR REPLACE FUNCTION public.newsroom_worker_evidence_context(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text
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
    'job_id', j.id, 'investigation_id', j.investigation_id,
    'evidence_id', e.id, 'evidence_version_id', ev.id,
    'encryption_mode', ev.encryption_mode, 'blob_path', ev.blob_path,
    'plaintext_sha256', ev.plaintext_sha256,
    'ciphertext_sha256', ev.ciphertext_sha256,
    'size_bytes', ev.size_bytes, 'media_type', ev.media_type,
    'wrapped_key_ref', ev.wrapped_key_ref, 'locators', ev.locators,
    'derivation', ev.derivation, 'verification_state', ev.verification_state
  ) INTO v_result
  FROM public.newsroom_jobs j
  JOIN public.investigation_evidence_versions ev
    ON ev.id = (j.input->>'evidence_version_id')::uuid
  JOIN public.investigation_evidence e ON e.id = ev.evidence_id
  WHERE j.id = p_job_id AND j.job_type = 'evidence_verify'
    AND j.state IN ('leased', 'running')
    AND j.lease_owner = p_worker_identity AND j.lease_expires_at > now()
    AND j.lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token);
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'evidence job context is unavailable to this lease' USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_record_evidence_check(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_check_type text,
  p_passed boolean,
  p_input_sha256 text,
  p_detail jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_context jsonb;
  v_version public.investigation_evidence_versions%ROWTYPE;
  v_before_state text;
  v_result jsonb;
  v_allowed_detail_keys text[];
  v_owner_editor_id uuid;
BEGIN
  v_context := public.newsroom_worker_evidence_context(
    p_job_id, p_worker_identity, p_lease_token
  );
  IF p_check_type IS NULL OR p_passed IS NULL
     OR p_input_sha256 IS NULL OR p_input_sha256 !~ '^[0-9a-f]{64}$'
     OR p_detail IS NULL OR jsonb_typeof(p_detail) IS DISTINCT FROM 'object'
     OR octet_length(p_detail::text) > 8192 THEN
    RAISE EXCEPTION 'invalid evidence worker check' USING ERRCODE = '22023';
  END IF;

  v_allowed_detail_keys := CASE p_check_type
    WHEN 'ciphertext_sha256' THEN ARRAY['expected_sha256', 'actual_sha256', 'bytes', 'error_code']
    WHEN 'plaintext_sha256' THEN ARRAY['expected_sha256', 'actual_sha256', 'bytes', 'error_code']
    WHEN 'malware_scan' THEN ARRAY['engine', 'signature_version', 'result']
    WHEN 'mime_validation' THEN ARRAY['declared', 'detected']
    WHEN 'locator_validation' THEN ARRAY['validated_count', 'invalid_count']
    ELSE NULL
  END;
  IF v_allowed_detail_keys IS NULL
     OR p_detail - v_allowed_detail_keys <> '{}'::jsonb
     OR EXISTS (
       SELECT 1 FROM jsonb_each_text(p_detail) field
       WHERE length(field.value) > 512 OR field.value ~ '[[:cntrl:]]'
     ) THEN
    RAISE EXCEPTION 'invalid evidence worker check detail' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_version
  FROM public.investigation_evidence_versions
  WHERE id = (v_context->>'evidence_version_id')::uuid
  FOR UPDATE;
  IF NOT FOUND OR v_version.encryption_mode <> 'server_searchable' THEN
    RAISE EXCEPTION 'worker checks require server-searchable evidence' USING ERRCODE = '42501';
  END IF;
  v_before_state := v_version.verification_state;
  SELECT owner_editor_id INTO v_owner_editor_id
  FROM public.newsroom_jobs WHERE id = p_job_id;

  IF p_check_type IN ('ciphertext_sha256', 'plaintext_sha256') AND (
       coalesce(p_detail->>'expected_sha256', '') !~ '^[0-9a-f]{64}$'
       OR (p_detail ? 'actual_sha256' AND coalesce(p_detail->>'actual_sha256', '') !~ '^[0-9a-f]{64}$')
       OR (p_detail ? 'bytes' AND coalesce(p_detail->>'bytes', '') !~ '^(0|[1-9][0-9]{0,9})$')
       OR coalesce((p_detail->>'bytes')::bigint, 0) > 1073741824
       OR (p_detail ? 'error_code' AND coalesce(p_detail->>'error_code', '') !~ '^[A-Z][A-Z0-9_]{2,79}$')
       OR (p_detail ? 'actual_sha256' AND p_input_sha256 IS DISTINCT FROM p_detail->>'actual_sha256')
     ) THEN
    RAISE EXCEPTION 'invalid digest check detail' USING ERRCODE = '22023';
  END IF;
  IF p_check_type = 'malware_scan' AND (
       coalesce(p_detail->>'engine', '') !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$'
       OR length(coalesce(p_detail->>'signature_version', '')) NOT BETWEEN 1 AND 128
       OR coalesce(p_detail->>'result', '') NOT IN ('clean', 'found')
       OR p_passed IS DISTINCT FROM (p_detail->>'result' = 'clean')
     ) THEN
    RAISE EXCEPTION 'invalid malware check detail' USING ERRCODE = '22023';
  END IF;
  IF p_check_type = 'mime_validation' AND (
       p_detail->>'declared' IS DISTINCT FROM v_version.media_type
       OR coalesce(p_detail->>'detected', '') !~ '^[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+$'
       OR (p_passed AND p_detail->>'detected' IS DISTINCT FROM v_version.media_type)
     ) THEN
    RAISE EXCEPTION 'invalid MIME check detail' USING ERRCODE = '22023';
  END IF;
  IF p_check_type = 'locator_validation' AND (
       coalesce(p_detail->>'validated_count', '') !~ '^(0|[1-9][0-9]{0,6})$'
       OR coalesce(p_detail->>'invalid_count', '') !~ '^(0|[1-9][0-9]{0,6})$'
       OR p_passed IS DISTINCT FROM ((p_detail->>'invalid_count')::integer = 0)
     ) THEN
    RAISE EXCEPTION 'invalid locator check detail' USING ERRCODE = '22023';
  END IF;

  IF p_check_type = 'ciphertext_sha256' AND p_passed AND (
       p_input_sha256 IS DISTINCT FROM v_version.ciphertext_sha256
       OR p_detail->>'expected_sha256' IS DISTINCT FROM v_version.ciphertext_sha256
       OR p_detail->>'actual_sha256' IS DISTINCT FROM v_version.ciphertext_sha256
     ) THEN
    RAISE EXCEPTION 'passing ciphertext check does not match immutable evidence metadata'
      USING ERRCODE = '22000';
  END IF;
  IF p_check_type = 'plaintext_sha256' AND p_passed AND (
       p_input_sha256 IS DISTINCT FROM v_version.plaintext_sha256
       OR p_detail->>'expected_sha256' IS DISTINCT FROM v_version.plaintext_sha256
       OR p_detail->>'actual_sha256' IS DISTINCT FROM v_version.plaintext_sha256
     ) THEN
    RAISE EXCEPTION 'passing plaintext check does not match immutable evidence metadata'
      USING ERRCODE = '22000';
  END IF;
  IF p_check_type IN ('malware_scan', 'mime_validation', 'locator_validation')
     AND p_input_sha256 IS DISTINCT FROM v_version.plaintext_sha256 THEN
    RAISE EXCEPTION 'content check is not bound to the verified plaintext digest'
      USING ERRCODE = '22000';
  END IF;

  v_result := public.newsroom_record_evidence_check(
    v_version.id, p_check_type, p_passed, 'server_worker',
    p_worker_identity, NULL, NULL, p_input_sha256, p_detail
  );

  PERFORM public.newsroom_append_audit(
    (v_context->>'investigation_id')::uuid, 'evidence_check_recorded',
    v_owner_editor_id, 'worker:' || p_worker_identity, NULL, 'evidence_version', v_version.id,
    jsonb_build_object(
      'job_id', p_job_id, 'check_type', p_check_type, 'passed', p_passed,
      'input_sha256', p_input_sha256, 'verification_state', v_result->>'verification_state'
    )
  );
  IF v_before_state IS DISTINCT FROM v_result->>'verification_state' THEN
    INSERT INTO public.newsroom_outbox_events (
      aggregate_type, aggregate_id, event_type, payload
    ) VALUES (
      'evidence_version', v_version.id,
      'evidence.' || (v_result->>'verification_state'),
      jsonb_build_object(
        'evidence_id', v_version.evidence_id,
        'evidence_version_id', v_version.id,
        'verification_state', v_result->>'verification_state'
      )
    );
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_store_text_chunks(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_parser_version text,
  p_chunks jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_context jsonb;
  v_evidence_version_id uuid;
  v_chunk jsonb;
  v_seen_indexes integer[] := '{}';
  v_chunk_index integer;
  v_existing public.investigation_text_chunks%ROWTYPE;
  v_inserted integer := 0;
  v_reused integer := 0;
  v_owner_editor_id uuid;
BEGIN
  v_context := public.newsroom_worker_evidence_context(
    p_job_id, p_worker_identity, p_lease_token
  );
  v_evidence_version_id := (v_context->>'evidence_version_id')::uuid;
  SELECT owner_editor_id INTO v_owner_editor_id
  FROM public.newsroom_jobs WHERE id = p_job_id;
  IF coalesce(p_parser_version, '') !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$'
     OR p_chunks IS NULL OR jsonb_typeof(p_chunks) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_chunks) NOT BETWEEN 1 AND 100
     OR octet_length(p_chunks::text) > 2097152
     OR NOT EXISTS (
       SELECT 1 FROM public.investigation_evidence_versions ev
       WHERE ev.id = v_evidence_version_id
         AND ev.encryption_mode = 'server_searchable'
         AND ev.verification_state = 'verified'
     ) THEN
    RAISE EXCEPTION 'invalid or unverified evidence chunk batch' USING ERRCODE = '42501';
  END IF;

  FOR v_chunk IN SELECT value FROM jsonb_array_elements(p_chunks)
  LOOP
    IF jsonb_typeof(v_chunk) IS DISTINCT FROM 'object'
       OR v_chunk - ARRAY['chunk_index', 'content', 'locator']::text[] <> '{}'::jsonb
       OR coalesce(v_chunk->>'chunk_index', '') !~ '^(0|[1-9][0-9]{0,6})$'
       OR (v_chunk->>'chunk_index')::integer NOT BETWEEN 0 AND 1000000
       OR length(coalesce(v_chunk->>'content', '')) NOT BETWEEN 1 AND 32000
       OR jsonb_typeof(v_chunk->'locator') IS DISTINCT FROM 'object'
       OR octet_length((v_chunk->'locator')::text) > 8192 THEN
      RAISE EXCEPTION 'invalid evidence text chunk' USING ERRCODE = '22023';
    END IF;
    v_chunk_index := (v_chunk->>'chunk_index')::integer;
    IF v_chunk_index = ANY(v_seen_indexes) THEN
      RAISE EXCEPTION 'duplicate chunk index in one worker batch' USING ERRCODE = '23505';
    END IF;
    v_seen_indexes := array_append(v_seen_indexes, v_chunk_index);

    INSERT INTO public.investigation_text_chunks (
      evidence_version_id, parser_version, chunk_index, content, locator
    ) VALUES (
      v_evidence_version_id, p_parser_version, v_chunk_index,
      v_chunk->>'content', v_chunk->'locator'
    ) ON CONFLICT (evidence_version_id, parser_version, chunk_index) DO NOTHING;
    IF FOUND THEN
      v_inserted := v_inserted + 1;
    ELSE
      SELECT * INTO v_existing FROM public.investigation_text_chunks
      WHERE evidence_version_id = v_evidence_version_id
        AND parser_version = p_parser_version AND chunk_index = v_chunk_index;
      IF NOT FOUND OR v_existing.content IS DISTINCT FROM v_chunk->>'content'
         OR v_existing.locator IS DISTINCT FROM v_chunk->'locator' THEN
        RAISE EXCEPTION 'chunk index already contains different immutable content'
          USING ERRCODE = '23505';
      END IF;
      v_reused := v_reused + 1;
    END IF;
  END LOOP;

  PERFORM public.newsroom_append_audit(
    (v_context->>'investigation_id')::uuid, 'evidence_indexed',
    v_owner_editor_id, 'worker:' || p_worker_identity, NULL,
    'evidence_version', v_evidence_version_id,
    jsonb_build_object(
      'job_id', p_job_id, 'parser_version', p_parser_version,
      'chunk_count', cardinality(v_seen_indexes),
      'chunks_sha256', encode(extensions.digest(convert_to(p_chunks::text, 'UTF8'), 'sha256'), 'hex')
    )
  );
  RETURN jsonb_build_object(
    'evidence_version_id', v_evidence_version_id,
    'parser_version', p_parser_version,
    'inserted', v_inserted, 'reused', v_reused,
    'chunk_count', cardinality(v_seen_indexes)
  );
END;
$$;

-- Surface bounded retry state to the job owner without exposing leases or raw
-- worker diagnostics.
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
    'result', result, 'attempts', attempts, 'max_attempts', max_attempts,
    'available_at', available_at,
    'last_error_code', CASE WHEN state IN ('created', 'failed') THEN last_error->>'code' ELSE NULL END,
    'cancel_requested_at', cancel_requested_at,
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

REVOKE ALL ON FUNCTION public.newsroom_worker_record_evidence_check(
  uuid, text, text, text, boolean, text, jsonb
) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_store_text_chunks(
  uuid, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_record_evidence_check(
  uuid, text, text, text, boolean, text, jsonb
) TO newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_store_text_chunks(
  uuid, text, text, text, jsonb
) TO newsroom_worker;

COMMENT ON FUNCTION public.newsroom_worker_record_evidence_check(
  uuid, text, text, text, boolean, text, jsonb
) IS 'Records a sanitized verification result for the evidence version bound to an active worker lease.';
COMMENT ON FUNCTION public.newsroom_worker_store_text_chunks(
  uuid, text, text, text, jsonb
) IS 'Idempotently inserts immutable FTS chunks for verified server-searchable evidence bound to an active worker lease.';
