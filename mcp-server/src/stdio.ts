#!/usr/bin/env node
// stdio binary entry for `@poli-track-os/mcp-server`.
//
// Invoked by Claude Desktop / Cursor / any MCP client via:
//   npx -y @poli-track-os/mcp-server
// with POLI_TRACK_API_BASE in the environment.

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.js";

const apiBase = process.env.POLI_TRACK_API_BASE;
if (!apiBase) {
  console.error(
    "POLI_TRACK_API_BASE is required. Example:\n" +
      "  POLI_TRACK_API_BASE=https://<project>.supabase.co/functions/v1 npx @poli-track-os/mcp-server",
  );
  process.exit(1);
}

const handle = serveStdio(
  () => createServer({
    apiBase,
    accessToken: process.env.POLI_TRACK_ACCESS_TOKEN ?? process.env.POLI_TRACK_API_KEY,
    scopes: (process.env.POLI_TRACK_SCOPES ?? "").split(/[\s,]+/).filter(Boolean),
    name: "poli-track",
    version: process.env.npm_package_version ?? "0.1.0",
  }),
  {
    legacy: "serve",
    onerror: (error) => console.error("[poli-track-mcp] request failed:", error.message),
  },
);

// Intentionally silent on stdout — it is reserved for MCP JSON-RPC frames.
console.error("[poli-track-mcp] stdio transport ready");

process.on("SIGINT", () => {
  void handle.close().finally(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void handle.close().finally(() => process.exit(0));
});
