import { exportJWK, generateKeyPair, SignJWT } from "npm:jose@6.2.7";
import { createTokenVerifier, scopesFromClaims } from "./auth.ts";

const ISSUER = "https://auth.example.test";
const RESOURCE = "https://data.example.test/functions/v1/mcp";

function assertEqual(actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error(`expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
}

function assertDeepEqual(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

async function assertInvalid(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Error && error.message.includes("Access token validation failed")) return;
    throw error;
  }
  throw new Error("expected access token validation to fail");
}

Deno.test("MCP token verification binds signature, issuer, audience, expiry, client, and scopes", async () => {
  const primary = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(primary.publicKey);
  publicJwk.alg = "RS256";
  publicJwk.kid = "primary";
  publicJwk.use = "sig";

  const server = Deno.serve({
    hostname: "127.0.0.1",
    port: 0,
    onListen: () => undefined,
  }, () => Response.json({ keys: [publicJwk] }));

  try {
    const port = (server.addr as Deno.NetAddr).port;
    const verifier = createTokenVerifier({
      issuer: ISSUER,
      jwksUrl: `http://127.0.0.1:${port}/jwks.json`,
      resourceUrl: RESOURCE,
      authorizationServerUrl: ISSUER,
    });
    const now = Math.floor(Date.now() / 1_000);

    async function token(options: {
      issuer?: string;
      audience?: string;
      expiresAt?: number | null;
      subject?: string | null;
      clientId?: string | null;
      privateKey?: CryptoKey;
    } = {}): Promise<string> {
      let builder = new SignJWT({
        ...(options.clientId === null ? {} : { client_id: options.clientId ?? "collector-client" }),
        poli_track_scopes: ["relationships:propose", "unknown:scope", "evidence:submit", "evidence:submit"],
      })
        .setProtectedHeader({ alg: "RS256", kid: "primary" })
        .setIssuedAt(now)
        .setIssuer(options.issuer ?? ISSUER)
        .setAudience(options.audience ?? RESOURCE);
      if (options.subject !== null) builder = builder.setSubject(options.subject ?? "editor-subject");
      if (options.expiresAt !== null) builder = builder.setExpirationTime(options.expiresAt ?? now + 300);
      return await builder.sign(options.privateKey ?? primary.privateKey);
    }

    const valid = await verifier.verifyAccessToken(await token());
    assertEqual(valid.clientId, "collector-client");
    assertDeepEqual(valid.scopes, ["evidence:submit", "relationships:propose"]);
    assertEqual(valid.expiresAt, now + 300);
    assertEqual(valid.resource?.toString(), RESOURCE);
    assertDeepEqual(valid.extra, { subject: "editor-subject" });

    for (const invalidPromise of [
      token({ issuer: "https://wrong-issuer.example.test" }),
      token({ audience: "https://wrong-resource.example.test" }),
      token({ expiresAt: now - 60 }),
      token({ expiresAt: null }),
      token({ subject: null }),
      token({ clientId: null }),
      token({ privateKey: other.privateKey }),
    ]) {
      const invalid = await invalidPromise;
      await assertInvalid(() => verifier.verifyAccessToken(invalid));
    }

    assertDeepEqual(
      scopesFromClaims({ scope: "jobs:read unknown:scope jobs:read data:read" }),
      ["data:read", "jobs:read"],
    );
    assertDeepEqual(
      scopesFromClaims({ scope: "data:read", poli_track_scopes: ["jobs:cancel", 42, "unknown:scope"] }),
      ["jobs:cancel"],
    );
  } finally {
    await server.shutdown();
  }
});
