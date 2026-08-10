import { supabase } from "@/integrations/supabase/client";
import { createIdempotencyKey, NewsroomApiError, newsroomAction } from "@/lib/newsroom-api";

const FORMAT = "poli-aes256-gcm-v1";
const MAGIC = new Uint8Array([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]);
const MAX_BROWSER_PLAINTEXT_BYTES = 50 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SUPPORTED_MEDIA_TYPES = new Set([
  "text/plain", "text/markdown", "text/csv", "application/json",
  "application/pdf", "image/png", "image/jpeg", "image/webp",
]);
const EXTENSION_MEDIA_TYPES: Readonly<Record<string, string>> = {
  txt: "text/plain", md: "text/markdown", markdown: "text/markdown",
  csv: "text/csv", json: "application/json", pdf: "application/pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
};

export type EvidenceKeyPreparation = {
  allocation_id: string;
  encryption_context: string;
  envelope_format: typeof FORMAT;
  wrapped_key_ref: string;
  plaintext_data_key_base64: string;
  expires_at: string;
};

export type EvidenceSourceType =
  | "official_registry" | "official_filing" | "parliamentary_declaration"
  | "lobby_register" | "procurement_register" | "court_record"
  | "sanctions_register" | "reputable_secondary" | "other";

export type ServerSearchableUploadOptions = {
  investigationId: string;
  file: File;
  label: string;
  sensitivity: "public" | "restricted" | "confidential" | "source_sensitive";
  redistributionPolicy: "allowed" | "metadata_only" | "forbidden";
  retentionPolicy: string;
  sourceType: EvidenceSourceType;
  sourceUri?: string;
  sourceRecordId?: string;
  observedAt?: string;
};

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeDataKey(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new NewsroomApiError("INVALID_KEY_PREPARATION", "The key service returned invalid material.");
  let decoded: string;
  try {
    decoded = atob(value);
  } catch {
    throw new NewsroomApiError("INVALID_KEY_PREPARATION", "The key service returned invalid material.");
  }
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  if (bytes.length !== 32) throw new NewsroomApiError("INVALID_KEY_PREPARATION", "The key service returned invalid material.");
  return bytes;
}

async function blobBytes(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new NewsroomApiError("FILE_READ_FAILED", "The selected evidence file could not be read."));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new NewsroomApiError("FILE_READ_FAILED", "The selected evidence file could not be read."));
    };
    reader.readAsArrayBuffer(file);
  });
}

function validatePreparation(value: EvidenceKeyPreparation): EvidenceKeyPreparation {
  if (!UUID.test(value.allocation_id) || !UUID.test(value.encryption_context)
      || value.envelope_format !== FORMAT
      || !/^vault:v[1-9][0-9]*:[A-Za-z0-9_+/=-]{16,960}$/.test(value.wrapped_key_ref)
      || new Date(value.expires_at).getTime() <= Date.now()) {
    throw new NewsroomApiError("INVALID_KEY_PREPARATION", "The key allocation was invalid or expired.");
  }
  return value;
}

export function resolveEvidenceMediaType(file: Pick<File, "name" | "type">): string {
  const declared = file.type.toLowerCase().split(";", 1)[0].trim();
  if (SUPPORTED_MEDIA_TYPES.has(declared)) return declared;
  const extension = file.name.includes(".") ? file.name.split(".").pop()?.toLowerCase() : undefined;
  const inferred = extension ? EXTENSION_MEDIA_TYPES[extension] : undefined;
  if (inferred) return inferred;
  throw new NewsroomApiError(
    "UNSUPPORTED_EVIDENCE_MEDIA_TYPE",
    "Use UTF-8 text, Markdown, CSV, JSON, PDF, PNG, JPEG, or WebP evidence.",
  );
}

export async function prepareEvidenceKey(investigationId: string): Promise<EvidenceKeyPreparation> {
  return validatePreparation(await newsroomAction<EvidenceKeyPreparation>("evidence_key_prepare", {
    investigation_id: investigationId,
    idempotency_key: createIdempotencyKey("evidence-key"),
  }));
}

export async function encryptServerSearchableEvidence(
  file: Blob,
  preparation: EvidenceKeyPreparation,
): Promise<{
  ciphertext: Blob;
  ciphertextSha256: string;
  plaintextSha256: string;
  sizeBytes: number;
  derivation: Record<string, string>;
}> {
  validatePreparation(preparation);
  if (file.size < 1 || file.size > MAX_BROWSER_PLAINTEXT_BYTES) {
    throw new NewsroomApiError(
      "BROWSER_UPLOAD_SIZE_UNSUPPORTED",
      "Browser encryption accepts files up to 50 MiB; use the local companion for larger evidence.",
    );
  }
  const keyBytes = decodeDataKey(preparation.plaintext_data_key_base64);
  let plaintext: ArrayBuffer | undefined;
  try {
    plaintext = await blobBytes(file);
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const aad = new TextEncoder().encode(`poli-track-evidence-v1\0${preparation.encryption_context}`);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 }, key, plaintext,
    ));
    const envelope = new Uint8Array(MAGIC.length + nonce.length + encrypted.length);
    envelope.set(MAGIC, 0);
    envelope.set(nonce, MAGIC.length);
    envelope.set(encrypted, MAGIC.length + nonce.length);
    const [plaintextDigest, ciphertextDigest] = await Promise.all([
      crypto.subtle.digest("SHA-256", plaintext),
      crypto.subtle.digest("SHA-256", envelope),
    ]);
    const plaintextSha256 = bytesToHex(plaintextDigest);
    const ciphertextSha256 = bytesToHex(ciphertextDigest);
    if (!SHA256.test(plaintextSha256) || !SHA256.test(ciphertextSha256)) {
      throw new NewsroomApiError("ENCRYPTION_FAILED", "Evidence encryption did not produce valid digests.");
    }
    return {
      ciphertext: new Blob([envelope], { type: "application/octet-stream" }),
      ciphertextSha256,
      plaintextSha256,
      sizeBytes: envelope.byteLength,
      derivation: {
        key_allocation_id: preparation.allocation_id,
        envelope_format: preparation.envelope_format,
        envelope_context: preparation.encryption_context,
      },
    };
  } finally {
    keyBytes.fill(0);
    preparation.plaintext_data_key_base64 = "";
    if (plaintext) new Uint8Array(plaintext).fill(0);
  }
}

export async function uploadServerSearchableEvidence(
  options: ServerSearchableUploadOptions,
): Promise<{ evidence_id: string; evidence_version_id: string; job_id: string; status: string }> {
  const mediaType = resolveEvidenceMediaType(options.file);
  const preparation = await prepareEvidenceKey(options.investigationId);
  const encrypted = await encryptServerSearchableEvidence(options.file, preparation);
  const metadata = {
    label: options.label,
    sensitivity: options.sensitivity,
    redistribution_policy: options.redistributionPolicy,
    retention_policy: options.retentionPolicy,
    ciphertext_sha256: encrypted.ciphertextSha256,
    plaintext_sha256: encrypted.plaintextSha256,
    size_bytes: encrypted.sizeBytes,
    media_type: mediaType,
    source_type: options.sourceType,
    ...(options.sourceUri ? { source_uri: options.sourceUri } : {}),
    ...(options.sourceRecordId ? { source_record_id: options.sourceRecordId } : {}),
    retrieved_at: new Date().toISOString(),
    ...(options.observedAt ? { observed_at: options.observedAt } : {}),
    connector_name: "newsroom-browser",
    connector_version: "1.0.0",
    locators: [],
    derivation: encrypted.derivation,
    wrapped_key_ref: preparation.wrapped_key_ref,
  };
  const upload = await newsroomAction<{
    upload_id: string;
    blob_path: string;
    upload_token: string;
    storage_token: string;
    expires_at: string;
  }>("evidence_upload_begin", {
    investigation_id: options.investigationId,
    idempotency_key: createIdempotencyKey("evidence-begin"),
    metadata,
  });
  if (!upload.blob_path || !upload.storage_token || new Date(upload.expires_at).getTime() <= Date.now()) {
    throw new NewsroomApiError("INVALID_UPLOAD_ALLOCATION", "The evidence upload allocation was invalid or expired.");
  }
  const { error } = await supabase.storage.from("newsroom-evidence").uploadToSignedUrl(
    upload.blob_path,
    upload.storage_token,
    encrypted.ciphertext,
    { contentType: "application/octet-stream", upsert: false },
  );
  if (error) throw new NewsroomApiError("UPLOAD_FAILED", "The encrypted evidence upload did not complete.");
  return newsroomAction<{ evidence_id: string; evidence_version_id: string; job_id: string; status: string }>("evidence_upload_commit", {
    upload_id: upload.upload_id,
    upload_token: upload.upload_token,
    idempotency_key: createIdempotencyKey("evidence-commit"),
    metadata,
  });
}
