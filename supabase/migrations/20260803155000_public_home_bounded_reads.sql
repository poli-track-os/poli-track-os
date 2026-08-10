-- Keep public landing-page reads bounded as the politician corpus grows.

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE INDEX IF NOT EXISTS politicians_updated_at_id_idx
  ON public.politicians (updated_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS politicians_name_trgm_idx
  ON public.politicians USING gin (name extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS politicians_party_name_trgm_idx
  ON public.politicians USING gin (party_name extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS proposals_title_trgm_idx
  ON public.proposals USING gin (title extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS proposals_official_title_trgm_idx
  ON public.proposals USING gin (official_title extensions.gin_trgm_ops);

CREATE OR REPLACE FUNCTION public.get_public_country_stats()
RETURNS TABLE (
  code text,
  name text,
  continent text,
  actor_count bigint,
  party_count bigint,
  global_party_count bigint,
  parties text[],
  parties_truncated boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '5s'
AS $function$
  WITH actor_counts AS (
    SELECT
      politician.country_code,
      MIN(politician.country_name)::text AS country_name,
      COALESCE(MIN(politician.continent), 'Unknown')::text AS continent,
      COUNT(*)::bigint AS actor_count
    FROM public.politicians AS politician
    GROUP BY politician.country_code
  ),
  party_values AS MATERIALIZED (
    SELECT DISTINCT politician.country_code, politician.party_name
    FROM public.politicians AS politician
    WHERE politician.party_name IS NOT NULL
  ),
  ranked_parties AS (
    SELECT
      party_values.*,
      ROW_NUMBER() OVER (
        PARTITION BY party_values.country_code
        ORDER BY party_values.party_name
      ) AS party_rank,
      COUNT(*) OVER (PARTITION BY party_values.country_code)::bigint AS party_count
    FROM party_values
  ),
  party_summaries AS (
    SELECT
      ranked_parties.country_code,
      MAX(ranked_parties.party_count)::bigint AS party_count,
      ARRAY_AGG(ranked_parties.party_name ORDER BY ranked_parties.party_name)
        FILTER (WHERE ranked_parties.party_rank <= 50) AS parties
    FROM ranked_parties
    GROUP BY ranked_parties.country_code
  ),
  global_summary AS (
    SELECT COUNT(DISTINCT party_values.party_name)::bigint AS global_party_count
    FROM party_values
  )
  SELECT
    actor_counts.country_code::text AS code,
    actor_counts.country_name::text AS name,
    actor_counts.continent::text AS continent,
    actor_counts.actor_count,
    COALESCE(party_summaries.party_count, 0)::bigint AS party_count,
    global_summary.global_party_count,
    COALESCE(party_summaries.parties, ARRAY[]::text[]) AS parties,
    COALESCE(party_summaries.party_count, 0) > 50 AS parties_truncated
  FROM actor_counts
  LEFT JOIN party_summaries USING (country_code)
  CROSS JOIN global_summary
  ORDER BY actor_counts.actor_count DESC, actor_counts.country_name ASC;
$function$;

REVOKE ALL ON FUNCTION public.get_public_country_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_country_stats() TO anon, authenticated, service_role;
