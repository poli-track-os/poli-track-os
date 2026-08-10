-- OAuth-bound, proposal-only MCP ingestion.
--
-- External principals can submit immutable evidence and relationship
-- proposals, but they cannot write canonical `relationships`, mark a proposal
-- reviewed, or publish anything. The Edge Function verifies the OAuth token;
-- this migration independently checks the (sub, client_id) grant and quota in
-- the same transaction that records the submission.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.mcp_writer_principals (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject                  text NOT NULL CHECK (length(subject) BETWEEN 1 AND 512),
  oauth_client_id          text NOT NULL CHECK (length(oauth_client_id) BETWEEN 1 AND 512),
  resource_audience        text NOT NULL CHECK (
                             length(resource_audience) BETWEEN 12 AND 2048
                             AND resource_audience ~ '^https://'
                           ),
  label                    text NOT NULL,
  permissions              text[] NOT NULL DEFAULT '{}',
  allowed_predicates       text[] NOT NULL DEFAULT '{}',
  max_proposals_per_day    integer NOT NULL DEFAULT 1000
                           CHECK (max_proposals_per_day BETWEEN 1 AND 100000),
  disabled                 boolean NOT NULL DEFAULT false,
  expires_at               timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject, oauth_client_id),
  CHECK (permissions <@ ARRAY[
    'data:read', 'evidence:submit', 'relationships:propose',
    'disputes:create', 'review:read', 'review:verify'
  ]::text[])
);

CREATE TABLE IF NOT EXISTS public.mcp_evidence_submissions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submitted_by_subject     text NOT NULL,
  oauth_client_id          text NOT NULL,
  idempotency_key          text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  manifest_sha256          text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  source_type              text NOT NULL CHECK (source_type IN (
                             'official_registry', 'official_filing',
                             'parliamentary_declaration', 'lobby_register',
                             'procurement_register', 'court_record',
                             'sanctions_register', 'reputable_secondary', 'other'
                           )),
  source_uri               text NOT NULL CHECK (
                             length(source_uri) BETWEEN 12 AND 4096
                             AND source_uri ~ '^https://'
                           ),
  source_record_id         text,
  media_type               text NOT NULL CHECK (length(media_type) BETWEEN 3 AND 255),
  content_base64           text NOT NULL,
  size_bytes               integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 262144),
  content_sha256           text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  observed_at              timestamptz,
  retrieved_at             timestamptz NOT NULL,
  connector_name           text NOT NULL CHECK (length(connector_name) BETWEEN 1 AND 128),
  connector_version        text NOT NULL CHECK (length(connector_version) BETWEEN 1 AND 64),
  status                   text NOT NULL DEFAULT 'quarantined'
                           CHECK (status IN ('quarantined', 'accepted', 'rejected')),
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (submitted_by_subject, oauth_client_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.mcp_relationship_proposals (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id            uuid NOT NULL REFERENCES public.mcp_evidence_submissions(id) ON DELETE RESTRICT,
  subject_entity_id        uuid NOT NULL REFERENCES public.entities(id) ON DELETE RESTRICT,
  predicate                text NOT NULL CHECK (length(predicate) BETWEEN 1 AND 80),
  object_entity_id         uuid NOT NULL REFERENCES public.entities(id) ON DELETE RESTRICT,
  valid_from               timestamptz,
  valid_to                 timestamptz,
  role                     text CHECK (role IS NULL OR length(role) <= 500),
  context                  text CHECK (context IS NULL OR length(context) <= 4000),
  evidence_locator         jsonb NOT NULL DEFAULT '{}'::jsonb,
  exact_quote              text CHECK (exact_quote IS NULL OR length(exact_quote) <= 4000),
  proposal_sha256          text NOT NULL CHECK (proposal_sha256 ~ '^[0-9a-f]{64}$'),
  review_state             text NOT NULL DEFAULT 'proposed'
                           CHECK (review_state IN ('proposed', 'under_review', 'accepted', 'rejected')),
  reviewed_by              text CHECK (reviewed_by IS NULL OR length(reviewed_by) <= 512),
  reviewed_at              timestamptz,
  reviewer_notes           text CHECK (reviewer_notes IS NULL OR length(reviewer_notes) <= 4000),
  created_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (subject_entity_id <> object_entity_id),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  UNIQUE (submission_id, proposal_sha256)
);

CREATE TABLE IF NOT EXISTS public.mcp_audit_events (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type               text NOT NULL,
  principal_subject        text NOT NULL,
  oauth_client_id          text NOT NULL,
  object_type              text NOT NULL,
  object_id                uuid,
  request_id               text CHECK (request_id IS NULL OR length(request_id) <= 256),
  payload_sha256           text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_evidence_status_idx
  ON public.mcp_evidence_submissions (status, created_at);
CREATE INDEX IF NOT EXISTS mcp_proposals_review_idx
  ON public.mcp_relationship_proposals (review_state, created_at);
CREATE INDEX IF NOT EXISTS mcp_proposals_subject_idx
  ON public.mcp_relationship_proposals (subject_entity_id, predicate);
CREATE INDEX IF NOT EXISTS mcp_proposals_object_idx
  ON public.mcp_relationship_proposals (object_entity_id, predicate);
CREATE INDEX IF NOT EXISTS mcp_audit_principal_idx
  ON public.mcp_audit_events (principal_subject, oauth_client_id, created_at);

ALTER TABLE public.mcp_writer_principals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_evidence_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_relationship_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_audit_events ENABLE ROW LEVEL SECURITY;

-- No RLS policies are created. Direct access by anon/authenticated is denied;
-- the service role invokes the transaction function after JWT verification.
REVOKE ALL ON public.mcp_writer_principals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.mcp_evidence_submissions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.mcp_relationship_proposals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.mcp_audit_events FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.protect_mcp_evidence_content()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF ROW(
    NEW.submitted_by_subject, NEW.oauth_client_id, NEW.idempotency_key,
    NEW.manifest_sha256, NEW.source_type, NEW.source_uri,
    NEW.source_record_id, NEW.media_type, NEW.content_base64, NEW.size_bytes,
    NEW.content_sha256, NEW.observed_at, NEW.retrieved_at,
    NEW.connector_name, NEW.connector_version, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.submitted_by_subject, OLD.oauth_client_id, OLD.idempotency_key,
    OLD.manifest_sha256, OLD.source_type, OLD.source_uri,
    OLD.source_record_id, OLD.media_type, OLD.content_base64, OLD.size_bytes,
    OLD.content_sha256, OLD.observed_at, OLD.retrieved_at,
    OLD.connector_name, OLD.connector_version, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'evidence content and provenance are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mcp_evidence_immutable ON public.mcp_evidence_submissions;
CREATE TRIGGER mcp_evidence_immutable
  BEFORE UPDATE OR DELETE ON public.mcp_evidence_submissions
  FOR EACH ROW EXECUTE FUNCTION public.protect_mcp_evidence_content();

CREATE OR REPLACE FUNCTION public.protect_mcp_proposal_content()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF ROW(
    NEW.submission_id, NEW.subject_entity_id, NEW.predicate,
    NEW.object_entity_id, NEW.valid_from, NEW.valid_to, NEW.role, NEW.context,
    NEW.evidence_locator, NEW.exact_quote, NEW.proposal_sha256, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.submission_id, OLD.subject_entity_id, OLD.predicate,
    OLD.object_entity_id, OLD.valid_from, OLD.valid_to, OLD.role, OLD.context,
    OLD.evidence_locator, OLD.exact_quote, OLD.proposal_sha256, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'proposal content and evidence references are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mcp_proposal_content_immutable ON public.mcp_relationship_proposals;
CREATE TRIGGER mcp_proposal_content_immutable
  BEFORE UPDATE OR DELETE ON public.mcp_relationship_proposals
  FOR EACH ROW EXECUTE FUNCTION public.protect_mcp_proposal_content();

CREATE OR REPLACE FUNCTION public.prevent_mcp_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS mcp_audit_immutable ON public.mcp_audit_events;
CREATE TRIGGER mcp_audit_immutable
  BEFORE UPDATE OR DELETE ON public.mcp_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_mcp_audit_mutation();

CREATE OR REPLACE FUNCTION public.submit_mcp_relationship_proposals(
  p_subject text,
  p_oauth_client_id text,
  p_idempotency_key text,
  p_evidence jsonb,
  p_proposals jsonb,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_principal public.mcp_writer_principals%ROWTYPE;
  v_submission_id uuid;
  v_existing_manifest text;
  v_manifest_sha256 text;
  v_content bytea;
  v_content_sha256 text;
  v_proposal jsonb;
  v_proposal_sha256 text;
  v_proposal_ids uuid[] := '{}';
  v_proposal_id uuid;
  v_proposal_count integer;
  v_used_today integer;
BEGIN
  IF p_subject IS NULL OR length(p_subject) < 1 OR length(p_subject) > 512 THEN
    RAISE EXCEPTION 'invalid OAuth subject' USING ERRCODE = '22023';
  END IF;
  IF p_oauth_client_id IS NULL OR length(p_oauth_client_id) < 1 OR length(p_oauth_client_id) > 512 THEN
    RAISE EXCEPTION 'invalid OAuth client_id' USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'idempotency_key must contain 16-128 characters' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_evidence) <> 'object' THEN
    RAISE EXCEPTION 'evidence must be an object' USING ERRCODE = '22023';
  END IF;
  IF p_evidence - ARRAY[
    'source_type', 'source_uri', 'source_record_id', 'media_type',
    'content_base64', 'content_sha256', 'observed_at', 'retrieved_at',
    'connector_name', 'connector_version'
  ]::text[] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'evidence contains unknown fields' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_proposals) <> 'array' THEN
    RAISE EXCEPTION 'proposals must be an array' USING ERRCODE = '22023';
  END IF;

  v_proposal_count := jsonb_array_length(p_proposals);
  IF v_proposal_count NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'one submission must contain 1-100 proposals' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_principal
  FROM public.mcp_writer_principals
  WHERE subject = p_subject
    AND oauth_client_id = p_oauth_client_id
    AND disabled = false
    AND (expires_at IS NULL OR expires_at > now())
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'writer principal is not active' USING ERRCODE = '42501';
  END IF;
  IF NOT (v_principal.permissions @> ARRAY['evidence:submit', 'relationships:propose']::text[]) THEN
    RAISE EXCEPTION 'writer principal lacks proposal permissions' USING ERRCODE = '42501';
  END IF;

  IF coalesce(p_evidence->>'source_uri', '') !~ '^https://' THEN
    RAISE EXCEPTION 'source_uri must use https' USING ERRCODE = '22023';
  END IF;
  IF p_evidence->>'source_uri' ~ '^https://[^/]*@' THEN
    RAISE EXCEPTION 'source_uri must not contain embedded credentials' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_evidence->>'content_sha256', '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'content_sha256 must be lowercase hexadecimal SHA-256' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_content := decode(coalesce(p_evidence->>'content_base64', ''), 'base64');
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'content_base64 is invalid' USING ERRCODE = '22023';
  END;
  IF octet_length(v_content) NOT BETWEEN 1 AND 262144 THEN
    RAISE EXCEPTION 'evidence content must contain 1-262144 bytes' USING ERRCODE = '22023';
  END IF;
  v_content_sha256 := encode(extensions.digest(v_content, 'sha256'), 'hex');
  IF v_content_sha256 <> p_evidence->>'content_sha256' THEN
    RAISE EXCEPTION 'evidence content hash mismatch' USING ERRCODE = '22000';
  END IF;

  v_manifest_sha256 := encode(
    extensions.digest(convert_to(p_evidence::text || E'\n' || p_proposals::text, 'UTF8'), 'sha256'),
    'hex'
  );

  SELECT id, manifest_sha256 INTO v_submission_id, v_existing_manifest
  FROM public.mcp_evidence_submissions
  WHERE submitted_by_subject = p_subject
    AND oauth_client_id = p_oauth_client_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing_manifest <> v_manifest_sha256 THEN
      RAISE EXCEPTION 'idempotency key was already used for different content' USING ERRCODE = '23505';
    END IF;
    SELECT coalesce(array_agg(id ORDER BY created_at), ARRAY[]::uuid[]) INTO v_proposal_ids
    FROM public.mcp_relationship_proposals
    WHERE submission_id = v_submission_id;
    RETURN jsonb_build_object(
      'submission_id', v_submission_id,
      'proposal_ids', to_jsonb(v_proposal_ids),
      'proposal_count', coalesce(array_length(v_proposal_ids, 1), 0),
      'status', 'quarantined',
      'idempotent_replay', true
    );
  END IF;

  SELECT count(*) INTO v_used_today
  FROM public.mcp_relationship_proposals rp
  JOIN public.mcp_evidence_submissions es ON es.id = rp.submission_id
  WHERE es.submitted_by_subject = p_subject
    AND es.oauth_client_id = p_oauth_client_id
    AND rp.created_at >= date_trunc('day', now());

  IF v_used_today + v_proposal_count > v_principal.max_proposals_per_day THEN
    RAISE EXCEPTION 'daily proposal quota exceeded' USING ERRCODE = '54000';
  END IF;

  INSERT INTO public.mcp_evidence_submissions (
    submitted_by_subject, oauth_client_id, idempotency_key, manifest_sha256,
    source_type, source_uri, source_record_id, media_type, content_base64,
    size_bytes, content_sha256, observed_at, retrieved_at, connector_name,
    connector_version
  ) VALUES (
    p_subject, p_oauth_client_id, p_idempotency_key, v_manifest_sha256,
    p_evidence->>'source_type', p_evidence->>'source_uri',
    nullif(p_evidence->>'source_record_id', ''), p_evidence->>'media_type',
    p_evidence->>'content_base64', octet_length(v_content), v_content_sha256,
    nullif(p_evidence->>'observed_at', '')::timestamptz,
    (p_evidence->>'retrieved_at')::timestamptz,
    p_evidence->>'connector_name', p_evidence->>'connector_version'
  )
  RETURNING id INTO v_submission_id;

  FOR v_proposal IN SELECT value FROM jsonb_array_elements(p_proposals)
  LOOP
    IF jsonb_typeof(v_proposal) <> 'object' THEN
      RAISE EXCEPTION 'every proposal must be an object' USING ERRCODE = '22023';
    END IF;
    IF v_proposal - ARRAY[
      'subject_entity_id', 'predicate', 'object_entity_id', 'valid_from',
      'valid_to', 'role', 'context', 'evidence_locator', 'exact_quote'
    ]::text[] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'proposal contains unknown fields' USING ERRCODE = '22023';
    END IF;
    IF coalesce(v_proposal->>'predicate', '') = ''
       OR NOT ((v_proposal->>'predicate') = ANY(v_principal.allowed_predicates)) THEN
      RAISE EXCEPTION 'predicate is not permitted for this writer: %', v_proposal->>'predicate'
        USING ERRCODE = '42501';
    END IF;
    IF coalesce(v_proposal->'evidence_locator', '{}'::jsonb) = '{}'::jsonb
       AND coalesce(v_proposal->>'exact_quote', '') = '' THEN
      RAISE EXCEPTION 'proposal requires an evidence locator or exact quote' USING ERRCODE = '22023';
    END IF;
    IF coalesce(v_proposal->'evidence_locator', '{}'::jsonb) = '{}'::jsonb
       AND coalesce(v_proposal->>'exact_quote', '') <> ''
       AND p_evidence->>'media_type' NOT LIKE 'text/%'
       AND p_evidence->>'media_type' NOT IN ('application/json', 'application/xml') THEN
      RAISE EXCEPTION 'non-text evidence requires a deterministic locator' USING ERRCODE = '22023';
    END IF;
    IF octet_length(coalesce(v_proposal->'evidence_locator', '{}'::jsonb)::text) > 4000 THEN
      RAISE EXCEPTION 'evidence locator exceeds 4000 bytes' USING ERRCODE = '22023';
    END IF;
    IF coalesce(v_proposal->>'exact_quote', '') <> ''
       AND (
         p_evidence->>'media_type' LIKE 'text/%'
         OR p_evidence->>'media_type' IN ('application/json', 'application/xml')
       ) THEN
      BEGIN
        IF position((v_proposal->>'exact_quote') IN convert_from(v_content, 'UTF8')) = 0 THEN
          RAISE EXCEPTION 'exact_quote does not occur in evidence content' USING ERRCODE = '22023';
        END IF;
      EXCEPTION WHEN character_not_in_repertoire THEN
        RAISE EXCEPTION 'text evidence is not valid UTF-8' USING ERRCODE = '22023';
      END;
    END IF;

    v_proposal_sha256 := encode(
      extensions.digest(convert_to(v_proposal::text, 'UTF8'), 'sha256'),
      'hex'
    );

    INSERT INTO public.mcp_relationship_proposals (
      submission_id, subject_entity_id, predicate, object_entity_id,
      valid_from, valid_to, role, context, evidence_locator, exact_quote,
      proposal_sha256
    ) VALUES (
      v_submission_id,
      (v_proposal->>'subject_entity_id')::uuid,
      v_proposal->>'predicate',
      (v_proposal->>'object_entity_id')::uuid,
      nullif(v_proposal->>'valid_from', '')::timestamptz,
      nullif(v_proposal->>'valid_to', '')::timestamptz,
      nullif(v_proposal->>'role', ''),
      nullif(v_proposal->>'context', ''),
      coalesce(v_proposal->'evidence_locator', '{}'::jsonb),
      nullif(v_proposal->>'exact_quote', ''),
      v_proposal_sha256
    )
    RETURNING id INTO v_proposal_id;
    v_proposal_ids := array_append(v_proposal_ids, v_proposal_id);
  END LOOP;

  INSERT INTO public.mcp_audit_events (
    event_type, principal_subject, oauth_client_id, object_type, object_id,
    request_id, payload_sha256
  ) VALUES (
    'relationship_proposals_submitted', p_subject, p_oauth_client_id,
    'evidence_submission', v_submission_id, p_request_id, v_manifest_sha256
  );

  RETURN jsonb_build_object(
    'submission_id', v_submission_id,
    'proposal_ids', to_jsonb(v_proposal_ids),
    'proposal_count', coalesce(array_length(v_proposal_ids, 1), 0),
    'status', 'quarantined',
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_mcp_relationship_proposals(
  text, text, text, jsonb, jsonb, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_mcp_relationship_proposals(
  text, text, text, jsonb, jsonb, text
) TO service_role;

-- Configure this function as the project's Custom Access Token Hook when the
-- Supabase OAuth 2.1 server is enabled. Unapproved clients retain their normal
-- Supabase audience and receive no Poli-Track permissions; approved
-- (sub, client_id) pairs receive a resource-bound audience and permissions.
CREATE OR REPLACE FUNCTION public.mcp_custom_access_token_hook(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claims jsonb := coalesce(event->'claims', '{}'::jsonb);
  v_client_id text := coalesce(event->>'client_id', v_claims->>'client_id');
  v_subject text := v_claims->>'sub';
  v_grant public.mcp_writer_principals%ROWTYPE;
BEGIN
  IF v_client_id IS NULL OR v_subject IS NULL THEN
    RETURN jsonb_build_object('claims', v_claims);
  END IF;

  SELECT * INTO v_grant
  FROM public.mcp_writer_principals
  WHERE subject = v_subject
    AND oauth_client_id = v_client_id
    AND disabled = false
    AND (expires_at IS NULL OR expires_at > now());

  IF FOUND THEN
    v_claims := jsonb_set(v_claims, '{aud}', to_jsonb(v_grant.resource_audience), true);
    v_claims := jsonb_set(v_claims, '{poli_track_scopes}', to_jsonb(v_grant.permissions), true);
  END IF;

  RETURN jsonb_build_object('claims', v_claims);
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_custom_access_token_hook(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_custom_access_token_hook(jsonb) TO supabase_auth_admin;
GRANT SELECT ON public.mcp_writer_principals TO supabase_auth_admin;

COMMENT ON TABLE public.mcp_writer_principals IS
  'Owner-approved OAuth subject/client grants for proposal-only MCP writers.';
COMMENT ON TABLE public.mcp_evidence_submissions IS
  'Immutable evidence bytes and manifest metadata staged in quarantine.';
COMMENT ON TABLE public.mcp_relationship_proposals IS
  'Evidence-backed relationship proposals. Rows never become canonical relationships without a separate review action.';
COMMENT ON FUNCTION public.submit_mcp_relationship_proposals(text, text, text, jsonb, jsonb, text) IS
  'Atomically validates a writer grant, evidence hash, idempotency key, predicate allowlist and quota before quarantining relationship proposals.';
COMMENT ON FUNCTION public.mcp_custom_access_token_hook(jsonb) IS
  'Supabase Auth hook that audience-binds approved MCP OAuth clients and injects their owner-approved Poli-Track permissions.';
