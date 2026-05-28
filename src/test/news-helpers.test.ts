import { describe, expect, it } from 'vitest';
import {
  matchesPolitician,
  normalizeNameToTokens,
  outletTrustLevel,
  pickCandidatePoliticians,
  slugify,
  type PoliticianForMatch,
} from '../lib/news-helpers';

const ja: PoliticianForMatch = {
  id: 'p-ja',
  name: 'Jane Example',
  country_code: 'US',
  tokens: ['JANE', 'EXAMPLE'],
};
const ka: PoliticianForMatch = {
  id: 'p-ka',
  name: 'Karl Müller',
  country_code: 'DE',
  tokens: ['KARL', 'MULLER'],
};
const jaDup: PoliticianForMatch = {
  id: 'p-ja-de',
  name: 'Jane Example (DE)',
  country_code: 'DE',
  tokens: ['JANE', 'EXAMPLE'],
};

describe('normalizeNameToTokens', () => {
  it('folds diacritics and uppercases', () => {
    expect(normalizeNameToTokens('Karl Müller')).toEqual(['KARL', 'MULLER']);
    expect(normalizeNameToTokens('Émilie Côté')).toEqual(['EMILIE', 'COTE']);
  });
  it('drops short tokens (< 4 chars)', () => {
    expect(normalizeNameToTokens('A J Brown')).toEqual(['BROWN']);
    // KIM is 3 chars; floor raised from 3 to 4 to reduce false positives.
    expect(normalizeNameToTokens('Young Kim')).toEqual(['YOUNG']);
  });
  it('returns empty for noise-only names', () => {
    expect(normalizeNameToTokens('---')).toEqual([]);
  });
});

describe('matchesPolitician', () => {
  it('matches when all tokens appear as whole words', () => {
    expect(matchesPolitician('REP JANE EXAMPLE VOTED', ['JANE', 'EXAMPLE'])).toBe(true);
  });
  it('rejects partial-word matches', () => {
    expect(matchesPolitician('NOTJANE EXAMPLE', ['JANE', 'EXAMPLE'])).toBe(false);
  });
  it('rejects when any token is missing', () => {
    expect(matchesPolitician('JANE VOTED', ['JANE', 'EXAMPLE'])).toBe(false);
  });
  it('returns false on empty token list', () => {
    expect(matchesPolitician('JANE EXAMPLE', [])).toBe(false);
  });
});

describe('pickCandidatePoliticians', () => {
  it('returns the single match when title clearly names one politician', () => {
    const hits = pickCandidatePoliticians('Jane Example votes yes', '', 'US', [ja, ka]);
    expect(hits.map((p) => p.id)).toEqual(['p-ja']);
  });

  it('matches against folded diacritics', () => {
    const hits = pickCandidatePoliticians('Karl Müller speaks', '', 'DE', [ja, ka]);
    expect(hits.map((p) => p.id)).toEqual(['p-ka']);
  });

  it('rejects single-token politicians (>= 2 tokens required)', () => {
    const onlyLastName: PoliticianForMatch = { id: 'p-x', name: 'Smith', country_code: 'US', tokens: ['SMITH'] };
    const hits = pickCandidatePoliticians('John Smith speaks', '', 'US', [onlyLastName]);
    expect(hits).toEqual([]);
  });

  it('returns only same-country match when two politicians share a name', () => {
    const hits = pickCandidatePoliticians('Jane Example votes', '', 'US', [ja, jaDup]);
    expect(hits.map((p) => p.id)).toEqual(['p-ja']);
  });

  it('returns both matches when outlet country matches neither', () => {
    const hits = pickCandidatePoliticians('Jane Example votes', '', 'FR', [ja, jaDup]);
    expect(hits.map((p) => p.id).sort()).toEqual(['p-ja', 'p-ja-de']);
  });

  it('looks at the summary as well as the title', () => {
    const hits = pickCandidatePoliticians('Election results', 'Jane Example wins primary', 'US', [ja]);
    expect(hits.map((p) => p.id)).toEqual(['p-ja']);
  });
});

describe('pickCandidatePoliticians — false-positive guards', () => {
  it('skips politicians whose tokens are all on the common-words denylist', () => {
    const denylisted: PoliticianForMatch = {
      id: 'p-d', name: 'Mark Short', country_code: 'US', tokens: ['MARK', 'SHORT'],
    };
    // 'MARK' and 'SHORT' both appear in the body, but both are common
    // words — the politician is skipped entirely.
    const hits = pickCandidatePoliticians(
      'Senate roll call',
      '',
      'US',
      [denylisted],
      'The bill was short, the mark was clearly missed.',
    );
    expect(hits).toEqual([]);
  });

  it('body match requires the proximity check (tokens within 120 chars)', () => {
    const p: PoliticianForMatch = {
      id: 'p-y', name: 'Yvonne Carney', country_code: 'CA', tokens: ['YVONNE', 'CARNEY'],
    };
    const farApart = 'YVONNE was here. ' + 'x'.repeat(300) + ' Then CARNEY appeared.';
    const close = 'YVONNE and CARNEY shook hands.';
    expect(pickCandidatePoliticians('Generic title', '', 'CA', [p], farApart)).toEqual([]);
    expect(pickCandidatePoliticians('Generic title', '', 'CA', [p], close)).toHaveLength(1);
  });

  it('title+summary match still passes without proximity check', () => {
    const p: PoliticianForMatch = {
      id: 'p-m', name: 'Mark Carney', country_code: 'CA', tokens: ['MARK', 'CARNEY'],
    };
    const hits = pickCandidatePoliticians('Mark Carney announces Saab purchase', '', 'CA', [p]);
    expect(hits.map((x) => x.id)).toEqual(['p-m']);
  });
});

describe('outletTrustLevel', () => {
  it('maps tier 1 → trust 2', () => { expect(outletTrustLevel(1)).toBe(2); });
  it('maps tier 2 → trust 3', () => { expect(outletTrustLevel(2)).toBe(3); });
  it('maps tier 3 → trust 4', () => { expect(outletTrustLevel(3)).toBe(4); });
  it('falls back to trust 4 for unknown tiers', () => { expect(outletTrustLevel(99)).toBe(4); });
});

describe('slugify', () => {
  it('lowercases and replaces non-alphanumeric with hyphens', () => {
    expect(slugify('Acme Pharma AG')).toBe('acme-pharma-ag');
  });
  it('folds diacritics before slugging', () => {
    expect(slugify('Süddeutsche Zeitung')).toBe('suddeutsche-zeitung');
  });
  it('strips leading and trailing hyphens', () => {
    expect(slugify('--foo--')).toBe('foo');
  });
  it('caps length at 80 chars', () => {
    const long = 'a'.repeat(120);
    expect(slugify(long).length).toBeLessThanOrEqual(80);
  });
});
