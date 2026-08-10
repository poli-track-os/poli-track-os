import assert from "node:assert/strict";

const endpoint = process.env.POLI_NODE_MCP_URL ?? "http://127.0.0.1:18666/mcp";
const version = "2026-07-28";
const metadata = {
  "io.modelcontextprotocol/protocolVersion": version,
  "io.modelcontextprotocol/clientInfo": { name: "poli-node-adversary", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function post(name, body, headers = {}) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { parsed = text; }
  return { name, status: response.status, session: response.headers.get("mcp-session-id"), body: parsed };
}

const routed = (method, name) => ({
  "mcp-protocol-version": version,
  "mcp-method": method,
  ...(name ? { "mcp-name": name } : {}),
});
const rpc = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });

const results = [];
results.push(await post("missing_meta", rpc("missing-meta", "tools/list", {}), routed("tools/list")));
results.push(await post("invalid_client_info", rpc("bad-client", "tools/list", {
  _meta: { ...metadata, "io.modelcontextprotocol/clientInfo": { name: 42, version: "1" } },
}), routed("tools/list")));
results.push(await post("batch", [rpc("one", "tools/list", { _meta: metadata })], routed("tools/list")));
results.push(await post("jsonrpc_response", { jsonrpc: "2.0", id: "response", result: {}, params: { _meta: metadata } }, routed("tools/list")));
results.push(await post("unknown_method", rpc("unknown", "admin/delete", { _meta: metadata }), routed("admin/delete")));
results.push(await post("unknown_tool", rpc("unknown-tool", "tools/call", {
  name: "execute_sql", arguments: {}, _meta: metadata,
}), routed("tools/call", "execute_sql")));
results.push(await post("bad_uuid", rpc("bad-uuid", "tools/call", {
  name: "entity_get", arguments: { entity_id: "../../etc/passwd" }, _meta: metadata,
}), routed("tools/call", "entity_get")));
results.push(await post("excessive_graph", rpc("deep", "tools/call", {
  name: "graph_traverse", arguments: {
    entity_id: "11111111-1111-4111-8111-111111111111", depth: 4, maximum_edges: 501,
  }, _meta: metadata,
}), routed("tools/call", "graph_traverse")));
results.push(await post("json_charset", rpc("charset", "tools/call", {
  name: "node_release_info", arguments: {}, _meta: metadata,
}), { ...routed("tools/call", "node_release_info"), "content-type": "application/json; charset=utf-8" }));

for (const result of results) assert.equal(result.session, null, `${result.name} unexpectedly created a session`);
for (const result of results.slice(0, 4)) {
  assert.equal(result.status, 400, `${result.name} was not rejected at the request boundary`);
}
assert.equal(results[0].body.error?.code, -32602);
assert.equal(results[1].body.error?.code, -32602);
assert.equal(results[2].body.error?.code, -32600);
assert.equal(results[3].body.error?.code, -32600);
assert.equal(results[4].body.error?.code, -32601);
assert.equal(results[5].body.error?.code, -32602);
for (const result of results.slice(6, 8)) {
  assert.equal(result.status, 200);
  assert.equal(result.body.result?.isError, true);
}
assert.equal(results[8].status, 200);
assert.equal(results[8].body.result?.structuredContent?.release_content_cid, "bafkreihq2q7oavzjkeuavzw3v3h6z7kqmxqjmy6pw6f3g4q2w4v5h6z7aa");

process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
