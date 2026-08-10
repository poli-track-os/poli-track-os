import type { ConnectorObject, SyncAction } from "./contracts.js";
import type { CompanionClient } from "./client.js";
import type { DeviceState } from "./device.js";
import { browseObsidianVault, readVaultMarkdown, writeManagedMarkdown } from "./obsidian.js";
import { managedZoteroItemId, ZoteroLocalClient } from "./zotero.js";

interface Lease {
  job_id: string;
  job_type: "connector_browse" | "connector_sync";
  lease_token: string;
}

interface ContextItem {
  action: SyncAction;
  remote_id: string;
  local_object_type?: "note" | "evidence" | "diagram" | "dossier";
  local_object_id?: string;
  remote_revision?: string;
  byte_size: number;
  detail: Record<string, unknown>;
  content_markdown?: string;
  local_version?: number;
}

interface JobContext {
  job_id: string;
  job_type: "connector_browse" | "connector_sync";
  connector_type: "obsidian" | "zotero" | "google_drive";
  local_root_id: string;
  selected_remote_ids: string[];
  investigation_slug: string;
  direction?: "pull" | "push";
  query?: Record<string, unknown>;
  items: ContextItem[];
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error("INVALID_BROWSE_BOUND");
  }
  return value as number;
}

function validateContext(value: unknown): asserts value is JobContext {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_JOB_CONTEXT");
  const context = value as Partial<JobContext>;
  if (!/^[0-9a-f-]{36}$/.test(context.job_id ?? "")
      || !["connector_browse", "connector_sync"].includes(context.job_type ?? "")
      || !["obsidian", "zotero", "google_drive"].includes(context.connector_type ?? "")
      || !/^[A-Za-z0-9_-]{16,128}$/.test(context.local_root_id ?? "")
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(context.investigation_slug ?? "")
      || !Array.isArray(context.selected_remote_ids) || context.selected_remote_ids.length > 500
      || context.selected_remote_ids.some((item) => typeof item !== "string" || item.length > 1024)
      || !Array.isArray(context.items) || context.items.length > 500) {
    throw new Error("INVALID_JOB_CONTEXT");
  }
}

function browseResult(items: ConnectorObject[]): Record<string, unknown> {
  return {
    items: items.map((item) => ({
      remote_id: item.remote_id,
      remote_revision: item.remote_revision,
      byte_size: item.byte_size,
      media_type: item.media_type,
      ...(item.modified_at ? { modified_at: item.modified_at } : {}),
      ...(item.detail ? { detail: item.detail } : {}),
    })),
  };
}

async function executeZoteroSync(
  context: JobContext,
  zotero: ZoteroLocalClient,
): Promise<Record<string, unknown>> {
  if (!context.direction) throw new Error("INVALID_SYNC_DIRECTION");
  if (context.direction === "push") {
    for (const item of context.items) {
      if ((item.action === "add" || item.action === "update")
          && (item.local_object_type !== "note" || !item.local_object_id
            || item.remote_id !== managedZoteroItemId(item.local_object_id)
            || typeof item.content_markdown !== "string"
            || !Number.isSafeInteger(item.local_version) || item.local_version! < 1
            || item.detail.managed_destination !== true
            || Number(item.detail.local_version) !== item.local_version)) {
        throw new Error("UNSUPPORTED_OR_CHANGED_PUSH_ITEM");
      }
    }
  }
  const results: Array<Record<string, unknown>> = [];
  for (const item of context.items) {
    if (item.action === "conflict") {
      results.push({ remote_id: item.remote_id, status: "conflict" });
      continue;
    }
    if (item.action === "tombstone") {
      results.push({ remote_id: item.remote_id, status: "tombstoned" });
      continue;
    }
    if (item.action === "unchanged") {
      results.push({ remote_id: item.remote_id, status: "unchanged" });
      continue;
    }
    try {
      if (context.direction === "push") {
        const written = await zotero.writeManagedNote({
          investigationSlug: context.investigation_slug,
          stableId: item.local_object_id!,
          markdown: item.content_markdown!,
          remoteId: item.remote_id,
          expectedRevision: item.action === "update" ? item.remote_revision : undefined,
        });
        results.push({
          remote_id: item.remote_id,
          status: "applied",
          remote_revision: written.object.remote_revision,
          source_local_version: String(item.local_version),
        });
        continue;
      }
      const current = await zotero.readSelectedItem(item.remote_id, context.selected_remote_ids);
      if (item.remote_revision && current.object.remote_revision !== item.remote_revision) {
        results.push({ remote_id: item.remote_id, status: "conflict" });
      } else {
        results.push({
          remote_id: item.remote_id,
          status: "applied",
          remote_revision: current.object.remote_revision,
          content_markdown: current.content_markdown,
        });
      }
    } catch (error) {
      if (error instanceof Error && ["ZOTERO_OBJECT_NOT_FOUND", "ZOTERO_VERSION_CONFLICT"].includes(error.message)) {
        results.push({ remote_id: item.remote_id, status: "conflict" });
      } else throw error;
    }
  }
  const output = { items: results };
  if (Buffer.byteLength(JSON.stringify(output), "utf8") > 1024 * 1024) {
    throw new Error("ZOTERO_SYNC_RESULT_TOO_LARGE");
  }
  return output;
}

async function executeObsidianSync(
  context: JobContext,
  vaultRoot: string,
): Promise<Record<string, unknown>> {
  if (!context.direction) throw new Error("INVALID_SYNC_DIRECTION");
  if (context.direction === "push") {
    for (const item of context.items) {
      if (item.action === "add" || item.action === "update") {
        if (item.local_object_type !== "note" || !item.local_object_id
            || typeof item.content_markdown !== "string" || !Number.isSafeInteger(item.local_version)
            || item.local_version! < 1 || item.detail.managed_destination !== true
            || Number(item.detail.local_version) !== item.local_version) {
          throw new Error("UNSUPPORTED_OR_CHANGED_PUSH_ITEM");
        }
      }
    }
  }

  const results: Array<Record<string, unknown>> = [];
  for (const item of context.items) {
    if (item.action === "conflict") {
      results.push({ remote_id: item.remote_id, status: "conflict" });
      continue;
    }
    if (item.action === "tombstone") {
      results.push({ remote_id: item.remote_id, status: "tombstoned" });
      continue;
    }
    if (item.action === "unchanged") {
      results.push({ remote_id: item.remote_id, status: "unchanged" });
      continue;
    }
    if (context.direction === "pull") {
      try {
        const read = await readVaultMarkdown({
          vaultRoot, relativePath: item.remote_id,
          maximumBytes: Math.min(Math.max(item.byte_size, 1), 1024 * 1024),
        });
        if (item.remote_revision && read.remoteRevision !== item.remote_revision) {
          results.push({ remote_id: item.remote_id, status: "conflict" });
        } else {
          results.push({
            remote_id: item.remote_id, status: "applied",
            remote_revision: read.remoteRevision, content_markdown: read.content,
          });
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          results.push({ remote_id: item.remote_id, status: "conflict" });
        } else throw error;
      }
      continue;
    }

    try {
      const written = await writeManagedMarkdown({
        vaultRoot, investigationSlug: context.investigation_slug,
        relativeName: item.remote_id.replace(`Poli-Track/${context.investigation_slug}/`, ""),
        stableId: item.local_object_id!, body: item.content_markdown!,
        expectedRevision: item.action === "update" ? item.remote_revision : undefined,
      });
      results.push({
        remote_id: item.remote_id, status: "applied",
        remote_revision: written.remote_revision,
        source_local_version: String(item.local_version),
      });
    } catch (error) {
      if (error instanceof Error && error.message === "REVISION_CONFLICT") {
        results.push({ remote_id: item.remote_id, status: "conflict" });
      } else throw error;
    }
  }
  return { items: results };
}

function safeFailure(error: unknown): {
  code: string;
  message: string;
  retryable: boolean;
  retryDelaySeconds: number;
} {
  const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,79}$/.test(error.message)
    ? error.message : "COMPANION_EXECUTION_FAILED";
  const retryable = [
    "COMPANION_REQUEST_FAILED", "SERVICE_UNAVAILABLE", "MANAGED_WRITE_BUSY",
    "ZOTERO_REQUEST_FAILED", "ZOTERO_REQUEST_TIMEOUT", "ZOTERO_SERVICE_UNAVAILABLE",
    "ZOTERO_LIBRARY_LOCKED",
  ].includes(code);
  const providerDelay = error && typeof error === "object"
    ? (error as { retryDelaySeconds?: unknown }).retryDelaySeconds : undefined;
  const retryDelaySeconds = retryable && Number.isSafeInteger(providerDelay)
    ? Math.min(3_600, Math.max(1, providerDelay as number)) : 30;
  return {
    code,
    message: retryable
      ? "A required companion dependency is temporarily unavailable."
      : "The local connector job failed closed; inspect the local companion log.",
    retryable,
    retryDelaySeconds,
  };
}

async function withHeartbeat<T>(
  client: CompanionClient,
  lease: Lease,
  operation: () => Promise<T>,
): Promise<T> {
  let heartbeatFailure: unknown;
  let heartbeatInFlight = false;
  const timer = setInterval(() => {
    if (heartbeatInFlight || heartbeatFailure) return;
    heartbeatInFlight = true;
    client.call("heartbeat", {
      job_id: lease.job_id, lease_token: lease.lease_token,
      progress: { stage: "connector.running", current: 0, total: 0, message: "Local connector is running." },
      lease_seconds: 120,
    }).catch((error: unknown) => { heartbeatFailure = error; })
      .finally(() => { heartbeatInFlight = false; });
  }, 30_000);
  timer.unref();
  try {
    const result = await operation();
    if (heartbeatFailure) throw heartbeatFailure;
    return result;
  } finally {
    clearInterval(timer);
  }
}

export async function runOneCompanionJob(
  client: CompanionClient,
  device: DeviceState,
  fetchImplementation: typeof fetch = fetch,
): Promise<{ state: "idle" | "completed" | "failed"; job_id?: string; job_type?: string }> {
  const lease = await client.call<Lease>("lease", {
    job_types: ["connector_browse", "connector_sync"], lease_seconds: 120,
  });
  if (!lease) return { state: "idle" };
  try {
    const contextValue = await client.call<JobContext>("context", {
      job_id: lease.job_id, lease_token: lease.lease_token,
    });
    validateContext(contextValue);
    if (contextValue.job_id !== lease.job_id || contextValue.job_type !== lease.job_type) {
      throw new Error("JOB_CONTEXT_MISMATCH");
    }
    const vaultRoot = device.roots[contextValue.local_root_id];
    const service = device.services?.[contextValue.local_root_id];
    if (contextValue.connector_type === "obsidian" && !vaultRoot) {
      throw new Error("LOCAL_ROOT_NOT_CONFIGURED");
    }
    if (contextValue.connector_type === "zotero" && (!service || service.kind !== "zotero")) {
      throw new Error("ZOTERO_SERVICE_NOT_CONFIGURED");
    }
    if (contextValue.connector_type === "google_drive") throw new Error("CONNECTOR_NOT_IMPLEMENTED_LOCALLY");
    const zotero = service?.kind === "zotero" ? new ZoteroLocalClient({
      server_id: service.server_id,
      schema_version: service.schema_version,
      api_version: 3,
    }, fetchImplementation) : undefined;
    await client.call("start", {
      job_id: lease.job_id, lease_token: lease.lease_token, lease_seconds: 120,
    });
    const result = await withHeartbeat(client, lease, async () => {
      if (contextValue.connector_type === "obsidian") {
        return contextValue.job_type === "connector_browse"
          ? browseResult(await browseObsidianVault(vaultRoot!, {
              maxFiles: boundedInteger(contextValue.query?.maximum_files, 500, 1, 500),
              maxTotalBytes: boundedInteger(
                contextValue.query?.maximum_bytes, 512 * 1024 * 1024, 1, 512 * 1024 * 1024,
              ),
            }))
          : executeObsidianSync(contextValue, vaultRoot!);
      }
      if (!zotero) throw new Error("ZOTERO_SERVICE_NOT_CONFIGURED");
      return contextValue.job_type === "connector_browse"
        ? browseResult(await zotero.browseSelectedCollections(
            contextValue.selected_remote_ids,
            boundedInteger(contextValue.query?.maximum_items, 100, 1, 100),
            boundedInteger(contextValue.query?.maximum_bytes, 900 * 1024, 1, 900 * 1024),
          ))
        : executeZoteroSync(contextValue, zotero);
    });
    await client.call("complete", {
      job_id: lease.job_id, lease_token: lease.lease_token, result,
    });
    return { state: "completed", job_id: lease.job_id, job_type: lease.job_type };
  } catch (error) {
    const failure = safeFailure(error);
    try {
      await client.call("fail", {
        job_id: lease.job_id, lease_token: lease.lease_token,
        error: { code: failure.code, message: failure.message },
        retryable: failure.retryable, retry_delay_seconds: failure.retryDelaySeconds,
      });
    } catch {
      // The lease can expire or cancellation can win. Never mask the original
      // local failure and never log capability material.
    }
    return { state: "failed", job_id: lease.job_id, job_type: lease.job_type };
  }
}
