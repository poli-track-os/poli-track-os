import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeModeProvider } from '@/components/ThemeModeProvider';
import Timeline from '@/pages/Timeline';

const supabaseMock = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: supabaseMock,
}));

vi.mock('@/hooks/use-politicians', () => ({
  PUBLIC_POLITICAL_EVENT_COLUMNS: 'id, politician_id, event_type, title, source, source_url, event_timestamp, trust_level',
  useCountryStats: () => ({
    data: [
      {
        code: 'DE',
        name: 'Germany',
        continent: 'Europe',
        actorCount: 1,
        partyCount: 1,
        parties: ['Independent'],
      },
    ],
    isLoading: false,
  }),
}));

function createTimelineQueryBuilder() {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.order = vi.fn(() => builder);
  builder.range = vi.fn(async () => ({
    data: [
      {
        id: 'event-1',
        event_type: 'speech',
        event_timestamp: '2026-04-20T12:00:00Z',
        evidence_count: 1,
        politician_id: 'actor-1',
        source: 'parltrack',
        source_handle: null,
        source_url: 'https://example.test/source-record',
        sentiment: null,
        title: 'Spoke on budget oversight',
        description: 'Timeline test event',
        trust_level: 1,
        entities: [],
        created_at: '2026-04-20T12:00:00Z',
        valid_from: '2026-04-20T12:00:00Z',
        valid_to: null,
        metadata: null,
        extraction_model: null,
        extraction_prompt_hash: null,
        politicians: {
          id: 'actor-1',
          name: 'Ada Lovelace',
          country_code: 'DE',
          party_name: 'Independent',
        },
      },
    ],
    error: null,
    count: 1,
  }));
  builder.eq = vi.fn(() => builder);
  return builder;
}

function renderTimelineWithBase() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeModeProvider theme="light" toggleTheme={() => {}}>
        <MemoryRouter
          basename="/poli-track-os"
          initialEntries={['/poli-track-os/timeline']}
        >
          <Routes>
            <Route path="/timeline" element={<Timeline />} />
          </Routes>
        </MemoryRouter>
      </ThemeModeProvider>
    </QueryClientProvider>,
  );
}

describe('Timeline page links', () => {
  beforeEach(() => {
    supabaseMock.from.mockReturnValue(createTimelineQueryBuilder());
  });

  it('keeps actor links inside the router basename used for deployment', async () => {
    renderTimelineWithBase();

    const actorLink = await screen.findByRole('link', { name: /Ada Lovelace/ });
    expect(actorLink).toHaveAttribute('href', '/poli-track-os/actors/actor-1');
  });

  it('keeps source evidence links external', async () => {
    renderTimelineWithBase();

    await screen.findByRole('link', { name: /Ada Lovelace/ });
    const sourceLink = screen
      .getAllByRole('link')
      .find((link) => link.getAttribute('href') === 'https://example.test/source-record');
    expect(sourceLink).toHaveAttribute('href', 'https://example.test/source-record');
  });
});
