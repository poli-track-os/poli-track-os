import { useCallback, useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { Search } from 'lucide-react';
import SiteHeader from '@/components/SiteHeader';
import SiteFooter from '@/components/SiteFooter';
import ActorCard from '@/components/ActorCard';
import { useCountryStats } from '@/hooks/use-politicians';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import {
  PUBLIC_DIRECTORY_PAGE_SIZE,
  PUBLIC_DIRECTORY_RESULT_WINDOW,
  usePublicPoliticianDirectory,
} from '@/hooks/use-public-directory';
import {
  PUBLIC_SEARCH_MAX_LENGTH,
  PUBLIC_SEARCH_MIN_LENGTH,
  normalizePublicSearchQuery,
} from '@/hooks/use-public-search';

const MAX_DIRECTORY_PAGE = Math.ceil(PUBLIC_DIRECTORY_RESULT_WINDOW / PUBLIC_DIRECTORY_PAGE_SIZE);

function parseDirectoryPage(value: string | null) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return 1;
  return Math.min(parsed, MAX_DIRECTORY_PAGE);
}

const Actors = () => {
  // URL-sync the filter state so refreshing the page or sharing the URL
  // preserves the active country and search query. The Proposals page
  // already does this; Actors didn't.
  const [searchParams, setSearchParams] = useSearchParams();
  const rawCountryFilter = searchParams.get('country')?.toLowerCase() ?? '';
  const countryFilter = /^[a-z]{2,3}$/.test(rawCountryFilter) ? rawCountryFilter : 'all';
  const query = normalizePublicSearchQuery(searchParams.get('q') || '');
  const page = parseDirectoryPage(searchParams.get('page'));
  const debouncedQuery = useDebouncedValue(query, 250);
  const effectiveQuery = debouncedQuery.length >= PUBLIC_SEARCH_MIN_LENGTH ? debouncedQuery : '';
  const queryPending = query.length > 0 && (
    query.length < PUBLIC_SEARCH_MIN_LENGTH ||
    effectiveQuery.toLowerCase() !== query.toLowerCase()
  );
  const setCountryFilter = useCallback(
    (next: string) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          if (next === 'all') params.delete('country');
          else params.set('country', next);
          params.delete('page');
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setQuery = useCallback(
    (next: string) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          if (!next) params.delete('q');
          else params.set('q', next);
          params.delete('page');
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setPage = useCallback((nextPage: number) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (nextPage <= 1) params.delete('page');
      else params.set('page', String(nextPage));
      return params;
    }, { replace: true });
  }, [setSearchParams]);
  const { data: countryStats = [], error: countryError } = useCountryStats();
  const { data, isLoading, isFetching, error } = usePublicPoliticianDirectory({
    query: effectiveQuery,
    countryCode: countryFilter === 'all' ? undefined : countryFilter,
    page,
  });
  const actors = data?.actors ?? [];
  const totalCount = data?.totalCount ?? 0;
  const accessibleCount = Math.min(totalCount, data?.resultWindow ?? PUBLIC_DIRECTORY_RESULT_WINDOW);
  const pageCount = Math.max(1, Math.ceil(accessibleCount / PUBLIC_DIRECTORY_PAGE_SIZE));

  useEffect(() => {
    if (data && page > pageCount) setPage(pageCount);
  }, [data, page, pageCount, setPage]);

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="container flex-1 py-8">
        <div className="brutalist-border-b pb-2 mb-6">
          <h2 className="text-lg font-extrabold tracking-tight">ALL ACTORS</h2>
          <p className="text-xs font-mono text-muted-foreground mt-1">
            Politicians, parties, committees, and institutions worldwide.
          </p>
        </div>

        {isLoading ? (
          <div className="font-mono text-sm text-muted-foreground">Loading politicians...</div>
        ) : (
          <>
            <div className="brutalist-border mb-4 flex items-center bg-card">
              <div className="px-3 py-2.5 brutalist-border border-t-0 border-b-0 border-l-0 bg-secondary">
                <Search className="w-4 h-4 text-muted-foreground" />
              </div>
              <input
                type="search"
                maxLength={PUBLIC_SEARCH_MAX_LENGTH}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Filter actors"
                placeholder="Search actors, parties, roles, committees..."
                className="flex-1 px-3 py-2.5 bg-transparent text-sm font-mono placeholder:text-muted-foreground focus:outline-none"
              />
            </div>

            {query.length > 0 && query.length < PUBLIC_SEARCH_MIN_LENGTH && (
              <p className="mb-4 font-mono text-xs text-muted-foreground" aria-live="polite">
                Enter at least {PUBLIC_SEARCH_MIN_LENGTH} characters to search.
              </p>
            )}

            <label className="mb-6 flex max-w-md items-center gap-3 font-mono text-xs font-bold">
              <span>COUNTRY</span>
              <select
                aria-label="Filter actors by country"
                value={countryFilter}
                onChange={(event) => setCountryFilter(event.target.value)}
                className="min-w-0 flex-1 brutalist-border bg-card px-3 py-2 font-mono text-xs"
              >
                <option value="all">
                  ALL COUNTRIES ({countryStats.reduce((sum, country) => sum + country.actorCount, 0)})
                </option>
                {countryStats.map((country) => (
                  <option key={country.code} value={country.code.toLowerCase()}>
                    {country.code} — {country.name} ({country.actorCount})
                  </option>
                ))}
              </select>
            </label>

            {countryError && <p className="mb-4 font-mono text-xs text-destructive" role="alert">Country filters are temporarily unavailable.</p>}
            {error && <p className="font-mono text-sm text-destructive" role="alert">The actor directory is temporarily unavailable.</p>}
            {!error && (queryPending || isFetching) && <p className="mb-4 font-mono text-xs text-muted-foreground" aria-live="polite">UPDATING DIRECTORY…</p>}
            {!error && !queryPending && !isFetching && (
              <>
                <p className="mb-4 font-mono text-xs text-muted-foreground">
                  {totalCount === 0
                    ? 'No tracked actors match these filters.'
                    : `Showing ${data!.offset + 1}–${data!.offset + actors.length} of ${totalCount} tracked actors`}
                </p>

                {data!.truncated && (
                  <p className="mb-4 font-mono text-xs text-amber-700 dark:text-amber-300" role="status">
                    Directory navigation shows the first {data!.resultWindow.toLocaleString()} matches. Search or choose a country to narrow all {totalCount.toLocaleString()} records.
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
                  {actors.map((actor) => <ActorCard key={actor.id} actor={actor} />)}
                </div>

                {totalCount > PUBLIC_DIRECTORY_PAGE_SIZE && (
                  <nav className="mt-6 flex items-center justify-between" aria-label="Actor directory pages">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage(page - 1)}
                      className="evidence-tag disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      ← PREVIOUS
                    </button>
                    <span className="font-mono text-xs text-muted-foreground">PAGE {Math.min(page, pageCount)} OF {pageCount}</span>
                    <button
                      type="button"
                      disabled={page >= pageCount}
                      onClick={() => setPage(page + 1)}
                      className="evidence-tag disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      NEXT →
                    </button>
                  </nav>
                )}
              </>
            )}
          </>
        )}
      </main>
      <SiteFooter />
    </div>
  );
};

export default Actors;
