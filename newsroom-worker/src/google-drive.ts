import { randomBytes } from "node:crypto";
import { boundedSignal, readBoundedJson, readBoundedUtf8 } from "./bounded-response.js";
import { WorkerFailure } from "./errors.js";

type Fetch = typeof fetch;
const FILE_FIELDS = "id,name,mimeType,version,modifiedTime,size,webViewLink,trashed,capabilities(canDownload),appProperties,parents";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const GOOGLE_DOC = "application/vnd.google-apps.document";
const GOOGLE_SHEET = "application/vnd.google-apps.spreadsheet";
const GOOGLE_SLIDES = "application/vnd.google-apps.presentation";
const FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function providerRetryDelaySeconds(headers: Headers): number {
  const value = headers.get("retry-after")?.trim();
  if (!value) return 30;
  if (/^[0-9]{1,10}$/.test(value)) return Math.min(3_600, Math.max(1, Number(value)));
  const at = Date.parse(value);
  if (Number.isNaN(at)) return 30;
  return Math.min(3_600, Math.max(1, Math.ceil((at - Date.now()) / 1_000)));
}

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  version: string;
  modifiedTime: string;
  sizeBytes: number | null;
  webViewLink: string | null;
  trashed: boolean;
  canDownload: boolean;
  appProperties: Record<string, string>;
  parents: string[];
};

export type DriveWatchRegistration = {
  channelId: string;
  resourceId: string;
  expiresAt: string;
};

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid response.");
  }
  return value as Record<string, unknown>;
}

function parseStringMap(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const item = object(value);
  if (Object.keys(item).length > 32 || Object.entries(item).some(([key, entry]) =>
    key.length < 1 || key.length > 124 || typeof entry !== "string" || entry.length > 124)) {
    throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned invalid app properties.");
  }
  return item as Record<string, string>;
}

function parseFile(value: unknown, expectedId?: string): DriveFile {
  const item = object(value);
  const capabilities = item.capabilities === undefined ? {} : object(item.capabilities);
  if (typeof item.id !== "string" || !FILE_ID.test(item.id) || (expectedId && item.id !== expectedId)
      || typeof item.name !== "string" || item.name.length < 1 || item.name.length > 768 || /[\0\r\n]/.test(item.name)
      || typeof item.mimeType !== "string" || item.mimeType.length < 3 || item.mimeType.length > 255
      || typeof item.version !== "string" || !/^[1-9][0-9]{0,19}$/.test(item.version)
      || typeof item.modifiedTime !== "string" || Number.isNaN(Date.parse(item.modifiedTime))
      || typeof item.trashed !== "boolean") {
    throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid file record.");
  }
  let sizeBytes: number | null = null;
  if (item.size !== undefined) {
    if (typeof item.size !== "string" || !/^(0|[1-9][0-9]{0,12})$/.test(item.size)
        || Number(item.size) > 1_073_741_824) {
      throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid file size.");
    }
    sizeBytes = Number(item.size);
  }
  let webViewLink: string | null = null;
  if (item.webViewLink !== undefined) {
    if (typeof item.webViewLink !== "string" || item.webViewLink.length > 2048) {
      throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid view link.");
    }
    let view: URL;
    try {
      view = new URL(item.webViewLink);
    } catch (error) {
      throw new WorkerFailure(
        "DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid view link.", { cause: error },
      );
    }
    if (view.protocol !== "https:" || view.username || view.password
        || !(view.hostname === "google.com" || view.hostname.endsWith(".google.com"))) {
      throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid view link.");
    }
    webViewLink = view.toString();
  }
  const parents = item.parents === undefined ? [] : item.parents;
  if (!Array.isArray(parents) || parents.length > 8
      || parents.some((parent) => typeof parent !== "string" || !FILE_ID.test(parent))) {
    throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned invalid parent identifiers.");
  }
  return {
    id: item.id, name: item.name, mimeType: item.mimeType, version: item.version,
    modifiedTime: new Date(item.modifiedTime).toISOString(), sizeBytes, webViewLink,
    trashed: item.trashed,
    canDownload: capabilities.canDownload === true,
    appProperties: parseStringMap(item.appProperties), parents: parents as string[],
  };
}

function qLiteral(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function managedFileName(title: string | null, localObjectId: string): string {
  const stem = (title ?? "").replace(/[\\/\0\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
  return `${stem || localObjectId}.md`;
}

export class GoogleDriveClient {
  readonly #accessToken: string;
  readonly #apiBase: URL;
  readonly #uploadBase: URL;
  readonly #fetcher: Fetch;

  constructor(options: { accessToken: string; apiBase?: URL; uploadBase?: URL; fetcher?: Fetch }) {
    if (options.accessToken.length < 8 || options.accessToken.length > 16_384 || /[\s\0]/.test(options.accessToken)) {
      throw new Error("INVALID_GOOGLE_DRIVE_ACCESS_TOKEN");
    }
    this.#accessToken = options.accessToken;
    this.#apiBase = options.apiBase ?? new URL("https://www.googleapis.com");
    this.#uploadBase = options.uploadBase ?? this.#apiBase;
    this.#fetcher = options.fetcher ?? fetch;
  }

  async #request(
    url: URL,
    init: RequestInit,
    signal: AbortSignal,
    acceptedStatuses: readonly number[] = [],
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${this.#accessToken}`);
    if (!headers.has("accept")) headers.set("accept", "application/json");
    let response: Response;
    try {
      response = await this.#fetcher(url, {
        ...init, headers, redirect: "error", signal: boundedSignal(signal, 15_000),
      });
    } catch (error) {
      throw new WorkerFailure("DRIVE_API_UNAVAILABLE", "Google Drive was unavailable.", {
        retryable: true, retryDelaySeconds: 30, cause: error,
      });
    }
    if (!response.ok && !acceptedStatuses.includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      const retryable = response.status === 429 || response.status >= 500;
      const code = retryable ? "DRIVE_API_UNAVAILABLE"
        : response.status === 404 ? "DRIVE_FILE_NOT_FOUND" : "DRIVE_ACCESS_DENIED";
      throw new WorkerFailure(code, retryable
        ? "Google Drive was unavailable."
        : response.status === 404 ? "The selected Drive file was not found." : "Google Drive refused the operation.", {
        retryable, retryDelaySeconds: retryable ? providerRetryDelaySeconds(response.headers) : 30,
      });
    }
    return response;
  }

  async watchFile(options: {
    fileId: string;
    channelId: string;
    channelToken: string;
    notificationUrl: URL;
    expiresAt: Date;
  }, signal: AbortSignal): Promise<DriveWatchRegistration> {
    if (!FILE_ID.test(options.fileId) || !UUID.test(options.channelId)
        || !/^[0-9a-f]{64}$/.test(options.channelToken)
        || options.notificationUrl.protocol !== "https:"
        || options.notificationUrl.username || options.notificationUrl.password
        || options.notificationUrl.search || options.notificationUrl.hash
        || options.notificationUrl.pathname === "/"
        || !Number.isFinite(options.expiresAt.getTime())) {
      throw new WorkerFailure("DRIVE_WATCH_REQUEST_INVALID", "The Drive watch request was invalid.");
    }
    const requestedExpiration = options.expiresAt.getTime();
    if (requestedExpiration <= Date.now() + 5 * 60_000
        || requestedExpiration > Date.now() + 24 * 60 * 60_000) {
      throw new WorkerFailure("DRIVE_WATCH_REQUEST_INVALID", "The Drive watch expiration was invalid.");
    }
    const url = new URL(`/drive/v3/files/${encodeURIComponent(options.fileId)}/watch`, this.#apiBase);
    url.searchParams.set("supportsAllDrives", "true");
    const response = await this.#request(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: options.channelId, type: "web_hook", address: options.notificationUrl.toString(),
        token: options.channelToken, expiration: String(requestedExpiration),
      }),
    }, signal);
    const data = await readBoundedJson(
      response, 128 * 1024, "DRIVE_WATCH_RESPONSE_INVALID", "Google Drive returned an invalid watch response.",
    );
    const expiration = data.expiration;
    const expirationString = typeof expiration === "number" && Number.isSafeInteger(expiration)
      ? String(expiration) : expiration;
    if (data.kind !== "api#channel" || data.id !== options.channelId
        || typeof data.resourceId !== "string" || data.resourceId.length < 1 || data.resourceId.length > 1024
        || /[\0\r\n]/.test(data.resourceId)
        || typeof expirationString !== "string" || !/^[1-9][0-9]{12}$/.test(expirationString)
        || (data.token !== undefined && data.token !== options.channelToken)) {
      throw new WorkerFailure("DRIVE_WATCH_RESPONSE_INVALID", "Google Drive returned an invalid watch response.");
    }
    const returnedExpiration = Number(expirationString);
    if (!Number.isSafeInteger(returnedExpiration) || returnedExpiration <= Date.now() + 5 * 60_000
        || returnedExpiration > requestedExpiration + 60_000) {
      throw new WorkerFailure("DRIVE_WATCH_RESPONSE_INVALID", "Google Drive returned an invalid watch expiration.");
    }
    return {
      channelId: options.channelId, resourceId: data.resourceId,
      expiresAt: new Date(returnedExpiration).toISOString(),
    };
  }

  async stopChannel(channelId: string, resourceId: string, signal: AbortSignal): Promise<void> {
    if (!UUID.test(channelId) || resourceId.length < 1 || resourceId.length > 1024
        || /[\0\r\n]/.test(resourceId)) {
      throw new WorkerFailure("DRIVE_WATCH_REQUEST_INVALID", "The Drive stop request was invalid.");
    }
    const url = new URL("/drive/v3/channels/stop", this.#apiBase);
    const response = await this.#request(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: channelId, resourceId }),
    }, signal, [404, 410]);
    await response.body?.cancel().catch(() => undefined);
  }

  async metadata(fileId: string, signal: AbortSignal): Promise<DriveFile> {
    if (!FILE_ID.test(fileId)) throw new WorkerFailure("DRIVE_FILE_ID_INVALID", "The Drive file identifier was invalid.");
    const url = new URL(`/drive/v3/files/${encodeURIComponent(fileId)}`, this.#apiBase);
    url.searchParams.set("fields", FILE_FIELDS);
    url.searchParams.set("supportsAllDrives", "true");
    const response = await this.#request(url, { method: "GET" }, signal);
    return parseFile(await readBoundedJson(
      response, 128 * 1024, "DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid response.",
    ), fileId);
  }

  async browseSelected(fileIds: readonly string[], signal: AbortSignal): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    for (const fileId of fileIds) {
      const file = await this.metadata(fileId, signal);
      files.push(file);
    }
    return files;
  }

  async downloadNote(file: DriveFile, signal: AbortSignal): Promise<string> {
    let url: URL;
    if ([GOOGLE_DOC, GOOGLE_SHEET, GOOGLE_SLIDES].includes(file.mimeType)) {
      const exportMime = file.mimeType === GOOGLE_DOC ? "text/markdown"
        : file.mimeType === GOOGLE_SHEET ? "text/csv" : "text/plain";
      url = new URL(`/drive/v3/files/${encodeURIComponent(file.id)}/export`, this.#apiBase);
      url.searchParams.set("mimeType", exportMime);
    } else {
      if (!["text/markdown", "text/plain", "text/csv", "application/json"].includes(file.mimeType)) {
        throw new WorkerFailure("DRIVE_FILE_TYPE_UNSUPPORTED", "This Drive file type cannot be imported as a note.");
      }
      url = new URL(`/drive/v3/files/${encodeURIComponent(file.id)}`, this.#apiBase);
      url.searchParams.set("alt", "media");
      url.searchParams.set("supportsAllDrives", "true");
    }
    const response = await this.#request(url, { method: "GET", headers: { accept: "text/plain" } }, signal);
    return readBoundedUtf8(
      response, 900_000, "DRIVE_CONTENT_INVALID", "The selected Drive note was oversized or invalid UTF-8.",
    );
  }

  async ensureManagedFolder(investigationId: string, investigationSlug: string, signal: AbortSignal): Promise<string> {
    const root = await this.#findOrCreateFolder({
      name: "Poli-Track", appKey: "poliTrackManagedRoot", appValue: "v1", parentId: null,
    }, signal);
    return this.#findOrCreateFolder({
      name: investigationSlug, appKey: "poliTrackInvestigation", appValue: investigationId, parentId: root,
    }, signal);
  }

  async #findOrCreateFolder(options: {
    name: string; appKey: string; appValue: string; parentId: string | null;
  }, signal: AbortSignal): Promise<string> {
    const conditions = [
      `mimeType = ${qLiteral(FOLDER_MIME)}`, `name = ${qLiteral(options.name)}`, "trashed = false",
      `appProperties has { key=${qLiteral(options.appKey)} and value=${qLiteral(options.appValue)} }`,
    ];
    if (options.parentId) conditions.push(`${qLiteral(options.parentId)} in parents`);
    const list = new URL("/drive/v3/files", this.#apiBase);
    list.searchParams.set("q", conditions.join(" and "));
    list.searchParams.set("fields", `files(${FILE_FIELDS})`);
    list.searchParams.set("pageSize", "2");
    list.searchParams.set("spaces", "drive");
    list.searchParams.set("supportsAllDrives", "true");
    list.searchParams.set("includeItemsFromAllDrives", "true");
    const response = await this.#request(list, { method: "GET" }, signal);
    const data = await readBoundedJson(
      response, 256 * 1024, "DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid folder search.",
    );
    if (!Array.isArray(data.files) || data.files.length > 1) {
      throw new WorkerFailure("DRIVE_MANAGED_FOLDER_AMBIGUOUS", "The managed Drive folder identity was ambiguous.");
    }
    if (data.files.length === 1) return parseFile(data.files[0]).id;

    const create = new URL("/drive/v3/files", this.#apiBase);
    create.searchParams.set("fields", FILE_FIELDS);
    create.searchParams.set("supportsAllDrives", "true");
    const created = await this.#request(create, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: options.name, mimeType: FOLDER_MIME,
        ...(options.parentId ? { parents: [options.parentId] } : {}),
        appProperties: { [options.appKey]: options.appValue },
      }),
    }, signal);
    const folder = parseFile(await readBoundedJson(
      created, 128 * 1024, "DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid created folder.",
    ));
    if (folder.mimeType !== FOLDER_MIME || folder.trashed) {
      throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid created folder.");
    }
    return folder.id;
  }

  async createManagedNote(options: {
    investigationId: string;
    folderId: string;
    localObjectId: string;
    title: string | null;
    content: string;
  }, signal: AbortSignal): Promise<DriveFile> {
    const existing = await this.#findManagedNote(
      options.investigationId, options.localObjectId, options.folderId, signal,
    );
    if (existing) {
      const recovered = await this.updateManagedNote({
        ...options, fileId: existing.id, expectedVersion: existing.version,
      }, signal);
      if (!recovered) {
        throw new WorkerFailure("DRIVE_MANAGED_FILE_CONFLICT", "The managed Drive note changed during retry recovery.", {
          retryable: true, retryDelaySeconds: 10,
        });
      }
      return recovered;
    }
    const created = await this.#uploadManagedNote(null, options, signal);
    const verified = await this.metadata(created.id, signal);
    if (!this.isManagedNote(verified, options.investigationId, options.localObjectId, options.folderId)
        || verified.version !== created.version || verified.trashed) {
      throw new WorkerFailure("DRIVE_POSTWRITE_VERIFICATION_FAILED", "The managed Drive note changed during verification.", {
        retryable: true, retryDelaySeconds: 10,
      });
    }
    return verified;
  }

  async #findManagedNote(
    investigationId: string,
    localObjectId: string,
    folderId: string,
    signal: AbortSignal,
  ): Promise<DriveFile | null> {
    const list = new URL("/drive/v3/files", this.#apiBase);
    list.searchParams.set("q", [
      `mimeType = ${qLiteral("text/markdown")}`,
      `${qLiteral(folderId)} in parents`,
      "trashed = false",
      `appProperties has { key='poliTrackManaged' and value='v1' }`,
      `appProperties has { key='poliTrackInvestigation' and value=${qLiteral(investigationId)} }`,
      `appProperties has { key='poliTrackLocalObject' and value=${qLiteral(localObjectId)} }`,
    ].join(" and "));
    list.searchParams.set("fields", `files(${FILE_FIELDS})`);
    list.searchParams.set("pageSize", "2");
    list.searchParams.set("spaces", "drive");
    const response = await this.#request(list, { method: "GET" }, signal);
    const data = await readBoundedJson(
      response, 256 * 1024, "DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid managed-note search.",
    );
    if (!Array.isArray(data.files) || data.files.length > 1) {
      throw new WorkerFailure("DRIVE_MANAGED_FILE_AMBIGUOUS", "The managed Drive note identity was ambiguous.");
    }
    if (data.files.length === 0) return null;
    const file = parseFile(data.files[0]);
    if (!this.isManagedNote(file, investigationId, localObjectId, folderId) || file.trashed) {
      throw new WorkerFailure("DRIVE_MANAGED_FILE_AMBIGUOUS", "The managed Drive note identity was invalid.");
    }
    return file;
  }

  async updateManagedNote(options: {
    investigationId: string;
    folderId: string;
    localObjectId: string;
    title: string | null;
    content: string;
    fileId: string;
    expectedVersion: string;
  }, signal: AbortSignal): Promise<DriveFile | null> {
    const current = await this.metadata(options.fileId, signal);
    if (!this.isManagedNote(current, options.investigationId, options.localObjectId, options.folderId)
        || current.version !== options.expectedVersion || current.trashed) return null;
    const updated = await this.#uploadManagedNote(options.fileId, options, signal);
    const verified = await this.metadata(updated.id, signal);
    if (!this.isManagedNote(verified, options.investigationId, options.localObjectId, options.folderId)
        || verified.version !== updated.version || verified.trashed) {
      throw new WorkerFailure("DRIVE_POSTWRITE_VERIFICATION_FAILED", "The managed Drive note changed during verification.", {
        retryable: true, retryDelaySeconds: 10,
      });
    }
    return verified;
  }

  isManagedNote(file: DriveFile, investigationId: string, localObjectId: string, folderId: string): boolean {
    return file.mimeType === "text/markdown" && file.parents.includes(folderId)
      && file.appProperties.poliTrackManaged === "v1"
      && file.appProperties.poliTrackInvestigation === investigationId
      && file.appProperties.poliTrackLocalObject === localObjectId;
  }

  async #uploadManagedNote(fileId: string | null, options: {
    investigationId: string;
    folderId: string;
    localObjectId: string;
    title: string | null;
    content: string;
  }, signal: AbortSignal): Promise<DriveFile> {
    if (Buffer.byteLength(options.content, "utf8") > 900_000) {
      throw new WorkerFailure("DRIVE_CONTENT_TOO_LARGE", "The managed note exceeded the Drive sync limit.");
    }
    const metadata = {
      name: managedFileName(options.title, options.localObjectId),
      mimeType: "text/markdown",
      ...(!fileId ? { parents: [options.folderId] } : {}),
      appProperties: {
        poliTrackManaged: "v1", poliTrackInvestigation: options.investigationId,
        poliTrackLocalObject: options.localObjectId,
      },
    };
    const boundary = `poli_track_${randomBytes(16).toString("hex")}`;
    const body = Buffer.from([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      JSON.stringify(metadata),
      `\r\n--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n`,
      options.content,
      `\r\n--${boundary}--\r\n`,
    ].join(""), "utf8");
    const url = new URL(fileId
      ? `/upload/drive/v3/files/${encodeURIComponent(fileId)}` : "/upload/drive/v3/files", this.#uploadBase);
    url.searchParams.set("uploadType", "multipart");
    url.searchParams.set("fields", FILE_FIELDS);
    url.searchParams.set("supportsAllDrives", "true");
    const response = await this.#request(url, {
      method: fileId ? "PATCH" : "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` }, body,
    }, signal);
    return parseFile(await readBoundedJson(
      response, 128 * 1024, "DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid upload response.",
    ), fileId ?? undefined);
  }
}

export function driveRevision(version: string): string {
  if (!/^[1-9][0-9]{0,19}$/.test(version)) {
    throw new WorkerFailure("DRIVE_API_RESPONSE_INVALID", "Google Drive returned an invalid file version.");
  }
  return `drive-v3:${version}`;
}
