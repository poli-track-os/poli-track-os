export type VaultTransitConfig = {
  address: URL;
  token: string;
  namespace?: string;
  mount: string;
  keyName: string;
  timeoutMilliseconds: number;
};

type Fetch = typeof fetch;

function identifier(value: string, maximum: number): string {
  if (!new RegExp(`^[A-Za-z0-9][A-Za-z0-9_-]{0,${maximum - 1}}$`).test(value)) {
    throw new Error("VAULT_CONFIGURATION_INVALID");
  }
  return value;
}

export function vaultTransitConfig(
  get: (name: string) => string | undefined,
): VaultTransitConfig {
  const rawAddress = get("VAULT_ADDR");
  const token = get("VAULT_TOKEN");
  if (!rawAddress || !token || token.length > 16_384 || /[\r\n]/.test(token)) {
    throw new Error("VAULT_NOT_CONFIGURED");
  }
  const address = new URL(rawAddress);
  if ((address.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(address.hostname))
      || address.username || address.password || address.pathname !== "/"
      || address.search || address.hash) {
    throw new Error("VAULT_CONFIGURATION_INVALID");
  }
  const rawNamespace = get("VAULT_NAMESPACE");
  if (rawNamespace && (rawNamespace.length > 512 || rawNamespace.trim() !== rawNamespace
      || Array.from(rawNamespace).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      }))) {
    throw new Error("VAULT_CONFIGURATION_INVALID");
  }
  return {
    address,
    token,
    namespace: rawNamespace || undefined,
    mount: identifier(get("VAULT_TRANSIT_MOUNT") ?? "transit", 64),
    keyName: identifier(get("VAULT_TRANSIT_KEY") ?? "newsroom-evidence", 128),
    timeoutMilliseconds: 10_000,
  };
}

async function boundedJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error("VAULT_INVALID_RESPONSE");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.length;
    if (size > 65_536) {
      await reader.cancel();
      throw new Error("VAULT_INVALID_RESPONSE");
    }
    chunks.push(item.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new Error("VAULT_INVALID_RESPONSE");
  }
}

async function request(
  config: VaultTransitConfig,
  path: string,
  body: Record<string, unknown>,
  fetcher: Fetch,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-vault-token": config.token,
  };
  if (config.namespace) headers["x-vault-namespace"] = config.namespace;
  let response: Response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMilliseconds);
  try {
    response = await fetcher(new URL(path, config.address), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(response.status === 429 || response.status >= 500
        ? "VAULT_UNAVAILABLE" : "VAULT_REQUEST_DENIED");
    }
    const decoded = await boundedJson(response);
    const data = decoded.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("VAULT_INVALID_RESPONSE");
    return data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("VAULT_")) throw error;
    throw new Error("VAULT_UNAVAILABLE");
  } finally {
    clearTimeout(timeout);
  }
}

function plaintextKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error("VAULT_INVALID_RESPONSE");
  }
  let decoded: Uint8Array;
  try {
    decoded = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  } catch {
    throw new Error("VAULT_INVALID_RESPONSE");
  }
  if (decoded.length !== 32) throw new Error("VAULT_INVALID_RESPONSE");
  decoded.fill(0);
  return value;
}

function wrappedKey(value: unknown): string {
  if (typeof value !== "string"
      || value.length < 32 || value.length > 1024
      || !/^vault:v[1-9][0-9]*:[A-Za-z0-9_+/=-]+$/.test(value)) {
    throw new Error("VAULT_INVALID_RESPONSE");
  }
  return value;
}

export async function generateEvidenceDataKey(
  config: VaultTransitConfig,
  fetcher: Fetch = fetch,
): Promise<{ plaintextDataKeyBase64: string; wrappedKeyRef: string }> {
  const data = await request(
    config,
    `/v1/${encodeURIComponent(config.mount)}/datakey/plaintext/${encodeURIComponent(config.keyName)}`,
    { bits: 256 },
    fetcher,
  );
  return {
    plaintextDataKeyBase64: plaintextKey(data.plaintext),
    wrappedKeyRef: wrappedKey(data.ciphertext),
  };
}

export async function decryptEvidenceDataKey(
  config: VaultTransitConfig,
  wrappedKeyRef: string,
  fetcher: Fetch = fetch,
): Promise<string> {
  const data = await request(
    config,
    `/v1/${encodeURIComponent(config.mount)}/decrypt/${encodeURIComponent(config.keyName)}`,
    { ciphertext: wrappedKey(wrappedKeyRef) },
    fetcher,
  );
  return plaintextKey(data.plaintext);
}
