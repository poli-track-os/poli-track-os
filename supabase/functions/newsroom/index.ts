import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.112.0";
import { z } from "npm:zod@4.2.0";
import { assertEvidenceBlobUploaded, assertUploadAllocationFresh } from "../_shared/evidence-storage.ts";
import { validateDiagramScene } from "../_shared/diagram-scene.ts";
import { decryptSafeEvidenceImage } from "../_shared/evidence-image.ts";
import { devicePublicKeyFingerprint } from "../_shared/companion-auth.ts";
import {
  decryptEvidenceDataKey,
  generateEvidenceDataKey,
  vaultTransitConfig,
} from "../_shared/vault-transit.ts";
import {
  buildGoogleDriveAuthorizationUrl,
  deriveGoogleDrivePkce,
  validateGoogleDriveSelection,
} from "../_shared/google-drive-oauth.ts";
import {
  currentGoogleDriveAccessToken,
  googleDriveSecretConfigs,
} from "../_shared/google-drive-session.ts";
import {
  deleteVaultKvSecretVersion,
  writeVaultKvSecret,
} from "../_shared/vault-kv.ts";

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const uuid = z.uuid();
const idempotency = z.string().min(16).max(128).regex(/^[A-Za-z0-9._:-]+$/);
const jsonObject = z.record(z.string(), z.unknown());
const timestamp = z.iso.datetime({ offset: true });
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const sourceType = z.enum([
  "official_registry", "official_filing", "parliamentary_declaration",
  "lobby_register", "procurement_register", "court_record",
  "sanctions_register", "reputable_secondary", "other",
]);
const evidenceMetadata = z.object({
  label: z.string().min(1).max(240),
  sensitivity: z.enum(["public", "restricted", "confidential", "source_sensitive"]),
  redistribution_policy: z.enum(["allowed", "metadata_only", "forbidden"]),
  retention_policy: z.string().min(1).max(120), ciphertext_sha256: sha256,
  plaintext_sha256: sha256.optional(), size_bytes: z.number().int().min(1).max(1_073_741_824),
  media_type: z.string().min(3).max(255), source_type: sourceType,
  source_uri: z.url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  }).optional(), source_record_id: z.string().max(512).optional(),
  retrieved_at: timestamp, observed_at: timestamp.optional(),
  connector_name: z.string().min(1).max(128), connector_version: z.string().min(1).max(64),
  parser_version: z.string().max(64).optional(), locators: z.array(jsonObject).max(100).optional(),
  derivation: jsonObject.optional(), wrapped_key_ref: z.string().min(1).max(1024).optional(),
  encrypted_provenance: z.string().min(1).max(65_536).optional(),
}).strict();
const changeItem = z.object({
  operation: z.enum(["create", "correct", "retract"]), subject_entity_id: uuid,
  predicate: z.string().regex(/^[a-z][a-z0-9_]*$/).max(80), object_entity_id: uuid.optional(),
  object_value: z.unknown().optional(),
  assertion_kind: z.enum(["observation", "extraction", "inference", "human_assertion"]),
  valid_from: timestamp.optional(), valid_to: timestamp.optional(), evidence_version_id: uuid,
  evidence_locator: jsonObject.refine((value) => Object.keys(value).length > 0),
  public_rendering: z.string().min(10).max(4000),
  supersedes_assertion_id: uuid.optional(),
}).strict().refine((value) => (value.object_entity_id === undefined) !== (value.object_value === undefined));
const analysisInput = z.object({
  investigation_id: uuid, input: jsonObject, idempotency_key: idempotency,
}).strict();
const connectorType = z.enum(["google_drive", "obsidian", "zotero"]);
const syncItem = z.object({
  action: z.enum(["add", "update", "unchanged", "conflict", "tombstone"]),
  remote_id: z.string().min(1).max(1024),
  local_object_type: z.enum(["note", "evidence", "diagram", "dossier"]).optional(),
  local_object_id: uuid.optional(), remote_revision: z.string().max(512).optional(),
  byte_size: z.number().int().min(0).max(1_073_741_824), detail: jsonObject.default({}),
}).strict();
const diagramReference = z.object({
  element_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  target_type: z.enum(["entity", "assertion", "evidence"]),
  target_id: uuid,
  locator: z.union([
    z.object({ whole_artifact: z.literal(true) }).strict(),
    z.object({ token: z.string().min(1).max(512).regex(/^[A-Za-z0-9._~-]+$/) }).strict(),
  ]),
}).strict();

const envelopeSchema = z.object({
  action: z.string().min(1).max(80).regex(/^[a-z][a-z0-9_]*$/),
  input: jsonObject,
}).strict();

const actionSchemas: Record<string, z.ZodObject> = {
  investigation_list: z.object({
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).max(100_000).default(0),
  }).strict(),
  investigation_create: z.object({
    idempotency_key: idempotency, title: z.string().min(2).max(240),
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120),
    summary: z.string().max(4000).optional(),
    encryption_mode: z.enum(["server_searchable", "end_to_end"]),
  }).strict(),
  investigation_get: z.object({ investigation_id: uuid }).strict(),
  investigation_update: z.object({
    investigation_id: uuid, expected_version: z.number().int().positive(),
    title: z.string().min(2).max(240), summary: z.string().max(4000).optional(),
    status: z.enum(["active", "archived", "legal_hold", "closed"]),
    idempotency_key: idempotency,
  }).strict(),
  investigation_member_set: z.object({
    investigation_id: uuid, editor_profile_id: uuid,
    role: z.enum(["owner", "editor", "reviewer", "viewer"]),
    access_state: z.enum(["active", "revoked"]), expires_at: timestamp.optional(),
    idempotency_key: idempotency,
  }).strict(),
  device_pairing_begin: z.object({
    key_id: z.string().min(8).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]+$/),
    request_public_key: z.string().regex(/^ed25519-spki:[A-Za-z0-9_-]{59,128}$/),
    age_recipient: z.string().regex(/^age1[0-9a-z]{20,100}$/),
    fingerprint: sha256, idempotency_key: idempotency,
  }).strict(),
  device_list: z.object({}).strict(),
  device_revoke: z.object({ device_id: uuid, idempotency_key: idempotency }).strict(),
  evidence_key_prepare: z.object({
    investigation_id: uuid, idempotency_key: idempotency,
  }).strict(),
  evidence_upload_begin: z.object({
    investigation_id: uuid, idempotency_key: idempotency, metadata: evidenceMetadata,
  }).strict(),
  evidence_upload_commit: z.object({
    upload_id: uuid, upload_token: z.string().min(32).max(256),
    idempotency_key: idempotency, metadata: evidenceMetadata,
  }).strict(),
  diagram_create: z.object({
    investigation_id: uuid, title: z.string().min(1).max(240),
    scene_json: jsonObject.optional(), scene_ciphertext: z.string().min(1).max(15_728_640).optional(),
    idempotency_key: idempotency,
  }).strict(),
  diagram_list: z.object({
    investigation_id: uuid, limit: z.number().int().min(1).max(100).default(100),
  }).strict(),
  diagram_get: z.object({
    diagram_id: uuid, version: z.number().int().positive().optional(),
  }).strict(),
  diagram_save: z.object({
    diagram_id: uuid, expected_version: z.number().int().positive(),
    scene_json: jsonObject.optional(), scene_ciphertext: z.string().min(1).max(15_728_640).optional(),
    references: z.array(diagramReference).max(1000),
    idempotency_key: idempotency,
  }).strict(),
  diagram_image_candidates: z.object({
    investigation_id: uuid, limit: z.number().int().min(1).max(100).default(50),
  }).strict(),
  diagram_image_get: z.object({ evidence_version_id: uuid }).strict(),
  evidence_get: z.object({ evidence_id: uuid, version: z.number().int().positive().optional() }).strict(),
  evidence_search: z.object({
    investigation_id: uuid, query: z.string().min(2).max(500),
    limit: z.number().int().min(1).max(50).default(20),
  }).strict(),
  evidence_annotate: z.object({
    evidence_version_id: uuid, locator: jsonObject,
    body: z.string().min(1).max(16_000).optional(),
    body_ciphertext: z.string().min(1).max(32_768).optional(),
    tags: z.array(z.string().min(1).max(80)).max(32).default([]),
    supersedes_annotation_id: uuid.optional(), idempotency_key: idempotency,
  }).strict(),
  diagram_export: z.object({
    diagram_id: uuid, format: z.enum(["svg", "png"]),
    expected_version: z.number().int().positive(), expected_scene_sha256: sha256,
    idempotency_key: idempotency,
  }).strict(),
  diagram_export_complete: z.object({
    job_id: uuid, export_sha256: sha256,
    size_bytes: z.number().int().min(1).max(26_214_400), idempotency_key: idempotency,
  }).strict(),
  changeset_create: z.object({
    investigation_id: uuid, title: z.string().min(2).max(240),
    rationale: z.string().min(10).max(8000), items: z.array(changeItem).min(1).max(100),
    idempotency_key: idempotency,
  }).strict(),
  changeset_list: z.object({
    investigation_id: uuid, limit: z.number().int().min(1).max(100).default(50),
  }).strict(),
  changeset_get: z.object({ changeset_id: uuid }).strict(),
  changeset_preview: z.object({ changeset_id: uuid, idempotency_key: idempotency }).strict(),
  changeset_publish: z.object({
    changeset_id: uuid, preview_sha256: sha256,
    expected_canonical_version: z.number().int().nonnegative(), idempotency_key: idempotency,
  }).strict(),
  review_record: z.object({
    changeset_id: uuid, decision: z.enum(["approve", "reject", "changes_requested"]),
    notes: z.string().min(10).max(8000), idempotency_key: idempotency,
  }).strict(),
  dispute_create: z.object({
    assertion_id: uuid, reason: z.string().min(20).max(8000),
    evidence_uri: z.url().optional(), idempotency_key: idempotency,
  }).strict(),
  job_get: z.object({ job_id: uuid }).strict(),
  sync_status: z.object({ job_id: uuid }).strict(),
  sync_cancel: z.object({ job_id: uuid, idempotency_key: idempotency }).strict(),
  connector_list: z.object({ investigation_id: uuid.optional() }).strict(),
  connector_authorize: z.object({
    investigation_id: uuid, connector_type: connectorType,
    execution_mode: z.enum(["server", "local_companion"]),
    display_name: z.string().min(1).max(160),
    local_root_id: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).optional(),
    device_id: uuid.optional(),
    selected_remote_ids: z.array(z.string().min(1).max(1024)).max(500).default([]),
    idempotency_key: idempotency,
  }).strict().superRefine((value, context) => {
    if (value.connector_type !== "zotero") return;
    if (value.execution_mode !== "local_companion" || !value.device_id || !value.local_root_id
        || value.selected_remote_ids.length < 1 || value.selected_remote_ids.length > 32
        || new Set(value.selected_remote_ids).size !== value.selected_remote_ids.length
        || value.selected_remote_ids.some((item) =>
          !/^collection:[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(item))) {
      context.addIssue({
        code: "custom",
        message: "Zotero requires a paired local service and one to thirty-two unique selected collections.",
      });
    }
  }),
  connector_picker_session: z.object({ connector_id: uuid }).strict(),
  connector_selection_complete: z.object({
    connector_id: uuid,
    selected_remote_ids: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,256}$/)).min(1).max(100),
  }).strict(),
  connector_browse: z.object({
    connector_id: uuid, query: jsonObject, idempotency_key: idempotency,
  }).strict(),
  connector_disconnect: z.object({ connector_id: uuid, idempotency_key: idempotency }).strict(),
  sync_plan: z.object({
    connector_id: uuid, direction: z.enum(["pull", "push"]),
    items: z.array(syncItem).max(500),
    requested_permissions: z.array(z.string().min(1).max(160)).max(10).default([]),
    idempotency_key: idempotency,
  }).strict(),
  sync_run: z.object({
    plan_id: uuid, plan_hash: sha256, confirmation: z.literal(true), idempotency_key: idempotency,
  }).strict(),
  sync_watch_set: z.object({
    connector_id: uuid, enabled: z.boolean(),
    interval_seconds: z.number().int().min(60).max(86_400), idempotency_key: idempotency,
  }).strict(),
  evidence_compare: analysisInput,
  entity_resolve_candidates: analysisInput,
  case_graph_trace: analysisInput,
  case_timeline_build: analysisInput,
  contradictions_find: analysisInput,
  dossier_build: analysisInput,
  review_queue_get: z.object({
    investigation_id: uuid, limit: z.number().int().min(1).max(100).default(50),
  }).strict(),
};

type Identity = { subject: string; clientId: string };

function allowedOrigins(): Set<string> {
  return new Set((Deno.env.get("NEWSROOM_APP_ORIGINS") ?? "")
    .split(",").map((origin) => origin.trim()).filter(Boolean));
}

function corsHeaders(origin: string | null): HeadersInit {
  const headers: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, content-type, x-request-id",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };
  if (origin && allowedOrigins().has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function response(origin: string | null, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(origin) });
}

function binaryImageResponse(origin: string | null, image: {
  bytes: Uint8Array; mediaType: string; width: number; height: number; sha256: string;
}, evidenceVersionId: string): Response {
  const headers = new Headers(corsHeaders(origin));
  // functions-js only preserves binary response bytes for octet-stream and PDF.
  // Carry the verified media type separately so the browser can reconstitute a
  // typed Blob after checking the response digest.
  headers.set("Content-Type", "application/octet-stream");
  headers.set("Content-Length", String(image.bytes.byteLength));
  headers.set("Content-Disposition", "inline");
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Evidence-Media-Type", image.mediaType);
  headers.set("X-Evidence-Version-Id", evidenceVersionId);
  headers.set("X-Content-Sha256", image.sha256);
  headers.set("X-Image-Width", String(image.width));
  headers.set("X-Image-Height", String(image.height));
  headers.set("Access-Control-Expose-Headers", "Content-Length, X-Evidence-Media-Type, X-Evidence-Version-Id, X-Content-Sha256, X-Image-Width, X-Image-Height");
  return new Response(image.bytes, { headers });
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3) return {};
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    return JSON.parse(atob(padded)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function authenticate(request: Request): Promise<Identity> {
  const auth = request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) throw new Error("AUTH_REQUIRED");
  const token = auth.slice(7);
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const clientId = Deno.env.get("NEWSROOM_BROWSER_CLIENT_ID");
  if (!url || !anon || !clientId) throw new Error("SERVER_MISCONFIGURED");
  const authClient = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) throw new Error("INVALID_SESSION");
  const payload = decodeJwtPayload(token);
  if (payload.sub !== data.user.id || payload.aal !== "aal2" || typeof payload.session_id !== "string") {
    throw new Error("MFA_REQUIRED");
  }
  return { subject: data.user.id, clientId };
}

function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("SERVER_MISCONFIGURED");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function rpcSpec(action: string, input: Record<string, unknown>, requestId: string): { name: string; args: Record<string, unknown> } {
  const common = { p_request_id: requestId };
  switch (action) {
    case "investigation_list": return {
      name: "newsroom_list_investigations",
      args: { p_limit: input.limit, p_offset: input.offset },
    };
    case "investigation_create": return {
      name: "newsroom_create_investigation",
      args: {
        p_idempotency_key: input.idempotency_key, p_title: input.title,
        p_slug: input.slug, p_summary: input.summary ?? "",
        p_encryption_mode: input.encryption_mode, ...common,
      },
    };
    case "investigation_get": return {
      name: "newsroom_get_investigation", args: { p_investigation_id: input.investigation_id, ...common },
    };
    case "investigation_update": return {
      name: "newsroom_update_investigation",
      args: {
        p_investigation_id: input.investigation_id, p_expected_version: input.expected_version,
        p_title: input.title, p_summary: input.summary ?? "", p_status: input.status,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "investigation_member_set": return {
      name: "newsroom_set_member",
      args: {
        p_investigation_id: input.investigation_id, p_target_editor_id: input.editor_profile_id,
        p_role: input.role, p_access_state: input.access_state, p_expires_at: input.expires_at ?? null,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "device_pairing_begin": return {
      name: "newsroom_device_pairing_begin",
      args: {
        p_key_id: input.key_id, p_request_public_key: input.request_public_key,
        p_age_recipient: input.age_recipient, p_fingerprint: input.fingerprint,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "device_list": return { name: "newsroom_device_list", args: {} };
    case "device_revoke": return {
      name: "newsroom_device_revoke",
      args: { p_device_id: input.device_id, p_idempotency_key: input.idempotency_key, ...common },
    };
    case "evidence_upload_begin": return {
      name: "newsroom_evidence_upload_begin",
      args: { p_investigation_id: input.investigation_id, p_idempotency_key: input.idempotency_key, p_metadata: input.metadata, ...common },
    };
    case "evidence_upload_commit": return {
      name: "newsroom_evidence_upload_commit",
      args: {
        p_upload_id: input.upload_id, p_upload_token: input.upload_token,
        p_metadata: input.metadata, p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "diagram_create": return {
      name: "newsroom_diagram_create",
      args: {
        p_investigation_id: input.investigation_id, p_title: input.title,
        p_scene_json: input.scene_json ?? (input.scene_ciphertext ? null : {
          type: "excalidraw", version: 2, elements: [], appState: {}, files: {},
        }),
        p_scene_ciphertext: input.scene_ciphertext ?? null,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "diagram_list": return {
      name: "newsroom_diagram_list",
      args: { p_investigation_id: input.investigation_id, p_limit: input.limit },
    };
    case "diagram_get": return {
      name: "newsroom_diagram_get_version",
      args: { p_diagram_id: input.diagram_id, p_version: input.version ?? null },
    };
    case "diagram_save": return {
      name: "newsroom_diagram_save",
      args: {
        p_diagram_id: input.diagram_id, p_expected_version: input.expected_version,
        p_scene_json: input.scene_json ?? null, p_scene_ciphertext: input.scene_ciphertext ?? null,
        p_references: input.references,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "diagram_image_candidates": return {
      name: "newsroom_diagram_image_candidates",
      args: { p_investigation_id: input.investigation_id, p_limit: input.limit },
    };
    case "evidence_get": return {
      name: "newsroom_evidence_get",
      args: { p_evidence_id: input.evidence_id, p_version: input.version ?? null, ...common },
    };
    case "evidence_search": return {
      name: "newsroom_evidence_search",
      args: { p_investigation_id: input.investigation_id, p_query: input.query, p_limit: input.limit },
    };
    case "evidence_annotate": return {
      name: "newsroom_evidence_annotate",
      args: {
        p_evidence_version_id: input.evidence_version_id, p_locator: input.locator,
        p_body: input.body ?? null, p_body_ciphertext: input.body_ciphertext ?? null,
        p_tags: input.tags, p_supersedes_annotation_id: input.supersedes_annotation_id ?? null,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "diagram_export": return {
      name: "newsroom_diagram_export",
      args: {
        p_diagram_id: input.diagram_id, p_format: input.format,
        p_expected_version: input.expected_version,
        p_expected_scene_sha256: input.expected_scene_sha256,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "diagram_export_complete": return {
      name: "newsroom_diagram_export_complete",
      args: {
        p_job_id: input.job_id, p_export_sha256: input.export_sha256,
        p_size_bytes: input.size_bytes, p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "changeset_create": return {
      name: "newsroom_changeset_create",
      args: {
        p_investigation_id: input.investigation_id, p_title: input.title,
        p_rationale: input.rationale, p_items: input.items,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "changeset_list": return {
      name: "newsroom_changeset_list",
      args: { p_investigation_id: input.investigation_id, p_limit: input.limit },
    };
    case "changeset_get": return {
      name: "newsroom_changeset_get",
      args: { p_changeset_id: input.changeset_id },
    };
    case "changeset_preview": return {
      name: "newsroom_changeset_preview",
      args: { p_changeset_id: input.changeset_id, p_idempotency_key: input.idempotency_key, ...common },
    };
    case "changeset_publish": return {
      name: "newsroom_changeset_publish",
      args: {
        p_changeset_id: input.changeset_id, p_preview_sha256: input.preview_sha256,
        p_expected_canonical_version: input.expected_canonical_version,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "review_record": return {
      name: "newsroom_review_record",
      args: {
        p_changeset_id: input.changeset_id, p_decision: input.decision,
        p_notes: input.notes, p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "dispute_create": return {
      name: "newsroom_dispute_create",
      args: {
        p_assertion_id: input.assertion_id, p_reason: input.reason,
        p_evidence_uri: input.evidence_uri ?? "", p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "job_get":
    case "sync_status": return { name: "newsroom_job_get", args: { p_job_id: input.job_id } };
    case "sync_cancel": return {
      name: "newsroom_job_cancel",
      args: { p_job_id: input.job_id, p_idempotency_key: input.idempotency_key, ...common },
    };
    case "connector_list": return {
      name: "newsroom_connector_list", args: { p_investigation_id: input.investigation_id },
    };
    case "connector_authorize": return {
      name: "newsroom_connector_authorize_bound",
      args: {
        p_investigation_id: input.investigation_id, p_connector_type: input.connector_type,
        p_execution_mode: input.execution_mode, p_pkce_code_challenge: input.pkce_code_challenge ?? null,
        p_display_name: input.display_name,
        p_local_root_id: input.local_root_id ?? null,
        p_selected_remote_ids: input.selected_remote_ids,
        p_device_id: input.device_id ?? null,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "connector_picker_session": return {
      name: "newsroom_drive_picker_context",
      args: { p_connector_id: input.connector_id },
    };
    case "connector_browse": return {
      name: "newsroom_connector_job_create",
      args: {
        p_connector_id: input.connector_id, p_operation: "browse", p_input: input.query,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "connector_disconnect": return {
      name: "newsroom_connector_disconnect",
      args: { p_connector_id: input.connector_id, p_idempotency_key: input.idempotency_key, ...common },
    };
    case "sync_plan": return {
      name: "newsroom_sync_plan_create",
      args: {
        p_connector_id: input.connector_id, p_direction: input.direction, p_items: input.items,
        p_requested_permissions: input.requested_permissions,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "sync_run": return {
      name: "newsroom_sync_run",
      args: {
        p_plan_id: input.plan_id, p_plan_hash: input.plan_hash,
        p_confirmation: input.confirmation, p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "sync_watch_set": return {
      name: "newsroom_sync_watch_set",
      args: {
        p_connector_id: input.connector_id, p_enabled: input.enabled,
        p_interval_seconds: input.interval_seconds,
        p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    case "review_queue_get": return {
      name: "newsroom_review_queue_get",
      args: { p_investigation_id: input.investigation_id, p_limit: input.limit },
    };
    case "evidence_compare":
    case "entity_resolve_candidates":
    case "case_graph_trace":
    case "case_timeline_build":
    case "contradictions_find":
    case "dossier_build": return {
      name: "newsroom_analysis_job_create",
      args: {
        p_investigation_id: input.investigation_id, p_job_type: action,
        p_input: input.input, p_idempotency_key: input.idempotency_key, ...common,
      },
    };
    default: throw new Error("UNSUPPORTED_ACTION");
  }
}

function safeRpcError(code?: string): { status: number; code: string; message: string } {
  if (code === "42501") return { status: 403, code, message: "Editor grant or investigation membership denied" };
  if (code === "40001") return { status: 409, code, message: "Version conflict; reload before retrying" };
  if (code === "55P03") return { status: 423, code, message: "Diagram has another active editor lease" };
  if (code === "0A000") return { status: 409, code, message: "This E2EE operation must run in the local companion" };
  if (code === "23505") return { status: 409, code, message: "Idempotency key was already used for different content" };
  return { status: 400, code: code ?? "VALIDATION_FAILED", message: "Newsroom request failed validation" };
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins().has(origin)) return response(origin, { error: { code: "ORIGIN_DENIED" } }, 403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (request.method !== "POST") return response(origin, { error: { code: "METHOD_NOT_ALLOWED" } }, 405);

  try {
    const identity = await authenticate(request);
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_REQUEST_BYTES) return response(origin, { error: { code: "PAYLOAD_TOO_LARGE" } }, 413);
    let decoded: unknown;
    try {
      decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch {
      return response(origin, { error: { code: "BAD_JSON" } }, 400);
    }
    const envelope = envelopeSchema.safeParse(decoded);
    if (!envelope.success) return response(origin, { error: { code: "INVALID_ENVELOPE" } }, 400);
    const schema = actionSchemas[envelope.data.action];
    if (!schema) return response(origin, { error: { code: "UNSUPPORTED_ACTION" } }, 400);
    const parsed = schema.safeParse(envelope.data.input);
    if (!parsed.success) return response(origin, { error: { code: "INVALID_INPUT" } }, 400);
    if (envelope.data.action === "device_pairing_begin") {
      const input = parsed.data as { request_public_key: string; fingerprint: string };
      try {
        if (await devicePublicKeyFingerprint(input.request_public_key) !== input.fingerprint) {
          return response(origin, { error: { code: "DEVICE_FINGERPRINT_MISMATCH" } }, 400);
        }
      } catch {
        return response(origin, { error: { code: "INVALID_DEVICE_PUBLIC_KEY" } }, 400);
      }
    }
    if (envelope.data.action === "connector_authorize") {
      const input = parsed.data as {
        connector_type: string; execution_mode: string; device_id?: string; local_root_id?: string;
      };
      if ((input.execution_mode === "local_companion") !== Boolean(input.device_id && input.local_root_id)) {
        return response(origin, { error: { code: "INVALID_CONNECTOR_DEVICE_BINDING" } }, 400);
      }
      if ((input.connector_type === "google_drive") !== (input.execution_mode === "server")) {
        return response(origin, { error: { code: "INVALID_CONNECTOR_EXECUTION_MODE" } }, 400);
      }
    }
    if ((envelope.data.action === "diagram_create" || envelope.data.action === "diagram_save") && parsed.data.scene_json) {
      const validation = validateDiagramScene(parsed.data.scene_json);
      if (!validation.valid) {
        return response(origin, { error: { code: "INVALID_DIAGRAM_SCENE", message: validation.reason } }, 400);
      }
    }
    if (envelope.data.action === "diagram_create" || envelope.data.action === "diagram_save") {
      const diagramInput = parsed.data as { scene_json?: unknown; scene_ciphertext?: string };
      const supplied = Number(diagramInput.scene_json !== undefined) + Number(diagramInput.scene_ciphertext !== undefined);
      if ((envelope.data.action === "diagram_create" && supplied > 1)
          || (envelope.data.action === "diagram_save" && supplied !== 1)) {
        return response(origin, { error: { code: "INVALID_DIAGRAM_PAYLOAD" } }, 400);
      }
    }
    if (envelope.data.action === "connector_list" && parsed.data.investigation_id === undefined) {
      return response(origin, { connectors: [
        { type: "google_drive", modes: ["server"], scope: "drive.file", picker_required: true, managed_push_only: true },
        { type: "obsidian", modes: ["local_companion"], managed_push_only: true },
        { type: "zotero", modes: ["local_companion"], api_version: 3, managed_push_only: true },
      ] });
    }
    const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
    const db = serviceClient();
    if (envelope.data.action === "diagram_image_get") {
      const input = parsed.data as { evidence_version_id: string };
      const { data: authorized, error: authorizationError } = await db.rpc("newsroom_diagram_image_authorize", {
        p_subject: identity.subject,
        p_oauth_client_id: identity.clientId,
        p_evidence_version_id: input.evidence_version_id,
        p_request_id: requestId,
      });
      if (authorizationError) {
        const safe = safeRpcError(authorizationError.code);
        return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
      }
      if (!authorized || typeof authorized !== "object" || Array.isArray(authorized)) throw new Error("EVIDENCE_IMAGE_UNSAFE");
      const metadata = authorized as Record<string, unknown>;
      if (typeof metadata.blob_path !== "string" || typeof metadata.wrapped_key_ref !== "string"
          || typeof metadata.encryption_context !== "string" || typeof metadata.plaintext_sha256 !== "string"
          || typeof metadata.ciphertext_sha256 !== "string" || typeof metadata.media_type !== "string") {
        throw new Error("EVIDENCE_IMAGE_UNSAFE");
      }
      const downloaded = await db.storage.from("newsroom-evidence").download(metadata.blob_path);
      if (downloaded.error || !downloaded.data) throw new Error("EVIDENCE_IMAGE_UNAVAILABLE");
      const envelopeBytes = new Uint8Array(await downloaded.data.arrayBuffer());
      const envelopeSha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", envelopeBytes)),
        (value) => value.toString(16).padStart(2, "0")).join("");
      if (envelopeSha256 !== metadata.ciphertext_sha256) throw new Error("EVIDENCE_IMAGE_UNSAFE");
      const plaintextKey = await decryptEvidenceDataKey(
        vaultTransitConfig((name) => Deno.env.get(name)), metadata.wrapped_key_ref,
      );
      const image = await decryptSafeEvidenceImage({
        envelope: envelopeBytes,
        plaintextKeyBase64: plaintextKey,
        encryptionContext: metadata.encryption_context,
        expectedPlaintextSha256: metadata.plaintext_sha256,
        mediaType: metadata.media_type,
      });
      return binaryImageResponse(origin, image, input.evidence_version_id);
    }
    if (envelope.data.action === "evidence_key_prepare") {
      const input = parsed.data as { investigation_id: string; idempotency_key: string };
      const { data: begun, error: beginError } = await db.rpc("newsroom_evidence_key_prepare_begin", {
        p_subject: identity.subject,
        p_oauth_client_id: identity.clientId,
        p_investigation_id: input.investigation_id,
        p_idempotency_key: input.idempotency_key,
        p_request_id: requestId,
      });
      if (beginError) {
        const safe = safeRpcError(beginError.code);
        return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
      }
      if (!begun || typeof begun !== "object" || Array.isArray(begun)) throw new Error("KEY_ALLOCATION_INVALID");
      const allocation = begun as Record<string, unknown>;
      if (typeof allocation.allocation_id !== "string"
          || typeof allocation.encryption_context !== "string"
          || allocation.envelope_format !== "poli-aes256-gcm-v1"
          || typeof allocation.expires_at !== "string"
          || new Date(allocation.expires_at).getTime() <= Date.now()
          || !["pending", "ready"].includes(String(allocation.status))) {
        throw new Error("KEY_ALLOCATION_INVALID");
      }
      const vault = vaultTransitConfig((name) => Deno.env.get(name));
      let plaintextDataKeyBase64: string;
      let wrappedKeyRef: string;
      if (allocation.status === "pending") {
        const generated = await generateEvidenceDataKey(vault);
        plaintextDataKeyBase64 = generated.plaintextDataKeyBase64;
        wrappedKeyRef = generated.wrappedKeyRef;
        const { data: completed, error: completeError } = await db.rpc("newsroom_evidence_key_prepare_complete", {
          p_subject: identity.subject,
          p_oauth_client_id: identity.clientId,
          p_allocation_id: allocation.allocation_id,
          p_encryption_context: allocation.encryption_context,
          p_wrapped_key_ref: wrappedKeyRef,
          p_request_id: requestId,
        });
        if (completeError || !completed || typeof completed !== "object" || Array.isArray(completed)) {
          if (completeError) {
            const safe = safeRpcError(completeError.code);
            return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
          }
          throw new Error("KEY_ALLOCATION_INVALID");
        }
      } else {
        if (typeof allocation.wrapped_key_ref !== "string") throw new Error("KEY_ALLOCATION_INVALID");
        wrappedKeyRef = allocation.wrapped_key_ref;
        plaintextDataKeyBase64 = await decryptEvidenceDataKey(vault, wrappedKeyRef);
      }
      return response(origin, {
        allocation_id: allocation.allocation_id,
        encryption_context: allocation.encryption_context,
        envelope_format: allocation.envelope_format,
        wrapped_key_ref: wrappedKeyRef,
        plaintext_data_key_base64: plaintextDataKeyBase64,
        expires_at: allocation.expires_at,
      });
    }
    if (envelope.data.action === "connector_authorize"
        && parsed.data.connector_type === "google_drive"
        && parsed.data.execution_mode === "server") {
      const input = parsed.data as {
        investigation_id: string; connector_type: "google_drive"; execution_mode: "server";
        display_name: string; selected_remote_ids: string[]; idempotency_key: string;
      };
      if (input.selected_remote_ids.length !== 0) {
        return response(origin, { error: { code: "DRIVE_PICKER_REQUIRED" } }, 400);
      }
      const pkceSecret = Deno.env.get("GOOGLE_DRIVE_PKCE_SECRET") ?? "";
      const pkce = await deriveGoogleDrivePkce(
        pkceSecret,
        [identity.subject, identity.clientId, input.investigation_id, input.idempotency_key].join("|"),
      );
      const configs = googleDriveSecretConfigs((name) => Deno.env.get(name));
      const spec = rpcSpec(envelope.data.action, { ...input, pkce_code_challenge: pkce.challenge }, requestId);
      const { data, error } = await db.rpc(spec.name, {
        p_subject: identity.subject, p_oauth_client_id: identity.clientId, ...spec.args,
      });
      if (error) {
        const safe = safeRpcError(error.code);
        return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("DRIVE_AUTHORIZATION_INVALID");
      const result = data as Record<string, unknown>;
      if (typeof result.connector_id !== "string" || typeof result.oauth_state !== "string") {
        throw new Error("DRIVE_AUTHORIZATION_INVALID");
      }
      const { data: pending, error: pendingError } = await db.rpc("newsroom_drive_oauth_pending", {
        p_oauth_state: result.oauth_state,
      });
      if (pendingError || !pending || typeof pending !== "object" || Array.isArray(pending)
          || (pending as Record<string, unknown>).connector_id !== result.connector_id
          || (pending as Record<string, unknown>).oauth_pkce_challenge !== pkce.challenge) {
        throw new Error("DRIVE_AUTHORIZATION_INVALID");
      }
      let materialReference = (pending as Record<string, unknown>).oauth_material_reference;
      if (materialReference === null) {
        const written = await writeVaultKvSecret(configs.vault, result.connector_id, "pkce", {
          verifier: pkce.verifier,
          challenge: pkce.challenge,
          expires_at: result.oauth_expires_at,
        });
        const { error: attachError } = await db.rpc("newsroom_drive_oauth_material_attach", {
          p_connector_id: result.connector_id,
          p_oauth_state: result.oauth_state,
          p_material_reference: written,
          p_request_id: requestId,
        });
        if (attachError) {
          await deleteVaultKvSecretVersion(configs.vault, written).catch(() => undefined);
          const safe = safeRpcError(attachError.code);
          return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
        }
        materialReference = written;
      }
      if (typeof materialReference !== "string") throw new Error("DRIVE_AUTHORIZATION_INVALID");
      result.authorization_url = buildGoogleDriveAuthorizationUrl(
        configs.oauth, result.oauth_state, pkce.challenge,
      ).toString();
      result.picker_required = true;
      result.provider_tokens_accepted_here = false;
      delete result.oauth_state;
      return response(origin, result);
    }
    if (envelope.data.action === "connector_picker_session"
        || envelope.data.action === "connector_selection_complete") {
      const connectorId = String(parsed.data.connector_id);
      const { data: context, error: contextError } = await db.rpc("newsroom_drive_picker_context", {
        p_subject: identity.subject,
        p_oauth_client_id: identity.clientId,
        p_connector_id: connectorId,
      });
      if (contextError) {
        const safe = safeRpcError(contextError.code);
        return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
      }
      if (!context || typeof context !== "object" || Array.isArray(context)
          || typeof (context as Record<string, unknown>).secret_reference !== "string") {
        throw new Error("DRIVE_PICKER_CONTEXT_INVALID");
      }
      const configs = googleDriveSecretConfigs((name) => Deno.env.get(name));
      const session = await currentGoogleDriveAccessToken({
        connectorId,
        secretReference: (context as Record<string, unknown>).secret_reference as string,
        oauth: configs.oauth,
        vault: configs.vault,
        rotateReference: async (oldReference, newReference) => {
          const { error } = await db.rpc("newsroom_drive_secret_rotate", {
            p_connector_id: connectorId,
            p_old_reference: oldReference,
            p_new_reference: newReference,
            p_actor: "oauth-picker-refresh",
          });
          if (error) throw new Error("DRIVE_SECRET_ROTATION_FAILED");
        },
      });
      if (envelope.data.action === "connector_picker_session") {
        return response(origin, {
          connector_id: connectorId,
          access_token: session.accessToken,
          picker_api_key: configs.oauth.pickerApiKey,
          picker_app_id: configs.oauth.pickerAppId,
          scope: "https://www.googleapis.com/auth/drive.file",
        });
      }
      const selectionInput = parsed.data as { connector_id: string; selected_remote_ids: string[] };
      const files = await validateGoogleDriveSelection(
        selectionInput.selected_remote_ids, session.accessToken,
      );
      const { data: completed, error: completionError } = await db.rpc("newsroom_drive_selection_complete", {
        p_subject: identity.subject,
        p_oauth_client_id: identity.clientId,
        p_connector_id: connectorId,
        p_selected_files: files.map((file) => ({
          id: file.id, name: file.name, mime_type: file.mimeType, version: file.version,
          modified_time: file.modifiedTime, ...(file.sizeBytes === undefined ? {} : { size_bytes: file.sizeBytes }),
          web_view_link: file.webViewLink,
        })),
        p_request_id: requestId,
      });
      if (completionError) {
        const safe = safeRpcError(completionError.code);
        return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
      }
      return response(origin, completed);
    }
    const spec = rpcSpec(envelope.data.action, parsed.data, requestId);
    if (envelope.data.action === "evidence_upload_commit") {
      const input = parsed.data as { upload_id: string; metadata: { size_bytes: number } };
      await assertEvidenceBlobUploaded(db, input.upload_id, input.metadata.size_bytes);
    }
    const { data, error } = await db.rpc(spec.name, {
      p_subject: identity.subject, p_oauth_client_id: identity.clientId, ...spec.args,
    });
    if (error) {
      const safe = safeRpcError(error.code);
      return response(origin, { error: { code: safe.code, message: safe.message } }, safe.status);
    }
    if (envelope.data.action === "evidence_upload_begin" && data && typeof data === "object" && !Array.isArray(data)) {
      const result = data as Record<string, unknown>;
      if (typeof result.blob_path !== "string") return response(origin, { error: { code: "INVALID_UPLOAD_ALLOCATION" } }, 500);
      assertUploadAllocationFresh(result);
      const signed = await db.storage.from("newsroom-evidence").createSignedUploadUrl(result.blob_path, { upsert: false });
      if (signed.error) return response(origin, { error: { code: "UPLOAD_ALLOCATION_FAILED" } }, 500);
      result.upload_url = signed.data.signedUrl;
      result.storage_token = signed.data.token;
      result.upload_method = "PUT";
    }
    if (envelope.data.action === "evidence_get" && data && typeof data === "object" && !Array.isArray(data)) {
      const result = data as Record<string, unknown>;
      const permitted = result.encryption_mode === "end_to_end" || result.verification_state === "verified";
      if (typeof result.blob_path === "string" && permitted) {
        const signed = await db.storage.from("newsroom-evidence").createSignedUrl(result.blob_path, 300);
        if (!signed.error) result.download_url = signed.data.signedUrl;
      }
      delete result.blob_path;
    }
    return response(origin, data);
  } catch (error) {
    const code = error instanceof Error ? error.message : "INTERNAL_ERROR";
    const status = code === "MFA_REQUIRED" ? 403 : code === "AUTH_REQUIRED" || code === "INVALID_SESSION" ? 401 :
      code === "UPLOAD_EXPIRED" ? 410 : code === "UPLOAD_STORAGE_UNAVAILABLE" ? 503 :
      code === "EVIDENCE_IMAGE_UNSAFE" ? 422 : code === "EVIDENCE_IMAGE_UNAVAILABLE" ? 503 :
      code.startsWith("UPLOAD_") ? 409 :
      code === "CONNECTOR_OAUTH_NOT_CONFIGURED" || code.startsWith("VAULT_") ? 503 : 500;
    const message = code === "MFA_REQUIRED" ? "A verified aal2 MFA session is required" :
      status === 401 ? "A valid newsroom session is required" :
      status === 410 ? "The upload allocation expired; begin a new upload" :
      status === 422 ? "The verified image failed integrity or safe-dimension validation" :
      code === "EVIDENCE_IMAGE_UNAVAILABLE" ? "The verified image is temporarily unavailable" :
      status === 409 ? "The exact encrypted artifact must finish uploading before commit" :
      code === "UPLOAD_STORAGE_UNAVAILABLE" ? "Private evidence storage is unavailable" :
      code.startsWith("VAULT_") ? "The evidence key service is unavailable" :
      status === 503 ? "Google Drive OAuth, PKCE callback, and Vault storage are not configured" :
      "Newsroom service is unavailable";
    return response(origin, { error: { code, message } }, status);
  }
});
