import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePublicNewsOutletSync, useNewsOutletSync } from '@/hooks/use-news-outlet-sync';

const { rpcMock, abortSignalMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  abortSignalMock: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: rpcMock },
}));

function Probe() {
  const { data, isLoading, error } = useNewsOutletSync();
  if (isLoading) return <div>loading</div>;
  if (error) return <div>error</div>;
  return <div>{`${data?.items[0]?.outletId}:${data?.items[0]?.articleCount}:${data?.total}`}</div>;
}

describe('public news outlet sync contract', () => {
  beforeEach(() => {
    rpcMock.mockReset();
    abortSignalMock.mockReset();
  });

  it('maps the bounded public fields and rejects private or contradictory shapes', () => {
    expect(parsePublicNewsOutletSync({
      items: [{
        outlet_id: 'example-outlet',
        last_fetched_at: '2026-08-05T10:00:00+00:00',
        article_count: 3,
      }],
      total: 1,
      truncated: false,
    })).toEqual({
      items: [{
        outletId: 'example-outlet',
        lastFetchedAt: '2026-08-05T10:00:00+00:00',
        articleCount: 3,
      }],
      total: 1,
      truncated: false,
    });

    expect(() => parsePublicNewsOutletSync({
      items: [{
        outlet_id: 'example-outlet',
        last_fetched_at: '2026-08-05T10:00:00+00:00',
        article_count: 3,
        body_text: 'must not cross the public boundary',
      }],
      total: 1,
      truncated: false,
    })).toThrow('Invalid public news outlet sync item');

    expect(() => parsePublicNewsOutletSync({
      items: [],
      total: 501,
      truncated: false,
    })).toThrow('Invalid public news outlet sync truncation state');
  });

  it('rejects duplicates, invalid timestamps, and responses above the server cap', () => {
    const item = {
      outlet_id: 'duplicate',
      last_fetched_at: '2026-08-05T10:00:00Z',
      article_count: 1,
    };
    expect(() => parsePublicNewsOutletSync({
      items: [item, item],
      total: 2,
      truncated: false,
    })).toThrow('Duplicate public news outlet identifier');

    expect(() => parsePublicNewsOutletSync({
      items: [{ ...item, last_fetched_at: 'not-a-timestamp' }],
      total: 1,
      truncated: false,
    })).toThrow('Invalid public news outlet timestamp');

    expect(() => parsePublicNewsOutletSync({
      items: [{ ...item, last_fetched_at: 'August 5, 2026 10:00:00 UTC' }],
      total: 1,
      truncated: false,
    })).toThrow('Invalid public news outlet timestamp');

    expect(() => parsePublicNewsOutletSync({
      items: Array.from({ length: 501 }, (_, index) => ({ ...item, outlet_id: `outlet-${index}` })),
      total: 501,
      truncated: true,
    })).toThrow('Invalid public news outlet sync item bound');
  });

  it('calls the narrow RPC with React Query cancellation', async () => {
    rpcMock.mockReturnValue({ abortSignal: abortSignalMock });
    abortSignalMock.mockResolvedValue({
      data: {
        items: [{
          outlet_id: 'example-outlet',
          last_fetched_at: '2026-08-05T10:00:00Z',
          article_count: 3,
        }],
        total: 1,
        truncated: false,
      },
      error: null,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('example-outlet:3:1')).toBeInTheDocument());
    expect(rpcMock).toHaveBeenCalledWith('get_public_news_outlet_sync');
    expect(abortSignalMock).toHaveBeenCalledWith(expect.any(AbortSignal));
  });
});
