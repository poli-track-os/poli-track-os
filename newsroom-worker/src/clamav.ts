import { createReadStream } from "node:fs";
import net from "node:net";
import { once } from "node:events";
import type { MalwareScanner } from "./contracts.js";
import { WorkerFailure } from "./errors.js";

function socketReply(socket: net.Socket, maximumBytes = 4096): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = (): void => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("timeout", onTimeout);
      socket.off("close", onClose);
    };
    const fail = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onError = (error: Error): void => fail(new WorkerFailure(
      "CLAMAV_UNAVAILABLE", "The malware scanner was unavailable.",
      { retryable: true, retryDelaySeconds: 30, cause: error },
    ));
    const onTimeout = (): void => {
      socket.destroy();
      fail(new WorkerFailure("CLAMAV_TIMEOUT", "The malware scan timed out.", { retryable: true, retryDelaySeconds: 30 }));
    };
    const onClose = (): void => fail(new WorkerFailure(
      "CLAMAV_TRUNCATED_REPLY", "The malware scanner closed without a complete reply.",
      { retryable: true, retryDelaySeconds: 30 },
    ));
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > maximumBytes) {
        socket.destroy();
        fail(new WorkerFailure("CLAMAV_OVERSIZED_REPLY", "The malware scanner returned an oversized reply."));
        return;
      }
      const terminator = chunk.indexOf(0);
      chunks.push(terminator >= 0 ? chunk.subarray(0, terminator) : chunk);
      if (terminator >= 0) {
        cleanup();
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    };
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("timeout", onTimeout);
    socket.once("close", onClose);
  });
}

async function write(socket: net.Socket, data: Buffer | string): Promise<void> {
  if (!socket.write(data)) await once(socket, "drain");
}

export class ClamAvScanner implements MalwareScanner {
  readonly #socketPath: string;
  readonly #timeoutMilliseconds: number;

  constructor(socketPath: string, timeoutMilliseconds = 120_000) {
    this.#socketPath = socketPath;
    this.#timeoutMilliseconds = timeoutMilliseconds;
  }

  async #connect(signal: AbortSignal): Promise<net.Socket> {
    if (signal.aborted) throw signal.reason;
    const socket = net.createConnection({ path: this.#socketPath });
    socket.setTimeout(this.#timeoutMilliseconds);
    const abort = (): void => {
      socket.destroy(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      await once(socket, "connect");
      return socket;
    } catch (error) {
      socket.destroy();
      throw new WorkerFailure("CLAMAV_UNAVAILABLE", "The malware scanner was unavailable.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  async #version(signal: AbortSignal): Promise<string> {
    const socket = await this.#connect(signal);
    const reply = socketReply(socket);
    const abort = (): void => {
      socket.destroy(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      await write(socket, "zVERSION\0");
      const value = await reply;
      const parts = value.split("/");
      const engineVersion = parts[0] ?? "";
      const databaseVersion = parts[1] ?? "";
      const databaseDate = parts[2] ?? "";
      if (value.length > 128 || parts.length !== 3
          || !/^ClamAV [0-9]+(?:\.[0-9]+){1,3}(?:[-+~][A-Za-z0-9._+-]{1,32})?$/.test(engineVersion)
          || !/^[0-9]{1,10}$/.test(databaseVersion)
          || !/^[A-Za-z0-9][A-Za-z0-9 :,._+-]{0,95}$/.test(databaseDate)) {
        throw new WorkerFailure("INVALID_CLAMAV_VERSION", "The malware scanner returned an invalid version.");
      }
      return value;
    } finally {
      signal.removeEventListener("abort", abort);
      socket.end();
    }
  }

  async scan(path: string, signal: AbortSignal): Promise<{ clean: boolean; engine: string; signatureVersion: string }> {
    const signatureVersion = await this.#version(signal);
    const socket = await this.#connect(signal);
    const replyPromise = socketReply(socket);
    const abort = (): void => {
      socket.destroy(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      await write(socket, "zINSTREAM\0");
      for await (const value of createReadStream(path, { highWaterMark: 64 * 1024, signal })) {
        const chunk = value as Buffer;
        const length = Buffer.allocUnsafe(4);
        length.writeUInt32BE(chunk.length);
        await write(socket, length);
        await write(socket, chunk);
      }
      await write(socket, Buffer.alloc(4));
      const reply = await replyPromise;
      if (reply === "stream: OK") return { clean: true, engine: "ClamAV", signatureVersion };
      if (/^stream: .{1,256} FOUND$/.test(reply)) return { clean: false, engine: "ClamAV", signatureVersion };
      throw new WorkerFailure("CLAMAV_SCAN_ERROR", "The malware scanner could not evaluate the artifact.", {
        retryable: true, retryDelaySeconds: 30,
      });
    } catch (error) {
      socket.destroy();
      void replyPromise.catch(() => undefined);
      if (error instanceof WorkerFailure) throw error;
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new WorkerFailure("CLAMAV_STREAM_FAILED", "The malware scan stream failed.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    } finally {
      signal.removeEventListener("abort", abort);
      socket.end();
    }
  }

  async health(signal: AbortSignal): Promise<void> {
    await this.#version(signal);
  }
}
