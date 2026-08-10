#!/usr/bin/env node
// Collect direct, not-explicitly-ended business-affiliation statements for the existing
// politician roster. Network access can be forced through a loopback Tor
// SOCKS proxy. Applying a bundle creates only hidden `pending_review`
// relationships and matching review-queue rows.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  extractWikidataBoardMembershipLinks,
  extractWikidataBusinessLinks,
  wikidataEnglishLabel,
  wikidataQidFromExternalId,
  type WikidataBusinessLink,
  type WikidataEntity,
} from '../src/lib/wikidata-business-links.ts';
import { loadLocalEnv } from './influence-sync-helpers.ts';
import { assertSuccessful, torCurl } from './tor-curl.ts';

const USER_AGENT = 'poli-track wikidata-business-link-collector/1.0 (https://github.com/poli-track-os/poli-track-os)';
const DATA_SOURCE = 'wikidata_business_links';
const DEFAULT_OUTPUT = path.join('data', 'wikidata-business-links', 'live', new Date().toISOString().slice(0, 10));
const PAGE_SIZE = 1000;

type Args = {
  apply: boolean;
  limit: number | null;
  country: string | null;
  output: string;
  torSocks: string | null;
  allowDirectNetwork: boolean;
  batchSize: number;
};

type Politician = {
  id: string;
  name: string;
  country_code: string | null;
  external_id: string | null;
  entity_id: string | null;
  data_source: string | null;
  source_url: string | null;
};

type ResolvedPolitician = Politician & {
  wikidataQid: string;
  wikidataQidSource: 'external_id' | 'entity_alias';
};

type CollectedLink = WikidataBusinessLink & {
  subjectPoliticianId: string;
  subjectEntityId: string;
  subjectCountryCode: string | null;
  objectLabel: string;
  sourceUrl: string;
  evidenceSha256: string;
  retrievedAt: string;
};

type CollectionReport = {
  generated_at: string;
  mode: 'dry-run' | 'apply';
  network: { tor_required: boolean; socks_proxy: string | null };
  roster: {
    total: number;
    with_direct_wikidata_qid: number;
    with_wikidata_alias_qid: number;
    with_wikidata_qid_and_entity: number;
    missing_wikidata_qid: number;
    missing_entity_id: number;
    scanned: number;
    unresolved_by_country: Record<string, number>;
    unresolved_by_source: Record<string, number>;
  };
  coverage: {
    politicians_with_links: number;
    politicians_without_links_in_selected_properties: number;
    links_total: number;
    by_predicate: Record<string, number>;
    by_country: Record<string, number>;
    note: string;
  };
  artifacts: { raw_directory: string; normalized_links: string; unresolved_identities: string };
  apply: null | {
    object_entities_created: number;
    aliases_created: number;
    sources_attempted: number;
    relationships_created: number;
    review_rows_created: number;
  };
  limitations: string[];
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    apply: false,
    limit: null,
    country: null,
    output: DEFAULT_OUTPUT,
    torSocks: process.env.POLI_TRACK_TOR_SOCKS ?? null,
    allowDirectNetwork: false,
    batchSize: 50,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = () => {
      const value = argv[++index];
      if (!value) throw new Error(`Missing value for ${token}`);
      return value;
    };
    if (token === '--apply') args.apply = true;
    else if (token === '--limit') {
      const raw = next();
      args.limit = raw === 'all' ? null : Number.parseInt(raw, 10);
    } else if (token === '--country') args.country = next().toUpperCase();
    else if (token === '--output') args.output = next();
    else if (token === '--tor-socks') args.torSocks = next();
    else if (token === '--allow-direct-network') args.allowDirectNetwork = true;
    else if (token === '--batch-size') args.batchSize = Number.parseInt(next(), 10);
    else if (token === '--help' || token === '-h') {
      console.log('collect-wikidata-business-links.ts [--apply] [--limit N|all] [--country CH] [--output dir] [--tor-socks 127.0.0.1:19050] [--allow-direct-network] [--batch-size 1..50]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${token}`);
  }
  if (args.limit !== null && (!Number.isInteger(args.limit) || args.limit < 1)) throw new Error('Invalid --limit');
  if (!Number.isInteger(args.batchSize) || args.batchSize < 1 || args.batchSize > 50) throw new Error('--batch-size must be 1-50');
  if (args.country && !/^[A-Z]{2}$/.test(args.country)) throw new Error('--country must be an ISO alpha-2 code');
  if (!args.torSocks && !args.allowDirectNetwork) {
    throw new Error('Network collection requires --tor-socks; use --allow-direct-network only after explicitly accepting IP exposure');
  }
  return args;
}

function ensurePrivateDirectory(directory: string) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
}

function writePrivate(filePath: string, text: string) {
  ensurePrivateDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, text, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function deterministicUuid(value: string) {
  const hex = sha256(value);
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function cleanText(value: string, maximum: number) {
  const withoutControls = [...value].map((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : character;
  }).join('');
  return withoutControls.replace(/\s+/g, ' ').trim().slice(0, maximum);
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < values.length; offset += size) result.push(values.slice(offset, offset + size));
  return result;
}

class RestClient {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceRoleKey: string,
    private readonly torSocks: string | undefined,
  ) {}

  private async request<T>(
    table: string,
    query: URLSearchParams,
    options: { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown; prefer?: string; range?: string } = {},
  ): Promise<T> {
    const url = new URL(`/rest/v1/${table}`, this.baseUrl);
    url.search = query.toString();
    const response = await torCurl({
      url: url.toString(),
      method: options.method,
      torSocks: this.torSocks,
      timeoutSeconds: 90,
      headers: {
        Accept: 'application/json',
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.prefer ? { Prefer: options.prefer } : {}),
        ...(options.range ? { Range: options.range } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const body = assertSuccessful(response, `${options.method ?? 'GET'} ${table}`);
    if (body === '') return undefined as T;
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new Error(`${table} returned invalid JSON`);
    }
  }

  async all<T>(table: string, query: URLSearchParams): Promise<T[]> {
    const rows: T[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await this.request<T[]>(table, query, { range: `${offset}-${offset + PAGE_SIZE - 1}` });
      rows.push(...page);
      if (page.length < PAGE_SIZE) break;
    }
    return rows;
  }

  async insert<T>(
    table: string,
    rows: unknown[],
    options: { onConflict?: string; ignoreDuplicates?: boolean; returnRows?: boolean } = {},
  ): Promise<T[]> {
    if (rows.length === 0) return [];
    const query = new URLSearchParams();
    if (options.onConflict) query.set('on_conflict', options.onConflict);
    const prefer = [
      options.onConflict ? `resolution=${options.ignoreDuplicates ? 'ignore' : 'merge'}-duplicates` : null,
      `return=${options.returnRows === false ? 'minimal' : 'representation'}`,
    ].filter(Boolean).join(',');
    const result = await this.request<T[] | undefined>(table, query, { method: 'POST', body: rows, prefer });
    return result ?? [];
  }
}

function credentials() {
  loadLocalEnv();
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  if (new URL(url).protocol !== 'https:') throw new Error('SUPABASE_URL must use HTTPS');
  return { url, key };
}

async function fetchRoster(rest: RestClient): Promise<Politician[]> {
  const query = new URLSearchParams({
    select: 'id,name,country_code,external_id,entity_id,data_source,source_url',
    order: 'id.asc',
  });
  return rest.all<Politician>('politicians', query);
}

async function resolvePoliticianQids(rest: RestClient, politicians: Politician[]): Promise<ResolvedPolitician[]> {
  const aliasQidByEntity = new Map<string, string>();
  const entityIds = politicians.flatMap((politician) => politician.entity_id ? [politician.entity_id] : []);
  for (const batch of chunks(entityIds, 200)) {
    const aliases = await rest.all<{ entity_id: string; value: string }>('entity_aliases', new URLSearchParams({
      select: 'entity_id,value',
      scheme: 'eq.wikidata',
      entity_id: `in.(${batch.join(',')})`,
    }));
    for (const alias of aliases) {
      if (/^Q[1-9]\d*$/.test(alias.value)) aliasQidByEntity.set(alias.entity_id, alias.value);
    }
  }
  return politicians.flatMap((politician) => {
    if (!politician.entity_id) return [];
    const directQid = wikidataQidFromExternalId(politician.external_id);
    if (directQid) {
      return [{ ...politician, wikidataQid: directQid, wikidataQidSource: 'external_id' as const }];
    }
    const aliasQid = aliasQidByEntity.get(politician.entity_id);
    return aliasQid
      ? [{ ...politician, wikidataQid: aliasQid, wikidataQidSource: 'entity_alias' as const }]
      : [];
  });
}

async function fetchWikidataEntities(
  qids: string[],
  args: Args,
  rawPath: string,
): Promise<Record<string, WikidataEntity>> {
  const url = new URL('https://www.wikidata.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'wbgetentities',
    ids: qids.join('|'),
    props: 'claims|labels|descriptions',
    languages: 'en',
    languagefallback: '1',
    format: 'json',
    formatversion: '2',
    // The public API is currently reporting a persistent 15-20 second
    // replica lag. Thirty seconds still fails closed during material lag
    // while allowing this bounded, sequential collector to proceed.
    maxlag: '30',
  }).toString();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await torCurl({
      url: url.toString(),
      torSocks: args.torSocks ?? undefined,
      timeoutSeconds: 90,
      retries: 3,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    const body = assertSuccessful(response, `Wikidata batch ${qids[0]}..${qids.at(-1)}`);
    const parsed = JSON.parse(body) as {
      entities?: Record<string, WikidataEntity>;
      error?: { code?: string; info?: string };
    };
    if (!parsed.error) {
      writePrivate(rawPath, body);
      return parsed.entities ?? {};
    }
    writePrivate(rawPath.replace(/\.json$/, `.attempt-${attempt}-error.json`), body);
    if (parsed.error.code !== 'maxlag' || attempt === 5) {
      throw new Error(`Wikidata API error: ${parsed.error.info ?? parsed.error.code ?? 'unknown error'}`);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(2 ** attempt, 16) * 1000));
  }
  throw new Error('Wikidata API retry loop exhausted');
}

async function fetchBoardOrganizationIndex(
  selected: ResolvedPolitician[],
  args: Args,
  rawDirectory: string,
): Promise<Map<string, Set<string>>> {
  const organizationSubjects = new Map<string, Set<string>>();
  const qids = [...new Set(selected.map((politician) => politician.wikidataQid))];
  let batchNumber = 0;
  for (const batch of chunks(qids, 200)) {
    batchNumber += 1;
    const values = batch.map((qid) => `wd:${qid}`).join(' ');
    const query = `SELECT DISTINCT ?person ?organization WHERE {
      VALUES ?person { ${values} }
      ?organization wdt:P3320 ?person .
    }`;
    const url = new URL('https://query.wikidata.org/sparql');
    url.search = new URLSearchParams({ format: 'json', query }).toString();
    const response = await torCurl({
      url: url.toString(),
      torSocks: args.torSocks ?? undefined,
      timeoutSeconds: 90,
      retries: 3,
      headers: { Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT },
    });
    const body = assertSuccessful(response, `Wikidata board index batch ${batchNumber}`);
    writePrivate(path.join(rawDirectory, `board-index-${String(batchNumber).padStart(5, '0')}.json`), body);
    const parsed = JSON.parse(body) as {
      results?: { bindings?: Array<{ person?: { value?: string }; organization?: { value?: string } }> };
    };
    for (const binding of parsed.results?.bindings ?? []) {
      const personQid = binding.person?.value?.match(/\/(Q[1-9]\d*)$/)?.[1];
      const organizationQid = binding.organization?.value?.match(/\/(Q[1-9]\d*)$/)?.[1];
      if (!personQid || !organizationQid) continue;
      const subjects = organizationSubjects.get(organizationQid) ?? new Set<string>();
      subjects.add(personQid);
      organizationSubjects.set(organizationQid, subjects);
    }
  }
  return organizationSubjects;
}

async function collect(rest: RestClient, args: Args) {
  const allPoliticians = await fetchRoster(rest);
  const eligible = await resolvePoliticianQids(rest, allPoliticians);
  const eligibleIds = new Set(eligible.map((politician) => politician.id));
  const unresolved = allPoliticians.filter((politician) => politician.entity_id && !eligibleIds.has(politician.id));
  const selected = eligible
    .filter((politician) => !args.country || politician.country_code === args.country)
    .slice(0, args.limit ?? undefined);
  const rawDirectory = path.join(args.output, 'raw');
  const normalizedPath = path.join(args.output, 'normalized', 'wikidata-business-links.jsonl');
  const unresolvedPath = path.join(args.output, 'normalized', 'unresolved-politician-identities.jsonl');
  ensurePrivateDirectory(rawDirectory);
  const personEntities = new Map<string, WikidataEntity>();
  const links: CollectedLink[] = [];
  const retrievedAt = new Date().toISOString();

  let batchNumber = 0;
  for (const batch of chunks(selected, args.batchSize)) {
    batchNumber += 1;
    const qids = [...new Set(batch.map((politician) => politician.wikidataQid))];
    const entities = await fetchWikidataEntities(
      qids,
      args,
      path.join(rawDirectory, `politicians-${String(batchNumber).padStart(5, '0')}.json`),
    );
    for (const politician of batch) {
      const qid = politician.wikidataQid;
      const entity = entities[qid];
      if (!entity) continue;
      personEntities.set(qid, entity);
      const evidenceSha256 = sha256(JSON.stringify(entity));
      for (const link of extractWikidataBusinessLinks(entity, { qid, name: politician.name }, new Date(retrievedAt))) {
        links.push({
          ...link,
          subjectPoliticianId: politician.id,
          subjectEntityId: politician.entity_id!,
          subjectCountryCode: politician.country_code,
          objectLabel: link.objectQid,
          sourceUrl: `https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`,
          evidenceSha256,
          retrievedAt,
        });
      }
    }
  }

  const boardOrganizationSubjects = await fetchBoardOrganizationIndex(selected, args, rawDirectory);
  const objectQids = [...new Set([
    ...links.map((link) => link.objectQid),
    ...boardOrganizationSubjects.keys(),
  ])].sort();
  const objectEntities = new Map<string, WikidataEntity>();
  batchNumber = 0;
  for (const batch of chunks(objectQids, args.batchSize)) {
    batchNumber += 1;
    const entities = await fetchWikidataEntities(
      batch,
      args,
      path.join(rawDirectory, `objects-${String(batchNumber).padStart(5, '0')}.json`),
    );
    for (const qid of batch) if (entities[qid]) objectEntities.set(qid, entities[qid]);
  }
  for (const link of links) {
    link.objectLabel = cleanText(wikidataEnglishLabel(objectEntities.get(link.objectQid) ?? {}, link.objectQid), 300);
  }
  const selectedByQid = new Map<string, ResolvedPolitician[]>();
  for (const politician of selected) {
    const matches = selectedByQid.get(politician.wikidataQid) ?? [];
    matches.push(politician);
    selectedByQid.set(politician.wikidataQid, matches);
  }
  for (const [organizationQid, subjectQids] of boardOrganizationSubjects) {
    const organization = objectEntities.get(organizationQid);
    if (!organization) continue;
    const organizationLabel = cleanText(wikidataEnglishLabel(organization, organizationQid), 300);
    const subjectNames = new Map([...subjectQids].flatMap((qid) => {
      const politician = selectedByQid.get(qid)?.[0];
      return politician ? [[qid, politician.name] as const] : [];
    }));
    for (const boardLink of extractWikidataBoardMembershipLinks(
      organization,
      { qid: organizationQid, name: organizationLabel },
      subjectNames,
      new Date(retrievedAt),
    )) {
      for (const politician of selectedByQid.get(boardLink.subjectQid) ?? []) {
        links.push({
          ...boardLink,
          subjectName: politician.name,
          subjectPoliticianId: politician.id,
          subjectEntityId: politician.entity_id!,
          subjectCountryCode: politician.country_code,
          objectLabel: organizationLabel,
          sourceUrl: `https://www.wikidata.org/wiki/Special:EntityData/${organizationQid}.json`,
          evidenceSha256: sha256(JSON.stringify(organization)),
          retrievedAt,
        });
      }
    }
  }
  links.sort((left, right) => left.statementId.localeCompare(right.statementId));
  writePrivate(normalizedPath, `${links.map((link) => JSON.stringify(link)).join('\n')}${links.length ? '\n' : ''}`);
  writePrivate(unresolvedPath, `${unresolved.map((politician) => JSON.stringify(politician)).join('\n')}${unresolved.length ? '\n' : ''}`);
  return {
    allPoliticians,
    eligible,
    unresolved,
    selected,
    links,
    personEntities,
    objectEntities,
    rawDirectory,
    normalizedPath,
    unresolvedPath,
  };
}

function relationKey(row: { subject_id: string; predicate: string; object_id: string; valid_from: string | null }) {
  return `${row.subject_id}\0${row.predicate}\0${row.object_id}\0${row.valid_from ?? ''}`;
}

async function resolveObjectEntities(
  rest: RestClient,
  objectEntities: Map<string, WikidataEntity>,
) {
  const qids = [...objectEntities.keys()].sort();
  const resolved = new Map<string, string>();
  for (const batch of chunks(qids, 100)) {
    const query = new URLSearchParams({
      select: 'entity_id,value',
      scheme: 'eq.wikidata',
      value: `in.(${batch.join(',')})`,
    });
    const aliases = await rest.all<{ entity_id: string; value: string }>('entity_aliases', query);
    for (const alias of aliases) resolved.set(alias.value, alias.entity_id);
  }

  const missing = qids.filter((qid) => !resolved.has(qid));
  let entitiesCreated = 0;
  let aliasesCreated = 0;
  for (const batch of chunks(missing, 250)) {
    const slugs = batch.map((qid) => `wikidata-${qid.toLowerCase()}`);
    const existingEntities = await rest.all<{ id: string; slug: string }>('entities', new URLSearchParams({
      select: 'id,slug',
      kind: 'eq.unknown',
      slug: `in.(${slugs.join(',')})`,
    }));
    const idBySlug = new Map(existingEntities.map((entity) => [entity.slug, entity.id]));
    const rows = batch.filter((qid) => !idBySlug.has(`wikidata-${qid.toLowerCase()}`)).map((qid) => ({
      kind: 'unknown',
      canonical_name: cleanText(wikidataEnglishLabel(objectEntities.get(qid) ?? {}, qid), 300),
      slug: `wikidata-${qid.toLowerCase()}`,
      summary: 'Unreviewed Wikidata-linked entity; classification pending official-source resolution.',
    }));
    const inserted = await rest.insert<{ id: string; slug: string }>('entities', rows, {
      onConflict: 'kind,slug',
      returnRows: true,
    });
    entitiesCreated += inserted.length;
    for (const entity of inserted) idBySlug.set(entity.slug, entity.id);
    const aliasRows = batch.map((qid) => ({
      entity_id: idBySlug.get(`wikidata-${qid.toLowerCase()}`),
      scheme: 'wikidata',
      value: qid,
      source: 'wikidata',
      trust_level: 2,
    })).filter((row) => row.entity_id);
    const aliases = await rest.insert<{ entity_id: string; value: string }>('entity_aliases', aliasRows, {
      onConflict: 'scheme,value',
      ignoreDuplicates: true,
      returnRows: true,
    });
    aliasesCreated += aliases.length;
    for (const alias of aliases) resolved.set(alias.value, alias.entity_id);
    for (const row of aliasRows) if (row.entity_id) resolved.set(row.value, row.entity_id);
  }
  return { resolved, entitiesCreated, aliasesCreated };
}

async function applyBundle(
  rest: RestClient,
  collection: Awaited<ReturnType<typeof collect>>,
) {
  const objects = await resolveObjectEntities(rest, collection.objectEntities);
  const sourceByUrl = new Map<string, {
    url: string;
    title: string;
    publisher: string;
    fetched_at: string;
    content_hash: string;
    data_source: string;
    mime_type: string;
  }>();
  for (const link of collection.links) {
    const sourceQid = link.sourceUrl.match(/\/(Q[1-9]\d*)\.json$/)?.[1];
    if (!sourceQid) continue;
    const label = sourceQid === link.subjectQid ? link.subjectName : link.objectLabel;
    sourceByUrl.set(link.sourceUrl, {
      url: link.sourceUrl,
      title: `${label} — Wikidata entity data`,
      publisher: 'Wikidata',
      fetched_at: link.retrievedAt,
      content_hash: link.evidenceSha256,
      data_source: DATA_SOURCE,
      mime_type: 'application/json',
    });
  }
  const sourceRows = [...sourceByUrl.values()];
  for (const batch of chunks(sourceRows, 250)) {
    await rest.insert('sources', batch, { onConflict: 'url', ignoreDuplicates: true, returnRows: false });
  }

  const existingQuery = new URLSearchParams({
    select: 'id,subject_id,predicate,object_id,valid_from',
    data_source: `eq.${DATA_SOURCE}`,
  });
  const existing = await rest.all<{ id: string; subject_id: string; predicate: string; object_id: string; valid_from: string | null }>(
    'relationships',
    existingQuery,
  );
  const existingByKey = new Map(existing.map((row) => [relationKey(row), row.id]));
  const relationshipRows = collection.links.map((link) => {
    const objectId = objects.resolved.get(link.objectQid);
    if (!objectId) return null;
    const references = link.referenceUrls.length > 0
      ? ` Wikidata references: ${link.referenceUrls.slice(0, 3).join(', ')}`
      : ' No statement reference URL was supplied by Wikidata.';
    const base = {
      subject_id: link.subjectEntityId,
      predicate: link.predicate,
      object_id: objectId,
      valid_from: link.validFrom,
      valid_to: link.validTo,
      role: link.propertyLabel,
      context: cleanText(`Wikidata statement ${link.statementId} records ${link.subjectName} as ${link.propertyLabel} ${link.objectLabel}.${references} Temporal status: no end before ${link.retrievedAt} is recorded in the statement; this is not proof that the relationship is active.`, 1000),
      data_source: DATA_SOURCE,
      source_url: link.sourceUrl,
      trust_level: 2,
      observed_at: link.retrievedAt,
      pending_review: true,
    };
    const key = relationKey(base);
    return {
      id: existingByKey.get(key) ?? deterministicUuid(`${DATA_SOURCE}\0${key}`),
      ...base,
    };
  }).filter((row): row is NonNullable<typeof row> => Boolean(row));
  const newRows = relationshipRows.filter((row) => !existingByKey.has(relationKey(row)));
  const insertedRelationships: Array<{ id: string }> = [];
  for (const batch of chunks(newRows, 250)) {
    insertedRelationships.push(...await rest.insert<{ id: string }>('relationships', batch, {
      onConflict: 'id',
      ignoreDuplicates: true,
      returnRows: true,
    }));
  }
  const reviewRows = relationshipRows.map((relationship) => ({
    target_table: 'relationships',
    target_id: relationship.id,
    decision: 'pending',
    reviewer_notes: 'Direct Wikidata statement collected through the Tor-routed business-link seed; verify against cited or official primary sources before approval.',
  }));
  let reviewRowsCreated = 0;
  for (const batch of chunks(reviewRows, 250)) {
    const inserted = await rest.insert('review_queue', batch, {
      onConflict: 'target_table,target_id',
      ignoreDuplicates: true,
      returnRows: true,
    });
    reviewRowsCreated += inserted.length;
  }
  return {
    object_entities_created: objects.entitiesCreated,
    aliases_created: objects.aliasesCreated,
    sources_attempted: sourceRows.length,
    relationships_created: insertedRelationships.length,
    review_rows_created: reviewRowsCreated,
  };
}

function increment(target: Record<string, number>, key: string) {
  target[key] = (target[key] ?? 0) + 1;
}

async function main() {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));
  const secret = credentials();
  const rest = new RestClient(secret.url, secret.key, args.torSocks ?? undefined);
  const collection = await collect(rest, args);
  const applied = args.apply ? await applyBundle(rest, collection) : null;
  const linkedPoliticians = new Set(collection.links.map((link) => link.subjectPoliticianId));
  const byPredicate: Record<string, number> = {};
  const byCountry: Record<string, number> = {};
  const unresolvedByCountry: Record<string, number> = {};
  const unresolvedBySource: Record<string, number> = {};
  for (const link of collection.links) {
    increment(byPredicate, link.predicate);
    increment(byCountry, link.subjectCountryCode ?? 'unknown');
  }
  for (const politician of collection.unresolved) {
    increment(unresolvedByCountry, politician.country_code ?? 'unknown');
    increment(unresolvedBySource, politician.data_source ?? 'unknown');
  }
  const report: CollectionReport = {
    generated_at: new Date().toISOString(),
    mode: args.apply ? 'apply' : 'dry-run',
    network: { tor_required: !args.allowDirectNetwork, socks_proxy: args.torSocks },
    roster: {
      total: collection.allPoliticians.length,
      with_direct_wikidata_qid: collection.eligible.filter((politician) => politician.wikidataQidSource === 'external_id').length,
      with_wikidata_alias_qid: collection.eligible.filter((politician) => politician.wikidataQidSource === 'entity_alias').length,
      with_wikidata_qid_and_entity: collection.eligible.length,
      missing_wikidata_qid: collection.allPoliticians.length - collection.eligible.length - collection.allPoliticians.filter((politician) => !politician.entity_id).length,
      missing_entity_id: collection.allPoliticians.filter((politician) => !politician.entity_id).length,
      scanned: collection.selected.length,
      unresolved_by_country: unresolvedByCountry,
      unresolved_by_source: unresolvedBySource,
    },
    coverage: {
      politicians_with_links: linkedPoliticians.size,
      politicians_without_links_in_selected_properties: collection.selected.length - linkedPoliticians.size,
      links_total: collection.links.length,
      by_predicate: byPredicate,
      by_country: byCountry,
      note: 'No returned link means only that the selected Wikidata employer and inverse board-member properties had no statement that was not explicitly ended; it does not mean the politician has no business relationship.',
    },
    artifacts: {
      raw_directory: collection.rawDirectory,
      normalized_links: collection.normalizedPath,
      unresolved_identities: collection.unresolvedPath,
    },
    apply: applied,
    limitations: [
      'Wikidata is a collaborative secondary source, not an official company register.',
      'Only direct P108 (employer) and inverse organization P3320 (board member) statements are collected in this pass.',
      'Generic P1830 ownership statements are excluded because they mix companies with property, pets, books, and other non-business objects.',
      'A missing end-date is not proof that a relationship remains active; every row is hidden pending review.',
      'Shared employers, co-membership, family ties, and other indirect paths are not inferred by this collector.',
      'Object entities remain kind=unknown until an official registry resolves their legal identity.',
    ],
  };
  const reportPath = path.join(args.output, 'collection-report.json');
  writePrivate(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ report: reportPath, ...report.roster, ...report.coverage, apply: report.apply }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
