export type ConnectorKind = "google_drive" | "obsidian" | "zotero";
export type SyncDirection = "pull" | "push";
export type SyncAction = "add" | "update" | "unchanged" | "conflict" | "tombstone";

export interface ConnectorObject {
  remote_id: string;
  remote_revision: string;
  byte_size: number;
  media_type: string;
  modified_at?: string;
  detail?: Record<string, unknown>;
}

export interface SyncPlanItem {
  action: SyncAction;
  remote_id: string;
  local_object_type?: "note" | "evidence" | "diagram" | "dossier";
  local_object_id?: string;
  remote_revision?: string;
  byte_size: number;
  detail: Record<string, unknown>;
}

export interface ConnectorCapabilities {
  connector: ConnectorKind;
  execution: "local_companion" | "server";
  selected_only: true;
  deletion_mode: "tombstone_only";
  managed_push_only: true;
}

export const GOOGLE_DRIVE_CAPABILITIES = {
  connector: "google_drive",
  execution: "server",
  selected_only: true,
  deletion_mode: "tombstone_only",
  managed_push_only: true,
  oauth_scopes: ["https://www.googleapis.com/auth/drive.file"],
  managed_folder: "Poli-Track",
  conflict_behavior: "stop",
} as const satisfies ConnectorCapabilities & Record<string, unknown>;

export const ZOTERO_CAPABILITIES = {
  connector: "zotero",
  execution: "local_companion",
  selected_only: true,
  deletion_mode: "tombstone_only",
  managed_push_only: true,
  api_version: 3,
  loopback_origin: "http://127.0.0.1:23119",
  maximum_concurrency: 4,
  managed_collection: "Poli-Track",
  conflict_behavior: "stop",
} as const satisfies ConnectorCapabilities & Record<string, unknown>;
