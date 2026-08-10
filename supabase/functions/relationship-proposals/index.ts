import {
  bearerAuthChallengeResponse,
  hostHeaderValidationResponse,
  verifyBearerToken,
} from "npm:@modelcontextprotocol/server@2.0.0";
import { createTokenVerifier, getAuthConfig } from "../mcp/auth.ts";
import { mcpAllowedHosts, mcpProxyHostValidationResponse } from "../_shared/mcp-hosts.ts";
import { hardenPrivateResponse } from "../_shared/private-response.ts";
import {
  relationshipProposalInputSchema,
  submitRelationshipProposals,
} from "../mcp/writer.ts";

const MAX_REQUEST_BYTES = 512 * 1024;
const REQUIRED_SCOPES = ["evidence:submit", "relationships:propose"];
const authConfig = getAuthConfig();
const verifier = createTokenVerifier(authConfig);
const resourceMetadataUrl = Deno.env.get("MCP_RESOURCE_METADATA_URL") ??
  `${new URL(authConfig.resourceUrl).origin}/functions/v1/oauth-protected-resource`;
const supabaseUrl = Deno.env.get("SUPABASE_URL");
if (!supabaseUrl) throw new Error("SUPABASE_URL is required");
const allowedHosts = mcpAllowedHosts(
  supabaseUrl,
  authConfig.resourceUrl,
  Deno.env.get("MCP_ALLOWED_HOSTS"),
);

async function handleProposalRequest(request: Request): Promise<Response> {
  if (request.headers.has("origin")) return new Response("Browser requests are not accepted", { status: 403 });
  const hostError = mcpProxyHostValidationResponse(
    request,
    allowedHosts,
    hostHeaderValidationResponse,
  );
  if (hostError) return hostError;
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });

  let authInfo;
  try {
    authInfo = await verifyBearerToken(request.headers.get("authorization"), {
      verifier,
      requiredScopes: REQUIRED_SCOPES,
      resourceMetadataUrl,
    });
  } catch (error) {
    return bearerAuthChallengeResponse(error, { requiredScopes: REQUIRED_SCOPES, resourceMetadataUrl });
  }

  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_REQUEST_BYTES) return new Response("Request body exceeds 512 KiB", { status: 413 });
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return Response.json({ error: { code: "BAD_JSON", message: "Request must be valid UTF-8 JSON" } }, { status: 400 });
  }
  const parsed = relationshipProposalInputSchema.safeParse(decoded);
  if (!parsed.success) {
    return Response.json({ error: { code: "INVALID_INPUT", message: "Proposal payload failed schema validation" } }, { status: 400 });
  }

  try {
    const receipt = await submitRelationshipProposals(
      parsed.data,
      authInfo,
      request.headers.get("x-request-id") ?? crypto.randomUUID(),
    );
    return Response.json(receipt, { status: 202 });
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : "VALIDATION_FAILED";
    const message = error instanceof Error ? error.message : "Proposal submission failed validation";
    const status = code === "42501" ? 403 : code === "54000" ? 429 : 400;
    return Response.json({ error: { code, message } }, { status });
  }
}

Deno.serve(async (request) => hardenPrivateResponse(await handleProposalRequest(request)));
