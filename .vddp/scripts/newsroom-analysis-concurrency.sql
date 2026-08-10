\set ON_ERROR_STOP on

BEGIN;
DO $concurrency$
DECLARE
  v_index integer;
BEGIN
  FOR v_index IN 1..24 LOOP
    PERFORM public.newsroom_analysis_job_create(
      'analysis-entry-subject',
      'analysis-entry-client',
      '93000000-0000-4000-8000-000000000001',
      'dossier_build',
      '{"entity_id":"94000000-0000-4000-8000-000000000001","limit":1}'::jsonb,
      'analysis-concurrent-wide-' || lpad(v_index::text, 4, '0'),
      'analysis-concurrent-wide-request-' || lpad(v_index::text, 4, '0')
    );
  END LOOP;
END;
$concurrency$;
COMMIT;

SELECT id, idempotency_key, state
FROM public.newsroom_jobs
WHERE idempotency_key LIKE 'analysis-concurrent-wide-%'
ORDER BY idempotency_key;
