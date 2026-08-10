import { createHash } from "node:crypto";
import type { ConnectorObject, SyncPlanItem } from "./contracts.js";

export interface LocalSyncObject {
  remote_id: string;
  local_object_type: "note" | "evidence" | "diagram" | "dossier";
  local_object_id: string;
  local_version: number;
  last_synced_local_version: number;
  last_remote_revision?: string;
  byte_size: number;
  managed_destination: boolean;
}

function compareByRemoteId(left: { remote_id: string }, right: { remote_id: string }): number {
  return left.remote_id.localeCompare(right.remote_id, "en");
}

/** Build a deterministic preview; absence becomes a tombstone record, never a deletion instruction. */
export function buildPullPlan(remote: ConnectorObject[], local: LocalSyncObject[]): SyncPlanItem[] {
  const remoteById = new Map(remote.map((item) => [item.remote_id, item]));
  const localById = new Map(local.map((item) => [item.remote_id, item]));
  const ids = [...new Set([...remoteById.keys(), ...localById.keys()])].sort();
  return ids.map<SyncPlanItem>((remoteId) => {
    const remoteItem = remoteById.get(remoteId);
    const localItem = localById.get(remoteId);
    if (!remoteItem && localItem) return {
      action: "tombstone", remote_id: remoteId,
      local_object_type: localItem.local_object_type, local_object_id: localItem.local_object_id,
      remote_revision: localItem.last_remote_revision, byte_size: 0,
      detail: {
        deletion_propagated: false,
        previous_remote_revision: localItem.last_remote_revision,
      },
    };
    if (remoteItem && !localItem) return {
      action: "add", remote_id: remoteId, remote_revision: remoteItem.remote_revision,
      byte_size: remoteItem.byte_size,
      detail: { media_type: remoteItem.media_type, ...remoteItem.detail },
    };
    if (!remoteItem || !localItem) throw new Error("unreachable sync state");
    const changedRemotely = localItem.last_remote_revision !== remoteItem.remote_revision;
    const changedLocally = localItem.local_version > localItem.last_synced_local_version;
    return {
      action: changedRemotely && changedLocally ? "conflict" : changedRemotely ? "update" : "unchanged",
      remote_id: remoteId, local_object_type: localItem.local_object_type,
      local_object_id: localItem.local_object_id, remote_revision: remoteItem.remote_revision,
      byte_size: remoteItem.byte_size,
      detail: {
        media_type: remoteItem.media_type,
        ...remoteItem.detail,
        managed_destination: localItem.managed_destination,
        previous_remote_revision: localItem.last_remote_revision,
      },
    };
  }).sort(compareByRemoteId);
}

function canonical(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter((key) => object[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("UNSUPPORTED_PLAN_VALUE");
  return serialized;
}

export function hashSyncPlan(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}
