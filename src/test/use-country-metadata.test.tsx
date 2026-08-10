import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCountryMetadata } from '@/hooks/use-country-metadata';

const {
  maybeSingleMock,
  eqMock,
  selectMock,
  fromMock,
} = vi.hoisted(() => {
  const maybeSingleMock = vi.fn();
  const eqMock = vi.fn(() => ({ maybeSingle: maybeSingleMock }));
  const selectMock = vi.fn(() => ({ eq: eqMock }));
  const fromMock = vi.fn(() => ({ select: selectMock }));
  return {
    maybeSingleMock,
    eqMock,
    selectMock,
    fromMock,
  };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: fromMock,
  },
}));

vi.mock('@/lib/country-metadata-live', () => ({
  countryCodeToFlagEmoji: (countryCode: string) => countryCode.toUpperCase(),
}));

function Probe() {
  const { data, isLoading, isError } = useCountryMetadata('de', 'Germany');

  if (isLoading) {
    return <div>loading</div>;
  }

  return <div>{isError ? 'error' : [
    data?.dataSource,
    data?.countryName,
    data?.capital,
    data?.headOfState,
    data?.officeholders?.length,
  ].join(':')}</div>;
}

describe('useCountryMetadata', () => {
  beforeEach(() => {
    maybeSingleMock.mockReset();
    eqMock.mockClear();
    selectMock.mockClear();
    fromMock.mockClear();
  });

  it('surfaces a node-cache error without contacting a third-party source', async () => {
    maybeSingleMock.mockResolvedValue({
      data: null,
      error: { message: 'relation "country_metadata" does not exist' },
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('error')).toBeInTheDocument();
    });

    expect(fromMock).toHaveBeenCalledWith('country_metadata');
  });

  it('returns an explicit uncached state when the node has no metadata row', async () => {
    maybeSingleMock.mockResolvedValue({ data: null, error: null });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('unavailable:Germany:::')).toBeInTheDocument();
    });
  });

  it('anchors canonical leader names to source locators and withholds non-canonical positions', async () => {
    maybeSingleMock.mockResolvedValue({
      data: {
        country_code: 'DE',
        country_name: 'Germany',
        entity_id: null,
        wikipedia_title: 'Germany',
        wikipedia_url: 'https://en.wikipedia.org/wiki/Germany',
        description: null,
        summary: null,
        capital: 'Berlin',
        head_of_state: 'Donalds Tramps',
        head_of_government: null,
        population: null,
        area_km2: null,
        coordinates: null,
        flag_emoji: 'DE',
        flag_image_url: null,
        locator_map_url: null,
        officeholders: [
          {
            office: 'Head of State',
            personName: 'Donalds Tramps',
            personUrl: 'https://en.wikipedia.org/wiki/Donald_Trump',
          },
          {
            office: 'Assistant Secretary',
            personName: 'Example Person',
            personUrl: 'https://en.wikipedia.org/wiki/Example_Person',
          },
        ],
        source_updated_at: '2026-06-22T09:12:03.192Z',
        created_at: '2026-06-22T09:12:03.192Z',
        updated_at: '2026-06-22T09:12:03.192Z',
      },
      error: null,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('supabase:Germany:Berlin:Donald Trump:1')).toBeInTheDocument();
    });
  });
});
