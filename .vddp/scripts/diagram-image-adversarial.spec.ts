import { createHash, randomUUID } from "node:crypto";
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
const routeUrl = `http://127.0.0.1:4174/newsroom/investigations/${fixture.investigationId}/canvas?diagram=${fixture.diagramId}`;

test("the browser rejects substituted image receipts and enforces the live binary contract", async ({ page }) => {
  type Mutation = "none" | "version" | "digest" | "dimensions" | "media";
  let mutation: Mutation = "none";
  let imageResponses = 0;
  let liveReceipt: Record<string, string> = {};
  await page.route("**/functions/v1/newsroom", async (route) => {
    let action = "";
    try { action = JSON.parse(route.request().postData() ?? "{}").action ?? ""; } catch { /* not an action envelope */ }
    if (action !== "diagram_image_get") return route.continue();
    const upstream = await route.fetch();
    const body = await upstream.body();
    const headers = { ...upstream.headers() };
    liveReceipt = {
      ...headers,
      body_sha256: createHash("sha256").update(body).digest("hex"),
    };
    if (mutation === "version") headers["x-evidence-version-id"] = randomUUID();
    if (mutation === "digest") headers["x-content-sha256"] = "0".repeat(64);
    if (mutation === "dimensions") headers["x-image-width"] = "159";
    if (mutation === "media") headers["x-evidence-media-type"] = "text/html";
    imageResponses += 1;
    return route.fulfill({ response: upstream, headers, body });
  });

  await login(page, fixture.owner, routeUrl, "VISUAL WORKSPACE");
  await expect.poll(() => imageResponses).toBeGreaterThan(0);
  expect(liveReceipt).toMatchObject({
    "cache-control": "no-store",
    "content-disposition": "inline",
    "content-security-policy": "default-src 'none'; sandbox",
    "content-type": "application/octet-stream",
    "x-content-type-options": "nosniff",
    "x-evidence-media-type": "image/png",
    "x-evidence-version-id": fixture.evidenceVersionId,
  });
  expect(liveReceipt["x-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);
  expect(liveReceipt.body_sha256).toBe(liveReceipt["x-content-sha256"]);
  expect(Number(liveReceipt["content-length"])).toBeGreaterThan(0);
  expect(Number(liveReceipt["x-image-width"])).toBe(160);
  expect(Number(liveReceipt["x-image-height"])).toBe(100);
  expect(liveReceipt["access-control-expose-headers"]).toContain("X-Evidence-Version-Id");

  mutation = "version";
  await page.reload();
  await expect(page.getByRole("status")).toContainText("verified image response was invalid", { ignoreCase: true });

  mutation = "dimensions";
  await page.reload();
  await expect(page.getByRole("status")).toContainText("dimensions did not match", { ignoreCase: true });

  mutation = "digest";
  await page.reload();
  await expect(page.getByRole("status")).toContainText("verified image response was invalid", { ignoreCase: true });

  mutation = "media";
  await page.reload();
  await expect(page.getByRole("status")).toContainText("verified image response was invalid", { ignoreCase: true });

  writeFileSync("/tmp/diagram-image-adversarial-runtime.json", JSON.stringify({
    image_responses: imageResponses,
    live_receipt: liveReceipt,
    rejected_mutations: ["version", "dimensions", "digest", "media"],
  }, null, 2), { mode: 0o600 });
  chmodSync("/tmp/diagram-image-adversarial-runtime.json", 0o600);
});
