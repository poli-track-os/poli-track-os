#!/usr/bin/env node
// Disable a Tier-1 news outlet end-to-end.
//
// Run this when an outlet objects to ingestion, has a paywall/ToS
// concern, or is auto-flagged by the quarterly score refresh as falling
// below the three-signal threshold. The script:
//
//   1. Flips enabled=false on the outlet in
//      data/source-catalog/news-outlets-tier1.json.
//   2. Hides every pending-review row from the outlet (sets
//      pending_review=true on political_events and relationships where
//      raw_data.outlet_id matches).
//   3. Appends a note to data_sources.notes documenting the takedown.
//
// The raw_news_articles rows from the outlet are NOT deleted — they
// remain as provenance, but with body_text scrubbed when --scrub-body is
// passed. Default leaves bodies untouched (so future re-enablement is
// non-destructive).
//
// Usage:
//   node --experimental-strip-types scripts/disable-outlet.ts <outlet_id> [--reason "..."] [--scrub-body] [--apply]
//
// Defaults to dry-run.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type Args = {
  apply: boolean;
  outletId: string;
  reason: string;
  scrubBody: boolean;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, outletId: '', reason: '', scrubBody: false };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--apply') { args.apply = true; continue; }
    if (t === '--scrub-body') { args.scrubBody = true; continue; }
    if (t === '--reason') { args.reason = argv[++i] || ''; continue; }
    if (t === '--help' || t === '-h') {
      console.log('scripts/disable-outlet.ts <outlet_id> [--reason "..."] [--scrub-body] [--apply]');
      process.exit(0);
    }
    if (t.startsWith('--')) throw new Error(`Unknown flag: ${t}`);
    positional.push(t);
  }
  if (positional.length !== 1) throw new Error('Exactly one positional argument required: the outlet_id.');
  args.outletId = positional[0];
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
  if (!key) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY (service role required to update RLS-gated rows)');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function main() {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));

  const catalogPath = path.resolve('data/source-catalog/news-outlets-tier1.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as { outlets: Array<Record<string, unknown>> };
  const outlet = catalog.outlets.find((o) => o.id === args.outletId);
  if (!outlet) {
    console.error(`Outlet ${args.outletId} not found in catalog.`);
    process.exit(1);
  }
  const wasEnabled = outlet.enabled === true;

  console.error(`Disabling outlet "${args.outletId}" (was enabled=${wasEnabled}). dry-run=${!args.apply}`);

  if (args.apply) {
    outlet.enabled = false;
    fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
    console.error(`  catalog flipped enabled=false`);
  }

  const supabase = args.apply ? getSupabase() : null;

  // Hide pending events and relationships by setting pending_review=true.
  // We use a JSONB filter on raw_data->outlet_id since data_source is
  // shared across all tier1_news rows.
  let hiddenEvents = 0;
  let hiddenRels = 0;
  let scrubbedBodies = 0;

  if (supabase) {
    const { data: evRows, error: evErr } = await supabase
      .from('political_events')
      .update({ pending_review: true })
      .eq('source', 'tier1_news')
      .filter('raw_data->>outlet_id', 'eq', args.outletId)
      .select('id');
    if (evErr) console.error(`  political_events hide failed: ${evErr.message}`);
    else hiddenEvents = (evRows as unknown[] | null)?.length ?? 0;

    // relationships don't carry outlet_id directly today (source_url is
    // the article URL), so we look up via raw_news_articles → article URL
    // → relationships.source_url.
    const { data: urls } = await supabase
      .from('raw_news_articles')
      .select('url')
      .eq('outlet_id', args.outletId);
    const urlList = (urls || []).map((r) => (r as { url: string }).url);
    if (urlList.length > 0) {
      const { data: relRows, error: relErr } = await supabase
        .from('relationships')
        .update({ pending_review: true })
        .eq('data_source', 'tier1_news')
        .in('source_url', urlList)
        .select('id');
      if (relErr) console.error(`  relationships hide failed: ${relErr.message}`);
      else hiddenRels = (relRows as unknown[] | null)?.length ?? 0;
    }

    // Optionally scrub body_text. raw_news_articles row stays as
    // provenance but the body content goes away.
    if (args.scrubBody) {
      const { data: scrubbed, error: scrubErr } = await supabase
        .from('raw_news_articles')
        .update({ body_text: null, body_license_note: `Body scrubbed on ${new Date().toISOString()} per disable-outlet.ts. Reason: ${args.reason || '(not provided)'}` })
        .eq('outlet_id', args.outletId)
        .not('body_text', 'is', null)
        .select('id');
      if (scrubErr) console.error(`  body scrub failed: ${scrubErr.message}`);
      else scrubbedBodies = (scrubbed as unknown[] | null)?.length ?? 0;
    }

    // Append a takedown note to data_sources.notes for traceability.
    const note = `[${new Date().toISOString().slice(0,10)}] Outlet "${args.outletId}" disabled. Reason: ${args.reason || '(not provided)'}.`;
    await supabase
      .from('data_sources')
      .update({ is_active: false, notes: note })
      .eq('source_type', 'tier1_news')
      .ilike('name', `%${args.outletId}%`);
  }

  console.log(JSON.stringify({
    apply: args.apply,
    outlet_id: args.outletId,
    was_enabled: wasEnabled,
    reason: args.reason || null,
    scrub_body: args.scrubBody,
    political_events_hidden: hiddenEvents,
    relationships_hidden: hiddenRels,
    bodies_scrubbed: scrubbedBodies,
    next_steps: [
      'Re-deploy supabase/functions/scrape-news-outlets (build with scripts/build-news-outlet-bundle.ts first).',
      'Re-run the GitHub Pages deploy so the Sources page reflects the new state.',
    ],
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
