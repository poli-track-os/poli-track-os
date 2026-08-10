import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export interface PublicSearchHit {
  type: 'proposal' | 'actor';
  id: string;
  label: string;
  detail: string;
}

export const PUBLIC_SEARCH_MIN_LENGTH = 3;
export const PUBLIC_SEARCH_MAX_LENGTH = 120;

export function normalizePublicSearchQuery(value: string) {
  return Array.from(value.trim().normalize('NFC')).slice(0, PUBLIC_SEARCH_MAX_LENGTH).join('');
}

function literalIlikePattern(value: string) {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

export function usePublicSearch(query: string) {
  const normalized = normalizePublicSearchQuery(query);

  return useQuery({
    queryKey: ['public-search', normalized.toLowerCase()],
    enabled: normalized.length >= PUBLIC_SEARCH_MIN_LENGTH,
    queryFn: async ({ signal }) => {
      const pattern = literalIlikePattern(normalized);
      const actorColumns = 'id, name, party_abbreviation, party_name, country_code';
      const proposalColumns = 'id, title, official_title, status, country_code, submitted_date';
      const [actorNames, actorParties, proposalTitles, proposalOfficialTitles] = await Promise.all([
        supabase.from('politicians').select(actorColumns).ilike('name', pattern).order('name').limit(10).abortSignal(signal),
        supabase.from('politicians').select(actorColumns).ilike('party_name', pattern).order('name').limit(10).abortSignal(signal),
        supabase.from('proposals').select(proposalColumns).ilike('title', pattern).order('submitted_date', { ascending: false }).limit(5).abortSignal(signal),
        supabase.from('proposals').select(proposalColumns).ilike('official_title', pattern).order('submitted_date', { ascending: false }).limit(5).abortSignal(signal),
      ]);

      const failure = [actorNames.error, actorParties.error, proposalTitles.error, proposalOfficialTitles.error]
        .find((error) => error !== null);
      if (failure) throw failure;

      const actors = new Map<string, PublicSearchHit>();
      for (const actor of [...(actorNames.data || []), ...(actorParties.data || [])]) {
        actors.set(actor.id, {
          type: 'actor',
          id: actor.id,
          label: actor.name,
          detail: `${actor.party_abbreviation || actor.party_name || 'Independent'} · ${actor.country_code}`,
        });
      }

      const proposals = new Map<string, PublicSearchHit & { submittedDate: string }>();
      for (const proposal of [...(proposalTitles.data || []), ...(proposalOfficialTitles.data || [])]) {
        proposals.set(proposal.id, {
          type: 'proposal',
          id: proposal.id,
          label: proposal.title,
          detail: `${proposal.country_code} · ${proposal.status.toUpperCase()}`,
          submittedDate: proposal.submitted_date,
        });
      }

      const proposalHits: PublicSearchHit[] = [...proposals.values()]
        .sort((left, right) => right.submittedDate.localeCompare(left.submittedDate) || left.label.localeCompare(right.label))
        .slice(0, 5)
        .map(({ submittedDate: _submittedDate, ...hit }) => hit);

      return [
        ...proposalHits,
        ...[...actors.values()]
          .sort((left, right) => left.label.localeCompare(right.label))
          .slice(0, 10),
      ];
    },
    staleTime: 5 * 60 * 1000,
  });
}
