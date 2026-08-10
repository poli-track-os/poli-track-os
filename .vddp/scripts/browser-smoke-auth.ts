import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";

export type BrowserUserFixture = { email: string; password: string; totpSecret: string };

function decodeBase32(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const character of value.replace(/=+$/g, "").toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error("INVALID_TOTP_SECRET");
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
}

function totp(secret: string): string {
  const counter = Math.floor(Date.now() / 30_000);
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeBase32(secret)).update(counterBytes).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

export async function login(
  page: Page,
  user: BrowserUserFixture,
  route: string,
  destinationHeading: string,
): Promise<void> {
  await page.goto(route);
  await page.getByLabel("EMAIL").fill(user.email);
  await page.getByLabel("PASSWORD").fill(user.password);
  await page.getByRole("button", { name: "SIGN IN" }).click();
  await expect(page.getByText(/FIRST FACTOR VERIFIED/)).toBeVisible();
  const millisecondsIntoWindow = Date.now() % 30_000;
  if (millisecondsIntoWindow > 27_000) {
    await page.waitForTimeout(30_500 - millisecondsIntoWindow);
  }
  await page.getByLabel("AUTHENTICATOR CODE").fill(totp(user.totpSecret));
  await page.getByRole("button", { name: "VERIFY MFA" }).click();
  await expect(page.getByRole("heading", { name: destinationHeading, exact: true })).toBeVisible();
}
