import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import Actors from '@/pages/Actors';

const actors = [
  {
    id: 'actor-1',
    name: 'André Ventura',
    partyId: 'CH',
    party: 'CH',
    partyName: 'Chega',
    partyAbbreviation: 'CH',
    canton: 'Portugal',
    cityId: 'city-1',
    countryId: 'pt',
    role: 'Party Leader',
    jurisdiction: 'federal' as const,
    committees: ['Budget Oversight'],
    recentVotes: [],
    revisionId: 'rev-ventura',
    updatedAt: '2026-04-13T10:00:00Z',
    wikipediaUrl: 'https://en.wikipedia.org/wiki/Andr%C3%A9_Ventura',
  },
  {
    id: 'actor-2',
    name: 'Ana Ribeiro',
    partyId: 'PS',
    party: 'PS',
    partyName: 'Partido Socialista',
    partyAbbreviation: 'PS',
    canton: 'Portugal',
    cityId: 'city-2',
    countryId: 'pt',
    role: 'Member of Parliament',
    jurisdiction: 'federal' as const,
    committees: ['Health Committee'],
    recentVotes: [],
    revisionId: 'rev-ribeir',
    updatedAt: '2026-04-13T10:00:00Z',
  },
  {
    id: 'actor-3',
    name: 'Sven Berg',
    partyId: 'V',
    party: 'V',
    partyName: 'The Left',
    partyAbbreviation: 'V',
    canton: 'Sweden',
    cityId: 'city-3',
    countryId: 'se',
    role: 'Committee Chair',
    jurisdiction: 'federal' as const,
    committees: ['Environment Committee'],
    recentVotes: [],
    revisionId: 'rev-svenbe',
    updatedAt: '2026-04-13T10:00:00Z',
  },
];

const usePublicPoliticianDirectoryMock = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/use-politicians', () => ({
  useCountryStats: () => ({
    data: [
      { code: 'PT', name: 'Portugal', continent: 'Europe', actorCount: 2, partyCount: 2, parties: ['Chega', 'Partido Socialista'] },
      { code: 'SE', name: 'Sweden', continent: 'Europe', actorCount: 1, partyCount: 1, parties: ['The Left'] },
    ],
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/use-public-directory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-public-directory')>();
  return { ...actual, usePublicPoliticianDirectory: usePublicPoliticianDirectoryMock };
});

describe('Actors page', () => {
  it('drives bounded server-side filtering by party, committee, and country', async () => {
    usePublicPoliticianDirectoryMock.mockImplementation((input: { query: string; countryCode?: string; page: number }) => {
      const loweredQuery = input.query.toLowerCase();
      const filtered = actors.filter((actor) => (
        (!input.countryCode || actor.countryId === input.countryCode) &&
        (!loweredQuery || [
          actor.name,
          actor.party,
          actor.partyName,
          actor.role,
          actor.canton,
          ...actor.committees,
        ].some((value) => value.toLowerCase().includes(loweredQuery)))
      ));
      return {
        data: {
          actors: filtered,
          totalCount: filtered.length,
          resultWindow: 100000,
          truncated: false,
          limit: 60,
          offset: 0,
        },
        isLoading: false,
        isFetching: false,
        error: null,
      };
    });

    render(
      <MemoryRouter>
        <Actors />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText('Filter actors')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–3 of 3 tracked actors')).toBeInTheDocument();
    const actorLink = screen.getByRole('link', { name: 'View André Ventura profile' });
    const wikipediaLink = screen.getByRole('link', { name: 'Open Wikipedia source for André Ventura' });
    expect(actorLink).toHaveAttribute('href', '/actors/actor-1');
    expect(wikipediaLink).toHaveAttribute('href', 'https://en.wikipedia.org/wiki/Andr%C3%A9_Ventura');
    expect(wikipediaLink).toHaveAttribute('target', '_blank');
    expect(wikipediaLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(wikipediaLink.parentElement?.closest('a')).toBeNull();

    fireEvent.change(screen.getByLabelText('Filter actors'), {
      target: { value: 'chega' },
    });

    await waitFor(() => {
      expect(screen.getByText('Showing 1–1 of 1 tracked actors')).toBeInTheDocument();
      expect(screen.getByText('André Ventura')).toBeInTheDocument();
      expect(screen.queryByText('Ana Ribeiro')).not.toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Filter actors'), {
      target: { value: 'environment' },
    });

    await waitFor(() => {
      expect(screen.getByText('Sven Berg')).toBeInTheDocument();
      expect(screen.queryByText('André Ventura')).not.toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter actors by country' }), {
      target: { value: 'pt' },
    });
    fireEvent.change(screen.getByLabelText('Filter actors'), {
      target: { value: 'health' },
    });

    await waitFor(() => {
      expect(screen.getByText('Showing 1–1 of 1 tracked actors')).toBeInTheDocument();
      expect(screen.getByText('Ana Ribeiro')).toBeInTheDocument();
      expect(screen.queryByText('Sven Berg')).not.toBeInTheDocument();
    });

    expect(usePublicPoliticianDirectoryMock).toHaveBeenLastCalledWith({ query: 'health', countryCode: 'pt', page: 1 });
  });

  it('discloses when broad directory navigation reaches its bounded result window', () => {
    usePublicPoliticianDirectoryMock.mockReturnValue({
      data: {
        actors,
        totalCount: 100001,
        resultWindow: 100000,
        truncated: true,
        limit: 60,
        offset: 0,
      },
      isLoading: false,
      isFetching: false,
      error: null,
    });

    render(
      <MemoryRouter>
        <Actors />
      </MemoryRouter>,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Directory navigation shows the first 100,000 matches. Search or choose a country to narrow all 100,001 records.',
    );
    expect(screen.getByText('PAGE 1 OF 1667')).toBeInTheDocument();
  });

  it('clamps hostile page parameters to the declared result window', () => {
    usePublicPoliticianDirectoryMock.mockReturnValue({
      data: {
        actors,
        totalCount: 100001,
        resultWindow: 100000,
        truncated: true,
        limit: 60,
        offset: 99960,
      },
      isLoading: false,
      isFetching: false,
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/actors?page=999999999999']}>
        <Actors />
      </MemoryRouter>,
    );

    expect(usePublicPoliticianDirectoryMock).toHaveBeenLastCalledWith({
      query: '',
      countryCode: undefined,
      page: 1667,
    });
    expect(screen.getByText('PAGE 1667 OF 1667')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'NEXT →' })).toBeDisabled();
  });
});
