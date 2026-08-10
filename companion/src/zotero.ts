import { createHash } from "node:crypto";
import type { ConnectorObject } from "./contracts.js";

export const ZOTERO_LOCAL_ORIGIN = "http://127.0.0.1:23119";
const ZOTERO_API_VERSION = "3";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_COLLECTIONS = 32;
const MAX_COLLECTION_RESULTS = 200;
const MAX_ITEM_RESULTS = 100;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_FULLTEXT_BYTES = 512 * 1024;
const MAX_RENDERED_ITEM_BYTES = 768 * 1024;
const MAX_SYNC_TOTAL_BYTES = 900 * 1024;
const ZOTERO_KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const KEY_PATTERN = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/;
const SERVER_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

type FetchImplementation = typeof fetch;

class ZoteroRetryableError extends Error {
  readonly retryDelaySeconds: number;

  constructor(code: "ZOTERO_LIBRARY_LOCKED" | "ZOTERO_SERVICE_UNAVAILABLE", retryDelaySeconds: number) {
    super(code);
    this.name = "ZoteroRetryableError";
    this.retryDelaySeconds = retryDelaySeconds;
  }
}

interface ZoteroObject {
  key: string;
  version: number;
  data: Record<string, unknown>;
  citation?: string;
}

interface ZoteroResponse<T> {
  value: T;
  libraryVersion?: number;
  totalResults?: number;
}

interface ZoteroWriteResult {
  value?: unknown;
  libraryVersion: number;
}

export interface ZoteroServiceIdentity {
  server_id: string;
  schema_version: number;
  api_version: 3;
}

export interface ZoteroCollection {
  remote_id: string;
  name: string;
  version: number;
  parent_remote_id?: string;
}

export interface ZoteroHydratedItem {
  object: ConnectorObject;
  content_markdown: string;
  title: string;
}

function stableError(error: unknown): Error {
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{2,79}$/.test(error.message)) return error;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new Error("ZOTERO_REQUEST_TIMEOUT");
  }
  return new Error("ZOTERO_REQUEST_FAILED");
}

function validBound(value: number, minimum: number, maximum: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(code);
  return value;
}

function parseVersion(value: string | null, code: string): number {
  const parsed = value === null || !/^(0|[1-9][0-9]*)$/.test(value) ? NaN : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(code);
  return parsed;
}

function objectRecord(value: unknown, code = "INVALID_ZOTERO_RESPONSE"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  return value as Record<string, unknown>;
}

function zoteroObject(value: unknown): ZoteroObject {
  const record = objectRecord(value);
  const data = objectRecord(record.data);
  if (typeof record.key !== "string" || !KEY_PATTERN.test(record.key)
      || !Number.isSafeInteger(record.version) || Number(record.version) < 0
      || data.key !== record.key || data.version !== record.version
      || typeof data.itemType !== "string") {
    throw new Error("INVALID_ZOTERO_RESPONSE");
  }
  if (record.citation !== undefined && typeof record.citation !== "string") {
    throw new Error("INVALID_ZOTERO_RESPONSE");
  }
  return {
    key: record.key,
    version: Number(record.version),
    data,
    ...(record.citation === undefined ? {} : { citation: record.citation }),
  };
}

function collectionId(value: string): string {
  const match = /^collection:([23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8})$/.exec(value);
  if (!match) throw new Error("INVALID_ZOTERO_COLLECTION_ID");
  return match[1];
}

function itemId(value: string): string {
  const match = /^item:([23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8})$/.exec(value);
  if (!match) throw new Error("INVALID_ZOTERO_ITEM_ID");
  return match[1];
}

export function managedZoteroItemId(localObjectId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    .test(localObjectId)) throw new Error("INVALID_MANAGED_ZOTERO_OBJECT_ID");
  const digest = createHash("sha256")
    .update(`poli-track-zotero-note-v1\n${localObjectId.toLowerCase()}`).digest();
  let key = "";
  for (let index = 0; index < 8; index += 1) key += ZOTERO_KEY_ALPHABET[digest[index] % 32];
  return `item:${key}`;
}

export function zoteroLocalUrl(pathname: string, query: Record<string, string | number> = {}): URL {
  if (!pathname.startsWith("/api/") || pathname.includes("..") || pathname.includes("\\")) {
    throw new Error("INVALID_ZOTERO_PATH");
  }
  const url = new URL(pathname, ZOTERO_LOCAL_ORIGIN);
  if (url.origin !== ZOTERO_LOCAL_ORIGIN || !url.pathname.startsWith("/api/")
      || url.username || url.password) throw new Error("INVALID_ZOTERO_ORIGIN");
  url.searchParams.set("v", ZOTERO_API_VERSION);
  for (const [key, value] of Object.entries(query)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) throw new Error("INVALID_ZOTERO_QUERY");
    url.searchParams.set(key, String(value));
  }
  return url;
}

export function zoteroRequestHeaders(libraryVersion?: number): Record<string, string> {
  const headers: Record<string, string> = {
    "Zotero-API-Version": ZOTERO_API_VERSION,
    Accept: "application/json",
  };
  if (libraryVersion !== undefined) {
    validBound(libraryVersion, 0, Number.MAX_SAFE_INTEGER, "INVALID_LIBRARY_VERSION");
    headers["If-Modified-Since-Version"] = String(libraryVersion);
  }
  return headers;
}

export function zoteroBackoffMilliseconds(headers: Headers): number {
  const raw = headers.get("Backoff") ?? headers.get("Retry-After");
  if (!raw) return 0;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return 60_000;
  return Math.min(Math.ceil(seconds * 1_000), 3_600_000);
}

async function readBounded(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declared = response.headers.get("Content-Length");
  if (declared && (!/^(0|[1-9][0-9]*)$/.test(declared) || Number(declared) > maximumBytes)) {
    throw new Error("ZOTERO_RESPONSE_TOO_LARGE");
  }
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
    total += bytes.byteLength;
    if (total > maximumBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new Error("ZOTERO_RESPONSE_TOO_LARGE");
    }
    chunks.push(bytes);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error("INVALID_ZOTERO_RESPONSE");
  }
}

function verifyResponseIdentity(response: Response, expectedServerId?: string): ZoteroServiceIdentity {
  if (response.headers.get("Zotero-API-Version") !== ZOTERO_API_VERSION) {
    throw new Error("UNSUPPORTED_ZOTERO_API_VERSION");
  }
  const serverId = response.headers.get("Zotero-Server-ID") ?? "";
  if (!SERVER_ID_PATTERN.test(serverId)) throw new Error("INVALID_ZOTERO_SERVER_ID");
  if (expectedServerId && serverId !== expectedServerId) throw new Error("ZOTERO_SERVER_CHANGED");
  return {
    server_id: serverId,
    schema_version: parseVersion(response.headers.get("Zotero-Schema-Version"), "INVALID_ZOTERO_SCHEMA_VERSION"),
    api_version: 3,
  };
}

function statusError(response: Response): Error {
  if (response.status === 403) return new Error("ZOTERO_LOCAL_API_DISABLED_OR_DENIED");
  if (response.status === 404) return new Error("ZOTERO_OBJECT_NOT_FOUND");
  const providerDelay = zoteroBackoffMilliseconds(response.headers);
  const retryDelaySeconds = Math.max(1, Math.ceil((providerDelay || 30_000) / 1_000));
  if (response.status === 409) return new ZoteroRetryableError("ZOTERO_LIBRARY_LOCKED", retryDelaySeconds);
  if (response.status === 412) return new Error("ZOTERO_VERSION_CONFLICT");
  if (response.status === 428) return new Error("ZOTERO_PRECONDITION_REQUIRED");
  if (response.status === 401) return new Error("ZOTERO_WRITE_AUTH_REQUIRED");
  if (response.status === 429 || response.status >= 500) {
    return new ZoteroRetryableError("ZOTERO_SERVICE_UNAVAILABLE", retryDelaySeconds);
  }
  return new Error("ZOTERO_REQUEST_REJECTED");
}

async function performRequest(options: {
  fetchImplementation: FetchImplementation;
  pathname: string;
  expectedServerId?: string;
  maximumBytes?: number;
  query?: Record<string, string | number>;
  allowNotFound?: boolean;
  allowUnindexedFulltext?: boolean;
  method?: "GET" | "POST" | "PATCH";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}): Promise<{ response: Response; bytes: Uint8Array; identity: ZoteroServiceIdentity }> {
  try {
    const timeoutMs = validBound(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000, 120_000, "INVALID_ZOTERO_TIMEOUT");
    const response = await options.fetchImplementation(zoteroLocalUrl(options.pathname, options.query), {
      method: options.method ?? "GET",
      headers: {
        ...zoteroRequestHeaders(),
        ...(options.expectedServerId ? { "Zotero-Server-ID": options.expectedServerId } : {}),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: options.body }),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) throw new Error("ZOTERO_REDIRECT_DENIED");
    const identity = verifyResponseIdentity(response, options.expectedServerId);
    const allowedEmpty = options.allowNotFound && response.status === 404
      || options.allowUnindexedFulltext && (response.status === 400 || response.status === 404);
    if (!response.ok && !allowedEmpty) throw statusError(response);
    const bytes = await readBounded(response, options.maximumBytes ?? MAX_JSON_BYTES);
    return { response, bytes, identity };
  } catch (error) {
    throw stableError(error);
  }
}

export async function probeZoteroLocal(
  fetchImplementation: FetchImplementation = fetch,
): Promise<ZoteroServiceIdentity> {
  const { identity } = await performRequest({ fetchImplementation, pathname: "/api/", maximumBytes: 64 * 1024 });
  return identity;
}

function arrayValue(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("INVALID_ZOTERO_RESPONSE");
  return value;
}

function stringField(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  return typeof value === "string" ? value : "";
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return "\"";
    if (lower === "apos") return "'";
    if (lower === "nbsp") return " ";
    const codePoint = Number.parseInt(lower.startsWith("#x") ? lower.slice(2) : lower.slice(1), lower.startsWith("#x") ? 16 : 10);
    return Number.isSafeInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint) : match;
  });
}

function plainText(value: string): string {
  const decoded = decodeEntities(value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " "));
  return Array.from(decoded, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint === 127 || (codePoint < 32 && ![9, 10, 13].includes(codePoint)) ? "" : character;
  }).join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([.,;:!?])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function markdownText(value: string): string {
  const specialCharacters = new Set("\\`*_{}[]()<>#+.!|~-");
  return Array.from(plainText(value), (character) =>
    specialCharacters.has(character) ? `\\${character}` : character).join("");
}

function listStrings(value: unknown, field: string, maximum: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maximum || value.some((entry) => {
    const record = objectRecord(entry);
    return typeof record[field] !== "string";
  })) throw new Error("INVALID_ZOTERO_RESPONSE");
  return value.map((entry) => String((entry as Record<string, unknown>)[field]));
}

function creators(data: Record<string, unknown>): string[] {
  const value = data.creators;
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error("INVALID_ZOTERO_RESPONSE");
  return value.map((creator) => {
    const record = objectRecord(creator);
    const name = typeof record.name === "string"
      ? record.name : [record.firstName, record.lastName].filter((part) => typeof part === "string").join(" ");
    if (!name || typeof record.creatorType !== "string") throw new Error("INVALID_ZOTERO_RESPONSE");
    return `${record.creatorType}: ${name}`;
  });
}

function collectionKeys(data: Record<string, unknown>): string[] {
  if (!Array.isArray(data.collections) || data.collections.length > MAX_COLLECTIONS
      || data.collections.some((value) => typeof value !== "string" || !KEY_PATTERN.test(value))) {
    throw new Error("INVALID_ZOTERO_RESPONSE");
  }
  return [...new Set(data.collections as string[])].sort();
}

function renderItem(parent: ZoteroObject, children: ZoteroObject[], fulltext: Map<string, string>): string {
  const data = parent.data;
  const title = stringField(data, "title") || `Untitled Zotero ${stringField(data, "itemType")}`;
  const lines = [
    `# ${markdownText(title)}`,
    "",
    `- Zotero item: \`${parent.key}\``,
    `- Item type: ${markdownText(stringField(data, "itemType"))}`,
  ];
  const scalarFields: Array<[string, string]> = [
    ["Date", "date"], ["Publication", "publicationTitle"], ["Publisher", "publisher"],
    ["URL", "url"], ["DOI", "DOI"], ["Accessed", "accessDate"], ["Language", "language"],
  ];
  const authorValues = creators(data);
  if (authorValues.length) lines.push(`- Creators: ${authorValues.map(markdownText).join("; ")}`);
  for (const [label, field] of scalarFields) {
    const value = stringField(data, field);
    if (value) lines.push(`- ${label}: ${markdownText(value)}`);
  }
  const tags = listStrings(data.tags, "tag", 200);
  if (tags.length) lines.push(`- Tags: ${tags.map(markdownText).join(", ")}`);
  if (parent.citation) lines.push("", "## Citation", "", markdownText(parent.citation));
  const abstract = stringField(data, "abstractNote");
  if (abstract) lines.push("", "## Abstract", "", markdownText(abstract));
  const extra = stringField(data, "extra");
  if (extra) lines.push("", "## Extra", "", markdownText(extra));
  const parentNote = stringField(data, "note");
  if (data.itemType === "note" && parentNote) {
    lines.push("", "## Note", "", markdownText(parentNote));
  }

  const notes = children.filter((child) => child.data.itemType === "note");
  if (notes.length) {
    lines.push("", "## Notes");
    for (const note of notes) {
      lines.push("", `### Note \`${note.key}\``, "", markdownText(stringField(note.data, "note")));
    }
  }
  const attachments = children.filter((child) => child.data.itemType === "attachment");
  if (attachments.length) {
    lines.push("", "## Attachments");
    for (const attachment of attachments) {
      lines.push("", `### ${markdownText(stringField(attachment.data, "title") || `Attachment ${attachment.key}`)}`,
        "", `- Zotero attachment: \`${attachment.key}\``);
      for (const [label, field] of [["Content type", "contentType"], ["Filename", "filename"], ["Link mode", "linkMode"]] as const) {
        const value = stringField(attachment.data, field);
        if (value) lines.push(`- ${label}: ${markdownText(value)}`);
      }
      const indexed = fulltext.get(attachment.key);
      if (indexed) lines.push("", "#### Indexed text", "", markdownText(indexed));
    }
  }
  const rendered = `${lines.join("\n").trim()}\n`;
  if (Buffer.byteLength(rendered, "utf8") > MAX_RENDERED_ITEM_BYTES) throw new Error("ZOTERO_RENDERED_ITEM_TOO_LARGE");
  return rendered;
}

function jsonBody(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > MAX_JSON_BYTES) {
    throw new Error("INVALID_ZOTERO_WRITE_BODY");
  }
  return serialized;
}

function writeResultKey(value: unknown): string {
  const response = objectRecord(value);
  const successful = objectRecord(response.successful);
  const failed = objectRecord(response.failed);
  if (Object.keys(successful).length !== 1 || !Object.hasOwn(successful, "0")
      || Object.keys(failed).length !== 0) throw new Error("ZOTERO_WRITE_FAILED");
  const saved = successful["0"];
  const key = typeof saved === "string" ? saved : String(objectRecord(saved).key ?? "");
  if (!KEY_PATTERN.test(key)) throw new Error("INVALID_ZOTERO_RESPONSE");
  return key;
}

function managedNoteHtml(investigationSlug: string, stableId: string, markdown: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(investigationSlug)
      || Buffer.byteLength(markdown, "utf8") > MAX_RENDERED_ITEM_BYTES) {
    throw new Error("INVALID_MANAGED_ZOTERO_NOTE");
  }
  const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return `<p><strong>Poli-Track managed note</strong></p>`
    + `<p>Poli-Track ID: ${escape(stableId)}</p>`
    + `<p>Investigation: ${escape(investigationSlug)}</p><pre>${escape(markdown)}</pre>`;
}

export class ZoteroLocalClient {
  readonly identity: ZoteroServiceIdentity;
  readonly fetchImplementation: FetchImplementation;

  constructor(identity: ZoteroServiceIdentity, fetchImplementation: FetchImplementation = fetch) {
    if (!SERVER_ID_PATTERN.test(identity.server_id) || identity.api_version !== 3
        || !Number.isSafeInteger(identity.schema_version) || identity.schema_version < 0) {
      throw new Error("INVALID_ZOTERO_SERVICE");
    }
    this.identity = { ...identity };
    this.fetchImplementation = fetchImplementation;
  }

  private async json(
    pathname: string,
    options: {
      query?: Record<string, string | number>;
      maximumBytes?: number;
      allowNotFound?: boolean;
      allowUnindexedFulltext?: boolean;
    } = {},
  ): Promise<ZoteroResponse<unknown>> {
    const result = await performRequest({
      fetchImplementation: this.fetchImplementation,
      pathname,
      expectedServerId: this.identity.server_id,
      ...options,
    });
    if (result.identity.schema_version !== this.identity.schema_version) {
      throw new Error("ZOTERO_SCHEMA_CHANGED");
    }
    if (result.response.ok
        && !/^application\/json(?:\s*;|$)/i.test(result.response.headers.get("Content-Type") ?? "")) {
      throw new Error("INVALID_ZOTERO_RESPONSE_TYPE");
    }
    const libraryHeader = result.response.headers.get("Last-Modified-Version");
    const totalHeader = result.response.headers.get("Total-Results");
    return {
      value: result.response.ok ? parseJson(result.bytes) : undefined,
      ...(libraryHeader === null ? {} : {
        libraryVersion: parseVersion(libraryHeader, "INVALID_ZOTERO_LIBRARY_VERSION"),
      }),
      ...(totalHeader === null ? {} : {
        totalResults: parseVersion(totalHeader, "INVALID_ZOTERO_TOTAL_RESULTS"),
      }),
    };
  }

  private async authorizeWrite(): Promise<string> {
    const result = await performRequest({
      fetchImplementation: this.fetchImplementation,
      pathname: "/api/local/authorize",
      expectedServerId: this.identity.server_id,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: jsonBody({ appName: "Poli-Track Newsroom Companion" }),
      maximumBytes: 64 * 1024,
      timeoutMs: 120_000,
    });
    if (result.identity.schema_version !== this.identity.schema_version
        || !/^application\/json(?:\s*;|$)/i.test(result.response.headers.get("Content-Type") ?? "")) {
      throw new Error("INVALID_ZOTERO_RESPONSE");
    }
    const value = objectRecord(parseJson(result.bytes));
    if (typeof value.key !== "string" || !/^[A-Za-z0-9]{32}$/.test(value.key)
        || typeof value.remember !== "boolean") throw new Error("INVALID_ZOTERO_WRITE_AUTHORIZATION");
    return value.key;
  }

  private async writeJson(options: {
    pathname: string;
    method: "POST" | "PATCH";
    body: unknown;
    unmodifiedVersion: number;
    expectJson: boolean;
  }): Promise<ZoteroWriteResult> {
    validBound(options.unmodifiedVersion, 0, Number.MAX_SAFE_INTEGER, "INVALID_LIBRARY_VERSION");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const key = await this.authorizeWrite();
      try {
        const result = await performRequest({
          fetchImplementation: this.fetchImplementation,
          pathname: options.pathname,
          expectedServerId: this.identity.server_id,
          method: options.method,
          headers: {
            "Content-Type": "application/json",
            "Zotero-API-Key": key,
            "If-Unmodified-Since-Version": String(options.unmodifiedVersion),
          },
          body: jsonBody(options.body),
          maximumBytes: MAX_JSON_BYTES,
        });
        if (result.identity.schema_version !== this.identity.schema_version) {
          throw new Error("ZOTERO_SCHEMA_CHANGED");
        }
        const libraryVersion = parseVersion(
          result.response.headers.get("Last-Modified-Version"),
          "INVALID_ZOTERO_LIBRARY_VERSION",
        );
        if (options.expectJson) {
          if (!/^application\/json(?:\s*;|$)/i.test(result.response.headers.get("Content-Type") ?? "")) {
            throw new Error("INVALID_ZOTERO_RESPONSE_TYPE");
          }
          return { value: parseJson(result.bytes), libraryVersion };
        }
        if (result.bytes.byteLength !== 0 || result.response.status !== 204) {
          throw new Error("INVALID_ZOTERO_RESPONSE");
        }
        return { libraryVersion };
      } catch (error) {
        if (!(error instanceof Error && error.message === "ZOTERO_WRITE_AUTH_REQUIRED") || attempt > 0) {
          throw error;
        }
      }
    }
    throw new Error("ZOTERO_WRITE_AUTH_REQUIRED");
  }

  private async ensureManagedCollection(): Promise<{ key: string; libraryVersion: number }> {
    const key = itemId(managedZoteroItemId("00000000-0000-4000-8000-000000000001"));
    const existing = await this.json(`/api/users/0/collections/${key}`, { allowNotFound: true });
    if (existing.value !== undefined) {
      const object = objectRecord(existing.value);
      const data = objectRecord(object.data);
      if (object.key !== key || data.key !== key || data.name !== "Poli-Track"
          || data.parentCollection !== false || !Number.isSafeInteger(object.version)) {
        throw new Error("ZOTERO_MANAGED_COLLECTION_COLLISION");
      }
      if (existing.libraryVersion === undefined) throw new Error("INVALID_ZOTERO_LIBRARY_VERSION");
      return { key, libraryVersion: existing.libraryVersion };
    }
    const listing = await this.json("/api/users/0/collections", { query: { limit: 1, start: 0 } });
    if (listing.libraryVersion === undefined) throw new Error("INVALID_ZOTERO_LIBRARY_VERSION");
    const created = await this.writeJson({
      pathname: "/api/users/0/collections",
      method: "POST",
      body: [{ key, name: "Poli-Track", parentCollection: false }],
      unmodifiedVersion: listing.libraryVersion,
      expectJson: true,
    });
    if (writeResultKey(created.value) !== key) throw new Error("ZOTERO_MANAGED_COLLECTION_COLLISION");
    return { key, libraryVersion: created.libraryVersion };
  }

  async listCollections(maximumResults = MAX_COLLECTION_RESULTS): Promise<ZoteroCollection[]> {
    validBound(maximumResults, 1, MAX_COLLECTION_RESULTS, "INVALID_ZOTERO_COLLECTION_BOUND");
    const response = await this.json("/api/users/0/collections", {
      query: { limit: maximumResults, start: 0 },
    });
    const values = arrayValue(response.value);
    if (values.length > maximumResults || response.totalResults !== undefined
        && response.totalResults > maximumResults) throw new Error("ZOTERO_COLLECTION_LIMIT_EXCEEDED");
    return values.map((value): ZoteroCollection => {
      const object = objectRecord(value);
      const data = objectRecord(object.data);
      if (typeof object.key !== "string" || !KEY_PATTERN.test(object.key)
          || !Number.isSafeInteger(object.version) || Number(object.version) < 0
          || data.key !== object.key || data.version !== object.version
          || typeof data.name !== "string" || data.name.length > 500
          || !(data.parentCollection === false || typeof data.parentCollection === "string"
            && KEY_PATTERN.test(data.parentCollection))) {
        throw new Error("INVALID_ZOTERO_RESPONSE");
      }
      return {
        remote_id: `collection:${object.key}`,
        name: plainText(data.name),
        version: Number(object.version),
        ...(data.parentCollection === false ? {} : { parent_remote_id: `collection:${data.parentCollection}` }),
      };
    }).sort((left, right) => left.name.localeCompare(right.name, "en") || left.remote_id.localeCompare(right.remote_id));
  }

  private async hydrate(parentValue: unknown, selectedCollections: Set<string>): Promise<ZoteroHydratedItem> {
    const parent = zoteroObject(parentValue);
    const parentCollections = collectionKeys(parent.data);
    const visibleCollections = parentCollections.filter((key) => selectedCollections.has(key));
    if (visibleCollections.length === 0) throw new Error("ZOTERO_ITEM_OUTSIDE_SELECTION");
    const childrenResponse = await this.json(`/api/users/0/items/${parent.key}/children`, {
      query: { include: "data", limit: 100, start: 0 },
    });
    const childValues = arrayValue(childrenResponse.value);
    if (childValues.length > 100) throw new Error("ZOTERO_CHILD_LIMIT_EXCEEDED");
    const children = childValues.map(zoteroObject).sort((left, right) => left.key.localeCompare(right.key));
    const fulltext = new Map<string, string>();
    for (const child of children) {
      if (child.data.itemType !== "attachment") continue;
      const result = await this.json(`/api/users/0/items/${child.key}/fulltext`, {
        maximumBytes: MAX_FULLTEXT_BYTES,
        allowUnindexedFulltext: true,
      });
      if (result.value === undefined) continue;
      const value = objectRecord(result.value);
      if (typeof value.content !== "string") throw new Error("INVALID_ZOTERO_RESPONSE");
      fulltext.set(child.key, value.content);
    }
    const content = renderItem(parent, children, fulltext);
    const digest = createHash("sha256").update(content, "utf8").digest("hex");
    const title = plainText(stringField(parent.data, "title") || `Untitled Zotero ${stringField(parent.data, "itemType")}`);
    return {
      object: {
        remote_id: `item:${parent.key}`,
        remote_revision: `zotero-local-v3:${parent.version}:${digest}`,
        byte_size: Buffer.byteLength(content, "utf8"),
        media_type: "text/markdown",
        ...(stringField(parent.data, "dateModified") ? { modified_at: stringField(parent.data, "dateModified") } : {}),
        detail: {
          collection_ids: visibleCollections.map((key) => `collection:${key}`),
          item_type: stringField(parent.data, "itemType"),
          title,
          child_count: children.length,
        },
      },
      content_markdown: content,
      title,
    };
  }

  async browseSelectedCollections(
    selectedRemoteIds: string[],
    maximumItems = MAX_ITEM_RESULTS,
    maximumTotalBytes = MAX_SYNC_TOTAL_BYTES,
  ): Promise<ConnectorObject[]> {
    validBound(maximumItems, 1, MAX_ITEM_RESULTS, "INVALID_ZOTERO_ITEM_BOUND");
    validBound(maximumTotalBytes, 1, MAX_SYNC_TOTAL_BYTES, "INVALID_ZOTERO_BYTE_BOUND");
    if (selectedRemoteIds.length < 1 || selectedRemoteIds.length > MAX_COLLECTIONS
        || new Set(selectedRemoteIds).size !== selectedRemoteIds.length) {
      throw new Error("INVALID_ZOTERO_COLLECTION_SELECTION");
    }
    const selectedKeys = new Set(selectedRemoteIds.map(collectionId));
    const parents = new Map<string, unknown>();
    for (const key of [...selectedKeys].sort()) {
      const response = await this.json(`/api/users/0/collections/${key}/items/top`, {
        query: { include: "data,citation", limit: maximumItems, start: 0 },
      });
      const items = arrayValue(response.value);
      if (items.length > maximumItems || response.totalResults !== undefined
          && response.totalResults > maximumItems) throw new Error("ZOTERO_ITEM_LIMIT_EXCEEDED");
      for (const value of items) {
        const item = zoteroObject(value);
        parents.set(item.key, value);
        if (parents.size > maximumItems) throw new Error("ZOTERO_ITEM_LIMIT_EXCEEDED");
      }
    }
    const objects: ConnectorObject[] = [];
    let totalBytes = 0;
    for (const key of [...parents.keys()].sort()) {
      const hydrated = await this.hydrate(parents.get(key), selectedKeys);
      totalBytes += hydrated.object.byte_size;
      if (totalBytes > maximumTotalBytes) throw new Error("ZOTERO_BYTE_LIMIT_EXCEEDED");
      objects.push(hydrated.object);
    }
    return objects;
  }

  async readSelectedItem(remoteId: string, selectedRemoteIds: string[]): Promise<ZoteroHydratedItem> {
    if (selectedRemoteIds.length < 1 || selectedRemoteIds.length > MAX_COLLECTIONS) {
      throw new Error("INVALID_ZOTERO_COLLECTION_SELECTION");
    }
    const selectedKeys = new Set(selectedRemoteIds.map(collectionId));
    const key = itemId(remoteId);
    const response = await this.json(`/api/users/0/items/${key}`, {
      query: { include: "data,citation" },
    });
    return this.hydrate(response.value, selectedKeys);
  }

  async writeManagedNote(options: {
    investigationSlug: string;
    stableId: string;
    markdown: string;
    remoteId: string;
    expectedRevision?: string;
  }): Promise<ZoteroHydratedItem> {
    const expectedRemoteId = managedZoteroItemId(options.stableId);
    if (options.remoteId !== expectedRemoteId
        || options.expectedRevision !== undefined
          && !/^zotero-local-v3:(0|[1-9][0-9]*):[0-9a-f]{64}$/.test(options.expectedRevision)) {
      throw new Error("INVALID_MANAGED_ZOTERO_NOTE");
    }
    const itemKey = itemId(expectedRemoteId);
    const managed = await this.ensureManagedCollection();
    const existingResponse = await this.json(`/api/users/0/items/${itemKey}`, {
      query: { include: "data,citation" }, allowNotFound: true,
    });
    const html = managedNoteHtml(options.investigationSlug, options.stableId, options.markdown);
    if (existingResponse.value === undefined) {
      if (options.expectedRevision) throw new Error("ZOTERO_VERSION_CONFLICT");
      const created = await this.writeJson({
        pathname: "/api/users/0/items",
        method: "POST",
        body: [{
          key: itemKey, itemType: "note", note: html,
          collections: [managed.key], tags: [{ tag: "poli-track-managed" }], relations: {},
        }],
        unmodifiedVersion: managed.libraryVersion,
        expectJson: true,
      });
      if (writeResultKey(created.value) !== itemKey) throw new Error("ZOTERO_MANAGED_ITEM_COLLISION");
    } else {
      const existing = zoteroObject(existingResponse.value);
      if (existing.data.itemType !== "note"
          || !plainText(stringField(existing.data, "note")).includes(`Poli-Track ID: ${options.stableId}`)) {
        throw new Error("ZOTERO_MANAGED_ITEM_COLLISION");
      }
      const current = await this.hydrate(existingResponse.value, new Set([managed.key]));
      if (!options.expectedRevision) {
        if (stringField(existing.data, "note") === html
            && collectionKeys(existing.data).includes(managed.key)) return current;
        throw new Error("ZOTERO_VERSION_CONFLICT");
      }
      if (current.object.remote_revision !== options.expectedRevision) {
        throw new Error("ZOTERO_VERSION_CONFLICT");
      }
      const tags = listStrings(existing.data.tags, "tag", 200);
      const collections = collectionKeys(existing.data);
      await this.writeJson({
        pathname: `/api/users/0/items/${itemKey}`,
        method: "PATCH",
        body: {
          note: html,
          collections: [...new Set([...collections, managed.key])].sort(),
          tags: [...new Set([...tags, "poli-track-managed"])].sort().map((tag) => ({ tag })),
        },
        unmodifiedVersion: existing.version,
        expectJson: false,
      });
    }
    const updated = await this.json(`/api/users/0/items/${itemKey}`, {
      query: { include: "data,citation" },
    });
    return this.hydrate(updated.value, new Set([managed.key]));
  }
}
