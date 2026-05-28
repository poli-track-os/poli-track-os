#!/usr/bin/env node
// Re-run the politician matcher against every row in raw_news_articles
// using the current snapshot of `politicians` and the body-text-aware
// matcher in src/lib/news-helpers.ts.
//
// Use this after:
//   - new politicians are added (the matcher only ran at original ingest time)
//   - the matcher logic was widened (e.g. adding body-text scanning)
//
// Defaults to dry-run; pass --apply to write candidate_politician_ids back.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  normalizeNameToTokens,
  pickCandidatePoliticians,
  type PoliticianForMatch,
} from '../src/lib/news-helpers.ts';

interface Args { apply: boolean; }

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false };
  for (const t of argv) {
    if (t === '--apply') args.apply = true;
    else if (t === '--help' || t === '-h') {
      console.log('scripts/rematch-news-articles.ts [--apply]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${t}`);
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

function getSupabase(): SupabaseClient {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  if (!url) throw new Error('Missing SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function loadAllPoliticians(supabase: SupabaseClient): Promise<PoliticianForMatch[]> {
  const pageSize = 1000;
  const all: PoliticianForMatch[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('politicians')
      .select('id,name,country_code')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const r of data) {
      const tokens = normalizeNameToTokens(r.name as string);
      if (tokens.length === 0) continue;
      all.push({ id: r.id as string, name: r.name as string, country_code: (r.country_code as string) || '', tokens });
    }
    if (data.length < pageSize) break;
  }
  return all;
}

async function main() {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));
  const supabase = getSupabase();

  console.error('loading politicians ...');
  const politicians = await loadAllPoliticians(supabase);
  console.error(`loaded ${politicians.length} politicians`);

  console.error('loading raw_news_articles ...');
  const pageSize = 500;
  let processed = 0, changed = 0, total = 0, withCandidatesBefore = 0, withCandidatesAfter = 0;

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('raw_news_articles')
      .select('id,outlet_country,title,summary,body_text,candidate_politician_ids')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    total += data.length;

    for (const row of data) {
      processed++;
      const before = (row.candidate_politician_ids as string[]) || [];
      if (before.length > 0) withCandidatesBefore++;
      const hits = pickCandidatePoliticians(
        row.title as string,
        (row.summary as string) || '',
        (row.outlet_country as string) || '',
        politicians,
        (row.body_text as string) || null,
      );
      const after = hits.map((p) => p.id).sort();
      const beforeSorted = [...before].sort();
      const equal = after.length === beforeSorted.length && after.every((x, i) => x === beforeSorted[i]);
      if (after.length > 0) withCandidatesAfter++;
      if (!equal) {
        changed++;
        if (args.apply) {
          const { error: upErr } = await supabase
            .from('raw_news_articles')
            .update({ candidate_politician_ids: after, processed_at: null })
            .eq('id', row.id);
          if (upErr) console.error(`  update ${row.id} failed: ${upErr.message}`);
        }
      }
    }
    if (data.length < pageSize) break;
  }

  console.log(JSON.stringify({
    apply: args.apply,
    total_articles: total,
    processed,
    with_candidates_before: withCandidatesBefore,
    with_candidates_after: withCandidatesAfter,
    rows_changed: changed,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
