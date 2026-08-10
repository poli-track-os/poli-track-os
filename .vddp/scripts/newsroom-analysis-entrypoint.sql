\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analysis_entry_worker') THEN
    CREATE ROLE analysis_entry_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
      PASSWORD 'disposable-analysis-entrypoint-only';
  END IF;
  GRANT newsroom_worker TO analysis_entry_worker;
END;
$$;

BEGIN;

INSERT INTO public.mcp_writer_principals (
  id, subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  '91000000-0000-4000-8000-000000000001', 'analysis-entry-subject', 'analysis-entry-client',
  'https://data.example.test/functions/v1/mcp', 'Disposable analysis entry editor',
  ARRAY['evidence:read', 'jobs:read'], ARRAY['company_officer_of'], 100
) ON CONFLICT DO NOTHING;
INSERT INTO public.editor_profiles (
  id, principal_id, public_name, public_name_verified_at, mfa_state
) VALUES (
  '92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000001',
  'Disposable Analysis Editor', now(), 'active'
) ON CONFLICT DO NOTHING;
INSERT INTO public.investigations (
  id, slug, title, summary, encryption_mode, owner_editor_id
) VALUES (
  '93000000-0000-4000-8000-000000000001', 'analysis-entry-case', 'Analysis Entry Case',
  'Compiled worker entry-point canary.', 'server_searchable', '92000000-0000-4000-8000-000000000001'
) ON CONFLICT DO NOTHING;
INSERT INTO public.investigation_memberships (
  investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
) VALUES (
  '93000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000001',
  'owner', 'active', '92000000-0000-4000-8000-000000000001'
) ON CONFLICT DO NOTHING;
INSERT INTO public.entities (id, kind, canonical_name, slug, summary) VALUES
  ('94000000-0000-4000-8000-000000000001', 'person', 'Entry Point Person', 'entry-point-person', 'Canary person.'),
  ('94000000-0000-4000-8000-000000000002', 'company', 'Entry Point Company AG', 'entry-point-company-ag', 'Canary company.')
ON CONFLICT DO NOTHING;
INSERT INTO public.entity_aliases (entity_id, scheme, value, source, trust_level) VALUES
  ('94000000-0000-4000-8000-000000000001', 'name', 'E. Person', 'canary-register', 4)
ON CONFLICT DO NOTHING;
INSERT INTO public.investigation_evidence (
  id, investigation_id, label, sensitivity, redistribution_policy,
  retention_policy, current_version, status, created_by_editor_id
) VALUES (
  '95000000-0000-4000-8000-000000000001', '93000000-0000-4000-8000-000000000001',
  'Entry point filing', 'restricted', 'metadata_only', 'retain-legal', 1, 'available',
  '92000000-0000-4000-8000-000000000001'
) ON CONFLICT DO NOTHING;
INSERT INTO public.investigation_evidence_versions (
  id, evidence_id, version, encryption_mode, blob_path, plaintext_sha256,
  ciphertext_sha256, size_bytes, media_type, source_uri, source_record_id,
  retrieved_at, observed_at, connector_name, connector_version, parser_version,
  locators, derivation, wrapped_key_ref, verification_state, created_by_editor_id,
  source_type
) VALUES (
  '96000000-0000-4000-8000-000000000001', '95000000-0000-4000-8000-000000000001', 1,
  'server_searchable', 'private/93000000-0000-4000-8000-000000000001/95000000-0000-4000-8000-000000000001/1',
  repeat('a',64), repeat('b',64), 100, 'text/plain', 'https://register.example/entry', 'ENTRY-42',
  '2026-04-02T00:00:00Z', '2026-04-01T00:00:00Z', 'entry-register', '1.0', 'plain-text-v1',
  '[{"page":4}]', '{"pipeline":"entry-canary"}', 'vault:v1:entry', 'verified',
  '92000000-0000-4000-8000-000000000001', 'official_filing'
) ON CONFLICT DO NOTHING;
INSERT INTO public.investigation_text_chunks (
  evidence_version_id, parser_version, chunk_index, content, locator
) VALUES (
  '96000000-0000-4000-8000-000000000001', 'plain-text-v1', 0,
  'The filing records Entry Point Person as an officer of Entry Point Company AG.',
  '{"page":4,"line_from":1,"line_to":1}'
) ON CONFLICT DO NOTHING;
SELECT set_config('newsroom.changeset_transition', 'allowed', true);
INSERT INTO public.publication_changesets (
  id, investigation_id, title, rationale, created_by_editor_id, status, content_sha256
) VALUES (
  '97000000-0000-4000-8000-000000000001', '93000000-0000-4000-8000-000000000001',
  'Entry point officer candidate', 'Official filing entry-point canary.',
  '92000000-0000-4000-8000-000000000001', 'draft', repeat('c',64)
) ON CONFLICT DO NOTHING;
INSERT INTO public.publication_change_items (
  id, changeset_id, ordinal, operation, subject_entity_id, predicate,
  object_entity_id, assertion_kind, valid_from, evidence_version_id,
  evidence_locator, public_rendering, item_sha256
) VALUES (
  '98000000-0000-4000-8000-000000000001', '97000000-0000-4000-8000-000000000001', 1, 'create',
  '94000000-0000-4000-8000-000000000001', 'company_officer_of',
  '94000000-0000-4000-8000-000000000002', 'extraction', '2026-01-01T00:00:00Z',
  '96000000-0000-4000-8000-000000000001', '{"page":4,"line_from":1,"line_to":1}',
  'The filing records Entry Point Person as an officer of Entry Point Company AG.', repeat('d',64)
) ON CONFLICT DO NOTHING;
SELECT set_config('newsroom.changeset_transition', '', true);

SELECT public.newsroom_analysis_job_create(
  'analysis-entry-subject', 'analysis-entry-client',
  '93000000-0000-4000-8000-000000000001', 'dossier_build',
  '{"entity_id":"94000000-0000-4000-8000-000000000001","limit":20}',
  'analysis-entry-dossier-critique2-final', 'analysis-entry-critique2-final-request'
);

COMMIT;
