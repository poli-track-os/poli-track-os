import { pathToFileURL } from 'node:url';

const [modulePath, baseUrl, outputDirectory] = process.argv.slice(2);
if (!modulePath || !baseUrl || !outputDirectory) {
  throw new Error('Usage: public-directory-browser-smoke.mjs <playwright-core> <base-url> <output-directory>');
}

const playwrightModule = await import(pathToFileURL(modulePath).href);
const chromium = playwrightModule.chromium ?? playwrightModule.default?.chromium;
if (!chromium) throw new Error(`The Playwright module at ${modulePath} does not export chromium`);

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const actorSearch = process.env.BROWSER_ACTOR_SEARCH || 'Alice';
const expectedActor = process.env.BROWSER_EXPECT_ACTOR || '';
const expectTruncation = process.env.BROWSER_EXPECT_TRUNCATION === 'true';
const drivePage = process.env.BROWSER_DRIVE_PAGE === 'true';
const fullPageScreenshots = process.env.BROWSER_FULL_PAGE !== 'false';
if (process.env.BROWSER_SUPABASE_URL && process.env.BROWSER_SUPABASE_PUBLISHABLE_KEY) {
  await context.addInitScript(
    (config) => { window.POLI_TRACK_RUNTIME_CONFIG = config; },
    {
      supabaseUrl: process.env.BROWSER_SUPABASE_URL,
      publishableKey: process.env.BROWSER_SUPABASE_PUBLISHABLE_KEY,
    },
  );
}

const page = await context.newPage();
const observed = {
  consoleErrors: [],
  pageErrors: [],
  requestFailures: [],
  errorResponses: [],
  apiResponses: [],
};
page.on('console', (message) => {
  if (message.type() === 'error') observed.consoleErrors.push(message.text());
});
page.on('pageerror', (error) => observed.pageErrors.push(error.message));
page.on('requestfailed', (request) => observed.requestFailures.push({
  method: request.method(),
  url: request.url(),
  error: request.failure()?.errorText ?? 'unknown',
}));
page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.pathname.startsWith('/rest/v1/')) {
    observed.apiResponses.push({ method: response.request().method(), path: `${url.pathname}${url.search}`, status: response.status() });
  }
  if (response.status() >= 400) observed.errorResponses.push({ path: url.pathname, status: response.status() });
});

await page.goto(`${baseUrl}/actors`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'ALL ACTORS' }).waitFor();
await page.waitForLoadState('networkidle');
if (expectTruncation) {
  await page.getByText(/Directory navigation shows the first 100,000 matches/).waitFor();
}
await page.screenshot({ path: `${outputDirectory}/actors-initial.png`, fullPage: fullPageScreenshots });
if (drivePage) {
  await Promise.all([
    page.waitForResponse((response) => (
      new URL(response.url()).pathname === '/rest/v1/rpc/get_public_politician_directory'
      && response.request().postData()?.includes('"p_offset":60')
    )),
    page.getByRole('button', { name: 'NEXT →' }).click(),
  ]);
  await page.getByText('PAGE 2 OF 1667').waitFor();
  await page.waitForLoadState('networkidle');
}
const actorsInitialCalls = observed.apiResponses.length;
await page.getByRole('searchbox', { name: 'Filter actors', exact: true }).fill(actorSearch);
if (expectedActor) await page.getByText(expectedActor, { exact: true }).waitFor();
else await page.getByText('No tracked actors match these filters.').waitFor();
await page.waitForLoadState('networkidle');
const actorsSearchCalls = observed.apiResponses.length - actorsInitialCalls;
await page.screenshot({ path: `${outputDirectory}/actors.png`, fullPage: fullPageScreenshots });

const beforeExplore = observed.apiResponses.length;
await page.goto(`${baseUrl}/explore`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'EXPLORE THE WORLD' }).waitFor();
await page.waitForLoadState('networkidle');
const exploreCalls = observed.apiResponses.length - beforeExplore;
await page.screenshot({ path: `${outputDirectory}/explore.png`, fullPage: fullPageScreenshots });

const beforeRelationships = observed.apiResponses.length;
await page.goto(`${baseUrl}/relationships`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'RELATIONSHIPS' }).waitFor();
await page.waitForLoadState('networkidle');
const clusterCalls = observed.apiResponses.length - beforeRelationships;

const beforeConnections = observed.apiResponses.length;
await Promise.all([
  page.waitForResponse((response) => new URL(response.url()).pathname === '/rest/v1/rpc/get_public_party_groups'),
  page.getByRole('button', { name: 'CONNECTIONS' }).click(),
]);
await page.getByText(/Matching labels do not by themselves prove organizational coordination/).waitFor();
await page.waitForLoadState('networkidle');
const connectionCalls = observed.apiResponses.length - beforeConnections;

const beforeTree = observed.apiResponses.length;
await Promise.all([
  page.waitForResponse((response) => new URL(response.url()).pathname === '/rest/v1/rpc/get_public_country_stats'),
  page.getByRole('button', { name: 'TREE' }).click(),
]);
await page.getByText(/sampled politician/).waitFor();
await page.waitForLoadState('networkidle');
const treeCalls = observed.apiResponses.length - beforeTree;
await page.screenshot({ path: `${outputDirectory}/relationships-tree.png`, fullPage: fullPageScreenshots });

const beforeInfluence = observed.apiResponses.length;
await Promise.all([
  page.waitForResponse((response) => new URL(response.url()).pathname === '/rest/v1/influence_contacts'),
  page.waitForResponse((response) => new URL(response.url()).pathname === '/rest/v1/influence_money'),
  page.waitForResponse((response) => new URL(response.url()).pathname === '/rest/v1/company_officers'),
  page.getByRole('button', { name: 'INFLUENCE' }).click(),
]);
await page.getByRole('note').filter({ hasText: 'Beneficial-ownership conclusions are excluded until independently reviewed and published.' }).waitFor();
await page.waitForLoadState('networkidle');
const influenceCalls = observed.apiResponses.length - beforeInfluence;
await page.screenshot({ path: `${outputDirectory}/relationships-influence.png`, fullPage: fullPageScreenshots });

const directWideReads = observed.apiResponses.filter(({ path }) => (
  path.startsWith('/rest/v1/politicians?') ||
  path.startsWith('/rest/v1/politician_positions?')
));
const reviewGatedReads = observed.apiResponses.filter(({ path }) => (
  path.startsWith('/rest/v1/beneficial_ownership?') ||
  path.startsWith('/rest/v1/politician_associations?')
));
const report = {
  actorsInitialCalls,
  actorsSearchCalls,
  exploreCalls,
  clusterCalls,
  connectionCalls,
  treeCalls,
  influenceCalls,
  directWideReads,
  reviewGatedReads,
  ...observed,
};
console.log(JSON.stringify(report, null, 2));

if (
  actorsInitialCalls !== (drivePage ? 3 : 2) ||
  actorsSearchCalls !== 1 ||
  exploreCalls !== 2 ||
  clusterCalls !== 1 ||
  connectionCalls !== 1 ||
  treeCalls !== 1 ||
  influenceCalls !== 3 ||
  directWideReads.length ||
  reviewGatedReads.length ||
  observed.consoleErrors.length ||
  observed.pageErrors.length ||
  observed.requestFailures.length ||
  observed.errorResponses.length
) {
  process.exitCode = 1;
}

await browser.close();
