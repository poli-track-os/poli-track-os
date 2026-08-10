import { createHash, createDecipheriv } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { lstat, open, rm } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WorkerFailure } from "./errors.js";

export const EVIDENCE_ENVELOPE_FORMAT = "poli-aes256-gcm-v1";
const MAGIC = Buffer.from([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]);
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + NONCE_BYTES;

class PlaintextMeter extends Transform {
  readonly hash = createHash("sha256");
  sizeBytes = 0;
  readonly #maximumBytes: number;

  constructor(maximumBytes: number) {
    super();
    this.#maximumBytes = maximumBytes;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.sizeBytes += chunk.length;
    if (this.sizeBytes > this.#maximumBytes) {
      callback(new WorkerFailure("PLAINTEXT_TOO_LARGE", "The decrypted evidence exceeded its byte limit."));
      return;
    }
    this.hash.update(chunk);
    callback(null, chunk);
  }
}

export function evidenceAad(encryptionContext: string): Buffer {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(encryptionContext)) {
    throw new WorkerFailure("INVALID_ENVELOPE_CONTEXT", "The evidence encryption context was invalid.");
  }
  return Buffer.from(`poli-track-evidence-v1\0${encryptionContext}`, "utf8");
}

async function readExactly(file: Awaited<ReturnType<typeof open>>, buffer: Buffer, position: number): Promise<void> {
  const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
  if (bytesRead !== buffer.length) throw new WorkerFailure("TRUNCATED_EVIDENCE_ENVELOPE", "The encrypted evidence envelope was truncated.");
}

export async function decryptEvidenceEnvelope(options: {
  inputPath: string;
  outputPath: string;
  key: Buffer;
  encryptionContext: string;
  maximumPlaintextBytes: number;
  signal: AbortSignal;
}): Promise<{ plaintextSha256: string; plaintextSizeBytes: number }> {
  if (options.key.length !== 32) throw new WorkerFailure("INVALID_DATA_KEY", "The evidence data key length was invalid.");
  const inputStat = await lstat(options.inputPath);
  if (!inputStat.isFile() || inputStat.isSymbolicLink() || inputStat.size < HEADER_BYTES + TAG_BYTES) {
    throw new WorkerFailure("INVALID_EVIDENCE_ENVELOPE", "The encrypted evidence envelope was invalid.");
  }
  const input = await open(options.inputPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    const tag = Buffer.alloc(TAG_BYTES);
    await readExactly(input, header, 0);
    await readExactly(input, tag, inputStat.size - TAG_BYTES);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new WorkerFailure("UNSUPPORTED_EVIDENCE_ENVELOPE", "The evidence envelope format was not supported.");
    }
    const nonce = header.subarray(MAGIC.length);
    const decipher = createDecipheriv("aes-256-gcm", options.key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(evidenceAad(options.encryptionContext));
    decipher.setAuthTag(tag);
    const meter = new PlaintextMeter(options.maximumPlaintextBytes);
    try {
      await pipeline(
        input.createReadStream({ start: HEADER_BYTES, end: inputStat.size - TAG_BYTES - 1, autoClose: false }),
        decipher,
        meter,
        createWriteStream(options.outputPath, { flags: "wx", mode: 0o600 }),
        { signal: options.signal },
      );
    } catch (error) {
      await rm(options.outputPath, { force: true });
      if (error instanceof WorkerFailure) throw error;
      throw new WorkerFailure("EVIDENCE_AUTHENTICATION_FAILED", "The encrypted evidence failed authentication.", { cause: error });
    }
    return { plaintextSha256: meter.hash.digest("hex"), plaintextSizeBytes: meter.sizeBytes };
  } finally {
    await input.close();
  }
}
