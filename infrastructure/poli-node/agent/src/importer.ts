import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg, { type PoolClient } from "pg";
import { verifyReleaseDirectory } from "./release-verifier.js";
import { releaseManifestSchema, schemaManifestSchema, type ReleaseManifest, type SchemaManifest } from "./spec.js";

const { Pool } = pg;
const MAXIMUM_TABLE_DECOMPRESSED_BYTES = 8 * 1024 ** 3;

export async function readImportedRelease(connectionString: string): Promise<ReleaseManifest | null> {
  const pool = new Pool({ connectionString, max: 1, application_name: "poli-node-reconciler" });
  try {
    const result = await pool.query<{ manifest: unknown }>(
      "SELECT manifest FROM node_control.active_release WHERE singleton",
    );
    return result.rows[0] ? releaseManifestSchema.parse(result.rows[0].manifest) : null;
  } catch (error) {
    if (["3F000", "42P01"].includes((error as { code?: string }).code ?? "")) return null;
    throw error;
  } finally {
    await pool.end();
  }
}

export async function importVerifiedRelease(connectionString: string, releaseDirectory: string, expected: ReleaseManifest): Promise<void> {
  const manifest = await verifyReleaseDirectory(releaseDirectory, expected);
  const schema = schemaManifestSchema.parse(JSON.parse(await readFile(join(releaseDirectory, "schema-version.json"), "utf8")));
  if (schema.schema_version !== manifest.schema_version) throw new Error("schema and release versions differ");
  const stage = `release_${String(manifest.release_sequence).padStart(12, "0")}`;
  const pool = new Pool({ connectionString, max: 2, application_name: "poli-node-importer" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(734620260803::bigint)");
    await ensureControlSchema(client);
    const current = await client.query<{ release_sequence: string; release_content_cid: string }>(
      "SELECT release_sequence, release_content_cid FROM node_control.active_release WHERE singleton",
    );
    if (current.rows[0] && manifest.release_sequence <= Number(current.rows[0].release_sequence)) throw new Error("release rollback or replay rejected during import");
    if (current.rows[0] && manifest.previous_release_cid !== current.rows[0].release_content_cid) throw new Error("database release chain mismatch");
    await client.query(`CREATE SCHEMA ${quoteIdentifier(stage)}`);
    for (const table of schema.tables) {
      await createReleaseTable(client, stage, table);
      const artifact = manifest.artifacts.find((candidate) => candidate.path === `tables/${table.name}.jsonl.zst`);
      if (!artifact || artifact.row_count === null) throw new Error(`release is missing table artifact ${table.name}`);
      const inserted = await importJsonLines(client, stage, table, join(releaseDirectory, artifact.path));
      if (inserted !== artifact.row_count) throw new Error(`row count mismatch for ${table.name}: ${inserted} != ${artifact.row_count}`);
      if (table.primary_key.length) {
        await client.query(`ALTER TABLE ${quoteIdentifier(stage)}.${quoteIdentifier(table.name)} ADD PRIMARY KEY (${table.primary_key.map(quoteIdentifier).join(", ")})`);
      }
    }
    await verifyProjectionInvariants(client, stage, schema);
    await switchPublishedViews(client, stage, schema, manifest);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

async function createReleaseTable(client: PoolClient, stage: string, table: SchemaManifest["tables"][number]) {
  const columns = table.columns.map((column) =>
    `${quoteIdentifier(column.name)} ${column.postgres_type}${column.nullable ? "" : " NOT NULL"}`,
  );
  await client.query(`CREATE TABLE ${quoteIdentifier(stage)}.${quoteIdentifier(table.name)} (${columns.join(", ")})`);
}

async function importJsonLines(client: PoolClient, stage: string, table: SchemaManifest["tables"][number], path: string): Promise<number> {
  const child = spawn("zstd", ["-dc", "--", path], { stdio: ["ignore", "pipe", "pipe"] });
  const completion = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  let stderr = "";
  let decompressedBytes = 0;
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-16_384); });
  child.stdout.on("data", (chunk: Buffer) => {
    decompressedBytes += chunk.length;
    if (decompressedBytes > MAXIMUM_TABLE_DECOMPRESSED_BYTES) child.kill("SIGKILL");
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const expectedKeys = new Set(table.columns.map((column) => column.name));
  let batch: string[] = [];
  let count = 0;
  const insertBatch = async () => {
    if (!batch.length) return;
    const payload = `[${batch.join(",")}]`;
    await client.query(
      `INSERT INTO ${quoteIdentifier(stage)}.${quoteIdentifier(table.name)} SELECT * FROM jsonb_populate_recordset(NULL::${quoteIdentifier(stage)}.${quoteIdentifier(table.name)}, $1::jsonb)`,
      [payload],
    );
    count += batch.length;
    batch = [];
  };
  for await (const line of lines) {
    if (!line || Buffer.byteLength(line) > 16 * 1024 * 1024) throw new Error(`invalid JSONL row in ${table.name}`);
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`non-object JSONL row in ${table.name}`);
    const keys = Object.keys(parsed as Record<string, unknown>);
    if (keys.length !== expectedKeys.size || keys.some((key) => !expectedKeys.has(key))) throw new Error(`column mismatch in ${table.name}`);
    batch.push(line);
    if (batch.length === 500) await insertBatch();
  }
  await insertBatch();
  const exitCode = await completion;
  if (decompressedBytes > MAXIMUM_TABLE_DECOMPRESSED_BYTES) throw new Error(`decompressed table exceeds safety limit: ${table.name}`);
  if (exitCode !== 0) throw new Error(`zstd failed for ${table.name}: ${stderr}`);
  return count;
}

async function verifyProjectionInvariants(client: PoolClient, stage: string, schema: SchemaManifest) {
  const tables = new Set(schema.tables.map((table) => table.name));
  if (!tables.has("public_assertion_projections")) throw new Error("release has no canonical public assertion projection");
  if (tables.has("entities")) {
    const missing = await client.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM ${quoteIdentifier(stage)}.public_assertion_projections p
      LEFT JOIN ${quoteIdentifier(stage)}.entities subject ON subject.id = p.subject_entity_id
      LEFT JOIN ${quoteIdentifier(stage)}.entities object ON object.id = p.object_entity_id
      WHERE subject.id IS NULL OR (p.object_entity_id IS NOT NULL AND object.id IS NULL)
    `);
    if (Number(missing.rows[0]?.count ?? 0) !== 0) throw new Error("assertion projection refers to a missing entity");
  }
  const malformed = await client.query<{ count: string }>(`
    SELECT count(*)::text AS count FROM ${quoteIdentifier(stage)}.public_assertion_projections
    WHERE (object_entity_id IS NULL) = (object_value IS NULL)
       OR evidence_locator IS NULL OR policy_version IS NULL OR publisher_name IS NULL
  `);
  if (Number(malformed.rows[0]?.count ?? 0) !== 0) throw new Error("assertion projection invariant failed");
}

async function ensureControlSchema(client: PoolClient) {
  await client.query("CREATE SCHEMA IF NOT EXISTS node_control");
  await client.query(`CREATE TABLE IF NOT EXISTS node_control.active_release (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    release_sequence bigint NOT NULL,
    release_content_cid text NOT NULL,
    schema_version text NOT NULL,
    manifest jsonb NOT NULL,
    activated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await client.query("CREATE SCHEMA IF NOT EXISTS published");
}

async function switchPublishedViews(client: PoolClient, stage: string, schema: SchemaManifest, manifest: ReleaseManifest) {
  await client.query("DROP FUNCTION IF EXISTS published.get_political_event_stats()");
  await client.query("DROP FUNCTION IF EXISTS published.get_proposal_stats()");
  const oldViews = await client.query<{ table_name: string }>(`
    SELECT table_name FROM information_schema.views WHERE table_schema = 'published'
  `);
  for (const row of oldViews.rows) await client.query(`DROP VIEW published.${quoteIdentifier(row.table_name)}`);
  for (const table of schema.tables) {
    await client.query(`CREATE VIEW published.${quoteIdentifier(table.name)} AS SELECT * FROM ${quoteIdentifier(stage)}.${quoteIdentifier(table.name)}`);
  }
  await createCompatibilityFunctions(client, new Set(schema.tables.map((table) => table.name)));
  await client.query(`INSERT INTO node_control.active_release (
    singleton, release_sequence, release_content_cid, schema_version, manifest, activated_at
  ) VALUES (true, $1, $2, $3, $4::jsonb, now())
  ON CONFLICT (singleton) DO UPDATE SET
    release_sequence = EXCLUDED.release_sequence,
    release_content_cid = EXCLUDED.release_content_cid,
    schema_version = EXCLUDED.schema_version,
    manifest = EXCLUDED.manifest,
    activated_at = EXCLUDED.activated_at`, [
    manifest.release_sequence, manifest.release_content_cid, manifest.schema_version, JSON.stringify(manifest),
  ]);
  await client.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'node_reader') THEN
      GRANT USAGE ON SCHEMA published TO node_reader;
      GRANT SELECT ON ALL TABLES IN SCHEMA published TO node_reader;
      GRANT USAGE ON SCHEMA node_control TO node_reader;
      GRANT SELECT ON node_control.active_release TO node_reader;
    END IF;
  END $$`);
  await client.query("NOTIFY pgrst, 'reload schema'");
}

async function createCompatibilityFunctions(client: PoolClient, tables: Set<string>) {
  if (tables.has("political_events")) {
    await client.query(`CREATE FUNCTION published.get_political_event_stats() RETURNS jsonb
      LANGUAGE sql STABLE SET search_path = published AS $function$
        WITH totals AS (SELECT count(*)::integer AS total FROM published.political_events),
        by_type_rows AS (
          SELECT event_type::text AS name, count(*)::integer AS count
          FROM published.political_events GROUP BY event_type
        )
        SELECT jsonb_build_object('total', totals.total, 'byType', coalesce((
          SELECT jsonb_agg(jsonb_build_object('name', name, 'count', count) ORDER BY count DESC, name ASC)
          FROM by_type_rows
        ), '[]'::jsonb)) FROM totals
      $function$`);
  }
  if (tables.has("proposals")) {
    await client.query(`CREATE FUNCTION published.get_proposal_stats() RETURNS jsonb
      LANGUAGE sql STABLE SET search_path = published AS $function$
        WITH totals AS (SELECT count(*)::integer AS total FROM published.proposals),
        by_country_rows AS (
          SELECT country_code AS code, min(country_name) AS name, count(*)::integer AS count
          FROM published.proposals GROUP BY country_code
        ), by_status_rows AS (
          SELECT status AS name, count(*)::integer AS count FROM published.proposals GROUP BY status
        ), by_area_rows AS (
          SELECT policy_area AS name, count(*)::integer AS count FROM published.proposals
          WHERE policy_area IS NOT NULL GROUP BY policy_area
        ), by_type_rows AS (
          SELECT proposal_type AS name, count(*)::integer AS count FROM published.proposals GROUP BY proposal_type
        )
        SELECT jsonb_build_object(
          'total', totals.total,
          'byCountry', coalesce((SELECT jsonb_agg(jsonb_build_object('code', code, 'name', name, 'count', count) ORDER BY count DESC, code ASC) FROM by_country_rows), '[]'::jsonb),
          'byStatus', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'count', count) ORDER BY count DESC, name ASC) FROM by_status_rows), '[]'::jsonb),
          'byArea', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'count', count) ORDER BY count DESC, name ASC) FROM by_area_rows), '[]'::jsonb),
          'byType', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'count', count) ORDER BY count DESC, name ASC) FROM by_type_rows), '[]'::jsonb)
        ) FROM totals
      $function$`);
  }
  await client.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'node_reader') THEN
      IF to_regprocedure('published.get_political_event_stats()') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION published.get_political_event_stats() TO node_reader;
      END IF;
      IF to_regprocedure('published.get_proposal_stats()') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION published.get_proposal_stats() TO node_reader;
      END IF;
    END IF;
  END $$`);
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(value)) throw new Error(`unsafe SQL identifier: ${value}`);
  return `"${value}"`;
}
