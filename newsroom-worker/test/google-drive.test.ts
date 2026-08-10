import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, test } from "node:test";
import type {
  DriveContext,
  DriveWatchContext,
  DriveWorkerQueue,
  EvidenceContext,
  SafeFailure,
  SafeProgress,
  TextChunk,
  WorkerLease,
  WorkerResult,
} from "../src/contracts.js";
import { parseDriveContext, parseDriveWatchContext } from "../src/contracts.js";
import { loadConfig } from "../src/config.js";
import { createGoogleDriveHandler, type DriveApi } from "../src/google-drive-handler.js";
import { GoogleDriveCredentialSession } from "../src/google-drive-session.js";
import { type DriveFile, GoogleDriveClient } from "../src/google-drive.js";
import { WorkerFailure } from "../src/errors.js";
import { VaultKvStore } from "../src/vault-kv.js";

const connectorId = "86000000-0000-4000-8000-000000000001";
const investigationId = "85000000-0000-4000-8000-000000000001";
const jobId = "87000000-0000-4000-8000-000000000001";
const noteId = "88000000-0000-4000-8000-000000000001";
const notificationUrl = new URL("https://data.example.test/functions/v1/google-drive-notifications");

function lease(jobType: WorkerLease["job_type"] = "connector_sync"): WorkerLease {
  return {
    job_id: jobId, investigation_id: investigationId, job_type: jobType,
    input: {}, attempt: 1, max_attempts: 5, lease_token: "a".repeat(64),
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

function context(overrides: Partial<DriveContext> = {}): DriveContext {
  return {
    job_id: jobId, investigation_id: investigationId, investigation_slug: "drive-case",
    job_type: "connector_sync", connector_id: connectorId, connector_version: 2,
    secret_reference: `vault://secret/poli-track/google-drive/${connectorId}/tokens/1`,
    selected_remote_ids: ["fileAlpha", "fileBeta"], query: null,
    direction: "pull", plan_id: "89000000-0000-4000-8000-000000000001",
    plan_hash: "b".repeat(64), items: [], ...overrides,
  };
}

function watchContext(overrides: Partial<DriveWatchContext> = {}): DriveWatchContext {
  return {
    job_id: jobId, investigation_id: investigationId, job_type: "connector_watch_renew",
    connector_id: connectorId, connector_version: 2,
    secret_reference: `vault://secret/poli-track/google-drive/${connectorId}/tokens/1`,
    selected_remote_ids: ["fileAlpha", "fileBeta"], enabled: true, interval_seconds: 300,
    existing_channels: [], ...overrides,
  };
}

function driveFile(overrides: Partial<DriveFile> = {}): DriveFile {
  return {
    id: "fileAlpha", name: "Official filing", mimeType: "application/vnd.google-apps.document",
    version: "7", modifiedTime: "2026-08-03T12:00:00.000Z", sizeBytes: null,
    webViewLink: "https://docs.google.com/document/d/fileAlpha/edit", trashed: false,
    canDownload: true, appProperties: {}, parents: [], ...overrides,
  };
}

class DriveQueue implements DriveWorkerQueue {
  readonly context: DriveContext;
  watch: DriveWatchContext = watchContext();
  rotations: Array<{ oldReference: string; newReference: string }> = [];
  constructor(value: DriveContext) { this.context = value; }
  async lease(): Promise<WorkerLease | null> { return null; }
  async start(): Promise<{ state: "running" }> { return { state: "running" }; }
  async heartbeat(): Promise<{ cancel_requested: boolean }> { return { cancel_requested: false }; }
  async complete(): Promise<{ state: "completed" }> { return { state: "completed" }; }
  async fail(_lease: WorkerLease, _failure: SafeFailure): Promise<{ state: string }> { return { state: "failed" }; }
  async evidenceContext(): Promise<EvidenceContext> { throw new Error("unused"); }
  async recordEvidenceCheck(): Promise<{ verification_state: "verified" }> { throw new Error("unused"); }
  async storeTextChunks(
    _lease: WorkerLease, _version: string, _chunks: TextChunk[],
  ): Promise<{ inserted: number; reused: number; chunk_count: number }> { throw new Error("unused"); }
  async driveContext(): Promise<DriveContext> { return this.context; }
  async driveWatchContext(): Promise<DriveWatchContext> { return this.watch; }
  async rotateDriveSecret(
    _lease: WorkerLease, _connectorId: string, oldReference: string, newReference: string,
  ): Promise<void> { this.rotations.push({ oldReference, newReference }); }
  async close(): Promise<void> {}
}

function fakeApi(overrides: Partial<DriveApi> = {}): DriveApi {
  return {
    async browseSelected(ids) { return ids.map((id) => driveFile({ id })); },
    async metadata(id) { return driveFile({ id }); },
    async downloadNote() { return "# Exact source\nRegistry row 42."; },
    async ensureManagedFolder() { return "managedFolder"; },
    async createManagedNote() {
      return driveFile({
        id: "managedNote", mimeType: "text/markdown", version: "11",
        appProperties: {
          poliTrackManaged: "v1", poliTrackInvestigation: investigationId, poliTrackLocalObject: noteId,
        }, parents: ["managedFolder"],
      });
    },
    async updateManagedNote() { return null; },
    async watchFile(options) {
      return {
        channelId: options.channelId, resourceId: `resource-${options.fileId}`,
        expiresAt: options.expiresAt.toISOString(),
      };
    },
    async stopChannel() {},
    isManagedNote(file, investigation, localObject, folder) {
      return file.mimeType === "text/markdown" && file.parents.includes(folder)
        && file.appProperties.poliTrackInvestigation === investigation
        && file.appProperties.poliTrackLocalObject === localObject;
    },
    ...overrides,
  };
}

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()))));
});

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<URL> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  return new URL(`http://127.0.0.1:${address.port}`);
}

test("Drive context parser rejects capability leaks and malformed selected identifiers", () => {
  const value = context();
  assert.deepEqual(parseDriveContext(value), value);
  assert.throws(() => parseDriveContext({ ...value, access_token: "must-not-cross-database" }),
    /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseDriveContext({ ...value, selected_remote_ids: ["../outside"] }),
    /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseDriveContext({ ...value, secret_reference:
    "vault://secret/poli-track/google-drive/00000000-0000-4000-8000-000000000000/tokens/1" }),
  /INVALID_WORKER_DATABASE_RESPONSE/);
});

test("Drive watch context parser rejects token leaks, duplicate channels, and selection escapes", () => {
  const value = watchContext({
    existing_channels: [{
      channel_id: "97000000-0000-4000-8000-000000000001", resource_id: "resourceAlpha",
      remote_id: "fileAlpha", expires_at: "2026-08-04T11:00:00.000Z",
    }],
  });
  assert.deepEqual(parseDriveWatchContext(value), value);
  assert.throws(() => parseDriveWatchContext({ ...value, callback_token: "must-not-cross-database" }),
    /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseDriveWatchContext({ ...value, existing_channels: [
    ...value.existing_channels, value.existing_channels[0],
  ] }), /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseDriveWatchContext({ ...value, existing_channels: [{
    ...value.existing_channels[0]!, remote_id: "outsideSelection",
  }] }), /INVALID_WORKER_DATABASE_RESPONSE/);
});

test("Drive-enabled worker configuration requires both job handlers and both OAuth credentials", async () => {
  const names = [
    "WORKER_DATABASE_URL", "WORKER_DATABASE_URL_FILE", "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_ROLE_KEY_FILE",
    "VAULT_ADDR", "VAULT_TOKEN", "VAULT_TOKEN_FILE", "WORKER_JOB_TYPES",
    "GOOGLE_DRIVE_CLIENT_ID", "GOOGLE_DRIVE_CLIENT_ID_FILE",
    "GOOGLE_DRIVE_CLIENT_SECRET", "GOOGLE_DRIVE_CLIENT_SECRET_FILE", "VAULT_KV_MOUNT",
    "GOOGLE_DRIVE_NOTIFICATION_URL",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    process.env.WORKER_DATABASE_URL = "postgresql://worker:secret@127.0.0.1/postgres";
    process.env.SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-secret";
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "vault-token";
    process.env.WORKER_JOB_TYPES = "evidence_verify,connector_browse,connector_sync,connector_watch_renew";
    process.env.GOOGLE_DRIVE_CLIENT_ID = "google-client-id";
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = "google-client-secret";
    process.env.GOOGLE_DRIVE_NOTIFICATION_URL = notificationUrl.toString();
    const configured = await loadConfig();
    assert.deepEqual(configured.jobTypes, [
      "evidence_verify", "connector_browse", "connector_sync", "connector_watch_renew",
    ]);
    assert.deepEqual(configured.googleDrive, {
      clientId: "google-client-id", clientSecret: "google-client-secret", vaultKvMount: "secret",
      notificationUrl,
    });

    delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
    await assert.rejects(loadConfig(), /CONFIGURE_EXACTLY_ONE_GOOGLE_DRIVE_CLIENT_SECRET_SOURCE/);
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = "google-client-secret";
    process.env.GOOGLE_DRIVE_NOTIFICATION_URL = "http://127.0.0.1/callback";
    await assert.rejects(loadConfig(), /INVALID_GOOGLE_DRIVE_CONFIGURATION/);
    process.env.GOOGLE_DRIVE_NOTIFICATION_URL = `${notificationUrl.toString()}?token=must-not-pass`;
    await assert.rejects(loadConfig(), /INVALID_GOOGLE_DRIVE_CONFIGURATION/);
    process.env.GOOGLE_DRIVE_NOTIFICATION_URL = notificationUrl.toString();
    process.env.WORKER_JOB_TYPES = "connector_browse";
    await assert.rejects(loadConfig(), /DRIVE_WORKER_REQUIRES_BROWSE_SYNC_AND_WATCH/);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("expired Drive credentials refresh through Vault and rotate only under the queue capability", async () => {
  const requests: Array<{ path: string; body: string }> = [];
  const base = await listen((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += String(chunk); });
    request.on("end", () => {
      requests.push({ path: request.url ?? "", body });
      response.setHeader("content-type", "application/json");
      if (request.url?.startsWith("/v1/secret/data/")) {
        if (request.method === "GET") {
          response.end(JSON.stringify({ data: { data: {
            access_token: "expired-access", refresh_token: "refresh-secret",
            expires_at: "2026-08-03T11:00:00.000Z",
            scope: "https://www.googleapis.com/auth/drive.file", token_type: "Bearer",
          } } }));
        } else response.end('{"data":{"version":2}}');
      } else if (request.url === "/token") {
        response.end(JSON.stringify({
          access_token: "fresh-access-token", expires_in: 3600, token_type: "Bearer",
          scope: "https://www.googleapis.com/auth/drive.file",
        }));
      } else if (request.url?.startsWith("/v1/secret/delete/")) {
        response.statusCode = 204;
        response.end();
      } else {
        response.statusCode = 404;
        response.end("{}");
      }
    });
  });
  const queue = new DriveQueue(context());
  const vault = new VaultKvStore({ address: base, token: "vault-token", mount: "secret" });
  const session = new GoogleDriveCredentialSession({
    clientId: "google-client-id", clientSecret: "google-client-secret", vault, queue,
    tokenEndpoint: new URL("/token", base), now: () => Date.parse("2026-08-03T12:00:00.000Z"),
  });
  assert.equal(await session.accessToken(lease(), context(), new AbortController().signal), "fresh-access-token");
  assert.deepEqual(queue.rotations, [{
    oldReference: `vault://secret/poli-track/google-drive/${connectorId}/tokens/1`,
    newReference: `vault://secret/poli-track/google-drive/${connectorId}/tokens/2`,
  }]);
  const refresh = requests.find((request) => request.path === "/token");
  assert(refresh);
  assert.match(refresh.body, /grant_type=refresh_token/);
  assert.match(refresh.body, /refresh_token=refresh-secret/);
  const write = requests.find((request) => request.path.includes("/data/") && request.body);
  assert(write);
  const stored = JSON.parse(write.body) as { data: Record<string, unknown> };
  assert.equal(stored.data.access_token, "fresh-access-token");
  assert.equal(stored.data.refresh_token, "refresh-secret");
});

test("Vault KV health proves the exact Drive credential capabilities without reading a secret", async () => {
  let calls = 0;
  const base = await listen((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += String(chunk); });
    request.on("end", () => {
      calls += 1;
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/v1/sys/capabilities-self");
      const input = JSON.parse(body) as { paths: string[] };
      assert.deepEqual(input.paths, [
        `secret/data/poli-track/google-drive/00000000-0000-4000-8000-000000000000/tokens`,
        `secret/delete/poli-track/google-drive/00000000-0000-4000-8000-000000000000/tokens`,
      ]);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        [input.paths[0]!]: calls === 1
          ? ["create", "read", "update"]
          : calls === 2 ? ["read"] : ["root"],
        [input.paths[1]!]: ["update"],
      }));
    });
  });
  const vault = new VaultKvStore({ address: base, token: "vault-token", mount: "secret" });
  await vault.assertCapabilities(new AbortController().signal);
  await assert.rejects(
    vault.assertCapabilities(new AbortController().signal),
    (error: unknown) => error instanceof WorkerFailure && error.code === "VAULT_REQUEST_DENIED",
  );
  await assert.rejects(
    vault.assertCapabilities(new AbortController().signal),
    (error: unknown) => error instanceof WorkerFailure && error.code === "VAULT_REQUEST_DENIED",
  );
});

test("Google Drive adapter reads exact metadata and complete native-document exports", async () => {
  const observed: string[] = [];
  const base = await listen((request, response) => {
    observed.push(request.url ?? "");
    assert.equal(request.headers.authorization, "Bearer access-token");
    if (request.url?.startsWith("/drive/v3/files/fileAlpha/export")) {
      response.setHeader("content-type", "text/markdown");
      response.end("# Official filing\nComplete source text.");
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      id: "fileAlpha", name: "Official filing", mimeType: "application/vnd.google-apps.document",
      version: "7", modifiedTime: "2026-08-03T12:00:00Z", trashed: false,
      capabilities: { canDownload: true }, webViewLink: "https://docs.google.com/document/d/fileAlpha/edit",
    }));
  });
  const client = new GoogleDriveClient({ accessToken: "access-token", apiBase: base, uploadBase: base });
  const file = await client.metadata("fileAlpha", new AbortController().signal);
  assert.equal(file.version, "7");
  assert.equal(await client.downloadNote(file, new AbortController().signal),
    "# Official filing\nComplete source text.");
  assert.equal(observed.length, 2);
  assert.match(observed[0]!, /fields=/);
  assert.match(observed[1]!, /mimeType=text%2Fmarkdown/);
});

test("Google Drive selected-file browse preserves trashed and unavailable metadata for tombstones", async () => {
  const base = await listen((request, response) => {
    const id = request.url?.includes("fileBeta") ? "fileBeta" : "fileAlpha";
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      id, name: id, mimeType: "application/pdf", version: id === "fileAlpha" ? "8" : "9",
      modifiedTime: "2026-08-03T12:00:00Z", trashed: id === "fileAlpha",
      capabilities: { canDownload: id !== "fileBeta" },
    }));
  });
  const client = new GoogleDriveClient({ accessToken: "access-token", apiBase: base });
  const files = await client.browseSelected(["fileAlpha", "fileBeta"], new AbortController().signal);
  assert.equal(files.length, 2);
  assert.equal(files[0]!.trashed, true);
  assert.equal(files[1]!.canDownload, false);
});

test("Google Drive adapter preserves bounded provider retry guidance", async () => {
  const base = await listen((_request, response) => {
    response.statusCode = 429;
    response.setHeader("retry-after", "120");
    response.end("{}");
  });
  const client = new GoogleDriveClient({ accessToken: "access-token", apiBase: base });
  await assert.rejects(
    client.metadata("fileAlpha", new AbortController().signal),
    (error: unknown) => error instanceof WorkerFailure
      && error.code === "DRIVE_API_UNAVAILABLE"
      && error.retryDelaySeconds === 120,
  );
});

test("Google Drive adapter registers a bounded HTTPS file watch and idempotently stops it", async () => {
  const observed: Array<{ path: string; body: Record<string, unknown> }> = [];
  const expiresAt = new Date(Date.now() + 23 * 60 * 60_000);
  const base = await listen((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += String(chunk); });
    request.on("end", () => {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      observed.push({ path: request.url ?? "", body: parsed });
      assert.equal(request.headers.authorization, "Bearer access-token");
      if (request.url?.startsWith("/drive/v3/files/fileAlpha/watch")) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({
          kind: "api#channel", id: parsed.id, resourceId: "resourceAlpha",
          token: parsed.token, expiration: parsed.expiration,
        }));
        return;
      }
      response.statusCode = 404;
      response.end("{}");
    });
  });
  const client = new GoogleDriveClient({ accessToken: "access-token", apiBase: base });
  const registration = await client.watchFile({
    fileId: "fileAlpha", channelId: "97000000-0000-4000-8000-000000000001",
    channelToken: "0".repeat(64), notificationUrl, expiresAt,
  }, new AbortController().signal);
  assert.equal(registration.channelId, "97000000-0000-4000-8000-000000000001");
  assert.equal(registration.resourceId, "resourceAlpha");
  assert.equal(registration.expiresAt, expiresAt.toISOString());
  await assert.doesNotReject(client.stopChannel(
    registration.channelId, registration.resourceId, new AbortController().signal,
  ));
  assert.deepEqual(observed[0], {
    path: "/drive/v3/files/fileAlpha/watch?supportsAllDrives=true",
    body: {
      id: registration.channelId, type: "web_hook", address: notificationUrl.toString(),
      token: "0".repeat(64), expiration: String(expiresAt.getTime()),
    },
  });
  assert.deepEqual(observed[1], {
    path: "/drive/v3/channels/stop",
    body: { id: registration.channelId, resourceId: "resourceAlpha" },
  });
});

test("Google Drive adapter creates and verifies only app-managed case-folder Markdown", async () => {
  const writes: Array<{ path: string; body: string; contentType: string }> = [];
  const providerFile = (
    id: string, name: string, mimeType: string, version: string,
    appProperties: Record<string, string>, parents: string[] = [],
  ) => ({
    id, name, mimeType, version, modifiedTime: "2026-08-03T12:00:00Z", trashed: false,
    capabilities: { canDownload: true }, appProperties, parents,
    webViewLink: `https://drive.google.com/file/d/${id}/view`,
  });
  const managed = providerFile("managedNote", "Briefing.md", "text/markdown", "11", {
    poliTrackManaged: "v1", poliTrackInvestigation: investigationId, poliTrackLocalObject: noteId,
  }, ["caseFolder"]);
  const base = await listen((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += String(chunk); });
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://provider.test");
      response.setHeader("content-type", "application/json");
      if (request.method === "GET" && url.pathname === "/drive/v3/files/managedNote") {
        response.end(JSON.stringify(managed));
        return;
      }
      if (request.method === "GET" && url.pathname === "/drive/v3/files") {
        response.end('{"files":[]}');
        return;
      }
      if (request.method === "POST" && url.pathname === "/drive/v3/files") {
        writes.push({ path: request.url ?? "", body, contentType: String(request.headers["content-type"] ?? "") });
        const metadata = JSON.parse(body) as { name: string; appProperties: Record<string, string>; parents?: string[] };
        if (metadata.appProperties.poliTrackManagedRoot === "v1") {
          response.end(JSON.stringify(providerFile(
            "rootFolder", metadata.name, "application/vnd.google-apps.folder", "2", metadata.appProperties,
          )));
        } else {
          response.end(JSON.stringify(providerFile(
            "caseFolder", metadata.name, "application/vnd.google-apps.folder", "3",
            metadata.appProperties, metadata.parents,
          )));
        }
        return;
      }
      if (request.method === "POST" && url.pathname === "/upload/drive/v3/files") {
        writes.push({ path: request.url ?? "", body, contentType: String(request.headers["content-type"] ?? "") });
        response.end(JSON.stringify(managed));
        return;
      }
      response.statusCode = 404;
      response.end("{}");
    });
  });
  const client = new GoogleDriveClient({ accessToken: "access-token", apiBase: base, uploadBase: base });
  const folder = await client.ensureManagedFolder(investigationId, "drive-case", new AbortController().signal);
  assert.equal(folder, "caseFolder");
  const created = await client.createManagedNote({
    investigationId, folderId: folder, localObjectId: noteId,
    title: "Briefing", content: "# Briefing\nExact managed text.",
  }, new AbortController().signal);
  assert.equal(created.id, "managedNote");
  assert.equal(writes.length, 3);
  const multipart = writes[2]!;
  assert.match(multipart.contentType, /^multipart\/related; boundary=poli_track_[0-9a-f]{32}$/);
  assert.match(multipart.body, /"parents":\["caseFolder"\]/);
  assert.match(multipart.body, new RegExp(`"poliTrackLocalObject":"${noteId}"`));
  assert.match(multipart.body, /# Briefing\nExact managed text\./);
  assert.doesNotMatch(multipart.body, /fileAlpha|fileBeta|refresh-secret|access-token/);
});

test("Drive handler returns exact selected browse metadata and rejects reordered provider results", async () => {
  const browseContext = context({
    job_type: "connector_browse", query: { maximum_files: 2 }, direction: null,
    plan_id: null, plan_hash: null, items: [],
  });
  const queue = new DriveQueue(browseContext);
  const credentials = { async accessToken() { return "access-token"; } };
  const handler = createGoogleDriveHandler({
    queue, credentials, notificationUrl, clientFactory: () => fakeApi(),
  });
  const stages: SafeProgress[] = [];
  const result = await handler(lease("connector_browse"), {
    signal: new AbortController().signal, async progress(progress) { stages.push(progress); },
  });
  assert.deepEqual(result, {
    connector_type: "google_drive", selected_count: 2,
    items: [browseFile(driveFile({ id: "fileAlpha" })), browseFile(driveFile({ id: "fileBeta" }))],
  });
  assert.deepEqual(stages.map((stage) => stage.stage), ["drive.credentials", "drive.browse"]);

  const reordered = createGoogleDriveHandler({
    queue, credentials, notificationUrl, clientFactory: () => fakeApi({
      async browseSelected(ids) { return [...ids].reverse().map((id) => driveFile({ id })); },
    }),
  });
  await assert.rejects(reordered(lease("connector_browse"), {
    signal: new AbortController().signal, async progress() {},
  }), /Drive did not return the exact selected file set/);
});

test("Drive watch handler registers exact selected channels without returning raw callback tokens", async () => {
  const queue = new DriveQueue(context());
  queue.watch = watchContext({
    existing_channels: [{
      channel_id: "97000000-0000-4000-8000-000000000010", resource_id: "oldResource",
      remote_id: "fileAlpha", expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    }],
  });
  const registered: Array<{ fileId: string; channelId: string; token: string; address: string }> = [];
  const stopped: Array<{ channelId: string; resourceId: string }> = [];
  const api = fakeApi({
    async watchFile(options) {
      registered.push({
        fileId: options.fileId, channelId: options.channelId,
        token: options.channelToken, address: options.notificationUrl.toString(),
      });
      return {
        channelId: options.channelId, resourceId: `resource-${options.fileId}`,
        expiresAt: options.expiresAt.toISOString(),
      };
    },
    async stopChannel(channelId, resourceId) { stopped.push({ channelId, resourceId }); },
  });
  const handler = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } },
    notificationUrl, clientFactory: () => api,
  });
  const result = await handler(lease("connector_watch_renew"), {
    signal: new AbortController().signal, async progress() {},
  });
  assert.deepEqual(registered.map(({ fileId, address }) => ({ fileId, address })), [
    { fileId: "fileAlpha", address: notificationUrl.toString() },
    { fileId: "fileBeta", address: notificationUrl.toString() },
  ]);
  assert.equal(new Set(registered.map(({ channelId }) => channelId)).size, 2);
  assert(registered.every(({ token }) => /^[0-9a-f]{64}$/.test(token)));
  assert.deepEqual(stopped, [{
    channelId: "97000000-0000-4000-8000-000000000010", resourceId: "oldResource",
  }]);
  const channels = result.channels as Array<Record<string, unknown>>;
  assert.equal(channels.length, 2);
  for (const [index, channel] of channels.entries()) {
    assert.equal(channel.remote_id, ["fileAlpha", "fileBeta"][index]);
    assert.equal(channel.channel_id, registered[index]!.channelId);
    assert.equal(channel.token_sha256,
      createHash("sha256").update(registered[index]!.token).digest("hex"));
    assert(!JSON.stringify(channel).includes(registered[index]!.token));
  }
});

test("Drive watch handler cleans up partial registration and stops disabled channels", async () => {
  const queue = new DriveQueue(context());
  const stopped: Array<{ channelId: string; resourceId: string }> = [];
  let calls = 0;
  const failing = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } }, notificationUrl,
    clientFactory: () => fakeApi({
      async watchFile(options) {
        calls += 1;
        if (calls === 2) throw new WorkerFailure("DRIVE_API_UNAVAILABLE", "provider failed", { retryable: true });
        return {
          channelId: options.channelId, resourceId: "createdResource",
          expiresAt: options.expiresAt.toISOString(),
        };
      },
      async stopChannel(channelId, resourceId) { stopped.push({ channelId, resourceId }); },
    }),
  });
  await assert.rejects(failing(lease("connector_watch_renew"), {
    signal: new AbortController().signal, async progress() {},
  }), (error: unknown) => error instanceof WorkerFailure && error.code === "DRIVE_API_UNAVAILABLE");
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0]!.resourceId, "createdResource");

  calls = 0;
  stopped.length = 0;
  const cancelledAfterRegistration = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } }, notificationUrl,
    clientFactory: () => fakeApi({
      async watchFile(options) {
        calls += 1;
        return {
          channelId: options.channelId, resourceId: `createdResource${calls}`,
          expiresAt: options.expiresAt.toISOString(),
        };
      },
      async stopChannel(channelId, resourceId) { stopped.push({ channelId, resourceId }); },
    }),
  });
  await assert.rejects(cancelledAfterRegistration(lease("connector_watch_renew"), {
    signal: new AbortController().signal,
    async progress(progress) {
      if (progress.stage === "drive.watch.replace") throw new DOMException("cancelled", "AbortError");
    },
  }), (error: unknown) => error instanceof DOMException && error.name === "AbortError");
  assert.deepEqual(stopped.map(({ resourceId }) => resourceId), ["createdResource1", "createdResource2"]);

  queue.watch = watchContext({ enabled: false, existing_channels: [{
    channel_id: "97000000-0000-4000-8000-000000000011", resource_id: "activeResource",
    remote_id: "fileAlpha", expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  }] });
  const disabled = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } }, notificationUrl,
    clientFactory: () => fakeApi({
      async stopChannel(channelId, resourceId) { stopped.push({ channelId, resourceId }); },
    }),
  });
  assert.deepEqual(await disabled(lease("connector_watch_renew"), {
    signal: new AbortController().signal, async progress() {},
  }), { connector_type: "google_drive", enabled: false, channels: [] });
  assert.deepEqual(stopped[2], {
    channelId: "97000000-0000-4000-8000-000000000011", resourceId: "activeResource",
  });
});

test("Drive pull imports complete content only at the previewed provider version", async () => {
  const item = {
    action: "add" as const, remote_id: "fileAlpha", local_object_type: null,
    local_object_id: null, remote_revision: "drive-v3:7", byte_size: 42,
    detail: { import_mode: "note", media_type: "application/vnd.google-apps.document", title: "Official filing" },
    content_markdown: null, current_local_version: null, local_title: null,
  };
  const queue = new DriveQueue(context({ items: [item] }));
  const handler = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } }, notificationUrl,
    clientFactory: () => fakeApi(),
  });
  const result = await handler(lease(), {
    signal: new AbortController().signal, async progress() {},
  });
  assert.deepEqual(result, { items: [{
    remote_id: "fileAlpha", provider_file_id: "fileAlpha", status: "applied",
    remote_revision: "drive-v3:7", content_markdown: "# Exact source\nRegistry row 42.",
    source_local_version: null,
  }] });

  const drifted = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } }, notificationUrl,
    clientFactory: () => fakeApi({ async metadata(id) { return driveFile({ id, version: "8" }); } }),
  });
  const conflict = await drifted(lease(), {
    signal: new AbortController().signal, async progress() {},
  });
  assert.deepEqual((conflict.items as WorkerResult[])[0], {
    remote_id: "fileAlpha", provider_file_id: null, status: "conflict",
    remote_revision: null, content_markdown: null, source_local_version: null,
  });

  let metadataReads = 0;
  const changedDuringDownload = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } }, notificationUrl,
    clientFactory: () => fakeApi({
      async metadata(id) {
        metadataReads += 1;
        return driveFile({ id, version: metadataReads === 1 ? "7" : "8" });
      },
      async downloadNote() { return "# Content from a moving provider revision"; },
    }),
  });
  const raced = await changedDuringDownload(lease(), {
    signal: new AbortController().signal, async progress() {},
  });
  assert.equal(metadataReads, 2);
  assert.deepEqual((raced.items as WorkerResult[])[0], {
    remote_id: "fileAlpha", provider_file_id: null, status: "conflict",
    remote_revision: null, content_markdown: null, source_local_version: null,
  });
});

test("Drive push writes only the exact confirmed note version into the managed case folder", async () => {
  const item = {
    action: "add" as const, remote_id: `managed:${noteId}`, local_object_type: "note" as const,
    local_object_id: noteId, remote_revision: null, byte_size: 20,
    detail: { managed_destination: true, local_version: "3" },
    content_markdown: "# Managed briefing\nExact text.", current_local_version: 3,
    local_title: "Managed briefing",
  };
  const queue = new DriveQueue(context({ direction: "push", items: [item] }));
  const calls: Array<Record<string, unknown>> = [];
  const api = fakeApi({
    async ensureManagedFolder(investigation, slug) {
      calls.push({ operation: "folder", investigation, slug });
      return "managedFolder";
    },
    async createManagedNote(options) {
      calls.push({ operation: "create", ...options });
      return driveFile({
        id: "managedNote", mimeType: "text/markdown", version: "11", parents: ["managedFolder"],
        appProperties: {
          poliTrackManaged: "v1", poliTrackInvestigation: investigationId, poliTrackLocalObject: noteId,
        },
      });
    },
  });
  const handler = createGoogleDriveHandler({
    queue, credentials: { async accessToken() { return "access-token"; } },
    notificationUrl, clientFactory: () => api,
  });
  const result = await handler(lease(), {
    signal: new AbortController().signal, async progress() {},
  });
  assert.deepEqual(calls, [
    { operation: "folder", investigation: investigationId, slug: "drive-case" },
    {
      operation: "create", investigationId, folderId: "managedFolder", localObjectId: noteId,
      title: "Managed briefing", content: "# Managed briefing\nExact text.",
    },
  ]);
  assert.deepEqual(result, { items: [{
    remote_id: `managed:${noteId}`, provider_file_id: "managedNote", status: "applied",
    remote_revision: "drive-v3:11", content_markdown: null, source_local_version: "3",
  }] });
});

// Local duplicate of the production browse envelope, kept explicit so the test
// reads the complete user-visible result rather than checking only its shape.
function browseFile(file: DriveFile): Record<string, unknown> {
  return {
    id: file.id, name: file.name, mime_type: file.mimeType, version: file.version,
    modified_time: file.modifiedTime, size_bytes: file.sizeBytes, web_view_link: file.webViewLink,
    trashed: file.trashed, can_download: file.canDownload,
  };
}
