\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(56);

CREATE TEMP TABLE newsroom_security_baseline ON COMMIT DROP AS
SELECT canonical_version
FROM public.publication_canonical_state
WHERE singleton;

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES
  (
    '10000000-0000-4000-8000-000000000001', 'owner-subject', 'owner-client',
    'https://data.example.test/functions/v1/mcp', 'Owner', ARRAY[
      'investigations:read', 'investigations:write', 'investigations:members',
      'evidence:read', 'evidence:write', 'diagrams:read', 'diagrams:write',
      'changesets:write', 'changesets:publish', 'review:read', 'review:verify',
      'disputes:create', 'jobs:read', 'jobs:cancel', 'connectors:read', 'connectors:write'
    ], ARRAY['held_office', 'beneficial_owner_of'], 100
  ),
  (
    '10000000-0000-4000-8000-000000000002', 'reviewer-subject', 'reviewer-client',
    'https://data.example.test/functions/v1/mcp', 'Reviewer', ARRAY[
      'investigations:read', 'investigations:write', 'investigations:members',
      'evidence:read', 'evidence:write', 'diagrams:read', 'diagrams:write',
      'changesets:write', 'changesets:publish', 'review:read', 'review:verify',
      'disputes:create', 'jobs:read', 'jobs:cancel', 'connectors:read', 'connectors:write'
    ], ARRAY['held_office', 'beneficial_owner_of'], 100
  ),
  (
    '10000000-0000-4000-8000-000000000003', 'changes-reviewer-subject', 'changes-reviewer-client',
    'https://data.example.test/functions/v1/mcp', 'Changes Reviewer', ARRAY[
      'investigations:read', 'review:read', 'review:verify'
    ], ARRAY['held_office'], 100
  );

INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   'Alice Reporter', now(), 'active'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002',
   'Robert Reviewer', now(), 'active'),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003',
   'Casey Changes', now(), 'active');

INSERT INTO public.editor_devices (
  id, editor_profile_id, key_id, request_public_key, age_recipient,
  fingerprint, status, paired_at
) VALUES (
  '21000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000002', 'reviewer-device-1',
  repeat('R', 44), 'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
  repeat('2', 64), 'active', now()
);

INSERT INTO public.entities (id, kind, canonical_name, slug) VALUES
  ('30000000-0000-4000-8000-000000000001', 'person', 'Public Official', 'public-official'),
  ('30000000-0000-4000-8000-000000000002', 'gov_agency', 'Public Office', 'public-office'),
  ('30000000-0000-4000-8000-000000000003', 'company', 'Example Company', 'example-company');
INSERT INTO public.entity_aliases (entity_id, scheme, value, source, trust_level) VALUES
  ('30000000-0000-4000-8000-000000000001', 'wikidata', 'Q900000001', 'test', 4),
  ('30000000-0000-4000-8000-000000000002', 'official_register', 'OFFICE-1', 'test', 4),
  ('30000000-0000-4000-8000-000000000003', 'company_register', 'COMPANY-1', 'test', 4);

DO $$
DECLARE
  v_server jsonb;
  v_e2ee jsonb;
  v_server_id uuid;
  v_e2ee_id uuid;
  v_member jsonb;
  v_key_preparation jsonb;
  v_key_ready jsonb;
  v_upload jsonb;
  v_metadata jsonb;
  v_commit jsonb;
  v_diagram jsonb;
  v_e2ee_diagram jsonb;
  v_save jsonb;
  v_conflict jsonb;
  v_conflict_loaded jsonb;
  v_export jsonb;
  v_export_replay jsonb;
  v_export_complete jsonb;
  v_changeset jsonb;
  v_preview jsonb;
  v_publish jsonb;
  v_loaded jsonb;
  v_loaded_preview jsonb;
  v_review jsonb;
  v_e2ee_upload jsonb;
  v_e2ee_metadata jsonb;
  v_e2ee_commit jsonb;
  v_changes_requested jsonb;
  v_changes_requested_preview jsonb;
  v_correction jsonb;
  v_correction_preview jsonb;
  v_assertion_id uuid;
  v_dispute jsonb;
  v_duplicate_target jsonb;
  v_duplicate_target_preview jsonb;
  v_pending_evidence_changeset jsonb;
  v_pending_evidence_preview jsonb;
  v_connector jsonb;
  v_plan jsonb;
  v_sync jsonb;
BEGIN
  v_server := public.newsroom_create_investigation(
    'owner-subject', 'owner-client', 'newsroom-create-server-001',
    'Server Case', 'server-case', 'A server-searchable test investigation.',
    'server_searchable', 'request-create-server'
  );
  v_server_id := (v_server->>'investigation_id')::uuid;
  v_e2ee := public.newsroom_create_investigation(
    'owner-subject', 'owner-client', 'newsroom-create-e2ee-001',
    'E2EE Case', 'e2ee-case', 'An end-to-end test investigation.',
    'end_to_end', 'request-create-e2ee'
  );
  v_e2ee_id := (v_e2ee->>'investigation_id')::uuid;

  IF NOT (public.newsroom_create_investigation(
    'owner-subject', 'owner-client', 'newsroom-create-server-001',
    'Server Case', 'server-case', 'A server-searchable test investigation.',
    'server_searchable', 'request-create-server-replay'
  )->>'idempotent_replay')::boolean THEN
    RAISE EXCEPTION 'investigation create was not idempotent';
  END IF;

  BEGIN
    PERFORM public.newsroom_get_investigation(
      'reviewer-subject', 'reviewer-client', v_server_id, 'unauthorized-get'
    );
    RAISE EXCEPTION 'cross-investigation read was accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  v_connector := public.newsroom_connector_authorize(
    'owner-subject', 'owner-client', v_server_id, 'obsidian', 'local_companion',
    NULL, 'Reporting vault', 'opaqueRootHandle001', '{}'::text[],
    'connector-authorize-001', 'request-connector-authorize'
  );
  v_plan := public.newsroom_sync_plan_create(
    'owner-subject', 'owner-client', (v_connector->>'connector_id')::uuid, 'push',
    jsonb_build_array(jsonb_build_object(
      'action', 'add', 'remote_id', 'Poli-Track/server-case/evidence-map.md',
      'local_object_type', 'diagram', 'local_object_id', '40000000-0000-4000-8000-000000000001',
      'remote_revision', NULL, 'byte_size', 512,
      'detail', jsonb_build_object('managed_destination', true)
    )), ARRAY['filesystem:selected-root'], 'sync-plan-idempotency-01', 'request-sync-plan'
  );
  v_sync := public.newsroom_sync_run(
    'owner-subject', 'owner-client', (v_plan->>'plan_id')::uuid, v_plan->>'plan_hash',
    true, 'sync-run-idempotency-001', 'request-sync-run'
  );
  PERFORM public.newsroom_sync_watch_set(
    'owner-subject', 'owner-client', (v_connector->>'connector_id')::uuid,
    true, 300, 'sync-watch-idempotency-1', 'request-sync-watch'
  );
  BEGIN
    PERFORM public.newsroom_sync_plan_create(
      'owner-subject', 'owner-client', (v_connector->>'connector_id')::uuid, 'push',
      jsonb_build_array(jsonb_build_object(
        'action', 'add', 'remote_id', '.obsidian/plugins/escape.md',
        'local_object_type', 'diagram', 'local_object_id', '40000000-0000-4000-8000-000000000001',
        'byte_size', 1, 'detail', jsonb_build_object('managed_destination', true)
      )), ARRAY['filesystem:selected-root'], 'sync-plan-path-escape-1', 'request-sync-escape'
    );
    RAISE EXCEPTION 'Obsidian hidden-directory escape was accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    PERFORM public.newsroom_sync_plan_create(
      'owner-subject', 'owner-client', (v_connector->>'connector_id')::uuid, 'push',
      jsonb_build_array(jsonb_build_object(
        'action', 'tombstone', 'remote_id', 'Poli-Track/server-case/old.md',
        'local_object_type', 'diagram', 'local_object_id', '40000000-0000-4000-8000-000000000001',
        'byte_size', 0, 'detail', jsonb_build_object('managed_destination', true)
      )), ARRAY['filesystem:selected-root'], 'sync-plan-delete-block-1', 'request-sync-delete'
    );
    RAISE EXCEPTION 'push propagated a deletion';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  PERFORM public.newsroom_connector_disconnect(
    'owner-subject', 'owner-client', (v_connector->>'connector_id')::uuid,
    'connector-disconnect-01', 'request-connector-disconnect'
  );

  v_member := public.newsroom_set_member(
    'owner-subject', 'owner-client', v_e2ee_id,
    '20000000-0000-4000-8000-000000000002', 'editor', 'active', NULL,
    'membership-e2ee-0001', 'request-member-e2ee'
  );
  IF v_member->>'access_state' <> 'pending_reencryption' THEN
    RAISE EXCEPTION 'E2EE membership did not require re-encryption';
  END IF;
  PERFORM public.newsroom_e2ee_member_activate(
    'owner-subject', 'owner-client', v_e2ee_id,
    '20000000-0000-4000-8000-000000000002',
    '21000000-0000-4000-8000-000000000002',
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    repeat('S', 80), 'request-e2ee-activate'
  );

  PERFORM public.newsroom_set_member(
    'owner-subject', 'owner-client', v_server_id,
    '20000000-0000-4000-8000-000000000002', 'reviewer', 'active', NULL,
    'membership-server-001', 'request-member-server'
  );
  PERFORM public.newsroom_set_member(
    'owner-subject', 'owner-client', v_server_id,
    '20000000-0000-4000-8000-000000000003', 'reviewer', 'active', NULL,
    'membership-server-002', 'request-member-server-2'
  );

  BEGIN
    PERFORM public.newsroom_evidence_upload_begin(
      'owner-subject', 'owner-client', v_e2ee_id, 'invalid-e2ee-upload-001',
      jsonb_build_object(
        'label', 'Leaked document', 'sensitivity', 'source_sensitive',
        'redistribution_policy', 'forbidden', 'retention_policy', 'legal-hold',
        'ciphertext_sha256', repeat('a', 64), 'plaintext_sha256', repeat('b', 64),
        'size_bytes', 50, 'media_type', 'application/octet-stream',
        'source_type', 'other', 'retrieved_at', '2026-08-03T08:00:00Z',
        'connector_name', 'local-companion', 'connector_version', '1.0.0',
        'wrapped_key_ref', 'vault:key/1'
      ), 'request-invalid-e2ee'
    );
    RAISE EXCEPTION 'E2EE upload disclosed a plaintext hash';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  v_e2ee_diagram := public.newsroom_diagram_create(
    'owner-subject', 'owner-client', v_e2ee_id, 'Encrypted evidence map',
    NULL, 'age-encrypted-scene', 'diagram-create-e2ee-001', 'request-diagram-create-e2ee'
  );
  BEGIN
    PERFORM public.newsroom_diagram_export(
      'owner-subject', 'owner-client', (v_e2ee_diagram->>'diagram_id')::uuid,
      'svg', 1, v_e2ee_diagram->>'scene_sha256',
      'diagram-export-e2ee-1', 'request-diagram-export-e2ee'
    );
    RAISE EXCEPTION 'E2EE diagram export was accepted by the server';
  EXCEPTION WHEN SQLSTATE '0A000' THEN NULL;
  END;

  v_key_preparation := public.newsroom_evidence_key_prepare_begin(
    'owner-subject', 'owner-client', v_server_id,
    'security-key-prepare-0001', 'request-security-key-prepare'
  );
  v_key_ready := public.newsroom_evidence_key_prepare_complete(
    'owner-subject', 'owner-client',
    (v_key_preparation->>'allocation_id')::uuid,
    (v_key_preparation->>'encryption_context')::uuid,
    'vault:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    'request-security-key-ready'
  );
  v_metadata := jsonb_build_object(
    'label', 'Official appointment record', 'sensitivity', 'public',
    'redistribution_policy', 'allowed', 'retention_policy', 'permanent-public-record',
    'ciphertext_sha256', repeat('c', 64), 'plaintext_sha256', repeat('d', 64),
    'size_bytes', 128, 'media_type', 'application/pdf',
    'source_type', 'official_registry',
    'source_uri', 'https://registry.example.test/office/1',
    'source_record_id', 'OFFICE-1', 'retrieved_at', '2026-08-03T08:00:00Z',
    'connector_name', 'registry-test', 'connector_version', '1.0.0',
    'locators', jsonb_build_array(jsonb_build_object('page', 1)),
    'wrapped_key_ref', v_key_ready->>'wrapped_key_ref',
    'derivation', jsonb_build_object(
      'key_allocation_id', v_key_preparation->>'allocation_id',
      'envelope_format', v_key_preparation->>'envelope_format',
      'envelope_context', v_key_preparation->>'encryption_context'
    )
  );
  v_upload := public.newsroom_evidence_upload_begin(
    'owner-subject', 'owner-client', v_server_id, 'evidence-upload-begin-01',
    v_metadata, 'request-evidence-begin'
  );
  v_commit := public.newsroom_evidence_upload_commit(
    'owner-subject', 'owner-client', (v_upload->>'upload_id')::uuid,
    v_upload->>'upload_token', v_metadata, 'evidence-upload-commit-1',
    'request-evidence-commit'
  );
  PERFORM public.newsroom_record_evidence_check(
    (v_commit->>'evidence_version_id')::uuid, 'ciphertext_sha256', true,
    'server_worker', 'test-worker-v1', NULL, NULL, repeat('1', 64), '{}'::jsonb
  );
  PERFORM public.newsroom_record_evidence_check(
    (v_commit->>'evidence_version_id')::uuid, 'plaintext_sha256', true,
    'server_worker', 'test-worker-v1', NULL, NULL, repeat('2', 64), '{}'::jsonb
  );
  PERFORM public.newsroom_record_evidence_check(
    (v_commit->>'evidence_version_id')::uuid, 'malware_scan', true,
    'server_worker', 'test-worker-v1', NULL, NULL, repeat('3', 64), '{}'::jsonb
  );
  PERFORM public.newsroom_record_evidence_check(
    (v_commit->>'evidence_version_id')::uuid, 'mime_validation', true,
    'server_worker', 'test-worker-v1', NULL, NULL, repeat('4', 64), '{}'::jsonb
  );
  PERFORM public.newsroom_record_evidence_check(
    (v_commit->>'evidence_version_id')::uuid, 'locator_validation', true,
    'server_worker', 'test-worker-v1', NULL, NULL,
    encode(extensions.digest(convert_to(
      jsonb_build_object('page', 1, 'heading', 'Appointments')::text, 'UTF8'
    ), 'sha256'), 'hex'),
    jsonb_build_object('locator_sha256', encode(extensions.digest(convert_to(
      jsonb_build_object('page', 1, 'heading', 'Appointments')::text, 'UTF8'
    ), 'sha256'), 'hex'))
  );

  v_diagram := public.newsroom_diagram_create(
    'owner-subject', 'owner-client', v_server_id, 'Evidence map',
    jsonb_build_object('type', 'excalidraw', 'version', 2, 'elements', jsonb_build_array()),
    NULL, 'diagram-create-000001', 'request-diagram-create'
  );
  BEGIN
    PERFORM public.newsroom_diagram_create(
      'owner-subject', 'owner-client', v_server_id, 'Unbound initial image',
      jsonb_build_object(
        'type', 'excalidraw', 'version', 2, 'source', 'poli-track-newsroom',
        'elements', jsonb_build_array(jsonb_build_object(
          'id', 'unbound-initial-image', 'type', 'image',
          'link', 'poli-track://evidence/' || (v_commit->>'evidence_version_id'),
          'fileId', substr(encode(extensions.digest(
            convert_to('poli-track-evidence-image-v1', 'UTF8') || decode('00', 'hex') ||
            convert_to(lower(v_commit->>'evidence_version_id'), 'UTF8'),
            'sha256'
          ), 'hex'), 1, 40)
        )),
        'appState', '{}'::jsonb, 'files', '{}'::jsonb
      ), NULL, 'diagram-create-unbound-01', 'request-diagram-create-unbound'
    );
    RAISE EXCEPTION 'diagram creation bypassed immutable reference authorization';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.newsroom_diagram_create(
      'owner-subject', 'owner-client', v_e2ee_id, 'Unsafe dual scene',
      jsonb_build_object('type', 'excalidraw', 'version', 2, 'elements', jsonb_build_array()),
      'age-encrypted-scene', 'diagram-create-dual-001', 'request-diagram-create-dual'
    );
    RAISE EXCEPTION 'E2EE diagram accepted simultaneous plaintext and ciphertext';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  v_save := public.newsroom_diagram_save(
    'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid, 1,
    jsonb_build_object('type', 'excalidraw', 'version', 2,
      'elements', jsonb_build_array(jsonb_build_object(
        'id', 'shape-1', 'type', 'rectangle',
        'link', 'poli-track://evidence/' || (v_commit->>'evidence_version_id')
      ))),
    NULL, jsonb_build_array(jsonb_build_object(
      'element_id', 'shape-1', 'target_type', 'evidence',
      'target_id', v_commit->>'evidence_version_id',
      'locator', jsonb_build_object('whole_artifact', true)
    )), 'diagram-save-0000001', 'request-diagram-save'
  );
  v_conflict := public.newsroom_diagram_save(
    'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid, 1,
    jsonb_build_object('type', 'excalidraw', 'version', 2,
      'elements', jsonb_build_array(jsonb_build_object('id', 'conflict-shape'))),
    NULL, '[]'::jsonb, 'diagram-save-conflict-1', 'request-diagram-conflict'
  );
  IF NOT (v_conflict->>'conflict_copy')::boolean THEN
    RAISE EXCEPTION 'stale diagram save was not preserved as a conflict copy';
  END IF;
  BEGIN
    PERFORM public.newsroom_diagram_save(
      'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid, 999,
      jsonb_build_object('type', 'excalidraw', 'version', 2,
        'elements', jsonb_build_array(jsonb_build_object('id', 'fake-base'))),
      NULL, '[]'::jsonb, 'diagram-save-fake-base', 'request-diagram-fake-base'
    );
    RAISE EXCEPTION 'diagram conflict accepted a nonexistent base version';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  v_conflict_loaded := public.newsroom_diagram_get_version(
    'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid,
    (v_conflict->>'version')::bigint
  );
  IF NOT (v_conflict_loaded->'scene'->>'is_conflict_copy')::boolean
     OR v_conflict_loaded->'scene'->'scene_json'->'elements'->0->>'id' <> 'conflict-shape' THEN
    RAISE EXCEPTION 'exact immutable conflict scene could not be inspected';
  END IF;
  v_export := public.newsroom_diagram_export(
    'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid,
    'svg', 2, v_save->>'scene_sha256',
    'diagram-export-saved-1', 'request-diagram-export'
  );
  v_export_replay := public.newsroom_diagram_export(
    'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid,
    'svg', 2, v_save->>'scene_sha256',
    'diagram-export-saved-1', 'request-diagram-export-replay'
  );
  IF v_export_replay->>'job_id' <> v_export->>'job_id'
     OR NOT (v_export_replay->>'idempotent_replay')::boolean THEN
    RAISE EXCEPTION 'diagram export authorization replay changed the job';
  END IF;
  BEGIN
    PERFORM public.newsroom_diagram_export(
      'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid,
      'png', 2, v_save->>'scene_sha256',
      'diagram-export-saved-1', 'request-diagram-export-substitution'
    );
    RAISE EXCEPTION 'diagram export idempotency key accepted substituted content';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
  v_export_complete := public.newsroom_diagram_export_complete(
    'owner-subject', 'owner-client', (v_export->>'job_id')::uuid,
    repeat('e', 64), 512, 'diagram-export-complete-1', 'request-diagram-export-complete'
  );
  PERFORM public.newsroom_diagram_export_complete(
    'owner-subject', 'owner-client', (v_export->>'job_id')::uuid,
    repeat('e', 64), 512, 'diagram-export-complete-1', 'request-diagram-export-complete-replay'
  );
  BEGIN
    PERFORM public.newsroom_diagram_export_complete(
      'owner-subject', 'owner-client', (v_export->>'job_id')::uuid,
      repeat('f', 64), 512, 'diagram-export-complete-1', 'request-diagram-export-complete-substitution'
    );
    RAISE EXCEPTION 'diagram export completion key accepted substituted bytes';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  INSERT INTO public.publication_source_hosts (
    source_type, hostname, reviewed_by, reviewed_at, policy_version
  ) VALUES ('official_registry', 'registry.example.test', 'Test Owner', now(), 'publication-v1')
  ON CONFLICT (source_type, hostname) DO UPDATE SET
    enabled = true, reviewed_by = excluded.reviewed_by,
    reviewed_at = excluded.reviewed_at, policy_version = excluded.policy_version;
  v_changeset := public.newsroom_changeset_create(
    'owner-subject', 'owner-client', v_server_id, 'Publish appointment',
    'Publish a low-risk assertion exactly as recorded in an official registry.',
    jsonb_build_array(jsonb_build_object(
      'operation', 'create',
      'subject_entity_id', '30000000-0000-4000-8000-000000000001',
      'predicate', 'held_office',
      'object_entity_id', '30000000-0000-4000-8000-000000000002',
      'assertion_kind', 'observation',
      'evidence_version_id', v_commit->>'evidence_version_id',
      'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
      'public_rendering', 'The official registry records Public Official as holding Public Office.'
    )), 'changeset-create-0001', 'request-changeset-create'
  );
  v_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_changeset->>'changeset_id')::uuid,
    'preview-idempotency-0001', 'request-changeset-preview'
  );
  IF (v_preview->>'requires_review')::boolean THEN
    RAISE EXCEPTION 'eligible official-source assertion unexpectedly required review: %', v_preview;
  END IF;
  v_publish := public.newsroom_changeset_publish(
    'owner-subject', 'owner-client', (v_changeset->>'changeset_id')::uuid,
    v_preview->>'preview_sha256', (v_preview->>'canonical_version')::bigint,
    'changeset-publish-001', 'request-changeset-publish'
  );
  IF v_publish->>'publisher_name' <> 'Alice Reporter' THEN
    RAISE EXCEPTION 'named publisher snapshot was not captured';
  END IF;
  v_assertion_id := (v_publish->'assertion_ids'->>0)::uuid;

  v_duplicate_target := public.newsroom_changeset_create(
    'owner-subject', 'owner-client', v_server_id, 'Duplicate correction target',
    'Prove that a later item failure rolls the entire canonical publication back.',
    jsonb_build_array(
      jsonb_build_object(
        'operation', 'correct',
        'subject_entity_id', '30000000-0000-4000-8000-000000000001',
        'predicate', 'held_office',
        'object_entity_id', '30000000-0000-4000-8000-000000000002',
        'assertion_kind', 'observation',
        'evidence_version_id', v_commit->>'evidence_version_id',
        'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
        'public_rendering', 'The first correction item targets the exact active official assertion.',
        'supersedes_assertion_id', v_assertion_id
      ),
      jsonb_build_object(
        'operation', 'correct',
        'subject_entity_id', '30000000-0000-4000-8000-000000000001',
        'predicate', 'held_office',
        'object_entity_id', '30000000-0000-4000-8000-000000000002',
        'assertion_kind', 'observation',
        'evidence_version_id', v_commit->>'evidence_version_id',
        'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
        'public_rendering', 'The second correction item deliberately repeats the same active target.',
        'supersedes_assertion_id', v_assertion_id
      )
    ), 'changeset-duplicate-target-1', 'request-duplicate-target-create'
  );
  v_duplicate_target_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_duplicate_target->>'changeset_id')::uuid,
    'preview-duplicate-target-1', 'request-duplicate-target-preview'
  );
  PERFORM public.newsroom_review_record(
    'reviewer-subject', 'reviewer-client', (v_duplicate_target->>'changeset_id')::uuid,
    'approve', 'Approved only to exercise the all-or-nothing publication transaction.',
    'review-duplicate-target-01', 'request-duplicate-target-review'
  );
  BEGIN
    PERFORM public.newsroom_changeset_publish(
      'owner-subject', 'owner-client', (v_duplicate_target->>'changeset_id')::uuid,
      v_duplicate_target_preview->>'preview_sha256',
      (v_duplicate_target_preview->>'canonical_version')::bigint,
      'publish-duplicate-target-1', 'request-duplicate-target-publish'
    );
    RAISE EXCEPTION 'a duplicate target changeset unexpectedly published';
  EXCEPTION WHEN SQLSTATE '40001' THEN NULL;
  END;
  IF (SELECT state FROM public.published_assertion_versions WHERE id = v_assertion_id) <> 'published'
     OR NOT (SELECT active FROM public.public_assertion_projections WHERE assertion_id = v_assertion_id)
     OR (SELECT canonical_version FROM public.publication_canonical_state WHERE singleton) <> 1 THEN
    RAISE EXCEPTION 'failed multi-item publication left a partial canonical mutation';
  END IF;

  BEGIN
    PERFORM public.newsroom_changeset_create(
      'owner-subject', 'owner-client', v_server_id, 'Substituted retraction target',
      'Attempt to retract one assertion while declaring a different subject.',
      jsonb_build_array(jsonb_build_object(
        'operation', 'retract',
        'subject_entity_id', '30000000-0000-4000-8000-000000000003',
        'predicate', 'held_office',
        'object_entity_id', '30000000-0000-4000-8000-000000000002',
        'assertion_kind', 'observation',
        'evidence_version_id', v_commit->>'evidence_version_id',
        'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
        'public_rendering', 'This mismatched item must not authorize a retraction.',
        'supersedes_assertion_id', v_assertion_id
      )), 'changeset-target-substitution-1', 'request-target-substitution'
    );
    RAISE EXCEPTION 'a mismatched correction target was accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  v_e2ee_metadata := jsonb_build_object(
    'label', 'Cross-case correction evidence', 'sensitivity', 'public',
    'redistribution_policy', 'allowed', 'retention_policy', 'test-only',
    'ciphertext_sha256', repeat('e', 64), 'size_bytes', 64,
    'media_type', 'application/octet-stream', 'source_type', 'official_registry',
    'source_uri', 'https://registry.example.test/office/2',
    'source_record_id', 'OFFICE-2', 'retrieved_at', '2026-08-03T09:00:00Z',
    'connector_name', 'local-companion', 'connector_version', '1.0.0',
    'encrypted_provenance', repeat('P', 80)
  );
  v_e2ee_upload := public.newsroom_evidence_upload_begin(
    'owner-subject', 'owner-client', v_e2ee_id, 'cross-case-upload-begin-01',
    v_e2ee_metadata, 'request-cross-case-upload'
  );
  v_e2ee_commit := public.newsroom_evidence_upload_commit(
    'owner-subject', 'owner-client', (v_e2ee_upload->>'upload_id')::uuid,
    v_e2ee_upload->>'upload_token', v_e2ee_metadata,
    'cross-case-upload-commit-1', 'request-cross-case-commit'
  );
  BEGIN
    PERFORM public.newsroom_diagram_save(
      'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid, 2,
      jsonb_build_object('type', 'excalidraw', 'version', 2,
        'elements', jsonb_build_array(jsonb_build_object(
          'id', 'cross-case-link', 'type', 'rectangle',
          'link', 'poli-track://evidence/' || (v_e2ee_commit->>'evidence_version_id')
        ))), NULL, jsonb_build_array(jsonb_build_object(
          'element_id', 'cross-case-link', 'target_type', 'evidence',
          'target_id', v_e2ee_commit->>'evidence_version_id',
          'locator', jsonb_build_object('whole_artifact', true)
        )), 'diagram-save-cross-case', 'request-diagram-cross-case'
    );
    RAISE EXCEPTION 'diagram linked evidence from another investigation';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    PERFORM public.newsroom_diagram_save(
      'owner-subject', 'owner-client', (v_diagram->>'diagram_id')::uuid, 2,
      jsonb_build_object('type', 'excalidraw', 'version', 2,
        'elements', jsonb_build_array(jsonb_build_object(
          'id', 'omitted-link', 'type', 'rectangle',
          'link', 'poli-track://entity/30000000-0000-4000-8000-000000000001'
        ))), NULL, '[]'::jsonb,
      'diagram-save-omitted-link', 'request-diagram-omitted-link'
    );
    RAISE EXCEPTION 'diagram internal link omitted its immutable reference';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  PERFORM public.newsroom_set_member(
    'owner-subject', 'owner-client', v_e2ee_id,
    '20000000-0000-4000-8000-000000000002', 'reviewer', 'active', NULL,
    'membership-e2ee-reviewer-1', 'request-e2ee-reviewer'
  );
  PERFORM public.newsroom_e2ee_envelope_add(
    'owner-subject', 'owner-client',
    (v_e2ee_commit->>'evidence_version_id')::uuid,
    '21000000-0000-4000-8000-000000000002', repeat('E', 80),
    'request-e2ee-reviewer-envelope'
  );
  PERFORM public.newsroom_e2ee_member_activate(
    'owner-subject', 'owner-client', v_e2ee_id,
    '20000000-0000-4000-8000-000000000002',
    '21000000-0000-4000-8000-000000000002',
    encode(extensions.digest(convert_to(
      (v_e2ee_commit->>'evidence_version_id') || ':' || repeat('e', 64), 'UTF8'
    ), 'sha256'), 'hex'),
    repeat('T', 80), 'request-e2ee-reviewer-activate'
  );
  v_pending_evidence_changeset := public.newsroom_changeset_create(
    'owner-subject', 'owner-client', v_e2ee_id, 'Pending evidence publication',
    'Confirm that human approval cannot replace completion of evidence verification.',
    jsonb_build_array(jsonb_build_object(
      'operation', 'create',
      'subject_entity_id', '30000000-0000-4000-8000-000000000001',
      'predicate', 'held_office',
      'object_entity_id', '30000000-0000-4000-8000-000000000002',
      'assertion_kind', 'observation',
      'evidence_version_id', v_e2ee_commit->>'evidence_version_id',
      'evidence_locator', jsonb_build_object('encrypted_locator', repeat('L', 32)),
      'public_rendering', 'This pending encrypted evidence must not be publishable after review.'
    )), 'changeset-pending-evidence-1', 'request-pending-evidence-create'
  );
  v_pending_evidence_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_pending_evidence_changeset->>'changeset_id')::uuid,
    'preview-pending-evidence-1', 'request-pending-evidence-preview'
  );
  IF (v_pending_evidence_preview->'reasons')::text NOT LIKE '%evidence_not_verified%' THEN
    RAISE EXCEPTION 'pending evidence was absent from the publication preview';
  END IF;
  PERFORM public.newsroom_review_record(
    'reviewer-subject', 'reviewer-client',
    (v_pending_evidence_changeset->>'changeset_id')::uuid,
    'approve', 'Human review cannot substitute for the pending verification job.',
    'review-pending-evidence-1', 'request-pending-evidence-review'
  );
  BEGIN
    PERFORM public.newsroom_changeset_publish(
      'owner-subject', 'owner-client', (v_pending_evidence_changeset->>'changeset_id')::uuid,
      v_pending_evidence_preview->>'preview_sha256',
      (v_pending_evidence_preview->>'canonical_version')::bigint,
      'publish-pending-evidence-1', 'request-pending-evidence-publish'
    );
    RAISE EXCEPTION 'review approval published evidence that had not completed verification';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    PERFORM public.newsroom_changeset_create(
      'owner-subject', 'owner-client', v_e2ee_id, 'Cross-case retraction target',
      'Attempt to retract an assertion owned by another private investigation.',
      jsonb_build_array(jsonb_build_object(
        'operation', 'retract',
        'subject_entity_id', '30000000-0000-4000-8000-000000000001',
        'predicate', 'held_office',
        'object_entity_id', '30000000-0000-4000-8000-000000000002',
        'assertion_kind', 'observation',
        'evidence_version_id', v_e2ee_commit->>'evidence_version_id',
        'evidence_locator', jsonb_build_object('encrypted_locator', repeat('L', 32)),
        'public_rendering', 'This cross-case item must not authorize a retraction.',
        'supersedes_assertion_id', v_assertion_id
      )), 'changeset-cross-case-target-1', 'request-cross-case-target'
    );
    RAISE EXCEPTION 'a cross-investigation correction target was accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  v_loaded := public.newsroom_changeset_create(
    'owner-subject', 'owner-client', v_server_id, 'Unsafe loaded rendering',
    'Confirm that loaded allegations cannot use the low-risk direct publication path.',
    jsonb_build_array(jsonb_build_object(
      'operation', 'create',
      'subject_entity_id', '30000000-0000-4000-8000-000000000001',
      'predicate', 'held_office',
      'object_entity_id', '30000000-0000-4000-8000-000000000002',
      'assertion_kind', 'observation',
      'evidence_version_id', v_commit->>'evidence_version_id',
      'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
      'public_rendering', 'The corrupt Public Official secretly held Public Office.'
    )), 'changeset-loaded-0001', 'request-changeset-loaded'
  );
  v_loaded_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_loaded->>'changeset_id')::uuid,
    'preview-idempotency-0002', 'request-loaded-preview'
  );
  IF NOT (v_loaded_preview->>'requires_review')::boolean
     OR (v_loaded_preview->'reasons')::text NOT LIKE '%loaded_or_allegational_rendering%' THEN
    RAISE EXCEPTION 'loaded allegation was not review-gated: %', v_loaded_preview;
  END IF;
  v_review := public.newsroom_review_record(
    'reviewer-subject', 'reviewer-client', (v_loaded->>'changeset_id')::uuid,
    'approve', 'Reviewed against the exact evidence and policy preview.',
    'review-loaded-preview-01', 'request-loaded-review'
  );
  UPDATE public.publication_predicate_policies
  SET policy_version = 'publication-v1.1' WHERE predicate = 'held_office';
  v_loaded_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_loaded->>'changeset_id')::uuid,
    'preview-idempotency-0003', 'request-loaded-repreview'
  );
  BEGIN
    PERFORM public.newsroom_changeset_publish(
      'owner-subject', 'owner-client', (v_loaded->>'changeset_id')::uuid,
      v_loaded_preview->>'preview_sha256', (v_loaded_preview->>'canonical_version')::bigint,
      'stale-review-publish-01', 'request-stale-review-publish'
    );
    RAISE EXCEPTION 'an approval for a stale preview authorized publication';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  v_changes_requested := public.newsroom_changeset_create(
    'owner-subject', 'owner-client', v_server_id, 'Changes requested gate',
    'Confirm that an explicit requested change blocks the immutable preview.',
    jsonb_build_array(jsonb_build_object(
      'operation', 'create',
      'subject_entity_id', '30000000-0000-4000-8000-000000000001',
      'predicate', 'held_office',
      'object_entity_id', '30000000-0000-4000-8000-000000000002',
      'assertion_kind', 'observation',
      'evidence_version_id', v_commit->>'evidence_version_id',
      'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
      'public_rendering', 'The corrupt Public Official secretly held Public Office.'
    )), 'changeset-changes-requested-1', 'request-changes-requested-create'
  );
  v_changes_requested_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_changes_requested->>'changeset_id')::uuid,
    'preview-changes-requested-1', 'request-changes-requested-preview'
  );
  PERFORM public.newsroom_review_record(
    'reviewer-subject', 'reviewer-client', (v_changes_requested->>'changeset_id')::uuid,
    'approve', 'The first reviewer approved this exact preview.',
    'review-changes-approved-1', 'request-changes-approved'
  );
  PERFORM public.newsroom_review_record(
    'changes-reviewer-subject', 'changes-reviewer-client',
    (v_changes_requested->>'changeset_id')::uuid,
    'changes_requested', 'The second reviewer found a blocking correction requirement.',
    'review-changes-requested-1', 'request-changes-blocked'
  );
  BEGIN
    PERFORM public.newsroom_changeset_publish(
      'owner-subject', 'owner-client', (v_changes_requested->>'changeset_id')::uuid,
      v_changes_requested_preview->>'preview_sha256',
      (v_changes_requested_preview->>'canonical_version')::bigint,
      'publish-changes-requested-1', 'request-publish-changes-requested'
    );
    RAISE EXCEPTION 'a changes-requested preview was published';
  EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '42501' THEN NULL;
  END;

  v_correction := public.newsroom_changeset_create(
    'owner-subject', 'owner-client', v_server_id, 'Correct disputed assertion',
    'Correct the exact assertion only after a fresh dispute-aware review.',
    jsonb_build_array(jsonb_build_object(
      'operation', 'correct',
      'subject_entity_id', '30000000-0000-4000-8000-000000000001',
      'predicate', 'held_office',
      'object_entity_id', '30000000-0000-4000-8000-000000000002',
      'assertion_kind', 'observation',
      'evidence_version_id', v_commit->>'evidence_version_id',
      'evidence_locator', jsonb_build_object('page', 1, 'heading', 'Appointments'),
      'public_rendering', 'The corrected official record still identifies the same office.',
      'supersedes_assertion_id', v_assertion_id
    )), 'changeset-post-preview-dispute-1', 'request-correction-create'
  );
  v_correction_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_correction->>'changeset_id')::uuid,
    'preview-post-dispute-0001', 'request-correction-preview'
  );
  PERFORM public.newsroom_review_record(
    'reviewer-subject', 'reviewer-client', (v_correction->>'changeset_id')::uuid,
    'approve', 'Approved before a later blocking dispute arrived.',
    'review-correction-before-dispute-1', 'request-correction-review'
  );
  v_dispute := public.newsroom_dispute_create(
    'owner-subject', 'owner-client', v_assertion_id,
    'New contradictory evidence requires a new dispute-aware preview and review.',
    'https://registry.example.test/disputes/1',
    'dispute-after-preview-0001', 'request-dispute-after-preview'
  );
  BEGIN
    PERFORM public.newsroom_changeset_publish(
      'owner-subject', 'owner-client', (v_correction->>'changeset_id')::uuid,
      v_correction_preview->>'preview_sha256',
      (v_correction_preview->>'canonical_version')::bigint,
      'publish-after-dispute-0001', 'request-publish-after-dispute'
    );
    RAISE EXCEPTION 'a post-preview blocking dispute was ignored';
  EXCEPTION WHEN SQLSTATE '40001' OR SQLSTATE '42501' THEN NULL;
  END;
  v_correction_preview := public.newsroom_changeset_preview(
    'owner-subject', 'owner-client', (v_correction->>'changeset_id')::uuid,
    'preview-dispute-aware-0001', 'request-dispute-aware-preview'
  );
  IF (v_correction_preview->'reasons')::text NOT LIKE '%blocking_dispute%' THEN
    RAISE EXCEPTION 'the fresh correction preview did not expose the blocking dispute';
  END IF;
  PERFORM public.newsroom_review_record(
    'reviewer-subject', 'reviewer-client', (v_correction->>'changeset_id')::uuid,
    'approve', 'Fresh approval explicitly considered the now-visible blocking dispute.',
    'review-dispute-aware-0001', 'request-dispute-aware-review'
  );
  v_publish := public.newsroom_changeset_publish(
    'owner-subject', 'owner-client', (v_correction->>'changeset_id')::uuid,
    v_correction_preview->>'preview_sha256',
    (v_correction_preview->>'canonical_version')::bigint,
    'publish-dispute-aware-0001', 'request-dispute-aware-publish'
  );
  IF v_publish->>'status' <> 'published' THEN
    RAISE EXCEPTION 'a freshly previewed and approved dispute-aware correction did not publish';
  END IF;
END;
$$;

SELECT extensions.pass('correction targets are bound to the declared subject and predicate');
SELECT extensions.pass('correction targets cannot cross investigation boundaries');
SELECT extensions.pass('changes-requested review decisions block publication');
SELECT extensions.pass('post-preview blocking disputes invalidate publication');
SELECT extensions.pass('fresh dispute-aware preview and independent review can publish a correction');
SELECT extensions.pass('multi-item publication failures roll back canonical changes atomically');
SELECT extensions.pass('human review cannot publish evidence that has not completed verification');
SELECT extensions.pass('diagram references cannot cross investigation boundaries');
SELECT extensions.pass('every internal scene link requires an exact immutable reference');
SELECT extensions.pass('diagram creation cannot bypass immutable reference authorization');
SELECT extensions.ok(
  public.newsroom_diagram_scene_image_bindings_valid(jsonb_build_object(
    'elements', jsonb_build_array(jsonb_build_object(
      'id', 'bound-image', 'type', 'image',
      'link', 'poli-track://evidence/11111111-1111-4111-8111-111111111111',
      'fileId', substr(encode(extensions.digest(
        convert_to('poli-track-evidence-image-v1', 'UTF8') || decode('00', 'hex') ||
        convert_to('11111111-1111-4111-8111-111111111111', 'UTF8'),
        'sha256'
      ), 'hex'), 1, 40)
    ))
  )),
  'a persisted image accepts only its deterministic evidence-version file binding'
);
SELECT extensions.ok(
  NOT public.newsroom_diagram_scene_image_bindings_valid(jsonb_build_object(
    'elements', jsonb_build_array(jsonb_build_object(
      'id', 'forged-image', 'type', 'image',
      'link', 'poli-track://evidence/11111111-1111-4111-8111-111111111111',
      'fileId', repeat('f', 40)
    ))
  )),
  'a forged evidence image file binding is rejected before persistence'
);
SELECT extensions.throws_ok(
  $$
    INSERT INTO public.investigation_diagram_versions (
      diagram_id, version, scene_json, scene_sha256, created_by_editor_id
    ) VALUES (
      (SELECT id FROM public.investigation_diagrams WHERE title = 'Evidence map'),
      999999,
      jsonb_build_object(
        'type', 'excalidraw', 'version', 2,
        'elements', jsonb_build_array(jsonb_build_object(
          'id', 'forged-direct-image', 'type', 'image',
          'link', 'poli-track://evidence/11111111-1111-4111-8111-111111111111',
          'fileId', repeat('f', 40)
        )),
        'appState', '{}'::jsonb, 'files', '{}'::jsonb
      ),
      repeat('0', 64),
      '20000000-0000-4000-8000-000000000001'
    )
  $$,
  '23514', NULL,
  'the table constraint rejects a forged evidence image binding on direct persistence'
);

DO $$
BEGIN
  BEGIN
    PERFORM public.newsroom_changeset_list(
      'changes-reviewer-subject', 'changes-reviewer-client',
      (SELECT id FROM public.investigations WHERE slug = 'e2ee-case'), 50
    );
    RAISE EXCEPTION 'cross-investigation changeset listing was accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
END;
$$;
SELECT extensions.pass('changeset reads enforce investigation membership');

SELECT extensions.is(
  jsonb_array_length(public.newsroom_changeset_list(
    'owner-subject', 'owner-client',
    (SELECT id FROM public.investigations WHERE slug = 'server-case'), 50
  )->'items'),
  5, 'authorized editors can resume every case changeset from a bounded list'
);
SELECT extensions.is(
  jsonb_array_length(public.newsroom_changeset_get(
    'reviewer-subject', 'reviewer-client',
    (SELECT id FROM public.publication_changesets WHERE title = 'Unsafe loaded rendering')
  )->'items'),
  1, 'reviewers can inspect every exact proposed item before deciding'
);
SELECT extensions.is(
  public.newsroom_changeset_get(
    'reviewer-subject', 'reviewer-client',
    (SELECT id FROM public.publication_changesets WHERE title = 'Unsafe loaded rendering')
  )->'items'->0->>'evidence_source_type',
  'official_registry', 'changeset inspection includes the evidence source and verification context'
);
SELECT extensions.is(
  (public.newsroom_changeset_get(
    'owner-subject', 'owner-client',
    (SELECT id FROM public.publication_changesets WHERE title = 'Unsafe loaded rendering')
  )->>'can_review')::boolean,
  false, 'a changeset author is explicitly marked ineligible to review their own preview'
);
SELECT extensions.is(
  (public.newsroom_changeset_get(
    'reviewer-subject', 'reviewer-client',
    (SELECT id FROM public.publication_changesets WHERE title = 'Unsafe loaded rendering')
  )->>'can_review')::boolean,
  true, 'a different named reviewer is explicitly eligible to review the preview'
);
SELECT extensions.is(
  public.newsroom_changeset_get(
    'reviewer-subject', 'reviewer-client',
    (SELECT id FROM public.publication_changesets WHERE title = 'Pending evidence publication')
  )->>'review_ineligible_reason',
  'already_reviewed', 'a reviewer cannot submit a second decision for the same preview hash'
);
SELECT extensions.ok(
  NOT has_function_privilege(
    'authenticated', 'public.newsroom_changeset_get(text,text,uuid)', 'EXECUTE'
  ), 'authenticated clients cannot bypass the newsroom adapter for changeset reads'
);
SELECT extensions.ok(
  has_function_privilege(
    'service_role', 'public.newsroom_changeset_get(text,text,uuid)', 'EXECUTE'
  ), 'the newsroom adapter can execute the guarded changeset detail function'
);

SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.investigations
   WHERE slug IN ('server-case', 'e2ee-case')), 2::bigint,
  'two private investigations were created'
);
SELECT extensions.is(
  (SELECT access_state FROM public.investigation_memberships
   WHERE investigation_id = (SELECT id FROM public.investigations WHERE slug = 'e2ee-case')
     AND editor_profile_id = '20000000-0000-4000-8000-000000000002'),
  'active', 'E2EE member activates only after a signed evidence-set receipt'
);
SELECT extensions.is(
  (SELECT current_version FROM public.investigation_diagrams WHERE title = 'Evidence map'),
  2::bigint, 'stale diagram save did not replace the accepted current version'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.investigation_diagram_versions
   WHERE diagram_id = (SELECT id FROM public.investigation_diagrams WHERE title = 'Evidence map')
     AND is_conflict_copy),
  1::bigint, 'one immutable diagram conflict copy was retained'
);
SELECT extensions.ok(
  (SELECT parent_version_id IS NOT NULL FROM public.investigation_diagram_versions
   WHERE diagram_id = (SELECT id FROM public.investigation_diagrams WHERE title = 'Evidence map')
     AND version = 2),
  'accepted diagram versions retain immutable parent lineage'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.diagram_evidence_links l
   JOIN public.investigation_diagram_versions v ON v.id = l.diagram_version_id
   WHERE v.diagram_id = (SELECT id FROM public.investigation_diagrams WHERE title = 'Evidence map')
     AND v.version = 2 AND l.element_id = 'shape-1'
     AND l.target_type = 'evidence'),
  1::bigint, 'accepted diagram versions persist their exact evidence link projection'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.newsroom_jobs
   WHERE job_type = 'diagram_export'
     AND input->>'diagram_id' = (SELECT id::text FROM public.investigation_diagrams WHERE title = 'Evidence map')),
  1::bigint, 'diagram export replay and substitution created exactly one job'
);
SELECT extensions.is(
  (SELECT state FROM public.newsroom_jobs
   WHERE job_type = 'diagram_export'
     AND input->>'diagram_id' = (SELECT id::text FROM public.investigation_diagrams WHERE title = 'Evidence map')),
  'completed', 'trusted browser export completion reaches a terminal job state'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.newsroom_outbox_events
   WHERE event_type = 'diagram.export_authorized'
     AND payload->>'diagram_id' = (SELECT id::text FROM public.investigation_diagrams WHERE title = 'Evidence map')),
  1::bigint, 'diagram export authorization replay emits no duplicate outbox event'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.newsroom_outbox_events
   WHERE event_type = 'diagram.export_completed'
     AND payload->>'diagram_id' = (SELECT id::text FROM public.investigation_diagrams WHERE title = 'Evidence map')),
  1::bigint, 'diagram export completion replay emits no duplicate outbox event'
);
SELECT extensions.ok(
  NOT has_function_privilege(
    'service_role', 'public.newsroom_diagram_export(text,text,uuid,text,text,text)', 'EXECUTE'
  ), 'the unbound legacy diagram export entry point is revoked'
);
SELECT extensions.ok(
  NOT has_function_privilege(
    'authenticated', 'public.newsroom_diagram_get_version(text,text,uuid,bigint)', 'EXECUTE'
  ), 'authenticated users cannot bypass the adapter for conflict scene versions'
);
SELECT extensions.ok(
  has_function_privilege(
    'service_role', 'public.newsroom_diagram_export(text,text,uuid,text,bigint,text,text,text)', 'EXECUTE'
  ), 'the adapter can authorize exact-version diagram exports'
);
SELECT extensions.ok(
  NOT has_function_privilege(
    'authenticated', 'public.newsroom_diagram_export_complete(text,text,uuid,text,bigint,text,text)', 'EXECUTE'
  ), 'authenticated users cannot forge diagram derivative completion directly'
);
SELECT extensions.is(
  jsonb_array_length(public.newsroom_diagram_list(
    'owner-subject', 'owner-client',
    (SELECT id FROM public.investigations WHERE slug = 'server-case'), 100
  )->'items'),
  1, 'diagram list returns only member-authorized investigation diagrams'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.public_assertion_projections
   WHERE subject_entity_id = '30000000-0000-4000-8000-000000000001' AND active),
  1::bigint, 'one reviewed publication projection is publicly available'
);
SELECT extensions.is(
  (SELECT publisher_name FROM public.public_assertion_projections
   WHERE subject_entity_id = '30000000-0000-4000-8000-000000000001' AND active),
  'Alice Reporter', 'public projection contains verified named attribution'
);
SELECT extensions.is(
  (SELECT canonical_version FROM public.publication_canonical_state WHERE singleton),
  (SELECT canonical_version + 2 FROM newsroom_security_baseline),
  'direct publication and reviewed correction advanced canonical versions atomically'
);
SELECT extensions.ok(
  NOT has_table_privilege('authenticated', 'public.investigations', 'SELECT'),
  'authenticated users cannot directly read investigations'
);
SELECT extensions.ok(
  NOT has_table_privilege('authenticated', 'public.investigation_evidence_versions', 'SELECT'),
  'authenticated users cannot directly read evidence metadata'
);
SELECT extensions.ok(
  NOT has_table_privilege('authenticated', 'public.publication_changesets', 'SELECT'),
  'authenticated users cannot directly read publication review state'
);
SELECT extensions.ok(
  has_table_privilege('anon', 'public.public_assertion_projections', 'SELECT'),
  'anonymous users can read the narrow public projection'
);
SELECT extensions.ok(
  (public.newsroom_verify_audit_chain(
    (SELECT id FROM public.investigations WHERE slug = 'server-case')
  )->>'valid')::boolean,
  'audit verifier recomputes an unbroken per-investigation hash chain'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.investigation_evidence_versions v
   JOIN public.investigation_evidence e ON e.id = v.evidence_id
   WHERE e.investigation_id = (SELECT id FROM public.investigations WHERE slug = 'e2ee-case')
     AND v.encryption_mode = 'end_to_end' AND v.plaintext_sha256 IS NOT NULL),
  0::bigint, 'server stores no E2EE plaintext fingerprints'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.public_assertion_projections
   WHERE subject_entity_id = '30000000-0000-4000-8000-000000000001'
     AND evidence_redistribution = 'forbidden'),
  0::bigint, 'direct public projection contains no forbidden evidence'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.newsroom_outbox_events
   WHERE event_type = 'changeset.published'
     AND aggregate_id IN (
       SELECT id FROM public.publication_changesets
       WHERE investigation_id = (SELECT id FROM public.investigations WHERE slug = 'server-case')
     )),
  2::bigint, 'each publication emitted exactly one transactional outbox event'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.publication_reviews r
   JOIN public.publication_changesets c ON c.id = r.changeset_id
   WHERE c.investigation_id IN (
     SELECT id FROM public.investigations WHERE slug IN ('server-case', 'e2ee-case')
   )),
  7::bigint, 'all reviews are immutable and bound to their exact preview decisions'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.newsroom_jobs
   WHERE job_type = 'evidence_verify'
     AND investigation_id IN (
       SELECT id FROM public.investigations WHERE slug IN ('server-case', 'e2ee-case')
     )),
  2::bigint, 'server and E2EE evidence commits scheduled mode-bound verification'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.evidence_verification_results r
   JOIN public.investigation_evidence_versions v ON v.id = r.evidence_version_id
   JOIN public.investigation_evidence e ON e.id = v.evidence_id
   WHERE e.investigation_id IN (
     SELECT id FROM public.investigations WHERE slug IN ('server-case', 'e2ee-case')
   )),
  5::bigint, 'evidence verification retained required checks and locator attestation'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.e2ee_reencryption_receipts
   WHERE investigation_id IN (
     SELECT id FROM public.investigations WHERE slug IN ('server-case', 'e2ee-case')
   )),
  2::bigint, 'E2EE membership activations retained their signed re-encryption receipts'
);
SELECT extensions.is(
  (SELECT status FROM public.connector_accounts WHERE display_name = 'Reporting vault'),
  'revoked', 'connector disconnect revokes without deleting its history'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.sync_plans p
   JOIN public.connector_accounts c ON c.id = p.connector_account_id
   WHERE c.display_name = 'Reporting vault' AND p.consumed_at IS NOT NULL),
  1::bigint, 'exactly one confirmed immutable sync plan was consumed'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.newsroom_jobs
   WHERE job_type = 'connector_sync'
     AND investigation_id = (SELECT id FROM public.investigations WHERE slug = 'server-case')),
  1::bigint, 'confirmed sync produced one authorization-bound job'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.sync_plan_items i
   JOIN public.sync_plans p ON p.id = i.sync_plan_id
   JOIN public.connector_accounts c ON c.id = p.connector_account_id
   WHERE c.display_name = 'Reporting vault' AND i.action = 'tombstone'),
  0::bigint, 'push never persisted a deletion-propagation item'
);

DO $$
BEGIN
  BEGIN
    UPDATE public.public_assertion_projections SET active = false;
    RAISE EXCEPTION 'service context bypassed the publication transaction guard';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    UPDATE public.investigation_evidence_versions SET verification_state = 'rejected';
    RAISE EXCEPTION 'service context bypassed evidence verification results';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    UPDATE public.publication_changesets
    SET status = 'published'
    WHERE status = 'awaiting_review' AND title = 'Unsafe loaded rendering';
    RAISE EXCEPTION 'service context bypassed the changeset transition guard';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    INSERT INTO public.publication_reviews (
      changeset_id, reviewer_editor_id, decision, notes
    ) SELECT id, '20000000-0000-4000-8000-000000000002', 'approve',
             'This forged review must be rejected by the database guard.'
      FROM public.publication_changesets WHERE status = 'awaiting_review' LIMIT 1;
    RAISE EXCEPTION 'service context forged a publication review';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    UPDATE public.connector_accounts SET secret_reference = 'vault://forged/secret';
    RAISE EXCEPTION 'service context replaced protected connector credentials';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    INSERT INTO public.connector_accounts (
      investigation_id, connector_type, execution_mode, local_root_id,
      status, display_name, created_by_editor_id
    ) VALUES (
      (SELECT id FROM public.investigations WHERE slug = 'server-case'),
      'obsidian', 'local_companion', 'forgedRootHandle01', 'active', 'Forged',
      '20000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'service context inserted a connector outside the domain transaction';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
END;
$$;

SELECT * FROM extensions.finish();
ROLLBACK;
