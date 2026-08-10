import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { MemoryBlockstore } from "blockstore-core/memory";
import { importer } from "ipfs-unixfs-importer";
import { fixedSize } from "ipfs-unixfs-importer/chunker";
import { balanced } from "ipfs-unixfs-importer/layout";

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export function sha256Bytes(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function unixFsCid(path: string): Promise<string> {
  const blockstore = new MemoryBlockstore();
  let cid: string | undefined;
  for await (const entry of importer([{ content: createReadStream(path) }], blockstore, {
    cidVersion: 1,
    rawLeaves: true,
    chunker: fixedSize({ chunkSize: 262_144 }),
    layout: balanced({ maxChildrenPerNode: 174 }),
    wrapWithDirectory: false,
  })) cid = entry.cid.toString();
  if (!cid) throw new Error(`CID generation produced no root for ${path}`);
  return cid;
}

export async function unixFsCidForBytes(bytes: Uint8Array): Promise<string> {
  const blockstore = new MemoryBlockstore();
  let cid: string | undefined;
  for await (const entry of importer([{ content: bytes }], blockstore, {
    cidVersion: 1, rawLeaves: true,
    chunker: fixedSize({ chunkSize: 262_144 }),
    layout: balanced({ maxChildrenPerNode: 174 }), wrapWithDirectory: false,
  })) cid = entry.cid.toString();
  if (!cid) throw new Error("CID generation produced no root");
  return cid;
}

export async function readCanonicalJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}
