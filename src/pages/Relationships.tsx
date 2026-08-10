import { useState } from 'react';
import { Link } from 'react-router';
import SiteHeader from '@/components/SiteHeader';
import SiteFooter from '@/components/SiteFooter';
import { useCountryStats } from '@/hooks/use-politicians';
import {
  usePublicPartyGroups,
  usePublicPositionGroups,
  type PublicPartyGroup,
} from '@/hooks/use-public-directory';
import { formatInfluenceAmount, useInfluenceRelationshipSummary } from '@/hooks/use-influence';
import { IDEOLOGY_COLORS } from '@/lib/political-positioning';
import { ProvenanceBar } from '@/components/SourceBadge';

type ViewMode = 'clusters' | 'connections' | 'tree' | 'influence';

const Relationships = () => {
  const [view, setView] = useState<ViewMode>('clusters');

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="container flex-1 py-8">
        <div className="brutalist-border-b pb-2 mb-6">
          <h2 className="text-lg font-extrabold tracking-tight">RELATIONSHIPS</h2>
          <p className="text-xs font-mono text-muted-foreground mt-1">
            Explore connections between politicians, parties, and countries across the EU.
          </p>
        </div>

        <div className="flex gap-0 mb-6">
          {(['clusters', 'connections', 'tree', 'influence'] as ViewMode[]).map(v => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`px-4 py-2 brutalist-border font-mono text-xs transition-colors ${
                view === v ? 'bg-primary text-primary-foreground' : 'hover:bg-secondary'
              }`}
            >
              {v.toUpperCase()}
            </button>
          ))}
        </div>

        {view === 'clusters' && <ClustersView />}
        {view === 'connections' && <ConnectionsView />}
        {view === 'tree' && <TreeView />}
        {view === 'influence' && <InfluenceRelationshipsView />}
      </main>
      <SiteFooter />
    </div>
  );
};

const InfluenceRelationshipsView = () => {
  const [edgeType, setEdgeType] = useState<'all' | 'contacts' | 'money' | 'officers'>('all');
  const { data, isLoading } = useInfluenceRelationshipSummary();
  const sections = [
    { key: 'contacts', label: 'CONTACTS', count: data?.contacts.length || 0 },
    { key: 'money', label: 'MONEY', count: data?.money.length || 0 },
    { key: 'officers', label: 'OFFICERS', count: data?.officers.length || 0 },
  ] as const;

  return (
    <div className="space-y-6">
      <p className="font-mono text-xs text-muted-foreground">
        Influence graph edges from filings, payments, company roles, and disclosed contacts.
      </p>
      <p className="font-mono text-xs text-muted-foreground brutalist-border p-3 bg-card" role="note">
        {data?.reviewNotice || 'Beneficial-ownership conclusions are excluded until independently reviewed and published.'}
      </p>
      <div className="flex gap-1 flex-wrap">
        <button onClick={() => setEdgeType('all')} className={`evidence-tag cursor-pointer ${edgeType === 'all' ? 'bg-primary text-primary-foreground' : ''}`}>ALL</button>
        {sections.map((section) => (
          <button
            key={section.key}
            onClick={() => setEdgeType(section.key)}
            className={`evidence-tag cursor-pointer ${edgeType === section.key ? 'bg-primary text-primary-foreground' : ''}`}
          >
            {section.label} ({section.count})
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="font-mono text-sm text-muted-foreground">Loading influence edges...</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {(edgeType === 'all' || edgeType === 'contacts') && (
            <section className="brutalist-border p-4 bg-card">
              <h3 className="font-mono text-xs font-bold mb-3">DISCLOSED CONTACT EDGES</h3>
              <div className="space-y-2 max-h-[360px] overflow-auto">
                {(data?.contacts || []).slice(0, 60).map((row: any) => (
                  <div key={row.id} className="font-mono text-xs border-b border-border/40 pb-2">
                    <div className="font-bold">{row.target_institution || row.target_country_code || 'Contact target'}</div>
                    <div className="text-muted-foreground">{row.data_source}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(edgeType === 'all' || edgeType === 'money') && (
            <section className="brutalist-border p-4 bg-card">
              <h3 className="font-mono text-xs font-bold mb-3">MONEY EDGES</h3>
              <div className="space-y-2 max-h-[360px] overflow-auto">
                {(data?.money || []).slice(0, 60).map((row: any) => (
                  <div key={row.id} className="font-mono text-xs border-b border-border/40 pb-2">
                    <div className="font-bold">{formatInfluenceAmount(Number(row.amount_exact ?? row.amount_high ?? row.amount_low ?? 0), row.currency || 'USD')}</div>
                    <div className="text-muted-foreground">{row.data_source}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(edgeType === 'all' || edgeType === 'officers') && (
            <section className="brutalist-border p-4 bg-card">
              <h3 className="font-mono text-xs font-bold mb-3">COMPANY ROLE EDGES</h3>
              <div className="space-y-2 max-h-[360px] overflow-auto">
                {(data?.officers || []).slice(0, 60).map((row: any) => (
                  <div key={row.id} className="font-mono text-xs border-b border-border/40 pb-2">
                    <div className="font-bold">{row.name}</div>
                    <div className="text-muted-foreground">{row.role} · {row.data_source}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

        </div>
      )}
      <ProvenanceBar sources={[
        { label: 'Influence registry', type: 'fact' },
        { label: 'Official filings and vetted secondary datasets', type: 'official' },
      ]} />
    </div>
  );
};

const ClustersView = () => {
  const { data, isLoading, error } = usePublicPositionGroups();

  return (
    <div className="space-y-6">
      <p className="font-mono text-xs text-muted-foreground mb-4">
        Politicians grouped by ideological family based on party mapping and expert survey data. {data?.memberCount ?? 0} politicians mapped.
      </p>
      {isLoading && <p className="font-mono text-sm text-muted-foreground">Loading position groups...</p>}
      {error && <p className="font-mono text-sm text-destructive" role="alert">Position groups are temporarily unavailable.</p>}
      {data?.truncated && (
        <p className="font-mono text-xs text-destructive" role="alert">
          Position groups are truncated at {data.sourceGroupCount} source labels; aggregate totals may be partial.
        </p>
      )}
      {!isLoading && !error && data?.items.length === 0 && (
        <p className="font-mono text-sm text-muted-foreground">No political-position groups are available from this node.</p>
      )}
      {data?.items.map((cluster) => {
        const color = IDEOLOGY_COLORS[cluster.family];
        return (
          <div key={cluster.family} className="brutalist-border p-4">
            <div className="flex items-center gap-3 mb-3">
              <span className="w-4 h-4 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
              <h3 className="font-extrabold text-sm">{cluster.family.toUpperCase()}</h3>
              <span className="evidence-tag">{cluster.memberCount} politicians</span>
              <span className="evidence-tag">{cluster.countries.length} countries</span>
              <span className="evidence-tag">{cluster.parties.length} parties</span>
            </div>
            <div className="flex gap-4 mb-3 font-mono text-xs text-muted-foreground">
              <span>Avg economic: <strong className="text-foreground">{cluster.averageEconomic === null ? '—' : cluster.averageEconomic.toFixed(1)}</strong></span>
              <span>Avg social: <strong className="text-foreground">{cluster.averageSocial === null ? '—' : cluster.averageSocial.toFixed(1)}</strong></span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {cluster.members.map(member => (
                <Link
                  key={member.id}
                  to={`/actors/${member.id}`}
                  className="flex items-center gap-2 p-2 rounded hover:bg-muted/50 transition-colors font-mono text-xs"
                >
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
                  <span className="font-medium truncate">{member.name}</span>
                  {member.party && <span className="text-muted-foreground">{member.party}</span>}
                  <span className="evidence-tag text-[9px] ml-auto">{member.country}</span>
                </Link>
              ))}
              {cluster.memberCount > cluster.members.length && (
                <div className="text-xs font-mono text-muted-foreground p-2">
                  +{cluster.memberCount - cluster.members.length} more politicians
                </div>
              )}
            </div>
          </div>
        );
      })}
      <ProvenanceBar sources={[
        { label: 'Chapel Hill Expert Survey', url: 'https://www.chesdata.eu/', type: 'model' },
        { label: 'Party family mapping', type: 'estimate' },
      ]} />
    </div>
  );
};

const ConnectionsView = () => {
  const { data, isLoading, error } = usePublicPartyGroups();
  const affiliations = new Map<string, {
    memberCount: number;
    countries: Set<string>;
    members: Map<string, { id: string; name: string; countryCode: string }>;
  }>();
  for (const group of data?.items ?? []) {
    const affiliation = affiliations.get(group.partyLabel) ?? {
      memberCount: 0,
      countries: new Set<string>(),
      members: new Map<string, { id: string; name: string; countryCode: string }>(),
    };
    affiliation.memberCount += group.memberCount;
    affiliation.countries.add(group.countryCode);
    group.members.forEach((member) => affiliation.members.set(member.id, {
      id: member.id,
      name: member.name,
      countryCode: group.countryCode,
    }));
    affiliations.set(group.partyLabel, affiliation);
  }

  const sharedAffiliations = [...affiliations.entries()]
    .map(([party, affiliation]) => ({
      party,
      memberCount: affiliation.memberCount,
      countries: [...affiliation.countries].sort(),
      members: [...affiliation.members.values()]
        .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
        .slice(0, 6),
    }))
    .filter((group) => group.countries.length > 1 || group.memberCount > 3)
    .sort((left, right) => right.memberCount - left.memberCount || left.party.localeCompare(right.party))
    .slice(0, 20);

  return (
    <div>
      <p className="font-mono text-xs text-muted-foreground mb-4">
        Shared recorded party labels across jurisdictions. Matching labels do not by themselves prove organizational coordination. {sharedAffiliations.length} groups shown.
      </p>
      {isLoading && <p className="font-mono text-sm text-muted-foreground">Loading recorded affiliations...</p>}
      {error && <p className="font-mono text-sm text-destructive" role="alert">Recorded affiliations are temporarily unavailable.</p>}
      {data?.truncated && (
        <p className="mb-4 font-mono text-xs text-destructive" role="alert">
          Affiliation groups are truncated: {data.totalCount} exist and only the largest 500 are represented.
        </p>
      )}
      {!isLoading && !error && sharedAffiliations.length === 0 && (
        <p className="font-mono text-sm text-muted-foreground">No shared recorded affiliations are available from this node.</p>
      )}
      <div className="space-y-3">
        {sharedAffiliations.map(({ party, memberCount, members, countries }) => (
          <div key={party} className="brutalist-border p-4 hover:bg-secondary/50 transition-colors">
            <div className="flex items-center gap-3 mb-2 flex-wrap">
              <span className="font-mono text-sm font-bold">{party}</span>
              <span className="evidence-tag">{memberCount} members</span>
              <span className="evidence-tag">{countries.length} countries</span>
              <div className="flex gap-1">
                {countries.map(c => (
                  <Link key={c} to={`/country/${c.toLowerCase()}`} className="evidence-tag text-[9px] hover:underline">{c}</Link>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 mb-2">
              <div className="flex-1 h-1.5 bg-secondary brutalist-border">
                <div
                  className="h-full bg-primary"
                  style={{ width: `${Math.min((memberCount / 20) * 100, 100)}%` }}
                />
              </div>
              <span className="font-mono text-xs text-muted-foreground">{memberCount} politicians</span>
            </div>

            <div className="flex flex-wrap gap-1">
              {members.map(member => (
                <Link key={member.id} to={`/actors/${member.id}`} className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted hover:bg-primary/10 transition-colors">
                  {member.name} ({member.countryCode})
                </Link>
              ))}
              {memberCount > members.length && (
                <span className="text-[10px] font-mono text-muted-foreground px-1.5 py-0.5">+{memberCount - members.length} more</span>
              )}
            </div>
          </div>
        ))}
      </div>
      <ProvenanceBar sources={[
        { label: 'Recorded party affiliations', url: 'https://www.europarl.europa.eu/meps/en/home', type: 'official' },
        { label: 'Shared labels are not inferred coordination', type: 'fact' },
      ]} />
    </div>
  );
};

const TreeView = () => {
  const { data: partyGroups, isLoading: groupsLoading, error: groupsError } = usePublicPartyGroups();
  const { data: countryStats = [], isLoading: statsLoading, error: statsError } = useCountryStats();

  // Group by continent → country → party → politician
  const continentMap = new Map<string, Map<string, { name: string; code: string; parties: PublicPartyGroup[] }>>();
  const countryIndex = new Map(countryStats.map((country) => [country.code, country]));

  for (const group of partyGroups?.items ?? []) {
    const countryMeta = countryIndex.get(group.countryCode);
    const continent = countryMeta?.continent || group.continent;
    if (!continentMap.has(continent)) continentMap.set(continent, new Map());
    const countryMap = continentMap.get(continent)!;
    const cc = group.countryCode;
    if (!countryMap.has(cc)) {
      countryMap.set(cc, { name: countryMeta?.name || group.countryName, code: cc, parties: [] });
    }
    countryMap.get(cc)!.parties.push(group);
  }

  const totalActors = countryStats.reduce((sum, country) => sum + country.actorCount, 0);

  return (
    <div>
      <p className="font-mono text-xs text-muted-foreground mb-4">
        Hierarchical view: Continent → Country → recorded party affiliation → sampled politician. {totalActors} politicians across {countryStats.length} countries.
      </p>
      {(groupsLoading || statsLoading) && <p className="font-mono text-sm text-muted-foreground">Loading affiliation tree...</p>}
      {(groupsError || statsError) && <p className="font-mono text-sm text-destructive" role="alert">The affiliation tree is temporarily unavailable.</p>}
      {partyGroups?.truncated && (
        <p className="mb-4 font-mono text-xs text-destructive" role="alert">
          The tree is partial: {partyGroups.totalCount} country/affiliation groups exist and only the largest 500 are represented.
        </p>
      )}
      {!groupsLoading && !statsLoading && !groupsError && !statsError && continentMap.size === 0 && (
        <p className="font-mono text-sm text-muted-foreground">No affiliation tree is available from this node.</p>
      )}
      <div className="space-y-4">
        {Array.from(continentMap.entries()).map(([continent, countryMap]) => (
          <div key={continent} className="brutalist-border">
            <div className="bg-primary text-primary-foreground px-4 py-2 font-mono text-xs font-bold">
              {continent.toUpperCase()} · {countryMap.size} COUNTRIES
            </div>
            {Array.from(countryMap.entries())
              .sort((a, b) => {
                const aCount = a[1].parties.reduce((sum, party) => sum + party.memberCount, 0);
                const bCount = b[1].parties.reduce((sum, party) => sum + party.memberCount, 0);
                return bCount - aCount;
              })
              .map(([cc, country]) => {
                const countryActorCount = country.parties.reduce((sum, party) => sum + party.memberCount, 0);
                return (
                  <div key={cc} className="brutalist-border-b last:border-b-0">
                    <div className="px-4 py-2 bg-secondary font-mono text-xs font-bold flex items-center gap-2">
                      <span className="text-muted-foreground">├─</span>
                      <Link to={`/country/${cc.toLowerCase()}`} className="hover:underline">
                        {cc} {country.name}
                      </Link>
                      <span className="evidence-tag text-[9px]">{countryActorCount} politicians</span>
                      <span className="evidence-tag text-[9px]">{country.parties.length} affiliations</span>
                    </div>
                    {country.parties
                      .sort((left, right) => right.memberCount - left.memberCount || left.partyLabel.localeCompare(right.partyLabel))
                      .map((party) => (
                        <div key={party.partyLabel}>
                          <div className="px-4 py-1.5 font-mono text-xs flex items-center gap-2">
                            <span className="text-muted-foreground">│ ├─</span>
                            <span className="font-bold">{party.partyLabel}</span>
                            <span className="text-muted-foreground">{party.memberCount} members</span>
                          </div>
                          {party.members.map(member => (
                            <div key={member.id} className="px-4 py-1 font-mono text-xs flex items-center gap-2">
                              <span className="text-muted-foreground">│ │ └─</span>
                              <Link to={`/actors/${member.id}`} className="hover:underline">
                                {member.name}
                              </Link>
                              <span className="text-muted-foreground">{member.role || 'Politician'}</span>
                            </div>
                          ))}
                          {party.memberCount > party.members.length && (
                            <div className="px-4 py-1 font-mono text-[10px] text-muted-foreground">
                              │ │ &nbsp;&nbsp; +{party.memberCount - party.members.length} more
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                );
              })}
          </div>
        ))}
      </div>
      <ProvenanceBar sources={[
        { label: 'EU Parliament records', url: 'https://www.europarl.europa.eu/', type: 'official' },
        { label: 'National parliament APIs', type: 'official' },
      ]} />
    </div>
  );
};

export default Relationships;
