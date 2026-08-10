import { z } from "zod";
import type { ToolDef } from "./types.js";

const uuid = z.uuid();
const idempotency = z.string().min(16).max(128).regex(/^[A-Za-z0-9._:-]+$/);
const timestamp = z.iso.datetime({ offset: true });
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const object = z.record(z.string(), z.unknown());

export interface ScopedToolDef extends ToolDef {
  requiredScopes: string[];
}

function tool(
  name: string,
  title: string,
  description: string,
  requiredScopes: string[],
  inputSchema: Record<string, z.ZodTypeAny>,
): ScopedToolDef {
  return {
    name,
    title,
    description,
    requiredScopes,
    inputSchema,
    async handler(input, { api }) {
      const result = await api.post<Record<string, unknown>>("/newsroom", { action: name, input });
      return {
        text: `${title} completed.`,
        structured: result,
      };
    },
  };
}

const sourceType = z.enum([
  "official_registry", "official_filing", "parliamentary_declaration",
  "lobby_register", "procurement_register", "court_record",
  "sanctions_register", "reputable_secondary", "other",
]);

const evidenceMetadata = z.object({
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
  locators: z.array(object).max(100).optional(),
  derivation: object.optional(),
  wrapped_key_ref: z.string().min(1).max(1024).optional(),
  encrypted_provenance: z.string().min(1).max(65_536).optional(),
}).strict();

const changeItem = z.object({
  operation: z.enum(["create", "correct", "retract"]),
  subject_entity_id: uuid,
  predicate: z.string().regex(/^[a-z][a-z0-9_]*$/).max(80),
  object_entity_id: uuid.optional(),
  object_value: z.unknown().optional(),
  assertion_kind: z.enum(["observation", "extraction", "inference", "human_assertion"]),
  valid_from: timestamp.optional(),
  valid_to: timestamp.optional(),
  evidence_version_id: uuid,
  evidence_locator: object,
  public_rendering: z.string().min(10).max(4000),
  supersedes_assertion_id: uuid.optional(),
}).strict().refine((value) => (value.object_entity_id === undefined) !== (value.object_value === undefined), {
  message: "exactly one object_entity_id or object_value is required",
});

const connectorType = z.enum(["google_drive", "obsidian", "zotero"]);
const entityKind = z.enum([
  "person", "party", "country", "committee", "proposal", "lobby_org",
  "gov_agency", "budget_function", "media_outlet", "event", "document",
  "company", "business_person", "foreign_principal", "religious_org", "unknown",
]);
const syncItem = z.object({
  action: z.enum(["add", "update", "unchanged", "conflict", "tombstone"]),
  remote_id: z.string().min(1).max(1024),
  local_object_type: z.enum(["note", "evidence", "diagram", "dossier"]).optional(),
  local_object_id: uuid.optional(), remote_revision: z.string().max(512).optional(),
  byte_size: z.number().int().min(0).max(1_073_741_824), detail: object.default({}),
}).strict();

const analysisTools = [
  ["evidence_compare", "Compare evidence", z.object({
    evidence_version_ids: z.array(uuid).min(2).max(10),
    excerpt_limit: z.number().int().min(1).max(10).default(5),
  }).strict()],
  ["entity_resolve_candidates", "Resolve entity candidates", z.object({
    name: z.string().trim().min(2).max(240), kind: entityKind.optional(),
    limit: z.number().int().min(1).max(25).default(10),
  }).strict()],
  ["case_graph_trace", "Trace case graph", z.object({
    entity_id: uuid, maximum_depth: z.number().int().min(1).max(3).default(2),
    maximum_edges: z.number().int().min(1).max(100).default(50),
  }).strict()],
  ["case_timeline_build", "Build case timeline", z.object({
    entity_id: uuid.optional(), limit: z.number().int().min(1).max(200).default(100),
  }).strict()],
  ["contradictions_find", "Find contradiction candidates", z.object({
    entity_id: uuid.optional(), predicate: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/).optional(),
    limit: z.number().int().min(1).max(50).default(25),
  }).strict()],
  ["dossier_build", "Build evidence dossier", z.object({
    entity_id: uuid, limit: z.number().int().min(1).max(100).default(100),
  }).strict()],
] as const;

export const NEWSROOM_TOOLS: ScopedToolDef[] = [
  tool(
    "investigation_create", "Create investigation",
    "Create a private investigation with an immutable encryption mode.",
    ["investigations:write"],
    {
      idempotency_key: idempotency, title: z.string().min(2).max(240),
      slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120),
      summary: z.string().max(4000).optional(),
      encryption_mode: z.enum(["server_searchable", "end_to_end"]),
    },
  ),
  tool(
    "investigation_get", "Get investigation",
    "Read one private investigation only when current membership permits it.",
    ["investigations:read"], { investigation_id: uuid },
  ),
  tool(
    "investigation_update", "Update investigation",
    "Update case metadata using optimistic concurrency and idempotency.",
    ["investigations:write"],
    {
      investigation_id: uuid, expected_version: z.number().int().positive(),
      title: z.string().min(2).max(240), summary: z.string().max(4000).optional(),
      status: z.enum(["active", "archived", "legal_hold", "closed"]),
      idempotency_key: idempotency,
    },
  ),
  tool(
    "investigation_member_set", "Set investigation member",
    "Owner-only membership grant or revocation; E2EE grants await re-encryption proof.",
    ["investigations:members"],
    {
      investigation_id: uuid, editor_profile_id: uuid,
      role: z.enum(["owner", "editor", "reviewer", "viewer"]),
      access_state: z.enum(["active", "revoked"]), expires_at: timestamp.optional(),
      idempotency_key: idempotency,
    },
  ),
  tool(
    "evidence_upload_begin", "Begin evidence upload",
    "Allocate a one-use direct encrypted-blob upload; bytes never pass through MCP.",
    ["evidence:write"],
    { investigation_id: uuid, idempotency_key: idempotency, metadata: evidenceMetadata },
  ),
  tool(
    "evidence_upload_commit", "Commit evidence upload",
    "Commit uploaded ciphertext to quarantine and schedule independent verification.",
    ["evidence:write"],
    { upload_id: uuid, upload_token: z.string().min(32).max(256), idempotency_key: idempotency, metadata: evidenceMetadata },
  ),
  tool(
    "evidence_get", "Get evidence",
    "Retrieve authorized evidence metadata and short-lived ciphertext access.",
    ["evidence:read"], { evidence_id: uuid, version: z.number().int().positive().optional() },
  ),
  tool(
    "evidence_search", "Search evidence",
    "Search verified server-searchable evidence; E2EE search stays local.",
    ["evidence:read"],
    { investigation_id: uuid, query: z.string().min(2).max(500), limit: z.number().int().min(1).max(50).default(20) },
  ),
  tool(
    "evidence_annotate", "Annotate evidence",
    "Append an immutable locator-bound annotation in the case encryption mode.",
    ["evidence:write"],
    {
      evidence_version_id: uuid, locator: object, body: z.string().min(1).max(16_000).optional(),
      body_ciphertext: z.string().min(1).max(32_768).optional(),
      tags: z.array(z.string().min(1).max(80)).max(32).default([]),
      supersedes_annotation_id: uuid.optional(), idempotency_key: idempotency,
    },
  ),
  tool(
    "diagram_create", "Create diagram",
    "Create a versioned Excalidraw canvas in the investigation encryption mode.",
    ["diagrams:write"],
    {
      investigation_id: uuid, title: z.string().min(1).max(240),
      scene_ciphertext: z.string().min(1).max(65_536).optional(),
      idempotency_key: idempotency,
    },
  ),
  tool(
    "diagram_get", "Get diagram", "Retrieve a diagram and its conflict metadata.",
    ["diagrams:read"], { diagram_id: uuid, version: z.number().int().positive().optional() },
  ),
  tool(
    "diagram_export", "Export diagram", "Authorize a bounded derivative of one exact accepted scene version.",
    ["diagrams:read"], {
      diagram_id: uuid, format: z.enum(["svg", "png"]),
      expected_version: z.number().int().positive(), expected_scene_sha256: sha256,
      idempotency_key: idempotency,
    },
  ),
  tool(
    "changeset_create", "Create changeset",
    "Create immutable evidence-bound publication proposals without publishing them.",
    ["changesets:write"],
    {
      investigation_id: uuid, title: z.string().min(2).max(240),
      rationale: z.string().min(10).max(8000), items: z.array(changeItem).min(1).max(100),
      idempotency_key: idempotency,
    },
  ),
  tool(
    "changeset_list", "List changesets",
    "List bounded publication changeset summaries for one authorized investigation.",
    ["investigations:read"],
    { investigation_id: uuid, limit: z.number().int().min(1).max(100).default(50) },
  ),
  tool(
    "changeset_get", "Get changeset",
    "Inspect one changeset with exact proposed items, evidence metadata, and current-preview reviews.",
    ["investigations:read"], { changeset_id: uuid },
  ),
  tool(
    "changeset_preview", "Preview changeset",
    "Evaluate publication policy and return the stable preview hash.",
    ["changesets:write"], { changeset_id: uuid, idempotency_key: idempotency },
  ),
  tool(
    "changeset_publish", "Publish changeset",
    "Atomically publish an unchanged preview under current policy.",
    ["changesets:publish"],
    {
      changeset_id: uuid, preview_sha256: sha256,
      expected_canonical_version: z.number().int().nonnegative(), idempotency_key: idempotency,
    },
  ),
  tool(
    "review_queue_get", "Get review queue", "Read bounded review-gated changesets.",
    ["review:read"], { investigation_id: uuid, limit: z.number().int().min(1).max(100).default(50) },
  ),
  tool(
    "review_record", "Record review", "Record an immutable independent named review.",
    ["review:verify"],
    {
      changeset_id: uuid, decision: z.enum(["approve", "reject", "changes_requested"]),
      notes: z.string().min(10).max(8000), idempotency_key: idempotency,
    },
  ),
  tool(
    "dispute_create", "Create dispute", "Create a blocking challenge to a published assertion.",
    ["disputes:create"],
    {
      assertion_id: uuid, reason: z.string().min(20).max(8000),
      evidence_uri: z.url().optional(), idempotency_key: idempotency,
    },
  ),
  tool("job_get", "Get job", "Read an authorization-bound job.", ["jobs:read"], { job_id: uuid }),
  tool("sync_status", "Get sync status", "Read a synchronization job.", ["jobs:read"], { job_id: uuid }),
  tool(
    "sync_cancel", "Cancel sync", "Request cooperative job cancellation.",
    ["jobs:cancel"], { job_id: uuid, idempotency_key: idempotency },
  ),
  tool("connector_list", "List connectors", "List supported connector capabilities.", ["connectors:read"], {}),
  tool(
    "connector_authorize", "Authorize connector",
    "Start a least-privilege Drive handshake or register a paired local Obsidian/Zotero root.",
    ["connectors:write"], {
      investigation_id: uuid, connector_type: connectorType,
      execution_mode: z.enum(["server", "local_companion"]),
      display_name: z.string().min(1).max(160),
      local_root_id: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).optional(),
      device_id: uuid.optional(),
      selected_remote_ids: z.array(z.string().min(1).max(1024)).max(500).default([]),
      idempotency_key: idempotency,
    },
  ),
  tool(
    "connector_browse", "Browse connector", "Queue a bounded browse over selected connector objects.",
    ["connectors:read"], { connector_id: uuid, query: object, idempotency_key: idempotency },
  ),
  tool(
    "connector_disconnect", "Disconnect connector", "Revoke access without deleting imported originals.",
    ["connectors:write"], { connector_id: uuid, idempotency_key: idempotency },
  ),
  tool(
    "sync_plan", "Plan synchronization", "Create a stable, conflict-aware pull or managed-push preview.",
    ["connectors:write"], {
      connector_id: uuid, direction: z.enum(["pull", "push"]), items: z.array(syncItem).max(500),
      requested_permissions: z.array(z.string().min(1).max(160)).max(10).default([]),
      idempotency_key: idempotency,
    },
  ),
  tool(
    "sync_run", "Run synchronization", "Consume an unchanged, unexpired plan after explicit confirmation.",
    ["connectors:write"], {
      plan_id: uuid, plan_hash: sha256, confirmation: z.literal(true), idempotency_key: idempotency,
    },
  ),
  tool(
    "sync_watch_set", "Configure sync watch", "Set bounded polling or notification renewal.",
    ["connectors:write"], {
      connector_id: uuid, enabled: z.boolean(),
      interval_seconds: z.number().int().min(60).max(86_400), idempotency_key: idempotency,
    },
  ),
  ...analysisTools.map(([name, title, input]) => tool(
    name, title,
    `Queue bounded ${title.toLowerCase()} analysis that returns evidence-linked candidates; E2EE analysis stays local.`,
    ["evidence:read"], { investigation_id: uuid, input, idempotency_key: idempotency },
  )),
];
