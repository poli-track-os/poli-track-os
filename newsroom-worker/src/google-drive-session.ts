import { boundedSignal, readBoundedJson } from "./bounded-response.js";
import type { DriveCredentialContext, DriveWorkerQueue, WorkerLease } from "./contracts.js";
import { WorkerFailure } from "./errors.js";
import { VaultKvStore, type StoredDriveTokens } from "./vault-kv.js";

type Fetch = typeof fetch;
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

function opaqueToken(value: unknown): string {
  if (typeof value !== "string" || value.length < 8 || value.length > 16_384 || /[\s\0]/.test(value)) {
    throw new WorkerFailure("DRIVE_TOKEN_RESPONSE_INVALID", "Google returned an invalid Drive token response.");
  }
  return value;
}

export class GoogleDriveCredentialSession {
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #tokenEndpoint: URL;
  readonly #vault: VaultKvStore;
  readonly #queue: DriveWorkerQueue;
  readonly #fetcher: Fetch;
  readonly #now: () => number;

  constructor(options: {
    clientId: string;
    clientSecret: string;
    vault: VaultKvStore;
    queue: DriveWorkerQueue;
    tokenEndpoint?: URL;
    fetcher?: Fetch;
    now?: () => number;
  }) {
    if (options.clientId.length < 8 || options.clientId.length > 512 || /[\s\0]/.test(options.clientId)
        || options.clientSecret.length < 8 || options.clientSecret.length > 16_384 || /[\r\n\0]/.test(options.clientSecret)) {
      throw new Error("INVALID_GOOGLE_DRIVE_OAUTH_CONFIGURATION");
    }
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#tokenEndpoint = options.tokenEndpoint ?? new URL("https://oauth2.googleapis.com/token");
    this.#vault = options.vault;
    this.#queue = options.queue;
    this.#fetcher = options.fetcher ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  async accessToken(lease: WorkerLease, context: DriveCredentialContext, signal: AbortSignal): Promise<string> {
    const stored = await this.#vault.readTokens(context.secret_reference, context.connector_id, signal);
    if (Date.parse(stored.expires_at) > this.#now() + 60_000) return stored.access_token;
    const refreshed = await this.#refresh(stored.refresh_token, signal);
    const next: StoredDriveTokens = {
      access_token: refreshed.accessToken,
      refresh_token: stored.refresh_token,
      expires_at: new Date(this.#now() + refreshed.expiresInSeconds * 1000).toISOString(),
      scope: DRIVE_FILE_SCOPE,
      token_type: "Bearer",
    };
    const nextReference = await this.#vault.writeTokens(context.connector_id, next, signal);
    try {
      await this.#queue.rotateDriveSecret(
        lease, context.connector_id, context.secret_reference, nextReference,
      );
    } catch (error) {
      await this.#vault.deleteVersion(nextReference, context.connector_id, signal).catch(() => undefined);
      throw new WorkerFailure(
        "DRIVE_SECRET_ROTATION_CONFLICT",
        "The Drive credential changed while this worker attempt was refreshing it.",
        { retryable: true, retryDelaySeconds: 5, cause: error },
      );
    }
    await this.#vault.deleteVersion(context.secret_reference, context.connector_id, signal).catch(() => undefined);
    return refreshed.accessToken;
  }

  async #refresh(refreshToken: string, signal: AbortSignal): Promise<{
    accessToken: string; expiresInSeconds: number;
  }> {
    let response: Response;
    try {
      response = await this.#fetcher(this.#tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          client_id: this.#clientId,
          client_secret: this.#clientSecret,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        }).toString(),
        redirect: "error",
        signal: boundedSignal(signal, 10_000),
      });
    } catch (error) {
      throw new WorkerFailure("DRIVE_OAUTH_UNAVAILABLE", "Google OAuth was unavailable.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    }
    const body = await readBoundedJson(
      response, 128 * 1024, "DRIVE_TOKEN_RESPONSE_INVALID", "Google returned an invalid Drive token response.",
    );
    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      throw new WorkerFailure(retryable ? "DRIVE_OAUTH_UNAVAILABLE" : "DRIVE_REFRESH_DENIED", retryable
        ? "Google OAuth was unavailable." : "Google refused the Drive credential refresh.", {
        retryable, retryDelaySeconds: 30,
      });
    }
    const expires = body.expires_in;
    if (body.token_type !== "Bearer" || body.scope !== DRIVE_FILE_SCOPE
        || !Number.isSafeInteger(expires) || (expires as number) < 60 || (expires as number) > 86_400) {
      throw new WorkerFailure("DRIVE_TOKEN_RESPONSE_INVALID", "Google returned an invalid Drive token response.");
    }
    return { accessToken: opaqueToken(body.access_token), expiresInSeconds: expires as number };
  }
}
