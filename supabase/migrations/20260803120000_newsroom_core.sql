-- Private investigative newsroom core.
--
-- This migration deliberately keeps newsroom state separate from public
-- canonical tables. All access is through SECURITY DEFINER domain functions
-- called by an authenticated Edge/MCP adapter. anon/authenticated have no
-- direct table privileges and FORCE RLS prevents accidental owner bypass.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

ALTER TABLE public.mcp_writer_principals
  DROP CONSTRAINT IF EXISTS mcp_writer_principals_permissions_check;

ALTER TABLE public.mcp_writer_principals
  ADD CONSTRAINT mcp_writer_principals_permissions_check CHECK (permissions <@ ARRAY[
    'data:read', 'evidence:submit', 'relationships:propose',
    'disputes:create', 'review:read', 'review:verify',
    'investigations:read', 'investigations:write', 'investigations:members',
    'connectors:read', 'connectors:write',
    'evidence:read', 'evidence:write',
    'diagrams:read', 'diagrams:write',
    'changesets:write', 'changesets:publish',
    'jobs:read', 'jobs:cancel'
  ]::text[]);

CREATE TABLE public.editor_profiles (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id             uuid NOT NULL UNIQUE
                           REFERENCES public.mcp_writer_principals(id) ON DELETE RESTRICT,
  public_name              text NOT NULL CHECK (length(public_name) BETWEEN 2 AND 160),
  public_name_verified_at  timestamptz,
  private_owner_metadata   jsonb NOT NULL DEFAULT '{}'::jsonb,
  mfa_state                text NOT NULL DEFAULT 'required'
                           CHECK (mfa_state IN ('required', 'active', 'recovery', 'disabled')),
  disabled                 boolean NOT NULL DEFAULT false,
  expires_at               timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(private_owner_metadata::text) <= 16384)
);

CREATE TABLE public.editor_devices (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  editor_profile_id        uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  key_id                   text NOT NULL CHECK (length(key_id) BETWEEN 8 AND 160),
  request_public_key       text NOT NULL CHECK (length(request_public_key) BETWEEN 40 AND 256),
  age_recipient            text NOT NULL CHECK (age_recipient ~ '^age1[0-9a-z]{20,100}$'),
  fingerprint              text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  status                   text NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'active', 'revoked', 'lost')),
  paired_at                timestamptz,
  last_used_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (editor_profile_id, key_id),
  UNIQUE (fingerprint)
);

CREATE TABLE public.device_pairing_challenges (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  editor_profile_id        uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE CASCADE,
  code_sha256              text NOT NULL CHECK (code_sha256 ~ '^[0-9a-f]{64}$'),
  requested_fingerprint    text NOT NULL CHECK (requested_fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at               timestamptz NOT NULL,
  consumed_at              timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (editor_profile_id, code_sha256)
);

CREATE TABLE public.investigations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                     text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  title                    text NOT NULL CHECK (length(title) BETWEEN 2 AND 240),
  summary                  text CHECK (summary IS NULL OR length(summary) <= 4000),
  encryption_mode          text NOT NULL
                           CHECK (encryption_mode IN ('server_searchable', 'end_to_end')),
  owner_editor_id          uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  status                   text NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'archived', 'legal_hold', 'closed')),
  version                  bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.investigation_memberships (
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  editor_profile_id        uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  role                     text NOT NULL CHECK (role IN ('owner', 'editor', 'reviewer', 'viewer')),
  access_state             text NOT NULL DEFAULT 'active'
                           CHECK (access_state IN ('active', 'pending_reencryption', 'revoked')),
  granted_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  granted_at               timestamptz NOT NULL DEFAULT now(),
  expires_at               timestamptz,
  revoked_at               timestamptz,
  PRIMARY KEY (investigation_id, editor_profile_id),
  CHECK ((access_state = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE TABLE public.investigation_notes (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  title                    text NOT NULL CHECK (length(title) BETWEEN 1 AND 240),
  current_version          bigint NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.investigation_note_versions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id                  uuid NOT NULL REFERENCES public.investigation_notes(id) ON DELETE RESTRICT,
  version                  bigint NOT NULL CHECK (version > 0),
  parent_version_id        uuid REFERENCES public.investigation_note_versions(id) ON DELETE RESTRICT,
  content_markdown         text,
  content_ciphertext       text,
  content_sha256           text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (note_id, version),
  CHECK (num_nonnulls(content_markdown, content_ciphertext) = 1),
  CHECK (content_markdown IS NULL OR octet_length(content_markdown) <= 1048576),
  CHECK (content_ciphertext IS NULL OR octet_length(content_ciphertext) <= 2097152)
);

CREATE TABLE public.investigation_evidence (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  label                    text NOT NULL CHECK (length(label) BETWEEN 1 AND 240),
  sensitivity              text NOT NULL DEFAULT 'restricted'
                           CHECK (sensitivity IN ('public', 'restricted', 'confidential', 'source_sensitive')),
  redistribution_policy    text NOT NULL DEFAULT 'forbidden'
                           CHECK (redistribution_policy IN ('allowed', 'metadata_only', 'forbidden')),
  retention_policy         text NOT NULL CHECK (length(retention_policy) BETWEEN 1 AND 120),
  current_version          bigint NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  status                   text NOT NULL DEFAULT 'uploading'
                           CHECK (status IN ('uploading', 'quarantined', 'available', 'rejected', 'tombstoned')),
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.evidence_uploads (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_id              uuid NOT NULL REFERENCES public.investigation_evidence(id) ON DELETE RESTRICT,
  version                  bigint NOT NULL CHECK (version > 0),
  blob_path                text NOT NULL UNIQUE CHECK (blob_path ~ '^private/[0-9a-f-]+/[0-9a-f-]+/[0-9]+$'),
  upload_token_sha256      text NOT NULL CHECK (upload_token_sha256 ~ '^[0-9a-f]{64}$'),
  expected_cipher_sha256   text NOT NULL CHECK (expected_cipher_sha256 ~ '^[0-9a-f]{64}$'),
  expected_size_bytes      bigint NOT NULL CHECK (expected_size_bytes BETWEEN 1 AND 1073741824),
  initial_metadata         jsonb NOT NULL CHECK (jsonb_typeof(initial_metadata) = 'object'),
  expires_at               timestamptz NOT NULL,
  committed_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evidence_id, version)
);

CREATE TABLE public.investigation_evidence_versions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_id              uuid NOT NULL REFERENCES public.investigation_evidence(id) ON DELETE RESTRICT,
  version                  bigint NOT NULL CHECK (version > 0),
  encryption_mode          text NOT NULL
                           CHECK (encryption_mode IN ('server_searchable', 'end_to_end')),
  blob_path                text NOT NULL UNIQUE,
  plaintext_sha256         text CHECK (plaintext_sha256 IS NULL OR plaintext_sha256 ~ '^[0-9a-f]{64}$'),
  ciphertext_sha256        text NOT NULL CHECK (ciphertext_sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes               bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 1073741824),
  media_type               text NOT NULL CHECK (length(media_type) BETWEEN 3 AND 255),
  source_uri               text CHECK (
                             source_uri IS NULL OR (
                               length(source_uri) BETWEEN 12 AND 4096
                               AND source_uri ~ '^https://'
                               AND source_uri !~ '^https://[^/]*@'
                             )
                           ),
  source_record_id         text CHECK (source_record_id IS NULL OR length(source_record_id) <= 512),
  retrieved_at             timestamptz NOT NULL,
  observed_at              timestamptz,
  connector_name           text NOT NULL CHECK (length(connector_name) BETWEEN 1 AND 128),
  connector_version        text NOT NULL CHECK (length(connector_version) BETWEEN 1 AND 64),
  parser_version           text CHECK (parser_version IS NULL OR length(parser_version) <= 64),
  locators                 jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(locators) = 'array'),
  derivation               jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(derivation) = 'object'),
  wrapped_key_ref          text,
  encrypted_provenance    text,
  verification_state       text NOT NULL DEFAULT 'pending_hash'
                           CHECK (verification_state IN ('pending_hash', 'malware_scan', 'verified', 'rejected')),
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evidence_id, version),
  CHECK (octet_length(locators::text) <= 65536),
  CHECK (octet_length(derivation::text) <= 65536),
  CHECK (
    (encryption_mode = 'server_searchable' AND plaintext_sha256 IS NOT NULL
      AND wrapped_key_ref IS NOT NULL AND encrypted_provenance IS NULL)
    OR
    (encryption_mode = 'end_to_end' AND plaintext_sha256 IS NULL
      AND wrapped_key_ref IS NULL AND encrypted_provenance IS NOT NULL)
  )
);

CREATE TABLE public.evidence_recipient_envelopes (
  evidence_version_id      uuid NOT NULL REFERENCES public.investigation_evidence_versions(id) ON DELETE RESTRICT,
  device_id                uuid REFERENCES public.editor_devices(id) ON DELETE RESTRICT,
  recovery_key_id          text,
  age_envelope             text NOT NULL CHECK (length(age_envelope) BETWEEN 80 AND 16384),
  created_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(device_id, recovery_key_id) = 1),
  UNIQUE NULLS NOT DISTINCT (evidence_version_id, device_id, recovery_key_id)
);

CREATE TABLE public.evidence_annotations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_version_id      uuid NOT NULL REFERENCES public.investigation_evidence_versions(id) ON DELETE RESTRICT,
  locator                  jsonb NOT NULL CHECK (jsonb_typeof(locator) = 'object'),
  body                     text,
  body_ciphertext          text,
  tags                     text[] NOT NULL DEFAULT '{}',
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  supersedes_annotation_id uuid REFERENCES public.evidence_annotations(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(body, body_ciphertext) = 1),
  CHECK (octet_length(locator::text) <= 8192),
  CHECK (body IS NULL OR length(body) <= 16000),
  CHECK (body_ciphertext IS NULL OR length(body_ciphertext) <= 32768),
  CHECK (cardinality(tags) <= 32)
);

CREATE TABLE public.investigation_diagrams (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  title                    text NOT NULL CHECK (length(title) BETWEEN 1 AND 240),
  current_version          bigint NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  active_editor_id         uuid REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  editor_lease_expires_at  timestamptz,
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.investigation_diagram_versions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagram_id               uuid NOT NULL REFERENCES public.investigation_diagrams(id) ON DELETE RESTRICT,
  version                  bigint NOT NULL CHECK (version > 0),
  parent_version_id        uuid REFERENCES public.investigation_diagram_versions(id) ON DELETE RESTRICT,
  scene_json               jsonb,
  scene_ciphertext         text,
  scene_sha256             text NOT NULL CHECK (scene_sha256 ~ '^[0-9a-f]{64}$'),
  conflict_of_version      bigint,
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (diagram_id, version),
  CHECK (num_nonnulls(scene_json, scene_ciphertext) = 1),
  CHECK (scene_json IS NULL OR octet_length(scene_json::text) <= 10485760),
  CHECK (scene_ciphertext IS NULL OR octet_length(scene_ciphertext) <= 15728640)
);

CREATE TABLE public.connector_accounts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  connector_type           text NOT NULL CHECK (connector_type IN ('google_drive', 'obsidian', 'zotero')),
  execution_mode           text NOT NULL CHECK (execution_mode IN ('server', 'local_companion')),
  secret_reference         text,
  local_root_id            text,
  status                   text NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'active', 'expired', 'revoked', 'error')),
  capabilities             jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(capabilities) = 'object'),
  cursor                   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(cursor) = 'object'),
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK ((execution_mode = 'server') = (secret_reference IS NOT NULL)),
  CHECK ((execution_mode = 'local_companion') = (local_root_id IS NOT NULL))
);

CREATE TABLE public.connector_sync_mappings (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connector_account_id     uuid NOT NULL REFERENCES public.connector_accounts(id) ON DELETE RESTRICT,
  remote_id                text NOT NULL CHECK (length(remote_id) BETWEEN 1 AND 1024),
  local_object_type        text NOT NULL CHECK (local_object_type IN ('note', 'evidence', 'diagram', 'dossier')),
  local_object_id          uuid NOT NULL,
  remote_revision          text,
  local_version            bigint NOT NULL CHECK (local_version >= 0),
  managed_destination      boolean NOT NULL DEFAULT false,
  tombstoned_at            timestamptz,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connector_account_id, remote_id),
  UNIQUE (connector_account_id, local_object_type, local_object_id)
);

CREATE TABLE public.sync_plans (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connector_account_id     uuid NOT NULL REFERENCES public.connector_accounts(id) ON DELETE RESTRICT,
  direction                text NOT NULL CHECK (direction IN ('pull', 'push')),
  plan_hash                text NOT NULL CHECK (plan_hash ~ '^[0-9a-f]{64}$'),
  summary                  jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object'),
  requested_permissions    text[] NOT NULL DEFAULT '{}',
  estimated_bytes          bigint NOT NULL DEFAULT 0 CHECK (estimated_bytes BETWEEN 0 AND 10737418240),
  expires_at               timestamptz NOT NULL,
  consumed_at              timestamptz,
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.sync_plan_items (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_plan_id             uuid NOT NULL REFERENCES public.sync_plans(id) ON DELETE CASCADE,
  action                   text NOT NULL CHECK (action IN ('add', 'update', 'unchanged', 'conflict', 'tombstone')),
  remote_id                text NOT NULL CHECK (length(remote_id) BETWEEN 1 AND 1024),
  local_object_type        text,
  local_object_id          uuid,
  remote_revision          text,
  byte_size                bigint NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
  detail                   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object')
);

CREATE TABLE public.newsroom_jobs (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid REFERENCES public.investigations(id) ON DELETE RESTRICT,
  owner_editor_id          uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  job_type                 text NOT NULL CHECK (length(job_type) BETWEEN 1 AND 80),
  state                    text NOT NULL DEFAULT 'created'
                           CHECK (state IN ('created', 'leased', 'running', 'awaiting_review', 'completed', 'failed', 'cancelled')),
  input                    jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(input) = 'object'),
  result                   jsonb,
  progress                 jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(progress) = 'object'),
  idempotency_key          text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  lease_owner              text,
  lease_expires_at         timestamptz,
  attempts                 integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
  cancel_requested_at      timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_editor_id, job_type, idempotency_key)
);

CREATE TABLE public.newsroom_outbox_events (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type           text NOT NULL CHECK (length(aggregate_type) BETWEEN 1 AND 80),
  aggregate_id             uuid NOT NULL,
  event_type               text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 120),
  payload                  jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  published_at             timestamptz,
  attempts                 integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100)
);

CREATE TABLE public.newsroom_idempotency_records (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  editor_profile_id        uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  operation                text NOT NULL CHECK (length(operation) BETWEEN 1 AND 100),
  idempotency_key          text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  request_sha256           text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  response                 jsonb NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (editor_profile_id, operation, idempotency_key)
);

CREATE TABLE public.newsroom_audit_events (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid REFERENCES public.investigations(id) ON DELETE RESTRICT,
  previous_event_hash      text CHECK (previous_event_hash IS NULL OR previous_event_hash ~ '^[0-9a-f]{64}$'),
  event_type               text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 120),
  editor_profile_id        uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  oauth_client_id          text NOT NULL CHECK (length(oauth_client_id) BETWEEN 1 AND 512),
  request_id               text CHECK (request_id IS NULL OR length(request_id) <= 256),
  object_type              text NOT NULL CHECK (length(object_type) BETWEEN 1 AND 80),
  object_id                uuid,
  policy_version           text NOT NULL DEFAULT 'newsroom-v1',
  payload_sha256           text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  event_hash               text NOT NULL UNIQUE CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX editor_devices_profile_idx ON public.editor_devices (editor_profile_id, status);
CREATE INDEX investigation_membership_editor_idx ON public.investigation_memberships (editor_profile_id, access_state);
CREATE INDEX investigation_notes_case_idx ON public.investigation_notes (investigation_id, updated_at DESC);
CREATE INDEX investigation_evidence_case_idx ON public.investigation_evidence (investigation_id, updated_at DESC);
CREATE INDEX evidence_versions_evidence_idx ON public.investigation_evidence_versions (evidence_id, version DESC);
CREATE INDEX evidence_annotations_version_idx ON public.evidence_annotations (evidence_version_id, created_at);
CREATE INDEX investigation_diagrams_case_idx ON public.investigation_diagrams (investigation_id, updated_at DESC);
CREATE INDEX connector_accounts_case_idx ON public.connector_accounts (investigation_id, status);
CREATE INDEX sync_plans_connector_idx ON public.sync_plans (connector_account_id, created_at DESC);
CREATE INDEX newsroom_jobs_lease_idx ON public.newsroom_jobs (state, lease_expires_at, created_at);
CREATE INDEX newsroom_outbox_pending_idx ON public.newsroom_outbox_events (created_at) WHERE published_at IS NULL;
CREATE INDEX newsroom_audit_case_idx ON public.newsroom_audit_events (investigation_id, created_at, id);

-- All private tables are inaccessible directly. Domain functions remain the
-- only runtime entry points even for authenticated browser users.
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'editor_profiles', 'editor_devices', 'device_pairing_challenges',
    'investigations', 'investigation_memberships', 'investigation_notes',
    'investigation_note_versions', 'investigation_evidence', 'evidence_uploads',
    'investigation_evidence_versions', 'evidence_recipient_envelopes',
    'evidence_annotations', 'investigation_diagrams',
    'investigation_diagram_versions', 'connector_accounts',
    'connector_sync_mappings', 'sync_plans', 'sync_plan_items',
    'newsroom_jobs', 'newsroom_outbox_events', 'newsroom_idempotency_records',
    'newsroom_audit_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v_table);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_newsroom_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER newsroom_note_versions_immutable
  BEFORE UPDATE OR DELETE ON public.investigation_note_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();
CREATE OR REPLACE FUNCTION public.protect_newsroom_evidence_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - 'verification_state') IS DISTINCT FROM
     (to_jsonb(OLD) - 'verification_state') THEN
    RAISE EXCEPTION 'evidence bytes and provenance are immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.verification_state IS DISTINCT FROM OLD.verification_state
     AND current_setting('newsroom.evidence_verification_transition', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'evidence verification state is controlled by verification results'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.verification_state IN ('verified', 'rejected')
     OR NEW.verification_state NOT IN ('pending_hash', 'malware_scan', 'verified', 'rejected') THEN
    RAISE EXCEPTION 'invalid evidence verification transition' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER newsroom_evidence_versions_immutable
  BEFORE UPDATE OR DELETE ON public.investigation_evidence_versions
  FOR EACH ROW EXECUTE FUNCTION public.protect_newsroom_evidence_version();
CREATE TRIGGER newsroom_evidence_annotations_immutable
  BEFORE UPDATE OR DELETE ON public.evidence_annotations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();
CREATE TRIGGER newsroom_diagram_versions_immutable
  BEFORE UPDATE OR DELETE ON public.investigation_diagram_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();
CREATE TRIGGER newsroom_audit_immutable
  BEFORE UPDATE OR DELETE ON public.newsroom_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();

CREATE OR REPLACE FUNCTION public.newsroom_require_editor(
  p_subject text,
  p_oauth_client_id text,
  p_permission text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
BEGIN
  SELECT ep.id INTO v_editor_id
  FROM public.mcp_writer_principals mp
  JOIN public.editor_profiles ep ON ep.principal_id = mp.id
  WHERE mp.subject = p_subject
    AND mp.oauth_client_id = p_oauth_client_id
    AND mp.disabled = false
    AND (mp.expires_at IS NULL OR mp.expires_at > now())
    AND p_permission = ANY(mp.permissions)
    AND ep.disabled = false
    AND (ep.expires_at IS NULL OR ep.expires_at > now())
    AND ep.public_name_verified_at IS NOT NULL
    AND ep.mfa_state = 'active';

  IF v_editor_id IS NULL THEN
    RAISE EXCEPTION 'active named editor grant with MFA and permission is required'
      USING ERRCODE = '42501';
  END IF;
  RETURN v_editor_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_require_membership(
  p_investigation_id uuid,
  p_editor_id uuid,
  p_allowed_roles text[]
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  SELECT role INTO v_role
  FROM public.investigation_memberships
  WHERE investigation_id = p_investigation_id
    AND editor_profile_id = p_editor_id
    AND access_state = 'active'
    AND (expires_at IS NULL OR expires_at > now())
    AND role = ANY(p_allowed_roles);
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'investigation membership does not permit this operation'
      USING ERRCODE = '42501';
  END IF;
  RETURN v_role;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_append_audit(
  p_investigation_id uuid,
  p_event_type text,
  p_editor_id uuid,
  p_oauth_client_id text,
  p_request_id text,
  p_object_type text,
  p_object_id uuid,
  p_payload jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_previous text;
  v_payload_hash text;
  v_event_hash text;
  v_id uuid := gen_random_uuid();
  v_created_at timestamptz := clock_timestamp();
  v_created_text text;
BEGIN
  -- Serialize each investigation's hash chain. A distinct key covers global
  -- events where investigation_id is null.
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(p_investigation_id::text, 'global'), 0));
  SELECT event_hash INTO v_previous
  FROM public.newsroom_audit_events
  WHERE investigation_id IS NOT DISTINCT FROM p_investigation_id
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  v_created_text := to_char(
    v_created_at AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
  );
  v_payload_hash := encode(extensions.digest(convert_to(p_payload::text, 'UTF8'), 'sha256'), 'hex');
  v_event_hash := encode(extensions.digest(convert_to(
    coalesce(v_previous, '') || '|' || v_id::text || '|' ||
    coalesce(p_investigation_id::text, '') || '|' || p_event_type || '|' ||
    p_editor_id::text || '|' || p_oauth_client_id || '|' || coalesce(p_request_id, '') || '|' ||
    p_object_type || '|' || coalesce(p_object_id::text, '') || '|' ||
    'newsroom-v1' || '|' || v_payload_hash || '|' || v_created_text,
    'UTF8'
  ), 'sha256'), 'hex');

  PERFORM set_config('newsroom.audit_append', 'allowed', true);
  INSERT INTO public.newsroom_audit_events (
    id, investigation_id, previous_event_hash, event_type, editor_profile_id,
    oauth_client_id, request_id, object_type, object_id, payload_sha256,
    event_hash, created_at
  ) VALUES (
    v_id, p_investigation_id, v_previous, p_event_type, p_editor_id,
    p_oauth_client_id, p_request_id, p_object_type, p_object_id, v_payload_hash,
    v_event_hash, v_created_at
  );
  PERFORM set_config('newsroom.audit_append', '', true);
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.require_newsroom_audit_append()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('newsroom.audit_append', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'audit events may be appended only by the audit service'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER newsroom_audit_insert_guard
  BEFORE INSERT ON public.newsroom_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.require_newsroom_audit_append();

CREATE OR REPLACE FUNCTION public.newsroom_verify_audit_chain(
  p_investigation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_event public.newsroom_audit_events%ROWTYPE;
  v_previous text := NULL;
  v_expected text;
  v_count bigint := 0;
  v_created_text text;
BEGIN
  FOR v_event IN
    SELECT * FROM public.newsroom_audit_events
    WHERE investigation_id IS NOT DISTINCT FROM p_investigation_id
    ORDER BY created_at, id
  LOOP
    v_created_text := to_char(
      v_event.created_at AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
    );
    v_expected := encode(extensions.digest(convert_to(
      coalesce(v_previous, '') || '|' || v_event.id::text || '|' ||
      coalesce(v_event.investigation_id::text, '') || '|' || v_event.event_type || '|' ||
      v_event.editor_profile_id::text || '|' || v_event.oauth_client_id || '|' ||
      coalesce(v_event.request_id, '') || '|' || v_event.object_type || '|' ||
      coalesce(v_event.object_id::text, '') || '|' || v_event.policy_version || '|' ||
      v_event.payload_sha256 || '|' || v_created_text,
      'UTF8'
    ), 'sha256'), 'hex');
    IF v_event.previous_event_hash IS DISTINCT FROM v_previous
       OR v_event.event_hash <> v_expected THEN
      RETURN jsonb_build_object(
        'valid', false, 'checked_events', v_count,
        'invalid_event_id', v_event.id, 'expected_hash', v_expected,
        'stored_hash', v_event.event_hash
      );
    END IF;
    v_previous := v_event.event_hash;
    v_count := v_count + 1;
  END LOOP;
  RETURN jsonb_build_object(
    'valid', true, 'checked_events', v_count, 'head_hash', v_previous
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_create_investigation(
  p_subject text,
  p_oauth_client_id text,
  p_idempotency_key text,
  p_title text,
  p_slug text,
  p_summary text,
  p_encryption_mode text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_investigation_id uuid;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'investigations:write');
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'idempotency_key must contain 16-128 characters' USING ERRCODE = '22023';
  END IF;
  IF length(p_title) NOT BETWEEN 2 AND 240 OR p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'invalid investigation title or slug' USING ERRCODE = '22023';
  END IF;
  IF p_encryption_mode NOT IN ('server_searchable', 'end_to_end') THEN
    RAISE EXCEPTION 'invalid encryption mode' USING ERRCODE = '22023';
  END IF;

  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'title', p_title, 'slug', p_slug, 'summary', p_summary,
    'encryption_mode', p_encryption_mode
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id
    AND operation = 'investigation_create'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  INSERT INTO public.investigations (slug, title, summary, encryption_mode, owner_editor_id)
  VALUES (p_slug, p_title, nullif(p_summary, ''), p_encryption_mode, v_editor_id)
  RETURNING id INTO v_investigation_id;
  INSERT INTO public.investigation_memberships (
    investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
  ) VALUES (v_investigation_id, v_editor_id, 'owner', 'active', v_editor_id);

  v_response := jsonb_build_object(
    'investigation_id', v_investigation_id,
    'version', 1,
    'encryption_mode', p_encryption_mode,
    'status', 'active',
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'investigation_create', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('investigation', v_investigation_id, 'investigation.created', v_response);
  PERFORM public.newsroom_append_audit(
    v_investigation_id, 'investigation_created', v_editor_id, p_oauth_client_id,
    p_request_id, 'investigation', v_investigation_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_get_investigation(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'investigations:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  SELECT jsonb_build_object(
    'id', i.id, 'slug', i.slug, 'title', i.title, 'summary', i.summary,
    'encryption_mode', i.encryption_mode, 'status', i.status,
    'version', i.version, 'created_at', i.created_at, 'updated_at', i.updated_at,
    'membership', jsonb_build_object('role', m.role, 'access_state', m.access_state),
    'counts', jsonb_build_object(
      'evidence', (SELECT count(*) FROM public.investigation_evidence e WHERE e.investigation_id = i.id),
      'notes', (SELECT count(*) FROM public.investigation_notes n WHERE n.investigation_id = i.id),
      'diagrams', (SELECT count(*) FROM public.investigation_diagrams d WHERE d.investigation_id = i.id)
    )
  ) INTO v_result
  FROM public.investigations i
  JOIN public.investigation_memberships m
    ON m.investigation_id = i.id AND m.editor_profile_id = v_editor_id
  WHERE i.id = p_investigation_id;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_update_investigation(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_expected_version bigint,
  p_title text,
  p_summary text,
  p_status text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_current public.investigations%ROWTYPE;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'investigations:write');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR length(p_title) NOT BETWEEN 2 AND 240
     OR p_status NOT IN ('active', 'archived', 'legal_hold', 'closed') THEN
    RAISE EXCEPTION 'invalid update input' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'investigation_id', p_investigation_id, 'expected_version', p_expected_version,
    'title', p_title, 'summary', p_summary, 'status', p_status
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'investigation_update'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  SELECT * INTO v_current FROM public.investigations WHERE id = p_investigation_id FOR UPDATE;
  IF v_current.version <> p_expected_version THEN
    RAISE EXCEPTION 'investigation version conflict' USING ERRCODE = '40001';
  END IF;
  UPDATE public.investigations
  SET title = p_title, summary = nullif(p_summary, ''), status = p_status,
      version = version + 1, updated_at = now()
  WHERE id = p_investigation_id
  RETURNING jsonb_build_object(
    'investigation_id', id, 'version', version, 'status', status,
    'idempotent_replay', false
  ) INTO v_response;
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'investigation_update', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('investigation', p_investigation_id, 'investigation.updated', v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'investigation_updated', v_editor_id, p_oauth_client_id,
    p_request_id, 'investigation', p_investigation_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_set_member(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_target_editor_id uuid,
  p_role text,
  p_access_state text,
  p_expires_at timestamptz,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_mode text;
  v_effective_state text;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'investigations:members');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner']);
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR p_role NOT IN ('owner', 'editor', 'reviewer', 'viewer')
     OR p_access_state NOT IN ('active', 'revoked') THEN
    RAISE EXCEPTION 'invalid membership input' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.editor_profiles ep
    JOIN public.mcp_writer_principals mp ON mp.id = ep.principal_id
    WHERE ep.id = p_target_editor_id AND ep.disabled = false AND mp.disabled = false
      AND ep.public_name_verified_at IS NOT NULL AND ep.mfa_state = 'active'
  ) THEN
    RAISE EXCEPTION 'target is not an active verified editor' USING ERRCODE = '42501';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'investigation_id', p_investigation_id, 'target_editor_id', p_target_editor_id,
    'role', p_role, 'access_state', p_access_state, 'expires_at', p_expires_at
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'investigation_member_set'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT encryption_mode INTO v_mode FROM public.investigations
  WHERE id = p_investigation_id FOR UPDATE;
  v_effective_state := CASE
    WHEN p_access_state = 'revoked' THEN 'revoked'
    WHEN v_mode = 'end_to_end' AND p_target_editor_id <> v_editor_id THEN 'pending_reencryption'
    ELSE 'active'
  END;
  IF p_target_editor_id = v_editor_id AND v_effective_state = 'revoked' THEN
    RAISE EXCEPTION 'an owner cannot revoke their own membership' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.investigation_memberships (
    investigation_id, editor_profile_id, role, access_state,
    granted_by_editor_id, expires_at, revoked_at
  ) VALUES (
    p_investigation_id, p_target_editor_id, p_role, v_effective_state,
    v_editor_id, p_expires_at,
    CASE WHEN v_effective_state = 'revoked' THEN now() ELSE NULL END
  )
  ON CONFLICT (investigation_id, editor_profile_id) DO UPDATE
  SET role = excluded.role, access_state = excluded.access_state,
      granted_by_editor_id = excluded.granted_by_editor_id,
      granted_at = now(), expires_at = excluded.expires_at,
      revoked_at = excluded.revoked_at;
  v_response := jsonb_build_object(
    'investigation_id', p_investigation_id, 'editor_profile_id', p_target_editor_id,
    'role', p_role, 'access_state', v_effective_state,
    'requires_historical_reencryption', v_effective_state = 'pending_reencryption'
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (
    v_editor_id, 'investigation_member_set', p_idempotency_key,
    v_request_hash, v_response
  );
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('investigation', p_investigation_id, 'investigation.membership_changed', v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'membership_changed', v_editor_id, p_oauth_client_id,
    p_request_id, 'editor_profile', p_target_editor_id, v_response
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_require_editor(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_require_membership(uuid, uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_append_audit(uuid, text, uuid, text, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_verify_audit_chain(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_create_investigation(text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_get_investigation(text, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_update_investigation(text, text, uuid, bigint, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_set_member(text, text, uuid, uuid, text, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.newsroom_create_investigation(text, text, text, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_get_investigation(text, text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_update_investigation(text, text, uuid, bigint, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_set_member(text, text, uuid, uuid, text, text, timestamptz, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_verify_audit_chain(uuid) TO service_role;

COMMENT ON TABLE public.investigations IS
  'Private newsroom cases. Encryption mode is immutable and never projected to public releases.';
COMMENT ON TABLE public.investigation_evidence_versions IS
  'Immutable artifact provenance. E2EE rows intentionally omit plaintext hashes to avoid server-side document fingerprinting.';
COMMENT ON TABLE public.newsroom_outbox_events IS
  'Transactional outbox for leased workers; payloads may contain private metadata and never enter public releases.';
