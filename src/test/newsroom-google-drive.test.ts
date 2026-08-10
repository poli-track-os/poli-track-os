import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildGoogleDriveAuthorizationUrl,
  deriveGoogleDrivePkce,
  exchangeGoogleDriveCode,
  generateGoogleDrivePkce,
  googleDriveOAuthConfig,
  validateGoogleDriveSelection,
} from "../../supabase/functions/_shared/google-drive-oauth";
import {
  currentGoogleDriveAccessToken,
  storedGoogleDriveTokens,
} from "../../supabase/functions/_shared/google-drive-session";
import {
  parseVaultKvReference,
  readVaultKvSecret,
  vaultKvConfig,
  writeVaultKvSecret,
} from "../../supabase/functions/_shared/vault-kv";

const configuration = {
  GOOGLE_DRIVE_CLIENT_ID: "123456789-abcdef.apps.googleusercontent.com",
  GOOGLE_DRIVE_CLIENT_SECRET: "client-secret",
  GOOGLE_DRIVE_OAUTH_REDIRECT_URI: "https://data.example.test/functions/v1/google-drive-oauth",
  GOOGLE_DRIVE_API_KEY: "picker-api-key",
  GOOGLE_DRIVE_APP_ID: "123456789",
};

describe("Google Drive OAuth and Picker boundary", () => {
  it("creates server-retained S256 PKCE and an exact drive.file authorization request", async () => {
    const pkce = await generateGoogleDrivePkce();
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(pkce.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expected = createHash("sha256").update(pkce.verifier).digest("base64url");
    expect(pkce.challenge).toBe(expected);

    const config = googleDriveOAuthConfig((name) => configuration[name as keyof typeof configuration]);
    const url = buildGoogleDriveAuthorizationUrl(config, "a".repeat(64), pkce.challenge);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.getAll("scope")).toEqual(["https://www.googleapis.com/auth/drive.file"]);
    expect(url.searchParams.get("include_granted_scopes")).toBe("false");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(pkce.challenge);
    expect(url.searchParams.get("state")).toBe("a".repeat(64));
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("derives retry-stable PKCE without accepting a short deployment secret", async () => {
    const first = await deriveGoogleDrivePkce("s".repeat(64), "subject|client|investigation|idempotency-key");
    const second = await deriveGoogleDrivePkce("s".repeat(64), "subject|client|investigation|idempotency-key");
    expect(first).toEqual(second);
    expect(first.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(deriveGoogleDrivePkce("short", "subject|client|investigation|idempotency-key"))
      .rejects.toThrow("GOOGLE_DRIVE_PKCE_CONFIGURATION_INVALID");
  });

  it("exchanges a code without redirects and rejects broadened or refreshless grants", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600,
      token_type: "Bearer", scope: "https://www.googleapis.com/auth/drive.file",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const config = googleDriveOAuthConfig((name) => configuration[name as keyof typeof configuration]);
    const result = await exchangeGoogleDriveCode(config, "one-use-code", "v".repeat(86), fetcher);
    expect(result).toMatchObject({ accessToken: "access-secret", refreshToken: "refresh-secret", expiresInSeconds: 3600 });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://oauth2.googleapis.com/token");
    expect(init?.redirect).toBe("error");
    expect(new URLSearchParams(String(init?.body)).get("code_verifier")).toBe("v".repeat(86));
    expect(String(init?.body)).not.toContain("picker-api-key");

    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({
      access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600,
      token_type: "Bearer", scope: "https://www.googleapis.com/auth/drive",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await expect(exchangeGoogleDriveCode(config, "other-code", "v".repeat(86), fetcher))
      .rejects.toThrow("GOOGLE_DRIVE_SCOPE_MISMATCH");
  });

  it("validates each exact Picker ID and rejects duplicates, folders, trash, and inaccessible files", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      calls.push(url.pathname + url.search);
      const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
      if (id === "denied") return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({
        id, name: `${id}.md`, mimeType: id === "folder" ? "application/vnd.google-apps.folder" : "text/markdown",
        version: "7", modifiedTime: "2026-08-03T12:00:00.000Z", trashed: id === "trash",
        capabilities: { canDownload: true }, size: "12", webViewLink: `https://drive.google.com/file/d/${id}/view`,
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    await expect(validateGoogleDriveSelection(["alpha", "alpha"], "access-token", fetcher))
      .rejects.toThrow("GOOGLE_DRIVE_SELECTION_DUPLICATE");
    await expect(validateGoogleDriveSelection(["folder"], "access-token", fetcher))
      .rejects.toThrow("GOOGLE_DRIVE_SELECTION_INVALID");
    await expect(validateGoogleDriveSelection(["trash"], "access-token", fetcher))
      .rejects.toThrow("GOOGLE_DRIVE_SELECTION_INVALID");
    await expect(validateGoogleDriveSelection(["denied"], "access-token", fetcher))
      .rejects.toThrow("GOOGLE_DRIVE_SELECTION_UNAVAILABLE");
    const files = await validateGoogleDriveSelection(["alpha", "beta"], "access-token", fetcher);
    expect(files.map((file) => file.id)).toEqual(["alpha", "beta"]);
    expect(calls.at(-1)).toContain("fields=id%2Cname%2CmimeType%2Cversion%2CmodifiedTime%2Ctrashed%2Ccapabilities%28canDownload%29%2Csize%2CwebViewLink");
  });
});

describe("Vault KV connector secrets", () => {
  it("writes and reads bounded secrets through versioned opaque references", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (init?.method === "POST") return new Response(JSON.stringify({ data: { version: 4 } }), { status: 200 });
      return new Response(JSON.stringify({ data: { data: { refresh_token: "refresh-secret" }, metadata: { version: 4 } } }), { status: 200 });
    });
    const config = vaultKvConfig((name) => ({
      VAULT_ADDR: "https://vault.example.test", VAULT_TOKEN: "vault-token", VAULT_KV_MOUNT: "secret",
    })[name]);
    const reference = await writeVaultKvSecret(
      config, "72000000-0000-4000-8000-000000000001", "tokens", { refresh_token: "refresh-secret" }, fetcher,
    );
    expect(reference).toBe("vault://secret/poli-track/google-drive/72000000-0000-4000-8000-000000000001/tokens/4");
    expect(parseVaultKvReference(reference)).toMatchObject({ mount: "secret", version: 4, kind: "tokens" });
    expect(await readVaultKvSecret(config, reference, fetcher)).toEqual({ refresh_token: "refresh-secret" });
    expect(calls[0]).toMatchObject({
      url: "https://vault.example.test/v1/secret/data/poli-track/google-drive/72000000-0000-4000-8000-000000000001/tokens",
      method: "POST", body: { data: { refresh_token: "refresh-secret" } },
    });
    expect(calls[1]?.url).toContain("?version=4");
    expect(JSON.stringify(calls)).not.toContain("access-secret");
  });

  it("refreshes expiring access in Vault and rotates the database reference before retiring the old version", async () => {
    const events: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === "vault.example.test" && init?.method === "GET") {
        events.push("read-old");
        return new Response(JSON.stringify({ data: { data: {
          access_token: "expired-access", refresh_token: "retained-refresh",
          expires_at: "2026-08-03T11:00:00.000Z",
          scope: "https://www.googleapis.com/auth/drive.file", token_type: "Bearer",
        }, metadata: { version: 2 } } }), { status: 200 });
      }
      if (url.hostname === "oauth2.googleapis.com") {
        events.push("refresh-provider");
        return new Response(JSON.stringify({
          access_token: "fresh-access", expires_in: 3600, token_type: "Bearer",
          scope: "https://www.googleapis.com/auth/drive.file",
        }), { status: 200 });
      }
      if (url.pathname.includes("/data/") && init?.method === "POST") {
        events.push("write-new");
        return new Response(JSON.stringify({ data: { version: 3 } }), { status: 200 });
      }
      if (url.pathname.includes("/delete/") && init?.method === "POST") {
        events.push("delete-version");
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${String(input)}`);
    });
    const oauth = googleDriveOAuthConfig((name) => configuration[name as keyof typeof configuration]);
    const vault = vaultKvConfig((name) => ({
      VAULT_ADDR: "https://vault.example.test", VAULT_TOKEN: "vault-token", VAULT_KV_MOUNT: "secret",
    })[name]);
    const result = await currentGoogleDriveAccessToken({
      connectorId: "72000000-0000-4000-8000-000000000001",
      secretReference: "vault://secret/poli-track/google-drive/72000000-0000-4000-8000-000000000001/tokens/2",
      oauth, vault, fetcher, now: Date.parse("2026-08-03T12:00:00.000Z"),
      rotateReference: async (oldReference, newReference) => {
        events.push(`rotate:${oldReference.at(-1)}:${newReference.at(-1)}`);
      },
    });
    expect(result).toEqual({
      accessToken: "fresh-access",
      secretReference: "vault://secret/poli-track/google-drive/72000000-0000-4000-8000-000000000001/tokens/3",
    });
    expect(events).toEqual([
      "read-old", "refresh-provider", "write-new", "rotate:2:3", "delete-version",
    ]);
    expect(storedGoogleDriveTokens({
      accessToken: "fresh-access", refreshToken: "retained-refresh", expiresInSeconds: 3600,
      expiresAt: "2026-08-03T13:00:00.000Z",
      scope: "https://www.googleapis.com/auth/drive.file",
    })).not.toHaveProperty("expiresInSeconds");
  });

  it("rejects malformed references and non-TLS Vault configuration", () => {
    expect(() => parseVaultKvReference("vault://secret/other/place/1")).toThrow("VAULT_KV_REFERENCE_INVALID");
    expect(() => vaultKvConfig((name) => ({ VAULT_ADDR: "http://vault.example.test", VAULT_TOKEN: "token" })[name]))
      .toThrow("VAULT_KV_CONFIGURATION_INVALID");
  });
});
