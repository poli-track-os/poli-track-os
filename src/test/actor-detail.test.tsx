import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import ActorDetail from '@/pages/ActorDetail';
import { resolvePoliticalPosition } from '@/lib/political-positioning';

const baseMockPolitician = {
  id: 'ventura',
  name: 'André Ventura',
  partyId: 'CH',
  party: 'CH',
  partyName: 'Chega',
  partyAbbreviation: 'CH',
  canton: 'Portugal',
  cityId: 'lisbon',
  countryId: 'pt',
  role: 'Party Leader',
  jurisdiction: 'federal',
  committees: [],
  recentVotes: [],
  revisionId: 'rev-ventur',
  updatedAt: '2026-04-13T10:00:00Z',
  wikipediaSummary: 'Portuguese politician and leader of Chega.',
  wikipediaUrl: 'https://en.wikipedia.org/wiki/Andr%C3%A9_Ventura',
  wikipediaData: {
    description: 'Portuguese politician',
  },
  dataSource: 'official_record',
  sourceUrl: 'https://www.parlamento.pt/example-record',
  sourceAttribution: {
    role: {
      source_label: 'Assembly of the Republic',
      source_type: 'official_record',
      source_url: 'https://www.parlamento.pt/example-record',
    },
  },
};

let mockPolitician: any = { ...baseMockPolitician };
let mockPosition = resolvePoliticalPosition({
  ideology_label: 'Centrist / Unclassified',
  data_source: 'party_family_mapping',
  economic_score: -0.8,
  social_score: 1.6,
  eu_integration_score: 2.7,
  environmental_score: 0.7,
  immigration_score: 1.5,
  key_positions: {
    eu_federalism: 'neutral',
    climate_action: 'moderate',
  },
}, 'Chega', 'CH', 'PT');
let mockCountryProposals: any[] = [];
const mockWikipediaFallback = vi.fn(() => ({
  data: null,
}));

vi.mock('@/hooks/use-politicians', () => ({
  usePolitician: () => ({
    data: mockPolitician,
    isLoading: false,
  }),
  usePoliticianEvents: () => ({ data: [] }),
  usePoliticianFinances: () => ({ data: null }),
  usePoliticianInvestments: () => ({ data: [] }),
  usePoliticianOfficeCompensation: () => ({ data: [] }),
  usePoliticianPosition: () => ({
    data: mockPosition,
  }),
  useAllPositions: () => ({ data: [] }),
}));

vi.mock('@/hooks/use-public-directory', () => ({
  usePublicPositionGroups: () => ({
    data: { items: [], memberCount: 0, sourceGroupCount: 0, truncated: false },
  }),
}));

vi.mock('@/hooks/use-proposals', () => ({
  useProposalsByCountry: () => ({
    data: mockCountryProposals,
  }),
  statusLabels: {},
  statusColors: {},
}));

vi.mock('@/hooks/use-wikipedia-page', () => ({
  useWikipediaPageSummary: () => mockWikipediaFallback(),
}));

vi.mock('@/hooks/use-country-metadata', () => ({
  useCountryMetadata: () => ({
    data: {
      countryCode: 'PT',
      countryName: 'Portugal',
      flagEmoji: '🇵🇹',
      capital: 'Lisbon',
      headOfState: 'Marcelo Rebelo de Sousa',
      headOfGovernment: 'Luís Montenegro',
      officeholders: [
        {
          office: 'Head of State',
          personName: 'Marcelo Rebelo de Sousa',
          personUrl: 'https://en.wikipedia.org/wiki/Marcelo_Rebelo_de_Sousa',
        },
      ],
      wikipediaUrl: 'https://en.wikipedia.org/wiki/Portugal',
    },
  }),
}));

// ActorLobbyPanel uses useLobbyMeetingsForPolitician which hits Supabase.
// Stub it for unit tests (separate vitest specs cover the hook).
vi.mock('@/components/ActorLobbyPanel', () => ({
  default: () => null,
}));

vi.mock('@/hooks/use-party-metadata', () => ({
  usePartyMetadata: () => ({
    data: {
      partyName: 'Chega',
      politicalPosition: 'right-wing populist',
      ideologies: ['national conservatism'],
      leaders: [
        {
          name: 'André Ventura',
          url: 'https://en.wikipedia.org/wiki/Andr%C3%A9_Ventura',
        },
      ],
      officialWebsite: 'https://partidochega.pt',
      summary: 'Chega is a Portuguese right-wing populist political party.',
      wikipediaUrl: 'https://en.wikipedia.org/wiki/Chega',
    },
  }),
}));

function renderActorDetail() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={['/actors/ventura']}
      >
        <Routes>
          <Route path="/actors/:id" element={<ActorDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ActorDetail page', () => {
  it('replaces the legacy centrist bucket with the stricter Chega estimate', async () => {
    mockPolitician = { ...baseMockPolitician };
    mockCountryProposals = [];
    mockPosition = resolvePoliticalPosition({
      ideology_label: 'Centrist / Unclassified',
      data_source: 'party_family_mapping',
      economic_score: -0.8,
      social_score: 1.6,
      eu_integration_score: 2.7,
      environmental_score: 0.7,
      immigration_score: 1.5,
      key_positions: {
        eu_federalism: 'neutral',
        climate_action: 'moderate',
      },
    }, 'Chega', 'CH', 'PT');
    mockWikipediaFallback.mockReturnValue({ data: null });

    renderActorDetail();

    expect(await screen.findByRole('heading', { name: 'André Ventura' })).toBeInTheDocument();
    expect(screen.getByText('Right-wing populist')).toBeInTheDocument();
    expect(screen.getByText('restrictive')).toBeInTheDocument();
    expect(screen.getByText('eurosceptic')).toBeInTheDocument();
    expect(screen.getByText('Estimated from party affiliation and party-family mapping. This is not a person-specific voting model.')).toBeInTheDocument();
    expect(screen.queryByText('Centrist / Unclassified')).not.toBeInTheDocument();
    expect(screen.queryByText(/^neutral$/i)).not.toBeInTheDocument();
  });

  it('does not make a live Wikipedia fallback part of the actor profile', async () => {
    mockPolitician = {
      ...baseMockPolitician,
      photoUrl: undefined,
      wikipediaSummary: undefined,
      wikipediaData: undefined,
    };
    mockCountryProposals = [];
    mockPosition = resolvePoliticalPosition({
      ideology_label: 'Centrist / Unclassified',
      data_source: 'party_family_mapping',
      economic_score: -0.8,
      social_score: 1.6,
      eu_integration_score: 2.7,
      environmental_score: 0.7,
      immigration_score: 1.5,
      key_positions: {
        eu_federalism: 'neutral',
        climate_action: 'moderate',
      },
    }, 'Chega', 'CH', 'PT');
    mockWikipediaFallback.mockReturnValue({
      data: {
        canonicalUrl: 'https://en.wikipedia.org/wiki/Andr%C3%A9_Ventura',
        description: 'Portuguese politician and lawyer',
        extract: 'Live Wikipedia fallback biography.',
        imageUrl: 'https://upload.wikimedia.org/fallback.jpg',
      },
    });

    renderActorDetail();

    expect(await screen.findByRole('heading', { name: 'André Ventura' })).toBeInTheDocument();
    expect(screen.queryByText('Live Wikipedia fallback biography.')).not.toBeInTheDocument();
    expect(screen.queryByText('Portuguese politician and lawyer')).not.toBeInTheDocument();
    expect(screen.queryByAltText('André Ventura')).not.toBeInTheDocument();
    expect(mockWikipediaFallback).not.toHaveBeenCalled();
  });

  it('renders dossier context for sparse actors even without events or finances', async () => {
    mockPolitician = {
      ...baseMockPolitician,
      committees: [],
      wikipediaSummary: 'Stored biography',
    };
    mockCountryProposals = [];
    mockPosition = {
      ideology_label: 'Unclassified',
      data_source: 'unclassified_party_profile',
      key_positions: {},
    };
    mockWikipediaFallback.mockReturnValue({ data: null });

    renderActorDetail();

    const dossier = await screen.findByRole('region', { name: 'PROFILE DOSSIER' });
    const dossierSections = screen.getByTestId('profile-dossier-sections');
    expect(dossierSections).toHaveClass('space-y-4');
    expect(dossierSections).not.toHaveClass('grid');
    expect(dossier).toContainElement(screen.getByRole('region', { name: 'OFFICE RECORD' }));
    expect(dossier).toContainElement(screen.getByRole('region', { name: 'COUNTRY CONTEXT' }));
    expect(dossier).toContainElement(screen.getByRole('region', { name: 'PARTY CONTEXT' }));
    expect(screen.getByText('RECORD SOURCES')).toBeInTheDocument();
    expect(screen.getByText('COVERAGE SNAPSHOT')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Inferred associations are excluded until independently reviewed and published with evidence.');
    expect(screen.getByText('Lisbon')).toBeInTheDocument();
    expect(screen.getByText('Chega is a Portuguese right-wing populist political party.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Head of state Marcelo Rebelo de Sousa' })).toHaveAttribute(
      'href',
      '/actors?country=pt&q=Marcelo+Rebelo+de+Sousa',
    );
    expect(screen.getByRole('link', { name: 'Open source for Marcelo Rebelo de Sousa' })).toHaveAttribute(
      'href',
      'https://en.wikipedia.org/wiki/Marcelo_Rebelo_de_Sousa',
    );
    expect(screen.getByRole('link', { name: 'Party website →' })).toBeInTheDocument();
    expect(screen.getByText(/party-family mapping does not classify it/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Assembly of the Republic/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Open source record' })).toBeInTheDocument();
  });

  it('keeps long related legislation titles wrapped inside the page layout', async () => {
    mockPolitician = {
      ...baseMockPolitician,
      wikipediaSummary: 'Stored biography',
    };
    mockCountryProposals = [
      {
        id: 'proposal-1',
        country_code: 'IT',
        title: 'Dichiarazione di monumento nazionale di Piazza Caduti di Marcinelle e Cappella delle Vittime di Marcinelle a Manoppello con ulteriori disposizioni urgenti in materia di sicurezza pubblica e amministrazione straordinaria',
        status: 'consultation',
        policy_area: 'public_administration',
      },
    ];
    mockPosition = {
      ideology_label: 'Unclassified',
      data_source: 'unclassified_party_profile',
      key_positions: {},
    };
    mockWikipediaFallback.mockReturnValue({ data: null });

    renderActorDetail();

    const title = await screen.findByText(/Dichiarazione di monumento nazionale di Piazza Caduti di Marcinelle/i);
    expect(title).toHaveClass('block', 'break-words', 'leading-snug');
    expect(title.closest('a')).toHaveClass('min-w-0', 'items-start');
  });
});
