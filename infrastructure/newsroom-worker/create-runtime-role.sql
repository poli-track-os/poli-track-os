\set ON_ERROR_STOP on

\if :{?worker_password}
\else
  DO $provisioning_error$
  BEGIN
    RAISE EXCEPTION 'worker_password psql variable is required';
  END
  $provisioning_error$;
\endif

SELECT NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = 'newsroom_worker_runtime'
) AS role_missing \gset

\if :role_missing
  BEGIN;
  CREATE ROLE newsroom_worker_runtime
    LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
    PASSWORD :'worker_password';
  GRANT newsroom_worker TO newsroom_worker_runtime;
  COMMIT;
\else
  DO $provisioning_error$
  BEGIN
    RAISE EXCEPTION 'newsroom_worker_runtime already exists; refusing implicit credential rotation';
  END
  $provisioning_error$;
\endif
