import { createClient } from "npm:@supabase/supabase-js@2.112.0";
import {
  exchangeGoogleDriveCode,
  getGoogleDriveProviderSubject,
  googleDrivePkceChallenge,
} from "../_shared/google-drive-oauth.ts";
import {
  googleDriveSecretConfigs,
  storedGoogleDriveTokens,
} from "../_shared/google-drive-session.ts";
import {
  deleteVaultKvSecretVersion,
  readVaultKvSecret,
  writeVaultKvSecret,
} from "../_shared/vault-kv.ts";

const responseHeaders = {
  "Cache-Control": "no-store, max-age=0",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("SERVER_MISCONFIGURED");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function appRedirect(status: "select" | "error", connectorId?: string): URL {
  const configured = Deno.env.get("NEWSROOM_APP_URL");
  if (!configured) throw new Error("SERVER_MISCONFIGURED");
  const base = new URL(configured);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new Error("SERVER_MISCONFIGURED");
  }
  const target = new URL("newsroom/connectors", base.toString().endsWith("/") ? base : new URL(`${base}/`));
  target.searchParams.set("drive_status", status);
  if (connectorId) target.searchParams.set("drive_connector", connectorId);
  return target;
}

function redirect(target: URL): Response {
  return new Response(null, { status: 303, headers: { ...responseHeaders, "Location": target.toString() } });
}

async function pkceMaterial(value: Record<string, unknown>, expectedChallenge: unknown): Promise<{ verifier: string }> {
  const keys = Object.keys(value).sort();
  const expected = ["challenge", "expires_at", "verifier"];
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])
      || typeof value.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(value.verifier)
      || typeof value.challenge !== "string" || value.challenge !== expectedChallenge
      || typeof value.expires_at !== "string" || Date.parse(value.expires_at) <= Date.now()) {
    throw new Error("DRIVE_PKCE_MATERIAL_INVALID");
  }
  if (await googleDrivePkceChallenge(value.verifier) !== value.challenge) {
    throw new Error("DRIVE_PKCE_MATERIAL_INVALID");
  }
  return { verifier: value.verifier };
}

function safeLog(code: string): void {
  console.warn(JSON.stringify({ event: "google_drive_oauth_callback_failed", code }));
}

async function abortOAuthState(
  db: ReturnType<typeof serviceClient>,
  state: string,
  reason: "provider_denied" | "invalid_callback" | "token_exchange_failed" | "callback_failed",
): Promise<void> {
  const { data, error } = await db.rpc("newsroom_drive_oauth_abort", {
    p_oauth_state: state,
    p_reason: reason,
    p_request_id: crypto.randomUUID(),
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("DRIVE_OAUTH_ABORT_FAILED");
  }
  const reference = (data as Record<string, unknown>).oauth_material_reference;
  if (typeof reference !== "string") return;
  try {
    const configs = googleDriveSecretConfigs((name) => Deno.env.get(name));
    await deleteVaultKvSecretVersion(configs.vault, reference);
  } catch {
    // Database state is already consumed. Vault retention policy is the final fallback.
  }
}

Deno.serve(async (request: Request) => {
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { ...responseHeaders, "Allow": "GET" } });
  }
  let errorTarget: URL;
  try {
    errorTarget = appRedirect("error");
  } catch {
    return new Response("OAuth callback is not configured", { status: 503, headers: responseHeaders });
  }
  let activeState: string | null = null;
  let newTokenReference: string | null = null;
  let activeConnectorId: string | null = null;
  let db: ReturnType<typeof serviceClient> | null = null;
  try {
    const url = new URL(request.url);
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    if (!state || !/^[0-9a-f]{64}$/.test(state)) {
      return redirect(errorTarget);
    }
    db = serviceClient();
    activeState = state;
    if (url.searchParams.has("error")) {
      await abortOAuthState(db, state, "provider_denied");
      activeState = null;
      return redirect(errorTarget);
    }
    if (!code || code.length > 4096 || /[\r\n\0]/.test(code)) {
      await abortOAuthState(db, state, "invalid_callback");
      activeState = null;
      return redirect(errorTarget);
    }
    const { data: pending, error: pendingError } = await db.rpc("newsroom_drive_oauth_pending", {
      p_oauth_state: state,
    });
    if (pendingError || !pending || typeof pending !== "object" || Array.isArray(pending)) {
      await abortOAuthState(db, state, "callback_failed");
      activeState = null;
      return redirect(errorTarget);
    }
    const context = pending as Record<string, unknown>;
    if (typeof context.connector_id !== "string"
        || typeof context.oauth_material_reference !== "string") {
      await abortOAuthState(db, state, "callback_failed");
      activeState = null;
      return redirect(errorTarget);
    }
    activeConnectorId = context.connector_id;
    const configs = googleDriveSecretConfigs((name) => Deno.env.get(name));
    const material = await pkceMaterial(
      await readVaultKvSecret(configs.vault, context.oauth_material_reference),
      context.oauth_pkce_challenge,
    );
    let tokens: Awaited<ReturnType<typeof exchangeGoogleDriveCode>>;
    try {
      tokens = await exchangeGoogleDriveCode(configs.oauth, code, material.verifier);
    } catch (error) {
      await abortOAuthState(db, state, "token_exchange_failed");
      activeState = null;
      throw error;
    }
    const providerSubject = await getGoogleDriveProviderSubject(tokens.accessToken);
    const tokenReference = await writeVaultKvSecret(
      configs.vault, context.connector_id, "tokens", storedGoogleDriveTokens(tokens),
    );
    newTokenReference = tokenReference;
    const requestId = crypto.randomUUID();
    const { error: completionError } = await db.rpc("newsroom_drive_oauth_code_complete", {
      p_connector_id: context.connector_id,
      p_oauth_state: state,
      p_material_reference: context.oauth_material_reference,
      p_secret_reference: tokenReference,
      p_provider_subject: providerSubject,
      p_request_id: requestId,
    });
    if (completionError) {
      await deleteVaultKvSecretVersion(configs.vault, tokenReference).catch(() => undefined);
      newTokenReference = null;
      await abortOAuthState(db, state, "callback_failed");
      activeState = null;
      return redirect(errorTarget);
    }
    newTokenReference = null;
    activeState = null;
    await deleteVaultKvSecretVersion(configs.vault, context.oauth_material_reference).catch(() => undefined);
    return redirect(appRedirect("select", context.connector_id));
  } catch (error) {
    if (newTokenReference && activeConnectorId) {
      try {
        const configs = googleDriveSecretConfigs((name) => Deno.env.get(name));
        await deleteVaultKvSecretVersion(configs.vault, newTokenReference);
      } catch {
        // Versioned Vault retention remains the final cleanup fallback.
      }
    }
    if (db && activeState) await abortOAuthState(db, activeState, "callback_failed").catch(() => undefined);
    const candidate = error instanceof Error ? error.message : "CALLBACK_FAILED";
    safeLog(/^[A-Z][A-Z0-9_]{2,79}$/.test(candidate) ? candidate : "CALLBACK_FAILED");
    return redirect(errorTarget);
  }
});
