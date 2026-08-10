import { constants as fsConstants } from "node:fs";
import { chmod, chown, lstat, open, readFile, readdir, rename, rm, statfs } from "node:fs/promises";
import path from "node:path";
import { parseWorkerJobTypes } from "./config.js";

const TMPFS_MAGIC = 0x0102_1994n;
const MAXIMUM_SECRET_BYTES = 16_384;

function secretNames(): string[] {
  const jobTypes = parseWorkerJobTypes(process.env.WORKER_JOB_TYPES);
  const names = new Set(["worker_database_url"]);
  if (jobTypes.includes("evidence_verify")) names.add("supabase_service_role_key");
  if (jobTypes.includes("evidence_verify") || jobTypes.includes("connector_browse")) names.add("vault_token");
  if (jobTypes.includes("connector_browse")) {
    names.add("google_drive_client_id");
    names.add("google_drive_client_secret");
  }
  return [...names];
}

type PrepareSecretOptions = {
  sourceDirectory?: string;
  outputDirectory?: string;
  ownerUid?: number;
  ownerGid?: number;
};

function normalizedSecret(bytes: Buffer): Buffer {
  let value: string;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  } catch {
    throw new Error("INVALID_RUNTIME_SECRET");
  }
  if (!value || value.length > MAXIMUM_SECRET_BYTES || /[\r\n]/.test(value)) {
    throw new Error("INVALID_RUNTIME_SECRET");
  }
  return Buffer.from(value, "utf8");
}

async function writeRuntimeSecret(
  outputDirectory: string,
  name: string,
  value: Buffer,
  ownerUid: number,
  ownerGid: number,
): Promise<void> {
  const target = path.join(outputDirectory, name);
  const temporary = path.join(outputDirectory, `.${name}.${process.pid}.tmp`);
  const handle = await open(temporary, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o400);
  try {
    await handle.writeFile(value);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await chown(temporary, ownerUid, ownerGid);
    await chmod(temporary, 0o400);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function prepareRuntimeSecrets(options: PrepareSecretOptions = {}): Promise<number> {
  const sourceDirectory = path.resolve(options.sourceDirectory ?? "/run/secrets");
  const outputDirectory = path.resolve(options.outputDirectory ?? "/run/worker-secrets");
  const ownerUid = options.ownerUid ?? 1000;
  const ownerGid = options.ownerGid ?? 1000;
  if (!Number.isSafeInteger(ownerUid) || ownerUid < 1 || !Number.isSafeInteger(ownerGid) || ownerGid < 1) {
    throw new Error("INVALID_RUNTIME_SECRET_OWNER");
  }
  const filesystem = await statfs(outputDirectory, { bigint: true });
  if (filesystem.type !== TMPFS_MAGIC) throw new Error("RUNTIME_SECRETS_NOT_TMPFS");
  const names = secretNames();

  const existing = await readdir(outputDirectory);
  for (const entry of existing) {
    if (names.includes(entry)) continue;
    if (/^\.(worker_database_url|supabase_service_role_key|vault_token|google_drive_client_id|google_drive_client_secret)\.[0-9]+\.tmp$/.test(entry)) {
      await rm(path.join(outputDirectory, entry), { force: true });
      continue;
    }
    throw new Error("UNEXPECTED_RUNTIME_SECRET_FILE");
  }

  for (const name of names) {
    const source = path.join(sourceDirectory, name);
    const metadata = await lstat(source);
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > MAXIMUM_SECRET_BYTES) {
      throw new Error("INVALID_RUNTIME_SECRET");
    }
    const sourceBytes = await readFile(source);
    let value: Buffer | undefined;
    try {
      value = normalizedSecret(sourceBytes);
      await writeRuntimeSecret(outputDirectory, name, value, ownerUid, ownerGid);
    } finally {
      sourceBytes.fill(0);
      value?.fill(0);
    }
  }
  const directory = await open(outputDirectory, fsConstants.O_RDONLY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
  return names.length;
}

export async function checkRuntimeSecrets(options: Omit<PrepareSecretOptions, "sourceDirectory"> = {}): Promise<void> {
  const outputDirectory = path.resolve(options.outputDirectory ?? "/run/worker-secrets");
  const ownerUid = options.ownerUid ?? 1000;
  const ownerGid = options.ownerGid ?? 1000;
  const filesystem = await statfs(outputDirectory, { bigint: true });
  if (filesystem.type !== TMPFS_MAGIC) throw new Error("RUNTIME_SECRETS_NOT_TMPFS");
  const entries = (await readdir(outputDirectory)).sort();
  const expected = secretNames().sort();
  if (entries.length !== expected.length || entries.some((entry, index) => entry !== expected[index])) {
    throw new Error("INVALID_RUNTIME_SECRET_SET");
  }
  for (const name of expected) {
    const target = path.join(outputDirectory, name);
    const metadata = await lstat(target);
    if (!metadata.isFile() || metadata.uid !== ownerUid || metadata.gid !== ownerGid
        || (metadata.mode & 0o777) !== 0o400 || metadata.size < 1 || metadata.size > MAXIMUM_SECRET_BYTES) {
      throw new Error("INVALID_RUNTIME_SECRET");
    }
    const bytes = await readFile(target);
    let normalized: Buffer | undefined;
    try {
      normalized = normalizedSecret(bytes);
      if (!normalized.equals(bytes)) throw new Error("INVALID_RUNTIME_SECRET");
    } finally {
      bytes.fill(0);
      normalized?.fill(0);
    }
  }
}
