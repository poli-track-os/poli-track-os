import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Json, Tables } from '@/integrations/supabase/types';
import { countryCodeToFlagEmoji, type CountryMetadata, type CountryOfficeholder } from '@/lib/country-metadata-live';
import { getPrivacySafeImageUrl } from '@/lib/privacy-safe-media';
import { getSourceAnchoredPersonName } from '@/lib/person-display';

type CountryMetadataRow = Tables<'country_metadata'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCountryOfficeholder(value: unknown): value is CountryOfficeholder {
  return (
    isRecord(value) &&
    typeof value.office === 'string' &&
    typeof value.personName === 'string' &&
    (value.personEntityId === undefined || typeof value.personEntityId === 'string') &&
    (value.personUrl === undefined || typeof value.personUrl === 'string')
  );
}

function parseOfficeholders(value: Json | null) {
  if (!Array.isArray(value)) return [];
  return value.reduce<CountryOfficeholder[]>((acc, entry) => {
    if (!isCountryOfficeholder(entry)) return acc;
    if (entry.office !== 'Head of State' && entry.office !== 'Head of Government') return acc;

    const personName = getSourceAnchoredPersonName(entry.personName, entry.personUrl);
    if (!personName) return acc;
    acc.push({
      office: entry.office,
      personName,
      ...(entry.personEntityId ? { personEntityId: entry.personEntityId } : {}),
      ...(entry.personUrl ? { personUrl: entry.personUrl } : {}),
    });
    return acc;
  }, []);
}

function parseCoordinates(value: Json | null): CountryMetadata['coordinates'] {
  if (!isRecord(value) || typeof value.lat !== 'number' || typeof value.lon !== 'number') {
    return undefined;
  }

  return {
    lat: value.lat,
    lon: value.lon,
  };
}

function mapStoredCountryMetadata(row: CountryMetadataRow): CountryMetadata {
  const officeholders = parseOfficeholders(row.officeholders);
  const headOfState = officeholders.find((entry) => entry.office === 'Head of State');
  const headOfGovernment = officeholders.find((entry) => entry.office === 'Head of Government');

  return {
    countryCode: row.country_code,
    countryName: row.country_name,
    flagEmoji: row.flag_emoji,
    entityId: row.entity_id || undefined,
    wikipediaTitle: row.wikipedia_title || undefined,
    wikipediaUrl: row.wikipedia_url || undefined,
    description: row.description || undefined,
    summary: row.summary || undefined,
    capital: row.capital || undefined,
    headOfState: headOfState?.personName || row.head_of_state || undefined,
    headOfGovernment: headOfGovernment?.personName || row.head_of_government || undefined,
    population: row.population ?? undefined,
    areaKm2: row.area_km2 ?? undefined,
    coordinates: parseCoordinates(row.coordinates),
    flagImageUrl: getPrivacySafeImageUrl(row.flag_image_url),
    locatorMapUrl: getPrivacySafeImageUrl(row.locator_map_url),
    officeholders,
    sourceUpdatedAt: row.source_updated_at,
    databaseUpdatedAt: row.updated_at,
    dataSource: 'supabase',
  };
}

async function loadStoredCountryMetadata(countryCode: string) {
  const { data, error } = await supabase
    .from('country_metadata')
    .select('*')
    .eq('country_code', countryCode)
    .maybeSingle();

  if (error) throw error;
  return data ? mapStoredCountryMetadata(data) : null;
}

export type { CountryMetadata };

export function useCountryMetadata(countryCode: string | undefined, countryName: string | undefined) {
  // Normalize the country code for the cache key so `/country/de` and
  // `/country/DE` share a single cache entry. countryName is intentionally
  // NOT in the key — it can change between renders (loading vs loaded
  // states) without warranting a refetch.
  const normalizedCountryCode = countryCode?.toUpperCase();
  return useQuery({
    queryKey: ['country-metadata', normalizedCountryCode],
    queryFn: async () => {
      if (!normalizedCountryCode || !countryName) return null;
      const stored = await loadStoredCountryMetadata(normalizedCountryCode);

      if (stored) return stored;

      return {
        countryCode: normalizedCountryCode,
        countryName,
        flagEmoji: countryCodeToFlagEmoji(normalizedCountryCode),
        dataSource: 'unavailable',
      } satisfies CountryMetadata;
    },
    enabled: Boolean(normalizedCountryCode && countryName),
    staleTime: 1000 * 60 * 60 * 24,
    gcTime: 1000 * 60 * 60 * 24,
  });
}
