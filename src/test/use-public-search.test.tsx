import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePublicSearch } from '@/hooks/use-public-search';

const { fromMock, selectMock, ilikeMock, orderMock, limitMock, abortSignalMock } = vi.hoisted(() => {
  const abortSignalMock = vi.fn();
  const builder = {
    ilike: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    abortSignal: abortSignalMock,
  };
  builder.ilike.mockImplementation(() => builder);
  builder.order.mockImplementation(() => builder);
  builder.limit.mockImplementation(() => builder);
  const selectMock = vi.fn((_columns: string) => builder);
  const fromMock = vi.fn((_table: string) => ({ select: selectMock }));
  return {
    fromMock,
    selectMock,
    ilikeMock: builder.ilike,
    orderMock: builder.order,
    limitMock: builder.limit,
    abortSignalMock,
  };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: fromMock },
}));

function Probe({ query }: { query: string }) {
  const { data = [], isLoading, error } = usePublicSearch(query);
  if (isLoading) return <div>loading</div>;
  if (error) return <div>error</div>;
  return <div>{data.map((hit) => `${hit.type}:${hit.label}`).join('|') || 'empty'}</div>;
}

function renderProbe(query: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Probe query={query} />
    </QueryClientProvider>,
  );
}

describe('bounded public search', () => {
  beforeEach(() => {
    for (const mock of [fromMock, selectMock, ilikeMock, orderMock, limitMock]) mock.mockClear();
    abortSignalMock.mockReset();
  });

  it('does not contact the database before three non-space characters', () => {
    renderProbe(' xy ');
    expect(screen.getByText('empty')).toBeInTheDocument();
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('queries each searchable field with strict limits and de-duplicates results', async () => {
    abortSignalMock
      .mockResolvedValueOnce({
        data: [{ id: 'actor-1', name: 'Alice Example', party_abbreviation: 'AL', party_name: 'Alliance', country_code: 'DE' }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ id: 'actor-1', name: 'Alice Example', party_abbreviation: 'AL', party_name: 'Alliance', country_code: 'DE' }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ id: 'proposal-1', title: 'Alice Act', official_title: null, status: 'adopted', country_code: 'EU', submitted_date: '2026-01-02' }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ id: 'proposal-1', title: 'Alice Act', official_title: 'Official Alice Act', status: 'adopted', country_code: 'EU', submitted_date: '2026-01-02' }],
        error: null,
      });

    renderProbe('Alice');

    await waitFor(() => expect(screen.getByText('proposal:Alice Act|actor:Alice Example')).toBeInTheDocument());
    expect(fromMock.mock.calls.map(([table]) => table)).toEqual(['politicians', 'politicians', 'proposals', 'proposals']);
    expect(ilikeMock.mock.calls).toEqual([
      ['name', '%Alice%'],
      ['party_name', '%Alice%'],
      ['title', '%Alice%'],
      ['official_title', '%Alice%'],
    ]);
    expect(limitMock.mock.calls).toEqual([[10], [10], [5], [5]]);
    expect(abortSignalMock).toHaveBeenCalledTimes(4);
  });

  it('escapes LIKE wildcard characters as literal search text', async () => {
    for (let index = 0; index < 4; index += 1) {
      abortSignalMock.mockResolvedValueOnce({ data: [], error: null });
    }

    renderProbe('A%_');
    await waitFor(() => expect(screen.getByText('empty')).toBeInTheDocument());
    expect(ilikeMock.mock.calls.map(([, pattern]) => pattern)).toEqual([
      '%A\\%\\_%', '%A\\%\\_%', '%A\\%\\_%', '%A\\%\\_%',
    ]);
  });

  it('normalizes Unicode and bounds pasted queries before building filters', async () => {
    for (let index = 0; index < 4; index += 1) {
      abortSignalMock.mockResolvedValueOnce({ data: [], error: null });
    }
    const oversized = `  A\u030A${'x'.repeat(200)}  `;

    renderProbe(oversized);
    await waitFor(() => expect(screen.getByText('empty')).toBeInTheDocument());

    const pattern = ilikeMock.mock.calls[0][1] as string;
    expect(Array.from(pattern.slice(1, -1))).toHaveLength(120);
    expect(pattern.startsWith('%Å')).toBe(true);
  });

  it('cancels every in-flight field query when the observed search changes', async () => {
    abortSignalMock.mockImplementation(() => new Promise(() => undefined));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <Probe query="Alice" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(abortSignalMock).toHaveBeenCalledTimes(4));
    const aliceSignals = abortSignalMock.mock.calls.map(([signal]) => signal as AbortSignal);

    view.rerender(
      <QueryClientProvider client={client}>
        <Probe query="Bob" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(aliceSignals.every((signal) => signal.aborted)).toBe(true));
  });

  it('fails the combined result when any bounded field query fails', async () => {
    abortSignalMock
      .mockResolvedValueOnce({ data: null, error: { message: 'query failed' } })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    renderProbe('Alice');
    await waitFor(() => expect(screen.getByText('error')).toBeInTheDocument());
  });
});
