import {
  googleDriveOAuthConfig,
  refreshGoogleDriveToken,
  type GoogleDriveOAuthConfig,
  type GoogleDriveTokens,
} from "./google-drive-oauth.ts";
import {
  deleteVaultKvSecretVersion,
  readVaultKvSecret,
  vaultKvConfig,
  writeVaultKvSecret,
  type VaultKvConfig,
} from "./vault-kv.ts";

type Fetch = typeof fetch;

type StoredGoogleDriveTokens = {
  access_token: string;
  refresh_token: string;
  expires_at: string;
  scope: "https://www.googleapis.com/auth/drive.file";
  token_type: "Bearer";
};

function opaqueToken(value: unknown): string {
  if (typeof value !== "string" || value.length < 8 || value.length > 16_384 || /[\s\0]/.test(value)) {
    throw new Error("GOOGLE_DRIVE_STORED_TOKEN_INVALID");
  }
  return value;
}

export function storedGoogleDriveTokens(tokens: GoogleDriveTokens): StoredGoogleDriveTokens {
  return {
    access_token: opaqueToken(tokens.accessToken),
    refresh_token: opaqueToken(tokens.refreshToken),
    expires_at: tokens.expiresAt,
    scope: tokens.scope,
    token_type: "Bearer",
  };
}

function parseStoredGoogleDriveTokens(value: Record<string, unknown>): StoredGoogleDriveTokens {
  const keys = Object.keys(value).sort();
  const expected = ["access_token", "expires_at", "refresh_token", "scope", "token_type"];
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])
      || value.scope !== "https://www.googleapis.com/auth/drive.file" || value.token_type !== "Bearer"
      || typeof value.expires_at !== "string" || Number.isNaN(Date.parse(value.expires_at))) {
    throw new Error("GOOGLE_DRIVE_STORED_TOKEN_INVALID");
  }
  return {
    access_token: opaqueToken(value.access_token),
    refresh_token: opaqueToken(value.refresh_token),
    expires_at: value.expires_at,
    scope: value.scope,
    token_type: value.token_type,
  };
}

export function googleDriveSecretConfigs(get: (name: string) => string | undefined): {
  oauth: GoogleDriveOAuthConfig;
  vault: VaultKvConfig;
} {
  return { oauth: googleDriveOAuthConfig(get), vault: vaultKvConfig(get) };
}

export async function currentGoogleDriveAccessToken(options: {
  connectorId: string;
  secretReference: string;
  oauth: GoogleDriveOAuthConfig;
  vault: VaultKvConfig;
  rotateReference: (oldReference: string, newReference: string) => Promise<void>;
  fetcher?: Fetch;
  now?: number;
}): Promise<{ accessToken: string; secretReference: string }> {
  const fetcher = options.fetcher ?? fetch;
  const stored = parseStoredGoogleDriveTokens(
    await readVaultKvSecret(options.vault, options.secretReference, fetcher),
  );
  if (Date.parse(stored.expires_at) > (options.now ?? Date.now()) + 60_000) {
    return { accessToken: stored.access_token, secretReference: options.secretReference };
  }
  const refreshed = await refreshGoogleDriveToken(options.oauth, stored.refresh_token, fetcher);
  const nextReference = await writeVaultKvSecret(options.vault, options.connectorId, "tokens", {
    access_token: refreshed.accessToken,
    refresh_token: stored.refresh_token,
    expires_at: refreshed.expiresAt,
    scope: refreshed.scope,
    token_type: "Bearer",
  }, fetcher);
  try {
    await options.rotateReference(options.secretReference, nextReference);
  } catch (error) {
    await deleteVaultKvSecretVersion(options.vault, nextReference, fetcher).catch(() => undefined);
    throw error;
  }
  await deleteVaultKvSecretVersion(options.vault, options.secretReference, fetcher).catch(() => undefined);
  return { accessToken: refreshed.accessToken, secretReference: nextReference };
}
