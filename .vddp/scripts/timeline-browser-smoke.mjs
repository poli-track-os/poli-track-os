import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const [modulePath, baseUrl, outputDirectory] = process.argv.slice(2);
if (!modulePath || !baseUrl || !outputDirectory) {
  throw new Error('Usage: timeline-browser-smoke.mjs <playwright-core> <base-url> <output-directory>');
}
if (!process.env.BROWSER_SUPABASE_URL || !process.env.BROWSER_SUPABASE_PUBLISHABLE_KEY) {
  throw new Error('BROWSER_SUPABASE_URL and BROWSER_SUPABASE_PUBLISHABLE_KEY are required');
}

fs.mkdirSync(outputDirectory, { recursive: true });
const playwrightModule = await import(pathToFileURL(modulePath).href);
const chromium = playwrightModule.chromium ?? playwrightModule.default?.chromium;
if (!chromium) throw new Error('Playwright module does not export chromium');

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await context.addInitScript(
  (config) => { window.POLI_TRACK_RUNTIME_CONFIG = config; },
  {
    supabaseUrl: process.env.BROWSER_SUPABASE_URL,
    publishableKey: process.env.BROWSER_SUPABASE_PUBLISHABLE_KEY,
  },
);

const page = await context.newPage();
const observed = { consoleErrors: [], pageErrors: [], requestFailures: [], httpErrors: [], apiResponses: [] };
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
  const url = response.url();
  if (new URL(url).pathname.startsWith('/rest/v1/')) {
    observed.apiResponses.push({ method: response.request().method(), url, status: response.status() });
  }
  if (response.status() >= 400) observed.httpErrors.push({ url, status: response.status() });
});

const response = await page.goto(`${baseUrl}/timeline`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'EVENT TIMELINE' }).waitFor();
await page.waitForLoadState('networkidle');
await page.getByText(/total events\./).waitFor();

const initialBody = await page.locator('body').innerText();
const totalMatch = initialBody.match(/([\d,]+) total events\./);
const totalEvents = Number((totalMatch?.[1] ?? '').replaceAll(',', ''));
const eventRows = page.locator('.divide-y.divide-border > div');
const initialCount = await eventRows.count();
const firstTitle = await eventRows.first().locator('.font-bold.text-sm').innerText();
const firstActor = await eventRows.first().getByRole('link').first().innerText();
const firstSourceHref = await eventRows.first().getByRole('link', { name: 'source →' }).getAttribute('href');
await page.screenshot({ path: `${outputDirectory}/timeline-populated.png`, fullPage: true });

const sourceSelect = page.locator('label', { hasText: 'SOURCE' }).locator('..').locator('select');
const countrySelect = page.locator('label', { hasText: 'COUNTRY' }).locator('..').locator('select');
const typeSelect = page.locator('label', { hasText: 'EVENT TYPE' }).locator('..').locator('select');
await sourceSelect.selectOption('parliamentary_record');
await countrySelect.selectOption('CZ');
await typeSelect.selectOption('legislation_sponsored');
await page.waitForLoadState('networkidle');
await page.waitForTimeout(250);
const filteredUrl = page.url();
const filteredCount = await eventRows.count();
const filteredBody = await page.locator('body').innerText();
await page.screenshot({ path: `${outputDirectory}/timeline-filtered.png`, fullPage: true });

const report = {
  status: response?.status() ?? null,
  initial: {
    totalEvents,
    rowCount: initialCount,
    firstTitle,
    firstActor,
    firstSourceHref,
    pageLabel: (initialBody.match(/page \d+ \/ \d+/) ?? [null])[0],
  },
  filtered: {
    url: filteredUrl,
    rowCount: filteredCount,
    hasNoEvents: filteredBody.includes('No events match.'),
    pageLabel: (filteredBody.match(/page \d+ \/ \d+/) ?? [null])[0],
  },
  observed,
};
console.log(JSON.stringify(report, null, 2));

if (
  report.status !== 200
  || !Number.isSafeInteger(report.initial.totalEvents)
  || report.initial.totalEvents < 81_744
  || report.initial.rowCount !== 100
  || !report.initial.firstTitle
  || !report.initial.firstActor
  || !report.initial.firstSourceHref?.startsWith('https://www.europarl.europa.eu/')
  || !report.filtered.url.includes('source=parliamentary_record')
  || !report.filtered.url.includes('country=CZ')
  || !report.filtered.url.includes('type=legislation_sponsored')
  || report.filtered.rowCount < 1
  || report.filtered.hasNoEvents
  || observed.consoleErrors.length
  || observed.pageErrors.length
  || observed.requestFailures.length
  || observed.httpErrors.length
) process.exitCode = 1;

await browser.close();
