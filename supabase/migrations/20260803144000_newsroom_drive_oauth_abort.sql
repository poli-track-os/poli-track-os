-- Consume failed Google Drive OAuth ceremonies immediately so a provider
-- denial or callback failure cannot leave replayable state or PKCE material.

CREATE OR REPLACE FUNCTION public.newsroom_drive_oauth_abort(
  p_oauth_state text,
  p_reason text,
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
  IF coalesce(p_oauth_state, '') !~ '^[0-9a-f]{64}$'
     OR p_reason NOT IN ('provider_denied', 'invalid_callback', 'token_exchange_failed', 'callback_failed')
     OR p_request_id IS NOT NULL AND length(p_request_id) > 160 THEN
    RAISE EXCEPTION 'invalid Drive OAuth abort request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_connector FROM public.connector_accounts
  WHERE connector_type = 'google_drive' AND execution_mode = 'server'
    AND status = 'pending' AND secret_reference IS NULL
    AND oauth_state_sha256 = encode(
      extensions.digest(convert_to(p_oauth_state, 'UTF8'), 'sha256'), 'hex'
    )
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid or consumed Drive OAuth state' USING ERRCODE = '42501';
  END IF;
  v_response := jsonb_build_object(
    'connector_id', v_connector.id,
    'status', 'revoked',
    'oauth_material_reference', v_connector.oauth_material_reference
  );
  PERFORM set_config('newsroom.connector_mutation', 'allowed', true);
  UPDATE public.connector_accounts SET
    status = 'revoked',
    oauth_state_sha256 = NULL,
    oauth_state_expires_at = NULL,
    oauth_pkce_challenge = NULL,
    oauth_material_reference = NULL,
    capabilities = capabilities || jsonb_build_object('authorization_phase', 'aborted'),
    version = version + 1,
    updated_at = now()
  WHERE id = v_connector.id;
  PERFORM set_config('newsroom.connector_mutation', '', true);
  PERFORM public.newsroom_append_audit(
    v_connector.investigation_id, 'connector_oauth_aborted',
    v_connector.created_by_editor_id, 'oauth-callback', p_request_id,
    'connector', v_connector.id,
    jsonb_build_object('connector_id', v_connector.id, 'reason', p_reason)
  );
  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_drive_oauth_abort(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.newsroom_drive_oauth_abort(text,text,text) FROM anon, authenticated, newsroom_worker;
GRANT EXECUTE ON FUNCTION public.newsroom_drive_oauth_abort(text,text,text) TO service_role;
