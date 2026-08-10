import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const [modulePath, baseUrl, outputDirectory] = process.argv.slice(2);
if (!modulePath || !baseUrl || !outputDirectory) {
  throw new Error('Usage: actor-dossier-browser-smoke.mjs <playwright-core> <base-url> <output-directory>');
}

const playwrightModule = await import(pathToFileURL(modulePath).href);
const chromium = playwrightModule.chromium ?? playwrightModule.default?.chromium;
if (!chromium) throw new Error(`The Playwright module at ${modulePath} does not export chromium`);

await mkdir(outputDirectory, { recursive: true });

const actor = {
  id: 'layout-review-actor',
  name: 'Layout Review Actor',
  party_name: null,
  party_abbreviation: null,
  country_code: 'PT',
  country_name: 'Portugal',
  role: 'Member of Parliament',
  jurisdiction: 'national',
  committees: [],
  photo_url: null,
  twitter_handle: null,
  wikipedia_url: null,
  updated_at: '2026-08-05T12:00:00Z',
  birth_year: 1980,
  in_office_since: '2024-01-01',
  wikipedia_summary: 'A deterministic browser fixture used only to verify the profile dossier layout.',
  biography: 'A deterministic browser fixture used only to verify the profile dossier layout.',
  wikipedia_image_url: null,
  wikipedia_data: { description: 'Browser layout fixture' },
  enriched_at: '2026-08-05T12:00:00Z',
  data_source: 'official_record',
  source_url: 'https://example.test/official-record',
  source_attribution: {
    role: {
      source_label: 'Official fixture record',
      source_type: 'official_record',
      source_url: 'https://example.test/official-record',
    },
  },
};

const countryMetadata = {
  country_code: 'PT',
  country_name: 'Portugal',
  flag_emoji: '🇵🇹',
  entity_id: 'Q45',
  wikipedia_title: 'Portugal',
  wikipedia_url: 'https://en.wikipedia.org/wiki/Portugal',
  description: 'Country in southwestern Europe',
  summary: 'Portugal is a country in southwestern Europe.',
  capital: 'Lisbon',
  head_of_state: 'Head of State',
  head_of_government: 'Head of Government',
  population: 10_000_000,
  area_km2: 92_212,
  coordinates: { lat: 39.5, lon: -8 },
  flag_image_url: null,
  locator_map_url: null,
  officeholders: [],
  source_updated_at: '2026-08-05T12:00:00Z',
  updated_at: '2026-08-05T12:00:00Z',
};

const emptyPositionGroups = {
  group_limit: 200,
  member_limit: 12,
  total_count: 0,
  truncated: false,
  items: [],
};

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox'],
});

const observed = {
  apiRequests: [],
  consoleErrors: [],
  pageErrors: [],
  requestFailures: [],
  unexpectedApiRequests: [],
};

const emptyCollectionPaths = new Set([
  '/rest/v1/company_officers',
  '/rest/v1/influence_contacts',
  '/rest/v1/lobby_meetings',
  '/rest/v1/political_events',
  '/rest/v1/politician_current_office_compensation',
  '/rest/v1/politician_investments',
  '/rest/v1/proposals',
  '/rest/v1/public_affiliations_visible',
]);

async function inspectViewport(viewport, screenshotName) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(() => {
    window.POLI_TRACK_RUNTIME_CONFIG = {
      supabaseUrl: 'http://supabase.test',
      publishableKey: 'browser-layout-test-key',
    };
  });

  await context.route('http://supabase.test/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const requestPath = `${url.pathname}${url.search}`;
    observed.apiRequests.push(requestPath);
    let body;

    if (url.pathname === '/rest/v1/politicians' && url.searchParams.get('id') === `eq.${actor.id}`) body = actor;
    else if (url.pathname === '/rest/v1/country_metadata' && url.searchParams.get('country_code') === 'eq.PT') body = countryMetadata;
    else if (url.pathname === '/rest/v1/rpc/get_public_position_groups') body = emptyPositionGroups;
    else if (url.pathname === '/rest/v1/politician_finances' || url.pathname === '/rest/v1/politician_positions' || url.pathname === '/rest/v1/influence_actors') body = null;
    else if (emptyCollectionPaths.has(url.pathname)) body = [];
    else {
      observed.unexpectedApiRequests.push(requestPath);
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: `Unexpected browser-smoke request: ${requestPath}` }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(body),
    });
  });

  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') observed.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => observed.pageErrors.push(error.message));
  page.on('requestfailed', (request) => observed.requestFailures.push({
    url: request.url(),
    error: request.failure()?.errorText ?? 'unknown',
  }));

  await page.goto(`${baseUrl}/actors/${actor.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('region', { name: 'PROFILE DOSSIER' }).waitFor();
  await page.waitForLoadState('networkidle');

  const names = ['OFFICE RECORD', 'COUNTRY CONTEXT', 'PARTY CONTEXT'];
  const boxes = [];
  for (const name of names) {
    const box = await page.getByRole('region', { name }).boundingBox();
    if (!box) throw new Error(`${name} did not produce a visible layout box`);
    boxes.push({ name, ...box });
  }

  const tolerance = 1;
  const equalWidths = boxes.every((box) => Math.abs(box.width - boxes[0].width) <= tolerance);
  const alignedLeftEdges = boxes.every((box) => Math.abs(box.x - boxes[0].x) <= tolerance);
  const verticallyOrdered = boxes.every((box, index) => index === 0 || box.y > boxes[index - 1].y + boxes[index - 1].height);
  const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

  await page.screenshot({ path: `${outputDirectory}/${screenshotName}`, fullPage: true });
  await context.close();

  return {
    viewport,
    boxes,
    equalWidths,
    alignedLeftEdges,
    verticallyOrdered,
    noHorizontalOverflow,
  };
}

const desktop = await inspectViewport({ width: 1440, height: 1000 }, 'actor-dossier-desktop.png');
const mobile = await inspectViewport({ width: 390, height: 844 }, 'actor-dossier-mobile.png');
const compact = await inspectViewport({ width: 320, height: 568 }, 'actor-dossier-compact.png');
const report = { desktop, mobile, compact, observed };
const serializedReport = `${JSON.stringify(report, null, 2)}\n`;
await writeFile(`${outputDirectory}/report.json`, serializedReport, 'utf8');
console.log(serializedReport);

if (
  !desktop.equalWidths ||
  !desktop.alignedLeftEdges ||
  !desktop.verticallyOrdered ||
  !desktop.noHorizontalOverflow ||
  !mobile.equalWidths ||
  !mobile.alignedLeftEdges ||
  !mobile.verticallyOrdered ||
  !mobile.noHorizontalOverflow ||
  !compact.equalWidths ||
  !compact.alignedLeftEdges ||
  !compact.verticallyOrdered ||
  !compact.noHorizontalOverflow ||
  observed.consoleErrors.length ||
  observed.pageErrors.length ||
  observed.requestFailures.length ||
  observed.unexpectedApiRequests.length
) {
  process.exitCode = 1;
}

await browser.close();
