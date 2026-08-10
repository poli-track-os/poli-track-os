export const WIKIDATA_BUSINESS_PROPERTIES = {
  P108: { predicate: 'employed_by', label: 'employer' },
} as const;

export function wikidataQidFromExternalId(value: string | null | undefined): string | null {
  const match = value?.trim().match(/^(?:wikidata:)?(Q[1-9]\d*)$/i);
  return match ? `Q${match[1].slice(1)}` : null;
}

type DirectBusinessProperty = keyof typeof WIKIDATA_BUSINESS_PROPERTIES;
type BusinessProperty = DirectBusinessProperty | 'P3320';

type WikidataSnak = {
  datavalue?: { value?: unknown };
};

type WikidataReference = {
  hash?: string;
  snaks?: Record<string, WikidataSnak[]>;
};

export type WikidataClaim = {
  id?: string;
  rank?: 'preferred' | 'normal' | 'deprecated';
  mainsnak?: WikidataSnak;
  qualifiers?: Record<string, WikidataSnak[]>;
  references?: WikidataReference[];
};

export type WikidataEntity = {
  id?: string;
  labels?: Record<string, { language?: string; value?: string }>;
  descriptions?: Record<string, { language?: string; value?: string }>;
  claims?: Record<string, WikidataClaim[]>;
};

export type WikidataBusinessLink = {
  subjectQid: string;
  subjectName: string;
  objectQid: string;
  property: BusinessProperty;
  predicate: string;
  propertyLabel: string;
  statementId: string;
  rank: 'preferred' | 'normal';
  validFrom: string | null;
  validTo: string | null;
  referenceUrls: string[];
  referenceEntityQids: string[];
  rawClaim: WikidataClaim;
};

function entityId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === 'string' && /^Q[1-9]\d*$/.test(id) ? id : null;
}

function stringValue(snak: WikidataSnak): string | null {
  const value = snak.datavalue?.value;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function timeValue(snak: WikidataSnak): { time: string; precision: number } | null {
  const value = snak.datavalue?.value;
  if (!value || typeof value !== 'object') return null;
  const raw = value as { time?: unknown; precision?: unknown };
  if (typeof raw.time !== 'string' || typeof raw.precision !== 'number') return null;
  return { time: raw.time, precision: raw.precision };
}

export function wikidataTimeToIso(snak: WikidataSnak | undefined): string | null {
  if (!snak) return null;
  const value = timeValue(snak);
  if (!value) return null;
  const match = value.time.match(/^\+?(\d{4,})-(\d{2})-(\d{2})T/);
  if (!match) return null;
  const year = Number(match[1]);
  if (!Number.isInteger(year) || year < 1 || year > 9999) return null;
  const month = value.precision >= 10 ? Number(match[2]) : 1;
  const day = value.precision >= 11 ? Number(match[3]) : 1;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00.000Z`;
}

function firstQualifier(claim: WikidataClaim, property: string): WikidataSnak | undefined {
  return claim.qualifiers?.[property]?.[0];
}

function references(claim: WikidataClaim) {
  const urls = new Set<string>();
  const entities = new Set<string>();
  for (const reference of claim.references ?? []) {
    for (const snak of reference.snaks?.P854 ?? []) {
      const value = stringValue(snak);
      if (value && /^https:\/\//i.test(value)) urls.add(value);
    }
    for (const snak of reference.snaks?.P248 ?? []) {
      const value = entityId(snak.datavalue?.value);
      if (value) entities.add(value);
    }
  }
  return { urls: [...urls].sort(), entities: [...entities].sort() };
}

export function isWikidataClaimNotExplicitlyEnded(claim: WikidataClaim, at: Date): boolean {
  const validTo = wikidataTimeToIso(firstQualifier(claim, 'P582'));
  return validTo === null || Date.parse(validTo) >= at.getTime();
}

export function extractWikidataBusinessLinks(
  entity: WikidataEntity,
  subject: { qid: string; name: string },
  at = new Date(),
): WikidataBusinessLink[] {
  const links: WikidataBusinessLink[] = [];
  for (const [property, definition] of Object.entries(WIKIDATA_BUSINESS_PROPERTIES) as Array<
    [DirectBusinessProperty, (typeof WIKIDATA_BUSINESS_PROPERTIES)[DirectBusinessProperty]]
  >) {
    for (const claim of entity.claims?.[property] ?? []) {
      if (claim.rank === 'deprecated' || !isWikidataClaimNotExplicitlyEnded(claim, at)) continue;
      const objectQid = entityId(claim.mainsnak?.datavalue?.value);
      if (!objectQid || objectQid === subject.qid) continue;
      const statementId = claim.id;
      if (!statementId) continue;
      const cited = references(claim);
      links.push({
        subjectQid: subject.qid,
        subjectName: subject.name,
        objectQid,
        property,
        predicate: definition.predicate,
        propertyLabel: definition.label,
        statementId,
        rank: claim.rank === 'preferred' ? 'preferred' : 'normal',
        validFrom: wikidataTimeToIso(firstQualifier(claim, 'P580')),
        validTo: wikidataTimeToIso(firstQualifier(claim, 'P582')),
        referenceUrls: cited.urls,
        referenceEntityQids: cited.entities,
        rawClaim: claim,
      });
    }
  }
  return links.sort((left, right) => left.statementId.localeCompare(right.statementId));
}

export function extractWikidataBoardMembershipLinks(
  organization: WikidataEntity,
  organizationIdentity: { qid: string; name: string },
  subjectNamesByQid: ReadonlyMap<string, string>,
  at = new Date(),
): WikidataBusinessLink[] {
  const links: WikidataBusinessLink[] = [];
  for (const claim of organization.claims?.P3320 ?? []) {
    if (claim.rank === 'deprecated' || !isWikidataClaimNotExplicitlyEnded(claim, at)) continue;
    const subjectQid = entityId(claim.mainsnak?.datavalue?.value);
    const subjectName = subjectQid ? subjectNamesByQid.get(subjectQid) : null;
    if (!subjectQid || !subjectName || subjectQid === organizationIdentity.qid || !claim.id) continue;
    const cited = references(claim);
    links.push({
      subjectQid,
      subjectName,
      objectQid: organizationIdentity.qid,
      property: 'P3320',
      predicate: 'board_member_of',
      propertyLabel: 'board member of',
      statementId: claim.id,
      rank: claim.rank === 'preferred' ? 'preferred' : 'normal',
      validFrom: wikidataTimeToIso(firstQualifier(claim, 'P580')),
      validTo: wikidataTimeToIso(firstQualifier(claim, 'P582')),
      referenceUrls: cited.urls,
      referenceEntityQids: cited.entities,
      rawClaim: claim,
    });
  }
  return links.sort((left, right) => left.statementId.localeCompare(right.statementId));
}

export function wikidataEnglishLabel(entity: WikidataEntity, fallback: string): string {
  return entity.labels?.en?.value?.trim() || fallback;
}
