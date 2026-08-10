-- One-use Vault data-key allocations for server-searchable evidence.

CREATE TABLE public.evidence_key_allocations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         uuid NOT NULL REFERENCES public.investigations(id) ON DELETE RESTRICT,
  editor_profile_id         uuid NOT NULL REFERENCES public.editor_profiles(id) ON DELETE RESTRICT,
  encryption_context       uuid NOT NULL UNIQUE,
  envelope_format          text NOT NULL DEFAULT 'poli-aes256-gcm-v1'
                           CHECK (envelope_format = 'poli-aes256-gcm-v1'),
  wrapped_key_ref          text CHECK (
                             wrapped_key_ref IS NULL OR (
                               length(wrapped_key_ref) BETWEEN 32 AND 1024
                               AND wrapped_key_ref ~ '^vault:v[1-9][0-9]*:[A-Za-z0-9_+/=-]+$'
                             )
                           ),
  status                   text NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'ready', 'consumed')),
  idempotency_key          text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  expires_at               timestamptz NOT NULL,
  consumed_at              timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (editor_profile_id, idempotency_key),
  CHECK ((status = 'pending') = (wrapped_key_ref IS NULL)),
  CHECK ((status = 'consumed') = (consumed_at IS NOT NULL))
);

CREATE INDEX evidence_key_allocations_expiry_idx
  ON public.evidence_key_allocations (expires_at, status)
  WHERE status <> 'consumed';

ALTER TABLE public.evidence_key_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_key_allocations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.evidence_key_allocations FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.protect_evidence_key_allocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'evidence key allocations are append-only' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_setting('newsroom.evidence_key_prepare', true) IS DISTINCT FROM 'allowed' THEN
      RAISE EXCEPTION 'evidence key allocations require the key preparation service'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['wrapped_key_ref', 'status', 'consumed_at', 'updated_at']::text[])
       IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['wrapped_key_ref', 'status', 'consumed_at', 'updated_at']::text[])
     OR (
       current_setting('newsroom.evidence_key_complete', true) IS DISTINCT FROM 'allowed'
       AND current_setting('newsroom.evidence_key_consume', true) IS DISTINCT FROM 'allowed'
     )
     OR (OLD.status = 'pending' AND NEW.status NOT IN ('ready', 'consumed'))
     OR (OLD.status = 'ready' AND NEW.status <> 'consumed')
     OR OLD.status = 'consumed' THEN
    RAISE EXCEPTION 'invalid evidence key allocation transition' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER evidence_key_allocations_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.evidence_key_allocations
  FOR EACH ROW EXECUTE FUNCTION public.protect_evidence_key_allocation();

CREATE OR REPLACE FUNCTION public.newsroom_evidence_key_prepare_begin(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_allocation public.evidence_key_allocations%ROWTYPE;
  v_response jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:write');
  PERFORM public.newsroom_require_membership(p_investigation_id, v_editor_id, ARRAY['owner', 'editor']);
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 16 AND 128
     OR NOT EXISTS (
       SELECT 1 FROM public.investigations
       WHERE id = p_investigation_id AND encryption_mode = 'server_searchable'
         AND status = 'active'
     ) THEN
    RAISE EXCEPTION 'invalid server-searchable key allocation request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_allocation FROM public.evidence_key_allocations
  WHERE editor_profile_id = v_editor_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    IF v_allocation.investigation_id <> p_investigation_id THEN
      RAISE EXCEPTION 'idempotency key was used for another investigation' USING ERRCODE = '23505';
    END IF;
  ELSE
    PERFORM set_config('newsroom.evidence_key_prepare', 'allowed', true);
    INSERT INTO public.evidence_key_allocations (
      investigation_id, editor_profile_id, encryption_context,
      idempotency_key, expires_at
    ) VALUES (
      p_investigation_id, v_editor_id, gen_random_uuid(),
      p_idempotency_key, now() + interval '10 minutes'
    ) RETURNING * INTO v_allocation;
    PERFORM set_config('newsroom.evidence_key_prepare', '', true);
    PERFORM public.newsroom_append_audit(
      p_investigation_id, 'evidence_key_allocation_created', v_editor_id,
      p_oauth_client_id, p_request_id, 'evidence_key_allocation', v_allocation.id,
      jsonb_build_object(
        'envelope_format', v_allocation.envelope_format,
        'encryption_context', v_allocation.encryption_context,
        'expires_at', v_allocation.expires_at
      )
    );
  END IF;
  v_response := jsonb_build_object(
    'allocation_id', v_allocation.id,
    'encryption_context', v_allocation.encryption_context,
    'envelope_format', v_allocation.envelope_format,
    'wrapped_key_ref', v_allocation.wrapped_key_ref,
    'status', v_allocation.status,
    'expires_at', v_allocation.expires_at
  );
  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_evidence_key_prepare_complete(
  p_subject text,
  p_oauth_client_id text,
  p_allocation_id uuid,
  p_encryption_context uuid,
  p_wrapped_key_ref text,
  p_request_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_editor_id uuid;
  v_allocation public.evidence_key_allocations%ROWTYPE;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'evidence:write');
  SELECT * INTO v_allocation FROM public.evidence_key_allocations
  WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND OR v_allocation.editor_profile_id <> v_editor_id
     OR v_allocation.encryption_context <> p_encryption_context
     OR v_allocation.expires_at <= now() OR v_allocation.status = 'consumed'
     OR length(coalesce(p_wrapped_key_ref, '')) NOT BETWEEN 32 AND 1024
     OR coalesce(p_wrapped_key_ref, '') !~ '^vault:v[1-9][0-9]*:[A-Za-z0-9_+/=-]+$' THEN
    RAISE EXCEPTION 'invalid or expired evidence key allocation' USING ERRCODE = '42501';
  END IF;
  PERFORM public.newsroom_require_membership(
    v_allocation.investigation_id, v_editor_id, ARRAY['owner', 'editor']
  );
  IF v_allocation.status = 'ready' THEN
    IF v_allocation.wrapped_key_ref IS DISTINCT FROM p_wrapped_key_ref THEN
      RAISE EXCEPTION 'evidence key allocation is already bound to another key' USING ERRCODE = '23505';
    END IF;
  ELSE
    PERFORM set_config('newsroom.evidence_key_complete', 'allowed', true);
    UPDATE public.evidence_key_allocations SET
      wrapped_key_ref = p_wrapped_key_ref, status = 'ready', updated_at = now()
    WHERE id = p_allocation_id
    RETURNING * INTO v_allocation;
    PERFORM set_config('newsroom.evidence_key_complete', '', true);
    PERFORM public.newsroom_append_audit(
      v_allocation.investigation_id, 'evidence_key_allocation_ready', v_editor_id,
      p_oauth_client_id, p_request_id, 'evidence_key_allocation', v_allocation.id,
      jsonb_build_object(
        'envelope_format', v_allocation.envelope_format,
        'encryption_context', v_allocation.encryption_context,
        'wrapped_key_sha256', encode(extensions.digest(
          convert_to(p_wrapped_key_ref, 'UTF8'), 'sha256'
        ), 'hex'),
        'expires_at', v_allocation.expires_at
      )
    );
  END IF;
  RETURN jsonb_build_object(
    'allocation_id', v_allocation.id,
    'encryption_context', v_allocation.encryption_context,
    'envelope_format', v_allocation.envelope_format,
    'wrapped_key_ref', v_allocation.wrapped_key_ref,
    'status', v_allocation.status,
    'expires_at', v_allocation.expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.bind_evidence_upload_key_allocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_evidence public.investigation_evidence%ROWTYPE;
  v_mode text;
  v_allocation public.evidence_key_allocations%ROWTYPE;
  v_derivation jsonb;
  v_allocation_id uuid;
BEGIN
  SELECT * INTO v_evidence FROM public.investigation_evidence
  WHERE id = NEW.evidence_id;
  SELECT encryption_mode INTO v_mode FROM public.investigations
  WHERE id = v_evidence.investigation_id;
  v_derivation := coalesce(NEW.initial_metadata->'derivation', '{}'::jsonb);
  IF v_mode = 'end_to_end' THEN
    IF v_derivation ?| ARRAY['key_allocation_id', 'envelope_format', 'envelope_context']
       OR NEW.initial_metadata ? 'wrapped_key_ref' THEN
      RAISE EXCEPTION 'E2EE uploads cannot use server key allocations' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  BEGIN
    v_allocation_id := (v_derivation->>'key_allocation_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'server-searchable upload lacks a valid key allocation' USING ERRCODE = '42501';
  END;
  SELECT * INTO v_allocation FROM public.evidence_key_allocations
  WHERE id = v_allocation_id FOR UPDATE;
  IF NOT FOUND OR v_allocation.investigation_id <> v_evidence.investigation_id
     OR v_allocation.editor_profile_id <> v_evidence.created_by_editor_id
     OR v_allocation.status <> 'ready' OR v_allocation.expires_at <= now()
     OR v_allocation.envelope_format IS DISTINCT FROM v_derivation->>'envelope_format'
     OR v_allocation.encryption_context::text IS DISTINCT FROM v_derivation->>'envelope_context'
     OR v_allocation.wrapped_key_ref IS DISTINCT FROM NEW.initial_metadata->>'wrapped_key_ref' THEN
    RAISE EXCEPTION 'server-searchable upload key allocation is invalid, expired, or already consumed'
      USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('newsroom.evidence_key_consume', 'allowed', true);
  UPDATE public.evidence_key_allocations SET
    status = 'consumed', consumed_at = now(), updated_at = now()
  WHERE id = v_allocation.id;
  PERFORM set_config('newsroom.evidence_key_consume', '', true);
  RETURN NEW;
END;
$$;

CREATE TRIGGER evidence_uploads_bind_key_allocation
  BEFORE INSERT ON public.evidence_uploads
  FOR EACH ROW EXECUTE FUNCTION public.bind_evidence_upload_key_allocation();

REVOKE ALL ON FUNCTION public.newsroom_evidence_key_prepare_begin(
  text, text, uuid, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_evidence_key_prepare_complete(
  text, text, uuid, uuid, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_key_prepare_begin(
  text, text, uuid, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_key_prepare_complete(
  text, text, uuid, uuid, text, text
) TO service_role;

COMMENT ON TABLE public.evidence_key_allocations IS
  'Short-lived one-use Vault-wrapped DEKs. Plaintext data keys are never stored.';
