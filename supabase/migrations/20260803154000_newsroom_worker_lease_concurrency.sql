-- Lease one eligible job without locking the whole candidate window. The
-- previous cursor selected up to twenty rows FOR UPDATE before returning the
-- first one, which serialized otherwise independent workers.

CREATE OR REPLACE FUNCTION public.newsroom_worker_lease(
  p_worker_identity text,
  p_job_types text[],
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_supported constant text[] := ARRAY[
    'evidence_verify', 'diagram_export', 'connector_browse', 'connector_sync',
    'connector_watch_renew', 'evidence_compare', 'entity_resolve_candidates',
    'case_graph_trace', 'case_timeline_build', 'contradictions_find', 'dossier_build'
  ];
  v_terminal public.newsroom_jobs%ROWTYPE;
  v_candidate public.newsroom_jobs%ROWTYPE;
  v_candidate_attempt integer;
  v_skipped_ids uuid[] := '{}'::uuid[];
  v_job public.newsroom_jobs%ROWTYPE;
  v_token text;
BEGIN
  IF coalesce(p_worker_identity, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{2,119}$'
     OR p_job_types IS NULL
     OR cardinality(coalesce(p_job_types, '{}')) NOT BETWEEN 1 AND 10
     OR NOT coalesce(p_job_types, '{}') <@ v_supported
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 300 THEN
    RAISE EXCEPTION 'invalid worker lease request' USING ERRCODE = '22023';
  END IF;

  FOR v_terminal IN
    SELECT * FROM public.newsroom_jobs
    WHERE job_type = ANY(p_job_types)
      AND coalesce(input->>'execution_mode', 'server') = 'server'
      AND (
        (state = 'created' AND cancel_requested_at IS NOT NULL)
        OR (state IN ('leased', 'running') AND lease_expires_at <= now() AND attempts >= max_attempts)
      )
    ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 20
  LOOP
    IF v_terminal.cancel_requested_at IS NOT NULL THEN
      UPDATE public.newsroom_jobs SET
        state = 'cancelled', result = jsonb_build_object('reason', 'cancel_requested'),
        lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL, updated_at = now()
      WHERE id = v_terminal.id;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_terminal.id, 'job.cancelled', jsonb_build_object(
        'job_id', v_terminal.id, 'job_type', v_terminal.job_type,
        'worker_identity', p_worker_identity, 'reason', 'cancel_requested'
      ));
      PERFORM public.newsroom_append_audit(
        v_terminal.investigation_id, 'job_cancelled', v_terminal.owner_editor_id,
        'worker:' || p_worker_identity, NULL, 'job', v_terminal.id,
        jsonb_build_object('job_type', v_terminal.job_type, 'reason', 'cancel_requested')
      );
    ELSE
      UPDATE public.newsroom_jobs SET
        state = 'failed',
        result = jsonb_build_object('error', jsonb_build_object(
          'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'message', 'The job exhausted its bounded worker attempts.'
        )),
        last_error = jsonb_build_object(
          'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'message', 'The job exhausted its bounded worker attempts.'
        ),
        lease_owner = NULL, lease_expires_at = NULL, lease_token_sha256 = NULL, updated_at = now()
      WHERE id = v_terminal.id;
      INSERT INTO public.newsroom_outbox_events (aggregate_type, aggregate_id, event_type, payload)
      VALUES ('job', v_terminal.id, 'job.failed', jsonb_build_object(
        'job_id', v_terminal.id, 'job_type', v_terminal.job_type,
        'worker_identity', p_worker_identity, 'code', 'MAX_ATTEMPTS_EXHAUSTED'
      ));
      PERFORM public.newsroom_append_audit(
        v_terminal.investigation_id, 'job_failed', v_terminal.owner_editor_id,
        'worker:' || p_worker_identity, NULL, 'job', v_terminal.id,
        jsonb_build_object('job_type', v_terminal.job_type, 'code', 'MAX_ATTEMPTS_EXHAUSTED',
          'attempts', v_terminal.attempts)
      );
    END IF;
  END LOOP;

  FOR v_candidate_attempt IN 1..20 LOOP
    SELECT candidate.* INTO v_candidate
    FROM public.newsroom_jobs AS candidate
    WHERE candidate.job_type = ANY(p_job_types)
      AND coalesce(candidate.input->>'execution_mode', 'server') = 'server'
      AND candidate.attempts < candidate.max_attempts
      AND candidate.cancel_requested_at IS NULL AND candidate.available_at <= now()
      AND NOT (candidate.id = ANY(v_skipped_ids))
      AND (candidate.state = 'created'
        OR (candidate.state IN ('leased', 'running') AND candidate.lease_expires_at <= now()))
    ORDER BY candidate.available_at, candidate.created_at, candidate.id
    FOR UPDATE OF candidate SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN EXIT; END IF;

    IF v_candidate.job_type IN ('connector_browse', 'connector_sync', 'connector_watch_renew')
       AND nullif(v_candidate.input->>'connector_id', '') IS NOT NULL THEN
      IF NOT pg_try_advisory_xact_lock(hashtextextended(
        'newsroom-drive-connector:' || (v_candidate.input->>'connector_id'), 0
      )) THEN
        v_skipped_ids := array_append(v_skipped_ids, v_candidate.id);
        CONTINUE;
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.newsroom_jobs AS active
        WHERE active.id <> v_candidate.id
          AND active.job_type IN ('connector_browse', 'connector_sync', 'connector_watch_renew')
          AND active.input->>'connector_id' = v_candidate.input->>'connector_id'
          AND active.state IN ('leased', 'running')
          AND active.lease_expires_at > now()
      ) THEN
        v_skipped_ids := array_append(v_skipped_ids, v_candidate.id);
        CONTINUE;
      END IF;
    END IF;
    v_job := v_candidate;
    EXIT;
  END LOOP;
  IF v_job.id IS NULL THEN RETURN NULL; END IF;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  UPDATE public.newsroom_jobs SET
    state = 'leased', lease_owner = p_worker_identity,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    lease_token_sha256 = public.newsroom_worker_token_hash(v_token),
    attempts = attempts + 1,
    progress = jsonb_build_object('stage', 'leased', 'attempt', attempts + 1), updated_at = now()
  WHERE id = v_job.id RETURNING * INTO v_job;
  PERFORM public.newsroom_append_audit(
    v_job.investigation_id, 'job_leased', v_job.owner_editor_id,
    'worker:' || p_worker_identity, NULL, 'job', v_job.id,
    jsonb_build_object('job_type', v_job.job_type, 'attempt', v_job.attempts,
      'lease_expires_at', v_job.lease_expires_at)
  );
  RETURN jsonb_build_object(
    'job_id', v_job.id, 'investigation_id', v_job.investigation_id,
    'job_type', v_job.job_type, 'input', v_job.input,
    'attempt', v_job.attempts, 'max_attempts', v_job.max_attempts,
    'lease_token', v_token, 'lease_expires_at', v_job.lease_expires_at
  );
END;
$$;

COMMENT ON FUNCTION public.newsroom_worker_lease(text,text[],integer) IS
  'Leases one server job with per-row SKIP LOCKED selection; Drive jobs retain per-connector serialization.';
