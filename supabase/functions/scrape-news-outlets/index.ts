// scrape-news-outlets — Tier-1 news ingestion entrypoint.
//
// For each enabled outlet in ./outlets.ts:
//   1. Fetch each RSS feed with a 20s timeout and per-host serialization.
//   2. Parse each <item> into { url, title, summary, published_at }.
//   3. UPSERT into public.sources by url (provenance row).
//   4. INSERT (idempotent via UNIQUE(url)) into public.raw_news_articles.
//   5. Pre-shortlist tracked politicians whose normalized full name
//      appears in title+summary; store their UUIDs in
//      candidate_politician_ids.
//   6. If outlet.permit_body_storage is true, fetch the article HTML and
//      extract a best-effort text body into raw_news_articles.body_text.
//      Body text is service-role-only via RLS — never publicly exposed.
//   7. Record one row in public.scrape_runs.
//
// LLM extraction is OUT OF SCOPE here; the script
// scripts/extract-news-events.ts reads raw_news_articles and writes
// political_events / relationships / claims.

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { OUTLETS, type Outlet } from "./outlets.ts";
import {
  normalizeNameToTokens,
  pickCandidatePoliticians,
  type PoliticianForMatch,
} from "../../../src/lib/news-helpers.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const USER_AGENT = "poli-track-os news ingester (+https://github.com/poli-track-os/poli-track-os)";
const PER_HOST_MIN_DELAY_MS = 1500;
const FETCH_TIMEOUT_MS = 15000;
// Cap per feed to stay inside the edge function's 150s compute budget
// AND its per-invocation memory budget. BBC has 2 feeds, so 10×2 = 20
// articles per BBC call is the practical upper bound. Operator can call
// the function repeatedly to backfill more articles per outlet.
const MAX_ITEMS_PER_FEED = 10;
const MAX_BODY_BYTES = 80000; // 80 KB cap per article — enough for the LLM, low enough to fit in the function's memory budget

interface ParsedItem {
  url: string;
  title: string;
  summary: string;
  publishedAt: string | null;
  rawXml: string;
}

type Politician = PoliticianForMatch;

interface RunSummary {
  outlets_attempted: number;
  outlets_enabled: number;
  articles_fetched: number;
  articles_inserted: number;
  bodies_fetched: number;
  errors: Array<{ outlet_id: string; message: string }>;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "POST only" }, 405);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  let body: { outletIds?: string[]; dryRun?: boolean } = {};
  try {
    if (req.headers.get("content-type")?.includes("application/json")) {
      body = await req.json();
    }
  } catch {
    // ignore — body is optional
  }
  const dryRun = body.dryRun === true;
  const filter = Array.isArray(body.outletIds) && body.outletIds.length > 0
    ? new Set(body.outletIds)
    : null;

  const enabledOutlets = OUTLETS.filter((o) =>
    o.enabled && (filter === null || filter.has(o.id))
  );

  const runId = await startRun(supabase, dryRun);
  const summary: RunSummary = {
    outlets_attempted: 0,
    outlets_enabled: enabledOutlets.length,
    articles_fetched: 0,
    articles_inserted: 0,
    bodies_fetched: 0,
    errors: [],
  };

  try {
    const politicians = await loadPoliticians(supabase);

    for (const outlet of enabledOutlets) {
      summary.outlets_attempted++;
      try {
        await processOutlet(supabase, outlet, politicians, dryRun, summary);
      } catch (e) {
        summary.errors.push({ outlet_id: outlet.id, message: serializeError(e) });
      }
    }

    await finishRun(supabase, runId, "completed", summary, null);
  } catch (e) {
    await finishRun(supabase, runId, "failed", summary, serializeError(e));
    return jsonResponse({ ok: false, summary, error: serializeError(e) }, 500);
  }

  return jsonResponse({ ok: true, dryRun, summary });
});

// ---------- outlet processing ----------

async function processOutlet(
  supabase: SupabaseClient,
  outlet: Outlet,
  politicians: Politician[],
  dryRun: boolean,
  summary: RunSummary,
): Promise<void> {
  let lastFetchAt = 0;
  for (const feedUrl of outlet.rss_feeds) {
    const now = Date.now();
    const wait = Math.max(0, lastFetchAt + PER_HOST_MIN_DELAY_MS - now);
    if (wait > 0) await sleep(wait);
    lastFetchAt = Date.now();

    const xml = await fetchWithTimeout(feedUrl);
    if (!xml) continue;

    const items = parseRss(xml).slice(0, MAX_ITEMS_PER_FEED);
    summary.articles_fetched += items.length;

    for (const item of items) {
      const articleUrl = item.url;
      const sourceId = await upsertSource(supabase, articleUrl, item.title, outlet.publisher, item.publishedAt, dryRun);

      // body fetch is optional, gated by outlet.permit_body_storage.
      let bodyText: string | null = null;
      let bodyHash: string | null = null;
      if (outlet.permit_body_storage && !dryRun) {
        const before = Date.now();
        if (before - lastFetchAt < PER_HOST_MIN_DELAY_MS) {
          await sleep(PER_HOST_MIN_DELAY_MS - (before - lastFetchAt));
        }
        lastFetchAt = Date.now();
        bodyText = await fetchArticleBody(articleUrl);
        if (bodyText) {
          summary.bodies_fetched++;
          bodyHash = await sha256Hex(bodyText);
        }
      }

      // Match after body fetch so the matcher can scan the body too.
      const candidates = pickCandidatePoliticians(item.title, item.summary, outlet.country, politicians, bodyText);

      const inserted = await insertRawArticle(supabase, {
        outletId: outlet.id,
        outletCountry: outlet.country,
        outletTier: outlet.tier,
        sourceId,
        url: articleUrl,
        title: item.title,
        summary: item.summary,
        publishedAt: item.publishedAt,
        bodyText,
        bodyHash,
        bodyLicenseNote: outlet.permit_body_storage
          ? `Body fetched per news-outlets-tier1.json permit_body_storage=true on ${todayIso()}.`
          : null,
        candidatePoliticianIds: candidates.map((p) => p.id),
        language: outlet.language,
        rawXml: item.rawXml,
      }, dryRun);

      if (inserted) summary.articles_inserted++;
    }
  }
}

// ---------- RSS parsing ----------

function parseRss(xml: string): ParsedItem[] {
  const items: ParsedItem[] = [];
  // Handle both <item> (RSS 2.0) and <entry> (Atom).
  const itemRegex = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[2];
    const title = stripCdata(firstMatch(block, /<title\b[^>]*>([\s\S]*?)<\/title>/i)).trim();
    if (!title) continue;
    const link = pickLink(block);
    if (!link) continue;
    const summary = stripCdata(
      firstMatch(block, /<description\b[^>]*>([\s\S]*?)<\/description>/i) ||
        firstMatch(block, /<summary\b[^>]*>([\s\S]*?)<\/summary>/i) ||
        firstMatch(block, /<content\b[^>]*>([\s\S]*?)<\/content>/i),
    ).replace(/<[^>]+>/g, "").trim();
    const pubDate = firstMatch(block, /<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i) ||
      firstMatch(block, /<published\b[^>]*>([\s\S]*?)<\/published>/i) ||
      firstMatch(block, /<updated\b[^>]*>([\s\S]*?)<\/updated>/i);
    items.push({
      url: link,
      title,
      summary,
      publishedAt: pubDate ? toIsoOrNull(pubDate) : null,
      rawXml: block,
    });
  }
  return items;
}

function firstMatch(text: string, re: RegExp): string {
  const m = re.exec(text);
  return m ? m[1] : "";
}

function stripCdata(s: string): string {
  return s.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "");
}

function pickLink(block: string): string {
  const rss = firstMatch(block, /<link\b[^>]*>([\s\S]*?)<\/link>/i).trim();
  if (rss && /^https?:\/\//i.test(rss)) return rss;
  // Atom: <link href="..."/>
  const atom = firstMatch(block, /<link\b[^>]*href="([^"]+)"[^>]*\/?>/i).trim();
  if (atom && /^https?:\/\//i.test(atom)) return atom;
  // guid as fallback
  const guid = firstMatch(block, /<guid\b[^>]*>([\s\S]*?)<\/guid>/i).trim();
  if (guid && /^https?:\/\//i.test(guid)) return guid;
  return "";
}

function toIsoOrNull(raw: string): string | null {
  const d = new Date(raw.trim());
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

// ---------- politician matching ----------

async function loadPoliticians(supabase: SupabaseClient): Promise<Politician[]> {
  const pageSize = 1000;
  let from = 0;
  const all: Politician[] = [];
  // Paginate over politicians table (default cap is 1000 rows per request).
  while (true) {
    const { data, error } = await supabase
      .from("politicians")
      .select("id,name,country_code")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`loadPoliticians failed: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const row of data) {
      const tokens = normalizeNameToTokens(row.name as string);
      if (tokens.length === 0) continue;
      all.push({
        id: row.id as string,
        name: row.name as string,
        country_code: (row.country_code as string) || "",
        tokens,
      });
    }
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

// normalizeNameToTokens and pickCandidatePoliticians live in
// ../../../src/lib/news-helpers.ts so they can be unit-tested.

// ---------- supabase writes ----------

async function upsertSource(
  supabase: SupabaseClient,
  url: string,
  title: string,
  publisher: string,
  publishedAt: string | null,
  dryRun: boolean,
): Promise<string | null> {
  if (dryRun) return null;
  const { data, error } = await supabase
    .from("sources")
    .upsert(
      {
        url,
        title,
        publisher,
        published_at: publishedAt,
        data_source: "tier1_news",
      },
      { onConflict: "url" },
    )
    .select("id")
    .single();
  if (error) {
    console.error("upsertSource failed", url, error.message);
    return null;
  }
  return (data?.id as string) ?? null;
}

interface InsertRawArticleArgs {
  outletId: string;
  outletCountry: string;
  outletTier: number;
  sourceId: string | null;
  url: string;
  title: string;
  summary: string;
  publishedAt: string | null;
  bodyText: string | null;
  bodyHash: string | null;
  bodyLicenseNote: string | null;
  candidatePoliticianIds: string[];
  language: string;
  rawXml: string;
}

async function insertRawArticle(
  supabase: SupabaseClient,
  args: InsertRawArticleArgs,
  dryRun: boolean,
): Promise<boolean> {
  if (dryRun) return true;
  const trimmedBody = args.bodyText
    ? args.bodyText.slice(0, MAX_BODY_BYTES)
    : null;
  const { error } = await supabase
    .from("raw_news_articles")
    .insert({
      outlet_id: args.outletId,
      outlet_country: args.outletCountry,
      outlet_tier: args.outletTier,
      source_id: args.sourceId,
      url: args.url,
      title: args.title,
      summary: args.summary || null,
      body_text: trimmedBody,
      body_fetched_at: trimmedBody ? new Date().toISOString() : null,
      body_license_note: args.bodyLicenseNote,
      body_content_hash: args.bodyHash,
      language: args.language,
      published_at: args.publishedAt,
      candidate_politician_ids: args.candidatePoliticianIds,
      raw_payload: { rss_item: args.rawXml.slice(0, 8000) },
    });
  if (error) {
    // duplicate URL is expected on re-runs; treat as not-inserted but
    // don't propagate as error.
    if (/duplicate key/i.test(error.message) || /23505/.test(error.code ?? "")) {
      return false;
    }
    throw new Error(`insertRawArticle failed for ${args.url}: ${error.message}`);
  }
  return true;
}

// ---------- run logging ----------

async function startRun(supabase: SupabaseClient, dryRun: boolean): Promise<string | null> {
  if (dryRun) return null;
  const { data, error } = await supabase
    .from("scrape_runs")
    .insert({
      source_type: "tier1_news",
      status: "running",
    })
    .select("id")
    .single();
  if (error) {
    console.error("startRun failed:", error.message);
    return null;
  }
  return (data?.id as string) ?? null;
}

async function finishRun(
  supabase: SupabaseClient,
  runId: string | null,
  status: "completed" | "failed",
  summary: RunSummary,
  errorMessage: string | null,
): Promise<void> {
  if (!runId) return;
  await supabase
    .from("scrape_runs")
    .update({
      status,
      records_fetched: summary.articles_fetched,
      records_created: summary.articles_inserted,
      completed_at: new Date().toISOString(),
      error_message: errorMessage,
    })
    .eq("id", runId);
}

// ---------- HTTP + utils ----------

async function fetchWithTimeout(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(`fetch ${url} -> ${res.status}`);
      return null;
    }
    return await res.text();
  } catch (e) {
    console.warn(`fetch ${url} failed:`, serializeError(e));
    return null;
  }
}

async function fetchArticleBody(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
    if (!res.ok) return null;
    const html = await res.text();
    // Best-effort body extraction: prefer <article>, fall back to <main>,
    // then strip tags. Conservative — we'd rather store less than store
    // the wrong thing. The LLM extractor uses the title + summary even
    // when body is empty.
    const article = firstMatch(html, /<article\b[^>]*>([\s\S]*?)<\/article>/i);
    const main = article || firstMatch(html, /<main\b[^>]*>([\s\S]*?)<\/main>/i);
    const candidate = main || html;
    return candidate
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  } catch (e) {
    console.warn(`fetchArticleBody ${url} failed:`, serializeError(e));
    return null;
  }
}

async function sha256Hex(input: string): Promise<string> {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function serializeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    try { return JSON.stringify(e); } catch { /* */ }
  }
  return String(e);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
