import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  encryptServerSearchableEvidence,
  resolveEvidenceMediaType,
  type EvidenceKeyPreparation,
} from "@/lib/newsroom-evidence";
import {
  decryptEvidenceDataKey,
  generateEvidenceDataKey,
  vaultTransitConfig,
} from "../../supabase/functions/_shared/vault-transit";

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => reader.result instanceof ArrayBuffer
      ? resolve(reader.result) : reject(new Error("blob read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

describe("server-searchable evidence envelope", () => {
  it("encrypts bytes locally in the worker-compatible authenticated format", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const preparation: EvidenceKeyPreparation = {
      allocation_id: crypto.randomUUID(),
      encryption_context: crypto.randomUUID(),
      envelope_format: "poli-aes256-gcm-v1",
      wrapped_key_ref: `vault:v1:${"A".repeat(48)}`,
      plaintext_data_key_base64: base64(key),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const plaintext = "Official filing\nExample Person is an officer of Example Company.\n";
    const encrypted = await encryptServerSearchableEvidence(
      new Blob([plaintext], { type: "text/plain" }), preparation,
    );
    const envelope = new Uint8Array(await blobBytes(encrypted.ciphertext));
    expect(Array.from(envelope.slice(0, 8))).toEqual([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]);
    const decryptKey = await crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["decrypt"]);
    const restored = await crypto.subtle.decrypt({
      name: "AES-GCM",
      iv: envelope.slice(8, 20),
      additionalData: new TextEncoder().encode(`poli-track-evidence-v1\0${preparation.encryption_context}`),
      tagLength: 128,
    }, decryptKey, envelope.slice(20));
    expect(new TextDecoder().decode(restored)).toBe(plaintext);
    expect(encrypted.derivation).toEqual({
      key_allocation_id: preparation.allocation_id,
      envelope_format: preparation.envelope_format,
      envelope_context: preparation.encryption_context,
    });
    expect(encrypted.sizeBytes).toBe(envelope.byteLength);
    expect(encrypted.plaintextSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(encrypted.ciphertextSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(preparation.plaintext_data_key_base64).toBe("");
  });

  it("hands the browser envelope to the actual production worker decoder", async () => {
    const workerModulePath = "../../newsroom-worker/src/evidence-envelope.ts";
    const { decryptEvidenceEnvelope } = await import(/* @vite-ignore */ workerModulePath) as {
      decryptEvidenceEnvelope: (options: {
        inputPath: string; outputPath: string; key: Buffer; encryptionContext: string;
        maximumPlaintextBytes: number; signal: AbortSignal;
      }) => Promise<{ plaintextSha256: string; plaintextSizeBytes: number }>;
    };
    const key = crypto.getRandomValues(new Uint8Array(32));
    const preparation: EvidenceKeyPreparation = {
      allocation_id: crypto.randomUUID(), encryption_context: crypto.randomUUID(),
      envelope_format: "poli-aes256-gcm-v1", wrapped_key_ref: `vault:v1:${"D".repeat(48)}`,
      plaintext_data_key_base64: base64(key),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const plaintext = "Official filing\nExample Person is an officer of Example Company.\n";
    const encrypted = await encryptServerSearchableEvidence(new Blob([plaintext]), preparation);
    const directory = await mkdtemp(path.join(os.tmpdir(), "poli-browser-worker-"));
    const inputPath = path.join(directory, "artifact.encrypted");
    const outputPath = path.join(directory, "artifact.plaintext");
    try {
      await writeFile(inputPath, Buffer.from(await blobBytes(encrypted.ciphertext)));
      const decoded = await decryptEvidenceEnvelope({
        inputPath, outputPath, key: Buffer.from(key),
        encryptionContext: preparation.encryption_context,
        maximumPlaintextBytes: 1024,
        signal: new AbortController().signal,
      });
      expect(await readFile(outputPath, "utf8")).toBe(plaintext);
      expect(decoded.plaintextSha256).toBe(encrypted.plaintextSha256);
      expect(decoded.plaintextSizeBytes).toBe(new TextEncoder().encode(plaintext).byteLength);
    } finally {
      key.fill(0);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects empty browser evidence before allocating an envelope", async () => {
    const preparation: EvidenceKeyPreparation = {
      allocation_id: crypto.randomUUID(), encryption_context: crypto.randomUUID(),
      envelope_format: "poli-aes256-gcm-v1", wrapped_key_ref: `vault:v1:${"B".repeat(48)}`,
      plaintext_data_key_base64: base64(new Uint8Array(32)),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    await expect(encryptServerSearchableEvidence(new Blob([]), preparation))
      .rejects.toThrow(/Browser encryption accepts files up to 50 MiB/);
  });

  it("clears decoded key material when reading the selected file fails", async () => {
    const preparation: EvidenceKeyPreparation = {
      allocation_id: crypto.randomUUID(), encryption_context: crypto.randomUUID(),
      envelope_format: "poli-aes256-gcm-v1", wrapped_key_ref: `vault:v1:${"B".repeat(48)}`,
      plaintext_data_key_base64: base64(new Uint8Array(32)),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const unreadable = { size: 10, arrayBuffer: () => Promise.reject(new Error("device disappeared")) } as Blob;
    await expect(encryptServerSearchableEvidence(unreadable, preparation)).rejects.toThrow("device disappeared");
    expect(preparation.plaintext_data_key_base64).toBe("");
  });

  it("normalizes only media types the worker can independently validate", () => {
    expect(resolveEvidenceMediaType({ name: "filing.md", type: "" })).toBe("text/markdown");
    expect(resolveEvidenceMediaType({ name: "REGISTER.JSON", type: "application/json; charset=utf-8" }))
      .toBe("application/json");
    expect(() => resolveEvidenceMediaType({ name: "archive.zip", type: "application/zip" }))
      .toThrow(/UTF-8 text, Markdown, CSV, JSON, PDF, PNG, JPEG, or WebP/);
  });
});

describe("Vault Transit key preparation", () => {
  it("uses datakey/plaintext and decrypt endpoints without sending evidence", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const requests: Array<{ url: string; body: unknown; token: string | null }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input), body: JSON.parse(String(init?.body)),
        token: new Headers(init?.headers).get("x-vault-token"),
      });
      return new Response(JSON.stringify({ data: {
        plaintext: base64(key), ciphertext: `vault:v1:${"C".repeat(48)}`,
      } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const values: Record<string, string> = {
      VAULT_ADDR: "https://vault.example.test", VAULT_TOKEN: "vault-secret",
      VAULT_TRANSIT_MOUNT: "transit", VAULT_TRANSIT_KEY: "newsroom-evidence",
    };
    const config = vaultTransitConfig((name) => values[name]);
    const generated = await generateEvidenceDataKey(config, fetcher);
    const decrypted = await decryptEvidenceDataKey(config, generated.wrappedKeyRef, fetcher);
    expect(decrypted).toBe(base64(key));
    expect(requests).toEqual([
      {
        url: "https://vault.example.test/v1/transit/datakey/plaintext/newsroom-evidence",
        body: { bits: 256 }, token: "vault-secret",
      },
      {
        url: "https://vault.example.test/v1/transit/decrypt/newsroom-evidence",
        body: { ciphertext: `vault:v1:${"C".repeat(48)}` }, token: "vault-secret",
      },
    ]);
    expect(JSON.stringify(requests)).not.toMatch(/Official filing|Example Person|evidence bytes/);
  });

  it("classifies an unavailable Vault from status without parsing an attacker-controlled body", async () => {
    const values: Record<string, string> = {
      VAULT_ADDR: "https://vault.example.test", VAULT_TOKEN: "vault-secret",
      VAULT_TRANSIT_MOUNT: "transit", VAULT_TRANSIT_KEY: "newsroom-evidence",
    };
    const config = vaultTransitConfig((name) => values[name]);
    const fetcher: typeof fetch = async () => new Response("not-json", { status: 503 });
    await expect(generateEvidenceDataKey(config, fetcher)).rejects.toThrow("VAULT_UNAVAILABLE");
  });

  it("rejects ambiguous Vault endpoints and header control characters", () => {
    const base = { VAULT_TOKEN: "vault-secret" };
    expect(() => vaultTransitConfig((name) => ({ ...base, VAULT_ADDR: "https://vault.example.test/proxy" })[name]))
      .toThrow("VAULT_CONFIGURATION_INVALID");
    expect(() => vaultTransitConfig((name) => ({
      ...base, VAULT_ADDR: "https://vault.example.test", VAULT_NAMESPACE: "team\nother",
    })[name])).toThrow("VAULT_CONFIGURATION_INVALID");
  });

  it("keeps plaintext key preparation out of both MCP tool surfaces", () => {
    for (const relativePath of ["supabase/functions/mcp/newsroom.ts", "mcp-server/src/tools/newsroom.ts"]) {
      const source = fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
      expect(source).not.toContain("evidence_key_prepare");
      expect(source).not.toContain("plaintext_data_key_base64");
    }
  });
});
