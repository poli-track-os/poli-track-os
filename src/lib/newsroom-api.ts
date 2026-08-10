import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

export class NewsroomApiError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "NewsroomApiError";
    this.code = code;
    this.status = status;
  }
}

type ErrorEnvelope = { error?: { code?: string; message?: string } };

export function createIdempotencyKey(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`;
}

export async function newsroomAction<T>(action: string, input: Record<string, unknown>): Promise<T> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !sessionData.session) {
    throw new NewsroomApiError("AUTH_REQUIRED", "Sign in with an owner-issued newsroom account.", 401);
  }

  const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error || assurance.data.currentLevel !== "aal2") {
    throw new NewsroomApiError("MFA_REQUIRED", "Complete MFA before accessing newsroom data.", 403);
  }

  const { data, error } = await supabase.functions.invoke<T>("newsroom", {
    body: { action, input },
    headers: { "x-request-id": crypto.randomUUID() },
  });
  if (!error) return data as T;

  if (error instanceof FunctionsHttpError) {
    try {
      const payload = await error.context.json() as ErrorEnvelope;
      const code = payload.error?.code ?? "NEWSROOM_REQUEST_FAILED";
      const message = payload.error?.message ?? "The newsroom request failed.";
      throw new NewsroomApiError(code, message, error.context.status);
    } catch (nested) {
      if (nested instanceof NewsroomApiError) throw nested;
    }
  }
  throw new NewsroomApiError("NEWSROOM_UNAVAILABLE", error.message);
}

export type VerifiedNewsroomBinary = {
  blob: Blob;
  sha256: string;
  width: number;
  height: number;
};

export async function newsroomBinaryAction(
  action: string,
  input: Record<string, unknown>,
): Promise<VerifiedNewsroomBinary> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !sessionData.session) {
    throw new NewsroomApiError("AUTH_REQUIRED", "Sign in with an owner-issued newsroom account.", 401);
  }
  const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error || assurance.data.currentLevel !== "aal2") {
    throw new NewsroomApiError("MFA_REQUIRED", "Complete MFA before accessing newsroom data.", 403);
  }
  const { data, error, response } = await supabase.functions.invoke<Blob>("newsroom", {
    body: { action, input },
    headers: { "x-request-id": crypto.randomUUID() },
  });
  if (!error && data instanceof Blob && response) {
    const mediaType = response.headers.get("x-evidence-media-type");
    const evidenceVersionId = response.headers.get("x-evidence-version-id");
    const expectedDigest = response.headers.get("x-content-sha256");
    const expectedLength = Number(response.headers.get("content-length"));
    const width = Number(response.headers.get("x-image-width"));
    const height = Number(response.headers.get("x-image-height"));
    const requestedEvidenceVersionId = action === "diagram_image_get"
      && typeof input.evidence_version_id === "string"
      ? input.evidence_version_id
      : null;
    if (data.type === "application/octet-stream"
        && new Set(["image/png", "image/jpeg", "image/webp"]).has(mediaType ?? "")
        && evidenceVersionId === requestedEvidenceVersionId
        && /^[0-9a-f]{64}$/.test(expectedDigest ?? "")
        && Number.isSafeInteger(expectedLength) && expectedLength > 0 && expectedLength === data.size
        && Number.isSafeInteger(width) && width > 0 && width <= 8192
        && Number.isSafeInteger(height) && height > 0 && height <= 8192
        && width * height <= 25_000_000) {
      const bytes = await data.arrayBuffer();
      const actualDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (value) => value.toString(16).padStart(2, "0")).join("");
      if (actualDigest === expectedDigest) {
        return {
          blob: new Blob([bytes], { type: mediaType! }),
          sha256: actualDigest,
          width,
          height,
        };
      }
    }
  }
  if (error instanceof FunctionsHttpError) {
    try {
      const payload = await error.context.json() as ErrorEnvelope;
      throw new NewsroomApiError(
        payload.error?.code ?? "NEWSROOM_REQUEST_FAILED",
        payload.error?.message ?? "The newsroom request failed.",
        error.context.status,
      );
    } catch (nested) {
      if (nested instanceof NewsroomApiError) throw nested;
    }
  }
  throw new NewsroomApiError("INVALID_BINARY_RESPONSE", "The verified image response was invalid.");
}
