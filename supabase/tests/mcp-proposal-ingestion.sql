\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(3);

INSERT INTO public.entities (id, kind, canonical_name, slug) VALUES
  ('00000000-0000-4000-8000-000000000001', 'person', 'Alice Example', 'alice-example'),
  ('00000000-0000-4000-8000-000000000002', 'company', 'Example Bank', 'example-bank');

INSERT INTO public.mcp_writer_principals (
  subject, oauth_client_id, resource_audience, label, permissions,
  allowed_predicates, max_proposals_per_day
) VALUES (
  'writer-subject', 'writer-client', 'https://data.example.test/functions/v1/mcp',
  'Migration test writer',
  ARRAY['data:read', 'evidence:submit', 'relationships:propose'],
  ARRAY['director_of'], 100
);

DO $$
DECLARE
  v_evidence jsonb := jsonb_build_object(
    'source_type', 'official_registry',
    'source_uri', 'https://registry.example.test/record/1',
    'source_record_id', 'record-1',
    'media_type', 'text/plain',
    'content_base64', 'UmVnaXN0cnkgcmVjb3JkOiBBbGljZSBpcyBkaXJlY3RvciBvZiBFeGFtcGxlIEJhbmsu',
    'content_sha256', '8fae1b6d439f27dbd95703ec759499aed82aa1dd68c567af56e3e62cf22e640b',
    'retrieved_at', '2026-08-02T12:00:00Z',
    'connector_name', 'migration-test',
    'connector_version', '1.0.0'
  );
  v_proposals jsonb := jsonb_build_array(jsonb_build_object(
    'subject_entity_id', '00000000-0000-4000-8000-000000000001',
    'predicate', 'director_of',
    'object_entity_id', '00000000-0000-4000-8000-000000000002',
    'evidence_locator', jsonb_build_object('line', 1),
    'exact_quote', 'Alice is director of Example Bank'
  ));
  v_receipt jsonb;
BEGIN
  v_receipt := public.submit_mcp_relationship_proposals(
    'writer-subject', 'writer-client', 'test-submission-001',
    v_evidence, v_proposals, 'request-1'
  );
  IF v_receipt->>'status' <> 'quarantined'
     OR (v_receipt->>'proposal_count')::integer <> 1
     OR (v_receipt->>'idempotent_replay')::boolean THEN
    RAISE EXCEPTION 'unexpected first receipt: %', v_receipt;
  END IF;

  v_receipt := public.submit_mcp_relationship_proposals(
    'writer-subject', 'writer-client', 'test-submission-001',
    v_evidence, v_proposals, 'request-2'
  );
  IF NOT (v_receipt->>'idempotent_replay')::boolean THEN
    RAISE EXCEPTION 'repeated submission was not idempotent: %', v_receipt;
  END IF;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-submission-001',
      v_evidence || jsonb_build_object('source_record_id', 'changed'),
      v_proposals, 'request-3'
    );
    RAISE EXCEPTION 'reused idempotency key accepted changed content';
  EXCEPTION WHEN SQLSTATE '23505' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-unknown-field-01',
      v_evidence || jsonb_build_object('unreviewed_override', true),
      v_proposals, 'request-unknown-1'
    );
    RAISE EXCEPTION 'unknown evidence field was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-unknown-field-02',
      v_evidence,
      jsonb_build_array((v_proposals->0) || jsonb_build_object('verified', true)),
      'request-unknown-2'
    );
    RAISE EXCEPTION 'unknown proposal field was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-source-credential',
      v_evidence || jsonb_build_object('source_uri', 'https://secret@registry.example.test/record/1'),
      v_proposals, 'request-credential-url'
    );
    RAISE EXCEPTION 'credential-bearing source URL was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-submission-002',
      v_evidence,
      jsonb_build_array((v_proposals->0) || jsonb_build_object('predicate', 'owns')),
      'request-4'
    );
    RAISE EXCEPTION 'predicate outside allowlist was accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-submission-003',
      v_evidence,
      jsonb_build_array((v_proposals->0) || jsonb_build_object('exact_quote', 'fabricated quote')),
      'request-5'
    );
    RAISE EXCEPTION 'fabricated quote was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-submission-004',
      v_evidence || jsonb_build_object('media_type', 'application/pdf'),
      jsonb_build_array((v_proposals->0) - 'evidence_locator'),
      'request-6'
    );
    RAISE EXCEPTION 'binary evidence without a locator was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  UPDATE public.mcp_writer_principals
  SET max_proposals_per_day = 1
  WHERE subject = 'writer-subject' AND oauth_client_id = 'writer-client';

  BEGIN
    PERFORM public.submit_mcp_relationship_proposals(
      'writer-subject', 'writer-client', 'test-submission-004',
      v_evidence, v_proposals, 'request-7'
    );
    RAISE EXCEPTION 'daily quota was not enforced';
  EXCEPTION WHEN SQLSTATE '54000' THEN
    NULL;
  END;
END;
$$;

DO $$
DECLARE
  v_claims jsonb;
BEGIN
  IF has_table_privilege('authenticated', 'public.mcp_evidence_submissions', 'SELECT')
     OR has_table_privilege('authenticated', 'public.mcp_relationship_proposals', 'INSERT')
     OR has_function_privilege(
       'authenticated',
       'public.submit_mcp_relationship_proposals(text,text,text,jsonb,jsonb,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'authenticated role has direct MCP proposal privileges';
  END IF;

  v_claims := public.mcp_custom_access_token_hook(jsonb_build_object(
    'client_id', 'writer-client',
    'claims', jsonb_build_object('sub', 'writer-subject', 'aud', 'authenticated')
  ));
  IF v_claims#>>'{claims,aud}' <> 'https://data.example.test/functions/v1/mcp'
     OR NOT (v_claims#>'{claims,poli_track_scopes}') @> '["relationships:propose"]'::jsonb THEN
    RAISE EXCEPTION 'custom token hook did not audience-bind approved writer: %', v_claims;
  END IF;

  BEGIN
    UPDATE public.mcp_evidence_submissions SET content_base64 = 'Y2hhbmdlZA==';
    RAISE EXCEPTION 'evidence content was mutable';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;

  BEGIN
    UPDATE public.mcp_relationship_proposals SET predicate = 'owns';
    RAISE EXCEPTION 'proposal content was mutable';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;

  BEGIN
    DELETE FROM public.mcp_audit_events;
    RAISE EXCEPTION 'audit rows were mutable';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END;
$$;

SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.mcp_evidence_submissions),
  1::bigint,
  'one immutable evidence submission was stored'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.mcp_relationship_proposals),
  1::bigint,
  'one relationship proposal was quarantined'
);
SELECT extensions.is(
  (SELECT count(*)::bigint FROM public.mcp_audit_events),
  1::bigint,
  'one proposal audit event was appended'
);
SELECT * FROM extensions.finish();
ROLLBACK;
