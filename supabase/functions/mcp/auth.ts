import {
  OAuthError,
  OAuthErrorCode,
  type AuthInfo,
  type OAuthTokenVerifier,
} from "npm:@modelcontextprotocol/server@2.0.0";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "npm:jose@6.2.7";

const ALLOWED_SCOPES = new Set([
  "data:read",
  "evidence:submit",
  "relationships:propose",
  "disputes:create",
  "review:read",
  "review:verify",
  "investigations:read",
  "investigations:write",
  "investigations:members",
  "connectors:read",
  "connectors:write",
  "evidence:read",
  "evidence:write",
  "diagrams:read",
  "diagrams:write",
  "changesets:write",
  "changesets:publish",
  "jobs:read",
  "jobs:cancel",
]);

export interface McpAuthConfig {
  issuer: string;
  jwksUrl: string;
  resourceUrl: string;
  authorizationServerUrl: string;
}

function requiredUrl(name: string, fallback?: string): string {
  const value = Deno.env.get(name) ?? fallback;
  if (!value) throw new Error(`${name} is required`);
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error(`${name} must use https`);
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

export function getAuthConfig(): McpAuthConfig {
  const rawSupabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!rawSupabaseUrl) throw new Error("SUPABASE_URL is required");
  const supabaseUrl = new URL(rawSupabaseUrl).toString().replace(/\/$/, "");
  return {
    issuer: requiredUrl("MCP_OAUTH_ISSUER", `${supabaseUrl}/auth/v1`),
    jwksUrl: requiredUrl("MCP_JWKS_URL", `${supabaseUrl}/auth/v1/.well-known/jwks.json`),
    resourceUrl: requiredUrl("MCP_RESOURCE_URL", `${supabaseUrl}/functions/v1/mcp`),
    authorizationServerUrl: requiredUrl("MCP_AUTHORIZATION_SERVER", `${supabaseUrl}/auth/v1`),
  };
}

export function scopesFromClaims(payload: JWTPayload): string[] {
  const custom = payload.poli_track_scopes;
  const raw = Array.isArray(custom)
    ? custom.filter((value): value is string => typeof value === "string")
    : typeof payload.scope === "string"
      ? payload.scope.split(/\s+/)
      : [];
  return [...new Set(raw.filter((scope) => ALLOWED_SCOPES.has(scope)))].sort();
}

export function createTokenVerifier(config: McpAuthConfig): OAuthTokenVerifier {
  const jwks = createRemoteJWKSet(new URL(config.jwksUrl));
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      try {
        const { payload } = await jwtVerify(token, jwks, {
          issuer: config.issuer,
          audience: config.resourceUrl,
          algorithms: ["RS256", "ES256", "EdDSA"],
        });
        if (!payload.sub || !payload.exp) throw new Error("token lacks sub or exp");
        const clientId = payload.client_id;
        if (typeof clientId !== "string" || clientId.length === 0) {
          throw new Error("token lacks client_id");
        }
        return {
          token,
          clientId,
          scopes: scopesFromClaims(payload),
          expiresAt: payload.exp,
          resource: new URL(config.resourceUrl),
          extra: { subject: payload.sub },
        };
      } catch {
        throw new OAuthError(OAuthErrorCode.InvalidToken, "Access token validation failed");
      }
    },
  };
}
