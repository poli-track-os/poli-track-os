import { describe, expect, it } from "vitest";
import {
  mcpAllowedHosts,
  mcpForwardedHosts,
  mcpProxyHostValidationResponse,
} from "../../supabase/functions/_shared/mcp-hosts";

describe("MCP host allowlist", () => {
  it("combines canonical service hosts with valid normalized configured hosts", () => {
    expect(mcpAllowedHosts(
      "https://data.example.test/",
      "https://mcp.example.test/functions/v1/mcp",
      " LOCALHOST, edge_internal-1 ,data.example.test ",
    )).toEqual([
      "data.example.test",
      "mcp.example.test",
      "localhost",
      "edge_internal-1",
    ]);
  });

  it("drops malformed configured hosts and keeps IPv6 URL hosts", () => {
    expect(mcpAllowedHosts(
      "http://[::1]:54321",
      "https://mcp.example.test",
      "bad host,example.test:443,https://evil.test,good.example",
    )).toEqual(["[::1]", "mcp.example.test", "good.example"]);
  });

  it("returns every forwarded host so no proxy hop can hide an invalid client host", () => {
    const headers = new Headers({
      host: "edge.internal",
      "x-forwarded-host": "public.example.test:443, proxy.example.test",
    });

    expect(mcpForwardedHosts(headers)).toEqual([
      "public.example.test:443",
      "proxy.example.test",
    ]);
  });

  it("ignores absent and empty forwarded-host entries without replacing Host", () => {
    expect(mcpForwardedHosts(new Headers({ host: "edge.internal" }))).toEqual([]);
    expect(mcpForwardedHosts(new Headers({
      host: "edge.internal",
      "x-forwarded-host": " , allowed.example.test, ",
    }))).toEqual(["allowed.example.test"]);
  });

  it("validates both the upstream Host and every forwarded proxy hop", () => {
    const seen: string[] = [];
    const request = new Request("https://edge.internal/mcp", {
      headers: {
        host: "edge.internal",
        "x-forwarded-host": "public.example.test, proxy.example.test",
      },
    });

    const result = mcpProxyHostValidationResponse(request, ["allowed.example"], (candidate) => {
      seen.push(candidate.headers.get("host") ?? "missing");
      return undefined;
    });

    expect(result).toBeUndefined();
    expect(seen).toEqual(["edge.internal", "public.example.test", "proxy.example.test"]);
  });

  it("stops at the first rejected forwarded host", () => {
    const rejection = new Response("rejected", { status: 403 });
    const request = new Request("https://edge.internal/mcp", {
      headers: {
        host: "edge.internal",
        "x-forwarded-host": "evil.example, never-checked.example",
      },
    });
    const seen: string[] = [];

    const result = mcpProxyHostValidationResponse(request, [], (candidate) => {
      const host = candidate.headers.get("host") ?? "missing";
      seen.push(host);
      return host === "evil.example" ? rejection : undefined;
    });

    expect(result).toBe(rejection);
    expect(seen).toEqual(["edge.internal", "evil.example"]);
  });
});
