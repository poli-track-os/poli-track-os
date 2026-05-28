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

/** Tokens that are too common in news text to count as a name match even
 * if they happen to also be someone's first or last name (e.g. "READ",
 * "SHORT", "YOUNG", "DON", "KIM"). When a politician's normalized name
 * tokens are ALL in this denylist we treat them as unmatchable and skip
 * the row. Otherwise we still require at least one non-denylisted token
 * to be present.
 *
 * Conservative — only words that are very high-frequency across English,
 * Spanish, Portuguese, French, German news copy. Adding to this list
 * costs missed matches; leaving items out costs false positives. The
 * historical false-positive list this is calibrated against:
 *   WILLIAM+READ, DON+SHORT, BENJAMIN+SAY, YOUNG+KIM, DAVID+TAYLOR,
 *   PAULO+SILVA, MARK+CARNEY (CARNEY is rare → kept), KAREN+BASS.
 */
const COMMON_TOKENS = new Set([
  // English very-common nouns/verbs that also occur as surnames
  'READ', 'SHORT', 'LONG', 'YOUNG', 'OLDER', 'BASS', 'BELL', 'BURN',
  'BROWN', 'CALL', 'CAST', 'COURT', 'DEAL', 'DROP', 'EAST', 'EYES',
  'FACE', 'FALL', 'FAST', 'FIRE', 'FOOT', 'FORD', 'GAIN', 'GAVE',
  'GIVE', 'GOAL', 'GOLD', 'GOOD', 'HALL', 'HAND', 'HEAD', 'HEAR',
  'HELD', 'HELP', 'HIGH', 'HOLD', 'HOPE', 'HOUR', 'JUMP', 'KEEP',
  'KIND', 'KING', 'LAST', 'LATE', 'LEAD', 'LIFE', 'LIST', 'LIVE',
  'LOOK', 'LOSE', 'LOSS', 'MADE', 'MAIN', 'MAKE', 'MANY', 'MARK',
  'MEAN', 'MEET', 'MIND', 'MISS', 'MOVE', 'MUCH', 'NAME', 'NEED',
  'NEXT', 'NICE', 'OPEN', 'PARK', 'PART', 'PASS', 'PAST', 'PAUL',
  'PLAN', 'PLAY', 'POLE', 'POOL', 'POOR', 'PUSH', 'RACE', 'RAIN',
  'RATE', 'READ', 'REAL', 'REST', 'RICH', 'RICE', 'RIDE', 'ROAD',
  'ROCK', 'ROLE', 'ROSE', 'RULE', 'SAID', 'SAVE', 'SEAT', 'SELF',
  'SELL', 'SEND', 'SHOT', 'SHOW', 'SIDE', 'SIGN', 'SLOW', 'SOFT',
  'SOON', 'SORT', 'STAY', 'STEP', 'STOP', 'TAKE', 'TALK', 'TASK',
  'TEAM', 'TELL', 'TEXT', 'THAN', 'THAT', 'TIME', 'TOLD', 'TOOK',
  'TRUE', 'TURN', 'UNIT', 'WALK', 'WALL', 'WANT', 'WARM', 'WARN',
  'WAVE', 'WEEK', 'WELL', 'WENT', 'WERE', 'WEST', 'WHAT', 'WHEN',
  'WIDE', 'WIFE', 'WILD', 'WILL', 'WIND', 'WINE', 'WISE', 'WISH',
  'WITH', 'WOOD', 'WORD', 'WORK', 'YEAR', 'YOUR',
  // Generic title-case words common in headlines
  'SAID', 'TOLD', 'GAVE', 'TOOK', 'MEET', 'PLAN', 'PUSH',
  // Common single-token first names that produce many false matches
  // when paired with a common surname (skipped — first name alone
  // isn't grounds for denylist; both tokens being denylisted is).
]);

/** Normalize a name into ASCII-folded uppercase tokens of length >= 4.
 * Short tokens (<=3 chars) like "DON", "KIM", "BUS" are dropped because
 * they collide with common English/Spanish/Portuguese words too often. */
export function normalizeNameToTokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((t) => t.length >= 4);
}

/**
 * Whole-word ASCII-folded match: ALL non-trivial tokens of the politician's
 * name must appear in `haystack` bounded by non-letter characters. Returns
 * true on a match.
 *
 * Designed to err on the side of false negatives.
 */
export function matchesPolitician(haystack: string, politicianTokens: string[]): boolean {
  if (politicianTokens.length === 0) return false;
  for (const t of politicianTokens) {
    const re = new RegExp(`(?:^|[^A-Z])${t}(?:[^A-Z]|$)`);
    if (!re.test(haystack)) return false;
  }
  return true;
}

/** Maximum distance (in haystack characters) allowed between the first
 * occurrence of any two distinct name tokens. Tokens scattered hundreds
 * of characters apart are almost certainly an incidental collision
 * rather than the politician's name appearing in context. */
const PROXIMITY_WINDOW = 120;

/**
 * Strict match: matchesPolitician plus a proximity check that requires
 * the FIRST occurrence of any two distinct tokens to fall within
 * PROXIMITY_WINDOW characters of each other. Cuts the false-positive
 * rate on body-text matches dramatically.
 */
export function matchesPoliticianStrict(haystack: string, politicianTokens: string[]): boolean {
  if (politicianTokens.length === 0) return false;
  const positions: number[] = [];
  for (const t of politicianTokens) {
    const re = new RegExp(`(?:^|[^A-Z])(${t})(?:[^A-Z]|$)`);
    const m = re.exec(haystack);
    if (!m) return false;
    positions.push(m.index + m[0].indexOf(t));
  }
  if (positions.length < 2) return true;
  const min = Math.min(...positions);
  const max = Math.max(...positions);
  return max - min <= PROXIMITY_WINDOW;
}

/**
 * Pre-shortlist tracked politicians whose normalized full name appears in
 * (title + summary + optional body). Requires AT LEAST first+last (>= 2
 * tokens, each >= 4 chars) to avoid surname-only or short-token collisions.
 *
 * Tokens that are ALL on the common-words denylist are skipped entirely.
 *
 * Disambiguates same-name multi-country collisions by preferring matches
 * whose `country_code` equals `outletCountry` when there is exactly one
 * such match.
 *
 * Caps the haystack at 30k chars to keep regex work bounded.
 */
export function pickCandidatePoliticians(
  title: string,
  summary: string,
  outletCountry: string,
  politicians: PoliticianForMatch[],
  body?: string | null,
): PoliticianForMatch[] {
  // Title+summary always required to participate. Body widens recall but
  // requires the stricter proximity check.
  const headRaw = (title + ' ' + summary).slice(0, 30000);
  const head = headRaw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  const bodyRaw = (body || '').slice(0, 30000);
  const bodyFolded = bodyRaw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

  const hits: PoliticianForMatch[] = [];
  for (const p of politicians) {
    if (p.tokens.length < 2) continue;
    if (p.tokens.every((t) => COMMON_TOKENS.has(t))) continue;
    if (matchesPolitician(head, p.tokens)) {
      hits.push(p);
      continue;
    }
    if (bodyFolded && matchesPoliticianStrict(bodyFolded, p.tokens)) {
      hits.push(p);
    }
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
