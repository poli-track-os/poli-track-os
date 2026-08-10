import { createReadStream } from "node:fs";
import type { TextChunk } from "./contracts.js";
import { WorkerFailure } from "./errors.js";

const MAX_CHARS = 8_000;

async function* utf8Lines(path: string, signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  try {
    for await (const value of createReadStream(path, { highWaterMark: 64 * 1024, signal })) {
      pending += decoder.decode(value as Buffer, { stream: true });
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, "");
        yield line;
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
    }
    pending += decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) {
      throw new WorkerFailure("INVALID_TEXT_ENCODING", "Text evidence was not valid UTF-8.", { cause: error });
    }
    throw error;
  }
  if (pending.length > 0) yield pending.replace(/\r$/, "");
}

export async function* chunkTextFile(path: string, signal: AbortSignal): AsyncGenerator<TextChunk> {
  let chunkIndex = 0;
  let lineNumber = 0;
  let parts: string[] = [];
  let chars = 0;
  let startLine = 1;
  let endLine = 1;

  const flush = (): TextChunk | null => {
    const content = parts.join("\n");
    parts = [];
    chars = 0;
    if (!content.trim()) return null;
    return {
      chunk_index: chunkIndex++,
      content,
      locator: { line_from: startLine, line_to: endLine },
    };
  };

  for await (const line of utf8Lines(path, signal)) {
    lineNumber += 1;
    if (line.length > MAX_CHARS) {
      const pending = flush();
      if (pending) yield pending;
      for (let offset = 0; offset < line.length; offset += MAX_CHARS) {
        const content = line.slice(offset, offset + MAX_CHARS);
        if (content.trim()) {
          yield {
            chunk_index: chunkIndex++, content,
            locator: { line_from: lineNumber, line_to: lineNumber, char_from: offset, char_to: offset + content.length },
          };
        }
      }
      continue;
    }
    const added = line.length + (parts.length > 0 ? 1 : 0);
    if (parts.length > 0 && chars + added > MAX_CHARS) {
      const pending = flush();
      if (pending) yield pending;
    }
    if (parts.length === 0) startLine = lineNumber;
    parts.push(line);
    chars += line.length + (parts.length > 1 ? 1 : 0);
    endLine = lineNumber;
  }
  const pending = flush();
  if (pending) yield pending;
}
