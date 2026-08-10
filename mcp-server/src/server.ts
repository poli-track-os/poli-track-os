// Factory that produces a fully-registered McpServer. Used by:
//   - src/stdio.ts  (Node stdio binary for Claude Desktop / Cursor)
//   - the future remote HTTP transport (Deno edge function or any Node host)
//
// The Node-side transport is the only thing that differs between the
// local binary and a remote deployment — tools, prompts, and resources
// are all identical.

import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ApiClient } from "./api-client.js";
import { ALL_TOOLS } from "./tools/index.js";
import { ALL_PROMPTS } from "./prompts.js";
import { relationshipsPropose } from "./tools/relationships-propose.js";
import { NEWSROOM_TOOLS } from "./tools/newsroom.js";

export interface CreateServerOptions {
  apiBase: string;
  apiKey?: string;
  accessToken?: string;
  name?: string;
  version?: string;
  scopes?: string[];
}

export function createServer(options: CreateServerOptions): McpServer {
  const accessToken = options.accessToken ?? options.apiKey;
  const api = new ApiClient({ baseUrl: options.apiBase, accessToken });
  const server = new McpServer(
    {
      name: options.name ?? "poli-track",
      version: options.version ?? "0.1.0",
    },
    {
      supportedProtocolVersions: ["2026-07-28"],
      capabilities: {
        tools: {},
        prompts: {},
        resources: {},
      },
    },
  );

  for (const tool of ALL_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(tool.inputSchema).strict(),
      },
      async (input): Promise<CallToolResult> => {
        try {
          const result = await tool.handler(input as never, { api });
          return {
            content: [{ type: "text" as const, text: result.text }],
            ...(result.structured ? { structuredContent: result.structured } : {}),
            ...(result.isError ? { isError: true } : {}),
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: `Error: ${message}` }],
            isError: true,
          };
        }
      },
    );
  }

  const scopes = new Set(options.scopes ?? []);
  if (accessToken && scopes.has("evidence:submit") && scopes.has("relationships:propose")) {
    server.registerTool(
      relationshipsPropose.name,
      {
        title: relationshipsPropose.title,
        description: relationshipsPropose.description,
        inputSchema: z.object(relationshipsPropose.inputSchema).strict(),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input): Promise<CallToolResult> => {
        try {
          const result = await relationshipsPropose.handler(input as never, { api });
          return {
            content: [{ type: "text" as const, text: result.text }],
            ...(result.structured ? { structuredContent: result.structured } : {}),
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
        }
      },
    );
  }

  if (accessToken) {
    for (const tool of NEWSROOM_TOOLS) {
      if (!tool.requiredScopes.every((scope) => scopes.has(scope))) continue;
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: z.object(tool.inputSchema).strict(),
          annotations: {
            readOnlyHint: tool.name.endsWith("_get") || tool.name.endsWith("_list") || tool.name.endsWith("_search"),
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
        async (input): Promise<CallToolResult> => {
          try {
            const result = await tool.handler(input as never, { api });
            return {
              content: [{ type: "text" as const, text: result.text }],
              ...(result.structured ? { structuredContent: result.structured } : {}),
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
          }
        },
      );
    }
  }

  for (const prompt of ALL_PROMPTS) {
    server.registerPrompt(
      prompt.name,
      {
        title: prompt.title,
        description: prompt.description,
        argsSchema: z.object(prompt.argsSchema).strict(),
      },
      (args) => prompt.handler(args as Record<string, string>),
    );
  }

  // Static resource that describes the API itself. Clients can read this
  // to discover the base URL and the list of available pages without
  // calling a tool.
  server.registerResource(
    "poli-track-api-info",
    "poli-track://api-info",
    {
      title: "Poli-Track API info",
      description: "Base URL, version, and a short description of the Poli-Track HTTP API.",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "poli-track://api-info",
          mimeType: "application/json",
          text: JSON.stringify(
            {
              name: "Poli-Track",
              version: options.version ?? "0.1.0",
              api_base: options.apiBase,
              docs: "https://github.com/poli-track-os/poli-track-os/blob/main/docs/api.md",
              mcp_docs: "https://github.com/poli-track-os/poli-track-os/blob/main/docs/mcp.md",
              notes:
                "Public read API. Rate-limited by IP. Use get_entity_card for LLM-optimized Markdown renderings of any canonical entity.",
            },
            null,
            2,
          ),
        },
      ],
    }),
  );

  return server;
}
