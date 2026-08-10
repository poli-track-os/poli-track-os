import assert from "node:assert/strict";
import { createRequire } from "node:module";

const requireFromAgent = createRequire(new URL("../../infrastructure/poli-node/agent/package.json", import.meta.url));
const { Client, StreamableHTTPClientTransport } = requireFromAgent("@modelcontextprotocol/client");
const pg = requireFromAgent("pg");

const endpoint = new URL(process.env.POLI_NODE_MCP_URL ?? "http://127.0.0.1:18080/mcp");
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");

const observed = [];
const client = new Client(
  { name: "poli-node-gateway-canary", version: "1.0.0" },
  { versionNegotiation: { mode: { pin: "2026-07-28" } } },
);
const transport = new StreamableHTTPClientTransport(endpoint, {
  fetch: async (input, init) => {
    const request = new Request(input, init);
    const response = await fetch(request);
    observed.push({
      request: {
        method: request.headers.get("mcp-method"),
        name: request.headers.get("mcp-name"),
        protocol: request.headers.get("mcp-protocol-version"),
      },
      response: {
        status: response.status,
        release: response.headers.get("x-poli-track-release"),
        cacheControl: response.headers.get("cache-control"),
        contentTypeOptions: response.headers.get("x-content-type-options"),
        referrerPolicy: response.headers.get("referrer-policy"),
        server: response.headers.get("server"),
        via: response.headers.get("via"),
      },
    });
    return response;
  },
});

let toolNames;
let graph;
let healthResults;
try {
  await client.connect(transport);
  const listed = await client.listTools(undefined, { cacheMode: "refresh" });
  toolNames = listed.tools.map((tool) => tool.name);
  assert.equal(listed.ttlMs, 3_600_000);
  assert.equal(listed.cacheScope, "public");
  const graphResult = await client.callTool({
    name: "graph_traverse",
    arguments: { entity_id: "11111111-1111-4111-8111-111111111111", depth: 1, maximum_edges: 10 },
  });
  graph = graphResult.structuredContent;
  healthResults = await Promise.all(Array.from({ length: 100 }, () => client.callTool({ name: "node_health", arguments: {} })));
} finally {
  await client.close();
}

assert.deepEqual(toolNames, [
  "data_search", "entity_get", "claim_get", "graph_traverse", "provenance_explain",
  "node_release_info", "node_health", "node_sources",
]);
assert.equal(graph.release_id, "bafkreihq2q7oavzjkeuavzw3v3h6z7kqmxqjmy6pw6f3g4q2w4v5h6z7aa");
assert.equal(graph.edges[0]?.public_rendering, "Example Person currently holds Example Office.");
for (const result of healthResults) {
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent?.status, "healthy");
  assert.equal(result.structuredContent?.release_id, graph.release_id);
}
for (const exchange of observed) {
  assert.equal(exchange.request.protocol, "2026-07-28");
  assert.equal(exchange.response.status, 200);
  assert.equal(exchange.response.release, graph.release_id);
  assert.equal(exchange.response.cacheControl, "no-store");
  assert.equal(exchange.response.contentTypeOptions, "nosniff");
  assert.equal(exchange.response.referrerPolicy, "no-referrer");
  assert.equal(exchange.response.server, null);
  assert.equal(exchange.response.via, null);
}

const oversized = await fetch(endpoint, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ padding: "x".repeat(128 * 1024) }),
});
assert.equal(oversized.status, 413);
const privateRoute = await fetch(new URL("/newsroom/investigations", endpoint));
assert.equal(privateRoute.status, 404);
const browserOrigin = await fetch(endpoint, {
  method: "POST",
  headers: { "content-type": "application/json", origin: "https://attacker.example" },
  body: "{}",
});
assert.equal(browserOrigin.status, 403);

const database = new pg.Client({ connectionString: databaseUrl });
await database.connect();
const activity = await database.query(`
  SELECT state, count(*)::int AS count
    FROM pg_stat_activity
   WHERE application_name = 'poli-node-read-api'
   GROUP BY state
   ORDER BY state
`);
await database.end();
assert.equal(activity.rows.some((row) => row.state === "idle in transaction"), false);

process.stdout.write(`${JSON.stringify({
  negotiated: "2026-07-28",
  tools: toolNames,
  graph: { release_id: graph.release_id, public_rendering: graph.edges[0]?.public_rendering },
  concurrency: { calls: healthResults.length, successful: healthResults.filter((result) => !result.isError).length },
  first_exchange: observed[0],
  graph_exchange: observed.find((exchange) => exchange.request.name === "graph_traverse"),
  boundary_statuses: { oversized: oversized.status, private_route: privateRoute.status, browser_origin: browserOrigin.status },
  database_activity: activity.rows,
}, null, 2)}\n`);
