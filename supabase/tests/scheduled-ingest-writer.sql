\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

CREATE TEMP TABLE scheduled_ingest_write_targets (
  table_name text PRIMARY KEY
) ON COMMIT DROP;

INSERT INTO scheduled_ingest_write_targets (table_name) VALUES
  ('country_metadata'),
  ('political_events'),
  ('politician_finances'),
  ('politicians'),
  ('proposals'),
  ('scrape_runs');

CREATE TEMP TABLE table_privilege_universe (
  privilege_name text PRIMARY KEY
) ON COMMIT DROP;

INSERT INTO table_privilege_universe (privilege_name) VALUES
  ('SELECT'),
  ('INSERT'),
  ('UPDATE'),
  ('DELETE'),
  ('TRUNCATE'),
  ('REFERENCES'),
  ('TRIGGER'),
  ('MAINTAIN');

CREATE TABLE public.pgtap_scheduled_ingest_future_table (
  id integer PRIMARY KEY
);

SELECT extensions.plan(26);

SELECT extensions.is(
  (SELECT count(*)::integer FROM scheduled_ingest_write_targets),
  6,
  'the scheduled writer allowlist contains exactly six retained targets'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM scheduled_ingest_write_targets AS target
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS required(privilege_name)
    WHERE NOT has_table_privilege(
      'service_role',
      format('public.%I', target.table_name),
      required.privilege_name
    )
  ),
  'service_role has every required privilege on each retained target'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM scheduled_ingest_write_targets AS target
    CROSS JOIN (VALUES ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) AS forbidden(privilege_name)
    WHERE has_table_privilege(
      'service_role',
      format('public.%I', target.table_name),
      forbidden.privilege_name
    )
  ),
  'retained targets expose no delete or owner-style capability to service_role'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) AS dml(privilege_name)
    WHERE namespace.nspname = 'public'
      AND relation.relkind IN ('r', 'p')
      AND relation.relname NOT IN (
        SELECT table_name FROM scheduled_ingest_write_targets
      )
      AND has_table_privilege('service_role', relation.oid, dml.privilege_name)
  ),
  'service_role has no direct DML on public base tables outside the scheduled allowlist'
);

SELECT extensions.ok(
  has_table_privilege('service_role', 'public.data_sources', 'SELECT'),
  'service_role can resolve ingestion source rows'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM table_privilege_universe
    WHERE privilege_name <> 'SELECT'
      AND has_table_privilege('service_role', 'public.data_sources', privilege_name)
  ),
  'data_sources is exactly read-only for service_role'
);

SELECT extensions.ok(
  has_table_privilege('service_role', 'public.politician_positions', 'SELECT'),
  'existing public page handlers retain position reads'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM table_privilege_universe
    WHERE privilege_name <> 'SELECT'
      AND has_table_privilege('service_role', 'public.politician_positions', privilege_name)
  ),
  'the derived position target is exactly read-only for service_role'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM table_privilege_universe
    WHERE has_table_privilege('service_role', 'public.politician_associations', privilege_name)
  ),
  'the inferred association target has no direct service-role capability'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    JOIN pg_attribute AS attribute ON attribute.attrelid = relation.oid
    CROSS JOIN LATERAL aclexplode(attribute.attacl) AS grant_entry
    WHERE namespace.nspname = 'public'
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND attribute.attacl IS NOT NULL
      AND grant_entry.grantee = 'service_role'::regrole
  ),
  'legacy column-specific service-role grants are removed from all public relations'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('country_metadata'), ('data_sources'), ('political_events'),
      ('politician_associations'), ('politician_finances'),
      ('politician_positions'), ('politicians'), ('proposals'), ('scrape_runs')
    ) AS target(table_name)
    CROSS JOIN table_privilege_universe AS privilege
    WHERE privilege.privilege_name <> 'SELECT'
      AND has_table_privilege('anon', format('public.%I', target.table_name), privilege.privilege_name)
  ),
  'option B grants no non-read capability to anon'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('country_metadata'), ('data_sources'), ('political_events'),
      ('politician_associations'), ('politician_finances'),
      ('politician_positions'), ('politicians'), ('proposals'), ('scrape_runs')
    ) AS target(table_name)
    CROSS JOIN table_privilege_universe AS privilege
    WHERE privilege.privilege_name <> 'SELECT'
      AND has_table_privilege('authenticated', format('public.%I', target.table_name), privilege.privilege_name)
  ),
  'option B grants no non-read capability to authenticated users'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM table_privilege_universe
    WHERE has_table_privilege('service_role', 'public.pgtap_scheduled_ingest_future_table', privilege_name)
  ),
  'future postgres-owned public tables fail closed for service_role'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM table_privilege_universe
    WHERE has_table_privilege('service_role', 'public.investigations', privilege_name)
  ),
  'private investigations remain inaccessible through direct service-role table access'
);

SET LOCAL ROLE service_role;

SELECT extensions.lives_ok(
  $$
    WITH inserted AS (
      INSERT INTO public.politicians (
        id, external_id, name, country_code, country_name, data_source, source_url
      ) VALUES (
        '58000000-0000-4000-8000-000000000001', 'option-b-person',
        'Option B Person', 'ZZ', 'Option B Country', 'official_record',
        'https://official.example.test/person/option-b'
      )
      RETURNING id
    )
    UPDATE public.politicians
       SET role = 'Member of Parliament'
     WHERE id IN (SELECT id FROM inserted)
  $$,
  'service_role can insert and update retained politician rows'
);

SELECT extensions.lives_ok(
  $$
    WITH inserted AS (
      INSERT INTO public.political_events (
        id, politician_id, event_type, title, source, source_url,
        event_timestamp, trust_level
      ) VALUES (
        '58000000-0000-4000-8000-000000000002',
        '58000000-0000-4000-8000-000000000001', 'appointment',
        'Option B appointment', 'official_record',
        'https://official.example.test/event/option-b',
        '2026-08-05T10:00:00Z', 1
      )
      RETURNING id
    )
    UPDATE public.political_events
       SET evidence_count = 2
     WHERE id IN (SELECT id FROM inserted)
  $$,
  'service_role can insert and update retained political event rows'
);

SELECT extensions.lives_ok(
  $$
    WITH inserted AS (
      INSERT INTO public.politician_finances (
        id, politician_id, annual_salary, declaration_year, salary_source
      ) VALUES (
        '58000000-0000-4000-8000-000000000003',
        '58000000-0000-4000-8000-000000000001', 100000, 2026,
        'https://official.example.test/finance/option-b'
      )
      RETURNING id
    )
    UPDATE public.politician_finances
       SET notes = 'Option B verified update'
     WHERE id IN (SELECT id FROM inserted)
  $$,
  'service_role can insert and update retained finance rows'
);

SELECT extensions.lives_ok(
  $$
    WITH inserted AS (
      INSERT INTO public.proposals (
        id, title, official_title, country_code, country_name, source_url,
        data_source
      ) VALUES (
        '58000000-0000-4000-8000-000000000004', 'Option B proposal',
        'Official Option B proposal', 'ZZ', 'Option B Country',
        'https://official.example.test/proposal/option-b', 'official-test'
      )
      RETURNING id
    )
    UPDATE public.proposals
       SET status = 'adopted'
     WHERE id IN (SELECT id FROM inserted)
  $$,
  'service_role can insert and update retained proposal rows'
);

SELECT extensions.lives_ok(
  $$
    WITH inserted AS (
      INSERT INTO public.country_metadata (
        country_code, country_name, flag_emoji
      ) VALUES ('ZZ', 'Option B Country', 'OB')
      RETURNING country_code
    )
    UPDATE public.country_metadata
       SET summary = 'Option B verified update'
     WHERE country_code IN (SELECT country_code FROM inserted)
  $$,
  'service_role can insert and update retained country metadata rows'
);

SELECT extensions.lives_ok(
  $$
    WITH inserted AS (
      INSERT INTO public.scrape_runs (
        id, source_type, status
      ) VALUES (
        '58000000-0000-4000-8000-000000000005', 'official_record', 'running'
      )
      RETURNING id
    )
    UPDATE public.scrape_runs
       SET status = 'completed', completed_at = now()
     WHERE id IN (SELECT id FROM inserted)
  $$,
  'service_role can insert and update retained scrape run rows'
);

SELECT extensions.lives_ok(
  $$ SELECT id, source_type FROM public.data_sources ORDER BY id LIMIT 1 $$,
  'service_role can read the data-source dependency'
);

SELECT extensions.throws_ok(
  $$ UPDATE public.data_sources SET total_records = total_records WHERE false $$,
  '42501',
  'permission denied for table data_sources',
  'service_role cannot update data_sources directly'
);

SELECT extensions.throws_ok(
  $$
    INSERT INTO public.politician_positions (politician_id)
    VALUES ('58000000-0000-4000-8000-000000000001')
  $$,
  '42501',
  'permission denied for table politician_positions',
  'the derived position writer fails closed'
);

SELECT extensions.throws_ok(
  $$
    INSERT INTO public.politician_associations (politician_id, associate_id)
    VALUES (
      '58000000-0000-4000-8000-000000000001',
      '58000000-0000-4000-8000-000000000001'
    )
  $$,
  '42501',
  'permission denied for table politician_associations',
  'the inferred association writer fails closed'
);

SELECT extensions.throws_ok(
  $$ DELETE FROM public.politicians WHERE id = '58000000-0000-4000-8000-000000000001' $$,
  '42501',
  'permission denied for table politicians',
  'retained collectors cannot delete politician rows'
);

RESET ROLE;

SELECT extensions.ok(
  has_function_privilege(
    'service_role',
    'public.increment_total_records(public.data_source_type,integer)',
    'EXECUTE'
  )
  AND NOT has_function_privilege(
    'anon',
    'public.increment_total_records(public.data_source_type,integer)',
    'EXECUTE'
  ),
  'source-count updates retain the intended service-only definer boundary'
);

SELECT * FROM extensions.finish();
ROLLBACK;
