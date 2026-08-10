import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { login, type BrowserUserFixture } from "./browser-smoke-auth.ts";

type Fixture = {
  owner: BrowserUserFixture;
  ownerSubject: string;
  investigationId: string;
  diagramId: string;
  e2eeInvestigationId: string;
  e2eeDiagramId: string;
};

const fixture = JSON.parse(readFileSync("/tmp/diagram-browser-fixture.json", "utf8")) as Fixture;
const route = `http://127.0.0.1:4174/newsroom/investigations/${fixture.investigationId}/canvas?diagram=${fixture.diagramId}`;
const e2eeRoute = `http://127.0.0.1:4174/newsroom/investigations/${fixture.e2eeInvestigationId}/canvas?diagram=${fixture.e2eeDiagramId}`;
const runtime: Record<string, unknown> = {
  investigation_id: fixture.investigationId,
  diagram_id: fixture.diagramId,
  edge_responses: [] as Array<{ action: string; status: number }>,
  console_errors: [] as string[],
  page_errors: [] as string[],
};

function createConflictCopy() {
  const query = `SELECT public.newsroom_diagram_save(
    '${fixture.ownerSubject}', 'local-newsroom-browser', '${fixture.diagramId}', 1,
    (SELECT scene_json FROM public.investigation_diagram_versions
     WHERE diagram_id = '${fixture.diagramId}' AND version = 2),
    NULL, 'diagram-browser-conflict-1', 'diagram-browser-conflict'
  )`;
  const result = execFileSync("docker", [
    "exec", "supabase_db_poli-drive-adversarial", "psql", "-X", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres", "-Atc", query,
  ], { encoding: "utf8" });
  expect(JSON.parse(result).conflict_copy).toBe(true);
}

test("editor draws, saves, exports, inspects a conflict, and keeps E2EE local", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  page.on("console", (message) => {
    if (message.type() === "error") (runtime.console_errors as string[]).push(message.text());
  });
  page.on("pageerror", (error) => (runtime.page_errors as string[]).push(error.message));
  page.on("response", (response) => {
    if (!response.url().endsWith("/functions/v1/newsroom")) return;
    let action = "unknown";
    try {
      action = (JSON.parse(response.request().postData() ?? "{}") as { action?: string }).action ?? "unknown";
    } catch { /* only action/status metadata is retained */ }
    (runtime.edge_responses as Array<{ action: string; status: number }>).push({ action, status: response.status() });
  });

  await login(page, fixture.owner, route, "VISUAL WORKSPACE");
  await expect(page.locator(".excalidraw")).toBeVisible();
  await page.screenshot({ path: "/tmp/diagram-browser-initial.png" });

  await page.getByRole("radio", { name: "Rectangle" }).locator("..").click();
  const canvas = page.locator("canvas.interactive").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("EXCALIDRAW_CANVAS_NOT_MEASURABLE");
  await page.mouse.move(box.x + 220, box.y + 180);
  await page.mouse.down();
  await page.mouse.move(box.x + 620, box.y + 430, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("radio", { name: "Text" }).locator("..").click();
  await page.mouse.click(box.x + 300, box.y + 280);
  const textEditor = page.locator("textarea.excalidraw-wysiwyg");
  await expect(textEditor).toBeVisible();
  await textEditor.fill("Verified ownership link");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "SAVE VERSION" }).click();
  await expect(page.getByRole("status")).toContainText("Saved version 2");
  await expect(page.getByText("V2", { exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/diagram-browser-saved.png" });

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "SAVED SVG" }).click();
  const download = await downloadPromise;
  await download.saveAs("/tmp/diagram-browser-export.svg");
  await expect(page.getByRole("status")).toContainText("Downloaded saved version 2");
  const svg = readFileSync("/tmp/diagram-browser-export.svg", "utf8");
  expect(svg).toContain("Verified ownership link");
  expect(svg).not.toMatch(/<script|<iframe|javascript:/i);

  createConflictCopy();
  await page.reload();
  await expect(page.getByText("V2 · CONFLICT", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /VERSION 3 · BASE 1/ }).click();
  await expect(page.getByRole("status")).toContainText("Inspecting immutable conflict copy version 3");
  await expect(page.getByRole("button", { name: "SAVE VERSION" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "SAVED SVG" })).toBeDisabled();
  await page.screenshot({ path: "/tmp/diagram-browser-conflict.png" });
  await page.getByRole("button", { name: "RETURN TO ACCEPTED VERSION" }).click();
  await expect(page.getByRole("status")).toContainText("Returned to accepted version 2");

  await page.goto(e2eeRoute);
  await expect(page.getByRole("heading", { name: "OPEN IN THE LOCAL COMPANION" })).toBeVisible();
  await expect(page.getByRole("button", { name: "SAVED SVG" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "SAVED PNG" })).toBeDisabled();
  await expect(page.locator(".excalidraw")).toHaveCount(0);
  await page.screenshot({ path: "/tmp/diagram-browser-e2ee.png" });

  runtime.final_status = "saved_exported_conflict_inspected_e2ee_blocked";
  runtime.svg_bytes = Buffer.byteLength(svg);
  writeFileSync("/tmp/diagram-browser-runtime.json", JSON.stringify(runtime, null, 2));
  expect(runtime.console_errors).toEqual([]);
  expect(runtime.page_errors).toEqual([]);
  expect((runtime.edge_responses as Array<{ status: number }>).every((item) => item.status === 200)).toBe(true);
});
