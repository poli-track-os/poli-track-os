import { pathToFileURL } from "node:url";

const [modulePath, baseUrl, outputDirectory] = process.argv.slice(2);
if (!modulePath || !baseUrl || !outputDirectory) {
  throw new Error("Usage: final-browser-smoke.mjs <playwright-core> <base-url> <output-directory>");
}

const playwrightModule = await import(pathToFileURL(modulePath).href);
const chromium = playwrightModule.chromium ?? playwrightModule.default?.chromium;
if (!chromium) {
  throw new Error(`The Playwright module at ${modulePath} does not export chromium`);
}
const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox"],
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
const page = await context.newPage();

function observe(targetPage) {
  const result = { consoleErrors: [], pageErrors: [], requestFailures: [], errorResponses: [], apiResponses: [], requestedPaths: [] };
  targetPage.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text());
  });
  targetPage.on("pageerror", (error) => result.pageErrors.push(error.message));
  targetPage.on("request", (request) => {
    const url = new URL(request.url());
    result.requestedPaths.push(`${url.origin}${url.pathname}`);
  });
  targetPage.on("requestfailed", (request) => {
    const url = new URL(request.url());
    result.requestFailures.push({
      method: request.method(),
      path: `${url.origin}${url.pathname}${url.search}`,
      error: request.failure()?.errorText ?? "unknown",
    });
  });
  targetPage.on("response", (response) => {
    const request = response.request();
    const url = new URL(response.url());
    if (url.pathname.startsWith("/rest/v1/")) {
      result.apiResponses.push({ method: request.method(), path: `${url.origin}${url.pathname}${url.search}`, status: response.status() });
    }
    if (response.status() >= 400) {
      result.errorResponses.push({ path: `${url.origin}${url.pathname}`, status: response.status() });
    }
  });
  return result;
}

const rootObserved = observe(page);

const rootResponse = await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
await page.getByRole("heading", { name: "RECENTLY UPDATED" }).waitFor();
await page.waitForLoadState("networkidle");
await page.waitForTimeout(2_000);
const root = {
  status: rootResponse?.status() ?? null,
  title: await page.title(),
  h1: await page.locator("h1").first().innerText(),
  h2: await page.locator("h2").allInnerTexts(),
  bodyExcerpt: (await page.locator("body").innerText()).slice(0, 1_500),
  loadedCanvasChunk: rootObserved.requestedPaths.some((path) => path.includes("NewsroomCanvas")),
};
await page.screenshot({ path: `${outputDirectory}/final-public-home.png`, fullPage: true });

const initialApiResponseCount = rootObserved.apiResponses.length;
await page.getByPlaceholder("Search politicians, proposals, countries...").fill("Alice");
await page.getByText("NO MATCHES").waitFor();
const search = {
  initialApiResponseCount,
  searchApiResponseCount: rootObserved.apiResponses.length - initialApiResponseCount,
};

const beforeSyntaxSearch = rootObserved.apiResponses.length;
await page.getByPlaceholder("Search politicians, proposals, countries...").fill("A%_");
await page.getByText("NO MATCHES").waitFor();
search.syntaxSearchApiResponseCount = rootObserved.apiResponses.length - beforeSyntaxSearch;

const beforeRapidSearch = rootObserved.apiResponses.length;
await page.getByPlaceholder("Search politicians, proposals, countries...").fill("Alpha");
await page.getByPlaceholder("Search politicians, proposals, countries...").fill("Bravo");
await page.getByText("NO MATCHES").waitFor();
search.rapidSearchApiResponseCount = rootObserved.apiResponses.length - beforeRapidSearch;

const privatePage = await context.newPage();
const privateObserved = observe(privatePage);
const privateResponse = await privatePage.goto(`${baseUrl}/newsroom/investigations/00000000-0000-4000-8000-000000000001/canvas`, {
  waitUntil: "domcontentloaded",
});
await privatePage.getByRole("heading", { name: "PRIVATE NEWSROOM" }).waitFor();
await privatePage.waitForLoadState("networkidle");
const privateGate = {
  status: privateResponse?.status() ?? null,
  heading: await privatePage.getByRole("heading", { name: "PRIVATE NEWSROOM" }).innerText(),
  alert: await privatePage.getByRole("alert").innerText(),
  bodyExcerpt: (await privatePage.locator("body").innerText()).slice(0, 1_000),
  calledPrivateApi: privateObserved.requestedPaths.some((path) => path.includes("/functions/v1/newsroom")),
  loadedCanvasChunk: privateObserved.requestedPaths.some((path) => path.includes("NewsroomCanvas")),
};
await privatePage.screenshot({ path: `${outputDirectory}/final-private-gate.png`, fullPage: true });

function summarizeObserved(observed) {
  const completedFailures = observed.requestFailures.filter((failure) =>
    observed.apiResponses.some((response) =>
      response.method === failure.method && response.path === failure.path && response.status >= 200 && response.status < 400,
    ),
  );
  return {
    consoleErrors: observed.consoleErrors,
    pageErrors: observed.pageErrors,
    requestFailures: observed.requestFailures,
    completedFailures,
    unexpectedFailures: observed.requestFailures.filter((failure) => !completedFailures.includes(failure)),
    errorResponses: observed.errorResponses,
    apiResponses: observed.apiResponses,
    requestCount: observed.requestedPaths.length,
  };
}

const rootSummary = summarizeObserved(rootObserved);
const privateSummary = summarizeObserved(privateObserved);
const report = {
  root,
  search,
  privateGate,
  rootObserved: rootSummary,
  privateObserved: privateSummary,
};
console.log(JSON.stringify(report, null, 2));

if (
  root.status !== 200 ||
  root.title !== "Poli Track | EU Political Data Explorer" ||
  root.h1 !== "POLI·TRACK" ||
  root.loadedCanvasChunk ||
  search.initialApiResponseCount !== 4 ||
  search.searchApiResponseCount !== 4 ||
  search.syntaxSearchApiResponseCount !== 4 ||
  search.rapidSearchApiResponseCount !== 4 ||
  privateGate.status !== 200 ||
  privateGate.calledPrivateApi ||
  privateGate.loadedCanvasChunk ||
  !privateGate.alert.includes("disabled until the owner configures the SSO provider") ||
  rootSummary.consoleErrors.length ||
  rootSummary.pageErrors.length ||
  rootSummary.unexpectedFailures.length ||
  rootSummary.errorResponses.length ||
  privateSummary.consoleErrors.length ||
  privateSummary.pageErrors.length ||
  privateSummary.unexpectedFailures.length ||
  privateSummary.errorResponses.length
) {
  process.exitCode = 1;
}

await browser.close();
