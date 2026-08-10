\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(17);

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '61000000-0000-4000-8000-000000000001', 'key-editor-subject', 'key-browser-client',
  'https://data.example.test/functions/v1/mcp', 'Key preparation editor',
  ARRAY['evidence:write'], ARRAY['held_office'], 100
);
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '62000000-0000-4000-8000-000000000001',
  '61000000-0000-4000-8000-000000000001', 'Key Test Editor', now(), 'active'
);
INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '61000000-0000-4000-8000-000000000002', 'other-key-editor', 'key-browser-client',
  'https://data.example.test/functions/v1/mcp', 'Other key editor',
  ARRAY['evidence:write'], ARRAY['held_office'], 100
);
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '62000000-0000-4000-8000-000000000002',
  '61000000-0000-4000-8000-000000000002', 'Other Key Editor', now(), 'active'
);
INSERT INTO public.investigations (
  id, slug, title, summary, encryption_mode, owner_editor_id
) VALUES
  (
    '63000000-0000-4000-8000-000000000001', 'key-test-searchable',
    'Key Test Searchable', 'One-use wrapped key allocation tests.',
    'server_searchable', '62000000-0000-4000-8000-000000000001'
  ),
  (
    '63000000-0000-4000-8000-000000000002', 'key-test-e2ee',
    'Key Test E2EE', 'E2EE must not allocate server keys.',
    'end_to_end', '62000000-0000-4000-8000-000000000001'
  );
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) VALUES
  (
    '63000000-0000-4000-8000-000000000001',
    '62000000-0000-4000-8000-000000000001', 'owner', 'active',
    '62000000-0000-4000-8000-000000000001'
  ),
  (
    '63000000-0000-4000-8000-000000000002',
    '62000000-0000-4000-8000-000000000001', 'owner', 'active',
    '62000000-0000-4000-8000-000000000001'
  ),
  (
    '63000000-0000-4000-8000-000000000001',
    '62000000-0000-4000-8000-000000000002', 'editor', 'active',
    '62000000-0000-4000-8000-000000000001'
  );

SELECT extensions.ok(
  NOT has_table_privilege('service_role', 'public.evidence_key_allocations', 'SELECT'),
  'service role has no direct read privilege on wrapped key allocations'
);

CREATE TEMP TABLE evidence_key_test_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO evidence_key_test_state
SELECT 'begin', public.newsroom_evidence_key_prepare_begin(
  'key-editor-subject', 'key-browser-client',
  '63000000-0000-4000-8000-000000000001', 'key-prepare-idempotency-0001', 'key-test-request'
);
SELECT extensions.is(
  (SELECT value->>'status' FROM evidence_key_test_state WHERE name = 'begin'),
  'pending', 'an authorized editor creates a pending one-use key allocation'
);

INSERT INTO evidence_key_test_state
SELECT 'begin_replay', public.newsroom_evidence_key_prepare_begin(
  'key-editor-subject', 'key-browser-client',
  '63000000-0000-4000-8000-000000000001', 'key-prepare-idempotency-0001', 'key-test-replay'
);
SELECT extensions.is(
  (SELECT value->>'allocation_id' FROM evidence_key_test_state WHERE name = 'begin_replay'),
  (SELECT value->>'allocation_id' FROM evidence_key_test_state WHERE name = 'begin'),
  'key preparation begin replays the same allocation rather than minting another key'
);

INSERT INTO evidence_key_test_state
SELECT 'ready', public.newsroom_evidence_key_prepare_complete(
  'key-editor-subject', 'key-browser-client',
  (SELECT (value->>'allocation_id')::uuid FROM evidence_key_test_state WHERE name = 'begin'),
  (SELECT (value->>'encryption_context')::uuid FROM evidence_key_test_state WHERE name = 'begin'),
  'vault:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'key-complete-request'
);
SELECT extensions.is(
  (SELECT value->>'status' FROM evidence_key_test_state WHERE name = 'ready'),
  'ready', 'Vault-wrapped key completion makes the allocation ready without plaintext storage'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_evidence_key_prepare_complete(%L,%L,%L::uuid,%L::uuid,%L,%L)',
    'key-editor-subject', 'key-browser-client',
    (SELECT value->>'allocation_id' FROM evidence_key_test_state WHERE name = 'begin'),
    (SELECT value->>'encryption_context' FROM evidence_key_test_state WHERE name = 'begin'),
    'vault:v1:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=', 'changed-key-request'
  ),
  '23505', NULL, 'a ready allocation cannot be rebound to a different wrapped key'
);

SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_evidence_upload_begin(%L,%L,%L::uuid,%L,%L::jsonb,%L)',
    'other-key-editor', 'key-browser-client',
    '63000000-0000-4000-8000-000000000001', 'wrong-editor-upload-0001',
    jsonb_build_object(
      'label', 'Wrong editor evidence', 'sensitivity', 'restricted',
      'redistribution_policy', 'forbidden', 'retention_policy', 'retain-30-days',
      'ciphertext_sha256', repeat('e', 64), 'plaintext_sha256', repeat('f', 64),
      'size_bytes', 130, 'media_type', 'text/plain', 'source_type', 'official_filing',
      'retrieved_at', '2026-08-03T12:00:00Z', 'connector_name', 'key-test',
      'connector_version', '1.0.0',
      'wrapped_key_ref', (SELECT value->>'wrapped_key_ref' FROM evidence_key_test_state WHERE name = 'ready'),
      'derivation', jsonb_build_object(
        'key_allocation_id', (SELECT value->>'allocation_id' FROM evidence_key_test_state WHERE name = 'begin'),
        'envelope_format', (SELECT value->>'envelope_format' FROM evidence_key_test_state WHERE name = 'begin'),
        'envelope_context', (SELECT value->>'encryption_context' FROM evidence_key_test_state WHERE name = 'begin')
      )
    )::text,
    'wrong-editor-upload-request'
  ),
  '42501', NULL, 'an authorized case editor cannot consume another editor''s key allocation'
);

SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_evidence_upload_begin(%L,%L,%L::uuid,%L,%L::jsonb,%L)',
    'key-editor-subject', 'key-browser-client',
    '63000000-0000-4000-8000-000000000001', 'unallocated-upload-0001',
    jsonb_build_object(
      'label', 'Unallocated evidence', 'sensitivity', 'restricted',
      'redistribution_policy', 'forbidden', 'retention_policy', 'retain-30-days',
      'ciphertext_sha256', repeat('b', 64), 'plaintext_sha256', repeat('a', 64),
      'size_bytes', 128, 'media_type', 'text/plain', 'source_type', 'official_filing',
      'retrieved_at', '2026-08-03T12:00:00Z', 'connector_name', 'key-test',
      'connector_version', '1.0.0',
      'wrapped_key_ref', 'vault:v1:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=',
      'derivation', jsonb_build_object(
        'key_allocation_id', '64000000-0000-4000-8000-000000000099',
        'envelope_format', 'poli-aes256-gcm-v1',
        'envelope_context', '65000000-0000-4000-8000-000000000099'
      )
    )::text,
    'unallocated-upload-request'
  ),
  '42501', NULL, 'server-searchable upload rejects an invented key allocation'
);

INSERT INTO evidence_key_test_state
SELECT 'upload', public.newsroom_evidence_upload_begin(
  'key-editor-subject', 'key-browser-client',
  '63000000-0000-4000-8000-000000000001', 'bound-upload-idempotency-0001',
  jsonb_build_object(
    'label', 'Bound evidence', 'sensitivity', 'restricted',
    'redistribution_policy', 'forbidden', 'retention_policy', 'retain-30-days',
    'ciphertext_sha256', repeat('b', 64), 'plaintext_sha256', repeat('a', 64),
    'size_bytes', 128, 'media_type', 'text/plain', 'source_type', 'official_filing',
    'retrieved_at', '2026-08-03T12:00:00Z', 'connector_name', 'key-test',
    'connector_version', '1.0.0',
    'wrapped_key_ref', (SELECT value->>'wrapped_key_ref' FROM evidence_key_test_state WHERE name = 'ready'),
    'derivation', jsonb_build_object(
      'key_allocation_id', (SELECT value->>'allocation_id' FROM evidence_key_test_state WHERE name = 'begin'),
      'envelope_format', (SELECT value->>'envelope_format' FROM evidence_key_test_state WHERE name = 'begin'),
      'envelope_context', (SELECT value->>'encryption_context' FROM evidence_key_test_state WHERE name = 'begin')
    )
  ), 'bound-upload-request'
);
SELECT extensions.is(
  (SELECT value->>'status' FROM evidence_key_test_state WHERE name = 'upload'),
  'uploading', 'a matching ready allocation authorizes one encrypted upload allocation'
);
SELECT extensions.ok(
  NOT has_table_privilege('service_role', 'public.evidence_uploads', 'SELECT'),
  'service role still has no direct read privilege on evidence upload allocations'
);
SELECT extensions.ok(
  has_function_privilege(
    'service_role', 'public.newsroom_evidence_upload_inspection(uuid)', 'EXECUTE'
  ),
  'service role can invoke only the narrow evidence upload inspection capability'
);
SELECT extensions.ok(
  NOT has_function_privilege(
    'authenticated', 'public.newsroom_evidence_upload_inspection(uuid)', 'EXECUTE'
  ),
  'authenticated browser sessions cannot invoke the upload inspection capability'
);
SELECT extensions.is(
  public.newsroom_evidence_upload_inspection(
    (SELECT (value->>'upload_id')::uuid FROM evidence_key_test_state WHERE name = 'upload')
  ),
  jsonb_build_object(
    'blob_path', (SELECT value->>'blob_path' FROM evidence_key_test_state WHERE name = 'upload'),
    'expected_size_bytes', 128,
    'expires_at', (
      SELECT expires_at FROM public.evidence_uploads
      WHERE id = (SELECT (value->>'upload_id')::uuid FROM evidence_key_test_state WHERE name = 'upload')
    ),
    'status', 'uploading'
  ),
  'inspection returns the exact non-secret metadata needed for private Storage verification'
);
SELECT extensions.is(
  (SELECT status FROM public.evidence_key_allocations
   WHERE id = (SELECT (value->>'allocation_id')::uuid FROM evidence_key_test_state WHERE name = 'begin')),
  'consumed', 'the evidence upload atomically consumes its wrapped key allocation'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_evidence_upload_begin(%L,%L,%L::uuid,%L,%L::jsonb,%L)',
    'key-editor-subject', 'key-browser-client',
    '63000000-0000-4000-8000-000000000001', 'reused-allocation-upload-01',
    jsonb_build_object(
      'label', 'Reused allocation evidence', 'sensitivity', 'restricted',
      'redistribution_policy', 'forbidden', 'retention_policy', 'retain-30-days',
      'ciphertext_sha256', repeat('d', 64), 'plaintext_sha256', repeat('c', 64),
      'size_bytes', 129, 'media_type', 'text/plain', 'source_type', 'official_filing',
      'retrieved_at', '2026-08-03T12:00:00Z', 'connector_name', 'key-test',
      'connector_version', '1.0.0',
      'wrapped_key_ref', (SELECT value->>'wrapped_key_ref' FROM evidence_key_test_state WHERE name = 'ready'),
      'derivation', jsonb_build_object(
        'key_allocation_id', (SELECT value->>'allocation_id' FROM evidence_key_test_state WHERE name = 'begin'),
        'envelope_format', (SELECT value->>'envelope_format' FROM evidence_key_test_state WHERE name = 'begin'),
        'envelope_context', (SELECT value->>'encryption_context' FROM evidence_key_test_state WHERE name = 'begin')
      )
    )::text,
    'reused-allocation-request'
  ),
  '42501', NULL, 'a consumed key allocation cannot authorize a second artifact'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_evidence_key_prepare_begin(
    'key-editor-subject', 'key-browser-client',
    '63000000-0000-4000-8000-000000000002', 'e2ee-key-prepare-denied-01', 'e2ee-request'
  )$$,
  '22023', NULL, 'E2EE investigations cannot allocate a server-decryptable key'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain('63000000-0000-4000-8000-000000000001')->>'valid')::boolean,
  'key allocation and upload events preserve the investigation audit chain'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.evidence_key_allocations
   WHERE editor_profile_id = '62000000-0000-4000-8000-000000000001'),
  1, 'idempotent preparation and failed attacks leave exactly one allocation'
);

SELECT * FROM extensions.finish();
ROLLBACK;
