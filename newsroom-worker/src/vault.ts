import type { KeyUnwrapper } from "./contracts.js";
import { WorkerFailure } from "./errors.js";

export async function assertVaultHealth(address: URL, signal: AbortSignal): Promise<void> {
  const url = new URL("/v1/sys/health?standbyok=true&perfstandbyok=true", address);
  let response: Response;
  try {
    response = await fetch(url, { method: "GET", redirect: "error", signal });
  } catch (error) {
    throw new WorkerFailure("VAULT_UNAVAILABLE", "Vault Transit was unavailable.", {
      retryable: true, retryDelaySeconds: 30, cause: error,
    });
  }
  await response.body?.cancel();
  if (!response.ok) {
    throw new WorkerFailure("VAULT_UNAVAILABLE", "Vault Transit was unavailable.", {
      retryable: true, retryDelaySeconds: 30,
    });
  }
}

async function boundedText(response: Response, maximumBytes = 65_536): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > maximumBytes) throw new WorkerFailure("VAULT_RESPONSE_TOO_LARGE", "Vault returned an oversized response.");
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new WorkerFailure("INVALID_VAULT_RESPONSE", "Vault returned invalid response encoding.", { cause: error });
  }
}

export class VaultTransitKeyUnwrapper implements KeyUnwrapper {
  readonly #address: URL;
  readonly #token: string;
  readonly #namespace?: string;
  readonly #mount: string;
  readonly #keyName: string;

  constructor(options: { address: URL; token: string; namespace?: string; mount: string; keyName: string }) {
    if (options.address.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(options.address.hostname)) {
      throw new Error("VAULT_REQUIRES_HTTPS_OR_LOOPBACK");
    }
    this.#address = options.address;
    this.#token = options.token;
    this.#namespace = options.namespace;
    this.#mount = options.mount;
    this.#keyName = options.keyName;
  }

  async unwrap(wrappedKey: string, signal: AbortSignal): Promise<Buffer> {
    if (!/^vault:v[1-9][0-9]*:[A-Za-z0-9_+/=-]{16,960}$/.test(wrappedKey)) {
      throw new WorkerFailure("INVALID_WRAPPED_KEY", "The evidence data-key envelope was invalid.");
    }
    const url = new URL(
      `/v1/${encodeURIComponent(this.#mount)}/decrypt/${encodeURIComponent(this.#keyName)}`,
      this.#address,
    );
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-vault-token": this.#token,
    };
    if (this.#namespace) headers["x-vault-namespace"] = this.#namespace;
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ ciphertext: wrappedKey }),
        redirect: "error",
        signal,
      });
    } catch (error) {
      throw new WorkerFailure("VAULT_UNAVAILABLE", "Vault Transit was unavailable.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    }
    const body = await boundedText(response);
    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      throw new WorkerFailure(retryable ? "VAULT_UNAVAILABLE" : "VAULT_DECRYPT_DENIED", retryable
        ? "Vault Transit was unavailable."
        : "Vault refused to decrypt the evidence data key.", { retryable, retryDelaySeconds: 30 });
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(body);
    } catch (error) {
      throw new WorkerFailure("INVALID_VAULT_RESPONSE", "Vault returned invalid JSON.", { cause: error });
    }
    const plaintext = (decoded as { data?: { plaintext?: unknown } })?.data?.plaintext;
    if (typeof plaintext !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(plaintext)) {
      throw new WorkerFailure("INVALID_VAULT_RESPONSE", "Vault did not return a data key.");
    }
    const key = Buffer.from(plaintext, "base64");
    if (key.length !== 32) {
      key.fill(0);
      throw new WorkerFailure("INVALID_VAULT_KEY_LENGTH", "Vault returned an invalid evidence data key.");
    }
    return key;
  }
}
