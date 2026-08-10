import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import Explore from '@/pages/Explore';
import Relationships from '@/pages/Relationships';

vi.mock('@/components/SiteHeader', () => ({ default: () => <div>Header</div> }));
vi.mock('@/components/SiteFooter', () => ({ default: () => <div>Footer</div> }));
vi.mock('@/hooks/use-politicians', () => ({
  useCountryStats: () => ({ data: [], isLoading: false, error: null }),
}));
vi.mock('@/hooks/use-public-directory', () => ({
  usePublicCountryActorSamples: () => ({
    data: { actorsByCountry: {}, countryCount: 0, truncated: false },
    isLoading: false,
    error: null,
  }),
  usePublicPositionGroups: () => ({
    data: { items: [], memberCount: 0, sourceGroupCount: 0, truncated: false },
    isLoading: false,
    error: null,
  }),
  usePublicPartyGroups: () => ({
    data: { items: [], totalCount: 0, truncated: false },
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/hooks/use-influence', () => ({
  formatInfluenceAmount: () => '€0',
  useInfluenceRelationshipSummary: () => ({ data: { contacts: [], money: [], officers: [], reviewNotice: 'Review-gated.' }, isLoading: false }),
}));

describe('bounded public directory empty nodes', () => {
  it('renders an explicit Explore empty state', () => {
    render(<MemoryRouter><Explore /></MemoryRouter>);
    expect(screen.getByText('No country coverage is available from this node.')).toBeInTheDocument();
  });

  it('renders explicit empty states for every relationship projection', () => {
    render(<MemoryRouter><Relationships /></MemoryRouter>);
    expect(screen.getByText('No political-position groups are available from this node.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'CONNECTIONS' }));
    expect(screen.getByText('No shared recorded affiliations are available from this node.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'TREE' }));
    expect(screen.getByText('No affiliation tree is available from this node.')).toBeInTheDocument();
  });
});
