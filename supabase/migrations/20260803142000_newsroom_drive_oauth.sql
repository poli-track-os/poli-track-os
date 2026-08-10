-- Google Drive OAuth is a two-step server ceremony: a one-use authorization
-- state is bound to PKCE material in Vault, then exact Picker selections are
-- independently validated before the connector becomes active.

ALTER TABLE public.connector_accounts
  ADD COLUMN oauth_material_reference text CHECK (
    oauth_material_reference IS NULL
    OR oauth_material_reference ~ '^vault://[A-Za-z0-9][A-Za-z0-9_-]{0,63}/poli-track/google-drive/[0-9a-f-]{36}/pkce/[1-9][0-9]{0,9}$'
  );

ALTER TABLE public.connector_accounts DROP CONSTRAINT connector_mode_material_check;
ALTER TABLE public.connector_accounts ADD CONSTRAINT connector_mode_material_check CHECK (
  (
    execution_mode = 'local_companion'
    AND local_root_id IS NOT NULL
    AND secret_reference IS NULL
    AND oauth_material_reference IS NULL
  ) OR (
    execution_mode = 'server'
    AND connector_type = 'google_drive'
    AND local_root_id IS NULL
    AND (
      (
        status = 'pending'
        AND oauth_state_sha256 IS NOT NULL
        AND oauth_pkce_challenge IS NOT NULL
        AND secret_reference IS NULL
      )
      OR (
        status = 'pending'
        AND oauth_state_sha256 IS NULL
        AND oauth_state_expires_at IS NULL
        AND oauth_pkce_challenge IS NULL
        AND oauth_material_reference IS NULL
        AND secret_reference IS NOT NULL
      )
      OR status = 'revoked'
      OR (status IN ('active', 'expired', 'error') AND secret_reference IS NOT NULL)
    )
  )
);

CREATE OR REPLACE FUNCTION public.newsroom_drive_oauth_material_attach(
  p_connector_id uuid,
  p_oauth_state text,
  p_material_reference text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_connector public.connector_accounts%ROWTYPE;
BEGIN
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR v_connector.connector_type <> 'google_drive'
     OR v_connector.execution_mode <> 'server' OR v_connector.status <> 'pending'
     OR v_connector.secret_reference IS NOT NULL
     OR v_connector.oauth_state_expires_at <= now()
     OR v_connector.oauth_state_sha256 IS DISTINCT FROM encode(
       extensions.digest(convert_to(p_oauth_state, 'UTF8'), 'sha256'), 'hex'
     )
     OR p_material_reference !~ (
       '^vault://[A-Za-z0-9][A-Za-z0-9_-]{0,63}/poli-track/google-drive/'
       || p_connector_id::text || '/pkce/[1-9][0-9]{0,9}$'
     ) THEN
    RAISE EXCEPTION 'invalid or expired Drive PKCE attachment' USING ERRCODE = '42501';
  END IF;
  IF v_connector.oauth_material_reference IS NOT NULL
     AND v_connector.oauth_material_reference <> p_material_reference THEN
    RAISE EXCEPTION 'Drive PKCE material was already attached' USING ERRCODE = '40001';
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    oauth_material_reference = coalesce(oauth_material_reference, p_material_reference),
    updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_oauth_material_attached',
    v_connector.created_by_editor_id, 'oauth-init', p_request_id,
    'connector', p_connector_id, jsonb_build_object('connector_id', p_connector_id)
  );
  RETURN jsonb_build_object(
    'connector_id', p_connector_id, 'status', 'pending',
    'oauth_material_reference', coalesce(v_connector.oauth_material_reference, p_material_reference)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_oauth_pending(p_oauth_state text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF coalesce(p_oauth_state, '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid Drive OAuth state' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'connector_id', id,
    'oauth_material_reference', oauth_material_reference,
    'oauth_pkce_challenge', oauth_pkce_challenge
  ) INTO v_result
  FROM public.connector_accounts
  WHERE connector_type = 'google_drive' AND execution_mode = 'server'
    AND status = 'pending' AND secret_reference IS NULL
    AND oauth_state_expires_at > now()
    AND oauth_state_sha256 = encode(
      extensions.digest(convert_to(p_oauth_state, 'UTF8'), 'sha256'), 'hex'
    );
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'invalid or expired Drive OAuth state' USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_secret_rotate(
  p_connector_id uuid,
  p_old_reference text,
  p_new_reference text,
  p_actor text DEFAULT 'drive-token-refresh'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_connector public.connector_accounts%ROWTYPE;
BEGIN
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR v_connector.connector_type <> 'google_drive'
     OR v_connector.execution_mode <> 'server'
     OR v_connector.status NOT IN ('pending', 'active', 'expired')
     OR v_connector.secret_reference IS DISTINCT FROM p_old_reference
     OR p_new_reference !~ (
       '^vault://[A-Za-z0-9][A-Za-z0-9_-]{0,63}/poli-track/google-drive/'
       || p_connector_id::text || '/tokens/[1-9][0-9]{0,9}$'
     ) OR length(coalesce(p_actor, '')) NOT BETWEEN 3 AND 120
     OR p_actor !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'invalid Drive secret rotation' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    secret_reference = p_new_reference,
    version = version + 1,
    updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_secret_rotated',
    v_connector.created_by_editor_id, p_actor, NULL,
    'connector', p_connector_id, jsonb_build_object('connector_id', p_connector_id)
  );
  RETURN jsonb_build_object('connector_id', p_connector_id, 'rotated', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_oauth_code_complete(
  p_connector_id uuid,
  p_oauth_state text,
  p_material_reference text,
  p_secret_reference text,
  p_provider_subject text,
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
  IF NOT FOUND OR v_connector.connector_type <> 'google_drive'
     OR v_connector.execution_mode <> 'server' OR v_connector.status <> 'pending'
     OR v_connector.secret_reference IS NOT NULL
     OR v_connector.oauth_state_expires_at <= now()
     OR v_connector.oauth_state_sha256 IS DISTINCT FROM encode(
       extensions.digest(convert_to(p_oauth_state, 'UTF8'), 'sha256'), 'hex'
     )
     OR v_connector.oauth_material_reference IS DISTINCT FROM p_material_reference
     OR p_secret_reference !~ (
       '^vault://[A-Za-z0-9][A-Za-z0-9_-]{0,63}/poli-track/google-drive/'
       || p_connector_id::text || '/tokens/[1-9][0-9]{0,9}$'
     )
     OR length(coalesce(p_provider_subject, '')) NOT BETWEEN 1 AND 255
     OR p_provider_subject ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid or expired Drive OAuth completion' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    secret_reference = p_secret_reference,
    oauth_material_reference = NULL,
    oauth_state_sha256 = NULL,
    oauth_state_expires_at = NULL,
    oauth_pkce_challenge = NULL,
    capabilities = capabilities || jsonb_build_object(
      'provider_subject_sha256', encode(
        extensions.digest(convert_to(p_provider_subject, 'UTF8'), 'sha256'), 'hex'
      ),
      'authorization_phase', 'picker_selection'
    ),
    version = version + 1,
    updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  v_response := jsonb_build_object(
    'connector_id', p_connector_id, 'status', 'pending',
    'authorization_phase', 'picker_selection'
  );
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_oauth_code_completed',
    v_connector.created_by_editor_id, 'oauth-callback', p_request_id,
    'connector', p_connector_id, v_response
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_picker_context(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id;
  IF NOT FOUND OR v_connector.connector_type <> 'google_drive'
     OR v_connector.execution_mode <> 'server' OR v_connector.status <> 'pending'
     OR v_connector.secret_reference IS NULL OR v_connector.oauth_state_sha256 IS NOT NULL
     OR v_connector.capabilities->>'authorization_phase' <> 'picker_selection' THEN
    RAISE EXCEPTION 'Drive connector is not awaiting Picker selection' USING ERRCODE = '42501';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']
  );
  IF v_connector.created_by_editor_id <> v_editor_id THEN
    RAISE EXCEPTION 'only the initiating editor can finish Drive authorization' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'connector_id', p_connector_id,
    'secret_reference', v_connector.secret_reference,
    'authorization_phase', 'picker_selection'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_drive_selection_complete(
  p_subject text,
  p_oauth_client_id text,
  p_connector_id uuid,
  p_selected_files jsonb,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_connector public.connector_accounts%ROWTYPE;
  v_file jsonb;
  v_ids text[];
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'connectors:write');
  SELECT * INTO v_connector FROM public.connector_accounts WHERE id = p_connector_id FOR UPDATE;
  IF NOT FOUND OR v_connector.connector_type <> 'google_drive'
     OR v_connector.execution_mode <> 'server' OR v_connector.status <> 'pending'
     OR v_connector.secret_reference IS NULL OR v_connector.oauth_state_sha256 IS NOT NULL
     OR v_connector.capabilities->>'authorization_phase' <> 'picker_selection'
     OR v_connector.created_by_editor_id <> v_editor_id
     OR jsonb_typeof(p_selected_files) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_selected_files) NOT BETWEEN 1 AND 100
     OR octet_length(p_selected_files::text) > 131072 THEN
    RAISE EXCEPTION 'invalid Drive Picker completion' USING ERRCODE = '42501';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_connector.investigation_id, v_editor_id, ARRAY['owner', 'editor']
  );
  FOR v_file IN SELECT value FROM jsonb_array_elements(p_selected_files)
  LOOP
    IF jsonb_typeof(v_file) <> 'object'
       OR v_file - ARRAY[
         'id', 'name', 'mime_type', 'version', 'modified_time', 'size_bytes', 'web_view_link'
       ]::text[] <> '{}'::jsonb
       OR length(coalesce(v_file->>'id', '')) NOT BETWEEN 1 AND 256
       OR coalesce(v_file->>'id', '') !~ '^[A-Za-z0-9_-]+$'
       OR length(coalesce(v_file->>'name', '')) NOT BETWEEN 1 AND 768
       OR v_file->>'name' ~ '[[:cntrl:]]'
       OR length(coalesce(v_file->>'mime_type', '')) NOT BETWEEN 3 AND 255
       OR coalesce(v_file->>'mime_type', '') = 'application/vnd.google-apps.folder'
       OR coalesce(v_file->>'version', '') !~ '^[1-9][0-9]{0,19}$'
       OR coalesce(v_file->>'modified_time', '') !~ '^[-0-9T:.+Z]+$'
       OR coalesce(v_file->>'web_view_link', '') !~ '^https://([A-Za-z0-9-]+\.)*google\.com/'
       OR v_file ? 'size_bytes' AND (
         jsonb_typeof(v_file->'size_bytes') <> 'number'
         OR (v_file->>'size_bytes')::numeric NOT BETWEEN 0 AND 1073741824
       ) THEN
      RAISE EXCEPTION 'invalid Drive Picker file metadata' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  SELECT array_agg(value->>'id' ORDER BY ordinal) INTO v_ids
  FROM jsonb_array_elements(p_selected_files) WITH ORDINALITY selected(value, ordinal);
  IF v_ids IS NULL OR cardinality(v_ids) <> (
    SELECT count(DISTINCT value->>'id')
    FROM jsonb_array_elements(p_selected_files) selected(value)
  ) THEN
    RAISE EXCEPTION 'Drive Picker selection contains duplicate files' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    selected_remote_ids = v_ids,
    status = 'active',
    capabilities = capabilities || jsonb_build_object(
      'authorization_phase', 'active',
      'selected_files', p_selected_files
    ),
    version = version + 1,
    updated_at = now()
  WHERE id = p_connector_id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  v_response := jsonb_build_object(
    'connector_id', p_connector_id,
    'status', 'active',
    'selected_remote_count', cardinality(v_ids)
  );
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_picker_selection_completed',
    v_editor_id, p_oauth_client_id, p_request_id,
    'connector', p_connector_id, v_response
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
    'authorization_phase', CASE
      WHEN status <> 'pending' THEN status
      WHEN secret_reference IS NULL THEN 'oauth_authorization'
      ELSE 'picker_selection'
    END,
    'selected_remote_count', cardinality(selected_remote_ids), 'watch_config', watch_config,
    'version', version, 'updated_at', updated_at
  ) ORDER BY created_at, id), '[]'::jsonb)) INTO v_result
  FROM public.connector_accounts WHERE investigation_id = p_investigation_id;
  RETURN v_result;
END;
$$;

DROP FUNCTION public.newsroom_connector_oauth_complete(uuid, text, text, text, text[], text);

REVOKE ALL ON FUNCTION public.newsroom_drive_oauth_material_attach(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_drive_oauth_pending(text)
  FROM PUBLIC, anon, authenticated, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_drive_oauth_code_complete(uuid,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_drive_picker_context(text,text,uuid)
  FROM PUBLIC, anon, authenticated, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_drive_selection_complete(text,text,uuid,jsonb,text)
  FROM PUBLIC, anon, authenticated, newsroom_worker;
REVOKE ALL ON FUNCTION public.newsroom_drive_secret_rotate(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.newsroom_drive_oauth_material_attach(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_oauth_pending(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_oauth_code_complete(uuid,text,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_picker_context(text,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_selection_complete(text,text,uuid,jsonb,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_secret_rotate(uuid,text,text,text)
  TO service_role, newsroom_worker;

COMMENT ON FUNCTION public.newsroom_drive_selection_complete(text,text,uuid,jsonb,text) IS
  'Activates Drive only from exact server-validated Picker metadata; provider tokens remain behind a Vault reference.';
