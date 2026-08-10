import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ipaddr from "ipaddr.js";
import type { Fetcher } from "tuf-js";

export class SafeCurlFetcher implements Fetcher {
  constructor(private readonly torSocksUrl?: string) {
    if (torSocksUrl) validateTorProxy(torSocksUrl);
  }

  async downloadBytes(url: string, maxLength: number): Promise<Buffer> {
    return this.withDownload(url, maxLength, (path) => readFile(path));
  }

  async downloadFile<T>(url: string, maxLength: number, handler: (file: string) => Promise<T>): Promise<T> {
    return this.withDownload(url, maxLength, handler);
  }

  private async withDownload<T>(rawUrl: string, maxLength: number, handler: (file: string) => Promise<T>): Promise<T> {
    if (!Number.isSafeInteger(maxLength) || maxLength < 1) throw new Error("invalid TUF download bound");
    const url = new URL(rawUrl);
    const onion = url.protocol === "http:" && url.hostname.endsWith(".onion");
    if ((!onion && url.protocol !== "https:") || url.username || url.password) throw new Error(`unsafe mirror URL: ${url.toString()}`);
    if (onion && !this.torSocksUrl) throw new Error("onion mirror requires TOR_SOCKS_URL");
    const curlArgs = [
      "--fail", "--silent", "--show-error", "--no-progress-meter", "--max-time", "120",
      "--connect-timeout", "15", "--max-filesize", String(maxLength),
      "--proto", "=http,https",
    ];
    if (onion) curlArgs.push("--proxy", this.torSocksUrl as string);
    else {
      const resolved = await resolvePublicAddress(url.hostname);
      const pinnedAddress = isIP(resolved) === 6 ? `[${resolved}]` : resolved;
      curlArgs.push("--resolve", `${url.hostname}:${url.port || "443"}:${pinnedAddress}`);
    }
    const directory = await mkdtemp(join(tmpdir(), "poli-node-fetch-"));
    const path = join(directory, "download");
    try {
      await spawnChecked("curl", [...curlArgs, "--output", path, url.toString()]);
      const size = (await stat(path)).size;
      if (size > maxLength) throw new Error(`download exceeded ${maxLength} bytes`);
      return await handler(path);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function validateTorProxy(raw: string): void {
  const url = new URL(raw);
  const port = Number(url.port);
  if (url.protocol !== "socks5h:" || !["tor-client", "localhost", "127.0.0.1"].includes(url.hostname)
    || !Number.isInteger(port) || port < 1 || port > 65_535 || url.username || url.password
    || url.pathname !== "" || url.search || url.hash) {
    throw new Error("TOR_SOCKS_URL must be a local socks5h proxy without credentials");
  }
}

async function resolvePublicAddress(hostname: string): Promise<string> {
  if (hostname === "localhost") throw new Error("mirror hostname cannot be localhost");
  const addresses = isIP(hostname) ? [{ address: hostname }] : await lookup(hostname, { all: true });
  if (!addresses.length) throw new Error("mirror hostname did not resolve");
  for (const { address } of addresses) if (isPrivateAddress(address)) throw new Error(`mirror resolved to a private address: ${address}`);
  return addresses[0]!.address;
}

export function isPrivateAddress(value: string): boolean {
  try {
    const address = ipaddr.process(value);
    return address.range() !== "unicast";
  } catch {
    return true;
  }
}

async function spawnChecked(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-16_384); });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} exited ${code}: ${stderr}`)));
  });
}
