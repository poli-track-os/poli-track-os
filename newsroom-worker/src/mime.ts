import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { WorkerFailure } from "./errors.js";

const exactMagic: Array<{ type: string; offset: number; bytes: Buffer }> = [
  { type: "application/pdf", offset: 0, bytes: Buffer.from("%PDF-") },
  { type: "image/png", offset: 0, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: "image/jpeg", offset: 0, bytes: Buffer.from([0xff, 0xd8, 0xff]) },
  { type: "image/webp", offset: 8, bytes: Buffer.from("WEBP") },
];

const textualTypes = new Set(["text/plain", "text/markdown", "text/csv", "application/json"]);

async function assertCompleteUtf8(path: string, signal?: AbortSignal): Promise<void> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const value of createReadStream(path, { highWaterMark: 64 * 1024, signal })) {
      decoder.decode(value as Buffer, { stream: true });
    }
    decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) {
      throw new WorkerFailure("INVALID_TEXT_ENCODING", "Text evidence was not valid UTF-8.", { cause: error });
    }
    throw error;
  }
}

export async function detectMediaType(path: string, declaredType: string, signal?: AbortSignal): Promise<string> {
  const file = await open(path, "r");
  try {
    const sample = Buffer.alloc(8192);
    const { bytesRead } = await file.read(sample, 0, sample.length, 0);
    const bytes = sample.subarray(0, bytesRead);
    if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF") {
      if (bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
    }
    for (const signature of exactMagic) {
      if (bytes.subarray(signature.offset, signature.offset + signature.bytes.length).equals(signature.bytes)) {
        return signature.type;
      }
    }
    if (!textualTypes.has(declaredType) || bytes.includes(0)) return "application/octet-stream";
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw new WorkerFailure("INVALID_TEXT_ENCODING", "Text evidence was not valid UTF-8.", { cause: error });
    }
    if (declaredType === "application/json" && !/^[\s\uFEFF]*(\{|\[)/.test(decoded)) {
      return "text/plain";
    }
    await assertCompleteUtf8(path, signal);
    return declaredType;
  } finally {
    await file.close();
  }
}

export function isIndexableMediaType(mediaType: string): boolean {
  return textualTypes.has(mediaType);
}
