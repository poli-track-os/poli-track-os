import {
  bearerAuthChallengeResponse,
  createMcpHandler,
  hostHeaderValidationResponse,
  McpServer,
  verifyBearerToken,
  type AuthInfo,
} from "npm:@modelcontextprotocol/server@2.0.0";
import { createTokenVerifier, getAuthConfig } from "./auth.ts";
import { mcpAllowedHosts, mcpProxyHostValidationResponse } from "../_shared/mcp-hosts.ts";
import { hardenPrivateResponse } from "../_shared/private-response.ts";
import { registerReadSurface } from "./read-surface.ts";
import { registerWriterTool } from "./writer.ts";
import { registerNewsroomTools, requiredNewsroomToolScopes } from "./newsroom.ts";

const MAX_REQUEST_BYTES = 1024 * 1024;
const WRITE_SCOPES = ["evidence:submit", "relationships:propose"];
const WRITE_TOOL = "relationships_propose";

const authConfig = getAuthConfig();
const verifier = createTokenVerifier(authConfig);
const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const apiBase = Deno.env.get("POLI_TRACK_API_BASE") ?? `${supabaseUrl.replace(/\/$/, "")}/functions/v1/`;
const resourceMetadataUrl = Deno.env.get("MCP_RESOURCE_METADATA_URL") ??
  `${supabaseUrl.replace(/\/$/, "")}/functions/v1/oauth-protected-resource`;
const allowedHosts = mcpAllowedHosts(
  supabaseUrl,
  authConfig.resourceUrl,
  Deno.env.get("MCP_ALLOWED_HOSTS"),
);

function createServer(authInfo?: AuthInfo): McpServer {
  const server = new McpServer(
    { name: "poli-track", version: "0.2.0" },
    {
      supportedProtocolVersions: ["2026-07-28"],
      capabilities: { tools: {}, prompts: {}, resources: {} },
    },
  );
  registerReadSurface(server, apiBase);
  if (authInfo) {
    registerWriterTool(server, authInfo);
    registerNewsroomTools(server, authInfo);
  }
  return server;
}

const handler = createMcpHandler(
  (context) => createServer(context.authInfo),
  {
    legacy: "reject",
    responseMode: "json",
    keepAliveMs: 0,
    onerror: (error) => console.error("mcp request rejected", error.message),
  },
);

function requiredScopesForRequest(body: unknown): readonly string[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const request = body as { method?: unknown; params?: unknown };
  if (request.method !== "tools/call" || !request.params || typeof request.params !== "object") return [];
  const toolName = (request.params as { name?: unknown }).name;
  if (toolName === WRITE_TOOL) return WRITE_SCOPES;
  return requiredNewsroomToolScopes(toolName) ?? [];
}

async function authenticate(authorization: string | null, requiredScopes: string[] = []): Promise<AuthInfo | Response | undefined> {
  if (!authorization && requiredScopes.length === 0) return undefined;
  try {
    return await verifyBearerToken(authorization, {
      verifier,
      requiredScopes,
      resourceMetadataUrl,
    });
  } catch (error) {
    return bearerAuthChallengeResponse(error, { requiredScopes, resourceMetadataUrl });
  }
}

async function handleMcpRequest(request: Request): Promise<Response> {
  if (request.headers.has("origin")) return new Response("Browser-originated MCP requests are not accepted", { status: 403 });

  const hostError = mcpProxyHostValidationResponse(
    request,
    allowedHosts,
    hostHeaderValidationResponse,
  );
  if (hostError) return hostError;

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { Allow: "POST" } });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });

  const raw = await request.clone().arrayBuffer();
  if (raw.byteLength > MAX_REQUEST_BYTES) return new Response("Request body exceeds 1 MiB", { status: 413 });

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  if (Array.isArray(parsedBody)) {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch requests are not supported" } }, { status: 400 });
  }

  const auth = await authenticate(
    request.headers.get("authorization"),
    [...requiredScopesForRequest(parsedBody)],
  );
  if (auth instanceof Response) return auth;

  return handler.fetch(request, { parsedBody, authInfo: auth });
}

Deno.serve(async (request) => hardenPrivateResponse(await handleMcpRequest(request)));
