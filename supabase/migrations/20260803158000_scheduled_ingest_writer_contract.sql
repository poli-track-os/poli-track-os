-- Least-privilege contract for the collectors retained in the production
-- ingestion workflow. These clients use the service-role JWT to bypass RLS,
-- so relation privileges are the final database boundary and must stay exact.

-- Legacy Supabase defaults gave service_role broad DML and owner-style
-- capabilities on public tables. Runtime clients receive writes only from the
-- explicit allowlist below, and TRUNCATE bypasses RLS entirely. Remove these
-- capabilities from existing tables before rebuilding that exact allowlist.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
ON ALL TABLES IN SCHEMA public
FROM service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
ON TABLES FROM service_role;

-- Table-level REVOKE does not remove legacy column-specific grants. Normalize
-- those across the entire public relation surface before rebuilding the
-- table-level contract, otherwise an upgraded project could retain INSERT or
-- UPDATE on a subset of any disabled target.
DO $scheduled_ingest_column_acl$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT
      c.oid::regclass AS relation_name,
      string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS column_list
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND a.attnum > 0
      AND NOT a.attisdropped
    GROUP BY c.oid
  LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES (%s) ON TABLE %s FROM service_role',
      target.column_list,
      target.relation_name
    );
  END LOOP;
END
$scheduled_ingest_column_acl$;

-- Normalize the retained scheduled targets before granting the exact DML
-- matrix. Upsert requires both INSERT and UPDATE; RETURNING and conflict
-- checks require SELECT. No retained collector requires DELETE.
REVOKE ALL PRIVILEGES ON TABLE
  public.country_metadata,
  public.political_events,
  public.politician_finances,
  public.politicians,
  public.proposals,
  public.scrape_runs
FROM service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.country_metadata,
  public.political_events,
  public.politician_finances,
  public.politicians,
  public.proposals,
  public.scrape_runs
TO service_role;

-- Source counters are mutated only through increment_total_records(), whose
-- service-role EXECUTE grant is explicit. The collectors only resolve source
-- rows directly.
REVOKE ALL PRIVILEGES ON TABLE public.data_sources FROM service_role;
GRANT SELECT ON TABLE public.data_sources TO service_role;

-- Party-position estimates remain readable by the existing public page
-- handlers, but their derived writer is withheld until it uses the canonical
-- evidence/review lifecycle. Inferred associations have no retained reader or
-- writer and therefore receive no direct service-role table capability.
REVOKE ALL PRIVILEGES ON TABLE public.politician_positions FROM service_role;
GRANT SELECT ON TABLE public.politician_positions TO service_role;

REVOKE ALL PRIVILEGES ON TABLE public.politician_associations FROM service_role;
