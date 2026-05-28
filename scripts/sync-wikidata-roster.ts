#!/usr/bin/env node
// Universal legislator roster ingester via Wikidata SPARQL.
//
// Reads data/source-catalog/wikidata-rosters.json, runs a SPARQL query per
// (country, chamber) to fetch currently-serving members, and UPSERTs them
// into public.politicians with data_source='wikidata_roster' and
// source_url=https://www.wikidata.org/wiki/<QID>.
//
// Usage:
//   node --experimental-strip-types scripts/sync-wikidata-roster.ts \
//        --country US --apply                  # one country
//   node --experimental-strip-types scripts/sync-wikidata-roster.ts \
//        --apply                                # every country in the catalog
//
// Defaults to dry-run. Operators should run --dry-run first and verify the
// returned count is >= expected_member_count_floor before flipping
// enabled: true on a country in the catalog.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const USER_AGENT = 'poli-track-os wikidata-roster-sync (+https://github.com/poli-track-os/poli-track-os)';
const SPARQL_URL = 'https://query.wikidata.org/sparql';
// Wikidata's hard SPARQL ceiling is 60s server-side; if a query exceeds
// that the endpoint returns either a TimeoutException or, more commonly,
// an empty result. Set client timeout above the server ceiling and rely
// on Wikidata's own bound to free the connection.
const QUERY_TIMEOUT_MS = 90000;

interface Chamber {
  name: string;
  position_qid: string;
  /** Optional parliamentary-term qualifier (pq:P2937 = ?). When present,
   * filter the P39 statements to only those whose term equals this QID.
   * Most accurate filter for currently-serving members; not all countries
   * have term qualifiers populated on Wikidata. */
  parliamentary_term_qid?: string;
  min_start_date: string;
  role_label: string;
  jurisdiction: string;
}

interface CountryEntry {
  country_code: string;
  country_name: string;
  language: string;
  enabled: boolean;
  expected_member_count_floor: number;
  chambers: Chamber[];
}

interface Catalog {
  schema_version: number;
  updated_at: string;
  countries: CountryEntry[];
}

interface Args {
  apply: boolean;
  countries: string[] | null;
  limit: number | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, countries: null, limit: null };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--apply') { args.apply = true; continue; }
    if (t === '--country') {
      const next = argv[++i];
      if (!next) throw new Error('--country requires a value');
      args.countries = next.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
      continue;
    }
    if (t === '--limit') {
      const next = argv[++i];
      args.limit = next ? parseInt(next, 10) : null;
      continue;
    }
    if (t === '--help' || t === '-h') {
      console.log('scripts/sync-wikidata-roster.ts [--apply] [--country US,GB,...] [--limit N]');
      process.exit(0);
    }
    throw new Error(`Unknown argument: ${t}`);
  }
  return args;
}

function loadEnvFile(filePath: string, shellEnvKeys: Set<string>, overwrite = false) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sep = line.indexOf('=');
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim();
    let value = line.slice(sep + 1).trim();
    if (!key) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (shellEnvKeys.has(key)) continue;
    if (!overwrite && process.env[key]) continue;
    process.env[key] = value;
  }
}

function loadLocalEnv() {
  const shellEnvKeys = new Set(Object.keys(process.env));
  const root = process.cwd();
  loadEnvFile(path.join(root, '.env'), shellEnvKeys);
  loadEnvFile(path.join(root, '.env.local'), shellEnvKeys, true);
}

function getSupabase(apply: boolean): SupabaseClient {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  if (!url) throw new Error('Missing SUPABASE_URL');
  const key = apply
    ? process.env.SUPABASE_SERVICE_ROLE_KEY
    : process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!key) throw new Error('Missing Supabase credentials');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

interface MemberRow {
  qid: string;
  name: string;
  party_name: string | null;
  party_qid: string | null;
  party_abbreviation: string | null;
  start_time: string | null;
  birth_year: number | null;
  twitter_handle: string | null;
  image_url: string | null;
  wikipedia_url: string | null;
}

async function querySparql(sparql: string): Promise<unknown> {
  const url = `${SPARQL_URL}?format=json&query=${encodeURIComponent(sparql)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/sparql-results+json' },
    signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`SPARQL ${res.status}: ${text.slice(0, 400)}`);
  }
  return res.json();
}

function buildQuery(chamber: Chamber, language: string): string {
  // Currently-serving members:
  //   - has P39 statement with ps:P39 = chamber.position_qid
  //   - either no pq:P582 end time, or end time is in the future
  //   - pq:P580 start time >= chamber.min_start_date
  //
  // We deliberately filter on start_time as the primary signal because
  // Wikidata is incomplete on end-time qualifiers for historical members.
  //
  // Also pulls (best-effort): party label + abbreviation, birth year,
  // Twitter handle (P2002), image (P18), and the English Wikipedia
  // article URL via the sitelinks service.
  // When parliamentary_term_qid is set, that's the strongest filter
  // (Wikidata's own assertion that this is current-term membership).
  // When it's absent we fall back to a loose "started after X AND no past
  // end-time" filter, with start_time OPTIONAL so rosters with missing
  // start qualifiers still return rows.
  const termFilter = chamber.parliamentary_term_qid
    ? `?statement pq:P2937 wd:${chamber.parliamentary_term_qid} .`
    : '';
  const startFilter = chamber.parliamentary_term_qid
    ? `OPTIONAL { ?statement pq:P580 ?startTime . }`
    : `OPTIONAL { ?statement pq:P580 ?startTime . }
       FILTER (!BOUND(?startTime) || ?startTime >= "${chamber.min_start_date}T00:00:00Z"^^xsd:dateTime)`;
  return `
    SELECT ?person ?personLabel ?partyQid ?partyLabel ?partyAbbrev
           ?startTime ?birthYear ?twitter ?image ?article WHERE {
      ?person wdt:P31 wd:Q5 ;
              p:P39 ?statement .
      ?statement ps:P39 wd:${chamber.position_qid} .
      ${termFilter}
      ${startFilter}
      FILTER NOT EXISTS {
        ?statement pq:P582 ?endTime .
        FILTER (?endTime < NOW())
      }
      OPTIONAL {
        ?person p:P102 ?partyStmt .
        ?partyStmt ps:P102 ?partyQid .
        FILTER NOT EXISTS {
          ?partyStmt pq:P582 ?partyEnd .
          FILTER (?partyEnd < NOW())
        }
        OPTIONAL { ?partyQid wdt:P1813 ?partyAbbrev . }
      }
      OPTIONAL {
        ?person wdt:P569 ?birthDate .
        BIND (YEAR(?birthDate) AS ?birthYear)
      }
      OPTIONAL { ?person wdt:P2002 ?twitter . }
      OPTIONAL { ?person wdt:P18 ?image . }
      OPTIONAL {
        ?article schema:about ?person ;
                 schema:isPartOf <https://en.wikipedia.org/> .
      }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "${language},en". }
    }
    LIMIT 5000
  `;
}

function parseMembers(json: unknown): MemberRow[] {
  const results = (json as { results?: { bindings?: Array<Record<string, { value: string }>> } })
    ?.results?.bindings ?? [];
  const byQid = new Map<string, MemberRow>();
  for (const r of results) {
    const personUri = r['person']?.value;
    if (!personUri) continue;
    const qid = personUri.split('/').pop() || personUri;
    const existing = byQid.get(qid);
    const row: MemberRow = existing ?? {
      qid,
      name: r['personLabel']?.value || qid,
      party_name: r['partyLabel']?.value || null,
      party_qid: r['partyQid']?.value?.split('/').pop() || null,
      party_abbreviation: r['partyAbbrev']?.value || null,
      start_time: r['startTime']?.value || null,
      birth_year: r['birthYear']?.value ? parseInt(r['birthYear'].value, 10) : null,
      twitter_handle: r['twitter']?.value || null,
      image_url: r['image']?.value || null,
      wikipedia_url: r['article']?.value || null,
    };
    // Prefer latest start_time if duplicate rows.
    const start = r['startTime']?.value;
    if (start && (!row.start_time || start > row.start_time)) {
      row.start_time = start;
    }
    // Fill in optional fields if existing row is missing them.
    if (!row.party_name && r['partyLabel']?.value) row.party_name = r['partyLabel'].value;
    if (!row.party_abbreviation && r['partyAbbrev']?.value) row.party_abbreviation = r['partyAbbrev'].value;
    if (!row.twitter_handle && r['twitter']?.value) row.twitter_handle = r['twitter'].value;
    if (!row.image_url && r['image']?.value) row.image_url = r['image'].value;
    if (!row.wikipedia_url && r['article']?.value) row.wikipedia_url = r['article'].value;
    byQid.set(qid, row);
  }
  return Array.from(byQid.values());
}

async function ensureRunLog(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await supabase
    .from('scrape_runs')
    .insert({ source_type: 'wikidata_roster', status: 'running' })
    .select('id')
    .single();
  if (error) {
    console.error('startRun failed:', error.message);
    return null;
  }
  return (data?.id as string) ?? null;
}

async function finishRunLog(
  supabase: SupabaseClient,
  runId: string | null,
  status: 'completed' | 'failed',
  fetched: number,
  created: number,
  updated: number,
  errorMessage: string | null,
) {
  if (!runId) return;
  await supabase.from('scrape_runs').update({
    status,
    records_fetched: fetched,
    records_created: created,
    records_updated: updated,
    completed_at: new Date().toISOString(),
    error_message: errorMessage,
  }).eq('id', runId);
}

async function upsertMember(
  supabase: SupabaseClient,
  country: CountryEntry,
  chamber: Chamber,
  member: MemberRow,
): Promise<'created' | 'updated' | 'skipped'> {
  const externalId = `wikidata:${member.qid}`;
  const sourceUrl = `https://www.wikidata.org/wiki/${member.qid}`;

  const { data: existing } = await supabase
    .from('politicians')
    .select('id, name, party_name, party_abbreviation, twitter_handle, photo_url, wikipedia_url')
    .eq('external_id', externalId)
    .limit(1)
    .maybeSingle();

  // Normalize Twitter handle to a leading-@ form like the rest of the
  // app expects.
  const twitter = member.twitter_handle
    ? (member.twitter_handle.startsWith('@') ? member.twitter_handle : `@${member.twitter_handle}`)
    : null;

  const row = {
    external_id: externalId,
    name: member.name,
    country_code: country.country_code,
    country_name: country.country_name,
    party_name: member.party_name,
    party_abbreviation: member.party_abbreviation,
    role: chamber.role_label,
    jurisdiction: chamber.jurisdiction,
    in_office_since: member.start_time ? member.start_time.slice(0, 10) : null,
    birth_year: member.birth_year,
    twitter_handle: twitter,
    photo_url: member.image_url,
    wikipedia_url: member.wikipedia_url,
    data_source: 'wikidata_roster' as const,
    source_url: sourceUrl,
  };

  if (!existing) {
    const { error } = await supabase.from('politicians').insert(row);
    if (error) {
      if (/duplicate/i.test(error.message)) return 'skipped';
      throw new Error(`insert ${member.name}: ${error.message}`);
    }
    return 'created';
  }
  // Backfill any missing fields from the new payload, never overwrite
  // existing better data from a national-roster source.
  const updates: Record<string, unknown> = { };
  if (!existing.party_name && member.party_name) updates.party_name = member.party_name;
  if (!existing.party_abbreviation && member.party_abbreviation) updates.party_abbreviation = member.party_abbreviation;
  if (!existing.twitter_handle && twitter) updates.twitter_handle = twitter;
  if (!existing.photo_url && member.image_url) updates.photo_url = member.image_url;
  if (!existing.wikipedia_url && member.wikipedia_url) updates.wikipedia_url = member.wikipedia_url;
  if (Object.keys(updates).length === 0) return 'skipped';
  const { error } = await supabase
    .from('politicians')
    .update(updates)
    .eq('id', existing.id);
  if (error) throw new Error(`update ${member.name}: ${error.message}`);
  return 'updated';
}

async function processCountry(
  supabase: SupabaseClient | null,
  country: CountryEntry,
  apply: boolean,
  limit: number | null,
): Promise<{ fetched: number; created: number; updated: number; chambers: Array<{ name: string; fetched: number }> }> {
  const chamberSummaries: Array<{ name: string; fetched: number }> = [];
  let fetched = 0;
  let created = 0;
  let updated = 0;

  for (const chamber of country.chambers) {
    const sparql = buildQuery(chamber, country.language);
    let json: unknown;
    try {
      json = await querySparql(sparql);
    } catch (e) {
      console.error(`  ${country.country_code} / ${chamber.name}: SPARQL failed: ${e instanceof Error ? e.message : e}`);
      chamberSummaries.push({ name: chamber.name, fetched: 0 });
      continue;
    }
    const members = parseMembers(json);
    const sliced = limit ? members.slice(0, limit) : members;
    fetched += sliced.length;
    chamberSummaries.push({ name: chamber.name, fetched: sliced.length });

    if (!apply || !supabase) continue;
    for (const m of sliced) {
      try {
        const r = await upsertMember(supabase, country, chamber, m);
        if (r === 'created') created += 1;
        if (r === 'updated') updated += 1;
      } catch (e) {
        console.error(`  upsert ${m.name} failed: ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  return { fetched, created, updated, chambers: chamberSummaries };
}

async function main() {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));

  const catalogPath = path.resolve('data/source-catalog/wikidata-rosters.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as Catalog;
  const filter = args.countries ? new Set(args.countries) : null;
  const selected = catalog.countries.filter((c) => filter === null || filter.has(c.country_code));
  if (selected.length === 0) {
    console.error('No countries matched. Available:', catalog.countries.map((c) => c.country_code).join(', '));
    process.exit(1);
  }

  const supabase = args.apply ? getSupabase(true) : null;
  const runId = supabase ? await ensureRunLog(supabase) : null;

  let totalFetched = 0;
  let totalCreated = 0;
  let totalUpdated = 0;
  const summary: Array<Record<string, unknown>> = [];

  try {
    for (const country of selected) {
      console.error(`[${country.country_code}] ${country.country_name} (catalog enabled=${country.enabled})`);
      const r = await processCountry(supabase, country, args.apply, args.limit);
      totalFetched += r.fetched;
      totalCreated += r.created;
      totalUpdated += r.updated;
      summary.push({
        country: country.country_code,
        fetched: r.fetched,
        created: r.created,
        updated: r.updated,
        floor_met: r.fetched >= country.expected_member_count_floor,
        expected_floor: country.expected_member_count_floor,
        chambers: r.chambers,
      });
    }
    if (supabase) await finishRunLog(supabase, runId, 'completed', totalFetched, totalCreated, totalUpdated, null);
  } catch (e) {
    if (supabase) await finishRunLog(supabase, runId, 'failed', totalFetched, totalCreated, totalUpdated, e instanceof Error ? e.message : String(e));
    throw e;
  }

  console.log(JSON.stringify({
    apply: args.apply,
    countries: summary,
    totals: { fetched: totalFetched, created: totalCreated, updated: totalUpdated },
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
