import { pathToFileURL } from 'node:url';

const [modulePath, baseUrl, screenshotPath] = process.argv.slice(2);
if (!modulePath || !baseUrl || !screenshotPath) {
  throw new Error('Usage: populated-country-browser-smoke.mjs <playwright-core> <base-url> <screenshot-path>');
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
const page = await context.newPage();
const observed = {
  consoleErrors: [],
  pageErrors: [],
  requestFailures: [],
  errorResponses: [],
  externalRequests: [],
};

page.on('console', (message) => {
  if (message.type() === 'error') observed.consoleErrors.push(message.text());
});
page.on('pageerror', (error) => observed.pageErrors.push(error.message));
page.on('request', (request) => {
  const url = new URL(request.url());
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === 'localhost';
  if (url.origin !== new URL(baseUrl).origin && !isLoopback) {
    observed.externalRequests.push({ method: request.method(), url: request.url() });
  }
});
page.on('requestfailed', (request) => observed.requestFailures.push({
  method: request.method(),
  url: request.url(),
  error: request.failure()?.errorText ?? 'unknown',
}));
page.on('response', (response) => {
  if (response.status() >= 400) {
    observed.errorResponses.push({ status: response.status(), url: response.url() });
  }
});

const response = await page.goto(`${baseUrl}/country/us`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'UNITED STATES' }).waitFor();
await page.getByText('2004', { exact: true }).first().waitFor();
const disclosure = page.getByText(/this node tracks 2004 actors/i);
await disclosure.waitFor();
const directoryLink = page.getByRole('link', { name: /OPEN COMPLETE COUNTRY DIRECTORY/i });
await directoryLink.waitFor();
await page.waitForLoadState('networkidle');
await page.screenshot({ path: screenshotPath, fullPage: true });

const completedFailures = observed.requestFailures.filter((failure) => failure.url.startsWith(`${baseUrl}/rest/v1/`));
const report = {
  status: response?.status() ?? null,
  heading: await page.getByRole('heading', { name: 'UNITED STATES' }).innerText(),
  trackedActorCount: await page.getByText('2004', { exact: true }).first().innerText(),
  loadedActorDisclosure: await disclosure.innerText(),
  directoryHref: await directoryLink.getAttribute('href'),
  bodyExcerpt: (await page.locator('body').innerText()).slice(0, 2_000),
  ...observed,
};
console.log(JSON.stringify(report, null, 2));

if (
  report.status !== 200
  || report.directoryHref !== '/actors?country=us'
  || observed.consoleErrors.length
  || observed.pageErrors.length
  || observed.errorResponses.length
  || observed.externalRequests.length
  || observed.requestFailures.length !== completedFailures.length
) {
  process.exitCode = 1;
}

await browser.close();
