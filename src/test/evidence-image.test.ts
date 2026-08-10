import { describe, expect, it } from "vitest";
import { decryptSafeEvidenceImage } from "../../supabase/functions/_shared/evidence-image";

const MAGIC = new Uint8Array([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]);
const context = "11111111-1111-4111-8111-111111111111";

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function png(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="),
    (character) => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  let crc = 0xffff_ffff;
  for (let offset = 12; offset < 29; offset += 1) {
    crc ^= bytes[offset];
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb8_8320 : 0);
  }
  view.setUint32(29, (crc ^ 0xffff_ffff) >>> 0);
  return bytes;
}

async function envelope(
  plaintext: Uint8Array<ArrayBuffer>,
  keyBytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM", iv: nonce,
    additionalData: new TextEncoder().encode(`poli-track-evidence-v1\0${context}`),
    tagLength: 128,
  }, key, plaintext));
  const output = new Uint8Array(MAGIC.length + nonce.length + encrypted.length);
  output.set(MAGIC);
  output.set(nonce, MAGIC.length);
  output.set(encrypted, MAGIC.length + nonce.length);
  return output;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (value) => value.toString(16).padStart(2, "0")).join("");
}

describe("verified evidence image decryption", () => {
  it("authenticates the envelope, hash, MIME signature, and safe dimensions", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const plaintext = png(1, 1);
    const result = await decryptSafeEvidenceImage({
      envelope: await envelope(plaintext, key), plaintextKeyBase64: base64(key),
      encryptionContext: context, expectedPlaintextSha256: await sha256(plaintext), mediaType: "image/png",
    });
    expect({ width: result.width, height: result.height, mediaType: result.mediaType, bytes: result.bytes.length })
      .toEqual({ width: 1, height: 1, mediaType: "image/png", bytes: 70 });
  });

  it("fails closed on ciphertext, context, key, and plaintext-receipt substitution", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const safe = png(10, 10);
    const corrupted = await envelope(safe, key);
    corrupted[corrupted.length - 1] ^= 1;
    await expect(decryptSafeEvidenceImage({
      envelope: corrupted, plaintextKeyBase64: base64(key), encryptionContext: context,
      expectedPlaintextSha256: await sha256(safe), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");

    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(safe, key), plaintextKeyBase64: base64(key),
      encryptionContext: "22222222-2222-4222-8222-222222222222",
      expectedPlaintextSha256: await sha256(safe), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");

    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(safe, key), plaintextKeyBase64: base64(crypto.getRandomValues(new Uint8Array(32))),
      encryptionContext: context, expectedPlaintextSha256: await sha256(safe), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");

    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(safe, key), plaintextKeyBase64: base64(key),
      encryptionContext: context, expectedPlaintextSha256: "0".repeat(64), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");
  });

  it("fails closed on malformed image structures and media-type substitution", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const safe = png(10, 10);

    const invalidPng = png(10, 10);
    invalidPng[45] ^= 1;
    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(invalidPng, key), plaintextKeyBase64: base64(key), encryptionContext: context,
      expectedPlaintextSha256: await sha256(invalidPng), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");

    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(safe, key), plaintextKeyBase64: base64(key),
      encryptionContext: context, expectedPlaintextSha256: await sha256(safe), mediaType: "image/jpeg",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");

    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(safe, key), plaintextKeyBase64: base64(key),
      encryptionContext: context, expectedPlaintextSha256: await sha256(safe), mediaType: "text/html",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");

    const badMagic = await envelope(safe, key);
    badMagic[0] ^= 1;
    await expect(decryptSafeEvidenceImage({
      envelope: badMagic, plaintextKeyBase64: base64(key), encryptionContext: context,
      expectedPlaintextSha256: await sha256(safe), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");
  });

  it("fails closed on decompression-risk dimensions", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const huge = png(8192, 8192);
    await expect(decryptSafeEvidenceImage({
      envelope: await envelope(huge, key), plaintextKeyBase64: base64(key), encryptionContext: context,
      expectedPlaintextSha256: await sha256(huge), mediaType: "image/png",
    })).rejects.toThrow("EVIDENCE_IMAGE_UNSAFE");
  });
});
