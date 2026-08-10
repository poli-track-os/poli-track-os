import { describe, expect, it } from 'vitest';
import {
  extractWikidataBoardMembershipLinks,
  extractWikidataBusinessLinks,
  isWikidataClaimNotExplicitlyEnded,
  wikidataEnglishLabel,
  wikidataQidFromExternalId,
  wikidataTimeToIso,
  type WikidataEntity,
} from '../lib/wikidata-business-links';

const currentEmployerClaim = {
  id: 'Q10$statement-1',
  rank: 'preferred' as const,
  mainsnak: { datavalue: { value: { 'entity-type': 'item', id: 'Q20' } } },
  qualifiers: {
    P580: [{ datavalue: { value: { time: '+2024-05-00T00:00:00Z', precision: 10 } } }],
  },
  references: [{
    hash: 'reference-1',
    snaks: {
      P854: [{ datavalue: { value: 'https://registry.example.test/filing/20' } }],
      P248: [{ datavalue: { value: { 'entity-type': 'item', id: 'Q30' } } }],
    },
  }],
};

describe('Wikidata business-link extraction', () => {
  it('resolves canonical and roster-prefixed Wikidata external IDs', () => {
    expect(wikidataQidFromExternalId('Q42')).toBe('Q42');
    expect(wikidataQidFromExternalId('wikidata:q1176676')).toBe('Q1176676');
    expect(wikidataQidFromExternalId('de-bundestag:42')).toBeNull();
  });

  it('extracts direct, not-explicitly-ended employer statements with qualifiers and references', () => {
    const entity: WikidataEntity = {
      id: 'Q10',
      claims: {
        P108: [currentEmployerClaim],
        P1830: [{
          id: 'Q10$statement-3',
          rank: 'normal',
          mainsnak: { datavalue: { value: { id: 'Q22' } } },
        }],
      },
    };

    const links = extractWikidataBusinessLinks(entity, { qid: 'Q10', name: 'Alex Example' }, new Date('2026-08-02T00:00:00Z'));

    expect(links.map((link) => [link.predicate, link.objectQid])).toEqual([
      ['employed_by', 'Q20'],
    ]);
    expect(links[0]).toMatchObject({
      validFrom: '2024-05-01T00:00:00.000Z',
      rank: 'preferred',
      referenceUrls: ['https://registry.example.test/filing/20'],
      referenceEntityQids: ['Q30'],
    });
  });

  it('extracts inverse board memberships from organization statements only for selected people', () => {
    const organization: WikidataEntity = {
      id: 'Q200',
      claims: {
        P3320: [{
          id: 'Q200$board-1',
          rank: 'preferred',
          mainsnak: { datavalue: { value: { id: 'Q10' } } },
          qualifiers: {
            P580: [{ datavalue: { value: { time: '+2025-01-01T00:00:00Z', precision: 11 } } }],
          },
        }, {
          id: 'Q200$unselected',
          rank: 'normal',
          mainsnak: { datavalue: { value: { id: 'Q999' } } },
        }],
      },
    };

    expect(extractWikidataBoardMembershipLinks(
      organization,
      { qid: 'Q200', name: 'Example Bank' },
      new Map([['Q10', 'Alex Example']]),
      new Date('2026-08-02T00:00:00Z'),
    )).toMatchObject([{
      subjectQid: 'Q10',
      subjectName: 'Alex Example',
      objectQid: 'Q200',
      predicate: 'board_member_of',
      validFrom: '2025-01-01T00:00:00.000Z',
    }]);
  });

  it('drops ended, deprecated, malformed, and self-referential statements', () => {
    const entity: WikidataEntity = {
      claims: {
        P108: [
          {
            ...currentEmployerClaim,
            id: 'ended',
            qualifiers: { P582: [{ datavalue: { value: { time: '+2020-01-01T00:00:00Z', precision: 11 } } }] },
          },
          { ...currentEmployerClaim, id: 'deprecated', rank: 'deprecated' },
          { ...currentEmployerClaim, id: 'self', mainsnak: { datavalue: { value: { id: 'Q10' } } } },
          { ...currentEmployerClaim, id: 'literal', mainsnak: { datavalue: { value: 'not-an-entity' } } },
        ],
      },
    };

    expect(extractWikidataBusinessLinks(entity, { qid: 'Q10', name: 'Alex' }, new Date('2026-08-02T00:00:00Z'))).toEqual([]);
  });

  it('handles Wikidata time precision and labels without inventing detail', () => {
    expect(wikidataTimeToIso({ datavalue: { value: { time: '+2019-00-00T00:00:00Z', precision: 9 } } })).toBe('2019-01-01T00:00:00.000Z');
    expect(wikidataTimeToIso({ datavalue: { value: { time: '-0044-00-00T00:00:00Z', precision: 9 } } })).toBeNull();
    expect(isWikidataClaimNotExplicitlyEnded(currentEmployerClaim, new Date('2030-01-01T00:00:00Z'))).toBe(true);
    expect(wikidataEnglishLabel({ labels: { en: { value: ' Example Bank ' } } }, 'Q20')).toBe('Example Bank');
    expect(wikidataEnglishLabel({}, 'Q20')).toBe('Q20');
  });
});
