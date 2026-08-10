import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Actor } from '@/data/domain';
import type { PoliticianActorProjection } from '@/hooks/use-politicians';
import { mapPoliticianActorProjection } from '@/hooks/use-politicians';
import { getIdeologyFamily, type IdeologyFamily } from '@/lib/political-positioning';
import {
  PUBLIC_SEARCH_MIN_LENGTH,
  normalizePublicSearchQuery,
} from '@/hooks/use-public-search';

export const PUBLIC_DIRECTORY_PAGE_SIZE = 60;
export const PUBLIC_DIRECTORY_RESULT_WINDOW = 100_000;
export const PUBLIC_DIRECTORY_MAX_OFFSET = Math.floor(
  (PUBLIC_DIRECTORY_RESULT_WINDOW - 1) / PUBLIC_DIRECTORY_PAGE_SIZE,
) * PUBLIC_DIRECTORY_PAGE_SIZE;
const PUBLIC_DIRECTORY_MAX_PAGE = Math.ceil(PUBLIC_DIRECTORY_RESULT_WINDOW / PUBLIC_DIRECTORY_PAGE_SIZE);
const COUNTRY_SAMPLE_LIMIT = 3;
const COUNTRY_GROUP_LIMIT = 300;
const PARTY_GROUP_LIMIT = 500;
const PARTY_MEMBER_LIMIT = 5;
const POSITION_GROUP_LIMIT = 200;
const POSITION_MEMBER_LIMIT = 12;

type JsonRecord = Record<string, unknown>;

export interface PublicDirectoryResult {
  actors: Actor[];
  totalCount: number;
  resultWindow: number;
  truncated: boolean;
  limit: number;
  offset: number;
}

export interface PublicCountryActorSamples {
  actorsByCountry: Record<string, Actor[]>;
  countryCount: number;
  truncated: boolean;
}

export interface PublicPartyMember {
  id: string;
  name: string;
  role: string | null;
  partyAbbreviation: string | null;
}

export interface PublicPartyGroup {
  countryCode: string;
  countryName: string;
  continent: string;
  partyLabel: string;
  memberCount: number;
  members: PublicPartyMember[];
}

export interface PublicPartyGroups {
  items: PublicPartyGroup[];
  totalCount: number;
  truncated: boolean;
}

export interface PublicPositionMember {
  id: string;
  name: string;
  party: string;
  country: string;
  economic: number | null;
  social: number | null;
}

interface PublicRawPositionGroup {
  ideologyLabel: string;
  memberCount: number;
  averageEconomic: number | null;
  averageSocial: number | null;
  economicCount: number;
  socialCount: number;
  countries: string[];
  parties: string[];
  members: PublicPositionMember[];
}

export interface PublicIdeologyCluster {
  family: IdeologyFamily;
  memberCount: number;
  averageEconomic: number | null;
  averageSocial: number | null;
  countries: string[];
  parties: string[];
  members: PublicPositionMember[];
}

export interface PublicPositionGroups {
  items: PublicIdeologyCluster[];
  memberCount: number;
  sourceGroupCount: number;
  truncated: boolean;
}

function malformed(scope: string, detail: string): never {
  throw new Error(`Malformed ${scope} response: ${detail}`);
}

function record(value: unknown, scope: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) malformed(scope, 'expected an object');
  return value as JsonRecord;
}

function array(value: unknown, scope: string): unknown[] {
  if (!Array.isArray(value)) malformed(scope, 'expected an array');
  return value;
}

function string(value: unknown, scope: string): string {
  if (typeof value !== 'string') malformed(scope, 'expected a string');
  return value;
}

function nullableString(value: unknown, scope: string): string | null {
  if (value === null) return null;
  return string(value, scope);
}

function integer(value: unknown, scope: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    malformed(scope, 'expected a non-negative safe integer');
  }
  return value;
}

function nullableNumber(value: unknown, scope: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) malformed(scope, 'expected a finite number or null');
  return value;
}

function boolean(value: unknown, scope: string): boolean {
  if (typeof value !== 'boolean') malformed(scope, 'expected a boolean');
  return value;
}

function stringArray(value: unknown, scope: string): string[] {
  return array(value, scope).map((item, index) => string(item, `${scope}[${index}]`));
}

function parseActorProjection(value: unknown, scope: string): PoliticianActorProjection {
  const item = record(value, scope);
  return {
    id: string(item.id, `${scope}.id`),
    name: string(item.name, `${scope}.name`),
    party_name: nullableString(item.party_name, `${scope}.party_name`),
    party_abbreviation: nullableString(item.party_abbreviation, `${scope}.party_abbreviation`),
    country_code: string(item.country_code, `${scope}.country_code`),
    country_name: string(item.country_name, `${scope}.country_name`),
    role: nullableString(item.role, `${scope}.role`),
    jurisdiction: nullableString(item.jurisdiction, `${scope}.jurisdiction`),
    committees: stringArray(item.committees, `${scope}.committees`),
    photo_url: nullableString(item.photo_url, `${scope}.photo_url`),
    twitter_handle: nullableString(item.twitter_handle, `${scope}.twitter_handle`),
    wikipedia_url: nullableString(item.wikipedia_url, `${scope}.wikipedia_url`),
    updated_at: string(item.updated_at, `${scope}.updated_at`),
  };
}

export function parsePublicDirectoryResponse(value: unknown): PublicDirectoryResult {
  const payload = record(value, 'public politician directory');
  const limit = integer(payload.limit, 'public politician directory.limit');
  const offset = integer(payload.offset, 'public politician directory.offset');
  const totalCount = integer(payload.total_count, 'public politician directory.total_count');
  const resultWindow = integer(payload.result_window, 'public politician directory.result_window');
  const truncated = boolean(payload.truncated, 'public politician directory.truncated');
  const items = array(payload.items, 'public politician directory.items');
  if (
    limit < 1 ||
    limit > PUBLIC_DIRECTORY_PAGE_SIZE ||
    resultWindow !== PUBLIC_DIRECTORY_RESULT_WINDOW ||
    offset >= resultWindow ||
    items.length > limit ||
    offset + items.length > resultWindow
  ) {
    malformed('public politician directory', 'server bounds do not match the public contract');
  }
  const expectedItemCount = Math.min(limit, Math.max(0, Math.min(totalCount, resultWindow) - offset));
  if (items.length !== expectedItemCount || truncated !== (totalCount > resultWindow)) {
    malformed('public politician directory', 'page and result-window metadata are inconsistent');
  }
  return {
    actors: items.map((item, index) => mapPoliticianActorProjection(
      parseActorProjection(item, `public politician directory.items[${index}]`),
    )),
    totalCount,
    resultWindow,
    truncated,
    limit,
    offset,
  };
}

export function parsePublicCountryActorSamples(value: unknown): PublicCountryActorSamples {
  const payload = record(value, 'public country actor samples');
  const perCountryLimit = integer(payload.per_country_limit, 'public country actor samples.per_country_limit');
  const countryCount = integer(payload.country_count, 'public country actor samples.country_count');
  const truncated = boolean(payload.truncated, 'public country actor samples.truncated');
  const items = array(payload.items, 'public country actor samples.items');
  if (
    perCountryLimit !== COUNTRY_SAMPLE_LIMIT ||
    items.length > COUNTRY_GROUP_LIMIT * COUNTRY_SAMPLE_LIMIT ||
    (!truncated && countryCount > COUNTRY_GROUP_LIMIT)
  ) {
    malformed('public country actor samples', 'server bounds do not match the public contract');
  }

  const actorsByCountry: Record<string, Actor[]> = {};
  items.forEach((item, index) => {
    const actor = mapPoliticianActorProjection(
      parseActorProjection(item, `public country actor samples.items[${index}]`),
    );
    const country = actor.countryId.toUpperCase();
    const actors = actorsByCountry[country] ?? [];
    if (actors.length >= COUNTRY_SAMPLE_LIMIT) {
      malformed('public country actor samples', `country ${country} exceeds its sample limit`);
    }
    actors.push(actor);
    actorsByCountry[country] = actors;
  });

  if (
    Object.keys(actorsByCountry).length > countryCount ||
    truncated !== (countryCount > COUNTRY_GROUP_LIMIT)
  ) {
    malformed('public country actor samples', 'country count and truncation metadata are inconsistent');
  }

  return { actorsByCountry, countryCount, truncated };
}

function parsePartyMember(value: unknown, scope: string): PublicPartyMember {
  const member = record(value, scope);
  return {
    id: string(member.id, `${scope}.id`),
    name: string(member.name, `${scope}.name`),
    role: nullableString(member.role, `${scope}.role`),
    partyAbbreviation: nullableString(member.party_abbreviation, `${scope}.party_abbreviation`),
  };
}

export function parsePublicPartyGroups(value: unknown): PublicPartyGroups {
  const payload = record(value, 'public party groups');
  const groupLimit = integer(payload.group_limit, 'public party groups.group_limit');
  const memberLimit = integer(payload.member_limit, 'public party groups.member_limit');
  const totalCount = integer(payload.total_count, 'public party groups.total_count');
  const truncated = boolean(payload.truncated, 'public party groups.truncated');
  const items = array(payload.items, 'public party groups.items');
  if (groupLimit !== PARTY_GROUP_LIMIT || memberLimit !== PARTY_MEMBER_LIMIT || items.length > groupLimit) {
    malformed('public party groups', 'server bounds do not match the public contract');
  }

  if (items.length > totalCount || truncated !== (totalCount > groupLimit)) {
    malformed('public party groups', 'group count and truncation metadata are inconsistent');
  }

  return {
    items: items.map((value, index) => {
      const scope = `public party groups.items[${index}]`;
      const item = record(value, scope);
      const members = array(item.members, `${scope}.members`);
      if (members.length > memberLimit) malformed(scope, 'member sample exceeds its limit');
      const memberCount = integer(item.member_count, `${scope}.member_count`);
      if (members.length > memberCount) malformed(scope, 'member sample exceeds the aggregate count');
      return {
        countryCode: string(item.country_code, `${scope}.country_code`),
        countryName: string(item.country_name, `${scope}.country_name`),
        continent: string(item.continent, `${scope}.continent`),
        partyLabel: string(item.party_label, `${scope}.party_label`),
        memberCount,
        members: members.map((member, memberIndex) => parsePartyMember(member, `${scope}.members[${memberIndex}]`)),
      };
    }),
    totalCount,
    truncated,
  };
}

function parsePositionMember(value: unknown, scope: string): PublicPositionMember {
  const member = record(value, scope);
  return {
    id: string(member.id, `${scope}.id`),
    name: string(member.name, `${scope}.name`),
    party: string(member.party, `${scope}.party`),
    country: string(member.country, `${scope}.country`),
    economic: nullableNumber(member.economic, `${scope}.economic`),
    social: nullableNumber(member.social, `${scope}.social`),
  };
}

function parseRawPositionGroups(value: unknown) {
  const payload = record(value, 'public position groups');
  const groupLimit = integer(payload.group_limit, 'public position groups.group_limit');
  const memberLimit = integer(payload.member_limit, 'public position groups.member_limit');
  const totalCount = integer(payload.total_count, 'public position groups.total_count');
  const truncated = boolean(payload.truncated, 'public position groups.truncated');
  const items = array(payload.items, 'public position groups.items');
  if (groupLimit !== POSITION_GROUP_LIMIT || memberLimit !== POSITION_MEMBER_LIMIT || items.length > groupLimit) {
    malformed('public position groups', 'server bounds do not match the public contract');
  }

  const groups: PublicRawPositionGroup[] = items.map((value, index) => {
    const scope = `public position groups.items[${index}]`;
    const item = record(value, scope);
    const members = array(item.members, `${scope}.members`);
    if (members.length > memberLimit) malformed(scope, 'member sample exceeds its limit');
    const memberCount = integer(item.member_count, `${scope}.member_count`);
    const economicCount = integer(item.economic_count, `${scope}.economic_count`);
    const socialCount = integer(item.social_count, `${scope}.social_count`);
    if (members.length > memberCount || economicCount > memberCount || socialCount > memberCount) {
      malformed(scope, 'sample or score count exceeds the aggregate member count');
    }
    if (
      (item.average_economic === null) !== (economicCount === 0) ||
      (item.average_social === null) !== (socialCount === 0)
    ) {
      malformed(scope, 'score averages and score counts are inconsistent');
    }
    return {
      ideologyLabel: string(item.ideology_label, `${scope}.ideology_label`),
      memberCount,
      averageEconomic: nullableNumber(item.average_economic, `${scope}.average_economic`),
      averageSocial: nullableNumber(item.average_social, `${scope}.average_social`),
      economicCount,
      socialCount,
      countries: stringArray(item.countries, `${scope}.countries`),
      parties: stringArray(item.parties, `${scope}.parties`),
      members: members.map((member, memberIndex) => parsePositionMember(member, `${scope}.members[${memberIndex}]`)),
    };
  });

  if (items.length > totalCount || truncated !== (totalCount > groupLimit)) {
    malformed('public position groups', 'group count and truncation metadata are inconsistent');
  }

  return { groups, totalCount, truncated };
}

export function parsePublicPositionGroups(value: unknown): PublicPositionGroups {
  const { groups, totalCount, truncated } = parseRawPositionGroups(value);
  const merged = new Map<IdeologyFamily, {
    memberCount: number;
    economicTotal: number;
    economicCount: number;
    socialTotal: number;
    socialCount: number;
    countries: Set<string>;
    parties: Set<string>;
    members: Map<string, PublicPositionMember>;
  }>();

  for (const group of groups) {
    const family = getIdeologyFamily(group.ideologyLabel);
    const aggregate = merged.get(family) ?? {
      memberCount: 0,
      economicTotal: 0,
      economicCount: 0,
      socialTotal: 0,
      socialCount: 0,
      countries: new Set<string>(),
      parties: new Set<string>(),
      members: new Map<string, PublicPositionMember>(),
    };
    aggregate.memberCount += group.memberCount;
    if (group.averageEconomic !== null) {
      aggregate.economicTotal += group.averageEconomic * group.economicCount;
      aggregate.economicCount += group.economicCount;
    }
    if (group.averageSocial !== null) {
      aggregate.socialTotal += group.averageSocial * group.socialCount;
      aggregate.socialCount += group.socialCount;
    }
    group.countries.forEach((country) => aggregate.countries.add(country));
    group.parties.forEach((party) => aggregate.parties.add(party));
    group.members.forEach((member) => aggregate.members.set(member.id, member));
    merged.set(family, aggregate);
  }

  const items = [...merged.entries()]
    .map(([family, aggregate]): PublicIdeologyCluster => ({
      family,
      memberCount: aggregate.memberCount,
      averageEconomic: aggregate.economicCount === 0 ? null : aggregate.economicTotal / aggregate.economicCount,
      averageSocial: aggregate.socialCount === 0 ? null : aggregate.socialTotal / aggregate.socialCount,
      countries: [...aggregate.countries].sort(),
      parties: [...aggregate.parties].sort(),
      members: [...aggregate.members.values()]
        .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
        .slice(0, POSITION_MEMBER_LIMIT),
    }))
    .sort((left, right) => right.memberCount - left.memberCount || left.family.localeCompare(right.family));

  return {
    items,
    memberCount: items.reduce((sum, item) => sum + item.memberCount, 0),
    sourceGroupCount: totalCount,
    truncated,
  };
}

export function usePublicPoliticianDirectory(input: {
  query: string;
  countryCode?: string;
  page: number;
}) {
  const candidateCountryCode = input.countryCode?.toUpperCase();
  const countryCode = candidateCountryCode && /^[A-Z]{2,3}$/.test(candidateCountryCode)
    ? candidateCountryCode
    : undefined;
  const normalizedQuery = normalizePublicSearchQuery(input.query);
  const query = normalizedQuery.length >= PUBLIC_SEARCH_MIN_LENGTH ? normalizedQuery : '';
  const page = Number.isSafeInteger(input.page)
    ? Math.min(Math.max(input.page, 1), PUBLIC_DIRECTORY_MAX_PAGE)
    : 1;
  const offset = (page - 1) * PUBLIC_DIRECTORY_PAGE_SIZE;
  return useQuery({
    queryKey: ['public-politician-directory', query.toLowerCase(), countryCode ?? null, page],
    queryFn: async ({ signal }) => {
      const args = {
        p_query: query,
        p_limit: PUBLIC_DIRECTORY_PAGE_SIZE,
        p_offset: offset,
        ...(countryCode ? { p_country_code: countryCode } : {}),
      };
      const { data, error } = await supabase
        .rpc('get_public_politician_directory', args)
        .abortSignal(signal);
      if (error) throw error;
      return parsePublicDirectoryResponse(data);
    },
    placeholderData: (previous) => previous,
    staleTime: 10 * 60 * 1000,
  });
}

export function usePublicCountryActorSamples() {
  return useQuery({
    queryKey: ['public-country-actor-samples'],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_public_country_actor_samples').abortSignal(signal);
      if (error) throw error;
      return parsePublicCountryActorSamples(data);
    },
    staleTime: 30 * 60 * 1000,
  });
}

export function usePublicPartyGroups() {
  return useQuery({
    queryKey: ['public-party-groups'],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_public_party_groups').abortSignal(signal);
      if (error) throw error;
      return parsePublicPartyGroups(data);
    },
    staleTime: 30 * 60 * 1000,
  });
}

export function usePublicPositionGroups() {
  return useQuery({
    queryKey: ['public-position-groups'],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_public_position_groups').abortSignal(signal);
      if (error) throw error;
      return parsePublicPositionGroups(data);
    },
    staleTime: 30 * 60 * 1000,
  });
}
