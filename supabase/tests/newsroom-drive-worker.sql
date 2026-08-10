\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(24);
GRANT newsroom_worker TO postgres;

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '83000000-0000-4000-8000-000000000001', 'drive-worker-owner', 'drive-worker-client',
  'https://data.example.test/functions/v1/newsroom', 'Drive worker owner', ARRAY[
    'investigations:read', 'investigations:write',
    'connectors:read', 'connectors:write', 'jobs:read', 'jobs:cancel'
  ], ARRAY['held_office'], 100
);
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '84000000-0000-4000-8000-000000000001',
  '83000000-0000-4000-8000-000000000001', 'Drive Worker Owner', now(), 'active'
);
INSERT INTO public.investigations (
  id, slug, title, summary, encryption_mode, owner_editor_id
) VALUES (
  '85000000-0000-4000-8000-000000000001', 'drive-worker-case', 'Drive Worker Case',
  'Selected-file Drive worker transaction tests.', 'server_searchable',
  '84000000-0000-4000-8000-000000000001'
);
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) VALUES (
  '85000000-0000-4000-8000-000000000001',
  '84000000-0000-4000-8000-000000000001', 'owner', 'active',
  '84000000-0000-4000-8000-000000000001'
);

-- Existing development jobs must not make lease ordering nondeterministic.
UPDATE public.newsroom_jobs SET available_at = now() + interval '1 day';
SELECT set_config('newsroom.connector_mutation', 'allowed', true);
INSERT INTO public.connector_accounts (
  id, investigation_id, connector_type, execution_mode, secret_reference,
  status, capabilities, selected_remote_ids, display_name, created_by_editor_id
) VALUES (
  '86000000-0000-4000-8000-000000000001',
  '85000000-0000-4000-8000-000000000001', 'google_drive', 'server',
  'vault://secret/poli-track/google-drive/86000000-0000-4000-8000-000000000001/tokens/1',
  'active', jsonb_build_object(
    'oauth_scopes', jsonb_build_array('https://www.googleapis.com/auth/drive.file'),
    'selected_only', true, 'authorization_phase', 'active'
  ), ARRAY['fileAlpha', 'fileBeta'], 'Selected Drive',
  '84000000-0000-4000-8000-000000000001'
);
SELECT set_config('newsroom.connector_mutation', '', true);

CREATE TEMP TABLE drive_worker_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
GRANT ALL ON drive_worker_state TO newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'stale_plan', public.newsroom_sync_plan_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'pull',
    jsonb_build_array(jsonb_build_object(
      'action', 'add', 'remote_id', 'fileAlpha',
      'remote_revision', 'drive-v3:7', 'byte_size', 42,
      'detail', jsonb_build_object(
        'import_mode', 'note', 'media_type', 'text/markdown', 'title', 'Official filing'
      )
    )), ARRAY['https://www.googleapis.com/auth/drive.file'],
    'drive-stale-plan-0001', 'drive-stale-plan-request'
  )
);
SELECT extensions.ok(
  (SELECT connector_version = 1 AND connector_cursor_sha256 ~ '^[0-9a-f]{64}$'
   FROM public.sync_plans
   WHERE id = (SELECT (value->>'plan_id')::uuid FROM drive_worker_state WHERE name = 'stale_plan')),
  'sync preview persists the exact connector version and cursor digest'
);
SELECT public.newsroom_sync_watch_set(
  'drive-worker-owner', 'drive-worker-client',
  '86000000-0000-4000-8000-000000000001', true, 300,
  'drive-watch-change-0001', 'drive-watch-change-request'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_sync_run(%L,%L,%L::uuid,%L,true,%L,%L)',
    'drive-worker-owner', 'drive-worker-client',
    (SELECT value->>'plan_id' FROM drive_worker_state WHERE name = 'stale_plan'),
    (SELECT value->>'plan_hash' FROM drive_worker_state WHERE name = 'stale_plan'),
    'drive-stale-run-0001', 'drive-stale-run-request'
  ), '40001', NULL, 'connector changes invalidate an otherwise matching preview'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_sync_plan_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'pull',
    jsonb_build_array(
      jsonb_build_object(
        'action','add','remote_id','fileAlpha','remote_revision','drive-v3:7','byte_size',42,
        'detail',jsonb_build_object('import_mode','note','media_type','text/markdown','title','First')
      ),
      jsonb_build_object(
        'action','add','remote_id','fileAlpha','remote_revision','drive-v3:7','byte_size',42,
        'detail',jsonb_build_object('import_mode','note','media_type','text/markdown','title','Duplicate')
      )
    ), ARRAY['https://www.googleapis.com/auth/drive.file'],
    'drive-duplicate-plan-1', 'drive-duplicate-plan-request'
  )$$,
  '23505', NULL, 'one sync preview cannot contain duplicate remote objects'
);

INSERT INTO drive_worker_state VALUES (
  'browse_job', public.newsroom_connector_job_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'browse',
    '{"maximum_files":100}'::jsonb, 'drive-browse-job-0001', 'drive-browse-job-request'
  )
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'browse_lease', public.newsroom_worker_lease('drive-worker-a', ARRAY['connector_browse'], 60)
);
INSERT INTO drive_worker_state VALUES (
  'browse_context', public.newsroom_worker_drive_context(
    (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'browse_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'browse_lease')
  )
);
SELECT public.newsroom_worker_start(
  (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'browse_lease'),
  'drive-worker-a',
  (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'browse_lease'), 60
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'secret_reference' FROM drive_worker_state WHERE name = 'browse_context'),
  'vault://secret/poli-track/google-drive/86000000-0000-4000-8000-000000000001/tokens/1',
  'a live server lease resolves only the opaque Vault credential reference'
);
SELECT extensions.ok(
  NOT ((SELECT value FROM drive_worker_state WHERE name = 'browse_context') ? 'access_token'),
  'database worker context never contains a provider bearer token'
);
SELECT extensions.throws_ok(
  format(
    'SELECT public.newsroom_worker_drive_complete(%L::uuid,%L,%L,%L::jsonb)',
    (SELECT value->>'job_id' FROM drive_worker_state WHERE name = 'browse_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'browse_lease'),
    jsonb_build_object(
      'connector_type', 'google_drive', 'selected_count', 2,
      'items', jsonb_build_array(
        jsonb_build_object(
          'id','fileAlpha','name','Official filing.md','mime_type','text/markdown',
          'version','7','modified_time','2026-08-03T12:00:00Z','size_bytes',42,
          'web_view_link','https://drive.google.com/file/d/fileAlpha/view',
          'trashed',false,'can_download',true
        ),
        jsonb_build_object(
          'id','notSelected','name','Outside selection','mime_type','text/plain',
          'version','1','modified_time','2026-08-03T12:01:00Z','size_bytes',2,
          'web_view_link','https://drive.google.com/file/d/notSelected/view',
          'trashed',false,'can_download',true
        )
      )
    )::text
  ), '42501', NULL, 'browse completion cannot return an object outside the exact Picker selection'
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'browse_complete', public.newsroom_worker_drive_complete(
    (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'browse_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'browse_lease'),
    jsonb_build_object(
      'connector_type', 'google_drive', 'selected_count', 2,
      'items', jsonb_build_array(
        jsonb_build_object(
          'id','fileAlpha','name','Official filing.md','mime_type','text/markdown',
          'version','7','modified_time','2026-08-03T12:00:00Z','size_bytes',42,
          'web_view_link','https://drive.google.com/file/d/fileAlpha/view',
          'trashed',false,'can_download',true
        ),
        jsonb_build_object(
          'id','fileBeta','name','Meeting notes','mime_type','application/vnd.google-apps.document',
          'version','9','modified_time','2026-08-03T12:05:00Z','size_bytes',NULL,
          'web_view_link','https://docs.google.com/document/d/fileBeta/edit',
          'trashed',true,'can_download',false
        )
      )
    )
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'state' FROM drive_worker_state WHERE name = 'browse_complete'),
  'completed', 'exact selected-file metadata completes through the canonical job lifecycle'
);
SELECT extensions.is(
  (SELECT result->'items'->1->>'name' FROM public.newsroom_jobs
   WHERE id = (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'browse_lease')),
  'Meeting notes', 'the bounded browse result remains available to the authorized job owner'
);

INSERT INTO drive_worker_state VALUES (
  'pull_plan', public.newsroom_sync_plan_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'pull',
    jsonb_build_array(jsonb_build_object(
      'action', 'add', 'remote_id', 'fileAlpha',
      'remote_revision', 'drive-v3:7', 'byte_size', 42,
      'detail', jsonb_build_object(
        'import_mode', 'note', 'media_type', 'text/markdown', 'title', 'Official filing'
      )
    )), ARRAY['https://www.googleapis.com/auth/drive.file'],
    'drive-pull-plan-00001', 'drive-pull-plan-request'
  )
);
INSERT INTO drive_worker_state VALUES (
  'pull_job', public.newsroom_sync_run(
    'drive-worker-owner', 'drive-worker-client',
    (SELECT (value->>'plan_id')::uuid FROM drive_worker_state WHERE name = 'pull_plan'),
    (SELECT value->>'plan_hash' FROM drive_worker_state WHERE name = 'pull_plan'),
    true, 'drive-pull-run-00001', 'drive-pull-run-request'
  )
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'pull_lease', public.newsroom_worker_lease('drive-worker-a', ARRAY['connector_sync'], 60)
);
INSERT INTO drive_worker_state VALUES (
  'pull_context', public.newsroom_worker_drive_context(
    (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'pull_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'pull_lease')
  )
);
SELECT public.newsroom_worker_start(
  (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'pull_lease'),
  'drive-worker-a',
  (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'pull_lease'), 60
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'direction' FROM drive_worker_state WHERE name = 'pull_context'),
  'pull', 'worker context is bound to the confirmed plan direction'
);
SELECT extensions.is(
  (SELECT value->'items'->0->>'remote_revision' FROM drive_worker_state WHERE name = 'pull_context'),
  'drive-v3:7', 'worker context retains the exact previewed provider version'
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'pull_complete', public.newsroom_worker_drive_complete(
    (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'pull_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'pull_lease'),
    jsonb_build_object('items', jsonb_build_array(jsonb_build_object(
      'remote_id','fileAlpha','provider_file_id','fileAlpha','status','applied',
      'remote_revision','drive-v3:7',
      'content_markdown', E'# Official filing\nRegistry row 42.',
      'source_local_version',NULL
    )))
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'state' FROM drive_worker_state WHERE name = 'pull_complete'),
  'completed', 'confirmed selected-file pull completes atomically'
);
SELECT extensions.is(
  (SELECT nv.content_markdown
   FROM public.connector_sync_mappings m
   JOIN public.investigation_notes n ON n.id = m.local_object_id
   JOIN public.investigation_note_versions nv
     ON nv.note_id = n.id AND nv.version = n.current_version
   WHERE m.connector_account_id = '86000000-0000-4000-8000-000000000001'
     AND m.remote_id = 'fileAlpha'),
  E'# Official filing\nRegistry row 42.',
  'the imported investigation note contains the complete provider content'
);
SELECT extensions.ok(
  (SELECT NOT (result->'items'->0 ? 'content_markdown')
     AND result->'summary'->>'applied' = '1'
   FROM public.newsroom_jobs
   WHERE id = (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'pull_lease')),
  'job completion redacts transferred note content while retaining a bounded summary'
);
SELECT extensions.ok(
  (SELECT remote_revision = 'drive-v3:7' AND local_version = 1 AND NOT managed_destination
   FROM public.connector_sync_mappings
   WHERE connector_account_id = '86000000-0000-4000-8000-000000000001'
     AND remote_id = 'fileAlpha'),
  'pulled content remains an imported original with its exact provider revision'
);
SELECT extensions.throws_ok(
  $$SELECT public.newsroom_sync_plan_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'pull',
    jsonb_build_array(jsonb_build_object(
      'action','add','remote_id','fileAlpha','remote_revision','drive-v3:8','byte_size',52,
      'detail',jsonb_build_object(
        'import_mode','note','media_type','text/markdown','title','Duplicate import'
      )
    )), ARRAY['https://www.googleapis.com/auth/drive.file'],
    'drive-repeat-add-plan', 'drive-repeat-add-request'
  )$$,
  '42501', NULL, 'a previously imported Drive file cannot be previewed as a second add'
);
INSERT INTO drive_worker_state VALUES (
  'update_plan', public.newsroom_sync_plan_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'pull',
    jsonb_build_array(jsonb_build_object(
      'action', 'update', 'remote_id', 'fileAlpha',
      'local_object_type', 'note',
      'local_object_id', (
        SELECT local_object_id FROM public.connector_sync_mappings
        WHERE connector_account_id = '86000000-0000-4000-8000-000000000001'
          AND remote_id = 'fileAlpha'
      ),
      'remote_revision', 'drive-v3:8', 'byte_size', 52,
      'detail', jsonb_build_object(
        'import_mode', 'note', 'media_type', 'text/markdown', 'title', 'Official filing',
        'previous_remote_revision', 'drive-v3:7'
      )
    )), ARRAY['https://www.googleapis.com/auth/drive.file'],
    'drive-update-plan-001', 'drive-update-plan-request'
  )
);
INSERT INTO drive_worker_state VALUES (
  'update_job', public.newsroom_sync_run(
    'drive-worker-owner', 'drive-worker-client',
    (SELECT (value->>'plan_id')::uuid FROM drive_worker_state WHERE name = 'update_plan'),
    (SELECT value->>'plan_hash' FROM drive_worker_state WHERE name = 'update_plan'),
    true, 'drive-update-run-0001', 'drive-update-run-request'
  )
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'update_lease', public.newsroom_worker_lease('drive-worker-a', ARRAY['connector_sync'], 60)
);
INSERT INTO drive_worker_state VALUES (
  'update_context', public.newsroom_worker_drive_context(
    (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'update_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'update_lease')
  )
);
SELECT public.newsroom_worker_start(
  (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'update_lease'),
  'drive-worker-a',
  (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'update_lease'), 60
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->'items'->0->'detail'->>'previous_remote_revision'
   FROM drive_worker_state WHERE name = 'update_context'),
  'drive-v3:7', 'update execution retains the exact previously synchronized revision'
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'update_complete', public.newsroom_worker_drive_complete(
    (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'update_lease'),
    'drive-worker-a',
    (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'update_lease'),
    jsonb_build_object('items', jsonb_build_array(jsonb_build_object(
      'remote_id','fileAlpha','provider_file_id','fileAlpha','status','applied',
      'remote_revision','drive-v3:8',
      'content_markdown', E'# Official filing\nRegistry rows 42 and 43.',
      'source_local_version',NULL
    )))
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'state' FROM drive_worker_state WHERE name = 'update_complete'),
  'completed', 'a remote Drive change appends one new local note version atomically'
);
SELECT extensions.is(
  (SELECT n.current_version::text || ':' || nv.content_markdown
   FROM public.connector_sync_mappings m
   JOIN public.investigation_notes n ON n.id = m.local_object_id
   JOIN public.investigation_note_versions nv
     ON nv.note_id = n.id AND nv.version = n.current_version
   WHERE m.connector_account_id = '86000000-0000-4000-8000-000000000001'
     AND m.remote_id = 'fileAlpha'),
  E'2:# Official filing\nRegistry rows 42 and 43.',
  'Drive update preserves immutable version history and complete current content'
);
SELECT extensions.is(
  (SELECT remote_revision FROM public.connector_sync_mappings
   WHERE connector_account_id = '86000000-0000-4000-8000-000000000001'
     AND remote_id = 'fileAlpha'),
  'drive-v3:8', 'the mapping advances only after the confirmed update is stored'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain('85000000-0000-4000-8000-000000000001')->>'valid')::boolean,
  'Drive preview, execution, and application preserve the append-only audit chain'
);
SELECT extensions.ok(
  has_function_privilege(
    'newsroom_worker', 'public.newsroom_worker_drive_context(uuid,text,text)', 'EXECUTE'
  ) AND has_function_privilege(
    'newsroom_worker', 'public.newsroom_worker_drive_complete(uuid,text,text,jsonb)', 'EXECUTE'
  ) AND has_function_privilege(
    'newsroom_worker',
    'public.newsroom_worker_drive_secret_rotate(uuid,text,text,uuid,text,text)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'newsroom_worker', 'public.newsroom_worker_drive_apply_sync_result(uuid,text,text,jsonb)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'newsroom_worker', 'public.newsroom_drive_secret_rotate(uuid,text,text,text)', 'EXECUTE'
  ),
  'worker receives only lease-bound Drive context, rotation, and completion entry points'
);
SELECT extensions.ok(
  NOT has_table_privilege('newsroom_worker', 'public.connector_accounts', 'SELECT')
  AND NOT has_table_privilege('newsroom_worker', 'public.sync_plan_items', 'SELECT')
  AND NOT has_table_privilege('newsroom_worker', 'public.investigation_note_versions', 'INSERT'),
  'worker cannot bypass the Drive domain functions with direct table access'
);

INSERT INTO drive_worker_state VALUES (
  'serial_job_one', public.newsroom_connector_job_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'browse',
    '{"maximum_files":100}'::jsonb, 'drive-serial-job-0001', 'drive-serial-job-request-1'
  )
), (
  'serial_job_two', public.newsroom_connector_job_create(
    'drive-worker-owner', 'drive-worker-client',
    '86000000-0000-4000-8000-000000000001', 'browse',
    '{"maximum_files":100}'::jsonb, 'drive-serial-job-0002', 'drive-serial-job-request-2'
  )
);
SET ROLE newsroom_worker;
INSERT INTO drive_worker_state VALUES (
  'serial_lease_one', public.newsroom_worker_lease('drive-serial-a', ARRAY['connector_browse'], 60)
), (
  'serial_lease_blocked', public.newsroom_worker_lease('drive-serial-b', ARRAY['connector_browse'], 60)
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value FROM drive_worker_state WHERE name = 'serial_lease_blocked'),
  NULL::jsonb,
  'a live Drive lease blocks parallel work for the same connector'
);
SET ROLE newsroom_worker;
SELECT public.newsroom_worker_fail(
  (SELECT (value->>'job_id')::uuid FROM drive_worker_state WHERE name = 'serial_lease_one'),
  'drive-serial-a',
  (SELECT value->>'lease_token' FROM drive_worker_state WHERE name = 'serial_lease_one'),
  '{"code":"DRIVE_TEST_COMPLETE","message":"Release connector serialization test lease."}'::jsonb,
  false, 30
);
INSERT INTO drive_worker_state VALUES (
  'serial_lease_two', public.newsroom_worker_lease('drive-serial-b', ARRAY['connector_browse'], 60)
);
RESET ROLE;
SELECT extensions.ok(
  (SELECT value->>'job_id' FROM drive_worker_state WHERE name = 'serial_lease_two')
    IN (
      (SELECT value->>'job_id' FROM drive_worker_state WHERE name = 'serial_job_one'),
      (SELECT value->>'job_id' FROM drive_worker_state WHERE name = 'serial_job_two')
    )
  AND (SELECT value->>'job_id' FROM drive_worker_state WHERE name = 'serial_lease_two')
      <> (SELECT value->>'job_id' FROM drive_worker_state WHERE name = 'serial_lease_one'),
  'the other Drive job becomes leasable immediately after the connector lease is released'
);

SELECT * FROM extensions.finish();
ROLLBACK;
