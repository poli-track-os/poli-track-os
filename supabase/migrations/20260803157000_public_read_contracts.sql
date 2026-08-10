-- Restore the explicitly public Layer-1 read surface when Supabase's
-- `auto_expose_new_tables` compatibility setting is disabled.
--
-- A row-level policy and a table privilege are independent PostgreSQL
-- controls. Earlier migrations created the public SELECT policies, while old
-- Supabase projects supplied the table privileges implicitly. New projects do
-- not. Keep this list explicit: adding a table to public.* must never make it
-- browser-readable by accident.

-- Older projects may have inherited broad grants from the legacy
-- `auto_expose_new_tables` behavior. These relations contain review-gated
-- ownership/association conclusions and are intentionally not Layer-1 reads.
REVOKE SELECT ON TABLE
  public.beneficial_ownership,
  public.politician_associations
FROM anon, authenticated;

-- Supabase's legacy public-schema defaults also leave non-DML owner-style
-- privileges behind even when automatic table exposure is disabled. RLS does
-- not protect TRUNCATE, and browser principals never need REFERENCES, TRIGGER,
-- or MAINTAIN. Remove those capabilities from every existing base table and
-- from tables created by future postgres-owned migrations.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
ON ALL TABLES IN SCHEMA public
FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
ON TABLES FROM anon, authenticated;

-- PostgreSQL grants function execution to PUBLIC by default. Do not let that
-- implicit grant expose trigger helpers or SECURITY DEFINER mutators. Public
-- RPCs are re-granted from one exact allowlist; service-only functions keep
-- their earlier explicit service_role grants.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public
FROM PUBLIC, anon, authenticated;

-- Function EXECUTE is granted to PUBLIC by PostgreSQL's global hard default.
-- A schema-local default cannot subtract a global grant, so this revocation
-- must be owner-global. Existing schema-specific Supabase grants (for example
-- storage functions) remain additive and are not removed by this statement.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.get_public_country_actor_samples(),
  public.get_public_country_stats(),
  public.get_public_party_groups(),
  public.get_public_politician_directory(text, text, integer, integer),
  public.get_public_position_groups(),
  public.get_political_event_stats(),
  public.get_proposal_stats()
TO anon, authenticated, service_role;

-- Preserve the existing view schemas for compatibility, but stop the
-- security-invoker view chain from reading evidence-plane raw_data. Keeping a
-- typed NULL column avoids a destructive view replacement while ensuring old
-- clients cannot recover the underlying payload through either view.
CREATE OR REPLACE VIEW public.public_current_office_compensation
WITH (security_invoker = true) AS
SELECT DISTINCT ON (country_code, jurisdiction, office_type, office_title)
  id,
  country_code,
  country_name,
  jurisdiction,
  chamber_id,
  office_type,
  office_title,
  role_patterns,
  year,
  effective_date,
  date_to,
  period,
  amount,
  annual_amount,
  currency,
  annual_amount_eur,
  source_url,
  source_label,
  source_type,
  trust_level,
  notes,
  NULL::jsonb AS raw_data,
  created_at,
  updated_at
FROM public.public_office_compensation
WHERE date_to IS NULL OR date_to >= CURRENT_DATE
ORDER BY country_code, jurisdiction, office_type, office_title, year DESC, effective_date DESC;

CREATE OR REPLACE VIEW public.politician_current_office_compensation
WITH (security_invoker = true) AS
SELECT
  p.id AS politician_id,
  p.name AS politician_name,
  p.role AS politician_role,
  p.country_code AS politician_country_code,
  p.jurisdiction AS politician_jurisdiction,
  c.id,
  c.country_code,
  c.country_name,
  c.jurisdiction,
  c.chamber_id,
  c.office_type,
  c.office_title,
  c.role_patterns,
  c.year,
  c.effective_date,
  c.date_to,
  c.period,
  c.amount,
  c.annual_amount,
  c.currency,
  c.annual_amount_eur,
  c.source_url,
  c.source_label,
  c.source_type,
  c.trust_level,
  c.notes,
  NULL::jsonb AS raw_data,
  c.created_at,
  c.updated_at
FROM public.politicians AS p
JOIN public.public_current_office_compensation AS c
  ON upper(p.country_code) = upper(c.country_code)
 AND (
   lower(coalesce(p.jurisdiction, 'federal')) = lower(c.jurisdiction)
   OR c.jurisdiction = 'eu'
 )
 AND (
   EXISTS (
     SELECT 1
     FROM unnest(c.role_patterns) AS pattern
     WHERE lower(coalesce(p.role, '')) = lower(pattern)
   )
   OR (
     c.office_type = 'member_of_european_parliament'
     AND lower(coalesce(p.role, '')) LIKE '%european parliament%'
   )
   OR (
     c.office_type = 'member_of_parliament'
     AND (
       lower(coalesce(p.role, '')) LIKE '%member of parliament%'
       OR lower(coalesce(p.role, '')) LIKE '%member of bundestag%'
       OR lower(coalesce(p.role, '')) LIKE '%deputy%'
     )
   )
   OR (
     c.office_type = 'senator'
     AND (
       lower(coalesce(p.role, '')) LIKE '%senator%'
       OR lower(coalesce(p.role, '')) LIKE '%senate%'
     )
   )
   OR (
     c.office_type = 'head_of_government'
     AND lower(coalesce(p.role, '')) = 'head of government'
   )
   OR (
     c.office_type = 'head_of_state'
     AND lower(coalesce(p.role, '')) = 'head of state'
   )
 );

GRANT SELECT ON TABLE
  public.cofog_functions,
  public.companies,
  public.company_officers,
  public.country_demographics,
  public.country_metadata,
  public.government_expenditure,
  public.influence_actors,
  public.influence_clients,
  public.influence_contacts,
  public.influence_filings,
  public.influence_money,
  public.lobby_meetings,
  public.lobby_organisations,
  public.lobby_spend,
  public.political_events,
  public.politician_current_office_compensation,
  public.politician_finances,
  public.politician_investments,
  public.politician_positions,
  public.politicians,
  public.proposal_vote_events,
  public.proposal_vote_groups,
  public.proposal_vote_records,
  public.proposals,
  public.public_current_office_compensation,
  public.public_office_compensation
TO anon, authenticated, service_role;

-- Raw connector payloads are evidence-plane material, not a public API
-- contract. Legacy projects granted these whole relations to browser roles,
-- so revoke the relation-level privilege before granting every safe column
-- explicitly. The service role keeps whole-row access for ingestion workers;
-- public service-role handlers must still select an explicit projection.
REVOKE SELECT ON TABLE
  public.companies,
  public.company_officers,
  public.influence_actors,
  public.influence_clients,
  public.influence_contacts,
  public.influence_filings,
  public.influence_money,
  public.political_events,
  public.politician_current_office_compensation,
  public.proposal_vote_events,
  public.proposal_vote_groups,
  public.proposal_vote_records,
  public.public_affiliations_visible,
  public.public_current_office_compensation,
  public.public_office_compensation
FROM anon, authenticated;

GRANT SELECT (
  id, entity_id, name, normalized_name, dedupe_key, registry,
  jurisdiction_code, company_number, legal_form, status, sector,
  incorporation_date, dissolution_date, website, source_url, data_source,
  fetched_at, created_at, updated_at
) ON TABLE public.companies TO anon, authenticated;

GRANT SELECT (
  id, company_id, actor_id, name, role, start_date, end_date, source_url,
  data_source, content_hash, fetched_at, created_at
) ON TABLE public.company_officers TO anon, authenticated;

GRANT SELECT (
  id, entity_id, actor_kind, name, normalized_name, country_code,
  country_name, jurisdiction, sector, description, website, is_pep,
  is_state_linked, external_id, data_source, source_url, trust_level,
  fetched_at, created_at, updated_at
) ON TABLE public.influence_actors TO anon, authenticated;

GRANT SELECT (
  id, entity_id, actor_id, company_id, external_client_id, name,
  normalized_name, client_kind, country_code, country_name,
  principal_country_code, principal_country_name, sector,
  is_foreign_principal, data_source, source_url, trust_level, fetched_at,
  created_at, updated_at
) ON TABLE public.influence_clients TO anon, authenticated;

GRANT SELECT (
  id, filing_id, lobby_actor_id, client_id, target_politician_id,
  target_actor_id, target_name, target_institution, target_country_code,
  contact_date, contact_type, subject, location, source_url, data_source,
  trust_level, content_hash, fetched_at, created_at
) ON TABLE public.influence_contacts TO anon, authenticated;

GRANT SELECT (
  id, filing_id, filing_type, registrant_actor_id, registrant_name,
  client_id, client_name, principal_country_code, principal_country_name,
  year, quarter, period_start, period_end, issue_areas,
  target_institutions, amount_reported, amount_low, amount_high, currency,
  description, source_url, data_source, trust_level, fetched_at, created_at,
  updated_at
) ON TABLE public.influence_filings TO anon, authenticated;

GRANT SELECT (
  id, filing_id, payer_client_id, payer_actor_id, recipient_actor_id,
  recipient_company_id, money_type, amount_low, amount_high, amount_exact,
  currency, period_start, period_end, description, source_url, data_source,
  trust_level, content_hash, fetched_at, created_at
) ON TABLE public.influence_money TO anon, authenticated;

GRANT SELECT (
  id, politician_id, hash, event_type, title, description, source,
  source_url, source_handle, sentiment, entities, evidence_count,
  diff_removed, diff_added, event_timestamp, created_at, trust_level,
  valid_from, valid_to, extraction_model, extraction_confidence,
  pending_review
) ON TABLE public.political_events TO anon, authenticated;

GRANT SELECT (
  politician_id, politician_name, politician_role, politician_country_code,
  politician_jurisdiction, id, country_code, country_name, jurisdiction,
  chamber_id, office_type, office_title, role_patterns, year,
  effective_date, date_to, period, amount, annual_amount, currency,
  annual_amount_eur, source_url, source_label, source_type, trust_level,
  notes, created_at, updated_at
) ON TABLE public.politician_current_office_compensation TO anon, authenticated;

GRANT SELECT (
  id, proposal_id, source_event_id, chamber, vote_method, happened_at,
  result, for_count, against_count, abstain_count, absent_count,
  total_eligible, total_cast, quorum_required, quorum_reached, source_url,
  created_at, updated_at
) ON TABLE public.proposal_vote_events TO anon, authenticated;

GRANT SELECT (
  id, proposal_id, event_id, source_group_id, group_type, group_name,
  for_count, against_count, abstain_count, absent_count, created_at,
  updated_at
) ON TABLE public.proposal_vote_groups TO anon, authenticated;

GRANT SELECT (
  id, proposal_id, event_id, source_record_id, politician_id, voter_name,
  party, vote_position, confidence, created_at, updated_at
) ON TABLE public.proposal_vote_records TO anon, authenticated;

GRANT SELECT (
  id, subject_politician_id, subject_actor_id, affiliation_type,
  affiliation_label, affiliation_entity_id, affiliation_actor_id, claim_text,
  review_status, visible, data_source, source_url, source_title, trust_level,
  confidence, reviewed_at, content_hash, fetched_at, created_at, updated_at
) ON TABLE public.public_affiliations_visible TO anon, authenticated;

GRANT SELECT (
  id, country_code, country_name, jurisdiction, chamber_id, office_type,
  office_title, role_patterns, year, effective_date, date_to, period, amount,
  annual_amount, currency, annual_amount_eur, source_url, source_label,
  source_type, trust_level, notes, created_at, updated_at
) ON TABLE public.public_current_office_compensation TO anon, authenticated;

GRANT SELECT (
  id, country_code, country_name, jurisdiction, chamber_id, office_type,
  office_title, role_patterns, year, effective_date, date_to, period, amount,
  annual_amount, currency, annual_amount_eur, source_url, source_label,
  source_type, trust_level, notes, created_at, updated_at
) ON TABLE public.public_office_compensation TO anon, authenticated;

-- The Sources page needs freshness metadata, never archived article content.
-- Keep the raw table private and publish only one bounded aggregate.
CREATE INDEX IF NOT EXISTS raw_news_articles_outlet_fetched_idx
  ON public.raw_news_articles (outlet_id, fetched_at DESC);

CREATE OR REPLACE FUNCTION public.get_public_news_outlet_sync()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '5s'
AS $$
  WITH totals AS (
    SELECT count(DISTINCT article.outlet_id)::integer AS outlet_count
    FROM public.raw_news_articles AS article
  ),
  sampled AS (
    SELECT
      article.outlet_id,
      max(article.fetched_at) AS last_fetched_at,
      count(*)::integer AS article_count
    FROM public.raw_news_articles AS article
    GROUP BY article.outlet_id
    ORDER BY article.outlet_id
    LIMIT 500
  )
  SELECT jsonb_build_object(
    'items', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'outlet_id', sample.outlet_id,
            'last_fetched_at', sample.last_fetched_at,
            'article_count', sample.article_count
          )
          ORDER BY sample.outlet_id
        )
        FROM sampled AS sample
      ),
      '[]'::jsonb
    ),
    'total', totals.outlet_count,
    'truncated', totals.outlet_count > 500
  )
  FROM totals;
$$;

REVOKE ALL ON FUNCTION public.get_public_news_outlet_sync() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_news_outlet_sync()
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.get_public_news_outlet_sync() IS
  'Bounded public outlet freshness metadata; never returns raw article text, URLs, titles, payloads, candidates, or processing state.';
