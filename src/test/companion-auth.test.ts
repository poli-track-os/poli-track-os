import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  companionSigningPayload,
  devicePublicKeyFingerprint,
  sha256Hex,
  verifyCompanionSignature,
} from "../../supabase/functions/_shared/companion-auth";

function base64url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

describe("companion request authentication", () => {
  it("verifies an exact Ed25519 request and rejects body or path substitution", async () => {
    const pair = generateKeyPairSync("ed25519");
    const spki = pair.publicKey.export({ type: "spki", format: "der" });
    const requestPublicKey = `ed25519-spki:${base64url(spki)}`;
    const body = new TextEncoder().encode('{"action":"lease","input":{}}');
    const bodySha256 = await sha256Hex(body);
    const payload = companionSigningPayload({
      method: "POST", pathname: "/functions/v1/companion",
      signedAt: "2026-08-03T12:00:00.000Z", nonce: "N".repeat(32), bodySha256,
    });
    const signature = base64url(sign(null, payload, pair.privateKey));
    await expect(verifyCompanionSignature({ requestPublicKey, signatureBase64Url: signature, payload }))
      .resolves.toBe(true);
    const changed = companionSigningPayload({
      method: "POST", pathname: "/functions/v1/companion",
      signedAt: "2026-08-03T12:00:00.000Z", nonce: "N".repeat(32),
      bodySha256: await sha256Hex(new TextEncoder().encode('{"action":"lease","input":{"changed":true}}')),
    });
    await expect(verifyCompanionSignature({ requestPublicKey, signatureBase64Url: signature, payload: changed }))
      .resolves.toBe(false);
    expect(() => companionSigningPayload({
      method: "POST", pathname: "/functions/v1/newsroom",
      signedAt: "2026-08-03T12:00:00.000Z", nonce: "N".repeat(32), bodySha256,
    })).toThrow("INVALID_COMPANION_SIGNATURE_INPUT");
  });

  it("derives the displayed fingerprint from the exact imported public key", async () => {
    const pair = generateKeyPairSync("ed25519");
    const spki = pair.publicKey.export({ type: "spki", format: "der" });
    const requestPublicKey = `ed25519-spki:${base64url(spki)}`;
    await expect(devicePublicKeyFingerprint(requestPublicKey)).resolves.toBe(await sha256Hex(spki));
    await expect(devicePublicKeyFingerprint("ed25519-spki:not-canonical=")).rejects
      .toThrow("INVALID_DEVICE_PUBLIC_KEY");
  });
});
