import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, isJsonContentType, McpServer } from "@modelcontextprotocol/server";
import pg from "pg";
import { z } from "zod";

const { Pool } = pg;

type ServerOptions = {
  connectionString: string;
  host: string;
  port: number;
  stateDir: string;
  runtimeConfigPath?: string;
  postgrestJwtSecret?: string;
};

const uuid = z.string().uuid();
const tools = {
  data_search: z.object({ query: z.string().min(2).max(500), top_k: z.number().int().min(1).max(50).default(20) }).strict(),
  entity_get: z.object({ entity_id: uuid }).strict(),
  claim_get: z.object({ claim_id: uuid }).strict(),
  graph_traverse: z.object({ entity_id: uuid, depth: z.number().int().min(1).max(3).default(2), maximum_edges: z.number().int().min(1).max(500).default(100) }).strict(),
  provenance_explain: z.object({ claim_id: uuid }).strict(),
  node_release_info: z.object({}).strict(),
  node_health: z.object({}).strict(),
  node_sources: z.object({}).strict(),
} as const;

export async function serveNode(options: ServerOptions): Promise<void> {
  const pool = new Pool({ connectionString: options.connectionString, max: 10, application_name: "poli-node-read-api" });
  if (options.runtimeConfigPath && options.postgrestJwtSecret) {
    const startupRelease = await activeRelease(pool);
    await writeRuntimeConfig(
      options.runtimeConfigPath,
      options.postgrestJwtSecret,
      typeof startupRelease?.release_content_cid === "string" ? startupRelease.release_content_cid : null,
    );
  }
  const server = createServer(async (request, response) => {
    try {
      const release = await activeRelease(pool);
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      if (typeof release?.release_content_cid === "string") response.setHeader("X-Poli-Track-Release", release.release_content_cid);
      const url = new URL(request.url ?? "/", "http://node.invalid");
      if (request.method === "GET" && url.pathname === "/healthz") return json(response, 200, await health(pool, release));
      if (request.method === "GET" && url.pathname === "/node/release") return json(response, 200, release ?? { state: "empty" });
      if (request.method === "GET" && url.pathname === "/node/sources") return json(response, 200, await sources(options.stateDir, release));
      if (request.method === "GET" && url.pathname === "/api/search") {
        const parsed = tools.data_search.safeParse({ query: url.searchParams.get("q"), top_k: Number(url.searchParams.get("top_k") ?? 20) });
        if (!parsed.success) throw new HttpError(400, "invalid_search_query");
        const input = parsed.data;
        const result = await withReadSnapshot(pool, async (database, snapshotRelease) => {
          setReleaseHeader(response, snapshotRelease);
          if (!snapshotRelease) return emptyReadResult("data_search");
          return search(database, input.query, input.top_k);
        });
        return json(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/mcp") {
        if (request.headers.origin) return json(response, 403, rpcError(null, -32001, "Browser origins are not accepted on MCP"));
        if (!isJsonContentType(request.headers["content-type"])) return json(response, 415, rpcError(null, -32600, "Content-Type must be application/json"));
        try {
          const payload = await readBoundedJson(request, 128 * 1024);
          return await handleMcp(request, response, payload, pool, options.stateDir);
        } catch (error) {
          if (error instanceof HttpError) {
            const code = error.status === 413 ? -32600 : -32700;
            const message = error.status === 413 ? "Request body too large" : "Invalid JSON";
            return json(response, error.status, rpcError(null, code, message));
          }
          throw error;
        }
      }
      return json(response, 404, { error: "not_found" });
    } catch (error) {
      if (error instanceof HttpError) return json(response, error.status, { error: error.code });
      return json(response, 500, { error: "node_request_failed" });
    }
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, resolveListen);
  });
}

async function handleMcp(
  request: IncomingMessage,
  response: ServerResponse,
  payload: unknown,
  pool: pg.Pool,
  stateDir: string,
) {
  const handler = createMcpHandler(
    () => createReadOnlyMcpServer(pool, stateDir, response),
    { legacy: "reject" },
  );
  try {
    await toNodeHandler(handler)(request, response, payload);
  } finally {
    await handler.close();
  }
}

function createReadOnlyMcpServer(pool: pg.Pool, stateDir: string, response: ServerResponse) {
  const server = new McpServer(
    { name: "poli-node", version: "0.1.0" },
    {
      supportedProtocolVersions: ["2026-07-28"],
      capabilities: { tools: { listChanged: false } },
      instructions: "Read only published, evidence-bound data from this verified public mirror.",
      cacheHints: {
        "server/discover": { ttlMs: 3_600_000, cacheScope: "public" },
        "tools/list": { ttlMs: 3_600_000, cacheScope: "public" },
      },
    },
  );
  for (const name of Object.keys(tools) as Array<keyof typeof tools>) {
    const inputSchema = tools[name] as z.ZodType<Record<string, unknown>>;
    server.registerTool(
      name,
      {
        description: name.startsWith("node_")
          ? "Inspect this read-only mirror and its signed release."
          : "Read only published, evidence-bound release data.",
        inputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input: Record<string, unknown>) => {
        const result = await callToolInSnapshot(name, input, pool, stateDir, response);
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      },
    );
  }
  return server;
}

async function callToolInSnapshot(
  name: keyof typeof tools,
  input: Record<string, unknown>,
  pool: pg.Pool,
  stateDir: string,
  response: ServerResponse,
): Promise<Record<string, unknown>> {
  return withReadSnapshot(pool, async (database, release) => {
    setReleaseHeader(response, release);
    return callTool(name, input, database, stateDir, release);
  });
}

async function withReadSnapshot<T>(
  pool: pg.Pool,
  operation: (database: Queryable, release: Record<string, unknown> | null) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let transactionStarted = false;
  let cleanupError: Error | undefined;
  let operationError: Error | undefined;
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionStarted = true;
    const release = await activeRelease(client);
    return await operation(client, release);
  } catch (error) {
    operationError = error instanceof Error ? error : new Error("database operation failed");
    throw error;
  } finally {
    if (transactionStarted) {
      try { await client.query("ROLLBACK"); }
      catch (error) { cleanupError = error instanceof Error ? error : new Error("database transaction cleanup failed"); }
    }
    client.release(cleanupError ?? operationError);
    if (cleanupError) process.stderr.write("poli-node read snapshot cleanup failed\n");
  }
}

function setReleaseHeader(response: ServerResponse, release: Record<string, unknown> | null) {
  if (typeof release?.release_content_cid === "string") response.setHeader("X-Poli-Track-Release", release.release_content_cid);
  else response.removeHeader("X-Poli-Track-Release");
}

async function callTool(name: keyof typeof tools, input: Record<string, unknown>, database: Queryable, stateDir: string, release: Record<string, unknown> | null): Promise<Record<string, unknown>> {
  if (name === "node_release_info") return release ?? { state: "empty" };
  if (name === "node_health") return health(database, release);
  if (name === "node_sources") return sources(stateDir, release);
  if (!release) return emptyReadResult(name, input);
  if (name === "data_search") return search(database, String(input.query), Number(input.top_k));
  if (name === "entity_get") {
    const result = await database.query("SELECT * FROM published.entities WHERE id = $1 LIMIT 1", [input.entity_id]);
    return { item: result.rows[0] ?? null, release_id: release?.release_content_cid ?? null };
  }
  if (name === "claim_get" || name === "provenance_explain") {
    const result = await database.query("SELECT * FROM published.public_assertion_projections WHERE assertion_id = $1 LIMIT 1", [input.claim_id]);
    const claim = result.rows[0] ?? null;
    return name === "claim_get" ? { item: claim, release_id: release?.release_content_cid ?? null } : {
      claim_id: input.claim_id,
      evidence: claim ? { source_uri: claim.source_uri, source_record_id: claim.source_record_id, locator: claim.evidence_locator, redistribution: claim.evidence_redistribution } : null,
      policy_version: claim?.policy_version ?? null,
      publisher_name: claim?.publisher_name ?? null,
      release_id: release?.release_content_cid ?? null,
    };
  }
  const graph = await database.query(`
    WITH RECURSIVE walk AS (
      SELECT p.*,
             CASE WHEN p.subject_entity_id = $1 THEN p.object_entity_id ELSE p.subject_entity_id END AS next_entity_id,
             1 AS depth,
             ARRAY[$1::uuid] || CASE
               WHEN p.subject_entity_id = $1 AND p.object_entity_id IS NOT NULL THEN ARRAY[p.object_entity_id]
               WHEN p.subject_entity_id <> $1 THEN ARRAY[p.subject_entity_id]
               ELSE ARRAY[]::uuid[]
             END AS path
      FROM published.public_assertion_projections p
      WHERE p.active AND (p.subject_entity_id = $1 OR p.object_entity_id = $1)
      UNION ALL
      SELECT p.*, adjacent.next_entity_id, w.depth + 1, w.path || adjacent.next_entity_id
      FROM walk w
      JOIN published.public_assertion_projections p ON w.next_entity_id IS NOT NULL AND p.active AND (
        p.subject_entity_id = w.next_entity_id OR p.object_entity_id = w.next_entity_id
      )
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN p.subject_entity_id = w.next_entity_id THEN p.object_entity_id
          ELSE p.subject_entity_id
        END AS next_entity_id
      ) adjacent
      WHERE w.depth < $2
        AND adjacent.next_entity_id IS NOT NULL
        AND NOT adjacent.next_entity_id = ANY(w.path)
    ) SELECT assertion_id, subject_entity_id, predicate, object_entity_id, object_value,
             valid_from, valid_to, public_rendering, source_uri, source_record_id,
             evidence_locator, evidence_redistribution, publisher_name, policy_version,
             canonical_version, published_at, depth
      FROM walk ORDER BY depth, assertion_id LIMIT $3
  `, [input.entity_id, input.depth, input.maximum_edges]);
  return { edges: graph.rows, release_id: release?.release_content_cid ?? null };
}

export function emptyReadResult(name: keyof typeof tools, input: Record<string, unknown> = {}): Record<string, unknown> {
  if (name === "data_search") return { items: [], answerability: "none" };
  if (name === "entity_get" || name === "claim_get") return { item: null, release_id: null };
  if (name === "provenance_explain") {
    return { claim_id: input.claim_id ?? null, evidence: null, policy_version: null, publisher_name: null, release_id: null };
  }
  if (name === "graph_traverse") return { edges: [], release_id: null };
  throw new Error(`empty read result is not defined for ${name}`);
}

type Queryable = Pick<pg.Pool, "query">;

async function search(database: Queryable, query: string, limit: number) {
  const result = await database.query(`
    SELECT p.*, subject.canonical_name AS subject_name, object.canonical_name AS object_name
    FROM published.public_assertion_projections p
    JOIN published.entities subject ON subject.id = p.subject_entity_id
    LEFT JOIN published.entities object ON object.id = p.object_entity_id
    WHERE p.active AND (
      p.public_rendering ILIKE '%' || $1 || '%' OR subject.canonical_name ILIKE '%' || $1 || '%'
      OR object.canonical_name ILIKE '%' || $1 || '%'
    ) ORDER BY p.canonical_version DESC, p.assertion_id LIMIT $2
  `, [query, limit]);
  return { items: result.rows, answerability: result.rows.length ? "partial" : "none" };
}

async function activeRelease(database: Queryable): Promise<Record<string, unknown> | null> {
  try {
    const result = await database.query("SELECT manifest, activated_at FROM node_control.active_release WHERE singleton");
    return result.rows[0] ? { ...result.rows[0].manifest, activated_at: result.rows[0].activated_at } : null;
  } catch (error) {
    if ((error as { code?: string }).code === "42P01") return null;
    throw error;
  }
}

async function health(database: Queryable, release: Record<string, unknown> | null) {
  await database.query("SELECT 1");
  const expires = typeof release?.expires_at === "string" ? new Date(release.expires_at).getTime() : 0;
  return { status: release ? (expires > Date.now() ? "healthy" : "stale") : "empty", database: "ok", release_id: release?.release_content_cid ?? null, release_sequence: release?.release_sequence ?? null };
}

async function sources(stateDir: string, release: Record<string, unknown> | null): Promise<Record<string, unknown>> {
  if (!release || typeof release.release_sequence !== "number") return { items: [], release_id: null };
  const sequence = String(release.release_sequence).padStart(12, "0");
  try {
    const licenses = JSON.parse(await readFile(join(resolve(stateDir), "downloads", sequence, "licenses.json"), "utf8"));
    return { ...licenses, release_id: release.release_content_cid };
  } catch { return { items: [], release_id: release.release_content_cid, warning: "license artifact unavailable" }; }
}

async function readBoundedJson(request: IncomingMessage, maximum: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += (chunk as Buffer).length;
    if (length > maximum) throw new HttpError(413, "request_body_too_large");
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new HttpError(400, "invalid_json"); }
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export async function writeRuntimeConfig(path: string, secret: string, releaseId: string | null) {
  if (secret.length < 32) throw new Error("PostgREST JWT secret must contain at least 32 characters");
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ role: "node_reader", iss: "poli-node", iat: Math.floor(Date.now() / 1000) }));
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  const token = `${header}.${payload}.${signature}`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `window.POLI_TRACK_RUNTIME_CONFIG={supabaseUrl:window.location.origin,publishableKey:${JSON.stringify(token)},releaseId:${JSON.stringify(releaseId)}};\n`, { mode: 0o644 });
}

function base64url(value: string): string { return Buffer.from(value).toString("base64url"); }
function rpcError(id: unknown, code: number, message: string) { return { jsonrpc: "2.0", id, error: { code, message } }; }
function json(response: ServerResponse, status: number, body: unknown) { response.statusCode = status; response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(body)); }
