-- Bound public directory and relationship views as the politician corpus grows.

CREATE INDEX IF NOT EXISTS politicians_party_abbreviation_trgm_idx
  ON public.politicians USING gin (party_abbreviation extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS politicians_role_trgm_idx
  ON public.politicians USING gin (role extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS politicians_country_name_trgm_idx
  ON public.politicians USING gin (country_name extensions.gin_trgm_ops);

CREATE OR REPLACE FUNCTION public.get_public_politician_directory(
  p_query text DEFAULT '',
  p_country_code text DEFAULT NULL,
  p_limit integer DEFAULT 60,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '5s'
AS $function$
DECLARE
  v_query text := btrim(COALESCE(p_query, ''));
  v_country_code text := NULLIF(upper(btrim(COALESCE(p_country_code, ''))), '');
  v_pattern text;
BEGIN
  IF char_length(v_query) > 120 THEN
    RAISE EXCEPTION 'query exceeds 120 characters' USING ERRCODE = '22023';
  END IF;
  IF v_query <> '' AND char_length(v_query) < 3 THEN
    RAISE EXCEPTION 'query must contain at least 3 characters' USING ERRCODE = '22023';
  END IF;
  IF v_country_code IS NOT NULL AND v_country_code !~ '^[A-Z]{2,3}$' THEN
    RAISE EXCEPTION 'country code must contain 2 or 3 ASCII letters' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 60 THEN
    RAISE EXCEPTION 'limit must be between 1 and 60' USING ERRCODE = '22023';
  END IF;
  IF p_offset IS NULL OR p_offset < 0 OR p_offset >= 100000 THEN
    RAISE EXCEPTION 'offset must be between 0 and 99999' USING ERRCODE = '22023';
  END IF;

  v_pattern := '%' ||
    replace(replace(replace(v_query, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') ||
    '%';

  RETURN (
    WITH matching AS MATERIALIZED (
      SELECT politician.id
      FROM public.politicians AS politician
      WHERE (v_country_code IS NULL OR politician.country_code = v_country_code)
        AND (
          v_query = ''
          OR politician.name ILIKE v_pattern ESCAPE E'\\'
          OR politician.party_name ILIKE v_pattern ESCAPE E'\\'
          OR politician.party_abbreviation ILIKE v_pattern ESCAPE E'\\'
          OR politician.role ILIKE v_pattern ESCAPE E'\\'
          OR politician.country_name ILIKE v_pattern ESCAPE E'\\'
          OR EXISTS (
            SELECT 1
            FROM unnest(COALESCE(politician.committees, ARRAY[]::text[])) AS committee(name)
            WHERE committee.name ILIKE v_pattern ESCAPE E'\\'
          )
        )
    ),
    page AS (
      SELECT
        politician.id,
        politician.name,
        politician.party_name,
        politician.party_abbreviation,
        politician.country_code,
        politician.country_name,
        politician.role,
        politician.jurisdiction,
        politician.committees,
        politician.photo_url,
        politician.twitter_handle,
        politician.wikipedia_url,
        politician.updated_at
      FROM matching
      JOIN public.politicians AS politician USING (id)
      ORDER BY politician.name ASC, politician.id ASC
      LIMIT LEAST(p_limit, 100000 - p_offset)
      OFFSET p_offset
    )
    SELECT jsonb_build_object(
      'items', COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', page.id,
              'name', page.name,
              'party_name', page.party_name,
              'party_abbreviation', page.party_abbreviation,
              'country_code', page.country_code,
              'country_name', page.country_name,
              'role', page.role,
              'jurisdiction', page.jurisdiction,
              'committees', COALESCE(page.committees, ARRAY[]::text[]),
              'photo_url', page.photo_url,
              'twitter_handle', page.twitter_handle,
              'wikipedia_url', page.wikipedia_url,
              'updated_at', page.updated_at
            )
            ORDER BY page.name ASC, page.id ASC
          )
          FROM page
        ),
        '[]'::jsonb
      ),
      'total_count', (SELECT count(*) FROM matching),
      'result_window', 100000,
      'truncated', (SELECT count(*) > 100000 FROM matching),
      'limit', p_limit,
      'offset', p_offset
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_public_country_actor_samples()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '5s'
AS $function$
  WITH country_counts AS (
    SELECT
      politician.country_code,
      min(politician.country_name) AS country_name,
      count(*) AS actor_count
    FROM public.politicians AS politician
    GROUP BY politician.country_code
  ),
  countries AS (
    SELECT
      country_counts.*,
      row_number() OVER (
        ORDER BY country_counts.actor_count DESC, country_counts.country_name ASC, country_counts.country_code ASC
      ) AS country_rank,
      count(*) OVER () AS total_country_count
    FROM country_counts
  ),
  ranked AS (
    SELECT
      politician.id,
      politician.name,
      politician.party_name,
      politician.party_abbreviation,
      politician.country_code,
      politician.country_name,
      politician.role,
      politician.jurisdiction,
      politician.committees,
      politician.photo_url,
      politician.twitter_handle,
      politician.wikipedia_url,
      politician.updated_at,
      row_number() OVER (
        PARTITION BY politician.country_code
        ORDER BY politician.name ASC, politician.id ASC
      ) AS actor_rank
    FROM public.politicians AS politician
    JOIN countries
      ON countries.country_code = politician.country_code
     AND countries.country_rank <= 300
  ),
  sampled AS (
    SELECT *
    FROM ranked
    WHERE actor_rank <= 3
  )
  SELECT jsonb_build_object(
    'items', COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', sampled.id,
          'name', sampled.name,
          'party_name', sampled.party_name,
          'party_abbreviation', sampled.party_abbreviation,
          'country_code', sampled.country_code,
          'country_name', sampled.country_name,
          'role', sampled.role,
          'jurisdiction', sampled.jurisdiction,
          'committees', COALESCE(sampled.committees, ARRAY[]::text[]),
          'photo_url', sampled.photo_url,
          'twitter_handle', sampled.twitter_handle,
          'wikipedia_url', sampled.wikipedia_url,
          'updated_at', sampled.updated_at
        )
        ORDER BY sampled.country_code ASC, sampled.actor_rank ASC
      ) FILTER (WHERE sampled.id IS NOT NULL),
      '[]'::jsonb
    ),
    'country_count', COALESCE((SELECT max(total_country_count) FROM countries), 0),
    'truncated', COALESCE((SELECT max(total_country_count) > 300 FROM countries), false),
    'per_country_limit', 3
  )
  FROM sampled;
$function$;

CREATE OR REPLACE FUNCTION public.get_public_party_groups()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '5s'
AS $function$
  WITH normalized AS MATERIALIZED (
    SELECT
      politician.id,
      politician.name,
      politician.role,
      politician.country_code,
      politician.country_name,
      COALESCE(politician.continent, 'Unknown') AS continent,
      COALESCE(
        NULLIF(btrim(politician.party_name), ''),
        NULLIF(btrim(politician.party_abbreviation), ''),
        'Independent'
      ) AS party_label,
      politician.party_abbreviation
    FROM public.politicians AS politician
  ),
  grouped AS (
    SELECT
      normalized.country_code,
      min(normalized.country_name) AS country_name,
      min(normalized.continent) AS continent,
      normalized.party_label,
      count(*)::bigint AS member_count
    FROM normalized
    GROUP BY normalized.country_code, normalized.party_label
  ),
  bounded AS (
    SELECT grouped.*
    FROM grouped
    ORDER BY grouped.member_count DESC, grouped.country_name ASC, grouped.party_label ASC
    LIMIT 500
  ),
  ranked_members AS (
    SELECT
      normalized.*,
      row_number() OVER (
        PARTITION BY normalized.country_code, normalized.party_label
        ORDER BY normalized.name ASC, normalized.id ASC
      ) AS member_rank
    FROM normalized
    JOIN bounded USING (country_code, party_label)
  ),
  assembled AS (
    SELECT
      bounded.country_code,
      bounded.country_name,
      bounded.continent,
      bounded.party_label,
      bounded.member_count,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', ranked_members.id,
            'name', ranked_members.name,
            'role', ranked_members.role,
            'party_abbreviation', ranked_members.party_abbreviation
          )
          ORDER BY ranked_members.name ASC, ranked_members.id ASC
        ) FILTER (WHERE ranked_members.member_rank <= 5),
        '[]'::jsonb
      ) AS members
    FROM bounded
    LEFT JOIN ranked_members
      ON ranked_members.country_code = bounded.country_code
     AND ranked_members.party_label = bounded.party_label
     AND ranked_members.member_rank <= 5
    GROUP BY
      bounded.country_code,
      bounded.country_name,
      bounded.continent,
      bounded.party_label,
      bounded.member_count
  )
  SELECT jsonb_build_object(
    'items', COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'country_code', assembled.country_code,
          'country_name', assembled.country_name,
          'continent', assembled.continent,
          'party_label', assembled.party_label,
          'member_count', assembled.member_count,
          'members', assembled.members
        )
        ORDER BY assembled.member_count DESC, assembled.country_name ASC, assembled.party_label ASC
      ),
      '[]'::jsonb
    ),
    'total_count', (SELECT count(*) FROM grouped),
    'truncated', (SELECT count(*) > 500 FROM grouped),
    'group_limit', 500,
    'member_limit', 5
  )
  FROM assembled;
$function$;

CREATE OR REPLACE FUNCTION public.get_public_position_groups()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '5s'
AS $function$
  WITH normalized AS MATERIALIZED (
    SELECT
      position.politician_id,
      COALESCE(NULLIF(btrim(position.ideology_label), ''), 'Unclassified') AS ideology_label,
      position.economic_score,
      position.social_score,
      politician.name,
      politician.country_code,
      COALESCE(
        NULLIF(btrim(politician.party_name), ''),
        NULLIF(btrim(politician.party_abbreviation), ''),
        'Independent'
      ) AS party_label
    FROM public.politician_positions AS position
    JOIN public.politicians AS politician ON politician.id = position.politician_id
  ),
  grouped AS (
    SELECT
      normalized.ideology_label,
      count(*)::bigint AS member_count,
      avg(normalized.economic_score) AS average_economic,
      avg(normalized.social_score) AS average_social,
      count(normalized.economic_score)::bigint AS economic_count,
      count(normalized.social_score)::bigint AS social_count,
      COALESCE(
        array_agg(DISTINCT normalized.country_code ORDER BY normalized.country_code),
        ARRAY[]::text[]
      ) AS countries,
      COALESCE(
        array_agg(DISTINCT normalized.party_label ORDER BY normalized.party_label),
        ARRAY[]::text[]
      ) AS parties
    FROM normalized
    GROUP BY normalized.ideology_label
  ),
  bounded AS (
    SELECT grouped.*
    FROM grouped
    ORDER BY grouped.member_count DESC, grouped.ideology_label ASC
    LIMIT 200
  ),
  ranked_members AS (
    SELECT
      normalized.*,
      row_number() OVER (
        PARTITION BY normalized.ideology_label
        ORDER BY normalized.name ASC, normalized.politician_id ASC
      ) AS member_rank
    FROM normalized
    JOIN bounded USING (ideology_label)
  ),
  assembled AS (
    SELECT
      bounded.ideology_label,
      bounded.member_count,
      bounded.average_economic,
      bounded.average_social,
      bounded.economic_count,
      bounded.social_count,
      bounded.countries,
      bounded.parties,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', ranked_members.politician_id,
            'name', ranked_members.name,
            'party', ranked_members.party_label,
            'country', ranked_members.country_code,
            'economic', ranked_members.economic_score,
            'social', ranked_members.social_score
          )
          ORDER BY ranked_members.name ASC, ranked_members.politician_id ASC
        ) FILTER (WHERE ranked_members.politician_id IS NOT NULL),
        '[]'::jsonb
      ) AS members
    FROM bounded
    LEFT JOIN ranked_members
      ON ranked_members.ideology_label = bounded.ideology_label
     AND ranked_members.member_rank <= 12
    GROUP BY
      bounded.ideology_label,
      bounded.member_count,
      bounded.average_economic,
      bounded.average_social,
      bounded.economic_count,
      bounded.social_count,
      bounded.countries,
      bounded.parties
  )
  SELECT jsonb_build_object(
    'items', COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'ideology_label', assembled.ideology_label,
          'member_count', assembled.member_count,
          'average_economic', assembled.average_economic,
          'average_social', assembled.average_social,
          'economic_count', assembled.economic_count,
          'social_count', assembled.social_count,
          'countries', assembled.countries,
          'parties', assembled.parties,
          'members', assembled.members
        )
        ORDER BY assembled.member_count DESC, assembled.ideology_label ASC
      ),
      '[]'::jsonb
    ),
    'total_count', (SELECT count(*) FROM grouped),
    'truncated', (SELECT count(*) > 200 FROM grouped),
    'group_limit', 200,
    'member_limit', 12
  )
  FROM assembled;
$function$;

REVOKE ALL ON FUNCTION public.get_public_politician_directory(text, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_country_actor_samples() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_party_groups() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_position_groups() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_public_politician_directory(text, text, integer, integer)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_country_actor_samples()
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_party_groups()
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_position_groups()
  TO anon, authenticated, service_role;
