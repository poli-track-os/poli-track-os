import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  parsePublicCountryActorSamples,
  parsePublicDirectoryResponse,
  parsePublicPartyGroups,
  parsePublicPositionGroups,
  usePublicPoliticianDirectory,
} from '@/hooks/use-public-directory';

const { rpcMock, abortSignalMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  abortSignalMock: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: rpcMock,
  },
}));

function actorProjection(overrides: Record<string, unknown> = {}) {
  return {
    id: 'actor-1',
    name: 'Alice Example',
    party_name: 'Example Party',
    party_abbreviation: 'EP',
    country_code: 'DE',
    country_name: 'Germany',
    role: 'Member',
    jurisdiction: 'federal',
    committees: ['Budget'],
    photo_url: null,
    twitter_handle: null,
    wikipedia_url: null,
    updated_at: '2026-08-05T00:00:00Z',
    ...overrides,
  };
}

function DirectoryProbe() {
  const { data, isLoading } = usePublicPoliticianDirectory({
    query: 'Alice',
    countryCode: 'de',
    page: 2,
  });
  if (isLoading) return <div>loading</div>;
  return <div>{`${data?.actors[0]?.name}:${data?.totalCount}:${data?.offset}`}</div>;
}

function DynamicDirectoryProbe({ query }: { query: string }) {
  const { data } = usePublicPoliticianDirectory({ query, page: 1 });
  return <div>{data?.actors[0]?.name ?? 'loading'}</div>;
}

describe('public directory response contracts', () => {
  it('maps a bounded directory page and rejects a response that exceeds its declared limit', () => {
    const parsed = parsePublicDirectoryResponse({
      items: [actorProjection()],
      total_count: 61,
      result_window: 100000,
      truncated: false,
      limit: 60,
      offset: 60,
    });
    expect(parsed).toMatchObject({ totalCount: 61, limit: 60, offset: 60 });
    expect(parsed.actors[0]).toMatchObject({ name: 'Alice Example', countryId: 'de', party: 'EP' });

    expect(() => parsePublicDirectoryResponse({
      items: [actorProjection(), actorProjection({ id: 'actor-2' })],
      total_count: 2,
      result_window: 100000,
      truncated: false,
      limit: 1,
      offset: 0,
    })).toThrow('server bounds do not match the public contract');
  });

  it('makes result-window truncation explicit and rejects contradictory window metadata', () => {
    const parsed = parsePublicDirectoryResponse({
      items: Array.from({ length: 40 }, (_, index) => actorProjection({ id: `actor-${index}` })),
      total_count: 100001,
      result_window: 100000,
      truncated: true,
      limit: 60,
      offset: 99960,
    });
    expect(parsed).toMatchObject({ totalCount: 100001, resultWindow: 100000, truncated: true });
    expect(parsed.actors).toHaveLength(40);

    expect(() => parsePublicDirectoryResponse({
      items: [],
      total_count: 100001,
      result_window: 100000,
      truncated: false,
      limit: 60,
      offset: 99960,
    })).toThrow('page and result-window metadata are inconsistent');
  });

  it('groups country samples and rejects more than three actors for one country', () => {
    const parsed = parsePublicCountryActorSamples({
      items: [actorProjection(), actorProjection({ id: 'actor-2', name: 'Bob Example' })],
      country_count: 1,
      truncated: false,
      per_country_limit: 3,
    });
    expect(parsed.actorsByCountry.DE.map((actor) => actor.name)).toEqual(['Alice Example', 'Bob Example']);

    expect(() => parsePublicCountryActorSamples({
      items: Array.from({ length: 4 }, (_, index) => actorProjection({ id: `actor-${index}` })),
      country_count: 1,
      truncated: false,
      per_country_limit: 3,
    })).toThrow('country DE exceeds its sample limit');
  });

  it('validates party member samples and their aggregate counts', () => {
    const parsed = parsePublicPartyGroups({
      items: [{
        country_code: 'DE',
        country_name: 'Germany',
        continent: 'Europe',
        party_label: 'Example Party',
        member_count: 9,
        members: [{ id: 'actor-1', name: 'Alice Example', role: 'Member', party_abbreviation: 'EP' }],
      }],
      total_count: 1,
      truncated: false,
      group_limit: 500,
      member_limit: 5,
    });
    expect(parsed.items[0]).toMatchObject({ partyLabel: 'Example Party', memberCount: 9 });
    expect(parsed.items[0].members[0].name).toBe('Alice Example');

    expect(() => parsePublicPartyGroups({
      items: [],
      total_count: '1',
      truncated: false,
      group_limit: 500,
      member_limit: 5,
    })).toThrow('expected a non-negative safe integer');
  });

  it('merges raw ideology labels with score-count-weighted averages', () => {
    const parsed = parsePublicPositionGroups({
      items: [
        {
          ideology_label: 'Social-democratic',
          member_count: 2,
          average_economic: -5,
          average_social: -3,
          economic_count: 2,
          social_count: 2,
          countries: ['DE'],
          parties: ['Party A'],
          members: [{ id: 'actor-1', name: 'Alice', party: 'Party A', country: 'DE', economic: -5, social: -3 }],
        },
        {
          ideology_label: 'Social Democrat',
          member_count: 1,
          average_economic: null,
          average_social: 3,
          economic_count: 0,
          social_count: 1,
          countries: ['FR'],
          parties: ['Party B'],
          members: [{ id: 'actor-2', name: 'Bob', party: 'Party B', country: 'FR', economic: null, social: 3 }],
        },
      ],
      total_count: 2,
      truncated: false,
      group_limit: 200,
      member_limit: 12,
    });

    expect(parsed.memberCount).toBe(3);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({
      family: 'Social Democrat',
      memberCount: 3,
      averageEconomic: -5,
      averageSocial: -1,
      countries: ['DE', 'FR'],
      parties: ['Party A', 'Party B'],
    });
  });

  it('calls the RPC with a stable bounded page and an abort signal', async () => {
    rpcMock.mockReturnValue({ abortSignal: abortSignalMock });
    abortSignalMock.mockResolvedValue({
      data: {
        items: [actorProjection()],
        total_count: 61,
        result_window: 100000,
        truncated: false,
        limit: 60,
        offset: 60,
      },
      error: null,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <DirectoryProbe />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('Alice Example:61:60')).toBeInTheDocument());
    expect(rpcMock).toHaveBeenCalledWith('get_public_politician_directory', {
      p_query: 'Alice',
      p_limit: 60,
      p_offset: 60,
      p_country_code: 'DE',
    });
    expect(abortSignalMock).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it('aborts an obsolete directory request when the user replaces the search', async () => {
    const observedSignals: AbortSignal[] = [];
    rpcMock.mockImplementation((_name: string, args: { p_query: string }) => ({
      abortSignal: (signal: AbortSignal) => {
        observedSignals.push(signal);
        if (args.p_query === 'Bravo') {
          return Promise.resolve({
            data: {
              items: [actorProjection({ name: 'Bravo Example' })],
              total_count: 1,
              result_window: 100000,
              truncated: false,
              limit: 60,
              offset: 0,
            },
            error: null,
          });
        }
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
      },
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={client}>
        <DynamicDirectoryProbe query="Alpha" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(observedSignals).toHaveLength(1));

    view.rerender(
      <QueryClientProvider client={client}>
        <DynamicDirectoryProbe query="Bravo" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('Bravo Example')).toBeInTheDocument());
    expect(observedSignals).toHaveLength(2);
    expect(observedSignals[0].aborted).toBe(true);
    expect(observedSignals[1].aborted).toBe(false);
  });
});
