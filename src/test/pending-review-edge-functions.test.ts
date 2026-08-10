import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function source(relativePath: string) {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');
}

describe('service-role read functions preserve the publication gate', () => {
  it('does not schedule derived position or association writers', () => {
    const workflow = source('.github/workflows/ingest.yml');
    const optionsBlock = workflow.match(/ {8}options:\n([\s\S]*?) {6}country_code:/)?.[1];
    const workflowTargets = [...(optionsBlock || '').matchAll(/^\s+- ([a-z-]+)$/gm)]
      .map((match) => match[1]);

    expect(workflowTargets).toEqual([
      'all',
      'country-metadata',
      'eu-parliament',
      'official-rosters',
      'national-parliament',
      'wikipedia',
      'press-rss',
      'un-votes',
      'eu-legislation',
      'mep-committees',
      'mep-reports',
      'mep-declarations',
    ]);
    expect(workflow).not.toContain('seed-positions');
    expect(workflow).not.toContain('seed-associations');
    expect(workflow).toContain('scripts/sync-parltrack.ts');
    expect(workflow).toContain('--activities');
    expect(workflow).not.toContain('$SUPABASE_URL/functions/v1/scrape-mep-reports');

    const scheduledSourceFiles = [
      'scripts/sync-official-rosters.ts',
      'supabase/functions/scrape-eu-parliament/index.ts',
      'supabase/functions/scrape-national-parliament/index.ts',
      'supabase/functions/enrich-wikipedia/index.ts',
      'supabase/functions/sync-country-metadata/index.ts',
      'supabase/functions/scrape-twitter/index.ts',
      'supabase/functions/scrape-un-votes/index.ts',
      'supabase/functions/scrape-eu-legislation/index.ts',
      'supabase/functions/scrape-mep-committees/index.ts',
      'supabase/functions/scrape-mep-declarations/index.ts',
    ];
    const parltrack = source('scripts/sync-parltrack.ts');
    const scheduledActivityStage = parltrack.match(
      /async function syncActivities\([\s\S]*?(?=\nasync function syncDossiers\()/,
    )?.[0];
    expect(scheduledActivityStage).toBeTruthy();

    const scheduledSources = [
      ...scheduledSourceFiles.map(source),
      scheduledActivityStage || '',
    ];
    const relations = new Set<string>();
    for (const scheduledSource of scheduledSources) {
      for (const match of scheduledSource.matchAll(/\.from\(\s*["']([^"']+)["']\s*\)/g)) {
        relations.add(match[1]);
      }
    }

    expect([...relations].sort()).toEqual([
      'country_metadata',
      'data_sources',
      'political_events',
      'politician_finances',
      'politicians',
      'proposals',
      'scrape_runs',
    ]);
  });

  it('filters both graph traversal directions', () => {
    const graph = source('supabase/functions/graph/index.ts');
    expect(graph.match(/\.eq\("pending_review", false\)/g)).toHaveLength(2);
  });

  it('filters entity relationships and recent political events', () => {
    const entity = source('supabase/functions/entity/index.ts');
    expect(entity.match(/\.eq\("pending_review", false\)/g)).toHaveLength(3);
  });

  it.each([
    ['supabase/functions/page/actor.ts', 1],
    ['supabase/functions/page/data.ts', 1],
    ['supabase/functions/page/proposal.ts', 2],
    ['supabase/functions/page/timeline.ts', 1],
    ['supabase/functions/timeline/index.ts', 1],
  ])('filters service-role publication reads in %s', (relativePath, expected) => {
    expect(source(relativePath).match(/\.eq\("pending_review", false\)/g)).toHaveLength(expected);
  });

  it('does not publish legacy inferred associations through the actor aggregator', () => {
    const actor = source('supabase/functions/page/actor.ts');
    const actorPage = source('src/pages/ActorDetail.tsx');
    const politicianHooks = source('src/hooks/use-politicians.ts');
    expect(actor).not.toContain('.from("politician_associations")');
    expect(politicianHooks).not.toContain(".from('politician_associations')");
    expect(actorPage).not.toContain('usePoliticianAssociates');
    expect(actor).toContain('associates: []');
    expect(actor).toContain('associates_notice: "Inferred associations are excluded until independently reviewed and published with evidence."');
  });

  it('does not publish unreviewed beneficial ownership through influence endpoints', () => {
    const influence = source('supabase/functions/influence/index.ts');
    const influenceHooks = source('src/hooks/use-influence.ts');
    expect(influence).not.toContain('.from("beneficial_ownership")');
    expect(influenceHooks).not.toContain(".from('beneficial_ownership')");
    expect(influence).not.toContain('predicate: "beneficial_owner_of"');
    expect(influence).toContain('ownership_notice: "Beneficial-ownership conclusions are excluded until independently reviewed and published."');
    expect(influence).toContain('review_notice: "Beneficial-ownership conclusions are excluded until independently reviewed and published."');
  });

  it('keeps connector payloads out of public influence and vote projections', () => {
    const influence = source('supabase/functions/influence/index.ts');
    const influenceHooks = source('src/hooks/use-influence.ts');
    const proposalHooks = source('src/hooks/use-proposals.ts');
    const politicianHooks = source('src/hooks/use-politicians.ts');
    const timeline = source('src/pages/Timeline.tsx');

    expect(influence).not.toContain('.select("*")');
    expect(influenceHooks).not.toContain(".select('*')");
    expect(proposalHooks).not.toMatch(/from\('proposal_vote_(?:events|groups|records)'\)[\s\S]{0,120}\.select\('\*'\)/);
    expect(politicianHooks).not.toMatch(/from\('political_events'\)[\s\S]{0,120}\.select\('\*'\)/);
    expect(timeline).not.toContain("? '*, politicians!inner");
    expect(timeline).not.toContain(": '*, politicians(");
  });

  it('keeps every public service-role handler off restricted whole-row projections', () => {
    const publicHandlers = [
      'supabase/functions/entity/index.ts',
      'supabase/functions/graph/index.ts',
      'supabase/functions/influence/index.ts',
      'supabase/functions/mcp/index.ts',
      'supabase/functions/page/actor.ts',
      'supabase/functions/page/data.ts',
      'supabase/functions/page/proposal.ts',
      'supabase/functions/page/timeline.ts',
      'supabase/functions/search/index.ts',
      'supabase/functions/timeline/index.ts',
    ];
    const restrictedRelations = [
      'companies',
      'company_officers',
      'influence_actors',
      'influence_clients',
      'influence_contacts',
      'influence_filings',
      'influence_money',
      'political_events',
      'proposal_vote_events',
      'proposal_vote_groups',
      'proposal_vote_records',
      'public_affiliations_visible',
      'public_current_office_compensation',
      'public_office_compensation',
      'politician_current_office_compensation',
    ];
    const restrictedRead = new RegExp(
      `\\.from\\(["'](?:${restrictedRelations.join('|')})["']\\)[\\s\\S]{0,180}?\\.select\\(["']\\*["']\\)`,
    );

    for (const relativePath of publicHandlers) {
      expect(source(relativePath), relativePath).not.toMatch(restrictedRead);
    }
  });
});
