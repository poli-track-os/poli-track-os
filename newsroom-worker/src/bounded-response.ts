import { WorkerFailure } from "./errors.js";

export function boundedSignal(parent: AbortSignal, milliseconds: number): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(milliseconds)]);
}

export async function readBoundedBytes(
  response: Response,
  maximumBytes: number,
  errorCode: string,
  errorMessage: string,
): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > maximumBytes)) {
    await response.body?.cancel().catch(() => undefined);
    throw new WorkerFailure(errorCode, errorMessage);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new WorkerFailure(errorCode, errorMessage);
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export async function readBoundedUtf8(
  response: Response,
  maximumBytes: number,
  errorCode: string,
  errorMessage: string,
): Promise<string> {
  const bytes = await readBoundedBytes(response, maximumBytes, errorCode, errorMessage);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new WorkerFailure(errorCode, errorMessage, { cause: error });
  }
}

export async function readBoundedJson(
  response: Response,
  maximumBytes: number,
  errorCode: string,
  errorMessage: string,
): Promise<Record<string, unknown>> {
  try {
    const decoded: unknown = JSON.parse(
      await readBoundedUtf8(response, maximumBytes, errorCode, errorMessage),
    );
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) throw new Error();
    return decoded as Record<string, unknown>;
  } catch (error) {
    if (error instanceof WorkerFailure) throw error;
    throw new WorkerFailure(errorCode, errorMessage, { cause: error });
  }
}
