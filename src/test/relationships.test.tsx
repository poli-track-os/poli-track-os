import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import Relationships from '@/pages/Relationships';

vi.mock('@/components/SiteHeader', () => ({ default: () => <div>Header</div> }));
vi.mock('@/components/SiteFooter', () => ({ default: () => <div>Footer</div> }));

vi.mock('@/hooks/use-politicians', () => ({
  useCountryStats: () => ({
    data: [
      { code: 'DE', name: 'Germany', continent: 'Europe', actorCount: 5, partyCount: 2, parties: ['Example Alliance', 'Local Party'] },
      { code: 'FR', name: 'France', continent: 'Europe', actorCount: 2, partyCount: 1, parties: ['Example Alliance'] },
    ],
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/use-public-directory', () => ({
  usePublicPositionGroups: () => ({
    data: {
      items: [{
        family: 'Social Democrat',
        memberCount: 3,
        averageEconomic: -4,
        averageSocial: -2,
        countries: ['DE', 'FR'],
        parties: ['Example Alliance'],
        members: [
          { id: 'actor-1', name: 'Ada Example', party: 'Example Alliance', country: 'DE', economic: -4, social: -2 },
        ],
      }],
      memberCount: 3,
      sourceGroupCount: 1,
      truncated: false,
    },
    isLoading: false,
    error: null,
  }),
  usePublicPartyGroups: () => ({
    data: {
      items: [
        {
          countryCode: 'DE',
          countryName: 'Germany',
          continent: 'Europe',
          partyLabel: 'Example Alliance',
          memberCount: 4,
          members: [
            { id: 'actor-1', name: 'Ada Example', role: 'Member', partyAbbreviation: 'EA' },
            { id: 'actor-2', name: 'Clara Example', role: 'Minister', partyAbbreviation: 'EA' },
          ],
        },
        {
          countryCode: 'FR',
          countryName: 'France',
          continent: 'Europe',
          partyLabel: 'Example Alliance',
          memberCount: 2,
          members: [
            { id: 'actor-3', name: 'Bruno Example', role: 'Member', partyAbbreviation: 'EA' },
          ],
        },
      ],
      totalCount: 2,
      truncated: false,
    },
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/use-influence', () => ({
  formatInfluenceAmount: () => '€0',
  useInfluenceRelationshipSummary: () => ({
    data: {
      contacts: [],
      money: [],
      officers: [],
      reviewNotice: 'Beneficial-ownership conclusions are excluded until independently reviewed and published.',
    },
    isLoading: false,
  }),
}));

describe('Relationships bounded projections', () => {
  it('renders bounded ideology aggregates, conservative affiliation wording, and sampled tree members', () => {
    render(
      <MemoryRouter>
        <Relationships />
      </MemoryRouter>,
    );

    expect(screen.getByText(/3 politicians mapped/)).toBeInTheDocument();
    expect(screen.getByText('SOCIAL DEMOCRAT')).toBeInTheDocument();
    expect(screen.getByText('Avg economic:').parentElement).toHaveTextContent('-4.0');

    fireEvent.click(screen.getByRole('button', { name: 'CONNECTIONS' }));
    expect(screen.getByText(/Matching labels do not by themselves prove organizational coordination/)).toBeInTheDocument();
    expect(screen.getByText('Example Alliance')).toBeInTheDocument();
    expect(screen.getByText('6 members')).toBeInTheDocument();
    expect(screen.getByText('2 countries')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'TREE' }));
    expect(screen.getByText(/sampled politician/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ada Example' })).toHaveAttribute('href', '/actors/actor-1');
    expect(screen.getByText(/\+2 more/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'INFLUENCE' }));
    expect(screen.getByRole('note')).toHaveTextContent('Beneficial-ownership conclusions are excluded until independently reviewed and published.');
    expect(screen.queryByRole('button', { name: /OWNERSHIP/ })).not.toBeInTheDocument();
  });
});
