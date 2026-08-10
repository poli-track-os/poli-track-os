import { describe, expect, it } from "vitest";
import { hardenPrivateResponse } from "../../supabase/functions/_shared/private-response";

describe("private response hardening", () => {
  it("preserves the response while preventing authenticated content caching and sniffing", async () => {
    const response = hardenPrivateResponse(new Response(JSON.stringify({ private: true }), {
      status: 202,
      statusText: "Accepted",
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=300",
        Vary: "Origin",
      },
    }));

    expect(response.status).toBe(202);
    expect(response.statusText).toBe("Accepted");
    expect(response.headers.get("Content-Type")).toBe("application/json");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Vary")).toBe("Origin, Authorization");
    await expect(response.json()).resolves.toEqual({ private: true });
  });

  it("does not duplicate an existing authorization variance", () => {
    const response = hardenPrivateResponse(new Response(null, {
      status: 204,
      headers: { Vary: "authorization" },
    }));

    expect(response.status).toBe(204);
    expect(response.headers.get("Vary")).toBe("authorization");
  });
});
