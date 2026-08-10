import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.112.0";
import { z } from "npm:zod@4.2.0";
import {
  companionSigningPayload,
  devicePublicKeyFingerprint,
  sha256Hex,
  verifyCompanionSignature,
} from "../_shared/companion-auth.ts";

const MAX_REQUEST_BYTES = 1_048_576;
const uuid = z.uuid();
const leaseToken = z.string().regex(/^[0-9a-f]{64}$/);
const safeJson = z.record(z.string(), z.unknown());
function hasNoControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return false;
  }
  return true;
}
const envelopeSchema = z.object({
  action: z.enum(["pair_complete", "auth_check", "lease", "context", "start", "heartbeat", "complete", "fail"]),
  input: safeJson,
}).strict();
const actionSchemas = {
  pair_complete: z.object({
    pairing_code: z.string().regex(/^[0-9a-f]{64}$/),
    device_id: uuid, fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  }).strict(),
  auth_check: z.object({}).strict(),
  lease: z.object({
    job_types: z.array(z.enum(["connector_browse", "connector_sync"])).min(1).max(2),
    lease_seconds: z.number().int().min(15).max(300).default(60),
  }).strict(),
  context: z.object({ job_id: uuid, lease_token: leaseToken }).strict(),
  start: z.object({
    job_id: uuid, lease_token: leaseToken,
    lease_seconds: z.number().int().min(15).max(300).default(60),
  }).strict(),
  heartbeat: z.object({
    job_id: uuid, lease_token: leaseToken,
    progress: z.object({
      stage: z.string().regex(/^[a-z][a-z0-9_.:-]{0,79}$/),
      current: z.number().int().min(0).max(999_999_999_999),
      total: z.number().int().min(0).max(999_999_999_999),
      message: z.string().max(500),
    }).strict(),
    lease_seconds: z.number().int().min(15).max(300).default(60),
  }).strict(),
  complete: z.object({ job_id: uuid, lease_token: leaseToken, result: safeJson }).strict(),
  fail: z.object({
    job_id: uuid, lease_token: leaseToken,
    error: z.object({
      code: z.string().regex(/^[A-Z][A-Z0-9_]{2,79}$/),
      message: z.string().min(1).max(1000).refine(hasNoControlCharacters),
    }).strict(),
    retryable: z.boolean(),
    retry_delay_seconds: z.number().int().min(1).max(3600).default(30),
  }).strict(),
} as const;

function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("SERVICE_UNAVAILABLE");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin" },
  });
}

function safeRpcError(code: string | undefined): { status: number; code: string; message: string } {
  if (code === "42501") return { status: 403, code, message: "Companion authorization was denied" };
  if (code === "23505") return { status: 409, code, message: "Companion request conflicts with existing state" };
  if (code === "40001") return { status: 409, code, message: "The sync plan changed; create a new plan" };
  if (code === "22023") return { status: 400, code, message: "Companion request is invalid" };
  return { status: 503, code: "SERVICE_UNAVAILABLE", message: "Companion service is unavailable" };
}

async function rpcObject(
  db: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw Object.assign(new Error("RPC_FAILED"), { rpcCode: error.code });
  if (data === null) return null;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("INVALID_RPC_RESULT");
  return data as Record<string, unknown>;
}

Deno.serve(async (request: Request) => {
  if (request.headers.has("origin")) return json({ error: { code: "ORIGIN_DENIED" } }, 403);
  if (request.method !== "POST") return json({ error: { code: "METHOD_NOT_ALLOWED" } }, 405);
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: { code: "CONTENT_TYPE_REQUIRED" } }, 415);

  try {
    const raw = new Uint8Array(await request.arrayBuffer());
    if (raw.byteLength > MAX_REQUEST_BYTES) return json({ error: { code: "PAYLOAD_TOO_LARGE" } }, 413);
    let decoded: unknown;
    try {
      decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch {
      return json({ error: { code: "BAD_JSON" } }, 400);
    }
    const envelope = envelopeSchema.safeParse(decoded);
    if (!envelope.success) return json({ error: { code: "INVALID_ENVELOPE" } }, 400);
    const schema = actionSchemas[envelope.data.action];
    const parsed = schema.safeParse(envelope.data.input);
    if (!parsed.success) return json({ error: { code: "INVALID_INPUT" } }, 400);

    const deviceId = request.headers.get("x-poli-device-id") ?? "";
    const signedAt = request.headers.get("x-poli-signed-at") ?? "";
    const nonce = request.headers.get("x-poli-nonce") ?? "";
    const signature = request.headers.get("x-poli-signature") ?? "";
    if (!uuid.safeParse(deviceId).success || !z.iso.datetime({ offset: true }).safeParse(signedAt).success
        || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce) || !/^[A-Za-z0-9_-]{86}$/.test(signature)) {
      return json({ error: { code: "INVALID_SIGNATURE_HEADERS" } }, 401);
    }

    const db = serviceClient();
    let material: Record<string, unknown> | null;
    if (envelope.data.action === "pair_complete") {
      const input = parsed.data as z.infer<typeof actionSchemas.pair_complete>;
      if (input.device_id !== deviceId) return json({ error: { code: "DEVICE_MISMATCH" } }, 401);
      material = await rpcObject(db, "newsroom_companion_pairing_material", {
        p_pairing_code_sha256: await sha256Hex(input.pairing_code),
      });
    } else {
      material = await rpcObject(db, "newsroom_companion_auth_material", { p_device_id: deviceId });
    }
    if (!material || material.device_id !== deviceId || typeof material.request_public_key !== "string"
        || typeof material.fingerprint !== "string"
        || await devicePublicKeyFingerprint(material.request_public_key) !== material.fingerprint) {
      return json({ error: { code: "DEVICE_AUTH_FAILED" } }, 401);
    }
    const payload = companionSigningPayload({
      method: "POST", pathname: "/functions/v1/companion",
      signedAt, nonce, bodySha256: await sha256Hex(raw),
    });
    if (!await verifyCompanionSignature({
      requestPublicKey: material.request_public_key,
      signatureBase64Url: signature,
      payload,
    })) return json({ error: { code: "DEVICE_AUTH_FAILED" } }, 401);

    const requestId = crypto.randomUUID();
    if (envelope.data.action === "pair_complete") {
      const input = parsed.data as z.infer<typeof actionSchemas.pair_complete>;
      const result = await rpcObject(db, "newsroom_companion_pairing_complete", {
        p_pairing_code_sha256: await sha256Hex(input.pairing_code),
        p_device_id: deviceId, p_fingerprint: input.fingerprint, p_request_id: requestId,
      });
      return json(result);
    }

    await rpcObject(db, "newsroom_companion_request_accept", {
      p_device_id: deviceId, p_nonce: nonce, p_signed_at: signedAt,
    });
    if (envelope.data.action === "auth_check") {
      return json({ device_id: deviceId, active: true });
    }
    let name: string;
    let args: Record<string, unknown>;
    switch (envelope.data.action) {
      case "lease": {
        const input = parsed.data as z.infer<typeof actionSchemas.lease>;
        name = "newsroom_companion_lease";
        args = { p_device_id: deviceId, p_job_types: input.job_types, p_lease_seconds: input.lease_seconds };
        break;
      }
      case "context": {
        const input = parsed.data as z.infer<typeof actionSchemas.context>;
        name = "newsroom_companion_job_context";
        args = { p_device_id: deviceId, p_job_id: input.job_id, p_lease_token: input.lease_token };
        break;
      }
      case "start": {
        const input = parsed.data as z.infer<typeof actionSchemas.start>;
        name = "newsroom_companion_start";
        args = {
          p_device_id: deviceId, p_job_id: input.job_id,
          p_lease_token: input.lease_token, p_lease_seconds: input.lease_seconds,
        };
        break;
      }
      case "heartbeat": {
        const input = parsed.data as z.infer<typeof actionSchemas.heartbeat>;
        name = "newsroom_companion_heartbeat";
        args = {
          p_device_id: deviceId, p_job_id: input.job_id,
          p_lease_token: input.lease_token, p_progress: input.progress,
          p_lease_seconds: input.lease_seconds,
        };
        break;
      }
      case "complete": {
        const input = parsed.data as z.infer<typeof actionSchemas.complete>;
        name = "newsroom_companion_complete";
        args = {
          p_device_id: deviceId, p_job_id: input.job_id,
          p_lease_token: input.lease_token, p_result: input.result,
        };
        break;
      }
      case "fail": {
        const input = parsed.data as z.infer<typeof actionSchemas.fail>;
        name = "newsroom_companion_fail";
        args = {
          p_device_id: deviceId, p_job_id: input.job_id,
          p_lease_token: input.lease_token, p_error: input.error,
          p_retryable: input.retryable, p_retry_delay_seconds: input.retry_delay_seconds,
        };
        break;
      }
      default: return json({ error: { code: "UNSUPPORTED_ACTION" } }, 400);
    }
    return json(await rpcObject(db, name, args));
  } catch (error) {
    const rpcCode = typeof error === "object" && error !== null && "rpcCode" in error
      ? String((error as { rpcCode: unknown }).rpcCode) : undefined;
    const safe = safeRpcError(rpcCode);
    return json({ error: { code: safe.code, message: safe.message } }, safe.status);
  }
});
