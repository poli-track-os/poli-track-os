import { createHash, randomBytes } from "node:crypto";
import type { DeviceState } from "./device.js";
import { signCompanionPayload } from "./device.js";

type CompanionAction = "pair_complete" | "auth_check" | "lease" | "context" | "start" | "heartbeat" | "complete" | "fail";

function endpointUrl(endpoint: string): URL {
  const url = new URL(endpoint);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "localhost";
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
      || url.username || url.password || url.search || url.hash
      || url.pathname !== "/functions/v1/companion") {
    throw new Error("INVALID_COMPANION_ENDPOINT");
  }
  return url;
}

export class CompanionClient {
  readonly #endpoint: URL;
  readonly #device: DeviceState;
  readonly #deviceId: string;
  readonly #fetch: typeof fetch;

  constructor(endpoint: string, device: DeviceState, fetchImplementation: typeof fetch = fetch) {
    if (!device.device_id) throw new Error("DEVICE_NOT_PAIRED");
    this.#endpoint = endpointUrl(endpoint);
    this.#device = device;
    this.#deviceId = device.device_id;
    this.#fetch = fetchImplementation;
  }

  async call<T>(action: CompanionAction, input: Record<string, unknown>): Promise<T | null> {
    const body = JSON.stringify({ action, input });
    const signedAt = new Date().toISOString();
    const nonce = randomBytes(32).toString("base64url");
    const bodySha256 = createHash("sha256").update(body, "utf8").digest("hex");
    const payload = new TextEncoder().encode([
      "poli-companion-v1", "POST", this.#endpoint.pathname,
      signedAt, nonce, bodySha256,
    ].join("\n"));
    const response = await this.#fetch(this.#endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-poli-device-id": this.#deviceId,
        "x-poli-signed-at": signedAt,
        "x-poli-nonce": nonce,
        "x-poli-signature": signCompanionPayload(this.#device, payload),
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await response.text();
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      throw new Error("INVALID_COMPANION_RESPONSE");
    }
    if (!response.ok) {
      const code = decoded && typeof decoded === "object" && "error" in decoded
        && decoded.error && typeof decoded.error === "object" && "code" in decoded.error
        ? String(decoded.error.code) : "COMPANION_REQUEST_FAILED";
      throw new Error(code);
    }
    if (decoded !== null && (!decoded || typeof decoded !== "object" || Array.isArray(decoded))) {
      throw new Error("INVALID_COMPANION_RESPONSE");
    }
    return decoded as T | null;
  }
}

export async function completePairing(options: {
  endpoint: string;
  state: DeviceState;
  deviceId: string;
  pairingCode: string;
  fetchImplementation?: typeof fetch;
}): Promise<Record<string, unknown>> {
  const state = { ...options.state, device_id: options.deviceId };
  const client = new CompanionClient(options.endpoint, state, options.fetchImplementation);
  let result: Record<string, unknown> | null;
  try {
    result = await client.call<Record<string, unknown>>("pair_complete", {
      pairing_code: options.pairingCode,
      device_id: options.deviceId,
      fingerprint: state.fingerprint,
    });
  } catch (pairingError) {
    try {
      const active = await client.call<Record<string, unknown>>("auth_check", {});
      if (active?.active === true && active.device_id === options.deviceId) return active;
    } catch {
      // Preserve the pairing failure. A retry with the same one-use browser
      // response remains safe if the activation did not commit remotely.
    }
    throw pairingError;
  }
  if (!result || result.status !== "active" || result.device_id !== options.deviceId) {
    throw new Error("PAIRING_COMPLETION_INVALID");
  }
  return result;
}
