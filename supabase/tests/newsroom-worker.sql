\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(39);
GRANT newsroom_worker TO postgres;

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '51000000-0000-4000-8000-000000000001', 'worker-owner-subject', 'worker-owner-client',
  'https://data.example.test/functions/v1/mcp', 'Worker test editor',
  ARRAY['investigations:read', 'investigations:write', 'jobs:read', 'jobs:cancel'],
  ARRAY['held_office'], 100
);
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '52000000-0000-4000-8000-000000000001',
  '51000000-0000-4000-8000-000000000001', 'Worker Test Editor', now(), 'active'
);
INSERT INTO public.investigations (
  id, slug, title, summary, encryption_mode, owner_editor_id
) VALUES (
  '53000000-0000-4000-8000-000000000001', 'worker-test-case', 'Worker Test Case',
  'Transactional leased worker tests.', 'server_searchable',
  '52000000-0000-4000-8000-000000000001'
);
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) VALUES (
  '53000000-0000-4000-8000-000000000001',
  '52000000-0000-4000-8000-000000000001', 'owner', 'active',
  '52000000-0000-4000-8000-000000000001'
);
INSERT INTO public.entities (id, kind, canonical_name, slug, summary) VALUES (
  '53500000-0000-4000-8000-000000000001', 'person',
  'Worker Graph Subject', 'worker-graph-subject', 'Lease-bound graph fixture.'
);

-- Keep this transaction independent of any development jobs that may already
-- exist in the database. The rollback restores their original availability.
UPDATE public.newsroom_jobs SET available_at = now() + interval '1 day';

INSERT INTO public.newsroom_jobs (
  id, investigation_id, owner_editor_id, job_type, input, idempotency_key
) VALUES (
  '54000000-0000-4000-8000-000000000001',
  '53000000-0000-4000-8000-000000000001',
  '52000000-0000-4000-8000-000000000001',
  'case_graph_trace',
  '{"entity_id":"53500000-0000-4000-8000-000000000001","maximum_depth":3,"maximum_edges":10}'::jsonb,
  'worker-lease-test-0001'
);

SELECT extensions.ok(
  NOT has_table_privilege('newsroom_worker', 'public.newsroom_jobs', 'SELECT'),
  'worker role has no direct job-table read privilege'
);
SELECT extensions.ok(
  has_function_privilege('newsroom_worker', 'public.newsroom_worker_lease(text,text[],integer)', 'EXECUTE'),
  'worker role can execute only the lease function surface'
);
SELECT extensions.ok(
  has_function_privilege(
    'newsroom_worker',
    'public.newsroom_worker_record_evidence_check(uuid,text,text,text,boolean,text,jsonb)',
    'EXECUTE'
  ),
  'worker role can record only lease-bound evidence checks'
);
SELECT extensions.ok(
  has_function_privilege(
    'newsroom_worker',
    'public.newsroom_worker_store_text_chunks(uuid,text,text,text,jsonb)',
    'EXECUTE'
  ),
  'worker role can store only lease-bound verified chunks'
);

SET ROLE newsroom_worker;
CREATE TEMP TABLE worker_test_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO worker_test_state
SELECT 'analysis_lease', public.newsroom_worker_lease(
  'worker-a', ARRAY['case_graph_trace'], 60
);
RESET ROLE;

SELECT extensions.is(
  (SELECT value->>'job_id' FROM worker_test_state WHERE name = 'analysis_lease'),
  '54000000-0000-4000-8000-000000000001',
  'lease returns the oldest eligible supported job'
);
SELECT extensions.ok(
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease') ~ '^[0-9a-f]{64}$',
  'lease returns a bounded opaque capability'
);
SELECT extensions.ok(
  public.newsroom_worker_lease(
    'worker-empty-probe', ARRAY['dossier_build'], 60
  ) IS NULL,
  'an empty eligible queue returns no invented receipt'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_worker_lease(NULL, ARRAY['dossier_build'], 60)$$,
  '22023', NULL, 'null worker identity fails closed'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_start(%L::uuid, %L, %L, 60)',
    '54000000-0000-4000-8000-000000000001', 'worker-b',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease')
  ),
  '42501', NULL,
  'another worker identity cannot start the lease'
);
SELECT extensions.lives_ok(
  format(
    'SELECT public.newsroom_worker_start(%L::uuid, %L, %L, 60)',
    '54000000-0000-4000-8000-000000000001', 'worker-a',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease')
  ),
  'the lease owner can start the job'
);

SELECT extensions.is(
  (SELECT state FROM public.newsroom_jobs WHERE id = '54000000-0000-4000-8000-000000000001'),
  'running', 'start transitions the job to running'
);
SELECT extensions.isnt(
  (SELECT lease_token_sha256 FROM public.newsroom_jobs WHERE id = '54000000-0000-4000-8000-000000000001'),
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease'),
  'the database stores only the lease-token hash'
);

SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'analysis_result', public.newsroom_worker_analysis_result(
  '54000000-0000-4000-8000-000000000001', 'worker-a',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease')
);
INSERT INTO worker_test_state
SELECT 'analysis_completion', public.newsroom_worker_complete(
  '54000000-0000-4000-8000-000000000001', 'worker-a',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease'),
  (SELECT value FROM worker_test_state WHERE name = 'analysis_result')
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'state' FROM worker_test_state WHERE name = 'analysis_completion'),
  'completed', 'the active attempt can complete the job'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_complete(%L::uuid, %L, %L, %L::jsonb)',
    '54000000-0000-4000-8000-000000000001', 'worker-a',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'analysis_lease'),
    '{"edge_count":3}'
  ),
  '42501', NULL,
  'a completed attempt capability cannot be replayed'
);

SELECT extensions.is(
  (SELECT state || ':' || jsonb_array_length(result->'items') FROM public.newsroom_jobs
   WHERE id = '54000000-0000-4000-8000-000000000001'),
  'completed:0', 'completion persists the exact bounded structured result'
);

INSERT INTO public.newsroom_jobs (
  id, investigation_id, owner_editor_id, job_type, input, idempotency_key
) VALUES (
  '54000000-0000-4000-8000-000000000002',
  '53000000-0000-4000-8000-000000000001',
  '52000000-0000-4000-8000-000000000001',
  'dossier_build', '{}'::jsonb, 'worker-cancel-test-001'
);
SELECT extensions.is(
  public.newsroom_job_cancel(
    'worker-owner-subject', 'worker-owner-client',
    '54000000-0000-4000-8000-000000000002', 'worker-cancel-key-001', 'worker-cancel-request'
  )->>'state',
  'cancelled', 'an unleased job cancels immediately'
);
SELECT extensions.is(
  (SELECT state FROM public.newsroom_jobs WHERE id = '54000000-0000-4000-8000-000000000002'),
  'cancelled', 'immediate cancellation is terminal in storage'
);

INSERT INTO public.newsroom_jobs (
  id, investigation_id, owner_editor_id, job_type, input, idempotency_key
) VALUES (
  '54000000-0000-4000-8000-000000000003',
  '53000000-0000-4000-8000-000000000001',
  '52000000-0000-4000-8000-000000000001',
  'contradictions_find', '{}'::jsonb, 'worker-retry-test-0001'
);
SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'retry_lease', public.newsroom_worker_lease(
  'worker-a', ARRAY['contradictions_find'], 60
);
INSERT INTO worker_test_state
SELECT 'retry_failure', public.newsroom_worker_fail(
  '54000000-0000-4000-8000-000000000003', 'worker-a',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'retry_lease'),
  '{"code":"DEPENDENCY_UNAVAILABLE","message":"Dependency is temporarily unavailable."}'::jsonb,
  true, 30
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'state' FROM worker_test_state WHERE name = 'retry_failure'),
  'created', 'retryable failure returns the job to created with backoff'
);
SELECT extensions.ok(
  (SELECT state = 'created' AND attempts = 1 AND available_at > now()
     AND lease_owner IS NULL AND lease_token_sha256 IS NULL
   FROM public.newsroom_jobs WHERE id = '54000000-0000-4000-8000-000000000003'),
  'retry clears the stale lease and records an unavailable-until time'
);

INSERT INTO public.newsroom_jobs (
  id, investigation_id, owner_editor_id, job_type, input, idempotency_key
) VALUES (
  '54000000-0000-4000-8000-000000000005',
  '53000000-0000-4000-8000-000000000001',
  '52000000-0000-4000-8000-000000000001',
  'diagram_export', '{"format":"svg"}'::jsonb, 'worker-cancel-race-001'
);
SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'cancel_race_lease', public.newsroom_worker_lease(
  'worker-cancel-race', ARRAY['diagram_export'], 60
);
RESET ROLE;
SELECT public.newsroom_job_cancel(
  'worker-owner-subject', 'worker-owner-client',
  '54000000-0000-4000-8000-000000000005', 'worker-cancel-race-key', 'cancel-after-lease'
);
SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'cancel_race_start', public.newsroom_worker_start(
  '54000000-0000-4000-8000-000000000005', 'worker-cancel-race',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'cancel_race_lease'), 60
);
RESET ROLE;
SELECT extensions.ok(
  (SELECT value->>'state' = 'cancelled' FROM worker_test_state WHERE name = 'cancel_race_start')
  AND (SELECT state = 'cancelled' FROM public.newsroom_jobs
       WHERE id = '54000000-0000-4000-8000-000000000005'),
  'cancellation between lease and start becomes terminal immediately'
);

INSERT INTO public.investigation_evidence (
  id, investigation_id, label, sensitivity, redistribution_policy,
  retention_policy, current_version, status, created_by_editor_id
) VALUES (
  '55000000-0000-4000-8000-000000000001',
  '53000000-0000-4000-8000-000000000001', 'Worker evidence', 'restricted',
  'forbidden', 'retain-30-days', 1, 'quarantined',
  '52000000-0000-4000-8000-000000000001'
);
INSERT INTO public.investigation_evidence_versions (
  id, evidence_id, version, encryption_mode, blob_path, plaintext_sha256,
  ciphertext_sha256, size_bytes, media_type, source_type, retrieved_at,
  connector_name, connector_version, wrapped_key_ref, created_by_editor_id
) VALUES (
  '56000000-0000-4000-8000-000000000001',
  '55000000-0000-4000-8000-000000000001', 1, 'server_searchable',
  'private/53000000-0000-4000-8000-000000000001/55000000-0000-4000-8000-000000000001/1',
  repeat('a', 64), repeat('b', 64), 128, 'text/plain', 'official_filing', now(),
  'worker-test', '1.0.0', 'vault:v1:test-wrapped-key',
  '52000000-0000-4000-8000-000000000001'
);
INSERT INTO public.newsroom_jobs (
  id, investigation_id, owner_editor_id, job_type, input, idempotency_key
) VALUES (
  '54000000-0000-4000-8000-000000000004',
  '53000000-0000-4000-8000-000000000001',
  '52000000-0000-4000-8000-000000000001', 'evidence_verify',
  '{"evidence_version_id":"56000000-0000-4000-8000-000000000001"}'::jsonb,
  'worker-evidence-test-01'
);
SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'evidence_lease', public.newsroom_worker_lease(
  'worker-evidence', ARRAY['evidence_verify'], 60
);
INSERT INTO worker_test_state
SELECT 'evidence_context', public.newsroom_worker_evidence_context(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease')
);
SELECT public.newsroom_worker_start(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'), 60
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'wrapped_key_ref' FROM worker_test_state WHERE name = 'evidence_context'),
  'vault:v1:test-wrapped-key', 'evidence context is available only through the active lease'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_store_text_chunks(%L::uuid, %L, %L, %L, %L::jsonb)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
    'plain-text-v1', '[{"chunk_index":0,"content":"premature","locator":{"line":1}}]'
  ),
  '42501', NULL, 'text chunks cannot be stored before all required checks pass'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_record_evidence_check(%L::uuid, %L, %L, %L, true, %L, %L::jsonb)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    repeat('0', 64), 'ciphertext_sha256', repeat('b', 64),
    jsonb_build_object(
      'expected_sha256', repeat('b', 64), 'actual_sha256', repeat('b', 64), 'bytes', 128
    )::text
  ),
  '42501', NULL, 'a stale or invented lease token cannot record an evidence check'
);

SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'ciphertext_check', public.newsroom_worker_record_evidence_check(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
  'ciphertext_sha256', true, repeat('b', 64), jsonb_build_object(
    'expected_sha256', repeat('b', 64), 'actual_sha256', repeat('b', 64), 'bytes', 128
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'verification_state' FROM worker_test_state WHERE name = 'ciphertext_check'),
  'pending_hash', 'one passing digest check cannot prematurely verify evidence'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_record_evidence_check(%L::uuid, %L, %L, %L, true, %L, %L::jsonb)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
    'plaintext_sha256', repeat('c', 64),
    jsonb_build_object(
      'expected_sha256', repeat('a', 64), 'actual_sha256', repeat('c', 64), 'bytes', 128
    )::text
  ),
  '22000', NULL, 'a passing digest assertion must equal immutable evidence metadata'
);

SET ROLE newsroom_worker;
SELECT public.newsroom_worker_record_evidence_check(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
  'plaintext_sha256', true, repeat('a', 64), jsonb_build_object(
    'expected_sha256', repeat('a', 64), 'actual_sha256', repeat('a', 64), 'bytes', 128
  )
);
SELECT public.newsroom_worker_record_evidence_check(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
  'malware_scan', true, repeat('a', 64),
  '{"engine":"ClamAV","signature_version":"test-1","result":"clean"}'::jsonb
);
INSERT INTO worker_test_state
SELECT 'mime_check', public.newsroom_worker_record_evidence_check(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
  'mime_validation', true, repeat('a', 64),
  '{"declared":"text/plain","detected":"text/plain"}'::jsonb
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'verification_state' FROM worker_test_state WHERE name = 'mime_check'),
  'verified', 'the final required passing check verifies the evidence version'
);
SELECT extensions.ok(
  (SELECT ev.verification_state = 'verified' AND e.status = 'available'
   FROM public.investigation_evidence_versions ev
   JOIN public.investigation_evidence e ON e.id = ev.evidence_id
   WHERE ev.id = '56000000-0000-4000-8000-000000000001'),
  'canonical evidence and parent status transitions are persisted together'
);

SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'chunks_first', public.newsroom_worker_store_text_chunks(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
  'plain-text-v1', '[
    {"chunk_index":0,"content":"First complete evidence chunk.","locator":{"line_from":1,"line_to":1}},
    {"chunk_index":1,"content":"Second complete evidence chunk.","locator":{"line_from":2,"line_to":2}}
  ]'::jsonb
);
RESET ROLE;
SELECT extensions.is(
  (SELECT (value->>'inserted')::integer FROM worker_test_state WHERE name = 'chunks_first'),
  2, 'verified evidence chunks are inserted through the active lease'
);
SELECT extensions.results_eq(
  $$SELECT chunk_index, content FROM public.investigation_text_chunks
    WHERE evidence_version_id = '56000000-0000-4000-8000-000000000001'
    ORDER BY chunk_index$$,
  $$VALUES (0, 'First complete evidence chunk.'::text),
           (1, 'Second complete evidence chunk.'::text)$$,
  'stored chunk content and order match the complete worker payload'
);

SET ROLE newsroom_worker;
INSERT INTO worker_test_state
SELECT 'chunks_replay', public.newsroom_worker_store_text_chunks(
  '54000000-0000-4000-8000-000000000004', 'worker-evidence',
  (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
  'plain-text-v1', '[
    {"chunk_index":0,"content":"First complete evidence chunk.","locator":{"line_from":1,"line_to":1}},
    {"chunk_index":1,"content":"Second complete evidence chunk.","locator":{"line_from":2,"line_to":2}}
  ]'::jsonb
);
RESET ROLE;
SELECT extensions.is(
  (SELECT (value->>'reused')::integer FROM worker_test_state WHERE name = 'chunks_replay'),
  2, 'an exact chunk replay is idempotently reused'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_store_text_chunks(%L::uuid, %L, %L, %L, %L::jsonb)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
    'plain-text-v1',
    '[{"chunk_index":0,"content":"silently changed","locator":{"line_from":1,"line_to":1}}]'
  ),
  '23505', NULL, 'an immutable chunk replay with different content fails loudly'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_store_text_chunks(%L::uuid, %L, %L, %L, %L::jsonb)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
    'duplicate-index-v1',
    '[{"chunk_index":0,"content":"one","locator":{}},{"chunk_index":0,"content":"two","locator":{}}]'
  ),
  '23505', NULL, 'duplicate indexes in one chunk batch are rejected atomically'
);
SELECT extensions.ok(
  (SELECT count(*) >= 5 FROM public.newsroom_audit_events
   WHERE investigation_id = '53000000-0000-4000-8000-000000000001'
     AND event_type IN ('evidence_check_recorded', 'evidence_indexed')),
  'evidence checks and indexing append content-free audit events'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_outbox_events
   WHERE aggregate_id = '56000000-0000-4000-8000-000000000001'
     AND event_type = 'evidence.verified'),
  1, 'the evidence verification transition emits one outbox event'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_heartbeat(%L::uuid, %L, %L, NULL::jsonb, 60)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease')
  ),
  '42501', NULL, 'null progress fails closed'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_complete(%L::uuid, %L, %L, NULL::jsonb)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease')
  ),
  '42501', NULL, 'null result fails closed'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_fail(%L::uuid, %L, %L, %L::jsonb, false, 30)',
    '54000000-0000-4000-8000-000000000004', 'worker-evidence',
    (SELECT value->>'lease_token' FROM worker_test_state WHERE name = 'evidence_lease'),
    '{"code":"BAD_INPUT","message":"Rejected.","provider_token":"must-not-log"}'
  ),
  '42501', NULL, 'error payloads reject unknown secret-bearing fields'
);

SELECT extensions.ok(
  (SELECT count(*) >= 4 FROM public.newsroom_audit_events
   WHERE investigation_id = '53000000-0000-4000-8000-000000000001'
     AND event_type IN ('job_leased', 'job_completed', 'job_cancelled', 'job_retry_scheduled')),
  'worker transitions append investigation audit events'
);
SELECT extensions.ok(
  (SELECT count(*) >= 3 FROM public.newsroom_outbox_events
   WHERE aggregate_type = 'job'
     AND event_type IN ('job.completed', 'job.cancelled', 'job.retry_scheduled')),
  'terminal and retry transitions emit transactional outbox events'
);

SELECT * FROM extensions.finish();
ROLLBACK;
