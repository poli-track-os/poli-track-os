import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ANALYSIS_JOB_TYPES, isWorkerIdentity, type WorkerJobType } from "./contracts.js";

function integer(name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`INVALID_${name}`);
  }
  return value;
}

function isLoopbackHost(hostname: string): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
}

function isHttpsOrLoopbackHttp(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
}

async function secret(name: string): Promise<string> {
  const file = process.env[`${name}_FILE`];
  const inline = process.env[name];
  if ((file ? 1 : 0) + (inline ? 1 : 0) !== 1) throw new Error(`CONFIGURE_EXACTLY_ONE_${name}_SOURCE`);
  const value = file ? await readFile(file, "utf8") : inline;
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > 16_384 || /[\r\n]/.test(trimmed)) throw new Error(`INVALID_${name}`);
  return trimmed;
}

export type WorkerConfig = {
  databaseUrl: string;
  workerIdentity: string;
  leaseSeconds: number;
  heartbeatSeconds: number;
  pollMilliseconds: number;
  jobTypes: WorkerJobType[];
  vault?: {
    address: URL;
    token: string;
    namespace?: string;
  };
  evidence?: {
    supabaseUrl: URL;
    supabaseServiceRoleKey: string;
    vaultTransitMount: string;
    vaultTransitKey: string;
    clamavSocketPath: string;
    temporaryRoot: string;
    maximumIndexBytes: number;
    parserVersion: string;
  };
  googleDrive?: {
    clientId: string;
    clientSecret: string;
    vaultKvMount: string;
    notificationUrl: URL;
  };
};

export function parseWorkerJobTypes(raw = "evidence_verify"): WorkerConfig["jobTypes"] {
  const jobTypes = raw.split(",").map((value) => value.trim()) as WorkerConfig["jobTypes"];
  const supportedJobTypes = new Set([
    "evidence_verify", "connector_browse", "connector_sync", "connector_watch_renew",
    ...ANALYSIS_JOB_TYPES,
  ]);
  if (jobTypes.length < 1 || jobTypes.length > 10 || new Set(jobTypes).size !== jobTypes.length
      || jobTypes.some((value) => !supportedJobTypes.has(value))) {
    throw new Error("INVALID_WORKER_JOB_TYPES");
  }
  const driveJobCount = ["connector_browse", "connector_sync", "connector_watch_renew"]
    .filter((jobType) => jobTypes.includes(jobType as WorkerConfig["jobTypes"][number])).length;
  if (driveJobCount !== 0 && driveJobCount !== 3) {
    throw new Error("DRIVE_WORKER_REQUIRES_BROWSE_SYNC_AND_WATCH");
  }
  return jobTypes;
}

export async function loadConfig(): Promise<WorkerConfig> {
  const databaseUrl = await secret("WORKER_DATABASE_URL");
  let database: URL;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw new Error("INVALID_WORKER_DATABASE_URL");
  }
  const sslModes = database.searchParams.getAll("sslmode");
  if (!/^postgres(?:ql)?:$/.test(database.protocol) || !database.hostname
      || !database.username || database.hash
      || (!isLoopbackHost(database.hostname)
        && (sslModes.length !== 1 || sslModes[0] !== "verify-full"))) {
    throw new Error("INVALID_WORKER_DATABASE_URL");
  }
  const workerIdentity = process.env.WORKER_IDENTITY ?? `${os.hostname()}:newsroom`;
  if (!isWorkerIdentity(workerIdentity)) throw new Error("INVALID_WORKER_IDENTITY");
  const jobTypes = parseWorkerJobTypes(process.env.WORKER_JOB_TYPES);
  const evidenceEnabled = jobTypes.includes("evidence_verify");
  const driveEnabled = jobTypes.includes("connector_browse");
  const vaultEnabled = evidenceEnabled || driveEnabled;
  const leaseSeconds = integer("WORKER_LEASE_SECONDS", 60, 15, 300);
  const heartbeatSeconds = integer("WORKER_HEARTBEAT_SECONDS", 20, 5, 120);
  if (heartbeatSeconds * 2 >= leaseSeconds) throw new Error("WORKER_HEARTBEAT_MUST_BE_LESS_THAN_HALF_LEASE");
  let vault: WorkerConfig["vault"];
  if (vaultEnabled) {
    let address: URL;
    try {
      address = new URL(process.env.VAULT_ADDR ?? "");
    } catch {
      throw new Error("INVALID_VAULT_ADDR");
    }
    if (!isHttpsOrLoopbackHttp(address)
        || address.username || address.password || address.search || address.hash
        || !["", "/"].includes(address.pathname)) {
      throw new Error("INVALID_VAULT_ADDR");
    }
    const namespace = process.env.VAULT_NAMESPACE || undefined;
    if (namespace && (namespace.length > 256 || /[\r\n\0]/.test(namespace))) {
      throw new Error("INVALID_VAULT_NAMESPACE");
    }
    vault = { address, token: await secret("VAULT_TOKEN"), ...(namespace ? { namespace } : {}) };
  }
  let evidence: WorkerConfig["evidence"];
  if (evidenceEnabled) {
    let supabaseUrl: URL;
    try {
      supabaseUrl = new URL(process.env.SUPABASE_URL ?? "");
    } catch {
      throw new Error("INVALID_SUPABASE_URL");
    }
    if (!isHttpsOrLoopbackHttp(supabaseUrl)
        || supabaseUrl.username || supabaseUrl.password || supabaseUrl.search || supabaseUrl.hash
        || !["", "/"].includes(supabaseUrl.pathname)) {
      throw new Error("INVALID_SUPABASE_URL");
    }
    const temporaryRootInput = process.env.WORKER_TMP_DIR ?? "/run/newsroom-worker";
    if (!path.isAbsolute(temporaryRootInput) || temporaryRootInput.includes("\0")) {
      throw new Error("INVALID_WORKER_TMP_DIR");
    }
    const temporaryRoot = path.resolve(temporaryRootInput);
    if (temporaryRoot === path.parse(temporaryRoot).root) throw new Error("INVALID_WORKER_TMP_DIR");
    const vaultTransitMount = process.env.VAULT_TRANSIT_MOUNT ?? "transit";
    const vaultTransitKey = process.env.VAULT_TRANSIT_KEY ?? "newsroom-evidence";
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(vaultTransitMount)) throw new Error("INVALID_VAULT_TRANSIT_MOUNT");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(vaultTransitKey)) throw new Error("INVALID_VAULT_TRANSIT_KEY");
    const clamavSocketInput = process.env.CLAMAV_SOCKET ?? "/run/clamav/clamd.sock";
    if (!path.isAbsolute(clamavSocketInput) || clamavSocketInput.includes("\0")) {
      throw new Error("INVALID_CLAMAV_SOCKET");
    }
    const clamavSocketPath = path.resolve(clamavSocketInput);
    if (clamavSocketPath === path.parse(clamavSocketPath).root) throw new Error("INVALID_CLAMAV_SOCKET");
    const parserVersion = process.env.WORKER_PARSER_VERSION ?? "plain-text-v1";
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(parserVersion)) throw new Error("INVALID_WORKER_PARSER_VERSION");
    evidence = {
      supabaseUrl,
      supabaseServiceRoleKey: await secret("SUPABASE_SERVICE_ROLE_KEY"),
      vaultTransitMount,
      vaultTransitKey,
      clamavSocketPath,
      temporaryRoot,
      maximumIndexBytes: integer("WORKER_MAX_INDEX_BYTES", 52_428_800, 1_024, 1_073_741_824),
      parserVersion,
    };
  }
  let googleDrive: WorkerConfig["googleDrive"];
  if (driveEnabled) {
    const clientId = await secret("GOOGLE_DRIVE_CLIENT_ID");
    const clientSecret = await secret("GOOGLE_DRIVE_CLIENT_SECRET");
    const vaultKvMount = process.env.VAULT_KV_MOUNT ?? "secret";
    let notificationUrl: URL;
    try {
      notificationUrl = new URL(process.env.GOOGLE_DRIVE_NOTIFICATION_URL ?? "");
    } catch {
      throw new Error("INVALID_GOOGLE_DRIVE_NOTIFICATION_URL");
    }
    if (clientId.length < 8 || clientId.length > 512 || /[\s\0]/.test(clientId)
        || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(vaultKvMount)
        || notificationUrl.protocol !== "https:" || notificationUrl.username || notificationUrl.password
        || notificationUrl.search || notificationUrl.hash || notificationUrl.pathname === "/"
        || notificationUrl.pathname.length > 1024) {
      throw new Error("INVALID_GOOGLE_DRIVE_CONFIGURATION");
    }
    googleDrive = { clientId, clientSecret, vaultKvMount, notificationUrl };
  }
  return {
    databaseUrl,
    workerIdentity,
    leaseSeconds,
    heartbeatSeconds,
    pollMilliseconds: integer("WORKER_POLL_MS", 2_000, 250, 60_000),
    jobTypes,
    ...(vault ? { vault } : {}),
    ...(evidence ? { evidence } : {}),
    ...(googleDrive ? { googleDrive } : {}),
  };
}
