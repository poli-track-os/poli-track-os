import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { login, type BrowserUserFixture } from "./browser-smoke-auth.ts";

type Fixture = {
  owner: BrowserUserFixture;
  investigationId: string;
  evidenceVersionId: string;
  diagramId: string;
};

const fixture = JSON.parse(readFileSync("/tmp/diagram-image-browser-fixture.json", "utf8")) as Fixture;
const route = `http://127.0.0.1:4174/newsroom/investigations/${fixture.investigationId}/canvas?diagram=${fixture.diagramId}`;

function writeRuntime(runtime: unknown): void {
  writeFileSync("/tmp/diagram-image-browser-runtime.json", JSON.stringify(runtime, null, 2), { mode: 0o600 });
  chmodSync("/tmp/diagram-image-browser-runtime.json", 0o600);
}

async function expectCanaryRendered(page: Parameters<typeof login>[0]): Promise<void> {
  await expect.poll(() => page.locator(".excalidraw canvas").evaluateAll((nodes) => nodes.some((node) => {
    const canvas = node as HTMLCanvasElement;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context || canvas.width < 1 || canvas.height < 1) return false;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    let blue = 0;
    for (let offset = 0; offset < pixels.length; offset += 16) {
      const r = pixels[offset];
      const g = pixels[offset + 1];
      const b = pixels[offset + 2];
      if (r > 150 && r > g * 1.8 && r > b * 1.3) red += 1;
      if (b > 140 && b > r * 1.3 && b > g * 1.3) blue += 1;
    }
    return red > 100 && blue > 100;
  })), { message: "verified red/blue evidence pixels should be rendered" }).toBe(true);
}

test("editor attaches, saves, reloads, and exports a verified evidence image", async ({ page }) => {
  const runtime = { responses: [] as Array<{
    action: string; status: number; contentType: string; mediaType: string;
    evidenceVersionId: string; sha256: string; contentLength: string;
    cacheControl: string; contentTypeOptions: string;
  }>, errors: [] as string[] };
  page.on("pageerror", (error) => runtime.errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") runtime.errors.push(message.text()); });
  page.on("response", (response) => {
    if (!response.url().includes("/functions/v1/newsroom")) return;
    let action = "unknown";
    try { action = JSON.parse(response.request().postData() ?? "{}").action ?? "unknown"; } catch { /* bounded metadata only */ }
    runtime.responses.push({
      action,
      status: response.status(),
      contentType: response.headers()["content-type"] ?? "",
      mediaType: response.headers()["x-evidence-media-type"] ?? "",
      evidenceVersionId: response.headers()["x-evidence-version-id"] ?? "",
      sha256: response.headers()["x-content-sha256"] ?? "",
      contentLength: response.headers()["content-length"] ?? "",
      cacheControl: response.headers()["cache-control"] ?? "",
      contentTypeOptions: response.headers()["x-content-type-options"] ?? "",
    });
  });

  await page.setViewportSize({ width: 1440, height: 1100 });
  await login(page, fixture.owner, route, "VISUAL WORKSPACE");
  const versionLabel = page.getByText(/^V\d+$/, { exact: true }).first();
  await expect(versionLabel).toBeVisible();
  const initialVersion = Number((await versionLabel.textContent())?.slice(1));
  expect(Number.isSafeInteger(initialVersion) && initialVersion > 0).toBe(true);
  const savedVersion = initialVersion + 1;
  await page.getByRole("button", { name: "REFRESH VERIFIED IMAGES" }).click();
  await expect(page.getByRole("status")).toContainText("Loaded 1 verified evidence image");
  const attachedResponse = page.waitForResponse((response) => response.url().includes("/functions/v1/newsroom")
    && response.request().postData()?.includes('"diagram_image_get"') === true);
  await page.getByRole("button", { name: /ATTACH · Verified filing image canary/ }).click();
  await attachedResponse;
  writeRuntime(runtime);
  await expect(page.getByRole("status")).toContainText("Attached verified evidence");
  await expectCanaryRendered(page);
  await page.screenshot({ path: "/tmp/diagram-image-attached.png" });
  chmodSync("/tmp/diagram-image-attached.png", 0o600);
  await page.getByRole("button", { name: "SAVE VERSION" }).click();
  await expect(page.getByRole("status")).toContainText(`Saved version ${savedVersion}`);
  const hydrationPromise = page.waitForResponse((response) => response.url().includes("/functions/v1/newsroom")
    && response.request().postData()?.includes('"diagram_image_get"') === true && response.status() === 200);
  await page.reload();
  await expect(page.getByText(`V${savedVersion}`, { exact: true })).toBeVisible();
  await hydrationPromise;
  await expectCanaryRendered(page);
  await page.screenshot({ path: "/tmp/diagram-image-reloaded.png" });
  chmodSync("/tmp/diagram-image-reloaded.png", 0o600);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "SAVED SVG" }).click();
  const download = await downloadPromise;
  await download.saveAs("/tmp/diagram-image-export.svg");
  chmodSync("/tmp/diagram-image-export.svg", 0o600);
  const svg = readFileSync("/tmp/diagram-image-export.svg", "utf8");
  expect(svg).toMatch(/<image[^>]+href="data:image\/png;base64,/);
  expect(svg).not.toMatch(/<script|<iframe|javascript:/i);
  expect(runtime.responses.filter((item) => item.action === "diagram_image_get" && item.status === 200)
    .every((item) => item.contentType.startsWith("application/octet-stream")
      && item.mediaType === "image/png"
      && item.evidenceVersionId === fixture.evidenceVersionId
      && /^[0-9a-f]{64}$/.test(item.sha256)
      && Number(item.contentLength) > 0
      && item.cacheControl === "no-store"
      && item.contentTypeOptions === "nosniff")).toBe(true);
  expect(runtime.errors).toEqual([]);
  writeRuntime(runtime);
});
