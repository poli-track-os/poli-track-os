import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

const db = supabase as any;

const INFLUENCE_OVERVIEW_COLUMNS = 'filings_total, clients_total, actors_total, companies_total, contacts_total, money_rows_total, recorded_amount_total';
const INFLUENCE_ACTOR_COLUMNS = 'id, entity_id, actor_kind, name, normalized_name, country_code, country_name, jurisdiction, sector, description, website, is_pep, is_state_linked, external_id, data_source, source_url, trust_level, fetched_at, created_at, updated_at';
const INFLUENCE_CLIENT_COLUMNS = 'id, entity_id, actor_id, company_id, external_client_id, name, normalized_name, client_kind, country_code, country_name, principal_country_code, principal_country_name, sector, is_foreign_principal, data_source, source_url, trust_level, fetched_at, created_at, updated_at';
const INFLUENCE_CONTACT_COLUMNS = 'id, filing_id, lobby_actor_id, client_id, target_politician_id, target_actor_id, target_name, target_institution, target_country_code, contact_date, contact_type, subject, location, source_url, data_source, trust_level, content_hash, fetched_at, created_at';
const INFLUENCE_FILING_COLUMNS = 'id, filing_id, filing_type, registrant_actor_id, registrant_name, client_id, client_name, principal_country_code, principal_country_name, year, quarter, period_start, period_end, issue_areas, target_institutions, amount_reported, amount_low, amount_high, currency, description, source_url, data_source, trust_level, fetched_at, created_at, updated_at';
const INFLUENCE_MONEY_COLUMNS = 'id, filing_id, payer_client_id, payer_actor_id, recipient_actor_id, recipient_company_id, money_type, amount_low, amount_high, amount_exact, currency, period_start, period_end, description, source_url, data_source, trust_level, content_hash, fetched_at, created_at';
const COMPANY_COLUMNS = 'id, entity_id, name, normalized_name, dedupe_key, registry, jurisdiction_code, company_number, legal_form, status, sector, incorporation_date, dissolution_date, website, source_url, data_source, fetched_at, created_at, updated_at';
const COMPANY_OFFICER_COLUMNS = 'id, company_id, actor_id, name, role, start_date, end_date, source_url, data_source, content_hash, fetched_at, created_at';
const PUBLIC_AFFILIATION_COLUMNS = 'id, subject_politician_id, subject_actor_id, affiliation_type, affiliation_label, affiliation_entity_id, affiliation_actor_id, claim_text, review_status, visible, data_source, source_url, source_title, trust_level, confidence, reviewed_at, content_hash, fetched_at, created_at, updated_at';

export interface InfluenceOverviewFilters {
  country?: string;
  principalCountry?: string;
  source?: string;
  sector?: string;
  targetInstitution?: string;
  evidence?: number;
  minAmount?: number;
  maxAmount?: number;
}

export interface InfluenceClient {
  id: string;
  name: string;
  country_code: string | null;
  principal_country_code: string | null;
  sector: string | null;
  is_foreign_principal: boolean;
  data_source?: string;
  source_url?: string | null;
}

export interface InfluenceMoney {
  id: string;
  payer_client_id: string | null;
  recipient_actor_id: string | null;
  recipient_company_id: string | null;
  money_type: string;
  amount_low: number | null;
  amount_high: number | null;
  amount_exact: number | null;
  currency: string;
  description: string | null;
  data_source: string;
  trust_level: number | null;
  source_url: string | null;
}

export interface InfluenceContact {
  id: string;
  filing_id: string | null;
  lobby_actor_id: string | null;
  client_id: string | null;
  target_politician_id: string | null;
  target_actor_id: string | null;
  target_name: string | null;
  target_institution: string | null;
  target_country_code: string | null;
  contact_date: string | null;
  contact_type: string;
  subject: string | null;
  location: string | null;
  data_source: string;
  trust_level: number | null;
  source_url: string | null;
}

export interface InfluenceFiling {
  id: string;
  filing_id: string;
  filing_type: string;
  registrant_actor_id: string | null;
  registrant_name: string | null;
  client_id: string | null;
  client_name: string | null;
  principal_country_code: string | null;
  year: number | null;
  quarter: number | null;
  issue_areas: string[];
  target_institutions: string[];
  amount_reported: number | null;
  amount_low: number | null;
  amount_high: number | null;
  currency: string;
  description: string | null;
  source_url: string | null;
  data_source: string;
  trust_level: number | null;
}

export interface PublicAffiliation {
  id: string;
  affiliation_type: string;
  affiliation_label: string;
  claim_text: string | null;
  source_url: string;
  source_title: string | null;
  trust_level: number | null;
  review_status: string;
  visible: boolean;
}

function amount(row: Pick<InfluenceMoney, 'amount_exact' | 'amount_high' | 'amount_low'>) {
  return Number(row.amount_exact ?? row.amount_high ?? row.amount_low ?? 0);
}

export function formatInfluenceAmount(value: number | null | undefined, currency = 'USD') {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
    maximumFractionDigits: 0,
  }).format(value);
}

function applyEvidenceFilter<T extends { trust_level: number | null }>(rows: T[], evidence = 4) {
  return rows.filter((row) => row.trust_level === null || row.trust_level <= evidence);
}

export function useInfluenceOverview(filters: InfluenceOverviewFilters = {}) {
  return useQuery({
    queryKey: ['influence-overview', filters],
    queryFn: async () => {
      let clientsQuery = db
        .from('influence_clients')
        .select(INFLUENCE_CLIENT_COLUMNS)
        .limit(2000);
      if (filters.country) clientsQuery = clientsQuery.eq('country_code', filters.country.toUpperCase());
      if (filters.principalCountry) clientsQuery = clientsQuery.eq('principal_country_code', filters.principalCountry.toUpperCase());
      if (filters.sector) clientsQuery = clientsQuery.ilike('sector', `%${filters.sector}%`);

      let contactsQuery = db
        .from('influence_contacts')
        .select(INFLUENCE_CONTACT_COLUMNS)
        .limit(3000);
      if (filters.country) contactsQuery = contactsQuery.eq('target_country_code', filters.country.toUpperCase());
      if (filters.source) contactsQuery = contactsQuery.eq('data_source', filters.source);
      if (filters.targetInstitution) contactsQuery = contactsQuery.ilike('target_institution', `%${filters.targetInstitution}%`);

      let moneyQuery = db
        .from('influence_money')
        .select(INFLUENCE_MONEY_COLUMNS)
        .limit(5000);
      if (filters.source) moneyQuery = moneyQuery.eq('data_source', filters.source);

      const [clientsRes, contactsRes, moneyRes, overviewRes] = await Promise.all([
        clientsQuery,
        contactsQuery,
        moneyQuery,
        db.from('influence_registry_overview').select(INFLUENCE_OVERVIEW_COLUMNS).maybeSingle(),
      ]);
      if (clientsRes.error) throw clientsRes.error;
      if (contactsRes.error) throw contactsRes.error;
      if (moneyRes.error) throw moneyRes.error;

      const evidence = filters.evidence ?? 4;
      const clients = (clientsRes.data || []) as InfluenceClient[];
      const clientById = new Map(clients.map((client) => [client.id, client]));
      const clientIds = new Set(clientById.keys());
      const contacts = applyEvidenceFilter((contactsRes.data || []) as InfluenceContact[], evidence)
        .filter((row) => !row.client_id || clientIds.has(row.client_id));
      const money = applyEvidenceFilter((moneyRes.data || []) as InfluenceMoney[], evidence)
        .filter((row) => !row.payer_client_id || clientIds.has(row.payer_client_id))
        .filter((row) => {
          const value = amount(row);
          if (filters.minAmount && value < filters.minAmount) return false;
          if (filters.maxAmount && value > filters.maxAmount) return false;
          return true;
        });

      const spendByClient = new Map<string, { id: string; name: string; amount: number; sector: string | null; principal_country_code: string | null }>();
      for (const row of money) {
        if (!row.payer_client_id) continue;
        const client = clientById.get(row.payer_client_id);
        if (!client) continue;
        const existing = spendByClient.get(client.id) || {
          id: client.id,
          name: client.name,
          amount: 0,
          sector: client.sector,
          principal_country_code: client.principal_country_code,
        };
        existing.amount += amount(row);
        spendByClient.set(client.id, existing);
      }

      const targetCounts = new Map<string, { name: string; count: number }>();
      const sourceCounts = new Map<string, { name: string; count: number }>();
      for (const row of contacts) {
        const target = row.target_institution || row.target_name;
        if (target) targetCounts.set(target, { name: target, count: (targetCounts.get(target)?.count || 0) + 1 });
        sourceCounts.set(row.data_source, { name: row.data_source, count: (sourceCounts.get(row.data_source)?.count || 0) + 1 });
      }
      for (const row of money) sourceCounts.set(row.data_source, { name: row.data_source, count: (sourceCounts.get(row.data_source)?.count || 0) + 1 });

      return {
        overview: overviewRes.data || null,
        clients,
        contacts,
        money,
        topSpenders: [...spendByClient.values()].sort((a, b) => b.amount - a.amount).slice(0, 25),
        topTargets: [...targetCounts.values()].sort((a, b) => b.count - a.count).slice(0, 25),
        sourceCounts: [...sourceCounts.values()].sort((a, b) => b.count - a.count),
      };
    },
  });
}

export function useInfluenceOrg(id: string | undefined) {
  return useQuery({
    queryKey: ['influence-org', id],
    queryFn: async () => {
      if (!id) return null;
      const [actorRes, clientRes, companyRes, filingsRes, contactsRes, moneyRes, officersRes] = await Promise.all([
        db.from('influence_actors').select(INFLUENCE_ACTOR_COLUMNS).eq('id', id).maybeSingle(),
        db.from('influence_clients').select(INFLUENCE_CLIENT_COLUMNS).eq('id', id).maybeSingle(),
        db.from('companies').select(COMPANY_COLUMNS).eq('id', id).maybeSingle(),
        db.from('influence_filings').select(INFLUENCE_FILING_COLUMNS).or(`client_id.eq.${id},registrant_actor_id.eq.${id}`).limit(300),
        db.from('influence_contacts').select(INFLUENCE_CONTACT_COLUMNS).or(`client_id.eq.${id},lobby_actor_id.eq.${id},target_actor_id.eq.${id}`).limit(300),
        db.from('influence_money').select(INFLUENCE_MONEY_COLUMNS).or(`payer_client_id.eq.${id},recipient_actor_id.eq.${id},recipient_company_id.eq.${id}`).limit(300),
        db.from('company_officers').select(`${COMPANY_OFFICER_COLUMNS}, companies(id, name, jurisdiction_code, sector)`).eq('company_id', id).limit(200),
      ]);
      if (actorRes.error) throw actorRes.error;
      if (clientRes.error) throw clientRes.error;
      if (companyRes.error) throw companyRes.error;
      return {
        actor: actorRes.data,
        client: clientRes.data,
        company: companyRes.data,
        filings: (filingsRes.data || []) as InfluenceFiling[],
        contacts: (contactsRes.data || []) as InfluenceContact[],
        money: (moneyRes.data || []) as InfluenceMoney[],
        officers: officersRes.data || [],
        ownership: [],
        ownershipNotice: 'Beneficial-ownership conclusions are excluded until independently reviewed and published.',
      };
    },
    enabled: !!id,
  });
}

export function useInfluencePerson(id: string | undefined) {
  return useQuery({
    queryKey: ['influence-person', id],
    queryFn: async () => {
      if (!id) return null;
      const [actorRes, contactsRes, rolesRes, affiliationsRes] = await Promise.all([
        db.from('influence_actors').select(INFLUENCE_ACTOR_COLUMNS).eq('id', id).maybeSingle(),
        db.from('influence_contacts').select(INFLUENCE_CONTACT_COLUMNS).or(`lobby_actor_id.eq.${id},target_actor_id.eq.${id},target_politician_id.eq.${id}`).limit(300),
        db.from('company_officers').select(`${COMPANY_OFFICER_COLUMNS}, companies(id, name, jurisdiction_code, sector)`).eq('actor_id', id).limit(200),
        db
          .from('public_affiliations_visible')
          .select(PUBLIC_AFFILIATION_COLUMNS)
          .or(`subject_actor_id.eq.${id},subject_politician_id.eq.${id}`)
          .eq('visible', true)
          .eq('review_status', 'approved'),
      ]);
      if (actorRes.error) throw actorRes.error;
      if (contactsRes.error) throw contactsRes.error;
      if (rolesRes.error) throw rolesRes.error;
      if (affiliationsRes.error) throw affiliationsRes.error;
      return {
        actor: actorRes.data,
        contacts: (contactsRes.data || []) as InfluenceContact[],
        companyRoles: rolesRes.data || [],
        publicAffiliations: (affiliationsRes.data || []) as PublicAffiliation[],
      };
    },
    enabled: !!id,
  });
}

export function useInfluenceCountry(code: string | undefined) {
  return useQuery({
    queryKey: ['influence-country', code],
    queryFn: async () => {
      if (!code) return null;
      const country = code.toUpperCase();
      const [clientsRes, filingsRes, contactsRes, moneyRes] = await Promise.all([
        db.from('influence_clients').select(INFLUENCE_CLIENT_COLUMNS).or(`country_code.eq.${country},principal_country_code.eq.${country}`).limit(1000),
        db.from('influence_filings').select(INFLUENCE_FILING_COLUMNS).eq('principal_country_code', country).limit(1000),
        db.from('influence_contacts').select(INFLUENCE_CONTACT_COLUMNS).eq('target_country_code', country).limit(1000),
        db.from('influence_money').select(INFLUENCE_MONEY_COLUMNS).limit(3000),
      ]);
      if (clientsRes.error) throw clientsRes.error;
      if (filingsRes.error) throw filingsRes.error;
      if (contactsRes.error) throw contactsRes.error;
      if (moneyRes.error) throw moneyRes.error;
      const clients = (clientsRes.data || []) as InfluenceClient[];
      const ids = new Set(clients.map((client) => client.id));
      const money = ((moneyRes.data || []) as InfluenceMoney[]).filter((row) => row.payer_client_id && ids.has(row.payer_client_id));
      return {
        country,
        clients,
        filings: (filingsRes.data || []) as InfluenceFiling[],
        contacts: (contactsRes.data || []) as InfluenceContact[],
        money,
        recordedAmount: money.reduce((sum, row) => sum + amount(row), 0),
      };
    },
    enabled: !!code,
  });
}

export function useInfluenceNetwork(seed: string | null) {
  return useQuery({
    queryKey: ['influence-network', seed],
    queryFn: async () => {
      if (!seed) return { nodes: [], edges: [], reviewNotice: 'Beneficial-ownership conclusions are excluded until independently reviewed and published.' };
      const [contactsRes, moneyRes, officersRes] = await Promise.all([
        db.from('influence_contacts').select(INFLUENCE_CONTACT_COLUMNS).or(`lobby_actor_id.eq.${seed},target_actor_id.eq.${seed},target_politician_id.eq.${seed},client_id.eq.${seed}`).limit(200),
        db.from('influence_money').select(INFLUENCE_MONEY_COLUMNS).or(`payer_client_id.eq.${seed},recipient_actor_id.eq.${seed},recipient_company_id.eq.${seed}`).limit(200),
        db.from('company_officers').select(COMPANY_OFFICER_COLUMNS).or(`actor_id.eq.${seed},company_id.eq.${seed}`).limit(200),
      ]);
      if (contactsRes.error) throw contactsRes.error;
      if (moneyRes.error) throw moneyRes.error;
      if (officersRes.error) throw officersRes.error;
      return {
        nodes: [{ id: seed, label: seed, kind: 'seed' }],
        edges: [
          ...((contactsRes.data || []) as InfluenceContact[]).map((row) => ({ ...row, predicate: 'met_with' })),
          ...((moneyRes.data || []) as InfluenceMoney[]).map((row) => ({ ...row, predicate: 'paid_by', amount: amount(row) })),
          ...(officersRes.data || []).map((row: any) => ({ ...row, predicate: 'officer_of' })),
        ],
        reviewNotice: 'Beneficial-ownership conclusions are excluded until independently reviewed and published.',
      };
    },
    enabled: !!seed,
  });
}

export function useInfluenceRelationshipSummary() {
  return useQuery({
    queryKey: ['influence-relationship-summary'],
    queryFn: async () => {
      const [contactsRes, moneyRes, officersRes] = await Promise.all([
        db.from('influence_contacts').select('id, target_institution, target_country_code, data_source').limit(500),
        db.from('influence_money').select('id, amount_low, amount_high, amount_exact, currency, data_source').limit(500),
        db.from('company_officers').select('id, role, name, company_id, data_source').limit(500),
      ]);
      if (contactsRes.error) throw contactsRes.error;
      if (moneyRes.error) throw moneyRes.error;
      if (officersRes.error) throw officersRes.error;
      return {
        contacts: contactsRes.data || [],
        money: moneyRes.data || [],
        officers: officersRes.data || [],
        reviewNotice: 'Beneficial-ownership conclusions are excluded until independently reviewed and published.',
      };
    },
  });
}
