CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(14);

SELECT extensions.has_function(
  'public',
  'get_public_country_stats',
  ARRAY[]::text[],
  'public country statistics function exists'
);

SELECT extensions.ok(
  (SELECT prosecdef FROM pg_proc WHERE oid = 'public.get_public_country_stats()'::regprocedure),
  'public country statistics uses its locked definer boundary instead of exposing the base table'
);

SELECT extensions.ok(
  (
    SELECT proowner = 'postgres'::regrole
      AND proconfig @> ARRAY['search_path=""', 'statement_timeout=5s']
    FROM pg_proc
    WHERE oid = 'public.get_public_country_stats()'::regprocedure
  ),
  'country statistics definer is owned by postgres with locked path and timeout'
);

SELECT extensions.ok(
  has_function_privilege('anon', 'public.get_public_country_stats()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.get_public_country_stats()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.get_public_country_stats()', 'EXECUTE'),
  'only intended API roles receive explicit function access'
);

SELECT extensions.ok(
  NOT has_function_privilege('newsroom_worker', 'public.get_public_country_stats()', 'EXECUTE'),
  'private worker role does not inherit the public aggregate capability'
);

INSERT INTO public.politicians (
  id, name, country_code, country_name, party_name, continent, updated_at
) VALUES
  ('55000000-0000-4000-8000-000000000001', 'Bounded Alpha', 'ZX', 'Zedland', 'Party B', 'Test Continent', '2026-08-05T00:00:00Z'),
  ('55000000-0000-4000-8000-000000000002', 'Bounded Beta', 'ZX', 'Zedland', 'Party A', 'Test Continent', '2026-08-05T00:00:01Z'),
  ('55000000-0000-4000-8000-000000000003', 'Bounded Gamma', 'ZY', 'Yonder', NULL, NULL, '2026-08-05T00:00:02Z');

SELECT extensions.results_eq(
  $$
    SELECT code, name, continent, actor_count, parties
    FROM public.get_public_country_stats()
    WHERE code IN ('ZX', 'ZY')
    ORDER BY code
  $$,
  $$
    VALUES
      ('ZX'::text, 'Zedland'::text, 'Test Continent'::text, 2::bigint, ARRAY['Party A', 'Party B']::text[]),
      ('ZY'::text, 'Yonder'::text, 'Unknown'::text, 1::bigint, ARRAY[]::text[])
  $$,
  'country aggregates are complete, distinct, sorted, and null-safe'
);

SELECT extensions.results_eq(
  $$
    SELECT code, party_count, global_party_count, parties_truncated
    FROM public.get_public_country_stats()
    WHERE code IN ('ZX', 'ZY')
    ORDER BY code
  $$,
  $$
    VALUES
      ('ZX'::text, 2::bigint, 2::bigint, false),
      ('ZY'::text, 0::bigint, 2::bigint, false)
  $$,
  'country statistics expose exact local and global party counts'
);

INSERT INTO public.politicians (
  id, name, country_code, country_name, party_name, continent, updated_at
)
SELECT
  md5('public-home-party-bound-' || sequence)::uuid,
  'Party Bound Actor ' || lpad(sequence::text, 2, '0'),
  'ZW',
  'Windowland',
  'Bound Party ' || lpad(sequence::text, 2, '0'),
  'Test Continent',
  '2026-08-05T00:01:00Z'::timestamptz + sequence * interval '1 second'
FROM generate_series(1, 51) AS generated(sequence);

SELECT extensions.results_eq(
  $$
    SELECT party_count, cardinality(parties), parties_truncated
    FROM public.get_public_country_stats()
    WHERE code = 'ZW'
  $$,
  $$ VALUES (51::bigint, 50, true) $$,
  'country party samples are bounded while their exact count and truncation remain visible'
);

SET LOCAL ROLE anon;
SELECT extensions.is(
  (SELECT actor_count FROM public.get_public_country_stats() WHERE code = 'ZX')::integer,
  2,
  'anonymous API role can execute the bounded country aggregate'
);
RESET ROLE;

SELECT extensions.has_index('public', 'politicians', 'politicians_updated_at_id_idx', 'recent-politician lookup is indexed');
SELECT extensions.has_index('public', 'politicians', 'politicians_name_trgm_idx', 'politician-name search is indexed');
SELECT extensions.has_index('public', 'politicians', 'politicians_party_name_trgm_idx', 'politician-party search is indexed');
SELECT extensions.has_index('public', 'proposals', 'proposals_title_trgm_idx', 'proposal-title search is indexed');
SELECT extensions.has_index('public', 'proposals', 'proposals_official_title_trgm_idx', 'official proposal-title search is indexed');

SELECT * FROM extensions.finish();
ROLLBACK;
