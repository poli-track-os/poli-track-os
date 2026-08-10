\set ON_ERROR_STOP on

SELECT public.newsroom_analysis_job_create(
  'analysis-entry-subject',
  'analysis-entry-client',
  '93000000-0000-4000-8000-000000000001',
  'dossier_build',
  '{"entity_id":"94000000-0000-4000-8000-000000000001","limit":1}'::jsonb,
  'analysis-interrupt-0001',
  'analysis-interrupt-request'
);
