\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(65);

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES
  (
    '61000000-0000-4000-8000-000000000001', 'companion-owner-subject', 'companion-owner-client',
    'https://data.example.test/functions/v1/newsroom', 'Companion owner', ARRAY[
      'investigations:read', 'investigations:write', 'connectors:read', 'connectors:write',
      'jobs:read', 'jobs:cancel'
    ], ARRAY['held_office'], 100
  ),
  (
    '61000000-0000-4000-8000-000000000002', 'companion-other-subject', 'companion-other-client',
    'https://data.example.test/functions/v1/newsroom', 'Other editor', ARRAY[
      'investigations:read', 'investigations:write', 'connectors:read', 'connectors:write',
      'jobs:read', 'jobs:cancel'
    ], ARRAY['held_office'], 100
  );
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES
  (
    '62000000-0000-4000-8000-000000000001',
    '61000000-0000-4000-8000-000000000001', 'Companion Owner', now(), 'active'
  ),
  (
    '62000000-0000-4000-8000-000000000002',
    '61000000-0000-4000-8000-000000000002', 'Other Editor', now(), 'active'
  );
INSERT INTO public.editor_devices (
  id, editor_profile_id, key_id, request_public_key, age_recipient, fingerprint,
  status, paired_at
) VALUES
  (
    '63000000-0000-4000-8000-000000000002',
    '62000000-0000-4000-8000-000000000002', 'other-device-key',
    'ed25519-spki:MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', repeat('7', 64),
    'active', now()
  ),
  (
    '63000000-0000-4000-8000-000000000099',
    '62000000-0000-4000-8000-000000000002', 'legacy-e2ee-device-key',
    'ed25519-spki:MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC',
    'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqb', repeat('8', 64),
    'active', now()
  );

CREATE TEMP TABLE companion_test_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
INSERT INTO companion_test_state VALUES (
  'pairing', public.newsroom_device_pairing_begin(
    'companion-owner-subject', 'companion-owner-client', 'owner-device-key',
    'ed25519-spki:MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB',
    'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqa', repeat('6', 64),
    'companion-pairing-key-01', 'companion-pairing-request'
  )
);

SELECT extensions.ok(
  (SELECT value->>'pairing_code' FROM companion_test_state WHERE name = 'pairing') ~ '^[0-9a-f]{64}$',
  'pairing begin returns a high-entropy bounded one-use code'
);
SELECT extensions.ok(
  NOT (SELECT response ? 'pairing_code' FROM public.newsroom_idempotency_records
       WHERE operation = 'device_pairing_begin' AND idempotency_key = 'companion-pairing-key-01'),
  'the one-use pairing code is not stored in the durable idempotency response'
);
SELECT extensions.ok(
  NOT (public.newsroom_device_pairing_begin(
    'companion-owner-subject', 'companion-owner-client', 'owner-device-key',
    'ed25519-spki:MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB',
    'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqa', repeat('6', 64),
    'companion-pairing-key-01', 'companion-pairing-replay-request'
  ) ? 'pairing_code'),
  'an idempotency replay never re-discloses the one-use pairing code'
);
SELECT extensions.is(
  (SELECT status FROM public.editor_devices WHERE fingerprint = repeat('6', 64)),
  'pending', 'device remains pending before proof of possession'
);
SELECT extensions.is(
  public.newsroom_companion_pairing_material(encode(extensions.digest(convert_to(
    (SELECT value->>'pairing_code' FROM companion_test_state WHERE name = 'pairing'), 'UTF8'
  ), 'sha256'), 'hex'))->>'fingerprint',
  repeat('6', 64), 'pairing material is available only by the challenge digest'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_pairing_complete(%L, %L::uuid, %L, %L)',
    repeat('0', 64),
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'),
    repeat('6', 64), 'wrong-pairing-code'
  ),
  '42501', NULL, 'an invented pairing code cannot activate a pending device'
);

INSERT INTO companion_test_state VALUES (
  'paired', public.newsroom_companion_pairing_complete(
    encode(extensions.digest(convert_to(
      (SELECT value->>'pairing_code' FROM companion_test_state WHERE name = 'pairing'), 'UTF8'
    ), 'sha256'), 'hex'),
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    repeat('6', 64), 'pairing-complete-request'
  )
);
SELECT extensions.is(
  (SELECT value->>'status' FROM companion_test_state WHERE name = 'paired'),
  'active', 'valid possession proof activates the exact pending device'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_pairing_complete(%L, %L::uuid, %L, %L)',
    encode(extensions.digest(convert_to(
      (SELECT value->>'pairing_code' FROM companion_test_state WHERE name = 'pairing'), 'UTF8'
    ), 'sha256'), 'hex'),
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'),
    repeat('6', 64), 'pairing-replay'
  ),
  '42501', NULL, 'a consumed pairing challenge cannot be replayed'
);

SELECT extensions.is(
  public.newsroom_companion_request_accept(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    repeat('N', 32), now()
  )->>'accepted', 'true', 'a fresh signed-request nonce is accepted once'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_request_accept(%L::uuid, %L, now())',
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'), repeat('N', 32)
  ),
  '42501', NULL, 'a companion request nonce cannot be replayed'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_request_accept(%L::uuid, %L, now() - interval ''6 minutes'')',
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'), repeat('S', 32)
  ),
  '42501', NULL, 'a stale companion request is rejected'
);
INSERT INTO public.companion_request_nonces (device_id, nonce, signed_at, created_at)
VALUES (
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  repeat('O', 32), now() - interval '11 minutes', now() - interval '11 minutes'
);
INSERT INTO companion_test_state VALUES (
  'pruned_nonce', public.newsroom_companion_request_accept(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    repeat('P', 32), now()
  )
);
SELECT extensions.is(
  (SELECT value->>'accepted' FROM companion_test_state WHERE name = 'pruned_nonce') || ':' || (
    SELECT count(*)::text FROM public.companion_request_nonces WHERE nonce = repeat('O', 32)
  ),
  'true:0', 'an accepted request prunes nonces older than the authorization window'
);

INSERT INTO companion_test_state VALUES (
  'investigation', public.newsroom_create_investigation(
    'companion-owner-subject', 'companion-owner-client', 'companion-case-create-01',
    'Companion Case', 'companion-case', 'Local connector execution test.',
    'server_searchable', 'companion-case-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'connector', public.newsroom_connector_authorize_bound(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation'),
    'obsidian', 'local_companion', NULL, 'Reporting Vault', 'opaqueRootHandle999', '{}',
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    'companion-connector-01', 'companion-connector-request'
  )
);
SELECT extensions.is(
  (SELECT local_device_id::text FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')),
  (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'),
  'local connector is immutably bound to the authorizing editor device'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_connector_authorize_bound(%L,%L,%L::uuid,%L,%L,NULL,%L,%L,%L::text[],%L::uuid,%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'investigation_id' FROM companion_test_state WHERE name = 'investigation'),
    'obsidian', 'local_companion', 'Wrong Device', 'opaqueRootHandle998', '{}',
    '63000000-0000-4000-8000-000000000002', 'wrong-device-bind-001', 'wrong-device-request'
  ),
  '42501', NULL, 'an editor cannot bind another editor device'
);

INSERT INTO companion_test_state VALUES (
  'job', public.newsroom_connector_job_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector'),
    'browse', '{"maximum_files":100}'::jsonb,
    'companion-browse-job-01', 'companion-browse-request'
  )
);
SELECT extensions.ok(
  public.newsroom_companion_lease(
    '63000000-0000-4000-8000-000000000002', ARRAY['connector_browse'], 60
  ) IS NULL,
  'a foreign active device cannot see or lease the job'
);
SELECT extensions.ok(
  public.newsroom_worker_lease('server-worker', ARRAY['connector_browse'], 60) IS NULL,
  'the generic server worker cannot see or steal device-local work'
);
INSERT INTO companion_test_state VALUES (
  'lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_browse'], 60
  )
);
SELECT extensions.is(
  (SELECT value->>'job_id' FROM companion_test_state WHERE name = 'lease'),
  (SELECT value->>'job_id' FROM companion_test_state WHERE name = 'job'),
  'the bound device leases its oldest eligible connector job'
);
SELECT extensions.is(
  public.newsroom_companion_job_context(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'lease')
  )->>'local_root_id',
  'opaqueRootHandle999', 'lease capability exposes only the bound opaque root context'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_job_context(%L::uuid,%L::uuid,%L)',
    '63000000-0000-4000-8000-000000000002',
    (SELECT value->>'job_id' FROM companion_test_state WHERE name = 'lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'lease')
  ),
  '42501', NULL, 'a foreign device cannot reuse the bound lease capability'
);
SELECT extensions.is(
  public.newsroom_companion_start(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'lease'), 60
  )->>'state', 'running', 'the bound device starts its active lease'
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'lease'),
    '{"items":[{"remote_id":"Sources/filing.md","remote_revision":"abc","byte_size":10}]}'::jsonb
  )->>'state', 'completed', 'the bound device completes through the canonical lifecycle'
);
SELECT extensions.ok(
  (SELECT state = 'completed' AND lease_owner IS NULL AND lease_token_sha256 IS NULL
   FROM public.newsroom_jobs
   WHERE id = (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'lease')),
  'terminal completion clears the one-attempt capability'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain(
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation')
  )->>'valid')::boolean,
  'pairing, connector, and job transitions preserve the audit chain'
);

INSERT INTO public.investigation_notes (
  id, investigation_id, title, current_version, created_by_editor_id
) VALUES (
  '68000000-0000-4000-8000-000000000001',
  (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation'),
  'Managed briefing', 1, '62000000-0000-4000-8000-000000000001'
);
INSERT INTO public.investigation_note_versions (
  id, note_id, version, content_markdown, content_sha256, created_by_editor_id
) VALUES (
  '69000000-0000-4000-8000-000000000001',
  '68000000-0000-4000-8000-000000000001', 1, 'Exact managed briefing.',
  encode(extensions.digest(convert_to('Exact managed briefing.', 'UTF8'), 'sha256'), 'hex'),
  '62000000-0000-4000-8000-000000000001'
);
INSERT INTO companion_test_state VALUES (
  'push_plan', public.newsroom_sync_plan_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector'),
    'push', jsonb_build_array(jsonb_build_object(
      'action', 'add', 'remote_id', 'Poli-Track/companion-case/briefing.md',
      'local_object_type', 'note', 'local_object_id', '68000000-0000-4000-8000-000000000001',
      'remote_revision', NULL, 'byte_size', 23,
      'detail', jsonb_build_object('managed_destination', true, 'local_version', 1)
    )), ARRAY['filesystem:selected-root'], 'companion-push-plan-01', 'companion-push-plan-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'push_job', public.newsroom_sync_run(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'plan_id')::uuid FROM companion_test_state WHERE name = 'push_plan'),
    (SELECT value->>'plan_hash' FROM companion_test_state WHERE name = 'push_plan'),
    true, 'companion-push-run-001', 'companion-push-run-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'push_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_sync'], 60
  )
);
SELECT extensions.is(
  public.newsroom_companion_job_context(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'push_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'push_lease')
  )->'items'->0->>'content_markdown',
  'Exact managed briefing.', 'push context resolves the exact confirmed note version'
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'push_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'push_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'push_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'push_lease'),
    '{"items":[{"remote_id":"Poli-Track/companion-case/briefing.md","status":"applied","remote_revision":"remote-revision-1","source_local_version":"1"}]}'::jsonb
  )->>'state', 'completed', 'confirmed Markdown push completes atomically'
);
SELECT extensions.ok(
  (SELECT remote_revision = 'remote-revision-1' AND local_version = 1 AND managed_destination
   FROM public.connector_sync_mappings
   WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
     AND remote_id = 'Poli-Track/companion-case/briefing.md'),
  'push completion stores the exact managed revision mapping'
);

INSERT INTO companion_test_state VALUES (
  'pull_plan', public.newsroom_sync_plan_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector'),
    'pull', jsonb_build_array(jsonb_build_object(
      'action', 'add', 'remote_id', 'Sources/new-source.md',
      'remote_revision', 'source-revision-1', 'byte_size', 32,
      'detail', jsonb_build_object('media_type', 'text/markdown')
    )), ARRAY['filesystem:selected-root'], 'companion-pull-plan-01', 'companion-pull-plan-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'pull_job', public.newsroom_sync_run(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'plan_id')::uuid FROM companion_test_state WHERE name = 'pull_plan'),
    (SELECT value->>'plan_hash' FROM companion_test_state WHERE name = 'pull_plan'),
    true, 'companion-pull-run-001', 'companion-pull-run-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'pull_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_sync'], 60
  )
);
SELECT extensions.is(
  public.newsroom_companion_job_context(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'pull_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'pull_lease')
  )->>'direction', 'pull', 'pull context remains bound to the confirmed plan direction'
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'pull_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'pull_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'pull_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'pull_lease'),
    '{"items":[{"remote_id":"Sources/new-source.md","status":"applied","remote_revision":"source-revision-1","content_markdown":"# Exact source\nRegistry row 42."}]}'::jsonb
  )->>'state', 'completed', 'confirmed Markdown pull completes atomically'
);
SELECT extensions.is(
  (SELECT nv.content_markdown FROM public.connector_sync_mappings m
   JOIN public.investigation_notes n ON n.id = m.local_object_id
   JOIN public.investigation_note_versions nv ON nv.note_id = n.id AND nv.version = n.current_version
   WHERE m.connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
     AND m.remote_id = 'Sources/new-source.md'),
  E'# Exact source\nRegistry row 42.', 'pull persists the complete Markdown content, not metadata alone'
);
SELECT extensions.is(
  (SELECT managed_destination::text || ':' || local_version::text
   FROM public.connector_sync_mappings
   WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
     AND remote_id = 'Sources/new-source.md'),
  'false:1', 'pulled source remains an imported original rather than a managed destination'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_sync_plan_create(%L,%L,%L::uuid,%L,%L::jsonb,%L::text[],%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'connector_id' FROM companion_test_state WHERE name = 'connector'),
    'pull', jsonb_build_array(jsonb_build_object(
      'action', 'update', 'remote_id', 'Sources/new-source.md',
      'local_object_type', 'note',
      'local_object_id', (
        SELECT local_object_id FROM public.connector_sync_mappings
        WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
          AND remote_id = 'Sources/new-source.md'
      ),
      'remote_revision', 'source-revision-2', 'byte_size', 48,
      'detail', jsonb_build_object('media_type', 'text/markdown', 'managed_destination', false)
    )), '{filesystem:selected-root}', 'obsidian-missing-lineage', 'obsidian-missing-lineage-request'
  ), '40001', NULL, 'Obsidian update previews require exact prior mapping lineage'
);
INSERT INTO companion_test_state VALUES (
  'pull_update_plan', public.newsroom_sync_plan_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector'),
    'pull', jsonb_build_array(jsonb_build_object(
      'action', 'update', 'remote_id', 'Sources/new-source.md',
      'local_object_type', 'note',
      'local_object_id', (
        SELECT local_object_id FROM public.connector_sync_mappings
        WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
          AND remote_id = 'Sources/new-source.md'
      ),
      'remote_revision', 'source-revision-2', 'byte_size', 48,
      'detail', jsonb_build_object(
        'media_type', 'text/markdown', 'managed_destination', false,
        'previous_remote_revision', 'source-revision-1'
      )
    )), ARRAY['filesystem:selected-root'], 'companion-pull-update-plan', 'companion-pull-update-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'pull_update_job', public.newsroom_sync_run(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'plan_id')::uuid FROM companion_test_state WHERE name = 'pull_update_plan'),
    (SELECT value->>'plan_hash' FROM companion_test_state WHERE name = 'pull_update_plan'),
    true, 'companion-pull-update-run', 'companion-pull-update-run-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'pull_update_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_sync'], 60
  )
);
SELECT extensions.is(
  public.newsroom_companion_job_context(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'pull_update_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'pull_update_lease')
  )->'items'->0->'detail'->>'previous_remote_revision',
  'source-revision-1', 'Obsidian update context retains the previously synchronized revision'
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'pull_update_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'pull_update_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'pull_update_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'pull_update_lease'),
    '{"items":[{"remote_id":"Sources/new-source.md","status":"applied","remote_revision":"source-revision-2","content_markdown":"# Exact source\nRegistry rows 42 and 43."}]}'::jsonb
  )->>'state', 'completed', 'a genuine remote Obsidian update completes atomically'
);
SELECT extensions.is(
  (SELECT n.current_version::text || ':' || m.remote_revision || ':' || nv.content_markdown
   FROM public.connector_sync_mappings m
   JOIN public.investigation_notes n ON n.id = m.local_object_id
   JOIN public.investigation_note_versions nv ON nv.note_id = n.id AND nv.version = n.current_version
   WHERE m.connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
     AND m.remote_id = 'Sources/new-source.md'),
  E'2:source-revision-2:# Exact source\nRegistry rows 42 and 43.',
  'Obsidian update appends immutable local history and advances the mapping'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain(
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation')
  )->>'valid')::boolean,
  'both sync directions append valid content-free audit transitions'
);

INSERT INTO companion_test_state VALUES (
  'zotero_connector', public.newsroom_connector_authorize_bound(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation'),
    'zotero', 'local_companion', NULL, 'Selected Zotero collection',
    'opaqueZoteroService00001', ARRAY['collection:ABCD2345'],
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    'zotero-connector-key-01', 'zotero-connector-request'
  )
);
SELECT extensions.is(
  (SELECT selected_remote_ids::text FROM public.connector_accounts
   WHERE id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')),
  '{collection:ABCD2345}', 'Zotero authorization persists only the explicitly selected collection'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_connector_authorize_bound(%L,%L,%L::uuid,%L,%L,NULL,%L,%L,%L::text[],%L::uuid,%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'investigation_id' FROM companion_test_state WHERE name = 'investigation'),
    'zotero', 'local_companion', 'Invalid Zotero selection', 'opaqueZoteroService00002',
    '{collection:OOOOOOOO}',
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'),
    'zotero-invalid-key-01', 'zotero-invalid-request'
  ),
  '22023', NULL, 'Zotero authorization rejects malformed selected collection IDs'
);
INSERT INTO companion_test_state VALUES (
  'e2ee_investigation', public.newsroom_create_investigation(
    'companion-owner-subject', 'companion-owner-client', 'companion-e2ee-case-01',
    'Encrypted Companion Case', 'encrypted-companion-case', 'Encrypted local connector boundary.',
    'end_to_end', 'companion-e2ee-request'
  )
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_connector_authorize_bound(%L,%L,%L::uuid,%L,%L,NULL,%L,%L,%L::text[],%L::uuid,%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'investigation_id' FROM companion_test_state WHERE name = 'e2ee_investigation'),
    'zotero', 'local_companion', 'Encrypted Zotero', 'opaqueZoteroServiceE2EE01',
    '{collection:ABCD2345}',
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing'),
    'zotero-e2ee-block-01', 'zotero-e2ee-block-request'
  ),
  '0A000', NULL, 'plaintext connector sync stays blocked for E2EE cases until encrypted local results exist'
);

-- Model rows created before the E2EE connector authorization guard existed.
-- The trigger is disabled only inside this rolled-back pgTAP transaction.
ALTER TABLE public.connector_accounts DISABLE TRIGGER connector_remote_selection_guard;
SELECT set_config('newsroom.connector_mutation', 'allowed', true);
INSERT INTO public.connector_accounts (
  id, investigation_id, connector_type, execution_mode, display_name,
  local_root_id, status, capabilities, selected_remote_ids,
  created_by_editor_id, local_device_id
) VALUES (
  '64000000-0000-4000-8000-000000000099',
  (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'e2ee_investigation'),
  'zotero', 'local_companion', 'Legacy encrypted connector',
  'legacyZoteroServiceE2EE01', 'active', '{}'::jsonb, ARRAY['collection:ABCD2345'],
  '62000000-0000-4000-8000-000000000002',
  '63000000-0000-4000-8000-000000000099'
);
SELECT set_config('newsroom.connector_mutation', '', true);
ALTER TABLE public.connector_accounts ENABLE TRIGGER connector_remote_selection_guard;
INSERT INTO public.newsroom_jobs (
  id, investigation_id, owner_editor_id, job_type, state, input,
  idempotency_key, lease_owner, lease_expires_at, lease_token_sha256
) VALUES
  (
    '65000000-0000-4000-8000-000000000098',
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'e2ee_investigation'),
    '62000000-0000-4000-8000-000000000002', 'connector_browse', 'created',
    '{"connector_id":"64000000-0000-4000-8000-000000000099","execution_mode":"local_companion"}'::jsonb,
    'legacy-e2ee-created-job', NULL, NULL, NULL
  ),
  (
    '65000000-0000-4000-8000-000000000099',
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'e2ee_investigation'),
    '62000000-0000-4000-8000-000000000002', 'connector_browse', 'leased',
    '{"connector_id":"64000000-0000-4000-8000-000000000099","execution_mode":"local_companion"}'::jsonb,
    'legacy-e2ee-leased-job',
    'device:63000000-0000-4000-8000-000000000099',
    now() + interval '5 minutes', public.newsroom_worker_token_hash(repeat('f', 64))
  );
SELECT extensions.is(
  public.newsroom_companion_lease(
    '63000000-0000-4000-8000-000000000099',
    ARRAY['connector_browse'], 60
  ),
  NULL, 'a companion cannot lease a legacy plaintext connector job for an E2EE case'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_assert_job(%L::uuid,%L::uuid,%L)',
    '63000000-0000-4000-8000-000000000099',
    '65000000-0000-4000-8000-000000000099', repeat('f', 64)
  ),
  '42501', NULL, 'a pre-existing E2EE lease cannot retrieve companion job context'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_sync_plan_create(%L,%L,%L::uuid,%L,%L::jsonb,%L::text[],%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'connector_id' FROM companion_test_state WHERE name = 'zotero_connector'),
    'pull',
    '[{"action":"add","remote_id":"item:ITEM2345","remote_revision":"zotero-local-v3:7:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","byte_size":50,"detail":{"media_type":"text/markdown","collection_ids":["collection:OTHER234"],"title":"Wrong collection"}}]',
    '{library:read}', 'zotero-escape-plan-01', 'zotero-escape-request'
  ),
  '42501', NULL, 'a Zotero plan cannot import an item attributed only to an unselected collection'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_sync_plan_create(%L,%L,%L::uuid,%L,%L::jsonb,%L::text[],%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'connector_id' FROM companion_test_state WHERE name = 'zotero_connector'),
    'pull',
    '[{"action":"add","remote_id":"item:BUDG2345","remote_revision":"zotero-local-v3:7:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","byte_size":921601,"detail":{"media_type":"text/markdown","collection_ids":["collection:ABCD2345"],"title":"Oversized result"}}]',
    '{library:read}', 'zotero-budget-plan-01', 'zotero-budget-request'
  ),
  '54000', NULL, 'Zotero plans cannot exceed the atomic companion result envelope'
);
INSERT INTO companion_test_state VALUES (
  'zotero_plan', public.newsroom_sync_plan_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector'),
    'pull', jsonb_build_array(jsonb_build_object(
      'action', 'add', 'remote_id', 'item:ITEM2345',
      'remote_revision', 'zotero-local-v3:7:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'byte_size', 50, 'detail', jsonb_build_object(
        'media_type', 'text/markdown',
        'collection_ids', jsonb_build_array('collection:ABCD2345'),
        'item_type', 'report', 'title', 'Official filing'
      )
    )), ARRAY['library:read'], 'zotero-pull-plan-01', 'zotero-pull-plan-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'zotero_job', public.newsroom_sync_run(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'plan_id')::uuid FROM companion_test_state WHERE name = 'zotero_plan'),
    (SELECT value->>'plan_hash' FROM companion_test_state WHERE name = 'zotero_plan'),
    true, 'zotero-pull-run-001', 'zotero-pull-run-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'zotero_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_sync'], 60
  )
);
SELECT extensions.is(
  public.newsroom_companion_job_context(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_lease')
  )->'selected_remote_ids'->>0,
  'collection:ABCD2345', 'the leased Zotero job retains the exact selected collection boundary'
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_lease'),
    '{"items":[{"remote_id":"item:ITEM2345","status":"applied","remote_revision":"zotero-local-v3:7:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","content_markdown":"# Official filing\n\n- Zotero item: `ITEM2345`\n"}]}'::jsonb
  )->>'state',
  'completed', 'a selected Zotero pull completes through the canonical worker lifecycle'
);
SELECT extensions.is(
  (SELECT n.title || ':' || nv.content_markdown
   FROM public.connector_sync_mappings m
   JOIN public.investigation_notes n ON n.id = m.local_object_id
   JOIN public.investigation_note_versions nv ON nv.note_id = n.id AND nv.version = n.current_version
   WHERE m.connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')
     AND m.remote_id = 'item:ITEM2345'),
  E'Official filing:# Official filing\n\n- Zotero item: `ITEM2345`\n',
  'Zotero pull persists the actual rendered content and source-derived title'
);
SELECT extensions.is(
  (SELECT managed_destination::text || ':' || remote_revision
   FROM public.connector_sync_mappings
   WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')
     AND remote_id = 'item:ITEM2345'),
  'false:zotero-local-v3:7:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'Zotero imports remain originals and preserve their server-partitioned revision'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_sync_plan_create(%L,%L,%L::uuid,%L,%L::jsonb,%L::text[],%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'connector_id' FROM companion_test_state WHERE name = 'zotero_connector'),
    'pull', jsonb_build_array(jsonb_build_object(
      'action', 'update', 'remote_id', 'item:ITEM2345',
      'local_object_type', 'note',
      'local_object_id', (
        SELECT local_object_id FROM public.connector_sync_mappings
        WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')
          AND remote_id = 'item:ITEM2345'
      ),
      'remote_revision', 'zotero-local-v3:8:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      'byte_size', 62, 'detail', jsonb_build_object(
        'media_type', 'text/markdown',
        'collection_ids', jsonb_build_array('collection:ABCD2345'),
        'item_type', 'report', 'title', 'Official filing', 'managed_destination', false
      )
    )), '{library:read}', 'zotero-missing-lineage', 'zotero-missing-lineage-request'
  ), '40001', NULL, 'Zotero update previews require exact prior mapping lineage'
);
INSERT INTO companion_test_state VALUES (
  'zotero_update_plan', public.newsroom_sync_plan_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector'),
    'pull', jsonb_build_array(jsonb_build_object(
      'action', 'update', 'remote_id', 'item:ITEM2345',
      'local_object_type', 'note',
      'local_object_id', (
        SELECT local_object_id FROM public.connector_sync_mappings
        WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')
          AND remote_id = 'item:ITEM2345'
      ),
      'remote_revision', 'zotero-local-v3:8:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      'byte_size', 62, 'detail', jsonb_build_object(
        'media_type', 'text/markdown',
        'collection_ids', jsonb_build_array('collection:ABCD2345'),
        'item_type', 'report', 'title', 'Official filing', 'managed_destination', false,
        'previous_remote_revision', 'zotero-local-v3:7:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      )
    )), ARRAY['library:read'], 'zotero-update-plan-001', 'zotero-update-plan-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'zotero_update_job', public.newsroom_sync_run(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'plan_id')::uuid FROM companion_test_state WHERE name = 'zotero_update_plan'),
    (SELECT value->>'plan_hash' FROM companion_test_state WHERE name = 'zotero_update_plan'),
    true, 'zotero-update-run-0001', 'zotero-update-run-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'zotero_update_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_sync'], 60
  )
);
SELECT extensions.is(
  public.newsroom_companion_job_context(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_update_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_update_lease')
  )->'items'->0->'detail'->>'previous_remote_revision',
  'zotero-local-v3:7:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'Zotero update context retains the previously synchronized revision'
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_update_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_update_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_update_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_update_lease'),
    '{"items":[{"remote_id":"item:ITEM2345","status":"applied","remote_revision":"zotero-local-v3:8:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","content_markdown":"# Official filing\n\n- Updated registry row: `43`\n"}]}'::jsonb
  )->>'state', 'completed', 'a genuine remote Zotero update completes atomically'
);
SELECT extensions.is(
  (SELECT n.current_version::text || ':' || m.remote_revision || ':' || nv.content_markdown
   FROM public.connector_sync_mappings m
   JOIN public.investigation_notes n ON n.id = m.local_object_id
   JOIN public.investigation_note_versions nv ON nv.note_id = n.id AND nv.version = n.current_version
   WHERE m.connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')
     AND m.remote_id = 'item:ITEM2345'),
  E'2:zotero-local-v3:8:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:# Official filing\n\n- Updated registry row: `43`\n',
  'Zotero update appends immutable local history and advances the mapping'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain(
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation')
  )->>'valid')::boolean,
  'the Zotero transaction appends a valid content-free audit event'
);
SELECT extensions.is(
  public.newsroom_zotero_managed_remote_id('68000000-0000-4000-8000-000000000001'),
  'item:MKM9RIPN', 'PostgreSQL and the companion derive the same official-format managed Zotero key'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_sync_plan_create(%L,%L,%L::uuid,%L,%L::jsonb,%L::text[],%L,%L)',
    'companion-owner-subject', 'companion-owner-client',
    (SELECT value->>'connector_id' FROM companion_test_state WHERE name = 'zotero_connector'),
    'push',
    '[{"action":"add","remote_id":"item:ABCDEFGH","local_object_type":"note","local_object_id":"68000000-0000-4000-8000-000000000001","byte_size":23,"detail":{"managed_destination":true,"local_version":1}}]',
    '{collection:write-managed}', 'zotero-wrong-key-plan', 'zotero-wrong-key-request'
  ),
  '42501', NULL, 'Zotero managed push rejects a remote key not derived from the immutable local UUID'
);
INSERT INTO companion_test_state VALUES (
  'zotero_push_plan', public.newsroom_sync_plan_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector'),
    'push', jsonb_build_array(jsonb_build_object(
      'action', 'add',
      'remote_id', public.newsroom_zotero_managed_remote_id('68000000-0000-4000-8000-000000000001'),
      'local_object_type', 'note', 'local_object_id', '68000000-0000-4000-8000-000000000001',
      'remote_revision', NULL, 'byte_size', 23,
      'detail', jsonb_build_object('managed_destination', true, 'local_version', 1)
    )), ARRAY['collection:write-managed'], 'zotero-push-plan-01', 'zotero-push-plan-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'zotero_push_job', public.newsroom_sync_run(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'plan_id')::uuid FROM companion_test_state WHERE name = 'zotero_push_plan'),
    (SELECT value->>'plan_hash' FROM companion_test_state WHERE name = 'zotero_push_plan'),
    true, 'zotero-push-run-001', 'zotero-push-run-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'zotero_push_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_sync'], 60
  )
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_push_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_push_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_complete(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'zotero_push_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'zotero_push_lease'),
    '{"items":[{"remote_id":"item:MKM9RIPN","status":"applied","remote_revision":"zotero-local-v3:12:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","source_local_version":"1"}]}'::jsonb
  )->>'state',
  'completed', 'a confirmed managed Zotero push completes through the canonical lifecycle'
);
SELECT extensions.is(
  (SELECT remote_id || ':' || managed_destination::text || ':' || local_version::text
   FROM public.connector_sync_mappings
   WHERE connector_account_id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'zotero_connector')
     AND local_object_id = '68000000-0000-4000-8000-000000000001'),
  'item:MKM9RIPN:true:1', 'managed Zotero push stores the deterministic destination mapping'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain(
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation')
  )->>'valid')::boolean,
  'managed Zotero push preserves the investigation audit chain'
);

SELECT extensions.is(
  jsonb_array_length(public.newsroom_device_list(
    'companion-owner-subject', 'companion-owner-client'
  )->'items'),
  1, 'editor lists only the device owned by that editor'
);
INSERT INTO companion_test_state VALUES (
  'revoke_job', public.newsroom_connector_job_create(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector'),
    'browse', '{"maximum_files":10}'::jsonb,
    'companion-revoke-job-1', 'companion-revoke-job-request'
  )
);
INSERT INTO companion_test_state VALUES (
  'revoke_lease', public.newsroom_companion_lease(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    ARRAY['connector_browse'], 60
  )
);
SELECT public.newsroom_companion_start(
  (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
  (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'revoke_lease'),
  (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'revoke_lease'), 60
);
SELECT extensions.is(
  public.newsroom_companion_heartbeat(
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'revoke_lease'),
    (SELECT value->>'lease_token' FROM companion_test_state WHERE name = 'revoke_lease'),
    '{"stage":"connector.running","current":1,"total":2,"message":"Scanning."}'::jsonb, 120
  )->>'state',
  'running', 'active device heartbeat extends its running lease'
);
INSERT INTO companion_test_state VALUES (
  'revoked', public.newsroom_device_revoke(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    'companion-device-revoke-1', 'companion-device-revoke-request'
  )
);
SELECT extensions.is(
  (SELECT (value->>'revoked_connectors') || ':' || (value->>'cancelled_jobs')
   FROM companion_test_state WHERE name = 'revoked'),
  '2:1', 'revocation closes every bound connector and its running job together'
);
SELECT extensions.is(
  (SELECT status FROM public.editor_devices
   WHERE id = (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing')),
  'revoked', 'device revocation is terminal in storage'
);
SELECT extensions.is(
  (SELECT c.status || ':' || j.state FROM public.connector_accounts c
   JOIN public.newsroom_jobs j ON (j.input->>'connector_id')::uuid = c.id
   WHERE c.id = (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
     AND j.id = (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'revoke_job')),
  'revoked:cancelled', 'revocation leaves no active connector or stranded lease'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_companion_auth_material(%L::uuid)',
    (SELECT value->>'device_id' FROM companion_test_state WHERE name = 'pairing')
  ),
  '42501', NULL, 'revoked device can no longer authenticate'
);
SELECT extensions.is(
  public.newsroom_device_revoke(
    'companion-owner-subject', 'companion-owner-client',
    (SELECT (value->>'device_id')::uuid FROM companion_test_state WHERE name = 'pairing'),
    'companion-device-revoke-1', 'companion-device-revoke-replay'
  )->>'idempotent_replay',
  'true', 'device revocation is safely idempotent'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain(
    (SELECT (value->>'investigation_id')::uuid FROM companion_test_state WHERE name = 'investigation')
  )->>'valid')::boolean,
  'revocation cancellation and connector closure preserve the audit chain'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_outbox_events
   WHERE event_type IN ('job.cancelled', 'connector.credential_revocation_requested')
     AND aggregate_id IN (
       (SELECT (value->>'job_id')::uuid FROM companion_test_state WHERE name = 'revoke_job'),
       (SELECT (value->>'connector_id')::uuid FROM companion_test_state WHERE name = 'connector')
     )),
  2, 'revocation emits both job and connector coordination events'
);

SELECT * FROM extensions.finish();
ROLLBACK;
