const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WORKER_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,119}$/;

export const ANALYSIS_JOB_TYPES = [
  "evidence_compare", "entity_resolve_candidates", "case_graph_trace",
  "case_timeline_build", "contradictions_find", "dossier_build",
] as const;

export type AnalysisJobType = typeof ANALYSIS_JOB_TYPES[number];
export type WorkerJobType =
  | "evidence_verify" | "connector_browse" | "connector_sync" | "connector_watch_renew"
  | AnalysisJobType;

export function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isWorkerIdentity(value: unknown): value is string {
  return typeof value === "string" && WORKER_IDENTITY.test(value);
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
}

function boundedInteger(value: unknown, minimum: number, maximum: number): number {
  const converted = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(converted) || (converted as number) < minimum || (converted as number) > maximum) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return converted as number;
}

export type EvidenceContext = {
  job_id: string;
  investigation_id: string;
  evidence_id: string;
  evidence_version_id: string;
  encryption_mode: "server_searchable";
  blob_path: string;
  plaintext_sha256: string;
  ciphertext_sha256: string;
  size_bytes: number;
  media_type: string;
  wrapped_key_ref: string;
  locators: unknown[];
  derivation: Record<string, unknown>;
  verification_state: "pending_hash" | "malware_scan" | "verified" | "rejected";
};

export type WorkerLease = {
  job_id: string;
  investigation_id: string | null;
  job_type: WorkerJobType;
  input: Record<string, unknown>;
  attempt: number;
  max_attempts: number;
  lease_token: string;
  lease_expires_at: string;
};

export function parseLease(value: unknown): WorkerLease | null {
  if (value === null) return null;
  const item = record(value);
  exactKeys(item, [
    "job_id", "investigation_id", "job_type", "input", "attempt",
    "max_attempts", "lease_token", "lease_expires_at",
  ]);
  if (!isUuid(item.job_id) || !(item.investigation_id === null || isUuid(item.investigation_id))
      || ![
        "evidence_verify", "connector_browse", "connector_sync", "connector_watch_renew",
        ...ANALYSIS_JOB_TYPES,
      ].includes(String(item.job_type) as WorkerJobType)
      || typeof item.lease_expires_at !== "string"
      || !isSha256(item.lease_token)) throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  return {
    job_id: item.job_id,
    investigation_id: item.investigation_id,
    job_type: item.job_type as WorkerLease["job_type"],
    input: record(item.input),
    attempt: boundedInteger(item.attempt, 1, 100),
    max_attempts: boundedInteger(item.max_attempts, 1, 20),
    lease_token: item.lease_token,
    lease_expires_at: item.lease_expires_at,
  };
}

export type DriveContextItem = {
  action: "add" | "update" | "unchanged" | "conflict" | "tombstone";
  remote_id: string;
  local_object_type: "note" | null;
  local_object_id: string | null;
  remote_revision: string | null;
  byte_size: number;
  detail: Record<string, unknown>;
  content_markdown: string | null;
  current_local_version: number | null;
  local_title: string | null;
};

export type DriveContext = {
  job_id: string;
  investigation_id: string;
  investigation_slug: string;
  job_type: "connector_browse" | "connector_sync";
  connector_id: string;
  connector_version: number;
  secret_reference: string;
  selected_remote_ids: string[];
  query: Record<string, unknown> | null;
  direction: "pull" | "push" | null;
  plan_id: string | null;
  plan_hash: string | null;
  items: DriveContextItem[];
};

export type DriveCredentialContext = {
  connector_id: string;
  secret_reference: string;
};

export type DriveWatchChannel = {
  channel_id: string;
  resource_id: string;
  remote_id: string;
  expires_at: string;
};

export type DriveWatchContext = DriveCredentialContext & {
  job_id: string;
  investigation_id: string;
  job_type: "connector_watch_renew";
  connector_version: number;
  selected_remote_ids: string[];
  enabled: boolean;
  interval_seconds: number;
  existing_channels: DriveWatchChannel[];
};

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;

function nullableString(value: unknown, maximum: number): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > maximum) throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  return value;
}

function parseDriveItem(value: unknown): DriveContextItem {
  const item = record(value);
  exactKeys(item, [
    "action", "remote_id", "local_object_type", "local_object_id", "remote_revision",
    "byte_size", "detail", "content_markdown", "current_local_version", "local_title",
  ]);
  if (!["add", "update", "unchanged", "conflict", "tombstone"].includes(String(item.action))
      || typeof item.remote_id !== "string" || item.remote_id.length < 1 || item.remote_id.length > 1024
      || !(item.local_object_type === null || item.local_object_type === "note")
      || !(item.local_object_id === null || isUuid(item.local_object_id))
      || !(item.remote_revision === null || (typeof item.remote_revision === "string" && item.remote_revision.length <= 512))) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  const currentLocalVersion = item.current_local_version === null
    ? null : boundedInteger(item.current_local_version, 1, Number.MAX_SAFE_INTEGER);
  return {
    action: item.action as DriveContextItem["action"],
    remote_id: item.remote_id,
    local_object_type: item.local_object_type,
    local_object_id: item.local_object_id,
    remote_revision: item.remote_revision,
    byte_size: boundedInteger(item.byte_size, 0, 1_073_741_824),
    detail: record(item.detail),
    content_markdown: nullableString(item.content_markdown, 900_000),
    current_local_version: currentLocalVersion,
    local_title: nullableString(item.local_title, 240),
  };
}

export function parseDriveContext(value: unknown): DriveContext {
  const item = record(value);
  exactKeys(item, [
    "job_id", "investigation_id", "investigation_slug", "job_type", "connector_id",
    "connector_version", "secret_reference", "selected_remote_ids", "query", "direction",
    "plan_id", "plan_hash", "items",
  ]);
  if (!isUuid(item.job_id) || !isUuid(item.investigation_id) || !isUuid(item.connector_id)
      || typeof item.investigation_slug !== "string"
      || !/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(item.investigation_slug)
      || !["connector_browse", "connector_sync"].includes(String(item.job_type))
      || typeof item.secret_reference !== "string"
      || !new RegExp(`^vault://[A-Za-z0-9][A-Za-z0-9_-]{0,63}/poli-track/google-drive/${item.connector_id}/tokens/[1-9][0-9]{0,9}$`).test(item.secret_reference)
      || !Array.isArray(item.selected_remote_ids)
      || item.selected_remote_ids.length < 1 || item.selected_remote_ids.length > 100
      || item.selected_remote_ids.some((id) => typeof id !== "string" || !DRIVE_FILE_ID.test(id))
      || new Set(item.selected_remote_ids).size !== item.selected_remote_ids.length
      || !Array.isArray(item.items) || item.items.length > 100) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  const connectorVersion = boundedInteger(item.connector_version, 1, Number.MAX_SAFE_INTEGER);
  const browse = item.job_type === "connector_browse";
  if (browse) {
    if (item.direction !== null || item.plan_id !== null || item.plan_hash !== null
        || item.items.length !== 0 || item.query === null || Array.isArray(item.query)
        || typeof item.query !== "object") throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  } else if (!isUuid(item.plan_id) || !isSha256(item.plan_hash)
      || !["pull", "push"].includes(String(item.direction)) || item.query !== null) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return {
    job_id: item.job_id,
    investigation_id: item.investigation_id,
    investigation_slug: item.investigation_slug,
    job_type: item.job_type as DriveContext["job_type"],
    connector_id: item.connector_id,
    connector_version: connectorVersion,
    secret_reference: item.secret_reference,
    selected_remote_ids: item.selected_remote_ids as string[],
    query: item.query as Record<string, unknown> | null,
    direction: item.direction as DriveContext["direction"],
    plan_id: item.plan_id as string | null,
    plan_hash: item.plan_hash as string | null,
    items: item.items.map(parseDriveItem),
  };
}

function parseDriveWatchChannel(value: unknown): DriveWatchChannel {
  const item = record(value);
  exactKeys(item, ["channel_id", "resource_id", "remote_id", "expires_at"]);
  if (!isUuid(item.channel_id)
      || typeof item.resource_id !== "string" || item.resource_id.length < 1 || item.resource_id.length > 1024
      || /[\0\r\n]/.test(item.resource_id)
      || typeof item.remote_id !== "string" || !DRIVE_FILE_ID.test(item.remote_id)
      || typeof item.expires_at !== "string" || Number.isNaN(Date.parse(item.expires_at))) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return {
    channel_id: item.channel_id, resource_id: item.resource_id,
    remote_id: item.remote_id, expires_at: new Date(item.expires_at).toISOString(),
  };
}

export function parseDriveWatchContext(value: unknown): DriveWatchContext {
  const item = record(value);
  exactKeys(item, [
    "job_id", "investigation_id", "job_type", "connector_id", "connector_version",
    "secret_reference", "selected_remote_ids", "enabled", "interval_seconds", "existing_channels",
  ]);
  if (!isUuid(item.job_id) || !isUuid(item.investigation_id) || !isUuid(item.connector_id)
      || item.job_type !== "connector_watch_renew" || typeof item.secret_reference !== "string"
      || !new RegExp(`^vault://[A-Za-z0-9][A-Za-z0-9_-]{0,63}/poli-track/google-drive/${item.connector_id}/tokens/[1-9][0-9]{0,9}$`).test(item.secret_reference)
      || !Array.isArray(item.selected_remote_ids)
      || item.selected_remote_ids.length < 1 || item.selected_remote_ids.length > 100
      || item.selected_remote_ids.some((id) => typeof id !== "string" || !DRIVE_FILE_ID.test(id))
      || new Set(item.selected_remote_ids).size !== item.selected_remote_ids.length
      || typeof item.enabled !== "boolean" || !Array.isArray(item.existing_channels)
      || item.existing_channels.length > 100) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  const channels = item.existing_channels.map(parseDriveWatchChannel);
  if (new Set(channels.map((channel) => channel.channel_id)).size !== channels.length
      || new Set(channels.map((channel) => channel.remote_id)).size !== channels.length
      || channels.some((channel) => !(item.selected_remote_ids as string[]).includes(channel.remote_id))) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return {
    job_id: item.job_id, investigation_id: item.investigation_id,
    job_type: item.job_type, connector_id: item.connector_id,
    connector_version: boundedInteger(item.connector_version, 1, Number.MAX_SAFE_INTEGER),
    secret_reference: item.secret_reference,
    selected_remote_ids: item.selected_remote_ids as string[],
    enabled: item.enabled,
    interval_seconds: boundedInteger(item.interval_seconds, 60, 86_400),
    existing_channels: channels,
  };
}

export function parseEvidenceContext(value: unknown): EvidenceContext {
  const item = record(value);
  exactKeys(item, [
    "job_id", "investigation_id", "evidence_id", "evidence_version_id",
    "encryption_mode", "blob_path", "plaintext_sha256", "ciphertext_sha256",
    "size_bytes", "media_type", "wrapped_key_ref", "locators", "derivation",
    "verification_state",
  ]);
  if (!isUuid(item.job_id) || !isUuid(item.investigation_id) || !isUuid(item.evidence_id)
      || !isUuid(item.evidence_version_id) || item.encryption_mode !== "server_searchable"
      || typeof item.blob_path !== "string" || !/^private\/[0-9a-f-]+\/[0-9a-f-]+\/[1-9][0-9]*$/.test(item.blob_path)
      || !isSha256(item.plaintext_sha256) || !isSha256(item.ciphertext_sha256)
      || typeof item.media_type !== "string" || item.media_type.length < 3 || item.media_type.length > 255
      || typeof item.wrapped_key_ref !== "string" || item.wrapped_key_ref.length < 1 || item.wrapped_key_ref.length > 1024
      || !Array.isArray(item.locators)
      || !["pending_hash", "malware_scan", "verified", "rejected"].includes(String(item.verification_state))) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return {
    job_id: item.job_id,
    investigation_id: item.investigation_id,
    evidence_id: item.evidence_id,
    evidence_version_id: item.evidence_version_id,
    encryption_mode: item.encryption_mode,
    blob_path: item.blob_path,
    plaintext_sha256: item.plaintext_sha256,
    ciphertext_sha256: item.ciphertext_sha256,
    size_bytes: boundedInteger(item.size_bytes, 1, 1_073_741_824),
    media_type: item.media_type,
    wrapped_key_ref: item.wrapped_key_ref,
    locators: item.locators,
    derivation: record(item.derivation),
    verification_state: item.verification_state as EvidenceContext["verification_state"],
  };
}

export function parseState(value: unknown): { state: string } {
  const item = record(value);
  if (typeof item.state !== "string") throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  return { state: item.state };
}

export function parseHeartbeat(value: unknown): { cancel_requested: boolean } {
  const item = record(value);
  if (typeof item.cancel_requested !== "boolean") throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  return { cancel_requested: item.cancel_requested };
}

export function parseCheckResult(value: unknown): { verification_state: EvidenceContext["verification_state"] } {
  const item = record(value);
  if (!["pending_hash", "malware_scan", "verified", "rejected"].includes(String(item.verification_state))) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return { verification_state: item.verification_state as EvidenceContext["verification_state"] };
}

export function parseChunksResult(value: unknown): { inserted: number; reused: number; chunk_count: number } {
  const item = record(value);
  return {
    inserted: boundedInteger(item.inserted, 0, 100),
    reused: boundedInteger(item.reused, 0, 100),
    chunk_count: boundedInteger(item.chunk_count, 1, 100),
  };
}

export type SafeProgress = { stage: string; current?: number; total?: number; message?: string };
export type SafeFailure = { code: string; message: string };
export type WorkerResult = Record<string, unknown>;

export type AnalysisResult = {
  format: "poli-track-analysis-v1";
  analysis_version: "deterministic-v1";
  job_type: AnalysisJobType;
  investigation_id: string;
  candidate_only: true;
  method: string;
  summary: Record<string, unknown>;
  items: unknown[];
  warnings: string[];
  source_fingerprint_sha256: string;
};

export function parseAnalysisResult(value: unknown, lease: WorkerLease): AnalysisResult {
  const item = record(value);
  exactKeys(item, [
    "format", "analysis_version", "job_type", "investigation_id", "candidate_only",
    "method", "summary", "items", "warnings", "source_fingerprint_sha256",
  ]);
  if (item.format !== "poli-track-analysis-v1" || item.analysis_version !== "deterministic-v1"
      || !ANALYSIS_JOB_TYPES.includes(item.job_type as AnalysisJobType)
      || item.job_type !== lease.job_type || item.investigation_id !== lease.investigation_id
      || item.candidate_only !== true || typeof item.method !== "string"
      || !/^[a-z][a-z0-9_]{2,119}$/.test(item.method)
      || !Array.isArray(item.items) || item.items.length > 200
      || !Array.isArray(item.warnings) || item.warnings.length < 1 || item.warnings.length > 10
      || item.warnings.some((warning) => typeof warning !== "string" || warning.length < 1 || warning.length > 500
        || /[\0\r\n]/.test(warning))
      || !isSha256(item.source_fingerprint_sha256)) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  const summary = record(item.summary);
  if (Buffer.byteLength(JSON.stringify(item), "utf8") > 950_000) {
    throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
  }
  return {
    format: item.format, analysis_version: item.analysis_version,
    job_type: item.job_type as AnalysisJobType, investigation_id: item.investigation_id as string,
    candidate_only: true, method: item.method, summary, items: item.items,
    warnings: item.warnings as string[], source_fingerprint_sha256: item.source_fingerprint_sha256 as string,
  };
}

export interface WorkerQueue {
  lease(workerIdentity: string, leaseSeconds: number): Promise<WorkerLease | null>;
  start(lease: WorkerLease, leaseSeconds: number): Promise<{ state: "running" | "cancelled" }>;
  heartbeat(lease: WorkerLease, progress: SafeProgress, leaseSeconds: number): Promise<{ cancel_requested: boolean }>;
  complete(lease: WorkerLease, result: WorkerResult): Promise<{ state: "completed" | "cancelled" }>;
  fail(lease: WorkerLease, failure: SafeFailure, retryable: boolean, retryDelaySeconds: number): Promise<{ state: string }>;
  evidenceContext(lease: WorkerLease): Promise<EvidenceContext>;
  recordEvidenceCheck(
    lease: WorkerLease,
    checkType: "ciphertext_sha256" | "plaintext_sha256" | "malware_scan" | "mime_validation" | "locator_validation",
    passed: boolean,
    inputSha256: string,
    detail: Record<string, unknown>,
  ): Promise<{ verification_state: EvidenceContext["verification_state"] }>;
  storeTextChunks(lease: WorkerLease, parserVersion: string, chunks: TextChunk[]): Promise<{
    inserted: number; reused: number; chunk_count: number;
  }>;
  close(): Promise<void>;
}

export interface DriveWorkerQueue extends WorkerQueue {
  driveContext(lease: WorkerLease): Promise<DriveContext>;
  driveWatchContext(lease: WorkerLease): Promise<DriveWatchContext>;
  rotateDriveSecret(
    lease: WorkerLease,
    connectorId: string,
    oldReference: string,
    newReference: string,
  ): Promise<void>;
}

export interface AnalysisWorkerQueue extends WorkerQueue {
  analysisResult(lease: WorkerLease): Promise<AnalysisResult>;
}

export type TextChunk = { chunk_index: number; content: string; locator: Record<string, unknown> };
export interface ArtifactSource {
  download(blobPath: string, destinationPath: string, maximumBytes: number, signal: AbortSignal): Promise<{
    sha256: string; sizeBytes: number;
  }>;
}
export interface KeyUnwrapper { unwrap(wrappedKey: string, signal: AbortSignal): Promise<Buffer> }
export interface MalwareScanner {
  scan(path: string, signal: AbortSignal): Promise<{ clean: boolean; engine: string; signatureVersion: string }>;
}
export type JobRuntime = { signal: AbortSignal; progress(update: SafeProgress): Promise<void> };
export type JobHandler = (lease: WorkerLease, runtime: JobRuntime) => Promise<WorkerResult>;
