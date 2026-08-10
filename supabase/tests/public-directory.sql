CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(30);

SELECT extensions.has_function(
  'public',
  'get_public_politician_directory',
  ARRAY['text', 'text', 'integer', 'integer'],
  'bounded politician directory function exists'
);
SELECT extensions.has_function(
  'public',
  'get_public_country_actor_samples',
  ARRAY[]::text[],
  'bounded country actor sample function exists'
);
SELECT extensions.has_function(
  'public',
  'get_public_party_groups',
  ARRAY[]::text[],
  'bounded public party grouping function exists'
);
SELECT extensions.has_function(
  'public',
  'get_public_position_groups',
  ARRAY[]::text[],
  'bounded public position grouping function exists'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_proc
    WHERE oid = ANY (
      ARRAY[
        'public.get_public_politician_directory(text,text,integer,integer)'::regprocedure,
        'public.get_public_country_actor_samples()'::regprocedure,
        'public.get_public_party_groups()'::regprocedure,
        'public.get_public_position_groups()'::regprocedure
      ]::oid[]
    )
      AND NOT prosecdef
  ),
  'all public directory projections use a locked definer boundary instead of exposing base tables'
);

SELECT extensions.ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_proc
    WHERE oid = ANY (
      ARRAY[
        'public.get_public_politician_directory(text,text,integer,integer)'::regprocedure,
        'public.get_public_country_actor_samples()'::regprocedure,
        'public.get_public_party_groups()'::regprocedure,
        'public.get_public_position_groups()'::regprocedure
      ]::oid[]
    )
      AND (
        proowner <> 'postgres'::regrole
        OR NOT proconfig @> ARRAY['search_path=""', 'statement_timeout=5s']
      )
  ),
  'all directory definers are owned by postgres with locked paths and timeouts'
);

SELECT extensions.ok(
  has_function_privilege('anon', 'public.get_public_politician_directory(text,text,integer,integer)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.get_public_country_actor_samples()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.get_public_party_groups()', 'EXECUTE')
  AND has_function_privilege('anon', 'public.get_public_position_groups()', 'EXECUTE'),
  'intended API roles can execute every public projection'
);

SELECT extensions.ok(
  NOT has_function_privilege('newsroom_worker', 'public.get_public_politician_directory(text,text,integer,integer)', 'EXECUTE')
  AND NOT has_function_privilege('newsroom_worker', 'public.get_public_country_actor_samples()', 'EXECUTE')
  AND NOT has_function_privilege('newsroom_worker', 'public.get_public_party_groups()', 'EXECUTE')
  AND NOT has_function_privilege('newsroom_worker', 'public.get_public_position_groups()', 'EXECUTE'),
  'private worker role receives no public projection capability'
);

INSERT INTO public.politicians (
  id,
  name,
  country_code,
  country_name,
  continent,
  party_name,
  party_abbreviation,
  role,
  jurisdiction,
  committees,
  updated_at
) VALUES
  ('56000000-0000-4000-8000-000000000001', 'Actor A%_ Literal', 'ZX', 'Zedland', 'Test Continent', 'Party Other', 'PO', 'Minister', 'federal', ARRAY['Finance'], '2026-08-05T01:00:00Z'),
  ('56000000-0000-4000-8000-000000000002', 'Actor Alpha', 'ZX', 'Zedland', 'Test Continent', 'Party Alliance', 'PA', 'Member', 'federal', ARRAY['Finance'], '2026-08-05T01:00:01Z'),
  ('56000000-0000-4000-8000-000000000003', 'Actor Beta', 'ZX', 'Zedland', 'Test Continent', 'Party Alliance', 'PA', 'Member', 'federal', ARRAY['Health'], '2026-08-05T01:00:02Z'),
  ('56000000-0000-4000-8000-000000000004', 'Actor Delta', 'ZX', 'Zedland', 'Test Continent', 'Party Other', 'PO', 'Member', 'state', ARRAY['Defense'], '2026-08-05T01:00:03Z'),
  ('56000000-0000-4000-8000-000000000005', 'Actor Gamma', 'ZX', 'Zedland', 'Test Continent', 'Independent', NULL, 'Chair', 'federal', ARRAY['Budget Oversight'], '2026-08-05T01:00:04Z'),
  ('56000000-0000-4000-8000-000000000006', 'Yonder Person', 'ZY', 'Yonder', 'Test Continent', 'Party Alliance', 'PA', 'Member', 'federal', ARRAY['Finance'], '2026-08-05T01:00:05Z');

INSERT INTO public.politician_positions (
  politician_id,
  ideology_label,
  economic_score,
  social_score
) VALUES
  ('56000000-0000-4000-8000-000000000002', 'Social-democratic', -4, -2),
  ('56000000-0000-4000-8000-000000000003', 'Social-democratic', -6, -4),
  ('56000000-0000-4000-8000-000000000005', 'Green', -3, -5);

SELECT extensions.results_eq(
  $$
    SELECT item->>'name'
    FROM jsonb_array_elements(
      public.get_public_politician_directory('', 'ZX', 2, 1)->'items'
    ) AS item
  $$,
  $$ VALUES ('Actor Alpha'::text), ('Actor Beta'::text) $$,
  'directory pages are stable, server-filtered, and bounded'
);

SET LOCAL ROLE anon;
SELECT extensions.is(
  (public.get_public_politician_directory('', 'ZX', 2, 0)->>'total_count')::integer,
  5,
  'anonymous API role can execute the bounded directory projection'
);
RESET ROLE;

SELECT extensions.is(
  (public.get_public_politician_directory('', 'ZX', 2, 1)->>'total_count')::integer,
  5,
  'directory returns the exact filtered total independently of page size'
);

SELECT extensions.is(
  public.get_public_politician_directory('', 'ZX', 2, 1)->>'result_window',
  '100000',
  'directory declares its bounded result window'
);

SELECT extensions.is(
  public.get_public_politician_directory('', 'ZX', 2, 1)->>'truncated',
  'false',
  'directory distinguishes corpus totals from result-window truncation'
);

SELECT extensions.results_eq(
  $$
    SELECT item->>'name'
    FROM jsonb_array_elements(
      public.get_public_politician_directory('Party Alliance', NULL, 60, 0)->'items'
    ) AS item
    ORDER BY 1
  $$,
  $$ VALUES ('Actor Alpha'::text), ('Actor Beta'::text), ('Yonder Person'::text) $$,
  'directory safely searches canonical party names'
);

SELECT extensions.results_eq(
  $$
    SELECT item->>'name'
    FROM jsonb_array_elements(
      public.get_public_politician_directory('A%_', NULL, 60, 0)->'items'
    ) AS item
  $$,
  $$ VALUES ('Actor A%_ Literal'::text) $$,
  'directory treats percent and underscore as literal search characters'
);

SELECT extensions.results_eq(
  $$
    SELECT item->>'name'
    FROM jsonb_array_elements(
      public.get_public_politician_directory('Oversight', NULL, 60, 0)->'items'
    ) AS item
  $$,
  $$ VALUES ('Actor Gamma'::text) $$,
  'directory preserves committee search semantics without exposing wide rows'
);

SELECT extensions.is(
  (public.get_public_politician_directory('', 'ZY', 60, 0)->>'total_count')::integer,
  1,
  'directory country filter is applied before pagination'
);

SELECT extensions.is(
  public.get_public_politician_directory('', 'ZX', 2, 100)->'items',
  '[]'::jsonb,
  'an out-of-range page is empty while its response still retains the exact total'
);

SELECT extensions.throws_ok(
  $$ SELECT public.get_public_politician_directory('ab', NULL, 60, 0) $$,
  '22023',
  NULL,
  'directory rejects non-empty searches below the indexable minimum'
);

SELECT extensions.throws_ok(
  $$ SELECT public.get_public_politician_directory(repeat('x', 121), NULL, 60, 0) $$,
  '22023',
  NULL,
  'directory rejects oversized search input'
);

SELECT extensions.throws_ok(
  $$ SELECT public.get_public_politician_directory('', NULL, 61, 0) $$,
  '22023',
  NULL,
  'directory rejects an unbounded page size'
);

SELECT extensions.throws_ok(
  $$ SELECT public.get_public_politician_directory('', NULL, 60, 100000) $$,
  '22023',
  NULL,
  'directory rejects an excessive offset'
);

SELECT extensions.is(
  jsonb_array_length(public.get_public_politician_directory('', 'ZX', 60, 99999)->'items'),
  0,
  'directory accepts a bounded final-window offset without crossing its result window'
);

SELECT extensions.throws_ok(
  $$ SELECT public.get_public_politician_directory('', 'ZX;DROP', 60, 0) $$,
  '22023',
  NULL,
  'directory rejects malformed country filters'
);

SELECT extensions.results_eq(
  $$
    SELECT item->>'name'
    FROM jsonb_array_elements(public.get_public_country_actor_samples()->'items') AS item
    WHERE item->>'country_code' = 'ZX'
  $$,
  $$
    VALUES
      ('Actor A%_ Literal'::text),
      ('Actor Alpha'::text),
      ('Actor Beta'::text)
  $$,
  'country samples return at most the first three stable actor summaries'
);

SELECT extensions.results_eq(
  $$
    SELECT
      item->>'country_code',
      item->>'party_label',
      (item->>'member_count')::bigint,
      jsonb_array_length(item->'members')
    FROM jsonb_array_elements(public.get_public_party_groups()->'items') AS item
    WHERE item->>'party_label' = 'Party Alliance'
    ORDER BY item->>'country_code'
  $$,
  $$
    VALUES
      ('ZX'::text, 'Party Alliance'::text, 2::bigint, 2),
      ('ZY'::text, 'Party Alliance'::text, 1::bigint, 1)
  $$,
  'party groups preserve country-specific counts and bounded named samples'
);

SELECT extensions.results_eq(
  $$
    SELECT
      item->>'ideology_label',
      (item->>'member_count')::bigint,
      (item->>'average_economic')::numeric,
      (item->>'average_social')::numeric,
      (item->>'economic_count')::bigint,
      (item->>'social_count')::bigint,
      item->'countries',
      jsonb_array_length(item->'members')
    FROM jsonb_array_elements(public.get_public_position_groups()->'items') AS item
    WHERE item->>'ideology_label' = 'Social-democratic'
  $$,
  $$
    VALUES (
      'Social-democratic'::text,
      2::bigint,
      (-5)::numeric,
      (-3)::numeric,
      2::bigint,
      2::bigint,
      '["ZX"]'::jsonb,
      2
    )
  $$,
  'position groups retain weighted aggregate inputs and bounded named samples'
);

SELECT extensions.has_index(
  'public',
  'politicians',
  'politicians_party_abbreviation_trgm_idx',
  'party-abbreviation directory search is indexed'
);
SELECT extensions.has_index(
  'public',
  'politicians',
  'politicians_role_trgm_idx',
  'role directory search is indexed'
);
SELECT extensions.has_index(
  'public',
  'politicians',
  'politicians_country_name_trgm_idx',
  'country-name directory search is indexed'
);

SELECT * FROM extensions.finish();
ROLLBACK;
