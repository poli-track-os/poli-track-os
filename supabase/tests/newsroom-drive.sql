\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(23);

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES
  (
    '81000000-0000-4000-8000-000000000001', 'drive-owner-subject', 'drive-owner-client',
    'https://data.example.test/functions/v1/newsroom', 'Drive owner', ARRAY[
      'investigations:read', 'investigations:write', 'investigations:members',
      'connectors:read', 'connectors:write', 'jobs:read', 'jobs:cancel'
    ], ARRAY['held_office'], 100
  ),
  (
    '81000000-0000-4000-8000-000000000002', 'drive-other-subject', 'drive-other-client',
    'https://data.example.test/functions/v1/newsroom', 'Drive other', ARRAY[
      'investigations:read', 'investigations:write', 'connectors:read', 'connectors:write'
    ], ARRAY['held_office'], 100
  );

INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES
  ('82000000-0000-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001',
   'Drive Owner', now(), 'active'),
  ('82000000-0000-4000-8000-000000000002', '81000000-0000-4000-8000-000000000002',
   'Drive Other', now(), 'active');

CREATE TEMP TABLE drive_test_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO drive_test_state VALUES (
  'investigation', public.newsroom_create_investigation(
    'drive-owner-subject', 'drive-owner-client', 'drive-case-create-001',
    'Drive Case', 'drive-case', 'Selected Drive synchronization test.',
    'server_searchable', 'drive-case-request'
  )
);
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) VALUES (
  (SELECT (value->>'investigation_id')::uuid FROM drive_test_state WHERE name = 'investigation'),
  '82000000-0000-4000-8000-000000000002', 'editor', 'active',
  '82000000-0000-4000-8000-000000000001'
);
INSERT INTO drive_test_state VALUES (
  'authorization', public.newsroom_connector_authorize_bound(
    'drive-owner-subject', 'drive-owner-client',
    (SELECT (value->>'investigation_id')::uuid FROM drive_test_state WHERE name = 'investigation'),
    'google_drive', 'server', repeat('A', 43), 'Selected Drive files', NULL, '{}', NULL,
    'drive-authorize-001', 'drive-authorize-request'
  )
);

SELECT extensions.is(
  (SELECT value->>'status' FROM drive_test_state WHERE name = 'authorization'),
  'pending', 'Drive authorization starts pending'
);
SELECT extensions.ok(
  (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'authorization') ~ '^[0-9a-f]{64}$',
  'Drive authorization returns a bounded high-entropy state'
);
SELECT extensions.is(
  (SELECT capabilities->'oauth_scopes'->>0 FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization')),
  'https://www.googleapis.com/auth/drive.file', 'Drive stores only the drive.file scope'
);
SELECT extensions.is(
  (SELECT secret_reference IS NULL AND oauth_material_reference IS NULL FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization')),
  true, 'pending authorization stores no provider or PKCE secret in PostgreSQL'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_drive_oauth_material_attach(%L::uuid, %L, %L, %L)',
    (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization'),
    repeat('f', 64),
    'vault://secret/poli-track/google-drive/' ||
      (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization') || '/pkce/1',
    'wrong-state'
  ), '42501', NULL, 'PKCE material cannot attach with an invented state'
);

INSERT INTO drive_test_state VALUES (
  'material', public.newsroom_drive_oauth_material_attach(
    (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization'),
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'authorization'),
    'vault://secret/poli-track/google-drive/' ||
      (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization') || '/pkce/1',
    'drive-material-request'
  )
);
SELECT extensions.is(
  public.newsroom_drive_oauth_pending(
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'authorization')
  )->>'oauth_material_reference',
  (SELECT value->>'oauth_material_reference' FROM drive_test_state WHERE name = 'material'),
  'OAuth callback resolves only the exact state-bound Vault material'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_drive_oauth_code_complete(%L::uuid, %L, %L, %L, %L, %L)',
    (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization'),
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'authorization'),
    (SELECT value->>'oauth_material_reference' FROM drive_test_state WHERE name = 'material'),
    'vault://secret/poli-track/google-drive/00000000-0000-4000-8000-000000000000/tokens/1',
    'provider-permission-1', 'wrong-token-reference'
  ), '42501', NULL, 'OAuth completion rejects a token reference for another connector'
);

INSERT INTO drive_test_state VALUES (
  'code_complete', public.newsroom_drive_oauth_code_complete(
    (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization'),
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'authorization'),
    (SELECT value->>'oauth_material_reference' FROM drive_test_state WHERE name = 'material'),
    'vault://secret/poli-track/google-drive/' ||
      (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization') || '/tokens/2',
    'provider-permission-1', 'drive-oauth-complete-request'
  )
);
SELECT extensions.is(
  (SELECT value->>'authorization_phase' FROM drive_test_state WHERE name = 'code_complete'),
  'picker_selection', 'a valid OAuth exchange advances only to Picker selection'
);
SELECT extensions.ok(
  (SELECT oauth_state_sha256 IS NULL AND oauth_pkce_challenge IS NULL
          AND oauth_material_reference IS NULL AND selected_remote_ids = '{}'::text[]
   FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization')),
  'one-use OAuth state and PKCE reference are cleared before selection'
);
SELECT extensions.is(
  public.newsroom_drive_picker_context(
    'drive-owner-subject', 'drive-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization')
  )->>'secret_reference',
  'vault://secret/poli-track/google-drive/' ||
    (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization') || '/tokens/2',
  'the initiating editor can obtain only the opaque token reference for Picker'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_drive_picker_context(%L, %L, %L::uuid)',
    'drive-other-subject', 'drive-other-client',
    (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'authorization')
  ), '42501', NULL, 'another investigation editor cannot finish the initiating editor authorization'
);

INSERT INTO drive_test_state VALUES (
  'selection', public.newsroom_drive_selection_complete(
    'drive-owner-subject', 'drive-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization'),
    jsonb_build_array(
      jsonb_build_object(
        'id', 'fileAlpha', 'name', 'Official filing.md', 'mime_type', 'text/markdown',
        'version', '7', 'modified_time', '2026-08-03T12:00:00.000Z', 'size_bytes', 42,
        'web_view_link', 'https://drive.google.com/file/d/fileAlpha/view'
      ),
      jsonb_build_object(
        'id', 'fileBeta', 'name', 'Meeting notes',
        'mime_type', 'application/vnd.google-apps.document', 'version', '9',
        'modified_time', '2026-08-03T12:05:00.000Z',
        'web_view_link', 'https://docs.google.com/document/d/fileBeta/edit'
      )
    ), 'drive-selection-request'
  )
);
SELECT extensions.is(
  (SELECT value->>'status' FROM drive_test_state WHERE name = 'selection'),
  'active', 'exact validated Picker metadata activates the connector'
);
SELECT extensions.is(
  (SELECT selected_remote_ids FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization')),
  ARRAY['fileAlpha', 'fileBeta']::text[], 'only exact selected IDs become connector capabilities'
);
SELECT extensions.is(
  public.newsroom_connector_list(
    'drive-owner-subject', 'drive-owner-client',
    (SELECT (value->>'investigation_id')::uuid FROM drive_test_state WHERE name = 'investigation')
  )->'accounts'->0->>'authorization_phase',
  'active', 'connector listing reports the completed Drive authorization phase'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_drive_oauth_pending(%L)',
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'authorization')
  ), '42501', NULL, 'consumed OAuth state cannot be replayed'
);
SELECT extensions.ok(
  NOT has_function_privilege('anon', 'public.newsroom_drive_oauth_pending(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.newsroom_drive_oauth_pending(text)', 'EXECUTE')
  AND NOT has_function_privilege('newsroom_worker', 'public.newsroom_drive_oauth_pending(text)', 'EXECUTE'),
  'callback material lookup is unavailable to public, browser, and worker roles'
);
SELECT extensions.ok(
  to_regprocedure('public.newsroom_connector_oauth_complete(uuid,text,text,text,text[],text)') IS NULL,
  'the old arbitrary Vault-reference OAuth completion bypass no longer exists'
);
SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'newsroom_audit_events'
      AND column_name IN ('payload', 'provider_subject', 'secret_reference', 'oauth_state')
  ), 'audit rows persist only payload hashes, never provider or OAuth material'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_audit_events
   WHERE investigation_id = (
     SELECT (value->>'investigation_id')::uuid FROM drive_test_state WHERE name = 'investigation'
   ) AND object_id = (
     SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'authorization'
   ) AND event_type IN (
     'connector_authorization_started', 'connector_oauth_material_attached',
     'connector_oauth_code_completed', 'connector_picker_selection_completed'
   )), 4, 'all four Drive authorization transitions emit named audit events'
);

INSERT INTO drive_test_state VALUES (
  'denied_authorization', public.newsroom_connector_authorize_bound(
    'drive-owner-subject', 'drive-owner-client',
    (SELECT (value->>'investigation_id')::uuid FROM drive_test_state WHERE name = 'investigation'),
    'google_drive', 'server', repeat('B', 43), 'Denied Drive access', NULL, '{}', NULL,
    'drive-authorize-denied-1', 'drive-authorize-denied-request'
  )
);
INSERT INTO drive_test_state VALUES (
  'denied_material', public.newsroom_drive_oauth_material_attach(
    (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'denied_authorization'),
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'denied_authorization'),
    'vault://secret/poli-track/google-drive/' ||
      (SELECT value->>'connector_id' FROM drive_test_state WHERE name = 'denied_authorization') || '/pkce/1',
    'drive-denied-material-request'
  )
);
INSERT INTO drive_test_state VALUES (
  'aborted', public.newsroom_drive_oauth_abort(
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'denied_authorization'),
    'provider_denied', 'drive-denied-abort-request'
  )
);
SELECT extensions.is(
  (SELECT value->>'oauth_material_reference' FROM drive_test_state WHERE name = 'aborted'),
  (SELECT value->>'oauth_material_reference' FROM drive_test_state WHERE name = 'denied_material'),
  'OAuth abort returns only the opaque PKCE reference for best-effort Vault retirement'
);
SELECT extensions.ok(
  (SELECT status = 'revoked' AND oauth_state_sha256 IS NULL AND oauth_state_expires_at IS NULL
          AND oauth_pkce_challenge IS NULL AND oauth_material_reference IS NULL
   FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM drive_test_state WHERE name = 'denied_authorization')),
  'OAuth denial atomically consumes state and revokes the incomplete connector'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_drive_oauth_pending(%L)',
    (SELECT value->>'oauth_state' FROM drive_test_state WHERE name = 'denied_authorization')
  ), '42501', NULL, 'aborted OAuth state cannot be replayed'
);
SELECT extensions.ok(
  has_function_privilege('service_role', 'public.newsroom_drive_oauth_abort(text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.newsroom_drive_oauth_abort(text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.newsroom_drive_oauth_abort(text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('newsroom_worker', 'public.newsroom_drive_oauth_abort(text,text,text)', 'EXECUTE'),
  'only the OAuth service boundary may consume and abort pending Drive state'
);

SELECT * FROM extensions.finish();
ROLLBACK;
