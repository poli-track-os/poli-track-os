import { spawn } from "node:child_process";
import { join } from "node:path";
import type { ReleaseManifest } from "./spec.js";

export async function pinReleaseWithKubo(apiUrl: string, releaseDirectory: string, manifest: ReleaseManifest): Promise<void> {
  const url = new URL(apiUrl);
  if (url.protocol !== "http:" || !["kubo", "127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("Kubo RPC must be an internal HTTP endpoint");
  for (const artifact of manifest.artifacts) {
    const path = join(releaseDirectory, artifact.path);
    const endpoint = new URL("api/v0/add", url);
    endpoint.search = new URLSearchParams({
      "cid-version": "1", "raw-leaves": "true", chunker: "size-262144",
      hash: "sha2-256", pin: "true", quieter: "true",
    }).toString();
    const output = await curlForm(endpoint.toString(), path);
    const result = JSON.parse(output.trim().split("\n").at(-1) ?? "{}") as { Hash?: string };
    if (result.Hash !== artifact.cid) throw new Error(`Kubo CID mismatch for ${artifact.path}`);
    if (artifact.path.endsWith(".car")) {
      const importUrl = new URL("api/v0/dag/import?pin-roots=true", url).toString();
      await curlForm(importUrl, path);
    }
  }
}

async function curlForm(url: string, file: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("curl", ["--fail", "--silent", "--show-error", "--max-time", "300", "--request", "POST", "--form", `file=@${file}`, url], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout = `${stdout}${String(chunk)}`.slice(-1_048_576); });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-16_384); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(`Kubo RPC failed (${code}): ${stderr}`)));
  });
}
