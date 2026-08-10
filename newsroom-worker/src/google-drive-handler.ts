import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  DriveContext,
  DriveContextItem,
  DriveWatchContext,
  DriveWorkerQueue,
  JobHandler,
  WorkerLease,
  WorkerResult,
} from "./contracts.js";
import { WorkerFailure } from "./errors.js";
import { driveRevision, type DriveFile, GoogleDriveClient } from "./google-drive.js";
import { GoogleDriveCredentialSession } from "./google-drive-session.js";

type ResultItem = {
  remote_id: string;
  provider_file_id: string | null;
  status: "applied" | "unchanged" | "conflict" | "tombstoned";
  remote_revision: string | null;
  content_markdown: string | null;
  source_local_version: string | null;
};

export type DriveApi = Pick<GoogleDriveClient,
  "browseSelected" | "metadata" | "downloadNote" | "ensureManagedFolder" |
  "createManagedNote" | "updateManagedNote" | "isManagedNote" | "watchFile" | "stopChannel"
>;

export type DriveCredentialProvider = Pick<GoogleDriveCredentialSession, "accessToken">;

function expectedVersion(revision: string | null): string | null {
  const match = /^drive-v3:([1-9][0-9]{0,19})$/.exec(revision ?? "");
  return match?.[1] ?? null;
}

function baseResult(item: DriveContextItem, status: ResultItem["status"]): ResultItem {
  return {
    remote_id: item.remote_id, provider_file_id: null, status,
    remote_revision: null, content_markdown: null, source_local_version: null,
  };
}

function isNotFound(error: unknown): boolean {
  return error instanceof WorkerFailure && error.code === "DRIVE_FILE_NOT_FOUND";
}

function validateBrowseQuery(query: Record<string, unknown> | null, selectedCount: number): void {
  if (!query) throw new WorkerFailure("DRIVE_BROWSE_QUERY_INVALID", "The Drive browse request was invalid.");
  const keys = Object.keys(query);
  if (keys.some((key) => key !== "maximum_files") || keys.length > 1) {
    throw new WorkerFailure("DRIVE_BROWSE_QUERY_INVALID", "The Drive browse request was invalid.");
  }
  const maximum = query.maximum_files ?? 100;
  if (!Number.isSafeInteger(maximum) || (maximum as number) < selectedCount || (maximum as number) > 100) {
    throw new WorkerFailure("DRIVE_BROWSE_QUERY_INVALID", "The Drive browse bound excludes selected files.");
  }
}

function browseFile(file: DriveFile): Record<string, unknown> {
  return {
    id: file.id,
    name: file.name,
    mime_type: file.mimeType,
    version: file.version,
    modified_time: file.modifiedTime,
    size_bytes: file.sizeBytes,
    web_view_link: file.webViewLink,
    trashed: file.trashed,
    can_download: file.canDownload,
  };
}

function validatePullMetadata(item: DriveContextItem, file: DriveFile): boolean {
  return !file.trashed && file.canDownload && expectedVersion(item.remote_revision) === file.version
    && item.detail.import_mode === "note" && item.detail.media_type === file.mimeType
    && item.detail.title === file.name;
}

async function pullItem(item: DriveContextItem, client: DriveApi, signal: AbortSignal): Promise<ResultItem> {
  if (item.action === "conflict") return baseResult(item, "conflict");
  let file: DriveFile;
  try {
    file = await client.metadata(item.remote_id, signal);
  } catch (error) {
    if (isNotFound(error)) return baseResult(item, item.action === "tombstone" ? "tombstoned" : "conflict");
    throw error;
  }
  if (item.action === "tombstone") return baseResult(item, "conflict");
  if (!validatePullMetadata(item, file)) return baseResult(item, "conflict");
  if (item.action === "unchanged") {
    return { ...baseResult(item, "unchanged"), provider_file_id: file.id, remote_revision: driveRevision(file.version) };
  }
  const content = await client.downloadNote(file, signal);
  try {
    file = await client.metadata(item.remote_id, signal);
  } catch (error) {
    if (isNotFound(error)) return baseResult(item, "conflict");
    throw error;
  }
  if (!validatePullMetadata(item, file)) return baseResult(item, "conflict");
  return {
    ...baseResult(item, "applied"), provider_file_id: file.id,
    remote_revision: driveRevision(file.version), content_markdown: content,
  };
}

function localVersion(item: DriveContextItem): string {
  const detail = item.detail.local_version;
  const value = typeof detail === "number" ? detail
    : typeof detail === "string" && /^\d+$/.test(detail) ? Number(detail) : NaN;
  if (!Number.isSafeInteger(value) || value < 1 || item.current_local_version !== value
      || !item.local_object_id || item.local_object_type !== "note"
      || item.content_markdown === null || item.detail.managed_destination !== true) {
    throw new WorkerFailure("DRIVE_PUSH_CONTEXT_INVALID", "The Drive push context was not bound to a note version.");
  }
  return String(value);
}

async function pushItem(
  item: DriveContextItem,
  context: DriveContext,
  folderId: string,
  client: DriveApi,
  signal: AbortSignal,
): Promise<ResultItem> {
  if (item.action === "conflict") return baseResult(item, "conflict");
  if (item.action === "tombstone") {
    throw new WorkerFailure("DRIVE_PUSH_CONTEXT_INVALID", "Drive push never propagates deletions.");
  }
  const sourceVersion = localVersion(item);
  if (item.action === "add") {
    const file = await client.createManagedNote({
      investigationId: context.investigation_id, folderId,
      localObjectId: item.local_object_id!, title: item.local_title,
      content: item.content_markdown!,
    }, signal);
    return {
      ...baseResult(item, "applied"), provider_file_id: file.id,
      remote_revision: driveRevision(file.version), source_local_version: sourceVersion,
    };
  }
  const version = expectedVersion(item.remote_revision);
  if (!version) throw new WorkerFailure("DRIVE_PUSH_CONTEXT_INVALID", "The Drive push revision was invalid.");
  if (item.action === "unchanged") {
    let file: DriveFile;
    try {
      file = await client.metadata(item.remote_id, signal);
    } catch (error) {
      if (isNotFound(error)) return { ...baseResult(item, "conflict"), source_local_version: sourceVersion };
      throw error;
    }
    if (file.version !== version || file.trashed
        || !client.isManagedNote(file, context.investigation_id, item.local_object_id!, folderId)) {
      return { ...baseResult(item, "conflict"), source_local_version: sourceVersion };
    }
    return {
      ...baseResult(item, "unchanged"), provider_file_id: file.id,
      remote_revision: driveRevision(file.version), source_local_version: sourceVersion,
    };
  }
  let updated: DriveFile | null;
  try {
    updated = await client.updateManagedNote({
      investigationId: context.investigation_id, folderId,
      localObjectId: item.local_object_id!, title: item.local_title,
      content: item.content_markdown!, fileId: item.remote_id, expectedVersion: version,
    }, signal);
  } catch (error) {
    if (isNotFound(error)) return { ...baseResult(item, "conflict"), source_local_version: sourceVersion };
    throw error;
  }
  if (!updated) return { ...baseResult(item, "conflict"), source_local_version: sourceVersion };
  return {
    ...baseResult(item, "applied"), provider_file_id: updated.id,
    remote_revision: driveRevision(updated.version), source_local_version: sourceVersion,
  };
}

async function stopChannels(
  channels: DriveWatchContext["existing_channels"],
  client: DriveApi,
): Promise<void> {
  for (const channel of channels) {
    await client.stopChannel(
      channel.channel_id, channel.resource_id, AbortSignal.timeout(10_000),
    ).catch(() => undefined);
  }
}

async function renewWatch(
  context: DriveWatchContext,
  client: DriveApi,
  notificationUrl: URL,
  runtime: Parameters<JobHandler>[1],
): Promise<WorkerResult> {
  if (!context.enabled) {
    await runtime.progress({
      stage: "drive.watch.stop", current: 0, total: context.existing_channels.length,
    });
    await stopChannels(context.existing_channels, client);
    if (runtime.signal.aborted) throw runtime.signal.reason;
    return { connector_type: "google_drive", enabled: false, channels: [] };
  }
  const requestedExpiration = new Date(Date.now() + 23 * 60 * 60_000);
  const created: Array<{
    remote_id: string;
    channel_id: string;
    token_sha256: string;
    resource_id: string;
    expires_at: string;
  }> = [];
  try {
    for (const [index, remoteId] of context.selected_remote_ids.entries()) {
      await runtime.progress({
        stage: "drive.watch.register", current: index, total: context.selected_remote_ids.length,
      });
      const channelId = randomUUID();
      const channelToken = randomBytes(32).toString("hex");
      const registration = await client.watchFile({
        fileId: remoteId, channelId, channelToken, notificationUrl,
        expiresAt: requestedExpiration,
      }, runtime.signal);
      created.push({
        remote_id: remoteId, channel_id: registration.channelId,
        token_sha256: createHash("sha256").update(channelToken).digest("hex"),
        resource_id: registration.resourceId, expires_at: registration.expiresAt,
      });
    }
    await runtime.progress({
      stage: "drive.watch.replace", current: 0, total: context.existing_channels.length,
    });
    await stopChannels(context.existing_channels, client);
    if (runtime.signal.aborted) throw runtime.signal.reason;
    await runtime.progress({
      stage: "drive.watch.ready", current: created.length, total: created.length,
    });
    return { connector_type: "google_drive", enabled: true, channels: created };
  } catch (error) {
    await stopChannels(created.map((channel) => ({
      channel_id: channel.channel_id, resource_id: channel.resource_id,
      remote_id: channel.remote_id, expires_at: channel.expires_at,
    })), client);
    throw error;
  }
}

export function createGoogleDriveHandler(options: {
  queue: DriveWorkerQueue;
  credentials: DriveCredentialProvider;
  notificationUrl: URL;
  clientFactory?: (accessToken: string) => DriveApi;
}): JobHandler {
  const clientFactory = options.clientFactory ?? ((accessToken) => new GoogleDriveClient({ accessToken }));
  return async (lease: WorkerLease, runtime): Promise<WorkerResult> => {
    if (!["connector_browse", "connector_sync", "connector_watch_renew"].includes(lease.job_type)) {
      throw new WorkerFailure("UNSUPPORTED_JOB_TYPE", "The Drive handler received an unsupported job type.");
    }
    if (lease.job_type === "connector_watch_renew") {
      const context = await options.queue.driveWatchContext(lease);
      if (context.job_id !== lease.job_id || context.job_type !== lease.job_type) {
        throw new WorkerFailure("DRIVE_CONTEXT_MISMATCH", "The Drive watch context did not match its lease.");
      }
      await runtime.progress({ stage: "drive.credentials" });
      const accessToken = await options.credentials.accessToken(lease, context, runtime.signal);
      return renewWatch(context, clientFactory(accessToken), options.notificationUrl, runtime);
    }
    const context = await options.queue.driveContext(lease);
    if (context.job_id !== lease.job_id || context.job_type !== lease.job_type) {
      throw new WorkerFailure("DRIVE_CONTEXT_MISMATCH", "The Drive job context did not match its lease.");
    }
    await runtime.progress({ stage: "drive.credentials" });
    const accessToken = await options.credentials.accessToken(lease, context, runtime.signal);
    const client = clientFactory(accessToken);
    if (lease.job_type === "connector_browse") {
      validateBrowseQuery(context.query, context.selected_remote_ids.length);
      await runtime.progress({ stage: "drive.browse", current: 0, total: context.selected_remote_ids.length });
      const files = await client.browseSelected(context.selected_remote_ids, runtime.signal);
      if (files.length !== context.selected_remote_ids.length
          || files.some((file, index) => file.id !== context.selected_remote_ids[index])) {
        throw new WorkerFailure("DRIVE_BROWSE_RESULT_MISMATCH", "Drive did not return the exact selected file set.");
      }
      return { connector_type: "google_drive", selected_count: files.length, items: files.map(browseFile) };
    }

    if (!context.direction || !context.plan_id || !context.plan_hash || context.items.length > 100) {
      throw new WorkerFailure("DRIVE_SYNC_CONTEXT_INVALID", "The Drive sync context was invalid.");
    }
    let folderId: string | null = null;
    if (context.direction === "push" && context.items.some((item) => item.action !== "conflict")) {
      await runtime.progress({ stage: "drive.managed_folder" });
      folderId = await client.ensureManagedFolder(
        context.investigation_id, context.investigation_slug, runtime.signal,
      );
    }
    const results: ResultItem[] = [];
    for (const [index, item] of context.items.entries()) {
      await runtime.progress({ stage: `drive.sync.${context.direction}`, current: index, total: context.items.length });
      results.push(context.direction === "pull"
        ? await pullItem(item, client, runtime.signal)
        : await pushItem(item, context, folderId!, client, runtime.signal));
    }
    return { items: results };
  };
}
