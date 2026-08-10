const endpoint = process.env.POLI_NODE_MCP_URL ?? "http://127.0.0.1:18555/mcp";

const envelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "poli-node-characterization", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function probe(name, body, headers = {}) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { name, status: response.status, body: await response.json() };
}

const observations = await Promise.all([
  probe("removed_initialize_without_headers", {
    jsonrpc: "2.0", id: "legacy-init", method: "initialize",
    params: { protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "legacy", version: "1" } },
  }),
  probe("headerless_tools_list", { jsonrpc: "2.0", id: "headerless-list", method: "tools/list", params: {} }),
  probe("modern_discover", {
    jsonrpc: "2.0", id: "discover", method: "server/discover", params: { _meta: envelope },
  }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" }),
  probe("modern_tools_list", {
    jsonrpc: "2.0", id: "tools-list", method: "tools/list", params: { _meta: envelope },
  }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" }),
  probe("mismatched_routing_headers", {
    jsonrpc: "2.0", id: "mismatch", method: "tools/list", params: { _meta: envelope },
  }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "node_health" }),
]);

process.stdout.write(`${JSON.stringify(observations, null, 2)}\n`);
