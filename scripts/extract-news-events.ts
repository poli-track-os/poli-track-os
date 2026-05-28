#!/usr/bin/env node
// LLM event/relationship/claim extraction from raw_news_articles.
//
// Mirrors the cost-ceiling, checkpoint, and tool-use shape of
// scripts/llm-extract-events.ts but operates on Tier-1 news articles and
// emits a richer payload (events + relationships + claims).
//
// Usage:
//   ANTHROPIC_API_KEY=sk-... MAX_USD_PER_RUN=2.00 \
//     node --experimental-strip-types scripts/extract-news-events.ts \
//       --apply --model claude-haiku-4-5-20251001 [--limit 100]
//
// Defaults to dry-run. Resume-from-checkpoint via raw_news_articles.processed_at.
//
// Visibility defaults:
//   - political_events: pending_review=true ONLY for IMPACT_EVENT_TYPES
//     (scandal, court_case, corporate_event, donation_received, lobbying_meeting).
//     All other event types are visible to the public read role
//     immediately on insert.
//   - relationships:    pending_review=true for EVERY news-extracted edge,
//     regardless of predicate. Relationships carry more reputational risk
//     than events (they assert ties between two named entities) so we
//     review every one.
//   - claims:           no pending_review column today; written directly.
//     If a claim turns out to be wrong, the operator writes a newer claim
//     and points the old one's superseded_by at it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { outletTrustLevel, slugify } from '../src/lib/news-helpers.ts';

type Args = {
  apply: boolean;
  model: string;
  limit: number | null;
  confidenceFloor: number;
};

const PRICING: Record<string, { inputUsdPerMillion: number; outputUsdPerMillion: number }> = {
  'claude-haiku-4-5-20251001': { inputUsdPerMillion: 1.0, outputUsdPerMillion: 5.0 },
  'claude-sonnet-4-6': { inputUsdPerMillion: 3.0, outputUsdPerMillion: 15.0 },
  'claude-opus-4-7': { inputUsdPerMillion: 15.0, outputUsdPerMillion: 75.0 },
};

// Event types that always land in pending_review because of reputational
// stakes. The set is hard-coded here (not in the prompt) so the operator
// can tune it without bumping the prompt version.
const IMPACT_EVENT_TYPES = new Set([
  'scandal',
  'court_case',
  'corporate_event',
  'donation_received',
  'lobbying_meeting',
]);

const BODY_TRIM_CHARS = 12000; // ~ 3k tokens for the body

function parseArgs(argv: string[]): Args {
  const args: Args = {
    apply: false,
    model: 'claude-haiku-4-5-20251001',
    limit: 50,
    confidenceFloor: 0.7,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--apply') { args.apply = true; continue; }
    if (t === '--model') { args.model = argv[++i] || args.model; continue; }
    if (t === '--limit') {
      const next = argv[++i];
      args.limit = next ? parseInt(next, 10) : null;
      continue;
    }
    if (t === '--confidence-floor') {
      const next = argv[++i];
      const v = next ? parseFloat(next) : NaN;
      if (Number.isFinite(v) && v >= 0 && v <= 1) args.confidenceFloor = v;
      continue;
    }
    if (t === '--help' || t === '-h') {
      console.log(
        'scripts/extract-news-events.ts [--apply] [--model X] [--limit N] [--confidence-floor 0.7]\n\n' +
          'Requires ANTHROPIC_API_KEY and MAX_USD_PER_RUN env vars.',
      );
      process.exit(0);
    }
    throw new Error(`Unknown argument: ${t}`);
  }
  return args;
}

function loadEnvFile(filePath: string, shellEnvKeys: Set<string>, overwrite = false) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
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
  const root = process.cwd();
  const shellEnvKeys = new Set(Object.keys(process.env));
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

interface AnthropicResponse {
  content: Array<{ type: string; input?: Record<string, unknown>; text?: string }>;
  usage: { input_tokens: number; output_tokens: number };
}

async function callClaude(model: string, system: string, userPayload: unknown): Promise<AnthropicResponse> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY required');

  const body = {
    model,
    max_tokens: 2048,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    tools: [{
      name: 'emit_extractions',
      description: 'Emit structured events, relationships, and claims extracted from the news article.',
      input_schema: {
        type: 'object',
        properties: {
          events: { type: 'array', items: { type: 'object' } },
          relationships: { type: 'array', items: { type: 'object' } },
          claims: { type: 'array', items: { type: 'object' } },
        },
        required: ['events', 'relationships', 'claims'],
      },
    }],
    tool_choice: { type: 'tool', name: 'emit_extractions' },
    messages: [{ role: 'user', content: JSON.stringify(userPayload) }],
  };

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic ${res.status}: ${errText}`);
  }
  return res.json() as Promise<AnthropicResponse>;
}

interface ExtractedEvent {
  event_type: string;
  title: string;
  summary: string;
  claimed_at?: string;
  valid_from?: string | null;
  valid_to?: string | null;
  location?: string | null;
  monetary_amount_eur?: number | null;
  entities_mentioned?: Array<{ name: string; kind: string; wikidata_qid?: string | null }>;
  confidence: number;
}

interface ExtractedRelationship {
  predicate: string;
  object_name: string;
  object_kind: string;
  object_wikidata_qid?: string | null;
  role?: string | null;
  context?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
  confidence: number;
}

interface ExtractedClaim {
  key: string;
  value: unknown;
  value_type: string;
  valid_from?: string | null;
  valid_to?: string | null;
  confidence: number;
}

interface ExtractionBundle {
  events: ExtractedEvent[];
  relationships: ExtractedRelationship[];
  claims: ExtractedClaim[];
}

function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const rate = PRICING[model];
  if (!rate) return 0;
  return (inputTokens / 1_000_000) * rate.inputUsdPerMillion +
         (outputTokens / 1_000_000) * rate.outputUsdPerMillion;
}

interface RawArticle {
  id: string;
  outlet_id: string;
  outlet_country: string | null;
  outlet_tier: number;
  url: string;
  title: string;
  summary: string | null;
  body_text: string | null;
  published_at: string | null;
  language: string | null;
  candidate_politician_ids: string[];
}

interface PoliticianMeta {
  id: string;
  name: string;
  role: string | null;
  country_code: string | null;
  country_name: string | null;
  entity_id: string | null;
}

// Best-effort outlet display name map for the user payload. The full
// catalog is in data/source-catalog/news-outlets-tier1.json, but the
// extractor only needs id -> name.
const OUTLET_DISPLAY: Record<string, string> = {
  reuters: 'Reuters', ap: 'Associated Press', afp: 'Agence France-Presse',
  bbc: 'BBC News', guardian: 'The Guardian', ft: 'Financial Times',
  economist: 'The Economist', nyt: 'The New York Times',
  wapo: 'The Washington Post', wsj: 'The Wall Street Journal', npr: 'NPR',
  politico_eu: 'Politico Europe', euobserver: 'EUobserver',
  lemonde: 'Le Monde', france24: 'France 24',
  sueddeutsche: 'Süddeutsche Zeitung', spiegel: 'Der Spiegel', dw: 'Deutsche Welle',
  repubblica: 'La Repubblica', elpais: 'El País', nrc: 'NRC Handelsblad',
  publico_pt: 'Público (Portugal)',
  haaretz: 'Haaretz', timesofisrael: 'The Times of Israel',
  meduza: 'Meduza', novaya_europe: 'Novaya Gazeta Europe',
  scmp: 'South China Morning Post', hkfp: 'Hong Kong Free Press',
  japantimes: 'The Japan Times', nhk_world: 'NHK World',
  thehindu: 'The Hindu', indianexpress: 'The Indian Express',
  folha: 'Folha de São Paulo', globo_g1: 'G1 (Globo)',
};

async function main() {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));

  const maxUsdRaw = process.env.MAX_USD_PER_RUN;
  if (!maxUsdRaw) {
    console.error('FATAL: MAX_USD_PER_RUN env var required.');
    process.exit(1);
  }
  const maxUsd = Number.parseFloat(maxUsdRaw);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) {
    console.error('FATAL: MAX_USD_PER_RUN must be a positive number.');
    process.exit(1);
  }

  const supabase = getSupabase(args.apply);

  // Prompt + hash for provenance.
  const promptPath = path.join(process.cwd(), 'prompts', 'event-extraction-news-v1.md');
  const promptTemplate = fs.readFileSync(promptPath, 'utf8');
  const promptHash = crypto.createHash('sha256').update(promptTemplate).digest('hex').slice(0, 16);

  // Unprocessed articles with at least one candidate politician.
  const { data: rawRows, error } = await supabase
    .from('raw_news_articles')
    .select('id, outlet_id, outlet_country, outlet_tier, url, title, summary, body_text, published_at, language, candidate_politician_ids')
    .is('processed_at', null)
    .not('candidate_politician_ids', 'eq', '{}')
    .order('published_at', { ascending: false, nullsFirst: false })
    .limit(args.limit ?? 50);
  if (error) throw error;
  const articles = (rawRows || []) as RawArticle[];

  console.error(`loaded ${articles.length} unprocessed raw_news_articles`);
  if (articles.length === 0) {
    console.log(JSON.stringify({ apply: args.apply, processed: 0, events: 0, relationships: 0, claims: 0, cost_usd: 0 }));
    return;
  }

  // Load all the politician metadata referenced by candidate_politician_ids in one query.
  const allIds = new Set<string>();
  for (const a of articles) for (const id of a.candidate_politician_ids) allIds.add(id);
  const politicianById = new Map<string, PoliticianMeta>();
  if (allIds.size > 0) {
    const { data: polRows, error: polErr } = await supabase
      .from('politicians')
      .select('id, name, role, country_code, country_name, entity_id')
      .in('id', Array.from(allIds));
    if (polErr) throw polErr;
    for (const p of (polRows || []) as PoliticianMeta[]) politicianById.set(p.id, p);
  }

  let totalInput = 0;
  let totalOutput = 0;
  let totalEvents = 0;
  let totalRelationships = 0;
  let totalClaims = 0;
  let processed = 0;
  // Below-floor drop counters (LLM emitted but confidence < floor).
  let droppedEvents = 0;
  let droppedRelationships = 0;
  let droppedClaims = 0;

  outer: for (const article of articles) {
    for (const politicianId of article.candidate_politician_ids) {
      const politician = politicianById.get(politicianId);
      if (!politician) continue;

      const bodyText = (article.body_text || '').slice(0, BODY_TRIM_CHARS);
      const userPayload = {
        politician_name: politician.name,
        politician_role: politician.role || 'Politician',
        politician_country: politician.country_code || politician.country_name || 'Unknown',
        outlet_name: OUTLET_DISPLAY[article.outlet_id] || article.outlet_id,
        outlet_country: article.outlet_country,
        outlet_tier: article.outlet_tier,
        article_title: article.title,
        article_published_at: article.published_at,
        article_text: bodyText || article.summary || '',
        article_url: article.url,
      };

      let response: AnthropicResponse;
      try {
        response = await callClaude(args.model, promptTemplate, userPayload);
      } catch (e) {
        console.error(`  article ${article.id} politician ${politician.name} failed: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      totalInput += response.usage.input_tokens;
      totalOutput += response.usage.output_tokens;

      const cost = estimateCostUsd(args.model, totalInput, totalOutput);
      if (cost > maxUsd) {
        console.error(`  cost ceiling reached: $${cost.toFixed(4)} > $${maxUsd.toFixed(4)}`);
        break outer;
      }

      const toolBlock = response.content.find((c) => c.type === 'tool_use');
      if (!toolBlock?.input) continue;
      const bundle = toolBlock.input as Partial<ExtractionBundle>;
      const rawEvents = bundle.events || [];
      const rawRels = bundle.relationships || [];
      const rawClaims = bundle.claims || [];
      const events = rawEvents.filter((e) => typeof e.confidence === 'number' && e.confidence >= args.confidenceFloor);
      const rels = rawRels.filter((r) => typeof r.confidence === 'number' && r.confidence >= args.confidenceFloor);
      const claims = rawClaims.filter((c) => typeof c.confidence === 'number' && c.confidence >= args.confidenceFloor);
      droppedEvents += rawEvents.length - events.length;
      droppedRelationships += rawRels.length - rels.length;
      droppedClaims += rawClaims.length - claims.length;

      if (args.apply) {
        if (events.length > 0) {
          const rows = events.map((e) => ({
            politician_id: politician.id,
            event_type: e.event_type,
            title: e.title.slice(0, 240),
            description: e.summary.slice(0, 280),
            source: 'tier1_news' as const,
            source_url: article.url,
            event_timestamp: e.claimed_at || article.published_at || new Date().toISOString(),
            valid_from: e.valid_from ?? (e.claimed_at || article.published_at || null),
            valid_to: e.valid_to ?? null,
            entities: (e.entities_mentioned || []).map((x) => x.name).slice(0, 16),
            raw_data: {
              outlet_id: article.outlet_id,
              outlet_tier: article.outlet_tier,
              article_title: article.title,
              extraction_prompt_hash: promptHash,
              extraction_payload: e,
            },
            evidence_count: 1,
            trust_level: outletTrustLevel(article.outlet_tier),
            extraction_model: args.model,
            extraction_confidence: e.confidence,
            // Pending-review is forced true for: (1) impact event types
            // (scandal / court_case / corporate_event / donation_received
            // / lobbying_meeting), and (2) any row whose outlet_tier is 3
            // (investigative consortium without mainstream corroboration).
            pending_review: IMPACT_EVENT_TYPES.has(e.event_type) || article.outlet_tier === 3,
          }));
          const { data, error: upErr } = await supabase
            .from('political_events')
            .upsert(rows, { onConflict: 'politician_id,source_url,event_timestamp', ignoreDuplicates: true })
            .select('id');
          if (upErr) console.error(`  events upsert error: ${upErr.message}`);
          else totalEvents += (data as unknown[] | null)?.length ?? 0;
        }

        if (rels.length > 0 && politician.entity_id) {
          for (const r of rels) {
            const objectId = await resolveObjectEntity(supabase, r);
            if (!objectId || objectId === politician.entity_id) continue;
            const { error: relErr } = await supabase
              .from('relationships')
              .upsert({
                subject_id: politician.entity_id,
                predicate: r.predicate,
                object_id: objectId,
                valid_from: r.valid_from,
                valid_to: r.valid_to,
                role: r.role,
                context: (r.context || '').slice(0, 280),
                data_source: 'tier1_news',
                source_url: article.url,
                trust_level: outletTrustLevel(article.outlet_tier),
                pending_review: true, // every news-extracted relationship reviews-first
              }, { onConflict: 'subject_id,predicate,object_id,valid_from', ignoreDuplicates: true });
            if (relErr) {
              if (!/duplicate key/i.test(relErr.message)) {
                console.error(`  relationship insert error: ${relErr.message}`);
              }
            } else {
              totalRelationships += 1;
            }
          }
        }

        if (claims.length > 0 && politician.entity_id) {
          for (const c of claims) {
            const { error: claimErr } = await supabase
              .from('claims')
              .upsert({
                entity_id: politician.entity_id,
                key: c.key,
                value: c.value,
                value_type: c.value_type,
                valid_from: c.valid_from,
                valid_to: c.valid_to,
                data_source: 'tier1_news',
                source_url: article.url,
                trust_level: outletTrustLevel(article.outlet_tier),
                extraction_model: args.model,
                extraction_confidence: c.confidence,
              }, { onConflict: 'entity_id,key,valid_from,data_source', ignoreDuplicates: true });
            if (claimErr) {
              if (!/duplicate key/i.test(claimErr.message)) {
                console.error(`  claim insert error: ${claimErr.message}`);
              }
            } else {
              totalClaims += 1;
            }
          }
        }
      }
    }
    processed += 1;
    if (args.apply) {
      await supabase
        .from('raw_news_articles')
        .update({ processed_at: new Date().toISOString() })
        .eq('id', article.id);
    }
  }

  const cost = estimateCostUsd(args.model, totalInput, totalOutput);
  console.log(JSON.stringify({
    apply: args.apply,
    model: args.model,
    prompt_hash: promptHash,
    processed_articles: processed,
    events_inserted: totalEvents,
    relationships_inserted: totalRelationships,
    claims_inserted: totalClaims,
    dropped_below_confidence_floor: {
      events: droppedEvents,
      relationships: droppedRelationships,
      claims: droppedClaims,
    },
    input_tokens: totalInput,
    output_tokens: totalOutput,
    cost_usd: Number(cost.toFixed(4)),
    cost_ceiling_usd: maxUsd,
    confidence_floor: args.confidenceFloor,
  }, null, 2));
}

async function resolveObjectEntity(
  supabase: SupabaseClient,
  rel: ExtractedRelationship,
): Promise<string | null> {
  // 1. Wikidata QID match if we have one.
  if (rel.object_wikidata_qid) {
    const { data: byQid } = await supabase
      .from('entity_aliases')
      .select('entity_id')
      .eq('alias_kind', 'wikidata_qid')
      .eq('alias_value', rel.object_wikidata_qid)
      .limit(1);
    if (byQid && byQid.length > 0) return byQid[0].entity_id as string;
  }
  // 2. Case-insensitive canonical_name match on entities of the same kind.
  // Auto-create only for company and media_outlet kinds; person matches
  // need disambiguation so we skip them.
  const { data: byName } = await supabase
    .from('entities')
    .select('id, kind')
    .eq('kind', rel.object_kind)
    .ilike('canonical_name', rel.object_name)
    .limit(2);
  if (byName && byName.length === 1) return byName[0].id as string;
  if (byName && byName.length > 1) return null; // ambiguous, skip
  if (rel.object_kind === 'company' || rel.object_kind === 'media_outlet') {
    const slug = slugify(rel.object_name);
    const { data: created, error } = await supabase
      .from('entities')
      .insert({
        kind: rel.object_kind,
        canonical_name: rel.object_name,
        slug,
      })
      .select('id')
      .single();
    if (error) {
      console.error(`  entity auto-create failed for ${rel.object_name}: ${error.message}`);
      return null;
    }
    return (created?.id as string) ?? null;
  }
  // Skip person / committee / proposal / gov_agency without explicit match — needs disambiguation.
  return null;
}

main().catch((err) => { console.error(err); process.exit(1); });
