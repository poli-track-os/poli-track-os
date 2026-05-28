import SiteHeader from '@/components/SiteHeader';
import SiteFooter from '@/components/SiteFooter';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { ExternalLink } from 'lucide-react';
import catalog from '../../data/source-catalog/news-outlets-tier1.json';

interface OutletEntry {
  id: string;
  name: string;
  country: string;
  language: string;
  publisher: string;
  ownership_note: string;
  kind: string;
  tier: number;
  rss_feeds: string[];
  permit_body_storage: boolean;
  permit_body_storage_note?: string;
  consortium_corroboration_required?: boolean;
  enabled: boolean;
  corrections_policy_url?: string;
  scores?: {
    newsguard?: { score: number | null; captured_at: string | null; note?: string };
    rsf_country_rank?: { rank: number | null; captured_at: string | null; note?: string };
    ad_fontes_reliability?: { score: number | null; captured_at: string | null };
  };
}

const Sources = () => {
  const outlets = (catalog.outlets || []) as OutletEntry[];

  const { data: lastSyncByOutlet } = useQuery({
    queryKey: ['tier1-news-last-sync'],
    queryFn: async () => {
      // raw_news_articles is added in migration 20260528100100 but the
      // generated supabase types in this repo don't include it yet, so we
      // call from() through a typed shim. If the table doesn't exist
      // (operator hasn't applied the migration), we just return an empty
      // map and the UI shows "—" / "never" — no breakage.
      const client = supabase as unknown as {
        from: (t: string) => {
          select: (s: string) => {
            order: (c: string, o: { ascending: boolean }) => {
              limit: (n: number) => Promise<{ data: Array<{ outlet_id: string; fetched_at: string }> | null; error: { message: string } | null }>
            }
          }
        }
      };
      const { data, error } = await client
        .from('raw_news_articles')
        .select('outlet_id, fetched_at')
        .order('fetched_at', { ascending: false })
        .limit(2000);
      const map = new Map<string, string>();
      if (error || !data) return map;
      for (const r of data) {
        if (!map.has(r.outlet_id)) map.set(r.outlet_id, r.fetched_at);
      }
      return map;
    },
    staleTime: 60_000,
    retry: false,
  });

  const enabled = outlets.filter((o) => o.enabled);
  const disabled = outlets.filter((o) => !o.enabled);

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="container flex-1 py-8 max-w-5xl">
        <div className="brutalist-border-b pb-2 mb-6">
          <h1 className="text-lg font-extrabold tracking-tight">SOURCES & METHODOLOGY</h1>
          <p className="text-xs font-mono text-muted-foreground mt-1">
            Tier-1 news outlet allowlist. Every event or relationship extracted from news on
            this platform comes from one of these outlets. Catalog version{' '}
            {String(catalog.schema_version)} · updated {String(catalog.updated_at)}.
          </p>
        </div>

        <section className="mb-8">
          <h3 className="font-mono text-xs font-bold text-muted-foreground mb-2">
            THREE-SIGNAL GATE
          </h3>
          <div className="brutalist-border p-4 bg-secondary/30 text-sm space-y-2">
            <p>
              An outlet may write to <code>political_events</code>,{' '}
              <code>relationships</code>, or <code>claims</code> only after three independent
              reliability signals agree. All three are captured with the date they were
              checked so the threshold can be re-applied later.
            </p>
            <ul className="list-disc pl-5 text-xs font-mono space-y-1">
              <li>NewsGuard score ≥ 80 with a green rating.</li>
              <li>Outlet's country in the current top 30 of the RSF Press Freedom Index.</li>
              <li>Ad Fontes Media factual reliability ≥ 40 on the 0–64 axis.</li>
            </ul>
            <p className="text-xs text-muted-foreground">
              Plus: a public corrections policy with visible correction log, and membership in
              IPSO/IMPRESS, a national press council, the Trust Project, or the Journalism
              Trust Initiative. Investigative consortia (ICIJ, OCCRP, Bellingcat, ProPublica)
              require corroboration by at least one mainstream Tier-1 outlet before any
              extracted row is published.
            </p>
          </div>
        </section>

        <section className="mb-8">
          <h3 className="font-mono text-xs font-bold text-muted-foreground mb-2">
            EVIDENCE POLICY
          </h3>
          <div className="brutalist-border p-4 bg-secondary/30 text-sm">
            <ul className="space-y-1 text-xs font-mono">
              <li>
                <span className="font-bold">T1</span>: Wire service (Reuters, AP, AFP) or
                official record.
              </li>
              <li>
                <span className="font-bold">T2</span>: Tier-1 mainstream outlet,
                single-sourced.
              </li>
              <li>
                <span className="font-bold">T3</span>: Investigative consortium without
                mainstream corroboration — pending review only.
              </li>
              <li>
                <span className="font-bold">T4</span>: Anything else — never written by this
                pipeline.
              </li>
            </ul>
          </div>
        </section>

        <section className="mb-8">
          <h3 className="font-mono text-xs font-bold text-muted-foreground mb-2">
            BODY STORAGE POLICY
          </h3>
          <div className="brutalist-border p-4 bg-secondary/30 text-sm">
            <p className="mb-2">
              Full article body text is stored internally (service-role only) for use by the
              LLM extractor. The public timeline shows only the headline, an AI-paraphrased
              summary ≤ 280 characters, and a link back to the source. Outlets can be flipped
              to RSS-only by setting <code>permit_body_storage = false</code>, or fully
              disabled by setting <code>enabled = false</code>. Takedown requests are
              processed via the operator script <code>scripts/disable-outlet.ts</code>.
            </p>
          </div>
        </section>

        <section className="mb-8">
          <h3 className="font-mono text-xs font-bold text-muted-foreground mb-2">
            ENABLED OUTLETS ({enabled.length})
          </h3>
          {enabled.length === 0 ? (
            <div className="brutalist-border p-4 bg-secondary/30 text-xs font-mono text-muted-foreground">
              No outlets are currently enabled. Operator must populate reliability scores in{' '}
              <code>data/source-catalog/news-outlets-tier1.json</code> and flip{' '}
              <code>enabled: true</code> before any rows can be written.
            </div>
          ) : (
            <OutletTable outlets={enabled} lastSync={lastSyncByOutlet} />
          )}
        </section>

        <section className="mb-8">
          <h3 className="font-mono text-xs font-bold text-muted-foreground mb-2">
            CANDIDATE OUTLETS — AWAITING SCORE AUDIT ({disabled.length})
          </h3>
          <OutletTable outlets={disabled} lastSync={lastSyncByOutlet} />
        </section>

        <section className="mb-8">
          <h3 className="font-mono text-xs font-bold text-muted-foreground mb-2">
            CATALOG SOURCE
          </h3>
          <div className="brutalist-border p-4 bg-secondary/30 text-xs font-mono">
            <a
              href="https://github.com/poli-track-os/poli-track-os/blob/main/data/source-catalog/news-outlets-tier1.json"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline inline-flex items-center gap-1"
            >
              <ExternalLink className="w-3 h-3" />
              data/source-catalog/news-outlets-tier1.json
            </a>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
};

function OutletTable({
  outlets,
  lastSync,
}: {
  outlets: OutletEntry[];
  lastSync?: Map<string, string>;
}) {
  return (
    <div className="brutalist-border overflow-x-auto">
      <table className="w-full text-xs font-mono">
        <thead className="bg-secondary/50">
          <tr>
            <th className="text-left p-2">OUTLET</th>
            <th className="text-left p-2">COUNTRY</th>
            <th className="text-left p-2">PUBLISHER</th>
            <th className="text-left p-2">BODY</th>
            <th className="text-left p-2">SCORES</th>
            <th className="text-left p-2">LAST SYNC</th>
          </tr>
        </thead>
        <tbody>
          {outlets.map((o) => (
            <tr key={o.id} className="border-t border-border">
              <td className="p-2 align-top">
                <div className="font-bold">{o.name}</div>
                <div className="text-[10px] text-muted-foreground">T{o.tier} · {o.kind}</div>
              </td>
              <td className="p-2 align-top">{o.country}</td>
              <td className="p-2 align-top text-[11px]">
                <div>{o.publisher}</div>
                <div className="text-muted-foreground text-[10px] mt-1">{o.ownership_note}</div>
              </td>
              <td className="p-2 align-top">
                {o.permit_body_storage ? (
                  <span className="text-emerald-700 dark:text-emerald-400">FULL</span>
                ) : (
                  <span className="text-amber-700 dark:text-amber-400">RSS-ONLY</span>
                )}
              </td>
              <td className="p-2 align-top text-[10px]">
                <div>NG: {o.scores?.newsguard?.score ?? '—'}</div>
                <div>RSF: {o.scores?.rsf_country_rank?.rank ?? '—'}</div>
                <div>AF: {o.scores?.ad_fontes_reliability?.score ?? '—'}</div>
              </td>
              <td className="p-2 align-top text-[10px] text-muted-foreground">
                {o.enabled ? (lastSync?.get(o.id) ? new Date(lastSync.get(o.id)!).toISOString().slice(0, 10) : 'never') : 'disabled'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default Sources;
