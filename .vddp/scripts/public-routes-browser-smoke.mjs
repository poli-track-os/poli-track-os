import { pathToFileURL } from 'node:url';

const [modulePath, baseUrl, outputDirectory] = process.argv.slice(2);
if (!modulePath || !baseUrl || !outputDirectory) {
  throw new Error('Usage: public-routes-browser-smoke.mjs <playwright-core> <base-url> <output-directory>');
}

const playwrightModule = await import(pathToFileURL(modulePath).href);
const chromium = playwrightModule.chromium ?? playwrightModule.default?.chromium;
if (!chromium) throw new Error(`The Playwright module at ${modulePath} does not export chromium`);

const routes = [
  '/',
  '/actors',
  '/actors/00000000-0000-0000-0000-000000000001',
  '/explore',
  '/relationships',
  '/proposals',
  '/proposals/00000000-0000-0000-0000-000000000001',
  '/country/ch',
  '/country/ch/party/example',
  '/budgets',
  '/lobby',
  '/influence',
  '/influence/org/00000000-0000-0000-0000-000000000001',
  '/influence/person/00000000-0000-0000-0000-000000000001',
  '/influence/country/ch',
  '/influence/network',
  '/timeline',
  '/sources',
  '/data',
  '/about',
];

const loadingPattern = /(?:^|\s)Loading(?: records| proposals| budget data| events)?(?:\.{3}|…)(?:\s|$)/i;
const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
if (process.env.BROWSER_SUPABASE_URL && process.env.BROWSER_SUPABASE_PUBLISHABLE_KEY) {
  await context.addInitScript(
    (config) => { window.POLI_TRACK_RUNTIME_CONFIG = config; },
    {
      supabaseUrl: process.env.BROWSER_SUPABASE_URL,
      publishableKey: process.env.BROWSER_SUPABASE_PUBLISHABLE_KEY,
    },
  );
}

const report = [];
for (const route of routes) {
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const requestFailures = [];
  const apiResponses = [];
  const httpErrors = [];
  const pendingResponseReads = [];

  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('requestfailed', (request) => requestFailures.push({
    method: request.method(),
    url: request.url(),
    error: request.failure()?.errorText ?? 'unknown',
  }));
  page.on('response', (response) => {
    const request = response.request();
    const url = response.url();
    if (new URL(url).pathname.startsWith('/rest/v1/')) {
      apiResponses.push({ method: request.method(), url, status: response.status() });
    }
    if (response.status() >= 400) {
      pendingResponseReads.push((async () => {
        let body = '';
        try {
          body = (await response.text()).slice(0, 500);
        } catch {
          body = '<unreadable response body>';
        }
        httpErrors.push({ method: request.method(), url, status: response.status(), body });
      })());
    }
  });

  let navigationError = null;
  let status = null;
  try {
    const response = await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
    status = response?.status() ?? null;
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
  } catch (error) {
    navigationError = error instanceof Error ? error.message : String(error);
  }
  await Promise.allSettled(pendingResponseReads);

  const body = await page.locator('body').innerText().catch(() => '');
  const completedFailures = requestFailures.filter((failure) => apiResponses.some((response) => (
    response.method === failure.method
    && response.url === failure.url
    && response.status >= 200
    && response.status < 400
  )));
  const unexpectedFailures = requestFailures.filter((failure) => !completedFailures.includes(failure));
  const safeName = route === '/' ? 'home' : route.slice(1).replaceAll('/', '--');
  await page.screenshot({ path: `${outputDirectory}/${safeName}.png`, fullPage: true });

  report.push({
    route,
    status,
    navigationError,
    settledLoadingText: loadingPattern.test(body),
    body: body.slice(0, 700),
    consoleErrors,
    pageErrors,
    unexpectedFailures,
    completedFailures,
    httpErrors,
    apiResponses,
  });
  await page.close();
}

console.log(JSON.stringify(report, null, 2));
if (report.some((entry) => (
  entry.status !== 200
  || entry.navigationError
  || entry.settledLoadingText
  || entry.consoleErrors.length
  || entry.pageErrors.length
  || entry.unexpectedFailures.length
  || entry.httpErrors.length
))) {
  process.exitCode = 1;
}

await browser.close();
