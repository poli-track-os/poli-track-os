import { McpServer, type AuthInfo } from "npm:@modelcontextprotocol/server@2.0.0";
import { createClient } from "npm:@supabase/supabase-js@2.112.0";
import { z } from "npm:zod@4.2.0";
import { assertEvidenceBlobUploaded, assertUploadAllocationFresh } from "../_shared/evidence-storage.ts";
import {
  buildGoogleDriveAuthorizationUrl,
  deriveGoogleDrivePkce,
} from "../_shared/google-drive-oauth.ts";
import { googleDriveSecretConfigs } from "../_shared/google-drive-session.ts";
import { deleteVaultKvSecretVersion, writeVaultKvSecret } from "../_shared/vault-kv.ts";

const uuid = z.uuid();
const idempotencyKey = z.string().min(16).max(128).regex(/^[A-Za-z0-9._:-]+$/);
const timestamp = z.iso.datetime({ offset: true });
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const jsonObject = z.record(z.string(), z.unknown());
const requestId = () => crypto.randomUUID();

type RpcArgs = Record<string, unknown>;

function hasScopes(authInfo: AuthInfo, required: readonly string[]): boolean {
  return required.every((scope) => authInfo.scopes.includes(scope));
}

function subjectFromAuth(authInfo: AuthInfo): string {
  const subject = authInfo.extra?.subject;
  if (typeof subject !== "string" || subject.length === 0) {
    throw new Error("Authenticated token lacks a subject");
  }
  return subject;
}

function client() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase service configuration is missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function safeFailure(error: { code?: string; message?: string }): Error & { code?: string } {
  const messages: Record<string, string> = {
    "42501": "The editor grant, scope, or investigation membership does not permit this operation",
    "40001": "The record changed; reload and retry with the current expected version",
    "55P03": "The diagram currently has another active editor lease",
    "0A000": "This operation must run in the local companion for an end-to-end encrypted investigation",
    "23505": "The idempotency key was already used for different content",
  };
  const failure = new Error(messages[error.code ?? ""] ?? "Newsroom request failed validation") as Error & { code?: string };
  failure.code = error.code;
  return failure;
}

async function rpc(authInfo: AuthInfo, name: string, args: RpcArgs): Promise<Record<string, unknown>> {
  const supabase = client();
  const { data, error } = await supabase.rpc(name, {
    p_subject: subjectFromAuth(authInfo),
    p_oauth_client_id: authInfo.clientId,
    ...args,
  });
  if (error) throw safeFailure(error);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Newsroom service returned an invalid response");
  }
  return data as Record<string, unknown>;
}

function success(result: Record<string, unknown>, message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: result,
  };
}

function registerRpcTool(
  server: McpServer,
  authInfo: AuthInfo,
  definition: {
    name: string;
    title: string;
    description: string;
    scopes: readonly string[];
    schema: z.ZodObject;
    rpcName: string;
    args: (input: Record<string, unknown>) => RpcArgs;
    message: (result: Record<string, unknown>) => string;
    readOnly?: boolean;
    before?: (input: Record<string, unknown>) => Promise<void>;
    after?: (result: Record<string, unknown>, input: Record<string, unknown>) => Promise<void> | void;
  },
): void {
  if (!hasScopes(authInfo, definition.scopes)) return;
  server.registerTool(
    definition.name,
    {
      title: definition.title,
      description: definition.description,
      inputSchema: definition.schema,
      annotations: {
        readOnlyHint: definition.readOnly ?? false,
        destructiveHint: false,
        idempotentHint: definition.readOnly ?? false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        await definition.before?.(input);
        const result = await rpc(authInfo, definition.rpcName, definition.args(input));
        await definition.after?.(result, input);
        return success(result, definition.message(result));
      } catch (error) {
        const failure = error as Error & { code?: string };
        return {
          content: [{ type: "text" as const, text: failure.message }],
          structuredContent: { error: { code: failure.code ?? "VALIDATION_FAILED", message: failure.message } },
          isError: true,
        };
      }
    },
  );
}

const investigationCreateSchema = z.object({
  idempotency_key: idempotencyKey,
  title: z.string().min(2).max(240),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120),
  summary: z.string().max(4000).optional(),
  encryption_mode: z.enum(["server_searchable", "end_to_end"]),
}).strict();

const investigationGetSchema = z.object({ investigation_id: uuid }).strict();

const investigationUpdateSchema = z.object({
  investigation_id: uuid,
  expected_version: z.number().int().positive(),
  title: z.string().min(2).max(240),
  summary: z.string().max(4000).optional(),
  status: z.enum(["active", "archived", "legal_hold", "closed"]),
  idempotency_key: idempotencyKey,
}).strict();

const memberSetSchema = z.object({
  investigation_id: uuid,
  editor_profile_id: uuid,
  role: z.enum(["owner", "editor", "reviewer", "viewer"]),
  access_state: z.enum(["active", "revoked"]),
  expires_at: timestamp.optional(),
  idempotency_key: idempotencyKey,
}).strict();

const sourceType = z.enum([
  "official_registry", "official_filing", "parliamentary_declaration",
  "lobby_register", "procurement_register", "court_record",
  "sanctions_register", "reputable_secondary", "other",
]);

const evidenceMetadataSchema = z.object({
  label: z.string().min(1).max(240),
  sensitivity: z.enum(["public", "restricted", "confidential", "source_sensitive"]),
  redistribution_policy: z.enum(["allowed", "metadata_only", "forbidden"]),
  retention_policy: z.string().min(1).max(120),
  ciphertext_sha256: sha256,
  plaintext_sha256: sha256.optional(),
  size_bytes: z.number().int().min(1).max(1_073_741_824),
  media_type: z.string().min(3).max(255),
  source_type: sourceType,
  source_uri: z.url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  }).optional(),
  source_record_id: z.string().max(512).optional(),
  retrieved_at: timestamp,
  observed_at: timestamp.optional(),
  connector_name: z.string().min(1).max(128),
  connector_version: z.string().min(1).max(64),
  parser_version: z.string().max(64).optional(),
  locators: z.array(jsonObject).max(100).optional(),
  derivation: jsonObject.optional(),
  wrapped_key_ref: z.string().min(1).max(1024).optional(),
  encrypted_provenance: z.string().min(1).max(65_536).optional(),
}).strict();

const evidenceBeginSchema = z.object({
  investigation_id: uuid,
  idempotency_key: idempotencyKey,
  metadata: evidenceMetadataSchema,
}).strict();

const evidenceCommitSchema = z.object({
  upload_id: uuid,
  upload_token: z.string().min(32).max(256),
  idempotency_key: idempotencyKey,
  metadata: evidenceMetadataSchema,
}).strict();

const diagramCreateSchema = z.object({
  investigation_id: uuid,
  title: z.string().min(1).max(240),
  scene_ciphertext: z.string().min(1).max(65_536).optional(),
  idempotency_key: idempotencyKey,
}).strict();

const diagramGetSchema = z.object({
  diagram_id: uuid, version: z.number().int().positive().optional(),
}).strict();
const diagramExportSchema = z.object({
  diagram_id: uuid,
  format: z.enum(["svg", "png"]),
  expected_version: z.number().int().positive(),
  expected_scene_sha256: sha256,
  idempotency_key: idempotencyKey,
}).strict();

const changeItemSchema = z.object({
  operation: z.enum(["create", "correct", "retract"]),
  subject_entity_id: uuid,
  predicate: z.string().regex(/^[a-z][a-z0-9_]*$/).max(80),
  object_entity_id: uuid.optional(),
  object_value: z.unknown().optional(),
  assertion_kind: z.enum(["observation", "extraction", "inference", "human_assertion"]),
  valid_from: timestamp.optional(),
  valid_to: timestamp.optional(),
  evidence_version_id: uuid,
  evidence_locator: jsonObject.refine((value) => Object.keys(value).length > 0),
  public_rendering: z.string().min(10).max(4000),
  supersedes_assertion_id: uuid.optional(),
}).strict().refine((value) => (value.object_entity_id === undefined) !== (value.object_value === undefined), {
  message: "exactly one object_entity_id or object_value is required",
});

const changesetCreateSchema = z.object({
  investigation_id: uuid,
  title: z.string().min(2).max(240),
  rationale: z.string().min(10).max(8000),
  items: z.array(changeItemSchema).min(1).max(100),
  idempotency_key: idempotencyKey,
}).strict();

const changesetListSchema = z.object({
  investigation_id: uuid,
  limit: z.number().int().min(1).max(100).default(50),
}).strict();

const changesetGetSchema = z.object({ changeset_id: uuid }).strict();

const changesetPreviewSchema = z.object({
  changeset_id: uuid,
  idempotency_key: idempotencyKey,
}).strict();
const changesetPublishSchema = z.object({
  changeset_id: uuid,
  preview_sha256: sha256,
  expected_canonical_version: z.number().int().nonnegative(),
  idempotency_key: idempotencyKey,
}).strict();
const reviewSchema = z.object({
  changeset_id: uuid,
  decision: z.enum(["approve", "reject", "changes_requested"]),
  notes: z.string().min(10).max(8000),
  idempotency_key: idempotencyKey,
}).strict();
const disputeSchema = z.object({
  assertion_id: uuid,
  reason: z.string().min(20).max(8000),
  evidence_uri: z.url().optional(),
  idempotency_key: idempotencyKey,
}).strict();

const evidenceGetSchema = z.object({ evidence_id: uuid, version: z.number().int().positive().optional() }).strict();
const evidenceSearchSchema = z.object({
  investigation_id: uuid,
  query: z.string().min(2).max(500),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();
const evidenceAnnotateSchema = z.object({
  evidence_version_id: uuid,
  locator: jsonObject.refine((value) => Object.keys(value).length > 0),
  body: z.string().min(1).max(16_000).optional(),
  body_ciphertext: z.string().min(1).max(32_768).optional(),
  tags: z.array(z.string().min(1).max(80)).max(32).default([]),
  supersedes_annotation_id: uuid.optional(),
  idempotency_key: idempotencyKey,
}).strict();
const entityKind = z.enum([
  "person", "party", "country", "committee", "proposal", "lobby_org",
  "gov_agency", "budget_function", "media_outlet", "event", "document",
  "company", "business_person", "foreign_principal", "religious_org", "unknown",
]);
const analysisToolDefinitions = [
  ["evidence_compare", "Compare evidence", "evidence_compare", z.object({
    investigation_id: uuid,
    input: z.object({
      evidence_version_ids: z.array(uuid).min(2).max(10),
      excerpt_limit: z.number().int().min(1).max(10).default(5),
    }).strict(),
    idempotency_key: idempotencyKey,
  }).strict()],
  ["entity_resolve_candidates", "Resolve entity candidates", "entity_resolve_candidates", z.object({
    investigation_id: uuid,
    input: z.object({
      name: z.string().trim().min(2).max(240), kind: entityKind.optional(),
      limit: z.number().int().min(1).max(25).default(10),
    }).strict(),
    idempotency_key: idempotencyKey,
  }).strict()],
  ["case_graph_trace", "Trace case graph", "case_graph_trace", z.object({
    investigation_id: uuid,
    input: z.object({
      entity_id: uuid, maximum_depth: z.number().int().min(1).max(3).default(2),
      maximum_edges: z.number().int().min(1).max(100).default(50),
    }).strict(),
    idempotency_key: idempotencyKey,
  }).strict()],
  ["case_timeline_build", "Build case timeline", "case_timeline_build", z.object({
    investigation_id: uuid,
    input: z.object({
      entity_id: uuid.optional(), limit: z.number().int().min(1).max(200).default(100),
    }).strict(),
    idempotency_key: idempotencyKey,
  }).strict()],
  ["contradictions_find", "Find contradiction candidates", "contradictions_find", z.object({
    investigation_id: uuid,
    input: z.object({
      entity_id: uuid.optional(), predicate: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/).optional(),
      limit: z.number().int().min(1).max(50).default(25),
    }).strict(),
    idempotency_key: idempotencyKey,
  }).strict()],
  ["dossier_build", "Build evidence dossier", "dossier_build", z.object({
    investigation_id: uuid,
    input: z.object({
      entity_id: uuid, limit: z.number().int().min(1).max(100).default(100),
    }).strict(),
    idempotency_key: idempotencyKey,
  }).strict()],
] as const;
const jobGetSchema = z.object({ job_id: uuid }).strict();
const jobCancelSchema = z.object({ job_id: uuid, idempotency_key: idempotencyKey }).strict();
const queueSchema = z.object({ investigation_id: uuid, limit: z.number().int().min(1).max(100).default(50) }).strict();
const connectorType = z.enum(["google_drive", "obsidian", "zotero"]);
const connectorAuthorizeSchema = z.object({
  investigation_id: uuid, connector_type: connectorType,
  execution_mode: z.enum(["server", "local_companion"]),
  display_name: z.string().min(1).max(160),
  local_root_id: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).optional(),
  device_id: uuid.optional(),
  selected_remote_ids: z.array(z.string().min(1).max(1024)).max(500).default([]),
  idempotency_key: idempotencyKey,
}).strict();
const connectorBrowseSchema = z.object({
  connector_id: uuid, query: jsonObject, idempotency_key: idempotencyKey,
}).strict();
const connectorMutationSchema = z.object({ connector_id: uuid, idempotency_key: idempotencyKey }).strict();
const syncItemSchema = z.object({
  action: z.enum(["add", "update", "unchanged", "conflict", "tombstone"]),
  remote_id: z.string().min(1).max(1024),
  local_object_type: z.enum(["note", "evidence", "diagram", "dossier"]).optional(),
  local_object_id: uuid.optional(), remote_revision: z.string().max(512).optional(),
  byte_size: z.number().int().min(0).max(1_073_741_824), detail: jsonObject.default({}),
}).strict();
const syncPlanSchema = z.object({
  connector_id: uuid, direction: z.enum(["pull", "push"]), items: z.array(syncItemSchema).max(500),
  requested_permissions: z.array(z.string().min(1).max(160)).max(10).default([]),
  idempotency_key: idempotencyKey,
}).strict();
const syncRunSchema = z.object({
  plan_id: uuid, plan_hash: sha256, confirmation: z.literal(true), idempotency_key: idempotencyKey,
}).strict();
const syncWatchSchema = z.object({
  connector_id: uuid, enabled: z.boolean(),
  interval_seconds: z.number().int().min(60).max(86_400), idempotency_key: idempotencyKey,
}).strict();

export function registerNewsroomTools(server: McpServer, authInfo: AuthInfo): void {
  const definitions = [
    {
      name: "investigation_create", title: "Create investigation",
      description: "Create a private investigation with an immutable encryption mode.",
      scopes: ["investigations:write"], schema: investigationCreateSchema,
      rpcName: "newsroom_create_investigation",
      args: (i: Record<string, unknown>) => ({
        p_idempotency_key: i.idempotency_key, p_title: i.title, p_slug: i.slug,
        p_summary: i.summary ?? "", p_encryption_mode: i.encryption_mode, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Created private investigation ${String(r.investigation_id)}.`,
    },
    {
      name: "investigation_get", title: "Get investigation",
      description: "Read one private investigation only when current membership permits it.",
      scopes: ["investigations:read"], schema: investigationGetSchema,
      rpcName: "newsroom_get_investigation",
      args: (i: Record<string, unknown>) => ({ p_investigation_id: i.investigation_id, p_request_id: requestId() }),
      message: (r: Record<string, unknown>) => `Retrieved ${String(r.title ?? "investigation")}.`, readOnly: true,
    },
    {
      name: "investigation_update", title: "Update investigation",
      description: "Update case metadata using optimistic concurrency and an idempotency key.",
      scopes: ["investigations:write"], schema: investigationUpdateSchema,
      rpcName: "newsroom_update_investigation",
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_expected_version: i.expected_version,
        p_title: i.title, p_summary: i.summary ?? "", p_status: i.status,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Updated investigation to version ${String(r.version)}.`,
    },
    {
      name: "investigation_member_set", title: "Set investigation member",
      description: "Owner-only membership grant or revocation; E2EE grants remain pending until re-encryption proof.",
      scopes: ["investigations:members"], schema: memberSetSchema,
      rpcName: "newsroom_set_member",
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_target_editor_id: i.editor_profile_id,
        p_role: i.role, p_access_state: i.access_state, p_expires_at: i.expires_at ?? null,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Membership is ${String(r.access_state)}.`,
    },
    {
      name: "evidence_upload_commit", title: "Commit evidence upload",
      description: "Commit a previously allocated encrypted blob to quarantine and schedule independent verification.",
      scopes: ["evidence:write"], schema: evidenceCommitSchema,
      rpcName: "newsroom_evidence_upload_commit",
      before: async (i: Record<string, unknown>) => {
        const metadata = i.metadata as Record<string, unknown>;
        await assertEvidenceBlobUploaded(client(), String(i.upload_id), Number(metadata.size_bytes));
      },
      args: (i: Record<string, unknown>) => ({
        p_upload_id: i.upload_id, p_upload_token: i.upload_token, p_metadata: i.metadata,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Evidence ${String(r.evidence_id)} is quarantined for verification.`,
    },
    {
      name: "evidence_search", title: "Search investigation evidence",
      description: "Bounded full-text search over verified server-searchable evidence; E2EE search stays local.",
      scopes: ["evidence:read"], schema: evidenceSearchSchema,
      rpcName: "newsroom_evidence_search",
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_query: i.query, p_limit: i.limit,
      }), message: (r: Record<string, unknown>) => `Found ${Array.isArray(r.items) ? r.items.length : 0} evidence matches.`, readOnly: true,
    },
    {
      name: "evidence_annotate", title: "Annotate evidence",
      description: "Append an immutable locator-bound annotation in the investigation's encryption mode.",
      scopes: ["evidence:write"], schema: evidenceAnnotateSchema,
      rpcName: "newsroom_evidence_annotate",
      args: (i: Record<string, unknown>) => ({
        p_evidence_version_id: i.evidence_version_id, p_locator: i.locator,
        p_body: i.body ?? null, p_body_ciphertext: i.body_ciphertext ?? null,
        p_tags: i.tags, p_supersedes_annotation_id: i.supersedes_annotation_id ?? null,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Stored annotation ${String(r.annotation_id)}.`,
    },
    {
      name: "diagram_create", title: "Create diagram",
      description: "Create a versioned Excalidraw canvas in the investigation encryption mode.",
      scopes: ["diagrams:write"], schema: diagramCreateSchema,
      rpcName: "newsroom_diagram_create",
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_title: i.title,
        p_scene_json: i.scene_ciphertext ? null : { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} },
        p_scene_ciphertext: i.scene_ciphertext ?? null,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Created diagram ${String(r.diagram_id)}.`,
    },
    {
      name: "diagram_get", title: "Get diagram",
      description: "Retrieve the accepted diagram version and immutable conflict-copy metadata.",
      scopes: ["diagrams:read"], schema: diagramGetSchema,
      rpcName: "newsroom_diagram_get_version",
      args: (i: Record<string, unknown>) => ({ p_diagram_id: i.diagram_id, p_version: i.version ?? null }),
      message: (r: Record<string, unknown>) => `Retrieved diagram ${String(r.id)}.`, readOnly: true,
    },
    {
      name: "diagram_export", title: "Export diagram",
      description: "Authorize a bounded derivative of one exact accepted scene for completion by the trusted visual editor.",
      scopes: ["diagrams:read"], schema: diagramExportSchema,
      rpcName: "newsroom_diagram_export",
      args: (i: Record<string, unknown>) => ({
        p_diagram_id: i.diagram_id, p_format: i.format,
        p_expected_version: i.expected_version,
        p_expected_scene_sha256: i.expected_scene_sha256,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Authorized diagram export job ${String(r.job_id)}.`,
    },
    {
      name: "changeset_create", title: "Create publication changeset",
      description: "Create immutable evidence-bound publication proposals; this does not publish them.",
      scopes: ["changesets:write"], schema: changesetCreateSchema,
      rpcName: "newsroom_changeset_create",
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_title: i.title, p_rationale: i.rationale,
        p_items: i.items, p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Created changeset ${String(r.changeset_id)} in draft.`,
    },
    {
      name: "changeset_list", title: "List publication changesets",
      description: "List bounded resumable changeset summaries for one authorized investigation.",
      scopes: ["investigations:read"], schema: changesetListSchema,
      rpcName: "newsroom_changeset_list",
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_limit: i.limit,
      }),
      message: (r: Record<string, unknown>) => `Retrieved ${Array.isArray(r.items) ? r.items.length : 0} changesets.`,
      readOnly: true,
    },
    {
      name: "changeset_get", title: "Get publication changeset",
      description: "Inspect exact proposed items, evidence metadata, and current-preview reviews before acting.",
      scopes: ["investigations:read"], schema: changesetGetSchema,
      rpcName: "newsroom_changeset_get",
      args: (i: Record<string, unknown>) => ({ p_changeset_id: i.changeset_id }),
      message: (r: Record<string, unknown>) => `Retrieved changeset ${String(r.changeset_id)}.`,
      readOnly: true,
    },
    {
      name: "changeset_preview", title: "Preview publication changeset",
      description: "Evaluate source, evidence, locator, predicate, identity, dispute, and review policy without publishing.",
      scopes: ["changesets:write"], schema: changesetPreviewSchema,
      rpcName: "newsroom_changeset_preview",
      args: (i: Record<string, unknown>) => ({
        p_changeset_id: i.changeset_id, p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }),
      message: (r: Record<string, unknown>) => `Preview requires review: ${String(r.requires_review)}.`,
    },
    {
      name: "changeset_publish", title: "Publish changeset",
      description: "Atomically publish an unchanged preview under the current canonical and policy versions.",
      scopes: ["changesets:publish"], schema: changesetPublishSchema,
      rpcName: "newsroom_changeset_publish",
      args: (i: Record<string, unknown>) => ({
        p_changeset_id: i.changeset_id, p_preview_sha256: i.preview_sha256,
        p_expected_canonical_version: i.expected_canonical_version,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Published canonical version ${String(r.canonical_version)} as ${String(r.publisher_name)}.`,
    },
    {
      name: "review_queue_get", title: "Get review queue",
      description: "Read bounded review-gated changesets for investigations where the principal is an owner or reviewer.",
      scopes: ["review:read"], schema: queueSchema,
      rpcName: "newsroom_review_queue_get",
      args: (i: Record<string, unknown>) => ({ p_investigation_id: i.investigation_id, p_limit: i.limit }),
      message: (r: Record<string, unknown>) => `Retrieved ${Array.isArray(r.items) ? r.items.length : 0} review items.`, readOnly: true,
    },
    {
      name: "review_record", title: "Record independent review",
      description: "Record an immutable named review; the reviewer cannot be the changeset author.",
      scopes: ["review:verify"], schema: reviewSchema,
      rpcName: "newsroom_review_record",
      args: (i: Record<string, unknown>) => ({
        p_changeset_id: i.changeset_id, p_decision: i.decision, p_notes: i.notes,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Recorded review ${String(r.review_id)}.`,
    },
    {
      name: "dispute_create", title: "Dispute published assertion",
      description: "Create a blocking, evidence-linked challenge to a published assertion.",
      scopes: ["disputes:create"], schema: disputeSchema,
      rpcName: "newsroom_dispute_create",
      args: (i: Record<string, unknown>) => ({
        p_assertion_id: i.assertion_id, p_reason: i.reason,
        p_evidence_uri: i.evidence_uri ?? "", p_idempotency_key: i.idempotency_key,
        p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Created blocking dispute ${String(r.dispute_id)}.`,
    },
    {
      name: "connector_authorize", title: "Authorize connector",
      description: "Start a least-privilege Drive handshake or register a paired local Obsidian/Zotero root; no provider token is accepted.",
      scopes: ["connectors:write"], schema: connectorAuthorizeSchema,
      rpcName: "newsroom_connector_authorize_bound",
      before: async (i: Record<string, unknown>) => {
        const local = i.execution_mode === "local_companion";
        if (local !== Boolean(i.device_id && i.local_root_id)) {
          throw new Error("Local connectors require an active paired device and opaque root");
        }
        if (!local) {
          if (i.connector_type !== "google_drive" || (i.selected_remote_ids as unknown[]).length !== 0) {
            throw new Error("Server Drive authorization requires a later exact Picker selection");
          }
          const pkce = await deriveGoogleDrivePkce(
            Deno.env.get("GOOGLE_DRIVE_PKCE_SECRET") ?? "",
            [subjectFromAuth(authInfo), authInfo.clientId, i.investigation_id, i.idempotency_key].join("|"),
          );
          i.pkce_code_challenge = pkce.challenge;
          i.pkce_verifier = pkce.verifier;
        }
      },
      after: async (r: Record<string, unknown>, i: Record<string, unknown>) => {
        if (i.execution_mode === "server") {
          if (typeof r.connector_id !== "string" || typeof r.oauth_state !== "string"
              || typeof r.oauth_expires_at !== "string" || typeof i.pkce_verifier !== "string"
              || typeof i.pkce_code_challenge !== "string") {
            throw new Error("Drive authorization returned an invalid state");
          }
          const configs = googleDriveSecretConfigs((name) => Deno.env.get(name));
          const supabase = client();
          const { data: pending, error: pendingError } = await supabase.rpc("newsroom_drive_oauth_pending", {
            p_oauth_state: r.oauth_state,
          });
          if (pendingError || !pending || typeof pending !== "object" || Array.isArray(pending)
              || (pending as Record<string, unknown>).connector_id !== r.connector_id
              || (pending as Record<string, unknown>).oauth_pkce_challenge !== i.pkce_code_challenge) {
            throw new Error("Drive authorization state could not be verified");
          }
          let materialReference = (pending as Record<string, unknown>).oauth_material_reference;
          if (materialReference === null) {
            const written = await writeVaultKvSecret(configs.vault, r.connector_id, "pkce", {
              verifier: i.pkce_verifier,
              challenge: i.pkce_code_challenge,
              expires_at: r.oauth_expires_at,
            });
            const { error: attachError } = await supabase.rpc("newsroom_drive_oauth_material_attach", {
              p_connector_id: r.connector_id,
              p_oauth_state: r.oauth_state,
              p_material_reference: written,
              p_request_id: requestId(),
            });
            if (attachError) {
              await deleteVaultKvSecretVersion(configs.vault, written).catch(() => undefined);
              throw safeFailure(attachError);
            }
            materialReference = written;
          }
          if (typeof materialReference !== "string") throw new Error("Drive PKCE material was not retained");
          r.authorization_url = buildGoogleDriveAuthorizationUrl(
            configs.oauth, r.oauth_state, i.pkce_code_challenge,
          ).toString();
          r.picker_required = true;
          r.provider_tokens_accepted_here = false;
          delete r.oauth_state;
          delete i.pkce_code_challenge;
          delete i.pkce_verifier;
        }
      },
      args: (i: Record<string, unknown>) => ({
        p_investigation_id: i.investigation_id, p_connector_type: i.connector_type,
        p_execution_mode: i.execution_mode, p_pkce_code_challenge: i.pkce_code_challenge ?? null,
        p_display_name: i.display_name,
        p_local_root_id: i.local_root_id ?? null,
        p_selected_remote_ids: i.selected_remote_ids,
        p_device_id: i.device_id ?? null,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Connector ${String(r.connector_id)} is ${String(r.status)}.`,
    },
    {
      name: "connector_browse", title: "Browse connector",
      description: "Queue a bounded browse against only the selected Drive objects, paired vault root, or Zotero collection.",
      scopes: ["connectors:read"], schema: connectorBrowseSchema,
      rpcName: "newsroom_connector_job_create",
      args: (i: Record<string, unknown>) => ({
        p_connector_id: i.connector_id, p_operation: "browse", p_input: i.query,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Queued connector browse job ${String(r.job_id)}.`,
    },
    {
      name: "connector_disconnect", title: "Disconnect connector",
      description: "Revoke a connector and request credential revocation without deleting imported originals or history.",
      scopes: ["connectors:write"], schema: connectorMutationSchema,
      rpcName: "newsroom_connector_disconnect",
      args: (i: Record<string, unknown>) => ({
        p_connector_id: i.connector_id, p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Connector ${String(r.connector_id)} is revoked.`,
    },
    {
      name: "sync_plan", title: "Plan synchronization",
      description: "Persist a stable additions/updates/conflicts/tombstones preview. Push is managed-destination-only and never deletes.",
      scopes: ["connectors:write"], schema: syncPlanSchema,
      rpcName: "newsroom_sync_plan_create",
      args: (i: Record<string, unknown>) => ({
        p_connector_id: i.connector_id, p_direction: i.direction,
        p_items: i.items, p_requested_permissions: i.requested_permissions,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Prepared sync plan ${String(r.plan_id)} with hash ${String(r.plan_hash)}.`,
    },
    {
      name: "sync_run", title: "Run synchronization",
      description: "Consume one unchanged, unexpired plan only after an explicit true confirmation.",
      scopes: ["connectors:write"], schema: syncRunSchema,
      rpcName: "newsroom_sync_run",
      args: (i: Record<string, unknown>) => ({
        p_plan_id: i.plan_id, p_plan_hash: i.plan_hash, p_confirmation: i.confirmation,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Queued confirmed sync job ${String(r.job_id)}.`,
    },
    {
      name: "sync_watch_set", title: "Configure sync watch",
      description: "Enable or disable bounded polling/notification renewal for one authorized connector.",
      scopes: ["connectors:write"], schema: syncWatchSchema,
      rpcName: "newsroom_sync_watch_set",
      args: (i: Record<string, unknown>) => ({
        p_connector_id: i.connector_id, p_enabled: i.enabled,
        p_interval_seconds: i.interval_seconds,
        p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }), message: (r: Record<string, unknown>) => `Connector watch enabled: ${String(r.enabled)}.`,
    },
    {
      name: "job_get", title: "Get job",
      description: "Get an authorization-bound job owned by the current principal.",
      scopes: ["jobs:read"], schema: jobGetSchema,
      rpcName: "newsroom_job_get", args: (i: Record<string, unknown>) => ({ p_job_id: i.job_id }),
      message: (r: Record<string, unknown>) => `Job state: ${String(r.state)}.`, readOnly: true,
    },
    {
      name: "sync_status", title: "Get job or sync status",
      description: "Read a synchronization job owned by the current principal.",
      scopes: ["jobs:read"], schema: jobGetSchema,
      rpcName: "newsroom_job_get", args: (i: Record<string, unknown>) => ({ p_job_id: i.job_id }),
      message: (r: Record<string, unknown>) => `Sync job state: ${String(r.state)}.`, readOnly: true,
    },
    {
      name: "sync_cancel", title: "Cancel job or sync",
      description: "Request cooperative cancellation of a synchronization job owned by the current principal.",
      scopes: ["jobs:cancel"], schema: jobCancelSchema,
      rpcName: "newsroom_job_cancel",
      args: (i: Record<string, unknown>) => ({
        p_job_id: i.job_id, p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }),
      message: (r: Record<string, unknown>) => `Cancellation requested: ${String(r.changed)}.`,
    },
  ];

  for (const definition of definitions) registerRpcTool(server, authInfo, definition);

  if (hasScopes(authInfo, ["evidence:write"])) {
    server.registerTool(
      "evidence_upload_begin",
      {
        title: "Begin evidence upload",
        description: "Allocate a one-use, direct encrypted-blob upload URL; artifact bytes never pass through MCP.",
        inputSchema: evidenceBeginSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input) => {
        try {
          const result = await rpc(authInfo, "newsroom_evidence_upload_begin", {
            p_investigation_id: input.investigation_id,
            p_idempotency_key: input.idempotency_key,
            p_metadata: input.metadata,
            p_request_id: requestId(),
          });
          const blobPath = result.blob_path;
          if (typeof blobPath !== "string") throw new Error("Upload allocation omitted its blob path");
          assertUploadAllocationFresh(result);
          const { data, error } = await client().storage.from("newsroom-evidence")
            .createSignedUploadUrl(blobPath, { upsert: false });
          if (error) throw new Error("Unable to allocate direct evidence upload URL");
          const safe = {
            ...result,
            upload_url: data.signedUrl,
            storage_token: data.token,
            upload_method: "PUT",
            max_bytes: input.metadata.size_bytes,
          };
          return success(safe, `Allocated encrypted upload ${String(result.upload_id)}; commit it after the direct PUT succeeds.`);
        } catch (error) {
          const failure = error as Error & { code?: string };
          return {
            content: [{ type: "text" as const, text: failure.message }],
            structuredContent: { error: { code: failure.code ?? "VALIDATION_FAILED", message: failure.message } },
            isError: true,
          };
        }
      },
    );
  }

  if (hasScopes(authInfo, ["evidence:read"])) {
    server.registerTool(
      "evidence_get",
      {
        title: "Get evidence",
        description: "Retrieve authorized evidence metadata and a short-lived ciphertext download URL.",
        inputSchema: evidenceGetSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input) => {
        try {
          const result = await rpc(authInfo, "newsroom_evidence_get", {
            p_evidence_id: input.evidence_id, p_version: input.version ?? null, p_request_id: requestId(),
          });
          const blobPath = result.blob_path;
          const permitted = result.encryption_mode === "end_to_end" || result.verification_state === "verified";
          if (typeof blobPath === "string" && permitted) {
            const { data, error } = await client().storage.from("newsroom-evidence").createSignedUrl(blobPath, 300);
            if (!error) result.download_url = data.signedUrl;
          }
          delete result.blob_path;
          return success(result, `Retrieved authorized metadata for evidence ${String(result.id)}.`);
        } catch (error) {
          const failure = error as Error & { code?: string };
          return {
            content: [{ type: "text" as const, text: failure.message }],
            structuredContent: { error: { code: failure.code ?? "VALIDATION_FAILED", message: failure.message } },
            isError: true,
          };
        }
      },
    );
  }

  for (const [name, title, jobType, schema] of analysisToolDefinitions) {
    registerRpcTool(server, authInfo, {
      name, title,
      description: `Queue bounded ${title.toLowerCase()} analysis over verified server-searchable evidence and return candidate-only results; E2EE analysis stays local.`,
      scopes: ["evidence:read"], schema,
      rpcName: "newsroom_analysis_job_create",
      args: (i) => ({
        p_investigation_id: i.investigation_id, p_job_type: jobType,
        p_input: i.input, p_idempotency_key: i.idempotency_key, p_request_id: requestId(),
      }),
      message: (r) => `Queued ${jobType} job ${String(r.job_id)}.`,
    });
  }

  if (hasScopes(authInfo, ["connectors:read"])) {
    server.registerTool(
      "connector_list",
      {
        title: "List connectors",
        description: "List supported connector capabilities without exposing credentials.",
        inputSchema: z.object({}).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async () => success({ connectors: [
        { type: "google_drive", modes: ["server"], scope: "drive.file", managed_push_only: true },
        { type: "obsidian", modes: ["local_companion"], managed_push_only: true },
        { type: "zotero", modes: ["local_companion"], api_version: 3, managed_push_only: true },
      ] }, "Listed three least-privilege newsroom connectors."),
    );
  }
}

const NEWSROOM_TOOL_SCOPES: Record<string, readonly string[]> = {
  investigation_create: ["investigations:write"],
  investigation_get: ["investigations:read"],
  investigation_update: ["investigations:write"],
  investigation_member_set: ["investigations:members"],
  evidence_upload_begin: ["evidence:write"],
  evidence_upload_commit: ["evidence:write"],
  evidence_get: ["evidence:read"],
  evidence_search: ["evidence:read"],
  evidence_annotate: ["evidence:write"],
  evidence_compare: ["evidence:read"],
  entity_resolve_candidates: ["evidence:read"],
  case_graph_trace: ["evidence:read"],
  case_timeline_build: ["evidence:read"],
  contradictions_find: ["evidence:read"],
  dossier_build: ["evidence:read"],
  diagram_create: ["diagrams:write"],
  diagram_get: ["diagrams:read"],
  diagram_export: ["diagrams:read"],
  changeset_create: ["changesets:write"],
  changeset_list: ["investigations:read"],
  changeset_get: ["investigations:read"],
  changeset_preview: ["changesets:write"],
  changeset_publish: ["changesets:publish"],
  review_queue_get: ["review:read"],
  review_record: ["review:verify"],
  dispute_create: ["disputes:create"],
  connector_list: ["connectors:read"],
  connector_authorize: ["connectors:write"],
  connector_browse: ["connectors:read"],
  connector_disconnect: ["connectors:write"],
  sync_plan: ["connectors:write"],
  sync_run: ["connectors:write"],
  sync_watch_set: ["connectors:write"],
  job_get: ["jobs:read"],
  sync_status: ["jobs:read"],
  sync_cancel: ["jobs:cancel"],
};

export function requiredNewsroomToolScopes(name: unknown): readonly string[] | undefined {
  return typeof name === "string" ? NEWSROOM_TOOL_SCOPES[name] : undefined;
}
