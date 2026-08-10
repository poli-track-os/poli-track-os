const MAX_RESPONSE_BYTES = 128 * 1024;
const REFERENCE = /^vault:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/poli-track\/google-drive\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/(pkce|tokens)\/([1-9][0-9]{0,9})$/;

type Fetch = typeof fetch;

export type VaultKvConfig = {
  address: URL;
  token: string;
  namespace?: string;
  mount: string;
  timeoutMilliseconds: number;
};

export type VaultKvReference = {
  mount: string;
  connectorId: string;
  kind: "pkce" | "tokens";
  version: number;
};

function identifier(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) throw new Error("VAULT_KV_CONFIGURATION_INVALID");
  return value;
}

export function vaultKvConfig(get: (name: string) => string | undefined): VaultKvConfig {
  const rawAddress = get("VAULT_ADDR");
  const token = get("VAULT_TOKEN");
  if (!rawAddress || !token || token.length > 16_384 || /[\r\n\0]/.test(token)) {
    throw new Error("VAULT_KV_NOT_CONFIGURED");
  }
  const address = new URL(rawAddress);
  if ((address.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(address.hostname))
      || address.username || address.password || address.pathname !== "/" || address.search || address.hash) {
    throw new Error("VAULT_KV_CONFIGURATION_INVALID");
  }
  const namespace = get("VAULT_NAMESPACE") || undefined;
  if (namespace && (namespace.length > 512 || namespace.trim() !== namespace || /[\r\n\0]/.test(namespace))) {
    throw new Error("VAULT_KV_CONFIGURATION_INVALID");
  }
  return {
    address,
    token,
    namespace,
    mount: identifier(get("VAULT_KV_MOUNT") ?? "secret"),
    timeoutMilliseconds: 10_000,
  };
}

export function parseVaultKvReference(reference: string): VaultKvReference {
  const match = REFERENCE.exec(reference);
  if (!match) throw new Error("VAULT_KV_REFERENCE_INVALID");
  return {
    mount: match[1]!,
    connectorId: match[2]!,
    kind: match[3]! as VaultKvReference["kind"],
    version: Number(match[4]),
  };
}

function safeSecret(secret: Record<string, unknown>): Record<string, unknown> {
  if (!secret || typeof secret !== "object" || Array.isArray(secret)) throw new Error("VAULT_KV_SECRET_INVALID");
  const serialized = JSON.stringify(secret);
  if (serialized.length < 2 || new TextEncoder().encode(serialized).length > 65_536) {
    throw new Error("VAULT_KV_SECRET_INVALID");
  }
  return secret;
}

async function boundedJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error("VAULT_KV_RESPONSE_INVALID");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("VAULT_KV_RESPONSE_INVALID");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error();
    return decoded as Record<string, unknown>;
  } catch {
    throw new Error("VAULT_KV_RESPONSE_INVALID");
  }
}

function path(reference: Pick<VaultKvReference, "connectorId" | "kind">): string {
  return `poli-track/google-drive/${reference.connectorId}/${reference.kind}`;
}

async function request(
  config: VaultKvConfig,
  url: URL,
  init: RequestInit,
  fetcher: Fetch,
  allowEmpty = false,
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  headers.set("x-vault-token", config.token);
  if (config.namespace) headers.set("x-vault-namespace", config.namespace);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMilliseconds);
  try {
    const response = await fetcher(url, { ...init, headers, redirect: "error", signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(response.status === 429 || response.status >= 500
      ? "VAULT_KV_UNAVAILABLE" : "VAULT_KV_REQUEST_DENIED");
    }
    if (allowEmpty && (response.status === 204 || !response.body)) return {};
    const decoded = await boundedJson(response);
    return decoded;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("VAULT_KV_")) throw error;
    throw new Error("VAULT_KV_UNAVAILABLE");
  } finally {
    clearTimeout(timeout);
  }
}

export async function writeVaultKvSecret(
  config: VaultKvConfig,
  connectorId: string,
  kind: VaultKvReference["kind"],
  secret: Record<string, unknown>,
  fetcher: Fetch = fetch,
): Promise<string> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(connectorId)) {
    throw new Error("VAULT_KV_REFERENCE_INVALID");
  }
  const url = new URL(`/v1/${encodeURIComponent(config.mount)}/data/${path({ connectorId, kind })}`, config.address);
  const decoded = await request(config, url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: safeSecret(secret) }),
  }, fetcher);
  const data = decoded.data;
  const version = data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>).version : undefined;
  if (!Number.isSafeInteger(version) || (version as number) < 1 || (version as number) > 2_147_483_647) {
    throw new Error("VAULT_KV_RESPONSE_INVALID");
  }
  return `vault://${config.mount}/${path({ connectorId, kind })}/${String(version)}`;
}

export async function readVaultKvSecret(
  config: VaultKvConfig,
  reference: string,
  fetcher: Fetch = fetch,
): Promise<Record<string, unknown>> {
  const parsed = parseVaultKvReference(reference);
  if (parsed.mount !== config.mount) throw new Error("VAULT_KV_REFERENCE_INVALID");
  const url = new URL(`/v1/${encodeURIComponent(config.mount)}/data/${path(parsed)}`, config.address);
  url.searchParams.set("version", String(parsed.version));
  const decoded = await request(config, url, { method: "GET" }, fetcher);
  const outer = decoded.data;
  const secret = outer && typeof outer === "object" && !Array.isArray(outer)
    ? (outer as Record<string, unknown>).data : undefined;
  if (!secret || typeof secret !== "object" || Array.isArray(secret)) throw new Error("VAULT_KV_RESPONSE_INVALID");
  return safeSecret(secret as Record<string, unknown>);
}

export async function deleteVaultKvSecretVersion(
  config: VaultKvConfig,
  reference: string,
  fetcher: Fetch = fetch,
): Promise<void> {
  const parsed = parseVaultKvReference(reference);
  if (parsed.mount !== config.mount) throw new Error("VAULT_KV_REFERENCE_INVALID");
  const url = new URL(`/v1/${encodeURIComponent(config.mount)}/delete/${path(parsed)}`, config.address);
  await request(config, url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ versions: [parsed.version] }),
  }, fetcher, true);
}
