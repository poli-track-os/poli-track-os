import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import pg from "pg";
import test from "node:test";
import { canonicalJson } from "../src/canonical.js";
import { importVerifiedRelease } from "../src/importer.js";
import { reconcileInstalledRelease } from "../src/reconcile.js";
import { buildPublicRelease } from "../src/release-builder.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const digest = "a".repeat(64);

test("verified release imports atomically and is served through read-only HTTP and MCP", { skip: !databaseUrl }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), "poli-node-integration-"));
  let server: ChildProcess | undefined;
  let serverStdout = "";
  let serverStderr = "";
  const port = 18_000 + Math.floor(Math.random() * 1_000);
  try {
    const source = join(temporary, "source");
    await fixture(source);
    const releaseDirectory = join(temporary, "downloads", "000000000001");
    const release = await buildPublicRelease({
      sourceDir: source, outputDir: releaseDirectory, sequence: 1, previousReleaseCid: null,
      createdAt: "2026-08-03T12:00:00.000Z", expiresAt: "2030-08-10T12:00:00.000Z",
      minimumNodeVersion: "0.1.0", publicationPolicySha256: digest,
      auditTransparencyRoot: "b".repeat(64), mirrors: [],
    });
    await importVerifiedRelease(databaseUrl!, releaseDirectory, release);
    assert.equal(await reconcileInstalledRelease({ connectionString: databaseUrl!, stateDirectory: temporary }), true);
    assert.match(await readFile(join(temporary, "current-app", "index.html"), "utf8"), /verified test app/);
    const localState = JSON.parse(await readFile(join(temporary, "current-release.json"), "utf8"));
    assert.equal(localState.release_sequence, 1);
    assert.equal(localState.release_content_cid, release.release_content_cid);
    await writeFile(join(temporary, "current-app", "index.html"), "tampered local app\n");
    assert.equal(await reconcileInstalledRelease({ connectionString: databaseUrl!, stateDirectory: temporary }), true);
    assert.match(await readFile(join(temporary, "current-app", "index.html"), "utf8"), /verified test app/);

    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    const projection = await client.query("SELECT public_rendering FROM published.public_assertion_projections");
    const active = await client.query("SELECT release_sequence, release_content_cid FROM node_control.active_release WHERE singleton");
    await client.end();
    assert.deepEqual(projection.rows, [{ public_rendering: "Example Person held Example Office." }]);
    assert.equal(active.rows[0]?.release_sequence, "1");
    assert.equal(active.rows[0]?.release_content_cid, release.release_content_cid);
    await assert.rejects(importVerifiedRelease(databaseUrl!, releaseDirectory, release), /rollback or replay/);

    server = spawn(process.execPath, ["dist/src/cli.js", "serve", "--database-url", databaseUrl!, "--state-dir", temporary, "--host", "127.0.0.1", "--port", String(port)], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.setEncoding("utf8");
    server.stderr?.setEncoding("utf8");
    server.stdout?.on("data", (chunk: string) => { serverStdout += chunk; });
    server.stderr?.on("data", (chunk: string) => { serverStderr += chunk; });
    await waitForHealth(port, server);
    const invalidSearch = await fetch(`http://127.0.0.1:${port}/api/search?q=x&top_k=500`);
    assert.equal(invalidSearch.status, 400);
    assert.deepEqual(await invalidSearch.json(), { error: "invalid_search_query" });
    const search = await fetch(`http://127.0.0.1:${port}/api/search?q=Example&top_k=5`).then((response) => response.json()) as { items: unknown[] };
    assert.equal(search.items.length, 1);
    const discovery = await modernMcp(port, "discover", "server/discover", {});
    assert.equal(discovery.status, 200);
    assert.deepEqual(discovery.body.result?.supportedVersions, ["2026-07-28"]);
    assert.equal(discovery.body.result?.resultType, "complete");
    assert.equal(discovery.body.result?.ttlMs, 3_600_000);
    assert.equal(discovery.body.result?.cacheScope, "public");
    const discoveryMeta = discovery.body.result?._meta as Record<string, unknown>;
    assert.deepEqual(discoveryMeta["io.modelcontextprotocol/serverInfo"], { name: "poli-node", version: "0.1.0" });

    const listed = await modernMcp(port, "list", "tools/list", {});
    assert.equal(listed.status, 200);
    assert.equal(listed.body.result?.resultType, "complete");
    assert.equal(listed.body.result?.ttlMs, 3_600_000);
    assert.equal(listed.body.result?.cacheScope, "public");
    const listedTools = listed.body.result?.tools as Array<Record<string, unknown>>;
    assert.deepEqual(listedTools.map((tool) => tool.name), [
      "data_search", "entity_get", "claim_get", "graph_traverse", "provenance_explain",
      "node_release_info", "node_health", "node_sources",
    ]);
    assert.ok(listedTools.every((tool) => (tool.annotations as Record<string, unknown>)?.readOnlyHint === true));

    const mcp = await modernMcp(port, "graph", "tools/call", {
      name: "graph_traverse",
      arguments: { entity_id: "11111111-1111-4111-8111-111111111111", depth: 3, maximum_edges: 10 },
    }, "graph_traverse");
    assert.equal(mcp.status, 200);
    const graphResult = mcp.body.result?.structuredContent as { edges: Array<{ assertion_id: string }>; release_id: string };
    assert.equal(graphResult.edges[0]?.assertion_id, "33333333-3333-4333-8333-333333333333");
    assert.equal(graphResult.release_id, release.release_content_cid);
    assert.equal(mcp.headers.get("x-poli-track-release"), graphResult.release_id);
    assert.equal(mcp.headers.get("mcp-session-id"), null);
    assert.equal(mcp.headers.get("cache-control"), "no-store");
    assert.equal(mcp.headers.get("x-content-type-options"), "nosniff");

    const observedClientRequests: Array<{ headers: Record<string, string | null>; body: Record<string, unknown> }> = [];
    const officialClient = new Client(
      { name: "poli-node-official-client-test", version: "1.0.0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    const officialTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "POST") {
          observedClientRequests.push({
            headers: {
              version: request.headers.get("mcp-protocol-version"),
              method: request.headers.get("mcp-method"),
              name: request.headers.get("mcp-name"),
            },
            body: await request.clone().json() as Record<string, unknown>,
          });
        }
        return fetch(request);
      },
    });
    try {
      await officialClient.connect(officialTransport);
      const officialTools = await officialClient.listTools(undefined, { cacheMode: "refresh" });
      assert.equal(officialTools.tools.length, 8);
      assert.equal(officialTools.ttlMs, 3_600_000);
      assert.equal(officialTools.cacheScope, "public");
      const officialGraph = await officialClient.callTool({
        name: "graph_traverse",
        arguments: { entity_id: "11111111-1111-4111-8111-111111111111", depth: 3, maximum_edges: 10 },
      });
      const officialGraphData = officialGraph.structuredContent as { edges: Array<{ assertion_id: string }>; release_id: string };
      assert.equal(officialGraphData.edges[0]?.assertion_id, "33333333-3333-4333-8333-333333333333");
      assert.equal(officialGraphData.release_id, release.release_content_cid);
    } finally {
      await officialClient.close();
    }
    assert.deepEqual(observedClientRequests.map((entry) => entry.body.method), ["server/discover", "tools/list", "tools/call"]);
    for (const entry of observedClientRequests) {
      assert.equal(entry.headers.version, "2026-07-28");
      assert.equal(entry.headers.method, entry.body.method);
      const params = entry.body.params as Record<string, unknown>;
      const metadata = params._meta as Record<string, unknown>;
      assert.equal(metadata["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
      if (entry.body.method === "tools/call") assert.equal(entry.headers.name, params.name);
    }

    const legacy = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "legacy", method: "initialize", params: {} }),
    });
    assert.equal(legacy.status, 400);
    assert.equal(((await legacy.json()) as RpcBody).error?.code, -32022);

    const mismatch = await modernMcp(port, "mismatch", "tools/list", {}, "node_health", { "mcp-method": "tools/call" });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.error?.code, -32020);

    const missingName = await modernMcp(port, "missing-name", "tools/call", { name: "node_health", arguments: {} });
    assert.equal(missingName.status, 400);
    assert.equal(missingName.body.error?.code, -32020);

    const wrongName = await modernMcp(port, "wrong-name", "tools/call", { name: "node_health", arguments: {} }, "node_sources");
    assert.equal(wrongName.status, 400);
    assert.equal(wrongName.body.error?.code, -32020);

    const unsupportedVersion = await modernMcp(port, "unsupported", "tools/list", {}, undefined, {}, "2099-01-01");
    assert.equal(unsupportedVersion.status, 400);
    assert.equal(unsupportedVersion.body.error?.code, -32022);

    const invalidArguments = await modernMcp(port, "invalid-arguments", "tools/call", {
      name: "node_health", arguments: { unexpected: true },
    }, "node_health");
    assert.equal(invalidArguments.status, 200);
    assert.equal(invalidArguments.body.result?.isError, true);
    assert.match(String((invalidArguments.body.result?.content as Array<{ text: string }>)[0]?.text), /Unrecognized key: "unexpected"/);

    const spoofedContentType = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json-malicious" }, body: "{}",
    });
    assert.equal(spoofedContentType.status, 415);
    assert.equal(((await spoofedContentType.json()) as RpcBody).error?.code, -32600);

    const malformed = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{",
    });
    assert.equal(malformed.status, 400);
    assert.equal(((await malformed.json()) as RpcBody).error?.code, -32700);

    const oversized = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ padding: "x".repeat(128 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.equal(((await oversized.json()) as RpcBody).error?.code, -32600);
    const browserMcp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json", origin: "https://attacker.example" }, body: "{}",
    });
    assert.equal(browserMcp.status, 403);

    const nextReleaseCid = "bafkreihq2q7oavzjkeuavzw3v3h6z7kqmxqjmy6pw6f3g4q2w4v5h6z7aa";
    const updater = new pg.Client({ connectionString: databaseUrl });
    await updater.connect();
    try {
      await updater.query("BEGIN");
      await updater.query("LOCK TABLE published.public_assertion_projections IN ACCESS EXCLUSIVE MODE");
      await updater.query(
        "UPDATE published.public_assertion_projections SET public_rendering = 'Example Person currently holds Example Office.', canonical_version = 2",
      );
      await updater.query(
        `UPDATE node_control.active_release
            SET manifest = jsonb_set(
              jsonb_set(manifest, '{release_content_cid}', to_jsonb($1::text)),
              '{release_sequence}', '2'::jsonb
            ), activated_at = now()
          WHERE singleton`,
        [nextReleaseCid],
      );
      const racedRequest = modernMcp(port, "release-race", "tools/call", {
        name: "graph_traverse",
        arguments: { entity_id: "11111111-1111-4111-8111-111111111111", depth: 1, maximum_edges: 10 },
      }, "graph_traverse");
      await waitForBlockedReads(updater, 1);
      await updater.query("COMMIT");
      const raced = await racedRequest;
      assert.equal(raced.status, 200);
      const racedGraph = raced.body.result?.structuredContent as {
        edges: Array<{ public_rendering: string }>;
        release_id: string;
      };
      assert.equal(raced.headers.get("x-poli-track-release"), racedGraph.release_id);
      const oldSnapshot = racedGraph.release_id === release.release_content_cid
        && racedGraph.edges[0]?.public_rendering === "Example Person held Example Office.";
      const newSnapshot = racedGraph.release_id === nextReleaseCid
        && racedGraph.edges[0]?.public_rendering === "Example Person currently holds Example Office.";
      assert.ok(oldSnapshot || newSnapshot, `release metadata and published rows came from different database snapshots: ${JSON.stringify({
        release_id: racedGraph.release_id,
        public_rendering: racedGraph.edges[0]?.public_rendering,
      })}`);

      const thirdReleaseCid = "bafkreib6wyt6h2qd7fpzj7q4c6x6kdqxpzfr7l5g5m3j3qv4x2wz6abcea";
      await updater.query("BEGIN");
      await updater.query("LOCK TABLE published.public_assertion_projections IN ACCESS EXCLUSIVE MODE");
      await updater.query(
        "UPDATE published.public_assertion_projections SET public_rendering = 'Example Person was appointed to Example Office.', canonical_version = 3",
      );
      await updater.query(
        `UPDATE node_control.active_release
            SET manifest = jsonb_set(
              jsonb_set(manifest, '{release_content_cid}', to_jsonb($1::text)),
              '{release_sequence}', '3'::jsonb
            ), activated_at = now()
          WHERE singleton`,
        [thirdReleaseCid],
      );
      const racedSearchRequest = fetch(`http://127.0.0.1:${port}/api/search?q=Example&top_k=5`);
      await waitForBlockedReads(updater, 1);
      await updater.query("COMMIT");
      const racedSearch = await racedSearchRequest;
      assert.equal(racedSearch.status, 200);
      const racedSearchBody = await racedSearch.json() as { items: Array<{ public_rendering: string }> };
      const racedSearchRelease = racedSearch.headers.get("x-poli-track-release");
      const oldSearchSnapshot = racedSearchRelease === nextReleaseCid
        && racedSearchBody.items[0]?.public_rendering === "Example Person currently holds Example Office.";
      const newSearchSnapshot = racedSearchRelease === thirdReleaseCid
        && racedSearchBody.items[0]?.public_rendering === "Example Person was appointed to Example Office.";
      assert.ok(oldSearchSnapshot || newSearchSnapshot, `search release metadata and rows came from different database snapshots: ${JSON.stringify({
        release_id: racedSearchRelease,
        public_rendering: racedSearchBody.items[0]?.public_rendering,
      })}`);
    } finally {
      await updater.query("ROLLBACK").catch(() => undefined);
      await updater.end();
    }
    server.kill("SIGTERM");
    await waitForExit(server);
    server = undefined;
    assert.equal(serverStdout, "");
    assert.equal(serverStderr, "");
  } finally {
    server?.kill("SIGTERM");
    await rm(temporary, { recursive: true, force: true });
  }
});

type RpcBody = {
  error?: { code?: number };
  result?: Record<string, unknown>;
};

async function modernMcp(
  port: number,
  id: string,
  method: string,
  params: Record<string, unknown>,
  name?: string,
  headerOverrides: Record<string, string> = {},
  protocolVersion = "2026-07-28",
) {
  const metadata = {
    "io.modelcontextprotocol/protocolVersion": protocolVersion,
    "io.modelcontextprotocol/clientInfo": { name: "poli-node-integration", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "mcp-protocol-version": protocolVersion,
    "mcp-method": method,
    ...headerOverrides,
  };
  if (name) headers["mcp-name"] = name;
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: metadata } }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() as RpcBody };
}

async function waitForExit(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveExit, reject) => {
    const timeout = setTimeout(() => reject(new Error("node server did not exit after SIGTERM")), 5_000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolveExit();
    });
  });
}

async function waitForBlockedReads(client: pg.Client, expectedCount: number) {
  let observed: unknown[] = [];
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const blocked = await client.query<{
      pid: number; application_name: string; state: string; wait_event_type: string | null; wait_event: string | null; query: string;
    }>(`
      SELECT pid, application_name, state, wait_event_type, wait_event, query
        FROM pg_stat_activity
       WHERE datname = current_database()
         AND pid <> pg_backend_pid()
    `);
    observed = blocked.rows;
    const waiting = blocked.rows.filter((row) => row.application_name === "poli-node-read-api" && row.wait_event_type === "Lock");
    if (waiting.length >= expectedCount) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`read requests did not reach the intended database lock: ${JSON.stringify(observed)}`);
}

async function waitForHealth(port: number, child: ChildProcess) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`node server exited before readiness: ${child.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) return;
    } catch { /* retry until the bounded deadline */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("node server did not become ready");
}

async function fixture(root: string) {
  await mkdir(join(root, "tables"), { recursive: true });
  await mkdir(join(root, "app-dist"), { recursive: true });
  await mkdir(join(root, "public-evidence"), { recursive: true });
  const schema = {
    format: "poli-track-node-schema-v1", schema_version: "test-1", tables: [
      { name: "entities", columns: [
        { name: "id", postgres_type: "uuid", nullable: false },
        { name: "canonical_name", postgres_type: "text", nullable: false },
      ], primary_key: ["id"] },
      { name: "public_assertion_projections", columns: [
        { name: "assertion_id", postgres_type: "uuid", nullable: false },
        { name: "subject_entity_id", postgres_type: "uuid", nullable: false },
        { name: "predicate", postgres_type: "text", nullable: false },
        { name: "object_entity_id", postgres_type: "uuid", nullable: true },
        { name: "object_value", postgres_type: "jsonb", nullable: true },
        { name: "valid_from", postgres_type: "timestamp with time zone", nullable: true },
        { name: "valid_to", postgres_type: "timestamp with time zone", nullable: true },
        { name: "public_rendering", postgres_type: "text", nullable: false },
        { name: "source_uri", postgres_type: "text", nullable: true },
        { name: "source_record_id", postgres_type: "text", nullable: true },
        { name: "evidence_locator", postgres_type: "jsonb", nullable: false },
        { name: "evidence_redistribution", postgres_type: "text", nullable: false },
        { name: "publisher_name", postgres_type: "text", nullable: false },
        { name: "policy_version", postgres_type: "text", nullable: false },
        { name: "canonical_version", postgres_type: "bigint", nullable: false },
        { name: "active", postgres_type: "boolean", nullable: false },
        { name: "published_at", postgres_type: "timestamp with time zone", nullable: false },
        { name: "superseded_at", postgres_type: "timestamp with time zone", nullable: true },
      ], primary_key: ["assertion_id"] },
    ],
  };
  const entities = [
    { canonical_name: "Example Person", id: "11111111-1111-4111-8111-111111111111" },
    { canonical_name: "Example Office", id: "22222222-2222-4222-8222-222222222222" },
  ].map(canonicalJson).sort().join("\n");
  const projection = canonicalJson({
    active: true, assertion_id: "33333333-3333-4333-8333-333333333333", canonical_version: 1,
    evidence_locator: { page: 1 }, evidence_redistribution: "metadata_only", object_entity_id: "22222222-2222-4222-8222-222222222222",
    object_value: null, policy_version: "v1", predicate: "held_office", public_rendering: "Example Person held Example Office.",
    published_at: "2026-08-03T12:00:00.000Z", publisher_name: "Named Editor", source_record_id: "record-1",
    source_uri: "https://register.example/record-1", subject_entity_id: "11111111-1111-4111-8111-111111111111",
    superseded_at: null, valid_from: null, valid_to: null,
  });
  await writeFile(join(root, "schema-version.json"), `${canonicalJson(schema)}\n`);
  await writeFile(join(root, "licenses.json"), `${canonicalJson({ format: "poli-track-public-licenses-v1", sources: [], public_evidence: [] })}\n`);
  await writeFile(join(root, "corrections.json"), `${canonicalJson({ corrections: [], tombstones: [] })}\n`);
  await writeFile(join(root, "app-dist", "index.html"), "<!doctype html><title>verified test app</title>\n");
  await writeFile(join(root, "tables", "entities.jsonl"), `${entities}\n`);
  await writeFile(join(root, "tables", "public_assertion_projections.jsonl"), `${projection}\n`);
}
