import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mapPoliticianToActor, useCountryStats, useRecentPoliticians } from '@/hooks/use-politicians';

const {
  fromMock,
  selectMock,
  orderMock,
  limitMock,
  rpcMock,
} = vi.hoisted(() => {
  const limitMock = vi.fn();
  const builder = { order: vi.fn(), limit: limitMock };
  builder.order.mockImplementation(() => builder);
  const selectMock = vi.fn(() => builder);
  const fromMock = vi.fn(() => ({ select: selectMock }));
  const rpcMock = vi.fn();

  return {
    fromMock,
    selectMock,
    orderMock: builder.order,
    limitMock,
    rpcMock,
  };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: fromMock,
    rpc: rpcMock,
  },
}));

function makePoliticianRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'actor-default',
    biography: null,
    birth_year: null,
    committees: null,
    continent: 'Europe',
    country_code: 'DE',
    country_name: 'Germany',
    created_at: '2026-04-22T00:00:00.000Z',
    data_source: 'wikipedia',
    enriched_at: null,
    entity_id: null,
    external_id: null,
    in_office_since: null,
    jurisdiction: 'federal',
    name: 'Actor Default',
    party_abbreviation: null,
    party_name: null,
    photo_url: null,
    role: 'Politician',
    source_attribution: {},
    source_url: null,
    twitter_handle: null,
    updated_at: '2026-04-22T00:00:00.000Z',
    wikipedia_data: null,
    wikipedia_image_url: null,
    wikipedia_summary: null,
    wikipedia_url: null,
    ...overrides,
  };
}

function CountryStatsProbe() {
  const { data = [], isLoading } = useCountryStats();
  if (isLoading) return <div>loading</div>;
  const italy = data.find((country) => country.code === 'IT');
  return <div>{italy
    ? `${italy.code}:${italy.actorCount}:${italy.partyCount}:${italy.globalPartyCount}:${italy.parties.length}:${italy.partiesTruncated}`
    : 'missing-it'}</div>;
}

function RecentPoliticiansProbe() {
  const { data = [], isLoading } = useRecentPoliticians();
  if (isLoading) return <div>loading</div>;
  return <div>{data.map((actor) => actor.name).join(',')}</div>;
}

function renderWithQueryClient(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      {ui}
    </QueryClientProvider>,
  );
}

describe('bounded politician hooks', () => {
  beforeEach(() => {
    fromMock.mockClear();
    selectMock.mockClear();
    orderMock.mockClear();
    limitMock.mockReset();
    rpcMock.mockReset();
  });

  it('maps bounded server-side country aggregates without loading politician pages', async () => {
    rpcMock.mockResolvedValue({
      data: [{
        code: 'IT',
        name: 'Italy',
        continent: 'Europe',
        actor_count: 1,
        party_count: 51,
        global_party_count: 73,
        parties: Array.from({ length: 50 }, (_, index) => `Party ${index + 1}`),
        parties_truncated: true,
      }],
      error: null,
    });

    renderWithQueryClient(<CountryStatsProbe />);

    await waitFor(() => {
      expect(screen.getByText('IT:1:51:73:50:true')).toBeInTheDocument();
    });

    expect(rpcMock).toHaveBeenCalledWith('get_public_country_stats');
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('loads exactly twelve recently updated politicians through a bounded query', async () => {
    limitMock.mockResolvedValue({
      data: [makePoliticianRow({ id: 'actor-recent', name: 'Recent Actor' })],
      error: null,
    });

    renderWithQueryClient(<RecentPoliticiansProbe />);

    await waitFor(() => expect(screen.getByText('Recent Actor')).toBeInTheDocument());
    expect(selectMock).toHaveBeenCalledWith('*');
    expect(orderMock).toHaveBeenNthCalledWith(1, 'updated_at', { ascending: false });
    expect(orderMock).toHaveBeenNthCalledWith(2, 'id', { ascending: true });
    expect(limitMock).toHaveBeenCalledWith(12);
  });

  it('blocks remote actor images by default and permits them only after explicit opt-in', () => {
    window.POLI_TRACK_RUNTIME_CONFIG = {};
    expect(mapPoliticianToActor(makePoliticianRow({ photo_url: 'https://commons.wikimedia.org/example.jpg' }) as never).photoUrl)
      .toBeUndefined();

    window.POLI_TRACK_RUNTIME_CONFIG = { allowRemoteMedia: true };
    expect(mapPoliticianToActor(makePoliticianRow({ photo_url: 'http://commons.wikimedia.org/example.jpg' }) as never).photoUrl)
      .toBe('https://commons.wikimedia.org/example.jpg');
    expect(mapPoliticianToActor(makePoliticianRow({ photo_url: 'data:image/svg+xml,unsafe' }) as never).photoUrl)
      .toBeUndefined();
    window.POLI_TRACK_RUNTIME_CONFIG = {};
  });
});
