import { randomBytes, randomUUID } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { createMfaUser, required, sql } from "./browser-fixture-auth.ts";

const apiUrl = required("POLI_SUPABASE_URL");
const anonKey = required("POLI_SUPABASE_ANON_KEY");
const serviceKey = required("POLI_SUPABASE_SERVICE_KEY");
const outputPath = required("POLI_FIXTURE_OUTPUT");
const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const auth = createClient(apiUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const owner = await createMfaUser(admin, auth, "publication-owner");
const reviewer = await createMfaUser(admin, auth, "publication-reviewer");
const principalOwner = randomUUID();
const principalReviewer = randomUUID();
const editorOwner = randomUUID();
const editorReviewer = randomUUID();
const subjectEntity = randomUUID();
const objectEntity = randomUUID();
const clientId = "local-newsroom-browser";

sql(`
  INSERT INTO public.mcp_writer_principals (
    id, subject, oauth_client_id, resource_audience, label, permissions,
    allowed_predicates, max_proposals_per_day
  ) VALUES
    ('${principalOwner}', '${owner.userId}', '${clientId}',
     'https://data.example.test/functions/v1/mcp', 'Publication browser owner',
     ARRAY['investigations:read','investigations:write','investigations:members',
       'changesets:write','changesets:publish','review:read','review:verify',
       'disputes:create','evidence:read','evidence:write'], ARRAY['held_office'], 100),
    ('${principalReviewer}', '${reviewer.userId}', '${clientId}',
     'https://data.example.test/functions/v1/mcp', 'Publication browser reviewer',
     ARRAY['investigations:read','review:read','review:verify','evidence:read'],
     ARRAY['held_office'], 100);
  INSERT INTO public.editor_profiles (
    id, principal_id, public_name, public_name_verified_at, mfa_state
  ) VALUES
    ('${editorOwner}', '${principalOwner}', 'Alex Publisher', now(), 'active'),
    ('${editorReviewer}', '${principalReviewer}', 'Riley Reviewer', now(), 'active');
  INSERT INTO public.entities (id, kind, canonical_name, slug) VALUES
    ('${subjectEntity}', 'person', 'Example Public Official', 'example-public-official-${subjectEntity.slice(0, 8)}'),
    ('${objectEntity}', 'gov_agency', 'Example Public Office', 'example-public-office-${objectEntity.slice(0, 8)}');
  INSERT INTO public.entity_aliases (entity_id, scheme, value, source, trust_level) VALUES
    ('${subjectEntity}', 'wikidata', 'Q${Date.now()}', 'browser-smoke', 4),
    ('${objectEntity}', 'official_register', 'OFFICE-${objectEntity.slice(0, 8)}', 'browser-smoke', 4);
  INSERT INTO public.publication_source_hosts (
    source_type, hostname, reviewed_by, reviewed_at, policy_version
  ) VALUES ('official_registry', 'registry.example.test', 'Smoke owner', now(), 'publication-v1')
  ON CONFLICT (source_type, hostname) DO UPDATE SET enabled = true, reviewed_at = now();
`);

const investigation = JSON.parse(sql(`SELECT public.newsroom_create_investigation(
  '${owner.userId}', '${clientId}', 'browser-case-${randomUUID()}',
  'Browser publication canary', 'browser-publication-${randomBytes(4).toString("hex")}',
  'A disposable AAL2 publication workflow used for visual and Edge verification.',
  'server_searchable', 'browser-fixture-create'
)`)) as { investigation_id: string };

sql(`SELECT public.newsroom_set_member(
  '${owner.userId}', '${clientId}', '${investigation.investigation_id}', '${editorReviewer}',
  'reviewer', 'active', NULL, 'browser-member-${randomUUID()}', 'browser-fixture-member'
)`);

const keyBegin = JSON.parse(sql(`SELECT public.newsroom_evidence_key_prepare_begin(
  '${owner.userId}', '${clientId}', '${investigation.investigation_id}',
  'browser-key-${randomUUID()}', 'browser-fixture-key-begin'
)`)) as { allocation_id: string; encryption_context: string; envelope_format: string };
const keyReady = JSON.parse(sql(`SELECT public.newsroom_evidence_key_prepare_complete(
  '${owner.userId}', '${clientId}', '${keyBegin.allocation_id}', '${keyBegin.encryption_context}',
  'vault:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'browser-fixture-key-complete'
)`)) as { wrapped_key_ref: string };
const locator = '{"page":4,"heading":"Appointments"}';
const metadata = `jsonb_build_object(
  'label', 'Verified appointment register', 'sensitivity', 'public',
  'redistribution_policy', 'metadata_only', 'retention_policy', 'browser-smoke-only',
  'ciphertext_sha256', repeat('c', 64), 'plaintext_sha256', repeat('d', 64),
  'size_bytes', 128, 'media_type', 'application/pdf', 'source_type', 'official_registry',
  'source_uri', 'https://registry.example.test/appointments/42',
  'source_record_id', 'APPOINTMENT-42', 'retrieved_at', '2026-08-03T20:00:00Z',
  'connector_name', 'browser-smoke', 'connector_version', '1.0.0',
  'locators', jsonb_build_array('${locator}'::jsonb), 'wrapped_key_ref', '${keyReady.wrapped_key_ref}',
  'derivation', jsonb_build_object('key_allocation_id', '${keyBegin.allocation_id}',
    'envelope_format', '${keyBegin.envelope_format}', 'envelope_context', '${keyBegin.encryption_context}')
)`;
const upload = JSON.parse(sql(`SELECT public.newsroom_evidence_upload_begin(
  '${owner.userId}', '${clientId}', '${investigation.investigation_id}',
  'browser-upload-${randomUUID()}', ${metadata}, 'browser-fixture-upload-begin'
)`)) as { upload_id: string; upload_token: string };
const committed = JSON.parse(sql(`SELECT public.newsroom_evidence_upload_commit(
  '${owner.userId}', '${clientId}', '${upload.upload_id}', '${upload.upload_token}', ${metadata},
  'browser-commit-${randomUUID()}', 'browser-fixture-upload-commit'
)`)) as { evidence_version_id: string };

for (const [index, check] of [
  "ciphertext_sha256", "plaintext_sha256", "malware_scan", "mime_validation",
].entries()) {
  sql(`SELECT public.newsroom_record_evidence_check(
    '${committed.evidence_version_id}', '${check}', true, 'server_worker', 'browser-worker-v1',
    NULL, NULL, repeat('${index + 1}', 64), '{}'::jsonb
  )`);
}
sql(`SELECT public.newsroom_record_evidence_check(
  '${committed.evidence_version_id}', 'locator_validation', true, 'server_worker', 'browser-worker-v1',
  NULL, NULL, encode(extensions.digest(convert_to('${locator}'::jsonb::text, 'UTF8'), 'sha256'), 'hex'),
  jsonb_build_object('locator_sha256', encode(extensions.digest(
    convert_to('${locator}'::jsonb::text, 'UTF8'), 'sha256'), 'hex'))
)`);

const changeset = JSON.parse(sql(`SELECT public.newsroom_changeset_create(
  '${owner.userId}', '${clientId}', '${investigation.investigation_id}',
  'Review official appointment',
  'Publish the exact appointment as represented in the cited official register.',
  jsonb_build_array(jsonb_build_object(
    'operation', 'create', 'subject_entity_id', '${subjectEntity}', 'predicate', 'held_office',
    'object_entity_id', '${objectEntity}', 'assertion_kind', 'extraction',
    'evidence_version_id', '${committed.evidence_version_id}',
    'evidence_locator', '${locator}'::jsonb,
    'public_rendering', 'The official register records Example Public Official as holding Example Public Office.'
  )), 'browser-changeset-${randomUUID()}', 'browser-fixture-changeset'
)`)) as { changeset_id: string };
const preview = JSON.parse(sql(`SELECT public.newsroom_changeset_preview(
  '${owner.userId}', '${clientId}', '${changeset.changeset_id}',
  'browser-preview-${randomUUID()}', 'browser-fixture-preview'
)`)) as { preview_sha256: string; canonical_version: number; requires_review: boolean };

await writeFile(outputPath, JSON.stringify({
  apiUrl,
  owner: { email: owner.email, password: owner.password, totpSecret: owner.totpSecret },
  reviewer: { email: reviewer.email, password: reviewer.password, totpSecret: reviewer.totpSecret },
  investigationId: investigation.investigation_id,
  changesetId: changeset.changeset_id,
  preview,
}, null, 2), { mode: 0o600 });
await chmod(outputPath, 0o600);
process.stdout.write(JSON.stringify({
  investigation_id: investigation.investigation_id,
  changeset_id: changeset.changeset_id,
  requires_review: preview.requires_review,
  fixture_path: outputPath,
}) + "\n");
