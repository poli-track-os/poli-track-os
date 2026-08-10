\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(43);
GRANT newsroom_worker TO postgres;

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '81000000-0000-4000-8000-000000000001', 'analysis-owner-subject', 'analysis-owner-client',
  'https://data.example.test/functions/v1/mcp', 'Analysis test editor',
  ARRAY['evidence:read', 'jobs:read', 'jobs:cancel'], ARRAY['held_office'], 100
);
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '82000000-0000-4000-8000-000000000001',
  '81000000-0000-4000-8000-000000000001', 'Analysis Test Editor', now(), 'active'
);
INSERT INTO public.investigations (
  id, slug, title, summary, encryption_mode, owner_editor_id
) VALUES
  ('83000000-0000-4000-8000-000000000001', 'analysis-test-case', 'Analysis Test Case',
   'Deterministic analysis worker test.', 'server_searchable', '82000000-0000-4000-8000-000000000001'),
  ('83000000-0000-4000-8000-000000000002', 'analysis-foreign-case', 'Foreign Analysis Case',
   'Cross-case isolation fixture.', 'server_searchable', '82000000-0000-4000-8000-000000000001'),
  ('83000000-0000-4000-8000-000000000003', 'analysis-e2ee-case', 'E2EE Analysis Case',
   'Local-only analysis fixture.', 'end_to_end', '82000000-0000-4000-8000-000000000001');
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) SELECT id, '82000000-0000-4000-8000-000000000001', 'owner', 'active',
         '82000000-0000-4000-8000-000000000001'
  FROM public.investigations WHERE id IN (
    '83000000-0000-4000-8000-000000000001',
    '83000000-0000-4000-8000-000000000002',
    '83000000-0000-4000-8000-000000000003'
  );

INSERT INTO public.entities (id, kind, canonical_name, slug, summary) VALUES
  ('84000000-0000-4000-8000-000000000001', 'person', 'Alex Reporter', 'alex-reporter', 'Named subject.'),
  ('84000000-0000-4000-8000-000000000002', 'company', 'Alpha Holdings AG', 'alpha-holdings-ag', 'First filing company.'),
  ('84000000-0000-4000-8000-000000000003', 'company', 'Beta Holdings AG', 'beta-holdings-ag', 'Second filing company.');
INSERT INTO public.entity_aliases (entity_id, scheme, value, source, trust_level) VALUES
  ('84000000-0000-4000-8000-000000000001', 'name', 'A. Reporter', 'official-register', 4),
  ('84000000-0000-4000-8000-000000000002', 'opencorporates', 'ch:alpha-42', 'official-register', 4);

INSERT INTO public.investigation_evidence (
  id, investigation_id, label, sensitivity, redistribution_policy,
  retention_policy, current_version, status, created_by_editor_id
) VALUES
  ('85000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001',
   'Alpha officer filing', 'restricted', 'metadata_only', 'retain-legal', 1, 'available', '82000000-0000-4000-8000-000000000001'),
  ('85000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000001',
   'Beta officer filing', 'restricted', 'metadata_only', 'retain-legal', 1, 'available', '82000000-0000-4000-8000-000000000001'),
  ('85000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000002',
   'Foreign filing', 'restricted', 'forbidden', 'retain-legal', 1, 'available', '82000000-0000-4000-8000-000000000001');
INSERT INTO public.investigation_evidence_versions (
  id, evidence_id, version, encryption_mode, blob_path, plaintext_sha256,
  ciphertext_sha256, size_bytes, media_type, source_uri, source_record_id,
  retrieved_at, observed_at, connector_name, connector_version, parser_version,
  locators, derivation, wrapped_key_ref, verification_state, created_by_editor_id,
  source_type
) VALUES
  ('86000000-0000-4000-8000-000000000001', '85000000-0000-4000-8000-000000000001', 1,
   'server_searchable', 'private/83000000-0000-4000-8000-000000000001/85000000-0000-4000-8000-000000000001/1',
   repeat('a',64), repeat('1',64), 100, 'text/plain', 'https://register.example/alpha', 'ALPHA-42',
   '2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z', 'test-register', '1.0', 'plain-text-v1',
   '[{"page":1}]', '{"pipeline":"test"}', 'vault:v1:alpha', 'verified',
   '82000000-0000-4000-8000-000000000001', 'official_filing'),
  ('86000000-0000-4000-8000-000000000002', '85000000-0000-4000-8000-000000000002', 1,
   'server_searchable', 'private/83000000-0000-4000-8000-000000000001/85000000-0000-4000-8000-000000000002/1',
   repeat('b',64), repeat('2',64), 110, 'text/plain', 'https://register.example/beta', 'BETA-73',
   '2026-02-02T00:00:00Z', '2026-02-01T00:00:00Z', 'test-register', '1.0', 'plain-text-v1',
   '[{"page":2}]', '{"pipeline":"test"}', 'vault:v1:beta', 'verified',
   '82000000-0000-4000-8000-000000000001', 'official_filing'),
  ('86000000-0000-4000-8000-000000000003', '85000000-0000-4000-8000-000000000003', 1,
   'server_searchable', 'private/83000000-0000-4000-8000-000000000002/85000000-0000-4000-8000-000000000003/1',
   repeat('c',64), repeat('3',64), 120, 'text/plain', 'https://register.example/foreign', 'FOREIGN-1',
   '2026-03-02T00:00:00Z', '2026-03-01T00:00:00Z', 'test-register', '1.0', 'plain-text-v1',
   '[{"page":3}]', '{"pipeline":"test"}', 'vault:v1:foreign', 'verified',
   '82000000-0000-4000-8000-000000000001', 'official_filing');
INSERT INTO public.investigation_text_chunks (
  evidence_version_id, parser_version, chunk_index, content, locator
) VALUES
  ('86000000-0000-4000-8000-000000000001', 'plain-text-v1', 0,
   'The Alpha filing records Alex Reporter as company officer.', '{"page":1,"line_from":1,"line_to":1}'),
  ('86000000-0000-4000-8000-000000000002', 'plain-text-v1', 0,
   'The Beta filing records Alex Reporter as company officer.', '{"page":2,"line_from":1,"line_to":1}'),
  ('86000000-0000-4000-8000-000000000001', 'plain-text-v1', 1,
   'Both filings use the same registered-address paragraph.', '{"page":1,"line_from":2,"line_to":2}'),
  ('86000000-0000-4000-8000-000000000002', 'plain-text-v1', 1,
   'Both filings use the same registered-address paragraph.', '{"page":2,"line_from":2,"line_to":2}'),
  ('86000000-0000-4000-8000-000000000003', 'plain-text-v1', 0,
   'Foreign case content must never cross the case boundary.', '{"page":3,"line_from":1,"line_to":1}');

SELECT set_config('newsroom.changeset_transition', 'allowed', true);
INSERT INTO public.publication_changesets (
  id, investigation_id, title, rationale, created_by_editor_id, status, content_sha256
) VALUES
  ('87000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001',
   'Alpha officer candidate', 'Official Alpha filing candidate.', '82000000-0000-4000-8000-000000000001', 'draft', repeat('d',64)),
  ('87000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000001',
   'Beta officer candidate', 'Official Beta filing candidate.', '82000000-0000-4000-8000-000000000001', 'draft', repeat('e',64));
INSERT INTO public.publication_change_items (
  id, changeset_id, ordinal, operation, subject_entity_id, predicate,
  object_entity_id, assertion_kind, valid_from, valid_to,
  evidence_version_id, evidence_locator, public_rendering, item_sha256
) VALUES
  ('88000000-0000-4000-8000-000000000001', '87000000-0000-4000-8000-000000000001', 1, 'create',
   '84000000-0000-4000-8000-000000000001', 'company_officer_of', '84000000-0000-4000-8000-000000000002',
   'extraction', '2025-01-01T00:00:00Z', NULL, '86000000-0000-4000-8000-000000000001',
   '{"page":1,"line_from":1,"line_to":1}', 'The Alpha filing records Alex Reporter as an officer of Alpha Holdings AG.', repeat('f',64)),
  ('88000000-0000-4000-8000-000000000002', '87000000-0000-4000-8000-000000000002', 1, 'create',
   '84000000-0000-4000-8000-000000000001', 'company_officer_of', '84000000-0000-4000-8000-000000000003',
   'extraction', '2025-06-01T00:00:00Z', NULL, '86000000-0000-4000-8000-000000000002',
   '{"page":2,"line_from":1,"line_to":1}', 'The Beta filing records Alex Reporter as an officer of Beta Holdings AG.', repeat('0',64));
SELECT set_config('newsroom.changeset_transition', '', true);

SELECT extensions.is(
  (SELECT contradiction_mode FROM public.publication_predicate_policies WHERE predicate = 'company_officer_of'),
  'none', 'multi-valued predicates do not become contradiction rules implicitly'
);
UPDATE public.publication_predicate_policies
SET contradiction_mode = 'single_object_per_interval'
WHERE predicate = 'company_officer_of';

-- Isolate this transactional test from queued jobs in the developer database.
UPDATE public.newsroom_jobs SET available_at = now() + interval '1 day';

CREATE TEMP TABLE analysis_results (
  job_type text PRIMARY KEY, job_id uuid NOT NULL, result jsonb NOT NULL
) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.run_analysis(p_job_type text, p_input jsonb, p_key text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_receipt jsonb;
  v_lease jsonb;
  v_result jsonb;
BEGIN
  v_receipt := public.newsroom_analysis_job_create(
    'analysis-owner-subject', 'analysis-owner-client',
    '83000000-0000-4000-8000-000000000001', p_job_type, p_input, p_key, 'analysis-test-request'
  );
  v_lease := public.newsroom_worker_lease('analysis-worker', ARRAY[p_job_type], 60);
  PERFORM public.newsroom_worker_start(
    (v_lease->>'job_id')::uuid, 'analysis-worker', v_lease->>'lease_token', 60
  );
  v_result := public.newsroom_worker_analysis_result(
    (v_lease->>'job_id')::uuid, 'analysis-worker', v_lease->>'lease_token'
  );
  PERFORM public.newsroom_worker_complete(
    (v_lease->>'job_id')::uuid, 'analysis-worker', v_lease->>'lease_token', v_result
  );
  INSERT INTO analysis_results VALUES (p_job_type, (v_receipt->>'job_id')::uuid, v_result);
  RETURN v_result;
END;
$$;

SELECT extensions.ok(
  has_function_privilege('newsroom_worker', 'public.newsroom_worker_analysis_result(uuid,text,text)', 'EXECUTE'),
  'worker can execute only the lease-bound analysis result function'
);
SELECT extensions.ok(
  NOT has_function_privilege('service_role', 'public.newsroom_worker_analysis_result(uuid,text,text)', 'EXECUTE'),
  'service role cannot execute private analysis reads'
);
SELECT extensions.ok(
  NOT has_table_privilege('newsroom_worker', 'public.investigation_text_chunks', 'SELECT')
  AND NOT has_table_privilege('newsroom_worker', 'public.publication_change_items', 'SELECT'),
  'worker has no direct read privileges on private source tables'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'case_graph_trace','{"entity_id":"84000000-0000-4000-8000-000000000001","execute_sql":"select *"}'::jsonb,
    'analysis-invalid-0001','invalid-request')$$,
  '22023', NULL, 'analysis inputs reject unknown fields'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000003',
    'dossier_build','{"entity_id":"84000000-0000-4000-8000-000000000001"}'::jsonb,
    'analysis-e2ee-denied-001','e2ee-request')$$,
  '0A000', NULL, 'E2EE analysis remains local-only'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_analysis_job_create(
    'analysis-owner-subject','wrong-oauth-client','83000000-0000-4000-8000-000000000001',
    'dossier_build','{"entity_id":"84000000-0000-4000-8000-000000000001"}'::jsonb,
    'analysis-wrong-client-001','wrong-client-request')$$,
  '42501', NULL, 'analysis creation binds the subject to its exact OAuth client'
);

CREATE TEMP TABLE replay_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO replay_state VALUES (
  'first', public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'dossier_build','{"entity_id":"84000000-0000-4000-8000-000000000001","limit":5}'::jsonb,
    'analysis-replay-key-0001','replay-first'
  )
), (
  'second', public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'dossier_build','{"limit":5,"entity_id":"84000000-0000-4000-8000-000000000001"}'::jsonb,
    'analysis-replay-key-0001','replay-second'
  )
);
SELECT extensions.ok(
  (SELECT value->>'job_id' FROM replay_state WHERE name='first')
    = (SELECT value->>'job_id' FROM replay_state WHERE name='second')
  AND (SELECT (value->>'idempotent_replay')::boolean FROM replay_state WHERE name='second'),
  'normalized equivalent input replays one job without duplicate side effects'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'dossier_build','{"entity_id":"84000000-0000-4000-8000-000000000001","limit":6}'::jsonb,
    'analysis-replay-key-0001','replay-collision')$$,
  '23505', NULL, 'an idempotency key cannot be reused for different normalized input'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_outbox_events
   WHERE aggregate_id = (SELECT (value->>'job_id')::uuid FROM replay_state WHERE name='first')
     AND event_type='analysis.requested'),
  1, 'idempotent replay emits one request event'
);
UPDATE public.newsroom_jobs SET available_at = now() + interval '1 day'
WHERE id = (SELECT (value->>'job_id')::uuid FROM replay_state WHERE name='first');

DO $analysis_jobs$
BEGIN
  PERFORM pg_temp.run_analysis('evidence_compare', jsonb_build_object(
    'evidence_version_ids', jsonb_build_array(
      '86000000-0000-4000-8000-000000000001', '86000000-0000-4000-8000-000000000002'
    ), 'excerpt_limit', 2
  ), 'analysis-compare-0001');
  PERFORM pg_temp.run_analysis('entity_resolve_candidates',
    '{"name":"A. Reporter","kind":"person","limit":5}', 'analysis-entity-0001');
  PERFORM pg_temp.run_analysis('case_graph_trace',
    '{"entity_id":"84000000-0000-4000-8000-000000000001","maximum_depth":2,"maximum_edges":10}',
    'analysis-graph-0001');
  PERFORM pg_temp.run_analysis('case_timeline_build',
    '{"entity_id":"84000000-0000-4000-8000-000000000001","limit":3}', 'analysis-timeline-0001');
  PERFORM pg_temp.run_analysis('contradictions_find',
    '{"entity_id":"84000000-0000-4000-8000-000000000001","predicate":"company_officer_of","limit":10}',
    'analysis-contradiction-0001');
  PERFORM pg_temp.run_analysis('dossier_build',
    '{"entity_id":"84000000-0000-4000-8000-000000000001","limit":20}', 'analysis-dossier-0001');
END;
$analysis_jobs$;

SELECT extensions.is(
  (SELECT count(*)::integer FROM analysis_results), 6,
  'all six advertised analysis jobs execute'
);
SELECT extensions.ok(
  NOT EXISTS (SELECT 1 FROM analysis_results WHERE result->>'format' <> 'poli-track-analysis-v1'
    OR result->>'candidate_only' <> 'true' OR result->>'source_fingerprint_sha256' !~ '^[0-9a-f]{64}$'),
  'every result is candidate-only and carries a deterministic source fingerprint'
);
SELECT extensions.is(
  (SELECT jsonb_array_length(result->'items') FROM analysis_results WHERE job_type = 'evidence_compare'), 2,
  'evidence comparison returns exactly the two authorized verified versions'
);
SELECT extensions.is(
  (SELECT result->'items'->0->'excerpts'->0->>'content' FROM analysis_results WHERE job_type = 'evidence_compare'),
  'The Alpha filing records Alex Reporter as company officer.',
  'evidence comparison returns an exact cited excerpt rather than generated prose'
);
SELECT extensions.is(
  (SELECT (result->'items'->0->>'chunk_count')::integer FROM analysis_results WHERE job_type = 'evidence_compare'),
  2, 'comparison reports the total chunk count rather than the excerpt sample size'
);
SELECT extensions.is(
  (SELECT jsonb_array_length(result->'summary'->'shared_chunk_groups') FROM analysis_results WHERE job_type = 'evidence_compare'),
  1, 'comparison identifies exact shared passage groups with source occurrences'
);
SELECT extensions.is(
  (SELECT result->'items'->0->>'excerpts_truncated' FROM analysis_results WHERE job_type = 'evidence_compare'),
  'false', 'comparison explicitly reports whether its exact excerpt sample was truncated'
);
SELECT extensions.ok(
  (SELECT result->'items'->0->'excerpts'->0 ? 'content_truncated'
      AND result->'summary'->'shared_chunk_groups'->0 ? 'excerpt_truncated'
   FROM analysis_results WHERE job_type = 'evidence_compare'),
  'comparison discloses truncation separately for excerpted chunks and shared passages'
);
SELECT extensions.is(
  (SELECT result->'items'->0->>'entity_id' FROM analysis_results WHERE job_type = 'entity_resolve_candidates'),
  '84000000-0000-4000-8000-000000000001',
  'entity resolution returns the exact alias match first'
);
SELECT extensions.is(
  (SELECT result->'items'->0->>'score_basis' FROM analysis_results WHERE job_type = 'entity_resolve_candidates'),
  'exact_alias', 'entity resolution explains its deterministic score basis'
);
SELECT extensions.ok(
  (SELECT (result->'items'->0->>'alias_count')::integer = 1
      AND NOT (result->'items'->0->>'aliases_truncated')::boolean
      AND NOT (result->'items'->0->>'summary_truncated')::boolean
   FROM analysis_results WHERE job_type = 'entity_resolve_candidates'),
  'entity candidates disclose nested alias and summary truncation'
);
SELECT extensions.is(
  (SELECT jsonb_array_length(result->'items') FROM analysis_results WHERE job_type = 'case_graph_trace'), 2,
  'case graph returns both evidence-linked company edges'
);
SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1 FROM analysis_results, jsonb_array_elements(result->'items') item
    WHERE job_type = 'case_graph_trace' AND NOT item ? 'evidence_version_id'
  ), 'every graph edge retains an evidence-version reference'
);
SELECT extensions.is(
  (SELECT jsonb_array_length(result->'items') FROM analysis_results WHERE job_type = 'case_timeline_build'), 3,
  'timeline returns only its caller-requested bounded event sample'
);
SELECT extensions.ok(
  (SELECT (result->'summary'->>'truncated')::boolean
      AND (result->'summary'->>'requested_limit')::integer = 3
      AND (result->'summary'->>'returned_events')::integer = 3
   FROM analysis_results WHERE job_type = 'case_timeline_build'),
  'timeline lookahead discloses that a fourth event was omitted'
);
SELECT extensions.is(
  (SELECT jsonb_array_length(result->'items') FROM analysis_results WHERE job_type = 'contradictions_find'), 1,
  'structural contradiction analysis finds the overlapping different-object candidate'
);
SELECT extensions.is(
  (SELECT result->'items'->0->>'requires_human_review' FROM analysis_results WHERE job_type = 'contradictions_find'),
  'true', 'contradiction candidate explicitly requires human review'
);
SELECT extensions.is(
  (SELECT jsonb_array_length(result->'items') FROM analysis_results WHERE job_type = 'dossier_build'), 2,
  'dossier is a bounded index of both case records linked to the entity'
);
SELECT extensions.is(
  (SELECT result->'summary'->'entity'->>'canonical_name' FROM analysis_results WHERE job_type = 'dossier_build'),
  'Alex Reporter', 'dossier identifies its exact canonical subject'
);
SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1 FROM analysis_results
    WHERE job_type IN ('entity_resolve_candidates', 'case_graph_trace', 'contradictions_find', 'dossier_build')
      AND (NOT result->'summary' ? 'requested_limit' OR NOT result->'summary' ? 'truncated')
  ), 'every record-limited analysis discloses its requested limit and truncation state'
);
SELECT extensions.ok(
  (SELECT bool_and(item ? 'public_rendering_truncated')
   FROM analysis_results, jsonb_array_elements(result->'items') item
   WHERE job_type = 'case_graph_trace')
  AND (SELECT bool_and(item ? 'title_truncated')
   FROM analysis_results, jsonb_array_elements(result->'items') item
   WHERE job_type = 'case_timeline_build')
  AND (SELECT bool_and(item->'left' ? 'rendering_truncated' AND item->'right' ? 'rendering_truncated')
   FROM analysis_results, jsonb_array_elements(result->'items') item
   WHERE job_type = 'contradictions_find')
  AND (SELECT bool_and(item ? 'public_rendering_truncated')
   FROM analysis_results, jsonb_array_elements(result->'items') item
   WHERE job_type = 'dossier_build'),
  'every bounded nested rendering explicitly reports truncation'
);
SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1 FROM analysis_results
    WHERE result::text LIKE '%Foreign case content%' OR result::text LIKE '%86000000-0000-4000-8000-000000000003%'
  ), 'no analysis result leaks the foreign investigation evidence'
);
SELECT extensions.lives_ok(
  $$SELECT public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'evidence_compare','{"evidence_version_ids":["86000000-0000-4000-8000-000000000001","86000000-0000-4000-8000-000000000003"]}'::jsonb,
    'analysis-foreign-0001','foreign-request')$$,
  'cross-case comparison can enqueue before the lease-bound source check'
);

-- Execute the cross-case job far enough to prove the protected reader rejects it.
CREATE TEMP TABLE foreign_lease(value jsonb) ON COMMIT DROP;
INSERT INTO foreign_lease SELECT public.newsroom_worker_lease('analysis-foreign-worker', ARRAY['evidence_compare'], 60);
SELECT public.newsroom_worker_start(
  (value->>'job_id')::uuid, 'analysis-foreign-worker', value->>'lease_token', 60
) FROM foreign_lease;
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_worker_analysis_result(
    (SELECT (value->>'job_id')::uuid FROM foreign_lease), 'analysis-foreign-worker',
    (SELECT value->>'lease_token' FROM foreign_lease)
  )$$,
  '42501', NULL, 'lease-bound source validation rejects a foreign evidence version'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_worker_analysis_result(
    (SELECT job_id FROM analysis_results WHERE job_type='dossier_build'),
    'analysis-worker', repeat('0',64)
  )$$,
  '42501', NULL, 'stale or forged lease capabilities cannot replay an analysis read'
);

CREATE TEMP TABLE substitution_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO substitution_state VALUES (
  'receipt', public.newsroom_analysis_job_create(
    'analysis-owner-subject', 'analysis-owner-client',
    '83000000-0000-4000-8000-000000000001', 'entity_resolve_candidates',
    '{"name":"Alex Reporter","limit":5}', 'analysis-substitution-0001', 'substitution-request'
  )
);
INSERT INTO substitution_state VALUES (
  'lease', public.newsroom_worker_lease('analysis-substitution-worker', ARRAY['entity_resolve_candidates'], 60)
);
SELECT public.newsroom_worker_start(
  (value->>'job_id')::uuid, 'analysis-substitution-worker', value->>'lease_token', 60
) FROM substitution_state WHERE name = 'lease';
INSERT INTO substitution_state
SELECT 'result', public.newsroom_worker_analysis_result(
  (value->>'job_id')::uuid, 'analysis-substitution-worker', value->>'lease_token'
) FROM substitution_state WHERE name = 'lease';
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_complete(%L::uuid,%L,%L,%L::jsonb)',
    (SELECT value->>'job_id' FROM substitution_state WHERE name='lease'),
    'analysis-substitution-worker',
    (SELECT value->>'lease_token' FROM substitution_state WHERE name='lease'),
    (SELECT (value || '{"items":[]}'::jsonb)::text FROM substitution_state WHERE name='result')
  ),
  '42501', NULL, 'generic completion rejects worker-substituted analysis output'
);
SELECT public.newsroom_worker_complete(
  (SELECT (value->>'job_id')::uuid FROM substitution_state WHERE name='lease'),
  'analysis-substitution-worker',
  (SELECT value->>'lease_token' FROM substitution_state WHERE name='lease'),
  (SELECT value FROM substitution_state WHERE name='result')
);
SELECT extensions.is(
  (SELECT state FROM public.newsroom_jobs
   WHERE id = (SELECT (value->>'job_id')::uuid FROM substitution_state WHERE name='lease')),
  'completed', 'the exact lease-bound result still completes normally'
);

CREATE TEMP TABLE stale_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO stale_state VALUES (
  'receipt', public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'dossier_build','{"entity_id":"84000000-0000-4000-8000-000000000001","limit":5}'::jsonb,
    'analysis-stale-source-0001','stale-source-request'
  )
);
INSERT INTO stale_state VALUES (
  'lease', public.newsroom_worker_lease('analysis-stale-worker', ARRAY['dossier_build'], 60)
);
SELECT public.newsroom_worker_start(
  (value->>'job_id')::uuid, 'analysis-stale-worker', value->>'lease_token', 60
) FROM stale_state WHERE name='lease';
INSERT INTO stale_state SELECT 'result', public.newsroom_worker_analysis_result(
  (value->>'job_id')::uuid, 'analysis-stale-worker', value->>'lease_token'
) FROM stale_state WHERE name='lease';
UPDATE public.entities SET summary='Mutated after analysis read.'
WHERE id='84000000-0000-4000-8000-000000000001';
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_complete(%L::uuid,%L,%L,%L::jsonb)',
    (SELECT value->>'job_id' FROM stale_state WHERE name='lease'),
    'analysis-stale-worker',
    (SELECT value->>'lease_token' FROM stale_state WHERE name='lease'),
    (SELECT value::text FROM stale_state WHERE name='result')
  ),
  '42501', NULL, 'completion rejects a result whose source changed after the worker read it'
);
SELECT extensions.is(
  (SELECT state FROM public.newsroom_jobs
   WHERE id=(SELECT (value->>'job_id')::uuid FROM stale_state WHERE name='lease')),
  'running', 'a rejected stale result does not partially complete its job'
);
UPDATE public.entities SET summary='Named subject.'
WHERE id='84000000-0000-4000-8000-000000000001';
SELECT public.newsroom_worker_complete(
  (SELECT (value->>'job_id')::uuid FROM stale_state WHERE name='lease'),
  'analysis-stale-worker', (SELECT value->>'lease_token' FROM stale_state WHERE name='lease'),
  (SELECT value FROM stale_state WHERE name='result')
);

CREATE TEMP TABLE expired_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO expired_state VALUES (
  'receipt', public.newsroom_analysis_job_create(
    'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
    'entity_resolve_candidates','{"name":"Alex Reporter","limit":5}'::jsonb,
    'analysis-expired-lease-001','expired-lease-request'
  )
);
INSERT INTO expired_state VALUES (
  'lease', public.newsroom_worker_lease('analysis-expired-worker', ARRAY['entity_resolve_candidates'], 60)
);
SELECT public.newsroom_worker_start(
  (value->>'job_id')::uuid, 'analysis-expired-worker', value->>'lease_token', 60
) FROM expired_state WHERE name='lease';
UPDATE public.newsroom_jobs SET lease_expires_at=now()-interval '1 second'
WHERE id=(SELECT (value->>'job_id')::uuid FROM expired_state WHERE name='lease');
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_worker_analysis_result(
    (SELECT (value->>'job_id')::uuid FROM expired_state WHERE name='lease'),
    'analysis-expired-worker', (SELECT value->>'lease_token' FROM expired_state WHERE name='lease')
  )$$,
  '42501', NULL, 'an expired lease cannot read analysis source data'
);

CREATE TEMP TABLE cancelled_state (value jsonb) ON COMMIT DROP;
INSERT INTO cancelled_state SELECT public.newsroom_analysis_job_create(
  'analysis-owner-subject','analysis-owner-client','83000000-0000-4000-8000-000000000001',
  'dossier_build','{"entity_id":"84000000-0000-4000-8000-000000000001","limit":5}'::jsonb,
  'analysis-cancel-created-001','cancel-created-request'
);
SELECT extensions.is(
  public.newsroom_job_cancel(
    'analysis-owner-subject','analysis-owner-client',
    (SELECT (value->>'job_id')::uuid FROM cancelled_state),
    'analysis-cancel-key-0001','cancel-request'
  )->>'state',
  'cancelled', 'a queued analysis job cancels before any source read'
);
SELECT extensions.ok(
  NOT EXISTS (SELECT 1 FROM analysis_results r JOIN public.newsroom_jobs j ON j.id = r.job_id
    WHERE j.state <> 'completed' OR j.result IS DISTINCT FROM r.result),
  'all six structured results are persisted through the canonical completion path'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_outbox_events
   WHERE aggregate_id IN (SELECT job_id FROM analysis_results) AND event_type = 'job.completed'),
  6, 'every completed analysis emits one completion outbox event'
);

SELECT extensions.diag((
  SELECT jsonb_build_object(
    'comparison_summary', (SELECT result->'summary' FROM analysis_results WHERE job_type = 'evidence_compare'),
    'comparison_first_item', (SELECT result->'items'->0 FROM analysis_results WHERE job_type = 'evidence_compare'),
    'timeline_summary', (SELECT result->'summary' FROM analysis_results WHERE job_type = 'case_timeline_build'),
    'contradiction_summary', (SELECT result->'summary' FROM analysis_results WHERE job_type = 'contradictions_find'),
    'substitution_job_state', (SELECT state FROM public.newsroom_jobs
      WHERE id = (SELECT (value->>'job_id')::uuid FROM substitution_state WHERE name='lease'))
  )::text
));

SELECT * FROM extensions.finish();
ROLLBACK;
