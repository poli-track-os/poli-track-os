import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { login, type BrowserUserFixture } from "./browser-smoke-auth.ts";

type Fixture = {
  owner: BrowserUserFixture;
  reviewer: BrowserUserFixture;
  investigationId: string;
  changesetId: string;
  preview: { canonical_version: number };
};

const fixture = JSON.parse(readFileSync("/tmp/publication-browser-fixture.json", "utf8")) as Fixture;
const route = `http://127.0.0.1:4174/newsroom/investigations/${fixture.investigationId}/publish`;
const runtimeEvidence: Record<string, unknown> = {
  investigation_id: fixture.investigationId,
  changeset_id: fixture.changesetId,
  edge_responses: [] as Array<{ action: string; status: number }>,
  console_errors: [] as string[],
  page_errors: [] as string[],
};

test.describe.configure({ mode: "serial" });

test("reviewer inspects the exact evidence and records one decision", async ({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "error") (runtimeEvidence.console_errors as string[]).push(message.text());
  });
  page.on("pageerror", (error) => (runtimeEvidence.page_errors as string[]).push(error.message));
  page.on("response", async (response) => {
    if (!response.url().endsWith("/functions/v1/newsroom")) return;
    const request = response.request();
    let action = "unknown";
    try { action = (JSON.parse(request.postData() ?? "{}") as { action?: string }).action ?? "unknown"; } catch { /* no secret data retained */ }
    (runtimeEvidence.edge_responses as Array<{ action: string; status: number }>).push({ action, status: response.status() });
  });

  await login(page, fixture.reviewer, route, "PUBLICATION");
  await expect(page.getByRole("heading", { name: "INDEPENDENT REVIEW QUEUE (1)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "AUTHOR A CHANGESET" })).toHaveCount(0);
  await page.screenshot({ path: "/tmp/publication-reviewer-queue.png", fullPage: true });

  await page.getByRole("button", { name: "INSPECT BEFORE REVIEW" }).click();
  const inspected = page.getByLabel("INSPECTED CHANGESET");
  await expect(inspected).toContainText("Verified appointment register");
  await expect(inspected).toContainText("APPOINTMENT-42");
  await expect(inspected).toContainText("official_registry");
  await page.getByLabel("REVIEW NOTES Review official appointment").fill(
    "I checked the exact verified source, record identifier, rendering, and locator.",
  );
  await page.screenshot({ path: "/tmp/publication-reviewer-inspected.png", fullPage: true });
  await page.getByRole("button", { name: "APPROVE EXACT PREVIEW" }).click();
  await expect(page.getByRole("status")).toContainText("Independent review recorded: approve");
  await expect(page.getByText("You already recorded a decision for this exact preview hash.")).toBeVisible();
  await expect(page.getByLabel("REVIEW NOTES Review official appointment")).toBeDisabled();
  await page.screenshot({ path: "/tmp/publication-reviewer-approved.png", fullPage: true });
});

test("owner inspects the reviewed hash and publishes the canonical version", async ({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "error") (runtimeEvidence.console_errors as string[]).push(message.text());
  });
  page.on("pageerror", (error) => (runtimeEvidence.page_errors as string[]).push(error.message));
  page.on("response", async (response) => {
    if (!response.url().endsWith("/functions/v1/newsroom")) return;
    const request = response.request();
    let action = "unknown";
    try { action = (JSON.parse(request.postData() ?? "{}") as { action?: string }).action ?? "unknown"; } catch { /* no secret data retained */ }
    (runtimeEvidence.edge_responses as Array<{ action: string; status: number }>).push({ action, status: response.status() });
  });

  await login(page, fixture.owner, route, "PUBLICATION");
  await expect(page.getByRole("heading", { name: "AUTHOR A CHANGESET" })).toBeVisible();
  const changesetSection = page.getByRole("heading", { name: "CASE CHANGESETS (1)" }).locator("..");
  const publish = changesetSection.getByRole("button", { name: "PUBLISH EXACT PREVIEW" });
  await expect(publish).toBeDisabled();
  await changesetSection.getByRole("button", { name: "INSPECT" }).click();
  await expect(page.getByLabel("INSPECTED CHANGESET")).toContainText("Riley Reviewer · APPROVE");
  await expect(publish).toBeEnabled();
  await page.screenshot({ path: "/tmp/publication-owner-ready.png", fullPage: true });
  page.once("dialog", (dialog) => dialog.accept());
  await publish.click();
  const expectedCanonicalVersion = fixture.preview.canonical_version + 1;
  await expect(page.getByRole("status")).toContainText(
    `Canonical version ${expectedCanonicalVersion} published as Alex Publisher`,
  );
  await expect(changesetSection.getByText("PUBLISHED", { exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/publication-owner-published.png", fullPage: true });

  runtimeEvidence.final_status = "published";
  runtimeEvidence.publisher = "Alex Publisher";
  runtimeEvidence.canonical_version = expectedCanonicalVersion;
  writeFileSync("/tmp/publication-browser-runtime.json", JSON.stringify(runtimeEvidence, null, 2));
  expect(runtimeEvidence.console_errors).toEqual([]);
  expect(runtimeEvidence.page_errors).toEqual([]);
  expect((runtimeEvidence.edge_responses as Array<{ status: number }>).every((item) => item.status === 200)).toBe(true);
});
