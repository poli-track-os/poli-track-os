\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(25);
GRANT newsroom_worker TO postgres;

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '93000000-0000-4000-8000-000000000001', 'drive-watch-owner', 'drive-watch-client',
  'https://data.example.test/functions/v1/newsroom', 'Drive watch owner', ARRAY[
    'investigations:read', 'investigations:write',
    'connectors:read', 'connectors:write', 'jobs:read', 'jobs:cancel'
  ], ARRAY['held_office'], 100
);
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '94000000-0000-4000-8000-000000000001',
  '93000000-0000-4000-8000-000000000001', 'Drive Watch Owner', now(), 'active'
);
INSERT INTO public.investigations (
  id, slug, title, summary, encryption_mode, owner_editor_id
) VALUES (
  '95000000-0000-4000-8000-000000000001', 'drive-watch-case', 'Drive Watch Case',
  'Selected-file Drive notification tests.', 'server_searchable',
  '94000000-0000-4000-8000-000000000001'
);
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) VALUES (
  '95000000-0000-4000-8000-000000000001',
  '94000000-0000-4000-8000-000000000001', 'owner', 'active',
  '94000000-0000-4000-8000-000000000001'
);

UPDATE public.newsroom_jobs SET available_at = now() + interval '1 day';
SELECT set_config('newsroom.connector_mutation', 'allowed', true);
INSERT INTO public.connector_accounts (
  id, investigation_id, connector_type, execution_mode, secret_reference,
  status, capabilities, selected_remote_ids, display_name, created_by_editor_id
) VALUES (
  '96000000-0000-4000-8000-000000000001',
  '95000000-0000-4000-8000-000000000001', 'google_drive', 'server',
  'vault://secret/poli-track/google-drive/96000000-0000-4000-8000-000000000001/tokens/1',
  'active', jsonb_build_object(
    'oauth_scopes', jsonb_build_array('https://www.googleapis.com/auth/drive.file'),
    'selected_only', true, 'authorization_phase', 'active'
  ), ARRAY['fileAlpha', 'fileBeta'], 'Selected Drive',
  '94000000-0000-4000-8000-000000000001'
);
SELECT set_config('newsroom.connector_mutation', '', true);

CREATE TEMP TABLE drive_watch_state (name text PRIMARY KEY, value jsonb) ON COMMIT DROP;
GRANT ALL ON drive_watch_state TO newsroom_worker;
INSERT INTO drive_watch_state VALUES (
  'configured', public.newsroom_sync_watch_set(
    'drive-watch-owner', 'drive-watch-client',
    '96000000-0000-4000-8000-000000000001', true, 300,
    'drive-watch-config-0001', 'drive-watch-config-request'
  )
);
SELECT extensions.ok(
  (SELECT value->>'job_id' FROM drive_watch_state WHERE name = 'configured') ~ '^[0-9a-f-]{36}$',
  'enabling a server Drive watch returns a durable renewal job'
);
SELECT extensions.is(
  (SELECT job_type FROM public.newsroom_jobs
   WHERE id = (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'configured')),
  'connector_watch_renew', 'watch configuration queues the dedicated renewal job'
);

SET ROLE newsroom_worker;
INSERT INTO drive_watch_state VALUES (
  'lease', public.newsroom_worker_lease('drive-watch-worker', ARRAY['connector_watch_renew'], 60)
);
SELECT public.newsroom_worker_start(
  (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'lease'),
  'drive-watch-worker',
  (SELECT value->>'lease_token' FROM drive_watch_state WHERE name = 'lease'), 60
);
INSERT INTO drive_watch_state VALUES (
  'context', public.newsroom_worker_drive_watch_context(
    (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'lease'),
    'drive-watch-worker',
    (SELECT value->>'lease_token' FROM drive_watch_state WHERE name = 'lease')
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'secret_reference' FROM drive_watch_state WHERE name = 'context'),
  'vault://secret/poli-track/google-drive/96000000-0000-4000-8000-000000000001/tokens/1',
  'watch context contains only the opaque Vault credential reference'
);
SELECT extensions.is(
  (SELECT value->'selected_remote_ids' FROM drive_watch_state WHERE name = 'context'),
  '["fileAlpha", "fileBeta"]'::jsonb,
  'watch context is bound to the exact Picker-selected file set'
);
SELECT extensions.ok(
  NOT ((SELECT value FROM drive_watch_state WHERE name = 'context') ? 'access_token'),
  'watch context never returns a provider bearer token'
);

SET ROLE newsroom_worker;
INSERT INTO drive_watch_state VALUES (
  'completed', public.newsroom_worker_drive_watch_complete(
    (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'lease'),
    'drive-watch-worker',
    (SELECT value->>'lease_token' FROM drive_watch_state WHERE name = 'lease'),
    jsonb_build_object(
      'connector_type', 'google_drive', 'enabled', true,
      'channels', jsonb_build_array(
        jsonb_build_object(
          'remote_id', 'fileAlpha',
          'channel_id', '97000000-0000-4000-8000-000000000001',
          'token_sha256', '60e05bd1b195af2f94112fa7197a5c88289058840ce7c6df9693756bc6250f55',
          'resource_id', 'resourceAlpha',
          'expires_at', now() + interval '23 hours'
        ),
        jsonb_build_object(
          'remote_id', 'fileBeta',
          'channel_id', '97000000-0000-4000-8000-000000000002',
          'token_sha256', '3138bb9bc78df27c473ecfd1410f7bd45ebac1f59cf3ff9cfe4db77aab7aedd3',
          'resource_id', 'resourceBeta',
          'expires_at', now() + interval '23 hours'
        )
      )
    )
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'state' FROM drive_watch_state WHERE name = 'completed'),
  'completed', 'exact channel registration completes through the canonical job lifecycle'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.connector_watch_channels
   WHERE connector_account_id = '96000000-0000-4000-8000-000000000001' AND status = 'active'),
  2, 'one active channel is retained for every selected file'
);
SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1 FROM public.newsroom_jobs
    WHERE id = (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'lease')
      AND result::text ~ 'channel-token|access-token'
  ), 'terminal job results contain no raw provider or callback token'
);

SELECT extensions.is(
  public.newsroom_drive_watch_receive(
    '97000000-0000-4000-8000-000000000001', repeat('c', 64),
    'resourceAlpha', 'update', '2'
  )->>'accepted',
  'false', 'a callback with the wrong token is ignored without mutation'
);
INSERT INTO drive_watch_state VALUES (
  'sync', public.newsroom_drive_watch_receive(
    '97000000-0000-4000-8000-000000000001', repeat('0', 64),
    'resourceAlpha', 'sync', '1'
  )
);
SELECT extensions.is(
  (SELECT value->>'queued' FROM drive_watch_state WHERE name = 'sync'),
  'false', 'the provider initialization callback is authenticated but does not queue work'
);
INSERT INTO drive_watch_state VALUES (
  'update', public.newsroom_drive_watch_receive(
    '97000000-0000-4000-8000-000000000001', repeat('0', 64),
    'resourceAlpha', 'update', '2'
  )
);
SELECT extensions.ok(
  (SELECT value->>'job_id' FROM drive_watch_state WHERE name = 'update') ~ '^[0-9a-f-]{36}$',
  'a newer authenticated change queues bounded exact-selection browse work'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_jobs
   WHERE input->>'watch_channel_id' = '97000000-0000-4000-8000-000000000001'),
  1, 'duplicate delivery is coalesced to one pending watch browse'
);
SELECT public.newsroom_drive_watch_receive(
  '97000000-0000-4000-8000-000000000001', repeat('0', 64),
  'resourceAlpha', 'update', '2'
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.newsroom_jobs
   WHERE input->>'watch_channel_id' = '97000000-0000-4000-8000-000000000001'),
  1, 'replayed message numbers never queue duplicate work'
);
SELECT extensions.is(
  public.newsroom_drive_watch_receive(
    '97000000-0000-4000-8000-000000000001', repeat('0', 64),
    'resourceAlpha', 'future-provider-state', '3'
  )->>'queued',
  'false', 'unknown future provider states are authenticated and ignored safely'
);
SELECT extensions.is(
  (SELECT last_message_number::text FROM public.connector_watch_channels
   WHERE channel_id = '97000000-0000-4000-8000-000000000001'),
  '3', 'the channel persists only the greatest authenticated provider message number'
);

UPDATE public.newsroom_jobs SET available_at = now() + interval '1 day'
WHERE job_type = 'connector_browse' AND coalesce(input->>'watch_poll', 'false') <> 'true';
UPDATE public.newsroom_jobs SET available_at = now()
WHERE job_type = 'connector_browse' AND input->>'watch_poll' = 'true'
  AND cancel_requested_at IS NULL;
SET ROLE newsroom_worker;
INSERT INTO drive_watch_state VALUES (
  'poll_lease', public.newsroom_worker_lease('drive-watch-poller', ARRAY['connector_browse'], 60)
);
SELECT public.newsroom_worker_start(
  (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'poll_lease'),
  'drive-watch-poller',
  (SELECT value->>'lease_token' FROM drive_watch_state WHERE name = 'poll_lease'), 60
);
INSERT INTO drive_watch_state VALUES (
  'poll_context', public.newsroom_worker_drive_context(
    (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'poll_lease'),
    'drive-watch-poller',
    (SELECT value->>'lease_token' FROM drive_watch_state WHERE name = 'poll_lease')
  )
);
INSERT INTO drive_watch_state VALUES (
  'poll_complete', public.newsroom_worker_drive_complete(
    (SELECT (value->>'job_id')::uuid FROM drive_watch_state WHERE name = 'poll_lease'),
    'drive-watch-poller',
    (SELECT value->>'lease_token' FROM drive_watch_state WHERE name = 'poll_lease'),
    jsonb_build_object(
      'connector_type', 'google_drive', 'selected_count', 2,
      'items', jsonb_build_array(
        jsonb_build_object(
          'id','fileAlpha','name','Official filing.pdf','mime_type','application/pdf',
          'version','8','modified_time','2026-08-03T12:00:00Z','size_bytes',42,
          'web_view_link','https://drive.google.com/file/d/fileAlpha/view',
          'trashed',true,'can_download',false
        ),
        jsonb_build_object(
          'id','fileBeta','name','Meeting notes','mime_type','application/vnd.google-apps.document',
          'version','9','modified_time','2026-08-03T12:05:00Z','size_bytes',NULL,
          'web_view_link','https://docs.google.com/document/d/fileBeta/edit',
          'trashed',false,'can_download',true
        )
      )
    )
  )
);
RESET ROLE;
SELECT extensions.is(
  (SELECT value->>'connector_version' FROM drive_watch_state WHERE name = 'poll_context'),
  '2', 'periodic browse is bound to the exact watch configuration version'
);
SELECT extensions.is(
  (SELECT value->>'state' FROM drive_watch_state WHERE name = 'poll_complete'),
  'completed', 'periodic reconciliation completes through the canonical browse path'
);
SELECT extensions.ok(
  EXISTS (
    SELECT 1 FROM public.newsroom_jobs
    WHERE job_type = 'connector_browse' AND input->>'watch_poll' = 'true'
      AND idempotency_key = 'watch-poll:' ||
        (SELECT value->>'job_id' FROM drive_watch_state WHERE name = 'poll_lease')
      AND state = 'created' AND cancel_requested_at IS NULL
      AND available_at > now() + interval '4 minutes'
      AND available_at < now() + interval '6 minutes'
  ), 'a successful periodic browse schedules exactly the next bounded reconciliation'
);
INSERT INTO drive_watch_state VALUES (
  'disabled', public.newsroom_sync_watch_set(
    'drive-watch-owner', 'drive-watch-client',
    '96000000-0000-4000-8000-000000000001', false, 300,
    'drive-watch-disable-0001', 'drive-watch-disable-request'
  )
);
SELECT extensions.is(
  (SELECT count(*)::integer FROM public.connector_watch_channels
   WHERE connector_account_id = '96000000-0000-4000-8000-000000000001'
     AND status = 'stopping'),
  2, 'disabling immediately removes every old channel from callback acceptance'
);
SELECT extensions.is(
  public.newsroom_drive_watch_receive(
    '97000000-0000-4000-8000-000000000001', repeat('0', 64),
    'resourceAlpha', 'update', '4'
  )->>'accepted',
  'false', 'a correctly signed callback is ignored as soon as the editor disables the watch'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain('95000000-0000-4000-8000-000000000001')->>'valid')::boolean,
  'watch configuration, registration, and callback preserve the append-only audit chain'
);
SELECT extensions.ok(
  has_function_privilege(
    'newsroom_worker', 'public.newsroom_worker_drive_watch_context(uuid,text,text)', 'EXECUTE'
  ) AND has_function_privilege(
    'newsroom_worker', 'public.newsroom_worker_drive_watch_complete(uuid,text,text,jsonb)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'newsroom_worker', 'public.newsroom_drive_watch_receive(uuid,text,text,text,text)', 'EXECUTE'
  ), 'worker receives only lease-bound watch context and completion authority'
);
SELECT extensions.ok(
  NOT has_table_privilege('newsroom_worker', 'public.connector_watch_channels', 'SELECT')
  AND NOT has_table_privilege('service_role', 'public.connector_watch_channels', 'SELECT'),
  'forced-RLS watch rows are inaccessible outside narrow domain functions'
);
SELECT extensions.ok(
  EXISTS (
    SELECT 1 FROM public.newsroom_jobs
    WHERE job_type = 'connector_watch_renew' AND state = 'created'
      AND available_at > now() + interval '20 hours'
      AND available_at < now() + interval '23 hours'
  ), 'successful registration schedules renewal before the earliest expiry'
);
SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1 FROM public.connector_watch_channels
    WHERE token_sha256 !~ '^[0-9a-f]{64}$'
  ), 'the channel registry stores hashes rather than raw callback tokens'
);

SELECT * FROM extensions.finish();
ROLLBACK;
