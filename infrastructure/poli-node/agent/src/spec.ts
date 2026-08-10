import { z } from "zod";

export const PUBLIC_TABLES = [
  "cofog_functions", "companies", "company_officers",
  "country_demographics", "country_metadata", "entities", "entity_aliases",
  "government_expenditure", "influence_actors", "influence_clients",
  "influence_contacts", "influence_filings", "influence_money",
  "influence_registry_overview", "lobby_meetings", "lobby_organisations",
  "lobby_spend", "political_events",
  "politician_current_office_compensation", "politician_data_observatory_overview",
  "politician_finances", "politician_investments", "politician_positions",
  "politicians", "proposal_vote_events", "proposal_vote_groups",
  "proposal_vote_records", "proposals", "public_affiliations_visible",
  "public_assertion_projections", "public_office_compensation",
] as const;

export const PUBLIC_TABLE_SET = new Set<string>(PUBLIC_TABLES);

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const cidV1 = z.string().regex(/^b[a-z2-7]{20,}$/);
const safePath = z.string().min(1).max(512).refine((value) =>
  !value.startsWith("/") && !value.includes("\\") && !value.split("/").includes(".."),
  "path must be release-relative",
);

export const artifactSchema = z.object({
  path: safePath,
  sha256,
  size_bytes: z.number().int().nonnegative(),
  row_count: z.number().int().nonnegative().nullable(),
  cid: cidV1,
  media_type: z.string().min(1).max(160),
}).strict();

export const releaseManifestSchema = z.object({
  format: z.literal("poli-track-public-release-v1"),
  release_sequence: z.number().int().positive(),
  release_content_cid: cidV1,
  previous_release_cid: cidV1.nullable(),
  schema_version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  minimum_node_version: z.string().regex(/^\d+\.\d+\.\d+$/),
  cid_profile: z.object({
    cid_version: z.literal(1),
    hash: z.literal("sha2-256"),
    raw_leaves: z.literal(true),
    chunker: z.literal("size-262144"),
    layout: z.literal("balanced-174"),
  }).strict(),
  publication_policy_sha256: sha256,
  source_licenses_sha256: sha256,
  audit_transparency_root: sha256,
  created_at: z.iso.datetime({ offset: true }),
  expires_at: z.iso.datetime({ offset: true }),
  mirrors: z.array(z.object({
    url: z.url().refine((value) => {
      const url = new URL(value);
      return (url.protocol === "https:" || (url.protocol === "http:" && url.hostname.endsWith(".onion"))) && !url.username && !url.password;
    }),
    kind: z.enum(["https", "onion"]),
  }).strict()).max(32),
  artifacts: z.array(artifactSchema).min(4).max(256),
  public_evidence: z.object({
    included_count: z.number().int().nonnegative(),
    policy: z.literal("redistribution-allowed-only"),
  }).strict(),
}).strict().superRefine((release, context) => {
  if (new Date(release.expires_at) <= new Date(release.created_at)) {
    context.addIssue({ code: "custom", message: "release expiry must follow creation" });
  }
  const paths = new Set<string>();
  let totalBytes = 0;
  for (const artifact of release.artifacts) {
    if (paths.has(artifact.path)) context.addIssue({ code: "custom", message: `duplicate artifact path: ${artifact.path}` });
    paths.add(artifact.path);
    totalBytes += artifact.size_bytes;
    if (artifact.path.startsWith("tables/") !== (artifact.row_count !== null)) context.addIssue({ code: "custom", message: `row count/path mismatch: ${artifact.path}` });
    if (artifact.row_count !== null && artifact.row_count > 50_000_000) context.addIssue({ code: "custom", message: `table row count exceeds safety limit: ${artifact.path}` });
    const maximum = artifact.path.startsWith("public-evidence/") ? 8 * 1024 ** 3
      : artifact.path.startsWith("tables/") ? 2 * 1024 ** 3
      : artifact.path === "app-dist.tar.zst" ? 512 * 1024 ** 2
      : 16 * 1024 ** 2;
    if (artifact.size_bytes > maximum) context.addIssue({ code: "custom", message: `artifact exceeds safety limit: ${artifact.path}` });
  }
  if (totalBytes > 50 * 1024 ** 3) context.addIssue({ code: "custom", message: "release exceeds 50 GiB safety limit" });
  for (const required of ["app-dist.tar.zst", "schema-version.json", "licenses.json", "corrections.json"]) {
    if (!paths.has(required)) context.addIssue({ code: "custom", message: `missing required artifact: ${required}` });
  }
  const carCount = release.artifacts.filter((artifact) => artifact.path.startsWith("public-evidence/") && artifact.path.endsWith(".car")).length;
  if (carCount !== release.public_evidence.included_count) context.addIssue({ code: "custom", message: "public evidence artifact count differs from manifest" });
});

export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;

const columnSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  postgres_type: z.enum([
    "bigint", "boolean", "date", "double precision", "integer", "jsonb", "numeric",
    "real", "smallint", "text", "text[]", "timestamp with time zone",
    "timestamp without time zone", "uuid",
  ]),
  nullable: z.boolean(),
}).strict();

export const schemaManifestSchema = z.object({
  format: z.literal("poli-track-node-schema-v1"),
  schema_version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  tables: z.array(z.object({
    name: z.string().refine((name) => PUBLIC_TABLE_SET.has(name), "table is not public-release allowlisted"),
    columns: z.array(columnSchema).min(1).max(256),
    primary_key: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)).max(8),
  }).strict()).max(PUBLIC_TABLES.length),
}).strict().superRefine((schema, context) => {
  const names = new Set<string>();
  for (const table of schema.tables) {
    if (names.has(table.name)) context.addIssue({ code: "custom", message: `duplicate table: ${table.name}` });
    names.add(table.name);
    const columns = new Set(table.columns.map((column) => column.name));
    if (table.primary_key.some((name) => !columns.has(name))) context.addIssue({ code: "custom", message: `unknown primary-key column in ${table.name}` });
  }
});

export type SchemaManifest = z.infer<typeof schemaManifestSchema>;

export const latestPointerSchema = z.object({
  release_sequence: z.number().int().positive(),
  release_target: safePath.regex(/^releases\/\d{12}\/release\.json$/),
}).strict();
