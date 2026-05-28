// Pure helpers for the Tier-1 news ingestion pipeline.
//
// Shared between:
//   - supabase/functions/scrape-news-outlets/index.ts  (per-article matching)
//   - scripts/extract-news-events.ts                    (post-extraction entity resolution helpers)
//   - src/test/news-helpers.test.ts                     (focused unit tests)

export interface PoliticianForMatch {
  id: string;
  name: string;
  country_code: string;
  tokens: string[];
}

/** Normalize a name into ASCII-folded uppercase tokens of length >= 3. */
export function normalizeNameToTokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((t) => t.length >= 3);
}

/**
 * Whole-word ASCII-folded match: ALL non-trivial tokens of the politician's
 * name must appear in `haystack` bounded by non-letter characters. Returns
 * true on a match.
 *
 * Designed to err on the side of false negatives (better to miss an
 * article than to wrongly attach an event to the wrong person).
 */
export function matchesPolitician(haystack: string, politicianTokens: string[]): boolean {
  if (politicianTokens.length === 0) return false;
  for (const t of politicianTokens) {
    const re = new RegExp(`(?:^|[^A-Z])${t}(?:[^A-Z]|$)`);
    if (!re.test(haystack)) return false;
  }
  return true;
}

/**
 * Pre-shortlist tracked politicians whose normalized full name appears in
 * (title + summary + optional body). Requires AT LEAST first+last (>= 2
 * tokens) to avoid surname-only collisions (e.g. "Smith").
 *
 * Disambiguates same-name multi-country collisions by preferring matches
 * whose `country_code` equals `outletCountry` when there is exactly one
 * such match. Otherwise returns all matches and lets the extractor decide
 * (or skip) downstream.
 *
 * Caps the haystack at 30k chars to keep regex work bounded on very long
 * bodies (covers our 12k body-trim limit comfortably).
 */
export function pickCandidatePoliticians(
  title: string,
  summary: string,
  outletCountry: string,
  politicians: PoliticianForMatch[],
  body?: string | null,
): PoliticianForMatch[] {
  const raw = (title + ' ' + summary + ' ' + (body || '')).slice(0, 30000);
  const haystack = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

  const hits: PoliticianForMatch[] = [];
  for (const p of politicians) {
    if (p.tokens.length < 2) continue;
    if (matchesPolitician(haystack, p.tokens)) hits.push(p);
  }

  if (hits.length > 1) {
    const sameCountry = hits.filter((p) => p.country_code === outletCountry);
    if (sameCountry.length === 1) return sameCountry;
  }
  return hits;
}

/**
 * Map outlet tier (1 wire/record-of-record, 2 mainstream, 3 consortium)
 * to the `trust_level` smallint stored on political_events, relationships,
 * and claims rows.
 *   Tier 1 → trust 2 ("authoritative secondary")
 *   Tier 2 → trust 3 ("derived")
 *   Tier 3 → trust 4 ("low-confidence / consortium without corroboration")
 */
export function outletTrustLevel(outletTier: number): 2 | 3 | 4 {
  if (outletTier === 1) return 2;
  if (outletTier === 2) return 3;
  return 4;
}

/** Stable URL slug for canonical entity rows (kind, slug) lookup. */
export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
