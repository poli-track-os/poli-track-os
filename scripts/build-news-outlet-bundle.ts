#!/usr/bin/env node
// Regenerate supabase/functions/scrape-news-outlets/outlets.ts from the
// JSON catalog at data/source-catalog/news-outlets-tier1.json.
//
// Run before deploying the edge function whenever the catalog changes.
// Idempotent: the output is fully derived from the input.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const CATALOG = path.resolve('data/source-catalog/news-outlets-tier1.json');
const TARGET = path.resolve('supabase/functions/scrape-news-outlets/outlets.ts');

interface RawOutlet {
  id: string;
  name: string;
  country: string;
  language: string;
  publisher: string;
  ownership_note: string;
  kind: string;
  tier: number;
  rss_feeds: string[];
  permit_body_storage: boolean;
  consortium_corroboration_required?: boolean;
  enabled: boolean;
}

function main() {
  const text = fs.readFileSync(CATALOG, 'utf8');
  const catalog = JSON.parse(text) as { outlets: RawOutlet[] };
  const outlets = catalog.outlets.map((o) => ({
    id: o.id,
    name: o.name,
    country: o.country,
    language: o.language,
    publisher: o.publisher,
    ownership_note: o.ownership_note,
    kind: o.kind,
    tier: o.tier,
    rss_feeds: o.rss_feeds,
    permit_body_storage: o.permit_body_storage,
    consortium_corroboration_required: o.consortium_corroboration_required === true,
    enabled: o.enabled,
  }));

  const body = `// AUTO-GENERATED at deploy time from
//   data/source-catalog/news-outlets-tier1.json
// by scripts/build-news-outlet-bundle.ts
//
// Do not edit by hand. Edit the JSON catalog and regenerate.

export interface Outlet {
  id: string;
  name: string;
  country: string;
  language: string;
  publisher: string;
  ownership_note: string;
  kind: string;
  tier: number;
  rss_feeds: string[];
  permit_body_storage: boolean;
  consortium_corroboration_required: boolean;
  enabled: boolean;
}

export const OUTLETS: Outlet[] = ${JSON.stringify(outlets, null, 2)};
`;
  fs.writeFileSync(TARGET, body, 'utf8');
  const enabled = outlets.filter((o) => o.enabled).length;
  console.log(`Wrote ${outlets.length} outlets to ${TARGET} (${enabled} enabled).`);
}

main();
