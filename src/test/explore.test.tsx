import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import Explore from '@/pages/Explore';

vi.mock('@/components/SiteHeader', () => ({ default: () => <div>Header</div> }));
vi.mock('@/components/SiteFooter', () => ({ default: () => <div>Footer</div> }));

vi.mock('@/hooks/use-politicians', () => ({
  useCountryStats: () => ({
    data: [
      { code: 'DE', name: 'Germany', continent: 'Europe', actorCount: 2, partyCount: 1, parties: ['Party A'] },
      { code: 'FR', name: 'France', continent: 'Europe', actorCount: 1, partyCount: 1, parties: ['Party B'] },
    ],
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/use-public-directory', () => ({
  usePublicCountryActorSamples: () => ({
    data: {
      actorsByCountry: {
        DE: [{ id: 'actor-1', name: 'Ada Example', party: 'PA', role: 'Member' }],
        FR: [{ id: 'actor-2', name: 'Bruno Example', party: 'PB', role: 'Minister' }],
      },
      countryCount: 2,
      truncated: false,
    },
    isLoading: false,
    error: null,
  }),
}));

describe('Explore page bounded country samples', () => {
  it('renders aggregate totals and only the supplied actor samples', () => {
    render(
      <MemoryRouter>
        <Explore />
      </MemoryRouter>,
    );

    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('Ada Example')).toBeInTheDocument();
    expect(screen.getByText('Bruno Example')).toBeInTheDocument();
    expect(screen.getByText('+1 more →')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /DE · Germany/ })).toHaveAttribute('href', '/country/de');
  });
});
