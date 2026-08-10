import { boundedSignal, readBoundedJson } from "./bounded-response.js";
import { WorkerFailure } from "./errors.js";

type Fetch = typeof fetch;

const REFERENCE = /^vault:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/poli-track\/google-drive\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/tokens\/([1-9][0-9]{0,9})$/;

export type StoredDriveTokens = {
  access_token: string;
  refresh_token: string;
  expires_at: string;
  scope: "https://www.googleapis.com/auth/drive.file";
  token_type: "Bearer";
};

type VaultReference = { mount: string; connectorId: string; version: number };

function parseReference(reference: string): VaultReference {
  const match = REFERENCE.exec(reference);
  if (!match) throw new WorkerFailure("DRIVE_CREDENTIAL_REFERENCE_INVALID", "The Drive credential reference was invalid.");
  return { mount: match[1]!, connectorId: match[2]!, version: Number(match[3]) };
}

function opaqueToken(value: unknown): string {
  if (typeof value !== "string" || value.length < 8 || value.length > 16_384 || /[\s\0]/.test(value)) {
    throw new WorkerFailure("DRIVE_CREDENTIAL_INVALID", "The stored Drive credential was invalid.");
  }
  return value;
}

function parseTokens(value: unknown): StoredDriveTokens {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkerFailure("DRIVE_CREDENTIAL_INVALID", "The stored Drive credential was invalid.");
  }
  const item = value as Record<string, unknown>;
  const keys = Object.keys(item).sort();
  const expected = ["access_token", "expires_at", "refresh_token", "scope", "token_type"];
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])
      || item.scope !== "https://www.googleapis.com/auth/drive.file" || item.token_type !== "Bearer"
      || typeof item.expires_at !== "string" || Number.isNaN(Date.parse(item.expires_at))) {
    throw new WorkerFailure("DRIVE_CREDENTIAL_INVALID", "The stored Drive credential was invalid.");
  }
  return {
    access_token: opaqueToken(item.access_token), refresh_token: opaqueToken(item.refresh_token),
    expires_at: item.expires_at, scope: item.scope, token_type: item.token_type,
  };
}

export class VaultKvStore {
  readonly #address: URL;
  readonly #token: string;
  readonly #namespace?: string;
  readonly #mount: string;
  readonly #fetcher: Fetch;

  constructor(options: {
    address: URL;
    token: string;
    namespace?: string;
    mount: string;
    fetcher?: Fetch;
  }) {
    if (options.address.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(options.address.hostname)) {
      throw new Error("VAULT_REQUIRES_HTTPS_OR_LOOPBACK");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(options.mount)) throw new Error("INVALID_VAULT_KV_MOUNT");
    this.#address = options.address;
    this.#token = options.token;
    this.#namespace = options.namespace;
    this.#mount = options.mount;
    this.#fetcher = options.fetcher ?? fetch;
  }

  #headers(content = false): Record<string, string> {
    const headers: Record<string, string> = { accept: "application/json", "x-vault-token": this.#token };
    if (content) headers["content-type"] = "application/json";
    if (this.#namespace) headers["x-vault-namespace"] = this.#namespace;
    return headers;
  }

  async #request(url: URL, init: RequestInit, signal: AbortSignal, allowEmpty = false): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.#fetcher(url, { ...init, redirect: "error", signal: boundedSignal(signal, 10_000) });
    } catch (error) {
      throw new WorkerFailure("VAULT_UNAVAILABLE", "Vault KV was unavailable.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const retryable = response.status === 429 || response.status >= 500;
      throw new WorkerFailure(retryable ? "VAULT_UNAVAILABLE" : "VAULT_REQUEST_DENIED", retryable
        ? "Vault KV was unavailable." : "Vault refused the Drive credential operation.", {
        retryable, retryDelaySeconds: 30,
      });
    }
    if (allowEmpty && (response.status === 204 || !response.body)) return {};
    return readBoundedJson(response, 128 * 1024, "INVALID_VAULT_RESPONSE", "Vault returned an invalid response.");
  }

  async readTokens(reference: string, connectorId: string, signal: AbortSignal): Promise<StoredDriveTokens> {
    const parsed = parseReference(reference);
    if (parsed.mount !== this.#mount || parsed.connectorId !== connectorId) {
      throw new WorkerFailure("DRIVE_CREDENTIAL_REFERENCE_INVALID", "The Drive credential reference was invalid.");
    }
    const url = new URL(
      `/v1/${encodeURIComponent(this.#mount)}/data/poli-track/google-drive/${connectorId}/tokens`,
      this.#address,
    );
    url.searchParams.set("version", String(parsed.version));
    const decoded = await this.#request(url, { method: "GET", headers: this.#headers() }, signal);
    const outer = decoded.data;
    const stored = typeof outer === "object" && outer !== null && !Array.isArray(outer)
      ? (outer as Record<string, unknown>).data : undefined;
    return parseTokens(stored);
  }

  async assertCapabilities(signal: AbortSignal): Promise<void> {
    const probeConnectorId = "00000000-0000-4000-8000-000000000000";
    const dataPath = `${this.#mount}/data/poli-track/google-drive/${probeConnectorId}/tokens`;
    const deletePath = `${this.#mount}/delete/poli-track/google-drive/${probeConnectorId}/tokens`;
    const decoded = await this.#request(new URL("/v1/sys/capabilities-self", this.#address), {
      method: "POST",
      headers: this.#headers(true),
      body: JSON.stringify({ paths: [dataPath, deletePath] }),
    }, signal);
    const permits = (path: string, required: readonly string[]) => {
      const value = decoded[path];
      return Array.isArray(value) && value.every((item) => typeof item === "string")
        && value.length === required.length
        && required.every((capability) => value.includes(capability));
    };
    if (!permits(dataPath, ["create", "read", "update"]) || !permits(deletePath, ["update"])) {
      throw new WorkerFailure(
        "VAULT_REQUEST_DENIED",
        "Vault denied the required Drive credential capabilities.",
      );
    }
  }

  async writeTokens(connectorId: string, tokens: StoredDriveTokens, signal: AbortSignal): Promise<string> {
    if (!REFERENCE.test(`vault://${this.#mount}/poli-track/google-drive/${connectorId}/tokens/1`)) {
      throw new WorkerFailure("DRIVE_CREDENTIAL_REFERENCE_INVALID", "The Drive connector identifier was invalid.");
    }
    const url = new URL(
      `/v1/${encodeURIComponent(this.#mount)}/data/poli-track/google-drive/${connectorId}/tokens`,
      this.#address,
    );
    const decoded = await this.#request(url, {
      method: "POST", headers: this.#headers(true), body: JSON.stringify({ data: parseTokens(tokens) }),
    }, signal);
    const data = decoded.data;
    const version = typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>).version : undefined;
    if (!Number.isSafeInteger(version) || (version as number) < 1 || (version as number) > 2_147_483_647) {
      throw new WorkerFailure("INVALID_VAULT_RESPONSE", "Vault returned an invalid response.");
    }
    return `vault://${this.#mount}/poli-track/google-drive/${connectorId}/tokens/${String(version)}`;
  }

  async deleteVersion(reference: string, connectorId: string, signal: AbortSignal): Promise<void> {
    const parsed = parseReference(reference);
    if (parsed.mount !== this.#mount || parsed.connectorId !== connectorId) {
      throw new WorkerFailure("DRIVE_CREDENTIAL_REFERENCE_INVALID", "The Drive credential reference was invalid.");
    }
    const url = new URL(
      `/v1/${encodeURIComponent(this.#mount)}/delete/poli-track/google-drive/${connectorId}/tokens`,
      this.#address,
    );
    await this.#request(url, {
      method: "POST", headers: this.#headers(true), body: JSON.stringify({ versions: [parsed.version] }),
    }, signal, true);
  }
}
