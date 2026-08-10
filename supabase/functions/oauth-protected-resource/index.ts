const supabaseUrl = Deno.env.get("SUPABASE_URL");
if (!supabaseUrl) throw new Error("SUPABASE_URL is required");

function requiredHttpsUrl(name: string, fallback: string): string {
  const url = new URL(Deno.env.get(name) ?? fallback);
  if (url.protocol !== "https:") throw new Error(`${name} must use https`);
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

const resource = requiredHttpsUrl("MCP_RESOURCE_URL", `${supabaseUrl}/functions/v1/mcp`);
const authorizationServer = requiredHttpsUrl("MCP_AUTHORIZATION_SERVER", `${supabaseUrl}/auth/v1`);

Deno.serve((request: Request) => {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
  return Response.json({
    resource,
    resource_name: "Poli-Track evidence and claims node",
    authorization_servers: [authorizationServer],
    bearer_methods_supported: ["header"],
    scopes_supported: [
      "data:read", "evidence:submit", "relationships:propose",
      "investigations:read", "investigations:write", "investigations:members",
      "connectors:read", "connectors:write", "evidence:read", "evidence:write",
      "diagrams:read", "diagrams:write", "changesets:write", "changesets:publish",
      "disputes:create", "review:read", "review:verify", "jobs:read", "jobs:cancel",
    ],
    resource_documentation: "https://github.com/poli-track-os/poli-track-os/blob/main/docs/mcp.md",
  }, {
    headers: {
      "Cache-Control": "public, max-age=300",
      "Content-Type": "application/json",
    },
  });
});
