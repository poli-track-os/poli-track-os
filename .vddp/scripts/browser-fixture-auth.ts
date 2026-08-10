import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { SupabaseClient } from "@supabase/supabase-js";

export type MfaFixtureUser = {
  userId: string;
  email: string;
  password: string;
  totpSecret: string;
};

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`MISSING_${name}`);
  return value;
}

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

function totp(secret: string, timestamp = Date.now()): string {
  const counter = Math.floor(timestamp / 30_000);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeBase32(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

export async function createMfaUser(
  admin: SupabaseClient,
  auth: SupabaseClient,
  label: string,
): Promise<MfaFixtureUser> {
  const suffix = randomBytes(6).toString("hex");
  const email = `browser-${label}-${suffix}@example.test`;
  const password = `Smoke-${randomBytes(24).toString("base64url")}!`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw created.error ?? new Error("AUTH_USER_CREATE_FAILED");
  const session = await auth.auth.signInWithPassword({ email, password });
  if (session.error) throw session.error;
  const enrolled = await auth.auth.mfa.enroll({ factorType: "totp", friendlyName: `${label}-${suffix}` });
  if (enrolled.error) throw enrolled.error;
  const challenge = await auth.auth.mfa.challenge({ factorId: enrolled.data.id });
  if (challenge.error) throw challenge.error;
  const millisecondsIntoWindow = Date.now() % 30_000;
  if (millisecondsIntoWindow > 27_000) {
    await new Promise((resolve) => setTimeout(resolve, 30_500 - millisecondsIntoWindow));
  }
  const verified = await auth.auth.mfa.verify({
    factorId: enrolled.data.id,
    challengeId: challenge.data.id,
    code: totp(enrolled.data.totp.secret),
  });
  if (verified.error) throw verified.error;
  await auth.auth.signOut();
  return {
    userId: created.data.user.id,
    email,
    password,
    totpSecret: enrolled.data.totp.secret,
  };
}

export function sql(query: string): string {
  return execFileSync("docker", [
    "exec", "supabase_db_poli-drive-adversarial", "psql", "-X", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres", "-Atc", query,
  ], { encoding: "utf8" }).trim();
}
