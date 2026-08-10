import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Search } from 'lucide-react';
import { useCountryStats } from '@/hooks/use-politicians';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import {
  PUBLIC_SEARCH_MAX_LENGTH,
  PUBLIC_SEARCH_MIN_LENGTH,
  normalizePublicSearchQuery,
  usePublicSearch,
} from '@/hooks/use-public-search';

interface SearchResult {
  type: 'proposal' | 'actor' | 'country';
  id: string;
  label: string;
  detail: string;
}

const SearchBar = () => {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const navigate = useNavigate();
  const { data: countries = [] } = useCountryStats();
  const normalizedQuery = normalizePublicSearchQuery(query);
  const debouncedQuery = useDebouncedValue(normalizedQuery, 250);
  const { data: remoteResults = [], error, isFetching } = usePublicSearch(debouncedQuery);

  const settled = normalizedQuery.length >= PUBLIC_SEARCH_MIN_LENGTH && debouncedQuery.toLowerCase() === normalizedQuery.toLowerCase();
  const results = useMemo<SearchResult[]>(() => {
    if (!settled) return [];
    const lower = normalizedQuery.toLowerCase();
    return [
      ...remoteResults,
      ...countries
        .filter(c => c.name.toLowerCase().includes(lower) || c.code.toLowerCase().includes(lower))
        .sort((a, b) => b.actorCount - a.actorCount || a.name.localeCompare(b.name))
        .map(c => ({
          type: 'country' as const,
          id: c.code.toLowerCase(),
          label: c.name,
          detail: `${c.code} · ${c.actorCount} actors`,
        })),
    ].slice(0, 15);
  }, [countries, normalizedQuery, remoteResults, settled]);

  const showPanel = focused && normalizedQuery.length >= PUBLIC_SEARCH_MIN_LENGTH;

  const go = (r: SearchResult) => {
    setFocused(false); setQuery('');
    if (r.type === 'proposal') navigate(`/proposals/${r.id}`);
    else if (r.type === 'actor') navigate(`/actors/${r.id}`);
    else navigate(`/country/${r.id}`);
  };

  return (
    <div className="relative">
      <div className="brutalist-border flex items-center">
        <div className="px-3 py-2.5 brutalist-border border-t-0 border-b-0 border-l-0 bg-secondary">
          <Search className="w-4 h-4 text-muted-foreground" />
        </div>
        <input
          type="text"
          maxLength={PUBLIC_SEARCH_MAX_LENGTH}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="Search politicians, proposals, countries..."
          className="flex-1 px-3 py-2.5 bg-transparent text-sm font-mono placeholder:text-muted-foreground focus:outline-none"
        />
        {query && (
          <button onClick={() => { setQuery(''); setFocused(false); }} className="px-3 font-mono text-xs text-muted-foreground hover:text-foreground">
            CLEAR
          </button>
        )}
      </div>
      {showPanel && (
        <div className="absolute z-50 left-0 right-0 mt-0 brutalist-border border-t-0 bg-background max-h-64 overflow-y-auto">
          {(!settled || isFetching) && <p className="px-4 py-2.5 font-mono text-xs text-muted-foreground" aria-live="polite">SEARCHING…</p>}
          {settled && error && <p className="px-4 py-2.5 font-mono text-xs text-destructive" role="alert">Search is temporarily unavailable.</p>}
          {settled && !isFetching && !error && results.length === 0 && <p className="px-4 py-2.5 font-mono text-xs text-muted-foreground">NO MATCHES</p>}
          {results.map((r) => (
            <button
              key={`${r.type}-${r.id}`}
              onMouseDown={() => go(r)}
              className="w-full text-left px-4 py-2.5 hover:bg-secondary flex items-center justify-between font-mono text-sm brutalist-border-b last:border-b-0"
            >
              <span>
                <span className="text-xs text-muted-foreground mr-2">
                  {r.type === 'proposal' ? 'PROP' : r.type === 'actor' ? 'ACTOR' : 'COUNTRY'}
                </span>
                {r.label}
              </span>
              <span className="text-xs text-muted-foreground">{r.detail}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default SearchBar;
