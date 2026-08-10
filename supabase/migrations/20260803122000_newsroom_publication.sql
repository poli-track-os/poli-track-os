-- Risk-tiered canonical publication.
-- Public rows are projections from immutable assertion versions; private
-- evidence and review metadata never become directly readable.

CREATE TABLE public.publication_predicate_policies (
  predicate                text PRIMARY KEY CHECK (predicate ~ '^[a-z][a-z0-9_]*$'),
  subject_kinds            text[] NOT NULL DEFAULT '{}',
  object_kinds             text[] NOT NULL DEFAULT '{}',
  direct_publish_eligible  boolean NOT NULL DEFAULT false,
  human_rendering          text NOT NULL CHECK (length(human_rendering) BETWEEN 1 AND 500),
  policy_version           text NOT NULL CHECK (length(policy_version) BETWEEN 1 AND 80),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.publication_predicate_policies (
  predicate, subject_kinds, object_kinds, direct_publish_eligible,
  human_rendering, policy_version
) VALUES
  ('held_office', ARRAY['person'], ARRAY['gov_agency', 'committee'], true,
   'The cited official source recorded {subject} as holding {object}.', 'publication-v1'),
  ('member_of', ARRAY['person'], ARRAY['party', 'committee'], true,
   'The cited official source recorded {subject} as a member of {object}.', 'publication-v1'),
  ('authored_post', ARRAY['person'], ARRAY['document'], true,
   'The cited platform record attributes the post to {subject}.', 'publication-v1'),
  ('named_in_filing', ARRAY['person', 'company', 'business_person'], ARRAY['document'], true,
   'The cited filing names {subject}.', 'publication-v1'),
  ('registered_as_lobbyist', ARRAY['person', 'business_person'], ARRAY['lobby_org'], true,
   'The cited lobbying register records {subject} as registered for {object}.', 'publication-v1'),
  ('received_donation', ARRAY['person', 'party'], ARRAY['person', 'company', 'business_person'], true,
   'The cited election-finance filing records a donation from {object} to {subject}.', 'publication-v1'),
  ('awarded_contract', ARRAY['company'], ARRAY['gov_agency'], true,
   'The cited procurement record reports an award involving {subject} and {object}.', 'publication-v1'),
  ('company_officer_of', ARRAY['person', 'business_person'], ARRAY['company'], true,
   'The cited company filing records {subject} as an officer of {object}.', 'publication-v1'),
  ('declared_employment', ARRAY['person'], ARRAY['company', 'lobby_org', 'gov_agency'], true,
   'The cited declaration records employment involving {subject} and {object}.', 'publication-v1'),
  ('beneficial_owner_of', ARRAY['person', 'business_person', 'company'], ARRAY['company'], false,
   'The cited record and review support a beneficial-ownership assertion.', 'publication-v1'),
  ('potential_conflict_signal', ARRAY['person'], ARRAY['company', 'lobby_org', 'gov_agency'], false,
   'A versioned analytical rule identified a potential overlap requiring context.', 'publication-v1')
ON CONFLICT (predicate) DO UPDATE SET
  subject_kinds = excluded.subject_kinds,
  object_kinds = excluded.object_kinds,
  direct_publish_eligible = excluded.direct_publish_eligible,
  human_rendering = excluded.human_rendering,
  policy_version = excluded.policy_version,
  updated_at = now();

CREATE TABLE public.publication_source_hosts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type              text NOT NULL CHECK (source_type IN (
                             'official_registry', 'official_filing',
                             'parliamentary_declaration', 'lobby_register',
                             'procurement_register', 'court_record',
                             'sanctions_register'
                           )),
  hostname                 text NOT NULL CHECK (
                             hostname = lower(hostname)
                             AND hostname ~ '^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$'
                           ),
  enabled                  boolean NOT NULL DEFAULT true,
  reviewed_by              text NOT NULL CHECK (length(reviewed_by) BETWEEN 2 AND 160),
  reviewed_at              timestamptz NOT NULL,
  policy_version           text NOT NULL CHECK (length(policy_version) BETWEEN 1 AND 80),
  UNIQUE (source_type, hostname)
);

CREATE TABLE public.publication_canonical_state (
  singleton                boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  canonical_version        bigint NOT NULL DEFAULT 0 CHECK (canonical_version >= 0),
  policy_revision          bigint NOT NULL DEFAULT 1 CHECK (policy_revision > 0),
  last_changeset_id        uuid,
  updated_at               timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.publication_canonical_state (singleton) VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE public.publication_changesets (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  title                    text NOT NULL CHECK (length(title) BETWEEN 2 AND 240),
  rationale                text NOT NULL CHECK (length(rationale) BETWEEN 10 AND 8000),
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  status                   text NOT NULL DEFAULT 'draft'
                           CHECK (status IN ('draft', 'previewed', 'awaiting_review', 'published', 'rejected')),
  content_sha256           text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  preview_sha256           text CHECK (preview_sha256 IS NULL OR preview_sha256 ~ '^[0-9a-f]{64}$'),
  preview_canonical_version bigint,
  preview_policy_revision  bigint,
  preview_reasons          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(preview_reasons) = 'array'),
  requires_review          boolean,
  publisher_name_snapshot  text,
  published_by_editor_id   uuid REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  published_at             timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.publication_canonical_state
  ADD CONSTRAINT publication_last_changeset_fk
  FOREIGN KEY (last_changeset_id) REFERENCES public.publication_changesets(id) ON DELETE RESTRICT;

CREATE TABLE public.publication_change_items (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  changeset_id             uuid NOT NULL REFERENCES public.publication_changesets(id) ON DELETE RESTRICT,
  ordinal                  integer NOT NULL CHECK (ordinal BETWEEN 1 AND 100),
  operation                text NOT NULL CHECK (operation IN ('create', 'correct', 'retract')),
  subject_entity_id        uuid NOT NULL REFERENCES public.entities(id) ON DELETE RESTRICT,
  predicate                text NOT NULL CHECK (predicate ~ '^[a-z][a-z0-9_]*$'),
  object_entity_id         uuid REFERENCES public.entities(id) ON DELETE RESTRICT,
  object_value             jsonb,
  assertion_kind           text NOT NULL
                           CHECK (assertion_kind IN ('observation', 'extraction', 'inference', 'human_assertion')),
  valid_from               timestamptz,
  valid_to                 timestamptz,
  evidence_version_id      uuid NOT NULL REFERENCES public.investigation_evidence_versions(id) ON DELETE RESTRICT,
  evidence_locator         jsonb NOT NULL CHECK (jsonb_typeof(evidence_locator) = 'object'),
  public_rendering         text NOT NULL CHECK (length(public_rendering) BETWEEN 10 AND 4000),
  supersedes_assertion_id  uuid,
  item_sha256              text NOT NULL CHECK (item_sha256 ~ '^[0-9a-f]{64}$'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (changeset_id, ordinal),
  CHECK (num_nonnulls(object_entity_id, object_value) = 1),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  CHECK (octet_length(evidence_locator::text) <= 8192),
  CHECK ((operation = 'create' AND supersedes_assertion_id IS NULL)
      OR (operation IN ('correct', 'retract') AND supersedes_assertion_id IS NOT NULL))
);

CREATE TABLE public.publication_reviews (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  changeset_id             uuid NOT NULL REFERENCES public.publication_changesets(id) ON DELETE RESTRICT,
  reviewer_editor_id       uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  decision                 text NOT NULL CHECK (decision IN ('approve', 'reject', 'changes_requested')),
  notes                    text NOT NULL CHECK (length(notes) BETWEEN 10 AND 8000),
  preview_sha256           text NOT NULL CHECK (preview_sha256 ~ '^[0-9a-f]{64}$'),
  policy_version           text NOT NULL DEFAULT 'publication-v1',
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (changeset_id, reviewer_editor_id, preview_sha256)
);

CREATE TABLE public.published_assertion_versions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  changeset_id             uuid NOT NULL REFERENCES public.publication_changesets(id) ON DELETE RESTRICT,
  change_item_id           uuid NOT NULL UNIQUE REFERENCES public.publication_change_items(id) ON DELETE RESTRICT,
  subject_entity_id        uuid NOT NULL REFERENCES public.entities(id) ON DELETE RESTRICT,
  predicate                text NOT NULL,
  object_entity_id         uuid REFERENCES public.entities(id) ON DELETE RESTRICT,
  object_value             jsonb,
  assertion_kind           text NOT NULL,
  valid_from               timestamptz,
  valid_to                 timestamptz,
  evidence_version_id      uuid NOT NULL REFERENCES public.investigation_evidence_versions(id) ON DELETE RESTRICT,
  evidence_locator         jsonb NOT NULL,
  public_rendering         text NOT NULL,
  state                    text NOT NULL DEFAULT 'published'
                           CHECK (state IN ('published', 'corrected', 'retracted')),
  supersedes_assertion_id  uuid REFERENCES public.published_assertion_versions(id) ON DELETE RESTRICT,
  published_by_name        text NOT NULL CHECK (length(published_by_name) BETWEEN 2 AND 160),
  published_by_editor_id   uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  policy_version           text NOT NULL,
  canonical_version        bigint NOT NULL CHECK (canonical_version > 0),
  published_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(object_entity_id, object_value) = 1)
);

ALTER TABLE public.publication_change_items
  ADD CONSTRAINT publication_item_supersedes_fk
  FOREIGN KEY (supersedes_assertion_id) REFERENCES public.published_assertion_versions(id) ON DELETE RESTRICT;

CREATE TABLE public.public_assertion_projections (
  assertion_id             uuid PRIMARY KEY REFERENCES public.published_assertion_versions(id) ON DELETE RESTRICT,
  subject_entity_id        uuid NOT NULL REFERENCES public.entities(id) ON DELETE RESTRICT,
  predicate                text NOT NULL,
  object_entity_id         uuid REFERENCES public.entities(id) ON DELETE RESTRICT,
  object_value             jsonb,
  valid_from               timestamptz,
  valid_to                 timestamptz,
  public_rendering         text NOT NULL,
  source_uri               text,
  source_record_id         text,
  evidence_locator         jsonb NOT NULL,
  evidence_redistribution  text NOT NULL CHECK (evidence_redistribution IN ('allowed', 'metadata_only', 'forbidden')),
  publisher_name           text NOT NULL,
  policy_version           text NOT NULL,
  canonical_version        bigint NOT NULL,
  active                   boolean NOT NULL DEFAULT true,
  published_at             timestamptz NOT NULL,
  superseded_at            timestamptz,
  CHECK (num_nonnulls(object_entity_id, object_value) = 1)
);

CREATE TABLE public.publication_disputes (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assertion_id             uuid NOT NULL REFERENCES public.published_assertion_versions(id) ON DELETE RESTRICT,
  created_by_editor_id     uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  reason                   text NOT NULL CHECK (length(reason) BETWEEN 20 AND 8000),
  evidence_uri             text CHECK (evidence_uri IS NULL OR (
                             evidence_uri ~ '^https://' AND evidence_uri !~ '^https://[^/]*@'
                           )),
  state                    text NOT NULL DEFAULT 'challenged'
                           CHECK (state IN ('challenged', 'under_review', 'upheld', 'corrected', 'dismissed')),
  blocking                 boolean NOT NULL DEFAULT true,
  resolved_by_editor_id    uuid REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  resolved_at              timestamptz,
  resolution_notes         text,
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX publication_changesets_case_idx ON public.publication_changesets (investigation_id, created_at DESC);
CREATE INDEX publication_changesets_queue_idx ON public.publication_changesets (status, created_at);
CREATE INDEX published_assertions_subject_idx ON public.published_assertion_versions (subject_entity_id, predicate);
CREATE INDEX published_assertions_object_idx ON public.published_assertion_versions (object_entity_id, predicate)
  WHERE object_entity_id IS NOT NULL;
CREATE INDEX public_projections_subject_idx ON public.public_assertion_projections (subject_entity_id, predicate)
  WHERE active = true;
CREATE INDEX public_projections_object_idx ON public.public_assertion_projections (object_entity_id, predicate)
  WHERE active = true AND object_entity_id IS NOT NULL;
CREATE INDEX publication_disputes_assertion_idx ON public.publication_disputes (assertion_id, state);

-- Only the narrow projection is public. Policy, changesets, source allowlists,
-- reviews, attribution IDs, and evidence references stay private.
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'publication_predicate_policies', 'publication_source_hosts',
    'publication_canonical_state', 'publication_changesets',
    'publication_change_items', 'publication_reviews',
    'published_assertion_versions', 'publication_disputes'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v_table);
  END LOOP;
END;
$$;

ALTER TABLE public.public_assertion_projections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_assertion_projections FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.public_assertion_projections FROM PUBLIC;
GRANT SELECT ON public.public_assertion_projections TO anon, authenticated;
CREATE POLICY "Published assertion projections are publicly readable"
  ON public.public_assertion_projections FOR SELECT
  USING (true);

CREATE TRIGGER publication_change_items_immutable
  BEFORE UPDATE OR DELETE ON public.publication_change_items
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();
CREATE TRIGGER publication_reviews_immutable
  BEFORE UPDATE OR DELETE ON public.publication_reviews
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();
CREATE OR REPLACE FUNCTION public.protect_published_assertion_content()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
    RAISE EXCEPTION 'published assertion content is immutable' USING ERRCODE = '55000';
  END IF;
  IF current_setting('newsroom.publication_transition', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'assertion state is controlled by the publication transaction'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.state <> 'published' OR NEW.state NOT IN ('corrected', 'retracted') THEN
    RAISE EXCEPTION 'invalid assertion state transition' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER published_assertions_immutable
  BEFORE UPDATE OR DELETE ON public.published_assertion_versions
  FOR EACH ROW EXECUTE FUNCTION public.protect_published_assertion_content();

CREATE OR REPLACE FUNCTION public.require_newsroom_publication_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('newsroom.publication_transition', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION '% is writable only by the publication transaction', TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER published_assertions_insert_guard
  BEFORE INSERT ON public.published_assertion_versions
  FOR EACH ROW EXECUTE FUNCTION public.require_newsroom_publication_transition();
CREATE TRIGGER public_projection_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.public_assertion_projections
  FOR EACH ROW EXECUTE FUNCTION public.require_newsroom_publication_transition();

CREATE OR REPLACE FUNCTION public.require_newsroom_changeset_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('newsroom.changeset_transition', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION '% is writable only by a newsroom domain transaction', TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER publication_changesets_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.publication_changesets
  FOR EACH ROW EXECUTE FUNCTION public.require_newsroom_changeset_transition();
CREATE TRIGGER publication_change_items_insert_guard
  BEFORE INSERT ON public.publication_change_items
  FOR EACH ROW EXECUTE FUNCTION public.require_newsroom_changeset_transition();
CREATE TRIGGER publication_reviews_insert_guard
  BEFORE INSERT ON public.publication_reviews
  FOR EACH ROW EXECUTE FUNCTION public.require_newsroom_changeset_transition();

CREATE OR REPLACE FUNCTION public.bump_publication_policy_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.publication_canonical_state
  SET policy_revision = policy_revision + 1, updated_at = now()
  WHERE singleton = true;
  RETURN NULL;
END;
$$;

CREATE TRIGGER publication_predicate_policy_revision
  AFTER INSERT OR UPDATE OR DELETE ON public.publication_predicate_policies
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_publication_policy_revision();
CREATE TRIGGER publication_source_policy_revision
  AFTER INSERT OR UPDATE OR DELETE ON public.publication_source_hosts
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_publication_policy_revision();

CREATE OR REPLACE FUNCTION public.newsroom_changeset_create(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_title text,
  p_rationale text,
  p_items jsonb,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_principal public.mcp_writer_principals%ROWTYPE;
  v_item jsonb;
  v_ordinal integer := 0;
  v_item_hash text;
  v_content_hash text;
  v_changeset_id uuid;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'changesets:write');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT * INTO v_principal FROM public.mcp_writer_principals
  WHERE subject = p_subject AND oauth_client_id = p_oauth_client_id;
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR length(p_title) NOT BETWEEN 2 AND 240
     OR length(p_rationale) NOT BETWEEN 10 AND 8000
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid changeset input' USING ERRCODE = '22023';
  END IF;
  v_content_hash := encode(extensions.digest(convert_to(p_items::text, 'UTF8'), 'sha256'), 'hex');
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'investigation_id', p_investigation_id, 'title', p_title,
    'rationale', p_rationale, 'content_sha256', v_content_hash
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'changeset_create'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  PERFORM set_config('newsroom.changeset_transition', 'allowed', true);
  INSERT INTO public.publication_changesets (
    investigation_id, title, rationale, created_by_editor_id, content_sha256
  ) VALUES (p_investigation_id, p_title, p_rationale, v_editor_id, v_content_hash)
  RETURNING id INTO v_changeset_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_ordinal := v_ordinal + 1;
    IF jsonb_typeof(v_item) <> 'object'
       OR v_item - ARRAY[
         'operation', 'subject_entity_id', 'predicate', 'object_entity_id',
         'object_value', 'assertion_kind', 'valid_from', 'valid_to',
         'evidence_version_id', 'evidence_locator', 'public_rendering',
         'supersedes_assertion_id'
       ]::text[] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'changeset item contains unknown fields' USING ERRCODE = '22023';
    END IF;
    IF coalesce(v_item->>'predicate', '') !~ '^[a-z][a-z0-9_]*$'
       OR NOT ((v_item->>'predicate') = ANY(v_principal.allowed_predicates)) THEN
      RAISE EXCEPTION 'predicate is not in the editor grant: %', v_item->>'predicate'
        USING ERRCODE = '42501';
    END IF;
    IF coalesce(v_item->'evidence_locator', '{}'::jsonb) = '{}'::jsonb
       OR length(coalesce(v_item->>'public_rendering', '')) NOT BETWEEN 10 AND 4000 THEN
      RAISE EXCEPTION 'each item requires an exact locator and bounded public rendering'
        USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.investigation_evidence_versions ev
      JOIN public.investigation_evidence e ON e.id = ev.evidence_id
      WHERE ev.id = (v_item->>'evidence_version_id')::uuid
        AND e.investigation_id = p_investigation_id
    ) THEN
      RAISE EXCEPTION 'evidence does not belong to the investigation' USING ERRCODE = '42501';
    END IF;
    v_item_hash := encode(extensions.digest(convert_to(v_item::text, 'UTF8'), 'sha256'), 'hex');
    INSERT INTO public.publication_change_items (
      changeset_id, ordinal, operation, subject_entity_id, predicate,
      object_entity_id, object_value, assertion_kind, valid_from, valid_to,
      evidence_version_id, evidence_locator, public_rendering,
      supersedes_assertion_id, item_sha256
    ) VALUES (
      v_changeset_id, v_ordinal, v_item->>'operation',
      (v_item->>'subject_entity_id')::uuid, v_item->>'predicate',
      nullif(v_item->>'object_entity_id', '')::uuid, v_item->'object_value',
      v_item->>'assertion_kind', nullif(v_item->>'valid_from', '')::timestamptz,
      nullif(v_item->>'valid_to', '')::timestamptz,
      (v_item->>'evidence_version_id')::uuid, v_item->'evidence_locator',
      v_item->>'public_rendering', nullif(v_item->>'supersedes_assertion_id', '')::uuid,
      v_item_hash
    );
  END LOOP;
  PERFORM set_config('newsroom.changeset_transition', '', true);
  v_response := jsonb_build_object(
    'changeset_id', v_changeset_id, 'status', 'draft',
    'item_count', v_ordinal, 'content_sha256', v_content_hash,
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'changeset_create', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'changeset_created', v_editor_id, p_oauth_client_id,
    p_request_id, 'changeset', v_changeset_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_changeset_preview(
  p_subject text,
  p_oauth_client_id text,
  p_changeset_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_changeset public.publication_changesets%ROWTYPE;
  v_canonical public.publication_canonical_state%ROWTYPE;
  v_item record;
  v_reasons jsonb := '[]'::jsonb;
  v_item_reasons jsonb;
  v_requires_review boolean := false;
  v_host text;
  v_preview_hash text;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'changesets:write');
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'changeset_id', p_changeset_id
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'changeset_preview'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_changeset FROM public.publication_changesets
  WHERE id = p_changeset_id FOR UPDATE;
  IF NOT FOUND OR v_changeset.status NOT IN ('draft', 'previewed', 'awaiting_review') THEN
    RAISE EXCEPTION 'changeset cannot be previewed in its current state' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_changeset.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT * INTO v_canonical FROM public.publication_canonical_state WHERE singleton = true FOR SHARE;

  FOR v_item IN
    SELECT ci.*, pp.direct_publish_eligible, pp.subject_kinds, pp.object_kinds,
           pp.policy_version, s.kind AS subject_kind, o.kind AS object_kind,
           ev.verification_state, ev.source_type, ev.source_uri,
           e.sensitivity, e.redistribution_policy
    FROM public.publication_change_items ci
    LEFT JOIN public.publication_predicate_policies pp ON pp.predicate = ci.predicate
    JOIN public.entities s ON s.id = ci.subject_entity_id
    LEFT JOIN public.entities o ON o.id = ci.object_entity_id
    JOIN public.investigation_evidence_versions ev ON ev.id = ci.evidence_version_id
    JOIN public.investigation_evidence e ON e.id = ev.evidence_id
    WHERE ci.changeset_id = p_changeset_id
    ORDER BY ci.ordinal
  LOOP
    v_item_reasons := '[]'::jsonb;
    v_host := lower(split_part(split_part(coalesce(v_item.source_uri, ''), '://', 2), '/', 1));
    IF v_item.policy_version IS NULL THEN
      v_item_reasons := v_item_reasons || '"undefined_predicate"'::jsonb;
    ELSIF NOT v_item.direct_publish_eligible THEN
      v_item_reasons := v_item_reasons || '"predicate_requires_review"'::jsonb;
    END IF;
    IF v_item.assertion_kind <> 'observation' THEN
      v_item_reasons := v_item_reasons || '"non_observational_assertion"'::jsonb;
    END IF;
    IF v_item.operation <> 'create' THEN
      v_item_reasons := v_item_reasons || '"correction_or_retraction"'::jsonb;
    END IF;
    IF v_item.verification_state <> 'verified' THEN
      v_item_reasons := v_item_reasons || '"evidence_not_verified"'::jsonb;
    END IF;
    IF v_item.sensitivity <> 'public' THEN
      v_item_reasons := v_item_reasons || '"non_public_evidence"'::jsonb;
    END IF;
    IF v_item.redistribution_policy = 'forbidden' THEN
      v_item_reasons := v_item_reasons || '"redistribution_forbidden"'::jsonb;
    END IF;
    IF v_host = '' OR NOT EXISTS (
      SELECT 1 FROM public.publication_source_hosts h
      WHERE h.source_type = v_item.source_type AND h.hostname = v_host AND h.enabled = true
    ) THEN
      v_item_reasons := v_item_reasons || '"source_host_not_allowlisted"'::jsonb;
    END IF;
    IF v_item.subject_kinds IS NOT NULL AND NOT (v_item.subject_kind = ANY(v_item.subject_kinds)) THEN
      v_item_reasons := v_item_reasons || '"subject_domain_mismatch"'::jsonb;
    END IF;
    IF v_item.object_entity_id IS NOT NULL AND v_item.object_kinds IS NOT NULL
       AND NOT (v_item.object_kind = ANY(v_item.object_kinds)) THEN
      v_item_reasons := v_item_reasons || '"object_range_mismatch"'::jsonb;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.entity_aliases a
      WHERE a.entity_id = v_item.subject_entity_id AND a.scheme NOT IN ('name', 'twitter_handle', 'website_domain')
    ) THEN
      v_item_reasons := v_item_reasons || '"subject_lacks_strong_identifier"'::jsonb;
    END IF;
    IF v_item.object_entity_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.entity_aliases a
      WHERE a.entity_id = v_item.object_entity_id AND a.scheme NOT IN ('name', 'twitter_handle', 'website_domain')
    ) THEN
      v_item_reasons := v_item_reasons || '"object_lacks_strong_identifier"'::jsonb;
    END IF;
    IF v_item.supersedes_assertion_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.publication_disputes d
      WHERE d.assertion_id = v_item.supersedes_assertion_id
        AND d.blocking = true AND d.state IN ('challenged', 'under_review')
    ) THEN
      v_item_reasons := v_item_reasons || '"blocking_dispute"'::jsonb;
    END IF;
    IF lower(v_item.public_rendering) ~ '\m(corrupt|criminal|fraud|dishonest|secretly|misconduct|bribe)\M'
       OR lower(v_item.public_rendering) ~ '\m(hidden control|conflict of interest)\M' THEN
      v_item_reasons := v_item_reasons || '"loaded_or_allegational_rendering"'::jsonb;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.evidence_verification_results r
      WHERE r.evidence_version_id = v_item.evidence_version_id
        AND r.check_type = 'locator_validation' AND r.passed = true
        AND r.input_sha256 = encode(extensions.digest(
          convert_to(v_item.evidence_locator::text, 'UTF8'), 'sha256'
        ), 'hex')
    ) THEN
      v_item_reasons := v_item_reasons || '"locator_not_validated"'::jsonb;
    END IF;
    IF jsonb_array_length(v_item_reasons) > 0 THEN
      v_requires_review := true;
      v_reasons := v_reasons || jsonb_build_array(jsonb_build_object(
        'ordinal', v_item.ordinal, 'predicate', v_item.predicate, 'reasons', v_item_reasons
      ));
    END IF;
  END LOOP;

  v_preview_hash := encode(extensions.digest(convert_to(
    v_changeset.content_sha256 || '|' || v_canonical.canonical_version::text || '|' ||
    v_canonical.policy_revision::text || '|' || v_reasons::text,
    'UTF8'
  ), 'sha256'), 'hex');
  PERFORM set_config('newsroom.changeset_transition', 'allowed', true);
  UPDATE public.publication_changesets SET
    status = CASE WHEN v_requires_review THEN 'awaiting_review' ELSE 'previewed' END,
    preview_sha256 = v_preview_hash,
    preview_canonical_version = v_canonical.canonical_version,
    preview_policy_revision = v_canonical.policy_revision,
    preview_reasons = v_reasons,
    requires_review = v_requires_review,
    updated_at = now()
  WHERE id = p_changeset_id;
  PERFORM set_config('newsroom.changeset_transition', '', true);
  v_response := jsonb_build_object(
    'changeset_id', p_changeset_id,
    'status', CASE WHEN v_requires_review THEN 'awaiting_review' ELSE 'previewed' END,
    'preview_sha256', v_preview_hash,
    'canonical_version', v_canonical.canonical_version,
    'policy_revision', v_canonical.policy_revision,
    'requires_review', v_requires_review,
    'reasons', v_reasons
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'changeset_preview', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_changeset.investigation_id, 'changeset_previewed', v_editor_id,
    p_oauth_client_id, p_request_id, 'changeset', p_changeset_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_review_record(
  p_subject text,
  p_oauth_client_id text,
  p_changeset_id uuid,
  p_decision text,
  p_notes text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reviewer_id uuid;
  v_changeset public.publication_changesets%ROWTYPE;
  v_review_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_reviewer_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'review:verify');
  SELECT * INTO v_changeset FROM public.publication_changesets WHERE id = p_changeset_id FOR UPDATE;
  IF NOT FOUND OR v_changeset.status <> 'awaiting_review'
     OR p_decision NOT IN ('approve', 'reject', 'changes_requested')
     OR length(p_notes) NOT BETWEEN 10 AND 8000
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid review request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_changeset.investigation_id, v_reviewer_id, ARRAY['owner', 'reviewer']
  );
  IF v_reviewer_id = v_changeset.created_by_editor_id THEN
    RAISE EXCEPTION 'reviewer must be a different principal' USING ERRCODE = '42501';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'changeset_id', p_changeset_id, 'decision', p_decision, 'notes', p_notes
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_reviewer_id AND operation = 'review_record'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  PERFORM set_config('newsroom.changeset_transition', 'allowed', true);
  INSERT INTO public.publication_reviews (
    changeset_id, reviewer_editor_id, decision, notes, preview_sha256
  ) VALUES (p_changeset_id, v_reviewer_id, p_decision, p_notes, v_changeset.preview_sha256)
  RETURNING id INTO v_review_id;
  IF p_decision = 'reject' THEN
    UPDATE public.publication_changesets SET status = 'rejected', updated_at = now()
    WHERE id = p_changeset_id;
  END IF;
  PERFORM set_config('newsroom.changeset_transition', '', true);
  v_response := jsonb_build_object(
    'review_id', v_review_id, 'changeset_id', p_changeset_id, 'decision', p_decision
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_reviewer_id, 'review_record', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_changeset.investigation_id, 'publication_review_recorded', v_reviewer_id,
    p_oauth_client_id, p_request_id, 'changeset', p_changeset_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_changeset_publish(
  p_subject text,
  p_oauth_client_id text,
  p_changeset_id uuid,
  p_preview_sha256 text,
  p_expected_canonical_version bigint,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_changeset public.publication_changesets%ROWTYPE;
  v_canonical public.publication_canonical_state%ROWTYPE;
  v_publisher_name text;
  v_item record;
  v_assertion_id uuid;
  v_assertion_ids uuid[] := '{}';
  v_new_version bigint;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'changesets:publish');
  IF length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'changeset_id', p_changeset_id, 'preview_sha256', p_preview_sha256,
    'expected_canonical_version', p_expected_canonical_version
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'changeset_publish'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_changeset FROM public.publication_changesets
  WHERE id = p_changeset_id FOR UPDATE;
  IF NOT FOUND OR v_changeset.status NOT IN ('previewed', 'awaiting_review') THEN
    RAISE EXCEPTION 'changeset is not publishable' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_changeset.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  IF v_changeset.preview_sha256 <> p_preview_sha256
     OR v_changeset.preview_canonical_version <> p_expected_canonical_version THEN
    RAISE EXCEPTION 'preview or canonical version changed; preview again' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_canonical FROM public.publication_canonical_state WHERE singleton = true FOR UPDATE;
  IF v_canonical.canonical_version <> p_expected_canonical_version
     OR v_canonical.policy_revision <> v_changeset.preview_policy_revision THEN
    RAISE EXCEPTION 'canonical data or publication policy changed; preview again' USING ERRCODE = '40001';
  END IF;
  IF v_changeset.requires_review AND NOT EXISTS (
    SELECT 1 FROM public.publication_reviews r
    WHERE r.changeset_id = p_changeset_id AND r.decision = 'approve'
      AND r.reviewer_editor_id <> v_changeset.created_by_editor_id
      AND r.preview_sha256 = v_changeset.preview_sha256
  ) THEN
    RAISE EXCEPTION 'independent approval is required' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.publication_change_items ci
    JOIN public.mcp_writer_principals mp
      ON mp.subject = p_subject AND mp.oauth_client_id = p_oauth_client_id
    WHERE ci.changeset_id = p_changeset_id
      AND NOT (ci.predicate = ANY(mp.allowed_predicates))
  ) THEN
    RAISE EXCEPTION 'publishing principal lacks one or more predicate grants'
      USING ERRCODE = '42501';
  END IF;
  SELECT public_name INTO v_publisher_name FROM public.editor_profiles WHERE id = v_editor_id;
  v_new_version := v_canonical.canonical_version + 1;
  PERFORM set_config('newsroom.publication_transition', 'allowed', true);
  PERFORM set_config('newsroom.changeset_transition', 'allowed', true);

  FOR v_item IN
    SELECT ci.*, pp.policy_version, ev.source_uri, ev.source_record_id,
           e.redistribution_policy
    FROM public.publication_change_items ci
    LEFT JOIN public.publication_predicate_policies pp ON pp.predicate = ci.predicate
    JOIN public.investigation_evidence_versions ev ON ev.id = ci.evidence_version_id
    JOIN public.investigation_evidence e ON e.id = ev.evidence_id
    WHERE ci.changeset_id = p_changeset_id ORDER BY ci.ordinal
  LOOP
    IF v_item.supersedes_assertion_id IS NOT NULL THEN
      UPDATE public.published_assertion_versions
      SET state = CASE WHEN v_item.operation = 'retract' THEN 'retracted' ELSE 'corrected' END
      WHERE id = v_item.supersedes_assertion_id AND state = 'published';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'superseded assertion is absent or no longer active' USING ERRCODE = '40001';
      END IF;
      UPDATE public.public_assertion_projections
      SET active = false, superseded_at = now()
      WHERE assertion_id = v_item.supersedes_assertion_id AND active = true;
    END IF;
    IF v_item.operation <> 'retract' THEN
      INSERT INTO public.published_assertion_versions (
        changeset_id, change_item_id, subject_entity_id, predicate,
        object_entity_id, object_value, assertion_kind, valid_from, valid_to,
        evidence_version_id, evidence_locator, public_rendering,
        supersedes_assertion_id, published_by_name, published_by_editor_id,
        policy_version, canonical_version
      ) VALUES (
        p_changeset_id, v_item.id, v_item.subject_entity_id, v_item.predicate,
        v_item.object_entity_id, v_item.object_value, v_item.assertion_kind,
        v_item.valid_from, v_item.valid_to, v_item.evidence_version_id,
        v_item.evidence_locator, v_item.public_rendering,
        v_item.supersedes_assertion_id, v_publisher_name, v_editor_id,
        coalesce(v_item.policy_version, 'undefined-review-gated'), v_new_version
      ) RETURNING id INTO v_assertion_id;
      INSERT INTO public.public_assertion_projections (
        assertion_id, subject_entity_id, predicate, object_entity_id,
        object_value, valid_from, valid_to, public_rendering, source_uri,
        source_record_id, evidence_locator, evidence_redistribution,
        publisher_name, policy_version, canonical_version, published_at
      ) VALUES (
        v_assertion_id, v_item.subject_entity_id, v_item.predicate,
        v_item.object_entity_id, v_item.object_value, v_item.valid_from,
        v_item.valid_to, v_item.public_rendering, v_item.source_uri,
        v_item.source_record_id, v_item.evidence_locator,
        v_item.redistribution_policy, v_publisher_name,
        coalesce(v_item.policy_version, 'undefined-review-gated'), v_new_version, now()
      );
      v_assertion_ids := array_append(v_assertion_ids, v_assertion_id);
    END IF;
  END LOOP;

  UPDATE public.publication_changesets
  SET status = 'published', publisher_name_snapshot = v_publisher_name,
      published_by_editor_id = v_editor_id, published_at = now(), updated_at = now()
  WHERE id = p_changeset_id;
  UPDATE public.publication_canonical_state
  SET canonical_version = v_new_version, last_changeset_id = p_changeset_id, updated_at = now()
  WHERE singleton = true;
  PERFORM set_config('newsroom.publication_transition', '', true);
  PERFORM set_config('newsroom.changeset_transition', '', true);
  v_response := jsonb_build_object(
    'changeset_id', p_changeset_id, 'status', 'published',
    'canonical_version', v_new_version, 'assertion_ids', to_jsonb(v_assertion_ids),
    'publisher_name', v_publisher_name
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'changeset_publish', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('changeset', p_changeset_id, 'changeset.published', v_response);
  PERFORM public.newsroom_append_audit(
    v_changeset.investigation_id, 'changeset_published', v_editor_id,
    p_oauth_client_id, p_request_id, 'changeset', p_changeset_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_dispute_create(
  p_subject text,
  p_oauth_client_id text,
  p_assertion_id uuid,
  p_reason text,
  p_evidence_uri text,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_investigation_id uuid;
  v_dispute_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'disputes:create');
  SELECT c.investigation_id INTO v_investigation_id
  FROM public.published_assertion_versions a
  JOIN public.publication_changesets c ON c.id = a.changeset_id
  WHERE a.id = p_assertion_id;
  PERFORM public.newsroom_require_membership(
    v_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF length(p_reason) NOT BETWEEN 20 AND 8000
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'dispute reason must contain 20-8000 characters' USING ERRCODE = '22023';
  END IF;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'assertion_id', p_assertion_id, 'reason', p_reason, 'evidence_uri', p_evidence_uri
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'dispute_create'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  INSERT INTO public.publication_disputes (
    assertion_id, created_by_editor_id, reason, evidence_uri
  ) VALUES (p_assertion_id, v_editor_id, p_reason, nullif(p_evidence_uri, ''))
  RETURNING id INTO v_dispute_id;
  v_response := jsonb_build_object(
    'dispute_id', v_dispute_id, 'assertion_id', p_assertion_id,
    'state', 'challenged', 'blocking', true
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'dispute_create', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('assertion', p_assertion_id, 'assertion.disputed', v_response);
  PERFORM public.newsroom_append_audit(
    v_investigation_id, 'assertion_disputed', v_editor_id, p_oauth_client_id,
    p_request_id, 'assertion', p_assertion_id, v_response
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_changeset_create(text, text, uuid, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_changeset_preview(text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_review_record(text, text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_changeset_publish(text, text, uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_dispute_create(text, text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.newsroom_changeset_create(text, text, uuid, text, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_changeset_preview(text, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_review_record(text, text, uuid, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_changeset_publish(text, text, uuid, text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_dispute_create(text, text, uuid, text, text, text, text) TO service_role;

COMMENT ON TABLE public.public_assertion_projections IS
  'The only public newsroom publication table. It contains rendered, signed-release-eligible projections, never private evidence bytes.';
COMMENT ON TABLE public.publication_source_hosts IS
  'Fail-closed authoritative host allowlist. No host is seeded automatically; owner review is required before low-risk direct publication.';
