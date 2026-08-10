const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const DRIVE_FILES_ENDPOINT = "https://www.googleapis.com/drive/v3/files/";
const DRIVE_ABOUT_ENDPOINT = "https://www.googleapis.com/drive/v3/about";
const MAX_PROVIDER_RESPONSE_BYTES = 256 * 1024;

type Fetch = typeof fetch;

export type GoogleDriveOAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: URL;
  pickerApiKey: string;
  pickerAppId: string;
  timeoutMilliseconds: number;
};

export type GoogleDriveTokens = {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  expiresAt: string;
  scope: typeof DRIVE_FILE_SCOPE;
};

export type GoogleDriveSelectedFile = {
  id: string;
  name: string;
  mimeType: string;
  version: string;
  modifiedTime: string;
  sizeBytes?: number;
  webViewLink: string;
};

function requiredSecret(value: string | undefined, code: string): string {
  if (!value || value.length > 16_384 || /[\r\n\0]/.test(value)) throw new Error(code);
  return value;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function exactHttpsUrl(value: string | undefined): URL {
  if (!value) throw new Error("GOOGLE_DRIVE_OAUTH_CONFIGURATION_INVALID");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("GOOGLE_DRIVE_OAUTH_CONFIGURATION_INVALID");
  }
  return url;
}

export function googleDriveOAuthConfig(get: (name: string) => string | undefined): GoogleDriveOAuthConfig {
  const clientId = requiredSecret(get("GOOGLE_DRIVE_CLIENT_ID"), "GOOGLE_DRIVE_OAUTH_NOT_CONFIGURED");
  const clientSecret = requiredSecret(get("GOOGLE_DRIVE_CLIENT_SECRET"), "GOOGLE_DRIVE_OAUTH_NOT_CONFIGURED");
  const pickerApiKey = requiredSecret(get("GOOGLE_DRIVE_API_KEY"), "GOOGLE_DRIVE_PICKER_NOT_CONFIGURED");
  const pickerAppId = requiredSecret(get("GOOGLE_DRIVE_APP_ID"), "GOOGLE_DRIVE_PICKER_NOT_CONFIGURED");
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)
      || !/^[0-9]{6,32}$/.test(pickerAppId)) {
    throw new Error("GOOGLE_DRIVE_OAUTH_CONFIGURATION_INVALID");
  }
  return {
    clientId,
    clientSecret,
    redirectUri: exactHttpsUrl(get("GOOGLE_DRIVE_OAUTH_REDIRECT_URI")),
    pickerApiKey,
    pickerAppId,
    timeoutMilliseconds: 10_000,
  };
}

export async function generateGoogleDrivePkce(): Promise<{ verifier: string; challenge: string }> {
  const random = crypto.getRandomValues(new Uint8Array(64));
  const verifier = base64Url(random);
  random.fill(0);
  const challenge = await googleDrivePkceChallenge(verifier);
  return { verifier, challenge };
}

export async function googleDrivePkceChallenge(verifier: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new Error("GOOGLE_DRIVE_OAUTH_MATERIAL_INVALID");
  }
  return base64Url(new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ));
}

export async function deriveGoogleDrivePkce(
  secret: string,
  binding: string,
): Promise<{ verifier: string; challenge: string }> {
  if (secret.length < 32 || secret.length > 512 || /[\r\n\0]/.test(secret)
      || binding.length < 16 || binding.length > 2048 || /[\r\n\0]/.test(binding)) {
    throw new Error("GOOGLE_DRIVE_PKCE_CONFIGURATION_INVALID");
  }
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(binding)));
  const verifier = base64Url(signature);
  signature.fill(0);
  const challenge = await googleDrivePkceChallenge(verifier);
  return { verifier, challenge };
}

export function buildGoogleDriveAuthorizationUrl(
  config: GoogleDriveOAuthConfig,
  state: string,
  challenge: string,
): URL {
  if (!/^[0-9a-f]{64}$/.test(state) || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    throw new Error("GOOGLE_DRIVE_OAUTH_MATERIAL_INVALID");
  }
  const url = new URL(AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri.toString(),
    response_type: "code",
    scope: DRIVE_FILE_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
  }).toString();
  return url;
}

async function boundedJson(response: Response, errorCode: string): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error(errorCode);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > MAX_PROVIDER_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error(errorCode);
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
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(errorCode);
  }
}

async function providerRequest(
  url: URL,
  init: RequestInit,
  timeoutMilliseconds: number,
  fetcher: Fetch,
  unavailableCode: string,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMilliseconds);
  try {
    return await fetcher(url, { ...init, redirect: "error", signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("GOOGLE_DRIVE_")) throw error;
    throw new Error(unavailableCode);
  } finally {
    clearTimeout(timeout);
  }
}

function token(value: unknown): string {
  if (typeof value !== "string" || value.length < 8 || value.length > 16_384 || /[\s\0]/.test(value)) {
    throw new Error("GOOGLE_DRIVE_TOKEN_RESPONSE_INVALID");
  }
  return value;
}

function exactScope(value: unknown): typeof DRIVE_FILE_SCOPE {
  if (typeof value !== "string" || value.trim().split(/\s+/).length !== 1 || value !== DRIVE_FILE_SCOPE) {
    throw new Error("GOOGLE_DRIVE_SCOPE_MISMATCH");
  }
  return DRIVE_FILE_SCOPE;
}

export async function exchangeGoogleDriveCode(
  config: GoogleDriveOAuthConfig,
  code: string,
  verifier: string,
  fetcher: Fetch = fetch,
): Promise<GoogleDriveTokens> {
  if (!code || code.length > 4096 || /[\r\n\0]/.test(code)
      || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new Error("GOOGLE_DRIVE_OAUTH_MATERIAL_INVALID");
  }
  const response = await providerRequest(new URL(TOKEN_ENDPOINT), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "accept": "application/json" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri.toString(),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }).toString(),
  }, config.timeoutMilliseconds, fetcher, "GOOGLE_DRIVE_OAUTH_UNAVAILABLE");
  const data = await boundedJson(response, "GOOGLE_DRIVE_TOKEN_RESPONSE_INVALID");
  if (!response.ok) throw new Error(response.status === 429 || response.status >= 500
    ? "GOOGLE_DRIVE_OAUTH_UNAVAILABLE" : "GOOGLE_DRIVE_OAUTH_DENIED");
  const expiresIn = data.expires_in;
  if (data.token_type !== "Bearer" || !Number.isSafeInteger(expiresIn)
      || (expiresIn as number) < 60 || (expiresIn as number) > 86_400) {
    throw new Error("GOOGLE_DRIVE_TOKEN_RESPONSE_INVALID");
  }
  const expiresInSeconds = expiresIn as number;
  return {
    accessToken: token(data.access_token),
    refreshToken: token(data.refresh_token),
    expiresInSeconds,
    expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
    scope: exactScope(data.scope),
  };
}

export async function refreshGoogleDriveToken(
  config: GoogleDriveOAuthConfig,
  refreshToken: string,
  fetcher: Fetch = fetch,
): Promise<Omit<GoogleDriveTokens, "refreshToken">> {
  const retainedRefreshToken = token(refreshToken);
  const response = await providerRequest(new URL(TOKEN_ENDPOINT), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "accept": "application/json" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: retainedRefreshToken,
      grant_type: "refresh_token",
    }).toString(),
  }, config.timeoutMilliseconds, fetcher, "GOOGLE_DRIVE_OAUTH_UNAVAILABLE");
  const data = await boundedJson(response, "GOOGLE_DRIVE_TOKEN_RESPONSE_INVALID");
  if (!response.ok) throw new Error(response.status === 429 || response.status >= 500
    ? "GOOGLE_DRIVE_OAUTH_UNAVAILABLE" : "GOOGLE_DRIVE_REFRESH_DENIED");
  const expiresIn = data.expires_in;
  if (data.token_type !== "Bearer" || !Number.isSafeInteger(expiresIn)
      || (expiresIn as number) < 60 || (expiresIn as number) > 86_400) {
    throw new Error("GOOGLE_DRIVE_TOKEN_RESPONSE_INVALID");
  }
  const expiresInSeconds = expiresIn as number;
  return {
    accessToken: token(data.access_token),
    expiresInSeconds,
    expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
    scope: exactScope(data.scope),
  };
}

export async function getGoogleDriveProviderSubject(
  accessToken: string,
  fetcher: Fetch = fetch,
): Promise<string> {
  const url = new URL(DRIVE_ABOUT_ENDPOINT);
  url.searchParams.set("fields", "user(permissionId)");
  const response = await providerRequest(url, {
    method: "GET",
    headers: { "authorization": `Bearer ${token(accessToken)}`, "accept": "application/json" },
  }, 10_000, fetcher, "GOOGLE_DRIVE_API_UNAVAILABLE");
  const data = await boundedJson(response, "GOOGLE_DRIVE_API_RESPONSE_INVALID");
  if (!response.ok) throw new Error("GOOGLE_DRIVE_API_UNAVAILABLE");
  const user = data.user;
  const subject = user && typeof user === "object" && !Array.isArray(user)
    ? (user as Record<string, unknown>).permissionId : undefined;
  if (typeof subject !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(subject)) {
    throw new Error("GOOGLE_DRIVE_API_RESPONSE_INVALID");
  }
  return subject;
}

function selectedFile(data: Record<string, unknown>, expectedId: string): GoogleDriveSelectedFile {
  const capabilities = data.capabilities;
  const size = data.size;
  const webViewLink = data.webViewLink;
  if (data.id !== expectedId || typeof data.name !== "string" || data.name.length < 1 || data.name.length > 768
      || /[\0\r\n]/.test(data.name) || typeof data.mimeType !== "string" || data.mimeType.length > 255
      || data.mimeType === "application/vnd.google-apps.folder" || data.trashed !== false
      || !capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)
      || (capabilities as Record<string, unknown>).canDownload !== true
      || typeof data.version !== "string" || !/^[1-9][0-9]{0,19}$/.test(data.version)
      || typeof data.modifiedTime !== "string" || Number.isNaN(Date.parse(data.modifiedTime))
      || typeof webViewLink !== "string") {
    throw new Error("GOOGLE_DRIVE_SELECTION_INVALID");
  }
  const viewUrl = new URL(webViewLink);
  if (viewUrl.protocol !== "https:" || viewUrl.username || viewUrl.password
      || !(viewUrl.hostname === "google.com" || viewUrl.hostname.endsWith(".google.com"))) {
    throw new Error("GOOGLE_DRIVE_SELECTION_INVALID");
  }
  let sizeBytes: number | undefined;
  if (size !== undefined) {
    if (typeof size !== "string" || !/^(0|[1-9][0-9]{0,12})$/.test(size)
        || Number(size) > 1_073_741_824) throw new Error("GOOGLE_DRIVE_SELECTION_INVALID");
    sizeBytes = Number(size);
  }
  return {
    id: expectedId,
    name: data.name,
    mimeType: data.mimeType,
    version: data.version,
    modifiedTime: new Date(data.modifiedTime).toISOString(),
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
    webViewLink,
  };
}

export async function validateGoogleDriveSelection(
  fileIds: string[],
  accessToken: string,
  fetcher: Fetch = fetch,
): Promise<GoogleDriveSelectedFile[]> {
  if (!Array.isArray(fileIds) || fileIds.length < 1 || fileIds.length > 100
      || fileIds.some((id) => !/^[A-Za-z0-9_-]{1,256}$/.test(id))) {
    throw new Error("GOOGLE_DRIVE_SELECTION_INVALID");
  }
  if (new Set(fileIds).size !== fileIds.length) throw new Error("GOOGLE_DRIVE_SELECTION_DUPLICATE");
  const bearer = token(accessToken);
  const files: GoogleDriveSelectedFile[] = [];
  for (const fileId of fileIds) {
    const url = new URL(encodeURIComponent(fileId), DRIVE_FILES_ENDPOINT);
    url.searchParams.set(
      "fields",
      "id,name,mimeType,version,modifiedTime,trashed,capabilities(canDownload),size,webViewLink",
    );
    url.searchParams.set("supportsAllDrives", "true");
    const response = await providerRequest(url, {
      method: "GET",
      headers: { "authorization": `Bearer ${bearer}`, "accept": "application/json" },
    }, 10_000, fetcher, "GOOGLE_DRIVE_SELECTION_UNAVAILABLE");
    const data = await boundedJson(response, "GOOGLE_DRIVE_SELECTION_INVALID");
    if (!response.ok) throw new Error("GOOGLE_DRIVE_SELECTION_UNAVAILABLE");
    files.push(selectedFile(data, fileId));
  }
  return files;
}

export const GOOGLE_DRIVE_FILE_SCOPE = DRIVE_FILE_SCOPE;
