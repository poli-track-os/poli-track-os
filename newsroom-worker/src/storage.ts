import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ArtifactSource } from "./contracts.js";
import { WorkerFailure } from "./errors.js";

class HashAndLimit extends Transform {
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
      callback(new WorkerFailure("ARTIFACT_TOO_LARGE", "The stored artifact exceeded its immutable byte limit."));
      return;
    }
    this.hash.update(chunk);
    callback(null, chunk);
  }
}

export class SupabaseArtifactSource implements ArtifactSource {
  readonly #baseUrl: URL;
  readonly #serviceRoleKey: string;

  constructor(baseUrl: URL, serviceRoleKey: string) {
    if ((baseUrl.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(baseUrl.hostname))
        || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
      throw new Error("INVALID_SUPABASE_URL");
    }
    this.#baseUrl = baseUrl;
    this.#serviceRoleKey = serviceRoleKey;
  }

  async download(
    blobPath: string,
    destinationPath: string,
    maximumBytes: number,
    signal: AbortSignal,
  ): Promise<{ sha256: string; sizeBytes: number }> {
    if (!/^private\/[0-9a-f-]+\/[0-9a-f-]+\/[1-9][0-9]*$/.test(blobPath)) {
      throw new WorkerFailure("INVALID_BLOB_PATH", "The evidence storage path was invalid.");
    }
    const objectPath = blobPath.split("/").map(encodeURIComponent).join("/");
    const url = new URL(`/storage/v1/object/authenticated/newsroom-evidence/${objectPath}`, this.#baseUrl);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          apikey: this.#serviceRoleKey,
          authorization: `Bearer ${this.#serviceRoleKey}`,
          "accept-encoding": "identity",
        },
        redirect: "error",
        signal,
      });
    } catch (error) {
      throw new WorkerFailure("STORAGE_UNAVAILABLE", "Private evidence storage was unavailable.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    }
    if (!response.ok || !response.body) {
      throw new WorkerFailure(
        response.status >= 500 || response.status === 429 ? "STORAGE_UNAVAILABLE" : "ARTIFACT_NOT_FOUND",
        response.status >= 500 || response.status === 429
          ? "Private evidence storage was unavailable."
          : "The allocated evidence object was not found.",
        { retryable: response.status >= 500 || response.status === 429, retryDelaySeconds: 30 },
      );
    }
    const contentEncoding = response.headers.get("content-encoding");
    if (contentEncoding && contentEncoding !== "identity") {
      await response.body.cancel();
      throw new WorkerFailure("UNEXPECTED_STORAGE_ENCODING", "Private storage returned transformed artifact bytes.");
    }
    const contentLength = response.headers.get("content-length");
    if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > maximumBytes)) {
      await response.body.cancel();
      throw new WorkerFailure("ARTIFACT_TOO_LARGE", "The stored artifact exceeded its immutable byte limit.");
    }
    const meter = new HashAndLimit(maximumBytes);
    try {
      await pipeline(
        Readable.fromWeb(response.body as never),
        meter,
        createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
        { signal },
      );
      return { sha256: meter.hash.digest("hex"), sizeBytes: meter.sizeBytes };
    } catch (error) {
      await rm(destinationPath, { force: true });
      if (error instanceof WorkerFailure) throw error;
      throw new WorkerFailure("STORAGE_STREAM_FAILED", "The encrypted artifact download did not complete.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    }
  }
}
