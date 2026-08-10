import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind a TCP port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

async function connect(baseUrl: string, accessToken?: string, scopes: string[] = []): Promise<Client> {
  const client = new Client(
    { name: "poli-track-e2e", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  clients.push(client);
  const env = {
    ...getDefaultEnvironment(),
    POLI_TRACK_API_BASE: baseUrl,
    ...(accessToken ? { POLI_TRACK_ACCESS_TOKEN: accessToken } : {}),
    ...(scopes.length > 0 ? { POLI_TRACK_SCOPES: scopes.join(" ") } : {}),
  };
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["dist/stdio.js"],
    cwd: process.cwd(),
    env,
    stderr: "pipe",
  }));
  return client;
}

test("modern stdio client lists the stable read surface and drives a real HTTP entry point", async () => {
  const requests: string[] = [];
  const http = await listen((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      ok: true,
      data: { politicians: [], total_count: 0 },
      meta: { schema_version: "1" },
      provenance: [],
    }));
  });
  try {
    const client = await connect(http.baseUrl);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 11);
    assert.equal(listed.tools.some((tool) => tool.name === "relationships_propose"), false);
    const prompts = await client.listPrompts();
    assert.deepEqual(
      prompts.prompts.map((prompt) => prompt.name).sort(),
      ["compare_countries", "find_committee_members", "investigate_politician", "trace_money_flow"],
    );

    const result = await client.callTool({
      name: "search_politicians",
      arguments: { country: "CH", limit: 1, offset: 0 },
    });
    assert.equal(result.isError, undefined);
    assert.match(JSON.stringify(result.structuredContent), /politicians/);
    assert.equal(requests.length, 1);
    assert.match(requests[0], /^\/page\/actors\?/);
    assert.match(requests[0], /country=CH/);
  } finally {
    await http.close();
  }
});

test("stdio writer appears with a token and sends only a quarantined proposal request", async () => {
  const seen: Array<{ authorization?: string; path?: string; body?: unknown }> = [];
  const http = await listen((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({
        authorization: request.headers.authorization,
        path: request.url,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });
      response.writeHead(202, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        submission_id: "00000000-0000-4000-8000-000000000010",
        proposal_ids: ["00000000-0000-4000-8000-000000000011"],
        proposal_count: 1,
        status: "quarantined",
        idempotent_replay: false,
      }));
    });
  });
  try {
    const client = await connect(
      http.baseUrl,
      "short-lived-test-token",
      ["evidence:submit", "relationships:propose"],
    );
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 12);
    assert.equal(listed.tools.some((tool) => tool.name === "relationships_propose"), true);

    const result = await client.callTool({
      name: "relationships_propose",
      arguments: {
        idempotency_key: "stdio-e2e-proposal-0001",
        evidence: {
          source_type: "official_registry",
          source_uri: "https://registry.example.test/record/1",
          media_type: "text/plain",
          content_base64: "ZXZpZGVuY2U=",
          content_sha256: "ab".repeat(32),
          retrieved_at: "2026-08-02T12:00:00Z",
          connector_name: "stdio-e2e",
          connector_version: "1.0.0",
        },
        proposals: [{
          subject_entity_id: "00000000-0000-4000-8000-000000000001",
          predicate: "director_of",
          object_entity_id: "00000000-0000-4000-8000-000000000002",
          evidence_locator: { line: 1 },
        }],
      },
    });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent?.status, "quarantined");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].authorization, "Bearer short-lived-test-token");
    assert.equal(seen[0].path, "/relationship-proposals");
    assert.equal((seen[0].body as { idempotency_key: string }).idempotency_key, "stdio-e2e-proposal-0001");
  } finally {
    await http.close();
  }
});

test("stdio newsroom tools are visible only for explicit token scopes", async () => {
  const seen: Array<{ authorization?: string; path?: string; body?: unknown }> = [];
  const http = await listen((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({
        authorization: request.headers.authorization,
        path: request.url,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        investigation_id: "00000000-0000-4000-8000-000000000099",
        encryption_mode: "server_searchable",
        status: "active",
        version: 1,
      }));
    });
  });
  try {
    const noScopes = await connect(http.baseUrl, "token-without-declared-scopes");
    const hidden = await noScopes.listTools();
    assert.equal(hidden.tools.length, 11);
    assert.equal(hidden.tools.some((tool) => tool.name === "investigation_create"), false);
    await noScopes.close();

    const client = await connect(http.baseUrl, "short-lived-newsroom-token", ["investigations:write"]);
    const listed = await client.listTools();
    assert.equal(listed.tools.some((tool) => tool.name === "investigation_create"), true);
    assert.equal(listed.tools.some((tool) => tool.name === "investigation_update"), true);
    assert.equal(listed.tools.some((tool) => tool.name === "investigation_get"), false);
    assert.equal(listed.tools.some((tool) => tool.name === "relationships_propose"), false);

    const result = await client.callTool({
      name: "investigation_create",
      arguments: {
        idempotency_key: "stdio-newsroom-create-001",
        title: "Newsroom E2E",
        slug: "newsroom-e2e",
        summary: "A private end-to-end MCP transport check.",
        encryption_mode: "server_searchable",
      },
    });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent?.status, "active");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].authorization, "Bearer short-lived-newsroom-token");
    assert.equal(seen[0].path, "/newsroom");
    assert.deepEqual(seen[0].body, {
      action: "investigation_create",
      input: {
        idempotency_key: "stdio-newsroom-create-001",
        title: "Newsroom E2E",
        slug: "newsroom-e2e",
        summary: "A private end-to-end MCP transport check.",
        encryption_mode: "server_searchable",
      },
    });
  } finally {
    await http.close();
  }
});

test("newsroom schemas keep drawing payloads in the UI and require replay keys", async () => {
  const seen: unknown[] = [];
  const http = await listen((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ items: [], limit: 25 }));
    });
  });
  try {
    const client = await connect(http.baseUrl, "schema-test-token", [
      "investigations:read", "diagrams:read", "diagrams:write", "changesets:write", "jobs:cancel",
      "connectors:read", "connectors:write",
    ]);
    const listed = await client.listTools();
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    const canvasSchema = byName.get("diagram_create")?.inputSchema as {
      properties?: Record<string, { maxLength?: number }>;
    };
    assert.equal("scene_json" in (canvasSchema.properties ?? {}), false);
    assert.equal(canvasSchema.properties?.scene_ciphertext?.maxLength, 65_536);
    const exportSchema = byName.get("diagram_export")?.inputSchema as {
      required?: string[];
    };
    for (const field of ["expected_version", "expected_scene_sha256", "idempotency_key"]) {
      assert.equal(exportSchema.required?.includes(field), true, `diagram_export must bind ${field}`);
    }
    const getSchema = byName.get("diagram_get")?.inputSchema as {
      properties?: Record<string, unknown>;
    };
    assert.equal("version" in (getSchema.properties ?? {}), true, "diagram_get must support conflict version inspection");
    for (const name of ["changeset_preview", "sync_cancel"]) {
      const schema = byName.get(name)?.inputSchema as { required?: string[] };
      assert.equal(schema.required?.includes("idempotency_key"), true, `${name} must require replay protection`);
    }
    for (const name of ["changeset_list", "changeset_get"]) {
      const definition = byName.get(name);
      assert.equal(definition !== undefined, true, `${name} must be available to investigation readers`);
      assert.equal(definition?.annotations?.readOnlyHint, true, `${name} must be declared read-only`);
    }
    const read = await client.callTool({
      name: "changeset_list",
      arguments: { investigation_id: "00000000-0000-4000-8000-000000000099", limit: 25 },
    });
    assert.equal(read.isError, undefined);
    assert.deepEqual(seen, [{
      action: "changeset_list",
      input: { investigation_id: "00000000-0000-4000-8000-000000000099", limit: 25 },
    }]);
    for (const name of [
      "connector_list", "connector_authorize", "connector_browse", "connector_disconnect",
      "sync_plan", "sync_run", "sync_watch_set",
    ]) assert.equal(byName.has(name), true, `${name} must be exposed by its exact connector scope`);
    const connectorSchema = byName.get("connector_authorize")?.inputSchema as {
      properties?: Record<string, unknown>;
    };
    assert.equal("pkce_code_challenge" in (connectorSchema.properties ?? {}), false,
      "PKCE verifier material must be generated and retained server-side");
  } finally {
    await http.close();
  }
});

test("investigative analysis tools expose strict bounded schemas and forward normalized inputs", async () => {
  const seen: unknown[] = [];
  const http = await listen((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        job_id: "89000000-0000-4000-8000-000000000001",
        state: "created", job_type: "case_graph_trace",
      }));
    });
  });
  try {
    const client = await connect(http.baseUrl, "analysis-scope-token", ["evidence:read"]);
    const listed = await client.listTools();
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    for (const name of [
      "evidence_compare", "entity_resolve_candidates", "case_graph_trace",
      "case_timeline_build", "contradictions_find", "dossier_build",
    ]) assert.equal(byName.has(name), true, `${name} must be available to evidence readers`);

    const compare = byName.get("evidence_compare")?.inputSchema as {
      properties?: { input?: { properties?: { evidence_version_ids?: { minItems?: number; maxItems?: number } } } };
    };
    assert.equal(compare.properties?.input?.properties?.evidence_version_ids?.minItems, 2);
    assert.equal(compare.properties?.input?.properties?.evidence_version_ids?.maxItems, 10);
    const graph = byName.get("case_graph_trace")?.inputSchema as {
      properties?: { input?: { additionalProperties?: boolean; properties?: { maximum_depth?: { maximum?: number }; maximum_edges?: { maximum?: number } } } };
    };
    assert.equal(graph.properties?.input?.additionalProperties, false);
    assert.equal(graph.properties?.input?.properties?.maximum_depth?.maximum, 3);
    assert.equal(graph.properties?.input?.properties?.maximum_edges?.maximum, 100);

    const rejected = await client.callTool({
      name: "case_graph_trace",
      arguments: {
        investigation_id: "83000000-0000-4000-8000-000000000001",
        input: { entity_id: "84000000-0000-4000-8000-000000000001", execute_sql: "select *" },
        idempotency_key: "analysis-schema-reject-001",
      },
    });
    assert.equal(rejected.isError, true);
    assert.equal(seen.length, 0, "invalid analysis input must not reach the API");

    const accepted = await client.callTool({
      name: "case_graph_trace",
      arguments: {
        investigation_id: "83000000-0000-4000-8000-000000000001",
        input: { entity_id: "84000000-0000-4000-8000-000000000001" },
        idempotency_key: "analysis-schema-accept-001",
      },
    });
    assert.equal(accepted.isError, undefined);
    assert.deepEqual(seen, [{
      action: "case_graph_trace",
      input: {
        investigation_id: "83000000-0000-4000-8000-000000000001",
        input: {
          entity_id: "84000000-0000-4000-8000-000000000001",
          maximum_depth: 2, maximum_edges: 50,
        },
        idempotency_key: "analysis-schema-accept-001",
      },
    }]);
  } finally {
    await http.close();
  }
});
