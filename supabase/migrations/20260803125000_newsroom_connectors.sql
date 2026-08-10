-- Least-privilege connector authorization and deterministic two-phase sync.

ALTER TABLE public.connector_accounts DROP CONSTRAINT connector_accounts_check;
ALTER TABLE public.connector_accounts DROP CONSTRAINT connector_accounts_check1;
ALTER TABLE public.connector_accounts
  ADD COLUMN display_name text NOT NULL DEFAULT '' CHECK (length(display_name) <= 160),
  ADD COLUMN oauth_state_sha256 text CHECK (oauth_state_sha256 IS NULL OR oauth_state_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN oauth_state_expires_at timestamptz,
  ADD COLUMN oauth_pkce_challenge text CHECK (
    oauth_pkce_challenge IS NULL OR oauth_pkce_challenge ~ '^[A-Za-z0-9_-]{43,128}$'
  ),
  ADD COLUMN selected_remote_ids text[] NOT NULL DEFAULT '{}',
  ADD COLUMN watch_config jsonb NOT NULL DEFAULT '{"enabled":false}'::jsonb CHECK (jsonb_typeof(watch_config) = 'object'),
  ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN revoked_at timestamptz,
  ADD CONSTRAINT connector_mode_material_check CHECK (
    (execution_mode = 'local_companion' AND local_root_id IS NOT NULL AND secret_reference IS NULL)
    OR (execution_mode = 'server' AND local_root_id IS NULL AND (
      (status = 'pending' AND oauth_state_sha256 IS NOT NULL
        AND oauth_pkce_challenge IS NOT NULL AND secret_reference IS NULL)
      OR status = 'revoked'
      OR (status IN ('active', 'expired', 'error') AND secret_reference IS NOT NULL)
    ))
  ),
  ADD CONSTRAINT connector_server_provider_check CHECK (
    execution_mode <> 'server' OR connector_type = 'google_drive'
  ),
  ADD CONSTRAINT connector_selected_ids_limit CHECK (cardinality(selected_remote_ids) <= 500);

CREATE OR REPLACE FUNCTION public.protect_connector_account_credentials()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'connector accounts are revoked, never deleted' USING ERRCODE = '55000';
  END IF;
  IF current_setting('newsroom.connector_mutation', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'connector accounts are writable only by connector domain transactions'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  IF NEW.investigation_id <> OLD.investigation_id
     OR NEW.connector_type <> OLD.connector_type
     OR NEW.execution_mode <> OLD.execution_mode
     OR NEW.created_by_editor_id <> OLD.created_by_editor_id
     OR NEW.local_root_id IS DISTINCT FROM OLD.local_root_id THEN
    RAISE EXCEPTION 'connector identity and local root are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER connector_account_credentials_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.connector_accounts
  FOR EACH ROW EXECUTE FUNCTION public.protect_connector_account_credentials();

CREATE TRIGGER sync_plan_items_immutable
  BEFORE UPDATE OR DELETE ON public.sync_plan_items
  FOR EACH ROW EXECUTE FUNCTION public.prevent_newsroom_immutable_mutation();

CREATE OR REPLACE FUNCTION public.require_sync_plan_item_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('newsroom.sync_plan_write', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'sync plan items are writable only by sync planning transactions'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sync_plan_items_insert_guard
  BEFORE INSERT ON public.sync_plan_items
  FOR EACH ROW EXECUTE FUNCTION public.require_sync_plan_item_insert();

CREATE OR REPLACE FUNCTION public.protect_sync_plan()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sync plans are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_setting('newsroom.sync_plan_write', true) IS DISTINCT FROM 'allowed' THEN
      RAISE EXCEPTION 'sync plans are writable only by sync planning transactions'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.connector_account_id <> OLD.connector_account_id
     OR NEW.direction <> OLD.direction OR NEW.plan_hash <> OLD.plan_hash
     OR NEW.summary <> OLD.summary OR NEW.requested_permissions <> OLD.requested_permissions
     OR NEW.estimated_bytes <> OLD.estimated_bytes OR NEW.expires_at <> OLD.expires_at
     OR NEW.created_by_editor_id <> OLD.created_by_editor_id OR NEW.created_at <> OLD.created_at
     OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
     OR current_setting('newsroom.sync_plan_consume', true) IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION 'sync plans are immutable except for one guarded consumption' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sync_plans_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.sync_plans
  FOR EACH ROW EXECUTE FUNCTION public.protect_sync_plan();

CREATE OR REPLACE FUNCTION public.newsroom_connector_authorize(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_connector_type text,
  p_execution_mode text,
  p_pkce_code_challenge text,
  p_display_name text,
  p_local_root_id text,
  p_selected_remote_ids text[],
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
  v_connector_id uuid;
  v_state text;
  v_status text;
  v_capabilities jsonb;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  SELECT encryption_mode INTO v_mode FROM public.investigations WHERE id = p_investigation_id;
  IF p_connector_type NOT IN ('google_drive', 'obsidian', 'zotero')
     OR p_execution_mode NOT IN ('server', 'local_companion')
     OR length(p_display_name) NOT BETWEEN 1 AND 160
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR cardinality(coalesce(p_selected_remote_ids, '{}')) > 500 THEN
    RAISE EXCEPTION 'invalid connector authorization request' USING ERRCODE = '22023';
  END IF;
  IF p_connector_type IN ('obsidian', 'zotero') AND p_execution_mode <> 'local_companion' THEN
    RAISE EXCEPTION 'Obsidian and Zotero use the local companion in this release' USING ERRCODE = '0A000';
  END IF;
  IF v_mode = 'end_to_end' AND p_execution_mode <> 'local_companion' THEN
    RAISE EXCEPTION 'E2EE connectors must execute in the local companion' USING ERRCODE = '0A000';
  END IF;
  IF p_execution_mode = 'local_companion' AND coalesce(p_local_root_id, '') !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RAISE EXCEPTION 'local connector requires an opaque paired root identifier' USING ERRCODE = '22023';
  END IF;
  IF p_execution_mode = 'server' AND p_local_root_id IS NOT NULL THEN
    RAISE EXCEPTION 'server connector cannot receive a local root identifier' USING ERRCODE = '22023';
  END IF;
  IF (p_execution_mode = 'server' AND coalesce(p_pkce_code_challenge, '') !~ '^[A-Za-z0-9_-]{43,128}$')
     OR (p_execution_mode = 'local_companion' AND p_pkce_code_challenge IS NOT NULL) THEN
    RAISE EXCEPTION 'server OAuth requires an S256 PKCE challenge retained by the initiating client'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(coalesce(p_selected_remote_ids, '{}')) item
    WHERE length(item) NOT BETWEEN 1 AND 1024 OR item ~ '[[:cntrl:]]'
  ) THEN
    RAISE EXCEPTION 'invalid selected remote identifier' USING ERRCODE = '22023';
  END IF;

  v_capabilities := CASE p_connector_type
    WHEN 'google_drive' THEN jsonb_build_object(
      'oauth_scopes', jsonb_build_array('https://www.googleapis.com/auth/drive.file'),
      'selected_only', true, 'managed_push_folder', 'Poli-Track',
      'deletion_mode', 'tombstone_only', 'revision_conflicts', 'stop'
    )
    WHEN 'obsidian' THEN jsonb_build_object(
      'allowed_extensions', jsonb_build_array('.md', '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.csv', '.json'),
      'denied_paths', jsonb_build_array('.obsidian', 'hidden', 'symlink', 'device'),
      'managed_push_folder', 'Poli-Track', 'deletion_mode', 'tombstone_only'
    )
    ELSE jsonb_build_object(
      'api_version', 3, 'transport', 'loopback', 'maximum_concurrency', 4,
      'managed_push_collection', 'Poli-Track', 'deletion_mode', 'tombstone_only',
      'version_conflicts', 'stop'
    )
  END;
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'investigation_id', p_investigation_id, 'connector_type', p_connector_type,
    'execution_mode', p_execution_mode, 'pkce_code_challenge', p_pkce_code_challenge,
    'display_name', p_display_name,
    'local_root_id', p_local_root_id,
    'selected_remote_ids', to_jsonb(coalesce(p_selected_remote_ids, '{}'))
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'connector_authorize'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  v_state := encode(extensions.gen_random_bytes(32), 'hex');
  v_status := CASE WHEN p_execution_mode = 'server' THEN 'pending' ELSE 'active' END;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  INSERT INTO public.connector_accounts (
    investigation_id, connector_type, execution_mode, display_name,
    local_root_id, status, capabilities, selected_remote_ids,
    oauth_state_sha256, oauth_state_expires_at, oauth_pkce_challenge, created_by_editor_id
  ) VALUES (
    p_investigation_id, p_connector_type, p_execution_mode, p_display_name,
    CASE WHEN p_execution_mode = 'local_companion' THEN p_local_root_id ELSE NULL END,
    v_status, v_capabilities, coalesce(p_selected_remote_ids, '{}'),
    CASE WHEN p_execution_mode = 'server' THEN encode(extensions.digest(convert_to(v_state, 'UTF8'), 'sha256'), 'hex') END,
    CASE WHEN p_execution_mode = 'server' THEN now() + interval '10 minutes' END,
    CASE WHEN p_execution_mode = 'server' THEN p_pkce_code_challenge END,
    v_editor_id
  ) RETURNING id INTO v_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  v_response := jsonb_build_object(
    'connector_id', v_connector_id, 'connector_type', p_connector_type,
    'execution_mode', p_execution_mode, 'status', v_status,
    'capabilities', v_capabilities, 'oauth_state',
    CASE WHEN p_execution_mode = 'server' THEN v_state ELSE NULL END,
    'oauth_expires_at', CASE WHEN p_execution_mode = 'server' THEN now() + interval '10 minutes' ELSE NULL END,
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'connector_authorize', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    p_investigation_id, 'connector_authorization_started', v_editor_id,
    p_oauth_client_id, p_request_id, 'connector', v_connector_id,
    v_response - 'oauth_state'
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_connector_oauth_complete(
  p_connector_id uuid,
  p_oauth_state text,
  p_secret_reference text,
  p_provider_subject text,
  p_selected_remote_ids text[],
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_connector public.connector_accounts%ROWTYPE;
  v_response jsonb;
BEGIN
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR v_connector.execution_mode <> 'server' OR v_connector.status <> 'pending'
     OR v_connector.oauth_state_expires_at <= now()
     OR v_connector.oauth_state_sha256 <> encode(extensions.digest(convert_to(p_oauth_state, 'UTF8'), 'sha256'), 'hex')
     OR p_secret_reference !~ '^vault://[A-Za-z0-9._/-]{8,512}$'
     OR length(p_provider_subject) NOT BETWEEN 1 AND 255
     OR cardinality(coalesce(p_selected_remote_ids, '{}')) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid or expired connector authorization completion' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    secret_reference = p_secret_reference, status = 'active',
    oauth_state_sha256 = NULL, oauth_state_expires_at = NULL,
    oauth_pkce_challenge = NULL,
    selected_remote_ids = p_selected_remote_ids,
    capabilities = capabilities || jsonb_build_object('provider_subject_sha256', encode(
      extensions.digest(convert_to(p_provider_subject, 'UTF8'), 'sha256'), 'hex'
    )), version = version + 1, updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  v_response := jsonb_build_object('connector_id', p_connector_id, 'status', 'active');
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_authorized', v_connector.created_by_editor_id,
    'oauth-callback', p_request_id, 'connector', p_connector_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_connector_list(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  SELECT jsonb_build_object('accounts', coalesce(jsonb_agg(jsonb_build_object(
    'connector_id', id, 'connector_type', connector_type, 'execution_mode', execution_mode,
    'display_name', display_name, 'status', status, 'capabilities', capabilities,
    'selected_remote_count', cardinality(selected_remote_ids), 'watch_config', watch_config,
    'version', version, 'updated_at', updated_at
  ) ORDER BY created_at, id), '[]'::jsonb)) INTO v_result
  FROM public.connector_accounts WHERE investigation_id = p_investigation_id;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_connector_job_create(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid,
  p_operation text,
  p_input jsonb,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
  v_job_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:read');
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR SHARE;
  IF NOT FOUND OR v_connector.status <> 'active' OR p_operation <> 'browse'
     OR jsonb_typeof(p_input) <> 'object' OR octet_length(p_input::text) > 32768
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid connector job request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'connector_id', p_connector_id, 'operation', p_operation, 'input', p_input
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'connector_browse'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (
    v_connector.investigation_id, v_editor_id, 'connector_browse',
    jsonb_build_object(
      'connector_id', p_connector_id, 'execution_mode', v_connector.execution_mode,
      'query', p_input
    ), p_idempotency_key
  ) ON CONFLICT (owner_editor_id, job_type, idempotency_key) DO UPDATE
    SET updated_at = public.newsroom_jobs.updated_at
  RETURNING id INTO v_job_id;
  v_response := jsonb_build_object(
    'job_id', v_job_id, 'state', 'created',
    'execution_mode', v_connector.execution_mode, 'connector_id', p_connector_id
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'connector_browse', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job_id, 'connector.browse_requested', v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_browse_requested', v_editor_id,
    p_oauth_client_id, p_request_id, 'connector', p_connector_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_sync_plan_create(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid,
  p_direction text,
  p_items jsonb,
  p_requested_permissions text[],
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
  v_investigation_slug text;
  v_item jsonb;
  v_ordinal integer := 0;
  v_plan_id uuid;
  v_plan_hash text;
  v_summary jsonb;
  v_estimated_bytes bigint;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = p_connector_id FOR SHARE;
  SELECT slug INTO v_investigation_slug FROM public.investigations
  WHERE id = v_connector.investigation_id;
  IF NOT FOUND OR v_connector.status <> 'active' OR p_direction NOT IN ('pull', 'push')
     OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 500
     OR cardinality(coalesce(p_requested_permissions, '{}')) > 10
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid sync plan request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  IF v_connector.connector_type = 'google_drive' AND NOT (
    coalesce(p_requested_permissions, '{}') <@ ARRAY['https://www.googleapis.com/auth/drive.file']::text[]
  ) THEN RAISE EXCEPTION 'Drive sync exceeds drive.file' USING ERRCODE = '42501'; END IF;
  IF v_connector.connector_type = 'obsidian' AND NOT (
    coalesce(p_requested_permissions, '{}') <@ ARRAY['filesystem:selected-root']::text[]
  ) THEN RAISE EXCEPTION 'Obsidian sync exceeds the selected root' USING ERRCODE = '42501'; END IF;
  IF v_connector.connector_type = 'zotero' AND NOT (
    coalesce(p_requested_permissions, '{}') <@ ARRAY['library:read', 'collection:write-managed']::text[]
  ) THEN RAISE EXCEPTION 'Zotero sync exceeds managed collection access' USING ERRCODE = '42501'; END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_ordinal := v_ordinal + 1;
    IF jsonb_typeof(v_item) <> 'object' OR v_item - ARRAY[
      'action', 'remote_id', 'local_object_type', 'local_object_id',
      'remote_revision', 'byte_size', 'detail'
    ]::text[] <> '{}'::jsonb
       OR coalesce(v_item->>'action', '') NOT IN ('add', 'update', 'unchanged', 'conflict', 'tombstone')
       OR length(coalesce(v_item->>'remote_id', '')) NOT BETWEEN 1 AND 1024
       OR coalesce((v_item->>'byte_size')::bigint, -1) NOT BETWEEN 0 AND 1073741824
       OR jsonb_typeof(coalesce(v_item->'detail', '{}'::jsonb)) <> 'object' THEN
      RAISE EXCEPTION 'invalid sync plan item %', v_ordinal USING ERRCODE = '22023';
    END IF;
    IF p_direction = 'push' AND (
      v_item->>'action' = 'tombstone'
      OR coalesce((v_item->'detail'->>'managed_destination')::boolean, false) <> true
      OR coalesce(v_item->>'local_object_type', '') NOT IN ('note', 'evidence', 'diagram', 'dossier')
      OR coalesce(v_item->>'local_object_id', '') !~ '^[0-9a-fA-F-]{36}$'
    ) THEN RAISE EXCEPTION 'push is limited to managed destinations and never propagates deletions' USING ERRCODE = '42501'; END IF;
    IF v_connector.connector_type = 'obsidian' AND (
      v_item->>'remote_id' ~ '(^/|\\|(^|/)\.\.(/|$)|(^|/)\.[^/]+|(^|/)\.obsidian(/|$)|[[:cntrl:]])'
      OR (p_direction = 'push' AND v_item->>'remote_id' NOT LIKE 'Poli-Track/' || v_investigation_slug || '/%')
    ) THEN RAISE EXCEPTION 'Obsidian path escapes the managed investigation root' USING ERRCODE = '42501'; END IF;
  END LOOP;

  v_plan_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'connector_id', p_connector_id, 'connector_version', v_connector.version,
    'direction', p_direction, 'items', p_items,
    'requested_permissions', to_jsonb(coalesce(p_requested_permissions, '{}')),
    'cursor', v_connector.cursor
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT coalesce(sum((value->>'byte_size')::bigint), 0) INTO v_estimated_bytes
  FROM jsonb_array_elements(p_items);
  SELECT jsonb_build_object(
    'additions', count(*) FILTER (WHERE value->>'action' = 'add'),
    'updates', count(*) FILTER (WHERE value->>'action' = 'update'),
    'unchanged', count(*) FILTER (WHERE value->>'action' = 'unchanged'),
    'conflicts', count(*) FILTER (WHERE value->>'action' = 'conflict'),
    'tombstones', count(*) FILTER (WHERE value->>'action' = 'tombstone'),
    'item_count', count(*)
  ) INTO v_summary FROM jsonb_array_elements(p_items);
  v_request_hash := v_plan_hash;
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'sync_plan'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  PERFORM set_config('newsroom.sync_plan_write', 'allowed', true);
  INSERT INTO public.sync_plans (
    connector_account_id, direction, plan_hash, summary,
    requested_permissions, estimated_bytes, expires_at, created_by_editor_id
  ) VALUES (
    p_connector_id, p_direction, v_plan_hash, v_summary,
    coalesce(p_requested_permissions, '{}'), v_estimated_bytes,
    now() + interval '10 minutes', v_editor_id
  ) RETURNING id INTO v_plan_id;
  INSERT INTO public.sync_plan_items (
    sync_plan_id, action, remote_id, local_object_type, local_object_id,
    remote_revision, byte_size, detail
  ) SELECT
    v_plan_id, value->>'action', value->>'remote_id', value->>'local_object_type',
    nullif(value->>'local_object_id', '')::uuid, value->>'remote_revision',
    (value->>'byte_size')::bigint, coalesce(value->'detail', '{}'::jsonb)
  FROM jsonb_array_elements(p_items);
  PERFORM set_config('newsroom.sync_plan_write', '', true);
  v_response := jsonb_build_object(
    'plan_id', v_plan_id, 'plan_hash', v_plan_hash, 'direction', p_direction,
    'summary', v_summary, 'items', p_items,
    'requested_permissions', to_jsonb(coalesce(p_requested_permissions, '{}')),
    'estimated_bytes', v_estimated_bytes, 'expires_at', now() + interval '10 minutes',
    'idempotent_replay', false
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'sync_plan', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'sync_plan_created', v_editor_id,
    p_oauth_client_id, p_request_id, 'sync_plan', v_plan_id,
    v_response - 'items'
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_sync_run(
  p_subject text,
  p_oauth_client_id text,
  p_plan_id uuid,
  p_plan_hash text,
  p_confirmation boolean,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_plan public.sync_plans%ROWTYPE;
  v_connector public.connector_accounts%ROWTYPE;
  v_job_id uuid;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'plan_id', p_plan_id, 'plan_hash', p_plan_hash, 'confirmation', p_confirmation
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'sync_run'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  SELECT * INTO v_plan FROM public.sync_plans WHERE id = p_plan_id FOR UPDATE;
  IF NOT FOUND OR NOT p_confirmation OR v_plan.plan_hash <> p_plan_hash
     OR v_plan.expires_at <= now() OR v_plan.consumed_at IS NOT NULL
     OR v_plan.created_by_editor_id <> v_editor_id THEN
    RAISE EXCEPTION 'sync plan is absent, changed, expired, consumed, or unconfirmed' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE id = v_plan.connector_account_id FOR SHARE;
  IF v_connector.status <> 'active' THEN RAISE EXCEPTION 'connector is not active' USING ERRCODE = '42501'; END IF;
  PERFORM public.newsroom_require_membership(v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  PERFORM set_config('newsroom.sync_plan_consume', 'allowed', true);
  UPDATE public.sync_plans SET consumed_at = now() WHERE id = p_plan_id;
  PERFORM set_config('newsroom.sync_plan_consume', '', true);
  INSERT INTO public.newsroom_jobs (
    investigation_id, owner_editor_id, job_type, input, idempotency_key
  ) VALUES (
    v_connector.investigation_id, v_editor_id, 'connector_sync',
    jsonb_build_object(
      'plan_id', p_plan_id, 'plan_hash', p_plan_hash,
      'connector_id', v_connector.id, 'connector_type', v_connector.connector_type,
      'execution_mode', v_connector.execution_mode, 'direction', v_plan.direction
    ), p_idempotency_key
  ) RETURNING id INTO v_job_id;
  v_response := jsonb_build_object(
    'job_id', v_job_id, 'state', 'created', 'plan_id', p_plan_id,
    'plan_hash', p_plan_hash, 'execution_mode', v_connector.execution_mode
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'sync_run', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('job', v_job_id, 'connector.sync_requested', v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'sync_run_confirmed', v_editor_id,
    p_oauth_client_id, p_request_id, 'sync_plan', p_plan_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_sync_watch_set(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid,
  p_enabled boolean,
  p_interval_seconds integer,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR v_connector.status <> 'active' OR p_interval_seconds NOT BETWEEN 60 AND 86400
     OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid sync watch request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'connector_id', p_connector_id, 'enabled', p_enabled,
    'interval_seconds', p_interval_seconds
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'sync_watch_set'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    watch_config = jsonb_build_object('enabled', p_enabled, 'interval_seconds', p_interval_seconds),
    version = version + 1, updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  v_response := jsonb_build_object(
    'connector_id', p_connector_id, 'enabled', p_enabled,
    'interval_seconds', p_interval_seconds, 'version', v_connector.version + 1
  );
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'sync_watch_set', p_idempotency_key, v_request_hash, v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'sync_watch_changed', v_editor_id,
    p_oauth_client_id, p_request_id, 'connector', p_connector_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_connector_disconnect(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
  v_response jsonb;
  v_request_hash text;
  v_existing public.newsroom_idempotency_records%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR length(p_idempotency_key) NOT BETWEEN 16 AND 128 THEN
    RAISE EXCEPTION 'invalid connector disconnect request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.newsroom_require_membership(v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  v_request_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'connector_id', p_connector_id
  )::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.newsroom_idempotency_records
  WHERE editor_profile_id = v_editor_id AND operation = 'connector_disconnect'
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_sha256 <> v_request_hash THEN
      RAISE EXCEPTION 'idempotency key was used for different content' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    status = 'revoked', revoked_at = coalesce(revoked_at, now()),
    watch_config = '{"enabled":false}'::jsonb, version = version + 1, updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  v_response := jsonb_build_object('connector_id', p_connector_id, 'status', 'revoked');
  INSERT INTO public.newsroom_idempotency_records (
    editor_profile_id, operation, idempotency_key, request_sha256, response
  ) VALUES (v_editor_id, 'connector_disconnect', p_idempotency_key, v_request_hash, v_response);
  INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
  VALUES ('connector', p_connector_id, 'connector.credential_revocation_requested', v_response);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_revoked', v_editor_id,
    p_oauth_client_id, p_request_id, 'connector', p_connector_id, v_response
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_connector_authorize(text, text, uuid, text, text, text, text, text, text[], text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_connector_oauth_complete(uuid, text, text, text, text[], text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_connector_list(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_connector_job_create(text, text, uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_sync_plan_create(text, text, uuid, text, jsonb, text[], text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_sync_run(text, text, uuid, text, boolean, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_sync_watch_set(text, text, uuid, boolean, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_connector_disconnect(text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_connector_authorize(text, text, uuid, text, text, text, text, text, text[], text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_connector_oauth_complete(uuid, text, text, text, text[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_connector_list(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_connector_job_create(text, text, uuid, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_sync_plan_create(text, text, uuid, text, jsonb, text[], text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_sync_run(text, text, uuid, text, boolean, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_sync_watch_set(text, text, uuid, boolean, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_connector_disconnect(text, text, uuid, text, text) TO service_role;

COMMENT ON FUNCTION public.newsroom_sync_plan_create(text, text, uuid, text, jsonb, text[], text, text) IS
  'Creates a stable, bounded, expiring preview. Push is managed-destination-only and tombstones never propagate as deletions.';
COMMENT ON FUNCTION public.newsroom_connector_oauth_complete(uuid, text, text, text, text[], text) IS
  'OAuth callback boundary. Stores only a Vault reference and a provider-subject hash, never provider tokens.';
