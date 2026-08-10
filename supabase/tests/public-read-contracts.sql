CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

CREATE TEMP TABLE public_read_allowlist (
  table_name text PRIMARY KEY
) ON COMMIT DROP;

CREATE TEMP TABLE public_forbidden_columns (
  table_name text NOT NULL,
  column_name text NOT NULL,
  PRIMARY KEY (table_name, column_name)
) ON COMMIT DROP;

INSERT INTO public_read_allowlist (table_name) VALUES
  ('cofog_functions'),
  ('companies'),
  ('company_officers'),
  ('country_demographics'),
  ('country_metadata'),
  ('government_expenditure'),
  ('influence_actors'),
  ('influence_clients'),
  ('influence_contacts'),
  ('influence_filings'),
  ('influence_money'),
  ('lobby_meetings'),
  ('lobby_organisations'),
  ('lobby_spend'),
  ('political_events'),
  ('politician_current_office_compensation'),
  ('politician_finances'),
  ('politician_investments'),
  ('politician_positions'),
  ('politicians'),
  ('proposal_vote_events'),
  ('proposal_vote_groups'),
  ('proposal_vote_records'),
  ('proposals'),
  ('public_affiliations_visible'),
  ('public_current_office_compensation'),
  ('public_office_compensation');

INSERT INTO public_forbidden_columns (table_name, column_name) VALUES
  ('companies', 'raw_data'),
  ('company_officers', 'raw_data'),
  ('influence_actors', 'raw_data'),
  ('influence_clients', 'raw_data'),
  ('influence_contacts', 'raw_data'),
  ('influence_filings', 'raw_data'),
  ('influence_money', 'raw_data'),
  ('political_events', 'raw_data'),
  ('politician_current_office_compensation', 'raw_data'),
  ('proposal_vote_events', 'source_payload'),
  ('proposal_vote_groups', 'source_payload'),
  ('proposal_vote_records', 'source_payload'),
  ('public_affiliations_visible', 'raw_data'),
  ('public_affiliations_visible', 'reviewed_by'),
  ('public_current_office_compensation', 'raw_data'),
  ('public_office_compensation', 'raw_data');

SELECT extensions.plan(33);

SELECT extensions.has_function(
  'public',
  'get_public_news_outlet_sync',
  ARRAY[]::text[],
  'bounded public outlet freshness function exists'
);

SELECT extensions.ok(
  (SELECT prosecdef FROM pg_proc WHERE oid = 'public.get_public_news_outlet_sync()'::regprocedure),
  'outlet freshness reads private raw rows only through a definer boundary'
);

SELECT extensions.ok(
  (
    SELECT proowner = 'postgres'::regrole
      AND proconfig @> ARRAY['search_path=""', 'statement_timeout=5s']
    FROM pg_proc
    WHERE oid = 'public.get_public_news_outlet_sync()'::regprocedure
  ),
  'outlet freshness definer is owned by postgres with a locked path and timeout'
);

SELECT extensions.ok(
  has_function_privilege('anon', 'public.get_public_news_outlet_sync()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.get_public_news_outlet_sync()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.get_public_news_outlet_sync()', 'EXECUTE'),
  'only intended API roles can execute outlet freshness reads'
);

SELECT extensions.ok(
  NOT has_function_privilege('newsroom_worker', 'public.get_public_news_outlet_sync()', 'EXECUTE'),
  'private worker role does not inherit the public freshness capability'
);

SELECT extensions.has_index(
  'public',
  'raw_news_articles',
  'raw_news_articles_outlet_fetched_idx',
  'outlet freshness aggregation has a matching index'
);

SELECT extensions.is(
  (
    SELECT COALESCE(array_agg(table_name ORDER BY table_name), ARRAY[]::text[])
    FROM public_read_allowlist AS allowed
    WHERE EXISTS (
      SELECT 1
      FROM information_schema.columns AS column_definition
      WHERE column_definition.table_schema = 'public'
        AND column_definition.table_name = allowed.table_name
        AND NOT EXISTS (
          SELECT 1
          FROM public_forbidden_columns AS forbidden
          WHERE forbidden.table_name = allowed.table_name
            AND forbidden.column_name = column_definition.column_name
        )
        AND NOT has_column_privilege(
          'anon',
          format('public.%I', allowed.table_name),
          column_definition.column_name,
          'SELECT'
        )
    )
  ),
  ARRAY[]::text[],
  'anon can select every explicitly allowlisted public table'
);

SELECT extensions.is(
  (
    SELECT COALESCE(array_agg(table_name ORDER BY table_name), ARRAY[]::text[])
    FROM public_read_allowlist AS allowed
    WHERE EXISTS (
      SELECT 1
      FROM information_schema.columns AS column_definition
      WHERE column_definition.table_schema = 'public'
        AND column_definition.table_name = allowed.table_name
        AND NOT EXISTS (
          SELECT 1
          FROM public_forbidden_columns AS forbidden
          WHERE forbidden.table_name = allowed.table_name
            AND forbidden.column_name = column_definition.column_name
        )
        AND NOT has_column_privilege(
          'authenticated',
          format('public.%I', allowed.table_name),
          column_definition.column_name,
          'SELECT'
        )
    )
  ),
  ARRAY[]::text[],
  'authenticated readers receive the same explicit public table allowlist'
);

SELECT extensions.is(
  (
    SELECT COALESCE(array_agg(table_name ORDER BY table_name), ARRAY[]::text[])
    FROM public_read_allowlist AS allowed
    WHERE NOT has_table_privilege('service_role', format('public.%I', table_name), 'SELECT')
  ),
  ARRAY[]::text[],
  'service-role public read handlers can select the explicit allowlist'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM public_forbidden_columns AS forbidden
    WHERE has_column_privilege(
      'anon',
      format('public.%I', forbidden.table_name),
      forbidden.column_name,
      'SELECT'
    )
      OR has_column_privilege(
        'authenticated',
        format('public.%I', forbidden.table_name),
        forbidden.column_name,
        'SELECT'
      )
  ),
  'browser roles cannot select raw payload or private reviewer columns'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM public_read_allowlist AS allowed
    JOIN pg_class AS relation
      ON relation.oid = format('public.%I', allowed.table_name)::regclass
    WHERE relation.relkind IN ('r', 'p')
      AND NOT relation.relrowsecurity
  ),
  'every allowlisted base table has row-level security enabled'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM public_read_allowlist AS allowed
    JOIN pg_class AS relation
      ON relation.oid = format('public.%I', allowed.table_name)::regclass
    WHERE relation.relkind IN ('r', 'p')
      AND NOT EXISTS (
        SELECT 1
        FROM pg_policy AS policy
        WHERE policy.polrelid = relation.oid
          AND policy.polcmd = 'r'
      )
  ),
  'every allowlisted base table has an explicit SELECT policy'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS browser_role(role_name)
    CROSS JOIN (
      VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
             ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')
    ) AS forbidden(privilege_name)
    WHERE namespace.nspname = 'public'
      AND relation.relkind IN ('r', 'p')
      AND has_table_privilege(
        browser_role.role_name,
        relation.oid,
        forbidden.privilege_name
      )
  ),
  'browser principals have no mutation or owner-style privilege on any public base table'
);

CREATE TABLE public.public_read_default_privilege_probe (
  id integer PRIMARY KEY
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM (VALUES ('anon'), ('authenticated')) AS browser_role(role_name)
    CROSS JOIN (
      VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
             ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')
    ) AS forbidden(privilege_name)
    WHERE has_table_privilege(
      browser_role.role_name,
      'public.public_read_default_privilege_probe',
      forbidden.privilege_name
    )
  ),
  'future postgres-owned public tables do not restore browser mutation or owner-style privileges'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_proc AS procedure
    JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS browser_role(role_name)
    WHERE namespace.nspname = 'public'
      AND procedure.prokind = 'f'
      AND has_function_privilege(browser_role.role_name, procedure.oid, 'EXECUTE')
      AND procedure.oid NOT IN (
        'public.get_public_country_actor_samples()'::regprocedure,
        'public.get_public_country_stats()'::regprocedure,
        'public.get_public_news_outlet_sync()'::regprocedure,
        'public.get_public_party_groups()'::regprocedure,
        'public.get_public_politician_directory(text,text,integer,integer)'::regprocedure,
        'public.get_public_position_groups()'::regprocedure,
        'public.get_political_event_stats()'::regprocedure,
        'public.get_proposal_stats()'::regprocedure
      )
  )
  AND (
    SELECT count(*)
    FROM pg_proc AS procedure
    JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS browser_role(role_name)
    WHERE namespace.nspname = 'public'
      AND procedure.prokind = 'f'
      AND has_function_privilege(browser_role.role_name, procedure.oid, 'EXECUTE')
  ) = 16,
  'browser principals can execute only the eight explicitly public RPCs'
);

CREATE FUNCTION public.public_read_default_function_probe()
RETURNS integer
LANGUAGE sql
AS 'SELECT 1';

SELECT extensions.ok(
  NOT has_function_privilege(
    'anon',
    'public.public_read_default_function_probe()',
    'EXECUTE'
  )
  AND NOT has_function_privilege(
    'authenticated',
    'public.public_read_default_function_probe()',
    'EXECUTE'
  ),
  'future postgres-owned functions do not receive implicit browser execution'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_class AS sequence
    JOIN pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS browser_role(role_name)
    CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) AS privilege(privilege_name)
    WHERE namespace.nspname = 'public'
      AND sequence.relkind = 'S'
      AND has_sequence_privilege(
        browser_role.role_name,
        sequence.oid,
        privilege.privilege_name
      )
  ),
  'browser principals have no direct public-sequence capability'
);

SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.raw_news_articles', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.raw_news_articles', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.beneficial_ownership', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.beneficial_ownership', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.politician_associations', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.politician_associations', 'SELECT'),
  'raw evidence and review-gated relationship tables remain unavailable to browser roles'
);

SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.review_queue', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.publication_changesets', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.investigations', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.connector_accounts', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.mcp_writer_principals', 'SELECT'),
  'review, newsroom, connector, and MCP-writer state remains private'
);

SELECT extensions.ok(
  EXISTS (
    SELECT 1
    FROM pg_policy
    WHERE polrelid = 'public.political_events'::regclass
      AND polcmd = 'r'
      AND pg_get_expr(polqual, polrelid) = '(pending_review = false)'
  ),
  'public political-event reads retain the pending-review gate'
);

INSERT INTO public.politicians (
  id,
  name,
  country_code,
  country_name
) VALUES (
  '15700000-0000-4000-8000-000000000001',
  'Public read contract fixture',
  'CH',
  'Switzerland'
);

INSERT INTO public.political_events (
  id,
  politician_id,
  event_type,
  title,
  pending_review
) VALUES
  (
    '15700000-0000-4000-8000-000000000002',
    '15700000-0000-4000-8000-000000000001',
    'public_statement',
    'Published public read contract fixture',
    false
  ),
  (
    '15700000-0000-4000-8000-000000000003',
    '15700000-0000-4000-8000-000000000001',
    'public_statement',
    'Pending public read contract fixture',
    true
  );

SET LOCAL ROLE anon;

SELECT extensions.is(
  (
    SELECT count(*)::integer
    FROM public.political_events
    WHERE politician_id = '15700000-0000-4000-8000-000000000001'
  ),
  1,
  'anonymous reads return the published event and hide the pending fixture'
);

RESET ROLE;

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_policy
    WHERE polrelid = 'public.raw_news_articles'::regclass
      AND polcmd = 'r'
  ),
  'raw archived articles retain no public SELECT policy'
);

INSERT INTO public.raw_news_articles (
  outlet_id,
  url,
  title,
  body_text,
  fetched_at,
  raw_payload
) VALUES
  (
    'pgtap-outlet-a',
    'https://example.invalid/pgtap-public-sync-a1',
    'Private test headline A1',
    'PRIVATE TEST BODY A1',
    '2026-08-05T10:00:00Z',
    '{"private":"payload-a1"}'::jsonb
  ),
  (
    'pgtap-outlet-a',
    'https://example.invalid/pgtap-public-sync-a2',
    'Private test headline A2',
    'PRIVATE TEST BODY A2',
    '2026-08-05T11:00:00Z',
    '{"private":"payload-a2"}'::jsonb
  ),
  (
    'pgtap-outlet-b',
    'https://example.invalid/pgtap-public-sync-b1',
    'Private test headline B1',
    'PRIVATE TEST BODY B1',
    '2026-08-05T09:00:00Z',
    '{"private":"payload-b1"}'::jsonb
  );

SELECT extensions.is(
  (
    SELECT (item->>'article_count')::integer
    FROM jsonb_array_elements(public.get_public_news_outlet_sync()->'items') AS item
    WHERE item->>'outlet_id' = 'pgtap-outlet-a'
  ),
  2,
  'outlet freshness reports the exact per-outlet article count'
);

SELECT extensions.is(
  (
    SELECT item->>'last_fetched_at'
    FROM jsonb_array_elements(public.get_public_news_outlet_sync()->'items') AS item
    WHERE item->>'outlet_id' = 'pgtap-outlet-a'
  ),
  '2026-08-05T11:00:00+00:00',
  'outlet freshness reports the latest observed timestamp'
);

SELECT extensions.ok(
  (public.get_public_news_outlet_sync()->>'total')::integer >= 2,
  'outlet freshness reports an exact total that includes the test outlets'
);

SELECT extensions.ok(
  jsonb_array_length(public.get_public_news_outlet_sync()->'items') <= 500,
  'outlet freshness output is bounded to 500 outlets'
);

SELECT extensions.is(
  (public.get_public_news_outlet_sync()->>'truncated')::boolean,
  (public.get_public_news_outlet_sync()->>'total')::integer > 500,
  'outlet freshness truncation metadata matches the exact total'
);

SELECT extensions.ok(
  NOT public.get_public_news_outlet_sync()::text LIKE '%PRIVATE TEST BODY%'
  AND NOT public.get_public_news_outlet_sync()::text LIKE '%Private test headline%'
  AND NOT public.get_public_news_outlet_sync()::text LIKE '%example.invalid%'
  AND NOT public.get_public_news_outlet_sync()::text LIKE '%payload-a%',
  'outlet freshness never exposes article bodies, headlines, URLs, or payloads'
);

SELECT extensions.is(
  (
    SELECT array_agg(key ORDER BY key)
    FROM jsonb_object_keys(
      (
        SELECT item
        FROM jsonb_array_elements(public.get_public_news_outlet_sync()->'items') AS item
        WHERE item->>'outlet_id' = 'pgtap-outlet-a'
      )
    ) AS key
  ),
  ARRAY['article_count', 'last_fetched_at', 'outlet_id']::text[],
  'each outlet item contains only the documented public fields'
);

SET LOCAL ROLE anon;
SELECT extensions.is(
  (
    SELECT item->>'outlet_id'
    FROM jsonb_array_elements(public.get_public_news_outlet_sync()->'items') AS item
    WHERE item->>'outlet_id' = 'pgtap-outlet-b'
  ),
  'pgtap-outlet-b',
  'anonymous callers can read bounded freshness without raw-table access'
);

SELECT extensions.lives_ok(
  $$ SELECT politician_id, annual_amount_eur FROM public.politician_current_office_compensation LIMIT 1 $$,
  'anonymous nested compensation-view reads work through the complete view chain'
);
RESET ROLE;

SELECT extensions.ok(
  has_table_privilege('anon', 'public.politicians', 'SELECT')
  AND has_table_privilege('anon', 'public.proposals', 'SELECT')
  AND has_column_privilege('anon', 'public.political_events', 'id', 'SELECT'),
  'core public Layer-1 tables are explicitly reachable on a clean schema'
);

SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.scrape_runs', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.data_sources', 'SELECT'),
  'operational scrape state is not included in the browser allowlist'
);

SELECT * FROM extensions.finish();
ROLLBACK;
