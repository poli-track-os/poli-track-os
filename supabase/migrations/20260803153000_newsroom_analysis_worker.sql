-- Execute the six advertised investigative-analysis jobs through the existing
-- capability-bound worker queue. Results are deterministic candidate sets;
-- they never publish, merge entities, or claim semantic truth.

ALTER TABLE public.publication_predicate_policies
  ADD COLUMN IF NOT EXISTS contradiction_mode text NOT NULL DEFAULT 'none';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.publication_predicate_policies'::regclass
      AND conname = 'publication_predicate_contradiction_mode_check'
  ) THEN
    ALTER TABLE public.publication_predicate_policies
      ADD CONSTRAINT publication_predicate_contradiction_mode_check
      CHECK (contradiction_mode IN ('none', 'single_object_per_interval'));
  END IF;
END;
$$;

COMMENT ON COLUMN public.publication_predicate_policies.contradiction_mode IS
  'Explicit semantic rule for structural conflict discovery. Multi-valued predicates remain none.';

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
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_job_id uuid;
  v_input jsonb;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_existing_job public.newsroom_jobs%ROWTYPE;
  v_uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF (SELECT encryption_mode FROM public.investigations WHERE id = p_investigation_id)
       IS DISTINCT FROM 'server_searchable' THEN
    RAISE EXCEPTION 'E2EE analysis must run in the local companion' USING ERRCODE = '0A000';
  END IF;
  IF p_job_type NOT IN (
    'evidence_compare', 'entity_resolve_candidates', 'case_graph_trace',
    'case_timeline_build', 'contradictions_find', 'dossier_build'
  ) OR p_input IS NULL OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
     OR octet_length(p_input::text) > 65536
     OR coalesce(p_idempotency_key, '') !~ '^[A-Za-z0-9._:-]{16,128}$' THEN
    RAISE EXCEPTION 'invalid analysis job' USING ERRCODE = '22023';
  END IF;

  CASE p_job_type
    WHEN 'evidence_compare' THEN
      IF p_input - ARRAY['evidence_version_ids', 'excerpt_limit']::text[] <> '{}'::jsonb
         OR jsonb_typeof(p_input->'evidence_version_ids') IS DISTINCT FROM 'array'
         OR jsonb_array_length(p_input->'evidence_version_ids') NOT BETWEEN 2 AND 10
         OR coalesce(p_input->>'excerpt_limit', '5') !~ '^[0-9]{1,2}$'
         OR coalesce((p_input->>'excerpt_limit')::integer, 5) NOT BETWEEN 1 AND 10
         OR EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(p_input->'evidence_version_ids') value
           WHERE value !~ v_uuid_pattern
         )
         OR (
           SELECT count(DISTINCT value) FROM jsonb_array_elements_text(p_input->'evidence_version_ids') value
         ) <> jsonb_array_length(p_input->'evidence_version_ids') THEN
        RAISE EXCEPTION 'invalid evidence comparison input' USING ERRCODE = '22023';
      END IF;
      v_input := jsonb_build_object(
        'evidence_version_ids', p_input->'evidence_version_ids',
        'excerpt_limit', coalesce((p_input->>'excerpt_limit')::integer, 5)
      );
    WHEN 'entity_resolve_candidates' THEN
      IF p_input - ARRAY['name', 'kind', 'limit']::text[] <> '{}'::jsonb
         OR length(btrim(coalesce(p_input->>'name', ''))) NOT BETWEEN 2 AND 240
         OR btrim(p_input->>'name') ~ '[[:cntrl:]]'
         OR (p_input ? 'kind' AND p_input->>'kind' NOT IN (
           'person', 'party', 'country', 'committee', 'proposal', 'lobby_org',
           'gov_agency', 'budget_function', 'media_outlet', 'event', 'document',
           'company', 'business_person', 'foreign_principal', 'religious_org', 'unknown'
         ))
         OR coalesce(p_input->>'limit', '10') !~ '^[0-9]{1,2}$'
         OR coalesce((p_input->>'limit')::integer, 10) NOT BETWEEN 1 AND 25 THEN
        RAISE EXCEPTION 'invalid entity candidate input' USING ERRCODE = '22023';
      END IF;
      v_input := jsonb_strip_nulls(jsonb_build_object(
        'name', btrim(p_input->>'name'), 'kind', p_input->>'kind',
        'limit', coalesce((p_input->>'limit')::integer, 10)
      ));
    WHEN 'case_graph_trace' THEN
      IF p_input - ARRAY['entity_id', 'maximum_depth', 'maximum_edges']::text[] <> '{}'::jsonb
         OR coalesce(p_input->>'entity_id', '') !~ v_uuid_pattern
         OR coalesce(p_input->>'maximum_depth', '2') !~ '^[0-9]$'
         OR coalesce((p_input->>'maximum_depth')::integer, 2) NOT BETWEEN 1 AND 3
         OR coalesce(p_input->>'maximum_edges', '50') !~ '^[0-9]{1,3}$'
         OR coalesce((p_input->>'maximum_edges')::integer, 50) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'invalid case graph input' USING ERRCODE = '22023';
      END IF;
      v_input := jsonb_build_object(
        'entity_id', p_input->>'entity_id',
        'maximum_depth', coalesce((p_input->>'maximum_depth')::integer, 2),
        'maximum_edges', coalesce((p_input->>'maximum_edges')::integer, 50)
      );
    WHEN 'case_timeline_build' THEN
      IF p_input - ARRAY['entity_id', 'limit']::text[] <> '{}'::jsonb
         OR (p_input ? 'entity_id' AND coalesce(p_input->>'entity_id', '') !~ v_uuid_pattern)
         OR coalesce(p_input->>'limit', '100') !~ '^[0-9]{1,3}$'
         OR coalesce((p_input->>'limit')::integer, 100) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'invalid case timeline input' USING ERRCODE = '22023';
      END IF;
      v_input := jsonb_strip_nulls(jsonb_build_object(
        'entity_id', p_input->>'entity_id',
        'limit', coalesce((p_input->>'limit')::integer, 100)
      ));
    WHEN 'contradictions_find' THEN
      IF p_input - ARRAY['entity_id', 'predicate', 'limit']::text[] <> '{}'::jsonb
         OR (p_input ? 'entity_id' AND coalesce(p_input->>'entity_id', '') !~ v_uuid_pattern)
         OR (p_input ? 'predicate' AND coalesce(p_input->>'predicate', '') !~ '^[a-z][a-z0-9_]{0,79}$')
         OR coalesce(p_input->>'limit', '25') !~ '^[0-9]{1,2}$'
         OR coalesce((p_input->>'limit')::integer, 25) NOT BETWEEN 1 AND 50 THEN
        RAISE EXCEPTION 'invalid contradiction candidate input' USING ERRCODE = '22023';
      END IF;
      v_input := jsonb_strip_nulls(jsonb_build_object(
        'entity_id', p_input->>'entity_id', 'predicate', p_input->>'predicate',
        'limit', coalesce((p_input->>'limit')::integer, 25)
      ));
    WHEN 'dossier_build' THEN
      IF p_input - ARRAY['entity_id', 'limit']::text[] <> '{}'::jsonb
         OR coalesce(p_input->>'entity_id', '') !~ v_uuid_pattern
         OR coalesce(p_input->>'limit', '100') !~ '^[0-9]{1,3}$'
         OR coalesce((p_input->>'limit')::integer, 100) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'invalid dossier input' USING ERRCODE = '22023';
      END IF;
      v_input := jsonb_build_object(
        'entity_id', p_input->>'entity_id',
        'limit', coalesce((p_input->>'limit')::integer, 100)
      );
  END CASE;

  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'investigation_id', p_investigation_id, 'job_type', p_job_type, 'input', v_input
  )::text, 'UTF8'), 'sha256'), 'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'newsroom-analysis:' || v_editor_id || ':' || p_job_type || ':' || p_idempotency_key, 0
  ));
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'analysis_job_create'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_existing_job FROM public.newsroom_jobs
  WHERE owner_editor_id = v_editor_id AND job_type = p_job_type
    AND idempotency_key = p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing_job.investigation_id IS DISTINCT FROM p_investigation_id
       OR v_existing_job.input IS DISTINCT FROM v_input THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    v_response := jsonb_build_object(
      'job_id', v_existing_job.id, 'state', v_existing_job.state,
      'job_type', p_job_type, 'idempotent_replay', false
    );
  ELSE
    INSERT INTO public.newsroom_jobs (
      investigation_id, owner_editor_id, job_type, input, idempotency_key
    ) VALUES (p_investigation_id, v_editor_id, p_job_type, v_input, p_idempotency_key)
    RETURNING id INTO v_job_id;
    v_response := jsonb_build_object(
      'job_id', v_job_id, 'state', 'created', 'job_type', p_job_type,
      'idempotent_replay', false
    );
    INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('job', v_job_id, 'analysis.requested', v_response - 'idempotent_replay');
    PERFORM public.newsroom_append_audit(
      p_investigation_id, 'analysis_requested', v_editor_id, p_oauth_client_id,
      p_request_id, 'job', v_job_id, v_response - 'idempotent_replay'
    );
  END IF;
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'analysis_job_create', p_idempotency_key, v_request_hash, v_response);
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_worker_analysis_result(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_mode text;
  v_items jsonb := '[]'::jsonb;
  v_summary jsonb := '{}'::jsonb;
  v_method text;
  v_warning text;
  v_result jsonb;
  v_limit integer;
  v_entity_id uuid;
  v_name text;
  v_kind text;
  v_requested integer;
  v_truncated boolean := false;
  v_shared_groups jsonb := '[]'::jsonb;
  v_shared_groups_truncated boolean := false;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs
  WHERE id = p_job_id
    AND job_type IN (
      'evidence_compare', 'entity_resolve_candidates', 'case_graph_trace',
      'case_timeline_build', 'contradictions_find', 'dossier_build'
    )
    AND state = 'running' AND lease_owner = p_worker_identity
    AND lease_expires_at > now()
    AND lease_token_sha256 = public.newsroom_worker_token_hash(p_lease_token);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'analysis context is unavailable to this lease' USING ERRCODE = '42501';
  END IF;
  SELECT encryption_mode INTO v_mode FROM public.investigations WHERE id = v_job.investigation_id;
  IF v_mode IS DISTINCT FROM 'server_searchable' THEN
    RAISE EXCEPTION 'analysis is unavailable for this investigation' USING ERRCODE = '0A000';
  END IF;

  CASE v_job.job_type
    WHEN 'evidence_compare' THEN
      v_limit := (v_job.input->>'excerpt_limit')::integer;
      v_requested := jsonb_array_length(v_job.input->'evidence_version_ids');
      IF (
        SELECT count(*) FROM jsonb_array_elements_text(v_job.input->'evidence_version_ids') requested(id)
        JOIN public.investigation_evidence_versions ev ON ev.id = requested.id::uuid
        JOIN public.investigation_evidence e ON e.id = ev.evidence_id
        WHERE e.investigation_id = v_job.investigation_id
          AND ev.encryption_mode = 'server_searchable' AND ev.verification_state = 'verified'
      ) <> v_requested THEN
        RAISE EXCEPTION 'comparison evidence is missing, unverified, or belongs to another case'
          USING ERRCODE = '42501';
      END IF;
      WITH requested AS (
        SELECT value::uuid AS id, ordinality
        FROM jsonb_array_elements_text(v_job.input->'evidence_version_ids') WITH ORDINALITY
      ), documents AS (
        SELECT requested.ordinality, ev.id AS evidence_version_id, e.id AS evidence_id,
          e.label, ev.source_type, ev.source_uri, ev.source_record_id,
          ev.retrieved_at, ev.observed_at, ev.plaintext_sha256,
          coalesce(excerpts.items, '[]'::jsonb) AS excerpts,
          coalesce(excerpts.chunk_count, 0) AS chunk_count
        FROM requested
        JOIN public.investigation_evidence_versions ev ON ev.id = requested.id
        JOIN public.investigation_evidence e ON e.id = ev.evidence_id
        LEFT JOIN LATERAL (
          SELECT
            (SELECT count(*) FROM public.investigation_text_chunks all_chunks
             WHERE all_chunks.evidence_version_id = ev.id) AS chunk_count,
            (SELECT jsonb_agg(jsonb_build_object(
              'chunk_id', selected.id, 'chunk_index', selected.chunk_index,
              'locator', selected.locator, 'content', left(selected.content, 1000),
              'content_truncated', char_length(selected.content) > 1000,
              'content_sha256', encode(extensions.digest(convert_to(selected.content, 'UTF8'), 'sha256'), 'hex')
            ) ORDER BY selected.chunk_index) FROM (
            SELECT c.id, c.chunk_index, c.locator, c.content
            FROM public.investigation_text_chunks c
            WHERE c.evidence_version_id = ev.id
            ORDER BY c.chunk_index LIMIT v_limit
          ) selected) AS items
        ) excerpts ON true
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'evidence_version_id', evidence_version_id, 'evidence_id', evidence_id,
        'label', label, 'source_type', source_type, 'source_uri', source_uri,
        'source_record_id', source_record_id, 'retrieved_at', retrieved_at,
        'observed_at', observed_at, 'plaintext_sha256', plaintext_sha256,
        'chunk_count', chunk_count, 'excerpts', excerpts,
        'excerpt_limit', v_limit,
        'excerpts_truncated', chunk_count > jsonb_array_length(excerpts)
      ) ORDER BY ordinality), '[]'::jsonb) INTO v_items FROM documents;
      WITH shared AS (
        SELECT jsonb_build_object(
          'content_sha256', encode(extensions.digest(convert_to(c.content, 'UTF8'), 'sha256'), 'hex'),
          'excerpt', left(c.content, 1000),
          'excerpt_truncated', char_length(c.content) > 1000,
          'occurrences', jsonb_agg(jsonb_build_object(
            'evidence_version_id', c.evidence_version_id,
            'chunk_index', c.chunk_index, 'locator', c.locator
          ) ORDER BY c.evidence_version_id, c.chunk_index)
        ) AS group_item,
        row_number() OVER (
          ORDER BY encode(extensions.digest(convert_to(c.content, 'UTF8'), 'sha256'), 'hex')
        ) AS group_order
        FROM jsonb_array_elements_text(v_job.input->'evidence_version_ids') requested(id)
        JOIN public.investigation_text_chunks c ON c.evidence_version_id = requested.id::uuid
        GROUP BY c.content
        HAVING count(DISTINCT c.evidence_version_id) > 1
        ORDER BY encode(extensions.digest(convert_to(c.content, 'UTF8'), 'sha256'), 'hex')
        LIMIT 51
      )
      SELECT coalesce(
        jsonb_agg(group_item ORDER BY group_order) FILTER (WHERE group_order <= 50),
        '[]'::jsonb
      ), count(*) > 50
      INTO v_shared_groups, v_shared_groups_truncated
      FROM shared;
      v_summary := jsonb_build_object(
        'requested_evidence_count', v_requested,
        'exact_duplicate_groups', coalesce((
          SELECT jsonb_agg(group_item ORDER BY group_item->>'plaintext_sha256') FROM (
            SELECT jsonb_build_object(
              'plaintext_sha256', ev.plaintext_sha256,
              'evidence_version_ids', jsonb_agg(ev.id ORDER BY ev.id),
              'count', count(*)
            ) AS group_item
            FROM jsonb_array_elements_text(v_job.input->'evidence_version_ids') requested(id)
            JOIN public.investigation_evidence_versions ev ON ev.id = requested.id::uuid
            GROUP BY ev.plaintext_sha256 HAVING count(*) > 1
          ) duplicates
        ), '[]'::jsonb),
        'shared_chunk_group_limit', 50,
        'shared_chunk_groups', v_shared_groups,
        'shared_chunk_groups_truncated', v_shared_groups_truncated
      );
      v_method := 'exact_verified_chunk_and_digest_comparison_v1';
      v_warning := 'Exact chunk and digest comparison only; absence of overlap is not evidence of consistency or inconsistency.';

    WHEN 'entity_resolve_candidates' THEN
      v_name := lower(v_job.input->>'name');
      v_kind := v_job.input->>'kind';
      v_limit := (v_job.input->>'limit')::integer;
      WITH matches AS (
        SELECT e.id, e.kind, e.canonical_name, e.summary,
          'canonical_name'::text AS matched_field, left(e.canonical_name, 512) AS matched_value,
          CASE WHEN lower(e.canonical_name) = v_name THEN 100
               WHEN left(lower(e.canonical_name), length(v_name)) = v_name THEN 80 ELSE 60 END AS rank
        FROM public.entities e
        WHERE (v_kind IS NULL OR e.kind = v_kind) AND strpos(lower(e.canonical_name), v_name) > 0
        UNION ALL
        SELECT e.id, e.kind, e.canonical_name, e.summary,
          'alias:' || left(a.scheme, 80), left(a.value, 512),
          CASE WHEN lower(a.value) = v_name THEN 95
               WHEN left(lower(a.value), length(v_name)) = v_name THEN 75 ELSE 55 END
        FROM public.entity_aliases a JOIN public.entities e ON e.id = a.entity_id
        WHERE (v_kind IS NULL OR e.kind = v_kind) AND strpos(lower(a.value), v_name) > 0
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY id ORDER BY rank DESC, matched_field, matched_value) AS candidate_rank
        FROM matches
      ), selected AS (
        SELECT ranked.*,
          row_number() OVER (ORDER BY rank DESC, lower(canonical_name), id) AS result_order
        FROM ranked WHERE candidate_rank = 1
        ORDER BY rank DESC, lower(canonical_name), id LIMIT v_limit + 1
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'entity_id', selected.id, 'kind', selected.kind,
        'canonical_name', selected.canonical_name, 'summary', left(selected.summary, 1000),
        'summary_truncated', coalesce(char_length(selected.summary) > 1000, false),
        'matched_field', selected.matched_field, 'matched_value', selected.matched_value,
        'score', selected.rank / 100.0,
        'score_basis', CASE selected.rank
          WHEN 100 THEN 'exact_canonical_name' WHEN 95 THEN 'exact_alias'
          WHEN 80 THEN 'canonical_prefix' WHEN 75 THEN 'alias_prefix'
          WHEN 60 THEN 'canonical_substring' ELSE 'alias_substring' END,
        'aliases', coalesce(aliases.items, '[]'::jsonb),
        'alias_count', coalesce(aliases.alias_count, 0),
        'aliases_truncated', coalesce(aliases.alias_count, 0) > jsonb_array_length(coalesce(aliases.items, '[]'::jsonb)),
        'candidate_only', true
      ) ORDER BY selected.result_order) FILTER (WHERE selected.result_order <= v_limit), '[]'::jsonb),
      count(*) > v_limit
      INTO v_items, v_truncated
      FROM selected
      LEFT JOIN LATERAL (
        SELECT
          (SELECT count(*) FROM public.entity_aliases all_aliases
           WHERE all_aliases.entity_id = selected.id) AS alias_count,
          (SELECT jsonb_agg(jsonb_build_object(
            'scheme', left(alias_rows.scheme, 80), 'value', left(alias_rows.value, 512),
            'trust_level', alias_rows.trust_level, 'source', left(alias_rows.source, 512)
          ) ORDER BY alias_rows.scheme, alias_rows.value) FROM (
            SELECT a.scheme, a.value, a.trust_level, a.source FROM public.entity_aliases a
            WHERE a.entity_id = selected.id ORDER BY a.scheme, a.value LIMIT 20
          ) alias_rows) AS items
      ) aliases ON true;
      v_summary := jsonb_build_object(
        'query', v_job.input->>'name', 'kind', v_kind,
        'requested_limit', v_limit, 'returned_candidates', jsonb_array_length(v_items),
        'truncated', v_truncated
      );
      v_method := 'deterministic_exact_prefix_substring_name_match_v1';
      v_warning := 'Candidates are deterministic name or alias matches only and must not be auto-merged.';

    WHEN 'case_graph_trace' THEN
      v_entity_id := (v_job.input->>'entity_id')::uuid;
      v_limit := (v_job.input->>'maximum_edges')::integer;
      IF NOT EXISTS (SELECT 1 FROM public.entities WHERE id = v_entity_id) THEN
        RAISE EXCEPTION 'graph start entity does not exist' USING ERRCODE = '22023';
      END IF;
      WITH RECURSIVE case_edges AS MATERIALIZED (
        SELECT ci.id AS change_item_id, ci.subject_entity_id, ci.predicate,
          ci.object_entity_id, ci.object_value, ci.assertion_kind,
          ci.valid_from, ci.valid_to, left(ci.public_rendering, 1000) AS public_rendering,
          char_length(ci.public_rendering) > 1000 AS public_rendering_truncated,
          ci.evidence_version_id, ci.evidence_locator,
          c.id AS changeset_id, c.status AS changeset_status,
          s.canonical_name AS subject_name, o.canonical_name AS object_name
        FROM public.publication_change_items ci
        JOIN public.publication_changesets c ON c.id = ci.changeset_id
        JOIN public.investigation_evidence_versions ev ON ev.id = ci.evidence_version_id
        JOIN public.investigation_evidence evidence ON evidence.id = ev.evidence_id
        JOIN public.entities s ON s.id = ci.subject_entity_id
        LEFT JOIN public.entities o ON o.id = ci.object_entity_id
        WHERE c.investigation_id = v_job.investigation_id AND c.status <> 'rejected'
          AND evidence.investigation_id = v_job.investigation_id
          AND ev.verification_state = 'verified' AND ev.encryption_mode = 'server_searchable'
      ), walk AS (
        SELECT edge.*, adjacent.next_entity_id, 1 AS depth,
          ARRAY[v_entity_id] || CASE WHEN adjacent.next_entity_id IS NULL THEN ARRAY[]::uuid[] ELSE ARRAY[adjacent.next_entity_id] END AS path
        FROM case_edges edge
        CROSS JOIN LATERAL (SELECT CASE
          WHEN edge.subject_entity_id = v_entity_id THEN edge.object_entity_id
          ELSE edge.subject_entity_id END AS next_entity_id) adjacent
        WHERE edge.subject_entity_id = v_entity_id OR edge.object_entity_id = v_entity_id
        UNION ALL
        SELECT edge.*, adjacent.next_entity_id, walk.depth + 1, walk.path || adjacent.next_entity_id
        FROM walk
        JOIN case_edges edge ON walk.next_entity_id IS NOT NULL
          AND (edge.subject_entity_id = walk.next_entity_id OR edge.object_entity_id = walk.next_entity_id)
        CROSS JOIN LATERAL (SELECT CASE
          WHEN edge.subject_entity_id = walk.next_entity_id THEN edge.object_entity_id
          ELSE edge.subject_entity_id END AS next_entity_id) adjacent
        WHERE walk.depth < (v_job.input->>'maximum_depth')::integer
          AND adjacent.next_entity_id IS NOT NULL AND NOT adjacent.next_entity_id = ANY(walk.path)
      ), deduplicated AS (
        SELECT walk.*, row_number() OVER (PARTITION BY change_item_id ORDER BY depth, changeset_id) AS edge_rank
        FROM walk
      ), selected AS (
        SELECT deduplicated.*,
          row_number() OVER (ORDER BY depth, predicate, change_item_id) AS result_order
        FROM deduplicated WHERE edge_rank = 1
        ORDER BY depth, predicate, change_item_id LIMIT v_limit + 1
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'change_item_id', change_item_id, 'changeset_id', changeset_id,
        'changeset_status', changeset_status, 'depth', depth,
        'subject', jsonb_build_object('entity_id', subject_entity_id, 'label', subject_name),
        'predicate', predicate,
        'object', CASE WHEN object_entity_id IS NOT NULL THEN jsonb_build_object('entity_id', object_entity_id, 'label', object_name) ELSE object_value END,
        'assertion_kind', assertion_kind, 'valid_from', valid_from, 'valid_to', valid_to,
        'public_rendering', public_rendering, 'public_rendering_truncated', public_rendering_truncated,
        'evidence_version_id', evidence_version_id,
        'evidence_locator', evidence_locator, 'candidate_only', changeset_status <> 'published'
      ) ORDER BY result_order) FILTER (WHERE result_order <= v_limit), '[]'::jsonb),
      count(*) > v_limit
      INTO v_items, v_truncated FROM selected;
      v_summary := jsonb_build_object(
        'start_entity_id', v_entity_id,
        'start_entity_name', (SELECT canonical_name FROM public.entities WHERE id = v_entity_id),
        'maximum_depth', (v_job.input->>'maximum_depth')::integer,
        'requested_limit', v_limit, 'returned_edges', jsonb_array_length(v_items),
        'truncated', v_truncated
      );
      v_method := 'case_scoped_cycle_safe_breadth_first_graph_v1';
      v_warning := 'Edges are evidence-linked case assertions and may be draft, disputed, corrected, or unpublished.';

    WHEN 'case_timeline_build' THEN
      v_limit := (v_job.input->>'limit')::integer;
      v_entity_id := nullif(v_job.input->>'entity_id', '')::uuid;
      IF v_entity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.entities WHERE id = v_entity_id) THEN
        RAISE EXCEPTION 'timeline entity does not exist' USING ERRCODE = '22023';
      END IF;
      WITH related_evidence AS (
        SELECT DISTINCT ci.evidence_version_id
        FROM public.publication_change_items ci
        JOIN public.publication_changesets c ON c.id = ci.changeset_id
        WHERE c.investigation_id = v_job.investigation_id
          AND (v_entity_id IS NULL OR ci.subject_entity_id = v_entity_id OR ci.object_entity_id = v_entity_id)
      ), events AS (
        SELECT coalesce(ev.observed_at, ev.retrieved_at) AS event_at, ev.id AS stable_id,
          jsonb_build_object(
            'event_type', 'evidence_observed', 'event_at', coalesce(ev.observed_at, ev.retrieved_at),
            'title', e.label, 'title_truncated', false,
            'evidence_version_id', ev.id, 'evidence_id', e.id,
            'source_type', ev.source_type, 'source_uri', ev.source_uri,
            'source_record_id', ev.source_record_id, 'locators', ev.locators
          ) AS item
        FROM public.investigation_evidence_versions ev
        JOIN public.investigation_evidence e ON e.id = ev.evidence_id
        WHERE e.investigation_id = v_job.investigation_id
          AND ev.verification_state = 'verified' AND ev.encryption_mode = 'server_searchable'
          AND (v_entity_id IS NULL OR ev.id IN (SELECT evidence_version_id FROM related_evidence))
        UNION ALL
        SELECT coalesce(ci.valid_from, c.published_at, c.created_at), ci.id,
          jsonb_build_object(
            'event_type', 'assertion_candidate', 'event_at', coalesce(ci.valid_from, c.published_at, c.created_at),
            'title', left(ci.public_rendering, 1000),
            'title_truncated', char_length(ci.public_rendering) > 1000,
            'change_item_id', ci.id,
            'changeset_id', c.id, 'changeset_status', c.status,
            'subject_entity_id', ci.subject_entity_id, 'predicate', ci.predicate,
            'object_entity_id', ci.object_entity_id, 'object_value', ci.object_value,
            'valid_from', ci.valid_from, 'valid_to', ci.valid_to,
            'evidence_version_id', ci.evidence_version_id, 'evidence_locator', ci.evidence_locator
          )
        FROM public.publication_change_items ci
        JOIN public.publication_changesets c ON c.id = ci.changeset_id
        JOIN public.investigation_evidence_versions ev ON ev.id = ci.evidence_version_id
        WHERE c.investigation_id = v_job.investigation_id AND c.status <> 'rejected'
          AND ev.verification_state = 'verified' AND ev.encryption_mode = 'server_searchable'
          AND (v_entity_id IS NULL OR ci.subject_entity_id = v_entity_id OR ci.object_entity_id = v_entity_id)
      ), selected AS (
        SELECT events.*, row_number() OVER (ORDER BY event_at, stable_id) AS result_order
        FROM events ORDER BY event_at, stable_id LIMIT v_limit + 1
      )
      SELECT coalesce(
        jsonb_agg(item ORDER BY result_order) FILTER (WHERE result_order <= v_limit), '[]'::jsonb
      ), count(*) > v_limit
      INTO v_items, v_truncated FROM selected;
      v_summary := jsonb_build_object(
        'entity_id', v_entity_id, 'requested_limit', v_limit,
        'returned_events', jsonb_array_length(v_items), 'truncated', v_truncated
      );
      v_method := 'case_scoped_evidence_and_assertion_chronology_v1';
      v_warning := 'Dates reflect recorded evidence and assertion fields, not an independently verified chronology.';

    WHEN 'contradictions_find' THEN
      v_limit := (v_job.input->>'limit')::integer;
      v_entity_id := nullif(v_job.input->>'entity_id', '')::uuid;
      WITH candidates AS (
        SELECT left_item.id AS left_change_item_id, right_item.id AS right_change_item_id,
          left_item.subject_entity_id, subject.canonical_name AS subject_name, left_item.predicate,
          left_item.object_entity_id AS left_object_entity_id, left_object.canonical_name AS left_object_name,
          left_item.object_value AS left_object_value, left_item.valid_from AS left_valid_from,
          left_item.valid_to AS left_valid_to, left_item.evidence_version_id AS left_evidence_version_id,
          left_item.evidence_locator AS left_evidence_locator, left(left_item.public_rendering, 1000) AS left_rendering,
          char_length(left_item.public_rendering) > 1000 AS left_rendering_truncated,
          right_item.object_entity_id AS right_object_entity_id, right_object.canonical_name AS right_object_name,
          right_item.object_value AS right_object_value, right_item.valid_from AS right_valid_from,
          right_item.valid_to AS right_valid_to, right_item.evidence_version_id AS right_evidence_version_id,
          right_item.evidence_locator AS right_evidence_locator, left(right_item.public_rendering, 1000) AS right_rendering,
          char_length(right_item.public_rendering) > 1000 AS right_rendering_truncated,
          row_number() OVER (
            ORDER BY left_item.subject_entity_id, left_item.predicate, left_item.id, right_item.id
          ) AS result_order
        FROM public.publication_change_items left_item
        JOIN public.publication_changesets left_set ON left_set.id = left_item.changeset_id
        JOIN public.publication_change_items right_item ON right_item.id > left_item.id
          AND right_item.subject_entity_id = left_item.subject_entity_id
          AND right_item.predicate = left_item.predicate
        JOIN public.publication_changesets right_set ON right_set.id = right_item.changeset_id
        JOIN public.publication_predicate_policies policy ON policy.predicate = left_item.predicate
          AND policy.contradiction_mode = 'single_object_per_interval'
        JOIN public.investigation_evidence_versions left_ev ON left_ev.id = left_item.evidence_version_id
        JOIN public.investigation_evidence_versions right_ev ON right_ev.id = right_item.evidence_version_id
        JOIN public.entities subject ON subject.id = left_item.subject_entity_id
        LEFT JOIN public.entities left_object ON left_object.id = left_item.object_entity_id
        LEFT JOIN public.entities right_object ON right_object.id = right_item.object_entity_id
        WHERE left_set.investigation_id = v_job.investigation_id
          AND right_set.investigation_id = v_job.investigation_id
          AND left_set.status <> 'rejected' AND right_set.status <> 'rejected'
          AND left_item.operation <> 'retract' AND right_item.operation <> 'retract'
          AND left_ev.verification_state = 'verified' AND right_ev.verification_state = 'verified'
          AND left_ev.encryption_mode = 'server_searchable' AND right_ev.encryption_mode = 'server_searchable'
          AND (v_entity_id IS NULL OR left_item.subject_entity_id = v_entity_id)
          AND (NOT v_job.input ? 'predicate' OR left_item.predicate = v_job.input->>'predicate')
          AND jsonb_build_object('entity_id', left_item.object_entity_id, 'value', left_item.object_value)
              IS DISTINCT FROM jsonb_build_object('entity_id', right_item.object_entity_id, 'value', right_item.object_value)
          AND tstzrange(
            coalesce(left_item.valid_from, '-infinity'::timestamptz),
            coalesce(left_item.valid_to, 'infinity'::timestamptz), '[]'
          ) && tstzrange(
            coalesce(right_item.valid_from, '-infinity'::timestamptz),
            coalesce(right_item.valid_to, 'infinity'::timestamptz), '[]'
          )
        ORDER BY left_item.subject_entity_id, left_item.predicate, left_item.id, right_item.id
        LIMIT v_limit + 1
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'candidate_type', 'different_objects_with_overlapping_or_unspecified_validity',
        'subject', jsonb_build_object('entity_id', subject_entity_id, 'label', subject_name),
        'predicate', predicate,
        'left', jsonb_build_object(
          'change_item_id', left_change_item_id,
          'object', CASE WHEN left_object_entity_id IS NOT NULL THEN jsonb_build_object('entity_id', left_object_entity_id, 'label', left_object_name) ELSE left_object_value END,
          'valid_from', left_valid_from, 'valid_to', left_valid_to,
          'rendering', left_rendering, 'rendering_truncated', left_rendering_truncated,
          'evidence_version_id', left_evidence_version_id, 'evidence_locator', left_evidence_locator
        ),
        'right', jsonb_build_object(
          'change_item_id', right_change_item_id,
          'object', CASE WHEN right_object_entity_id IS NOT NULL THEN jsonb_build_object('entity_id', right_object_entity_id, 'label', right_object_name) ELSE right_object_value END,
          'valid_from', right_valid_from, 'valid_to', right_valid_to,
          'rendering', right_rendering, 'rendering_truncated', right_rendering_truncated,
          'evidence_version_id', right_evidence_version_id, 'evidence_locator', right_evidence_locator
        ),
        'requires_human_review', true
      ) ORDER BY result_order) FILTER (WHERE result_order <= v_limit), '[]'::jsonb),
      count(*) > v_limit
      INTO v_items, v_truncated FROM candidates;
      v_summary := jsonb_build_object(
        'entity_id', v_entity_id, 'predicate', v_job.input->>'predicate',
        'requested_limit', v_limit, 'returned_candidates', jsonb_array_length(v_items),
        'truncated', v_truncated
      );
      v_method := 'structural_object_difference_with_temporal_overlap_v1';
      v_warning := 'Items are structural conflict candidates, not findings that either assertion is false.';

    WHEN 'dossier_build' THEN
      v_entity_id := (v_job.input->>'entity_id')::uuid;
      v_limit := (v_job.input->>'limit')::integer;
      IF NOT EXISTS (SELECT 1 FROM public.entities WHERE id = v_entity_id) THEN
        RAISE EXCEPTION 'dossier entity does not exist' USING ERRCODE = '22023';
      END IF;
      WITH selected AS (
        SELECT ci.id AS change_item_id, c.id AS changeset_id, c.status AS changeset_status,
          ci.operation, ci.subject_entity_id, subject.canonical_name AS subject_name,
          ci.predicate, ci.object_entity_id, object.canonical_name AS object_name,
          ci.object_value, ci.assertion_kind, ci.valid_from, ci.valid_to,
          left(ci.public_rendering, 1000) AS public_rendering,
          char_length(ci.public_rendering) > 1000 AS public_rendering_truncated,
          ci.evidence_version_id, ci.evidence_locator,
          evidence.id AS evidence_id, evidence.label AS evidence_label,
          ev.source_type, ev.source_uri, ev.source_record_id, ev.observed_at, ev.retrieved_at,
          row_number() OVER (
            ORDER BY coalesce(ci.valid_from, ev.observed_at, ev.retrieved_at), ci.id
          ) AS result_order
        FROM public.publication_change_items ci
        JOIN public.publication_changesets c ON c.id = ci.changeset_id
        JOIN public.entities subject ON subject.id = ci.subject_entity_id
        LEFT JOIN public.entities object ON object.id = ci.object_entity_id
        JOIN public.investigation_evidence_versions ev ON ev.id = ci.evidence_version_id
        JOIN public.investigation_evidence evidence ON evidence.id = ev.evidence_id
        WHERE c.investigation_id = v_job.investigation_id AND c.status <> 'rejected'
          AND evidence.investigation_id = v_job.investigation_id
          AND ev.verification_state = 'verified' AND ev.encryption_mode = 'server_searchable'
          AND (ci.subject_entity_id = v_entity_id OR ci.object_entity_id = v_entity_id)
        ORDER BY coalesce(ci.valid_from, ev.observed_at, ev.retrieved_at), ci.id LIMIT v_limit + 1
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'change_item_id', change_item_id, 'changeset_id', changeset_id,
        'changeset_status', changeset_status, 'operation', operation,
        'subject', jsonb_build_object('entity_id', subject_entity_id, 'label', subject_name),
        'predicate', predicate,
        'object', CASE WHEN object_entity_id IS NOT NULL THEN jsonb_build_object('entity_id', object_entity_id, 'label', object_name) ELSE object_value END,
        'assertion_kind', assertion_kind, 'valid_from', valid_from, 'valid_to', valid_to,
        'public_rendering', public_rendering,
        'public_rendering_truncated', public_rendering_truncated,
        'evidence', jsonb_build_object(
          'evidence_id', evidence_id, 'evidence_version_id', evidence_version_id,
          'label', evidence_label, 'source_type', source_type, 'source_uri', source_uri,
          'source_record_id', source_record_id, 'observed_at', observed_at,
          'retrieved_at', retrieved_at, 'locator', evidence_locator
        )
      ) ORDER BY result_order) FILTER (WHERE result_order <= v_limit), '[]'::jsonb),
      count(*) > v_limit
      INTO v_items, v_truncated FROM selected;
      v_summary := jsonb_build_object(
        'entity', (SELECT jsonb_build_object(
          'entity_id', e.id, 'kind', e.kind, 'canonical_name', e.canonical_name,
          'summary', left(e.summary, 1000),
          'summary_truncated', coalesce(char_length(e.summary) > 1000, false),
          'alias_count', (SELECT count(*) FROM public.entity_aliases alias_count
            WHERE alias_count.entity_id = e.id),
          'aliases', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'scheme', left(a.scheme, 80), 'value', left(a.value, 512),
            'trust_level', a.trust_level, 'source', left(a.source, 512)
          ) ORDER BY a.scheme, a.value) FROM (
            SELECT * FROM public.entity_aliases aliases WHERE aliases.entity_id = e.id
            ORDER BY aliases.scheme, aliases.value LIMIT 20
          ) a), '[]'::jsonb),
          'aliases_truncated', (SELECT count(*) FROM public.entity_aliases alias_count
            WHERE alias_count.entity_id = e.id) > 20
        ) FROM public.entities e WHERE e.id = v_entity_id),
        'requested_limit', v_limit, 'returned_records', jsonb_array_length(v_items),
        'truncated', v_truncated
      );
      v_method := 'bounded_case_entity_evidence_index_v1';
      v_warning := 'This dossier is a bounded evidence-linked case index, not a narrative or verified conclusion.';
  END CASE;

  v_result := jsonb_build_object(
    'format', 'poli-track-analysis-v1', 'analysis_version', 'deterministic-v1',
    'job_type', v_job.job_type, 'investigation_id', v_job.investigation_id,
    'candidate_only', true, 'method', v_method, 'summary', v_summary,
    'items', v_items, 'warnings', jsonb_build_array(v_warning)
  );
  v_result := v_result || jsonb_build_object(
    'source_fingerprint_sha256', encode(extensions.digest(convert_to(v_result::text, 'UTF8'), 'sha256'), 'hex')
  );
  IF octet_length(v_result::text) > 950000 THEN
    RAISE EXCEPTION 'analysis result exceeds the bounded result budget' USING ERRCODE = '54000';
  END IF;
  RETURN v_result;
END;
$$;

-- Analysis workers may only persist the exact result produced by the
-- lease-bound deterministic reader. Other worker types retain the established
-- generic bounded completion contract.
CREATE OR REPLACE FUNCTION public.newsroom_worker_complete(
  p_job_id uuid,
  p_worker_identity text,
  p_lease_token text,
  p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.newsroom_jobs%ROWTYPE;
  v_state text;
  v_expected jsonb;
BEGIN
  SELECT * INTO v_job FROM public.newsroom_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.state <> 'running'
     OR v_job.lease_owner IS DISTINCT FROM p_worker_identity
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= now()
     OR v_job.lease_token_sha256 IS DISTINCT FROM public.newsroom_worker_token_hash(p_lease_token)
     OR p_result IS NULL OR jsonb_typeof(p_result) IS DISTINCT FROM 'object'
     OR octet_length(p_result::text) > 1048576 THEN
    RAISE EXCEPTION 'invalid or stale worker completion' USING ERRCODE = '42501';
  END IF;
  IF v_job.job_type IN (
    'evidence_compare', 'entity_resolve_candidates', 'case_graph_trace',
    'case_timeline_build', 'contradictions_find', 'dossier_build'
  ) THEN
    v_expected := public.newsroom_worker_analysis_result(
      p_job_id, p_worker_identity, p_lease_token
    );
    IF p_result IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'analysis completion does not match its lease-bound result'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  v_state := CASE WHEN v_job.cancel_requested_at IS NULL THEN 'completed' ELSE 'cancelled' END;
  UPDATE public.newsroom_jobs SET
    state = v_state,
    result = CASE WHEN v_state = 'completed' THEN p_result ELSE jsonb_build_object('reason', 'cancel_requested') END,
    progress = jsonb_build_object('stage', v_state, 'attempt', attempts),
    lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL,
    updated_at = now()
  WHERE id = p_job_id;
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', p_job_id, 'job.' || v_state, jsonb_build_object(
    'job_id', p_job_id, 'job_type', v_job.job_type,
    'state', v_state, 'worker_identity', p_worker_identity
  ));
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_' || v_state, v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'job', p_job_id,
    jsonb_build_object('job_type', v_job.job_type, 'attempt', v_job.attempts)
  );
  RETURN jsonb_build_object('job_id', p_job_id, 'state', v_state);
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_analysis_job_create(text,text,uuid,text,jsonb,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_analysis_job_create(text,text,uuid,text,jsonb,text,text)
  TO service_role;
REVOKE ALL ON FUNCTION public.newsroom_worker_analysis_result(uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_worker_analysis_result(uuid,text,text)
  TO newsroom_worker;

COMMENT ON FUNCTION public.newsroom_worker_analysis_result(uuid,text,text) IS
  'Returns a bounded deterministic candidate set only to the active analysis-job lease; it never publishes or mutates evidence.';
