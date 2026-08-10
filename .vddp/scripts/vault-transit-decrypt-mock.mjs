import { createServer } from "node:http";

const plaintext = process.env.POLI_VAULT_PLAINTEXT_B64;
const token = process.env.POLI_VAULT_TOKEN;
if (!plaintext || !token) throw new Error("MOCK_CONFIGURATION_REQUIRED");

const server = createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/transit/decrypt/newsroom-evidence"
      || request.headers["x-vault-token"] !== token) {
    response.writeHead(403, { "content-type": "application/json" });
    response.end(JSON.stringify({ errors: ["denied"] }));
    return;
  }
  let size = 0;
  const chunks = [];
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size > 4096) request.destroy();
    else chunks.push(chunk);
  });
  request.on("end", () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (typeof body.ciphertext !== "string" || !body.ciphertext.startsWith("vault:v1:")) throw new Error();
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ data: { plaintext } }));
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ errors: ["invalid request"] }));
    }
  });
});

server.listen(18200, "127.0.0.1", () => process.stdout.write("vault-mock-ready\n"));
