import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

const MAX_PUBLIC_NEWS_OUTLETS = 500;
const RFC3339_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export interface PublicNewsOutletSyncItem {
  outletId: string;
  lastFetchedAt: string;
  articleCount: number;
}

export interface PublicNewsOutletSyncPayload {
  items: PublicNewsOutletSyncItem[];
  total: number;
  truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function parsePublicNewsOutletSync(value: unknown): PublicNewsOutletSyncPayload {
  if (!isRecord(value) || !hasExactKeys(value, ['items', 'total', 'truncated'])) {
    throw new Error('Invalid public news outlet sync response');
  }
  if (!Array.isArray(value.items) || value.items.length > MAX_PUBLIC_NEWS_OUTLETS) {
    throw new Error('Invalid public news outlet sync item bound');
  }
  if (!Number.isSafeInteger(value.total) || Number(value.total) < value.items.length) {
    throw new Error('Invalid public news outlet sync total');
  }
  if (typeof value.truncated !== 'boolean' || value.truncated !== (Number(value.total) > MAX_PUBLIC_NEWS_OUTLETS)) {
    throw new Error('Invalid public news outlet sync truncation state');
  }

  const seen = new Set<string>();
  const items = value.items.map((item): PublicNewsOutletSyncItem => {
    if (!isRecord(item) || !hasExactKeys(item, ['outlet_id', 'last_fetched_at', 'article_count'])) {
      throw new Error('Invalid public news outlet sync item');
    }
    if (typeof item.outlet_id !== 'string' || item.outlet_id.length < 1 || item.outlet_id.length > 200) {
      throw new Error('Invalid public news outlet identifier');
    }
    if (seen.has(item.outlet_id)) throw new Error('Duplicate public news outlet identifier');
    seen.add(item.outlet_id);
    if (
      typeof item.last_fetched_at !== 'string'
      || !RFC3339_TIMESTAMP.test(item.last_fetched_at)
      || !Number.isFinite(Date.parse(item.last_fetched_at))
    ) {
      throw new Error('Invalid public news outlet timestamp');
    }
    if (!Number.isSafeInteger(item.article_count) || Number(item.article_count) < 1) {
      throw new Error('Invalid public news outlet article count');
    }
    return {
      outletId: item.outlet_id,
      lastFetchedAt: item.last_fetched_at,
      articleCount: Number(item.article_count),
    };
  });

  return {
    items,
    total: Number(value.total),
    truncated: value.truncated,
  };
}

export function useNewsOutletSync() {
  return useQuery({
    queryKey: ['tier1-news-last-sync'],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_public_news_outlet_sync').abortSignal(signal);
      if (error) throw error;
      return parsePublicNewsOutletSync(data);
    },
    staleTime: 60_000,
    retry: false,
  });
}
