import { constants as fsConstants, createReadStream } from "node:fs";
import { link, lstat, mkdir, open, opendir, readFile, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { ConnectorObject } from "./contracts.js";

const ALLOWED_EXTENSIONS = new Set([".md", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".csv", ".json"]);
const MIME_BY_EXTENSION: Record<string, string> = {
  ".md": "text/markdown", ".pdf": "application/pdf", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".csv": "text/csv", ".json": "application/json",
};

export interface ObsidianBrowseOptions {
  maxFiles?: number;
  maxTotalBytes?: number;
}

export function normalizeVaultRelativePath(relativePath: string): string {
  if (!relativePath || relativePath.includes("\0") || relativePath.includes("\\") ||
      path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error("UNSAFE_VAULT_PATH");
  }
  const segments = relativePath.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." ||
      segment.startsWith(".") || segment.toLowerCase() === ".obsidian")) {
    throw new Error("UNSAFE_VAULT_PATH");
  }
  const normalized = path.posix.normalize(relativePath);
  if (normalized !== relativePath) throw new Error("UNSAFE_VAULT_PATH");
  return normalized;
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

async function hashNoFollow(filePath: string, maximumBytes: number): Promise<{ digest: string; size: number }> {
  const handle = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maximumBytes) throw new Error("UNSUPPORTED_OR_OVERSIZED_FILE");
    const hash = createHash("sha256");
    const stream = createReadStream("", { fd: handle.fd, autoClose: false });
    for await (const chunk of stream) hash.update(chunk as Buffer);
    return { digest: hash.digest("hex"), size: stat.size };
  } finally {
    await handle.close();
  }
}

export async function browseObsidianVault(
  vaultRoot: string,
  options: ObsidianBrowseOptions = {},
): Promise<ConnectorObject[]> {
  const root = await realpath(vaultRoot);
  const maxFiles = options.maxFiles ?? 500;
  const maxTotalBytes = options.maxTotalBytes ?? 512 * 1024 * 1024;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 500
      || !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1
      || maxTotalBytes > 512 * 1024 * 1024) {
    throw new Error("INVALID_VAULT_BROWSE_BOUND");
  }
  const result: ConnectorObject[] = [];
  let totalBytes = 0;
  let directoryCount = 0;

  async function walk(directory: string, depth: number): Promise<void> {
    directoryCount += 1;
    if (depth > 32 || directoryCount > 2_000) throw new Error("VAULT_DIRECTORY_LIMIT_EXCEEDED");
    const dir = await opendir(directory);
    for await (const entry of dir) {
      if (entry.name.startsWith(".")) continue;
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      normalizeVaultRelativePath(relative);
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (!isWithin(root, absolute)) throw new Error("VAULT_ROOT_ESCAPE");
        await walk(absolute, depth + 1);
        continue;
      }
      const extension = path.extname(entry.name).toLowerCase();
      if (!stat.isFile() || !ALLOWED_EXTENSIONS.has(extension)) continue;
      if (result.length >= maxFiles) throw new Error("VAULT_FILE_LIMIT_EXCEEDED");
      const hashed = await hashNoFollow(absolute, maxTotalBytes - totalBytes);
      totalBytes += hashed.size;
      if (totalBytes > maxTotalBytes) throw new Error("VAULT_BYTE_LIMIT_EXCEEDED");
      result.push({
        remote_id: relative, remote_revision: hashed.digest, byte_size: hashed.size,
        media_type: MIME_BY_EXTENSION[extension], modified_at: stat.mtime.toISOString(),
      });
    }
  }
  await walk(root, 0);
  return result.sort((left, right) => left.remote_id.localeCompare(right.remote_id, "en"));
}

async function ensureManagedParents(root: string, relativeTarget: string): Promise<string> {
  const segments = normalizeVaultRelativePath(relativeTarget).split("/");
  let current = root;
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("UNSAFE_VAULT_PARENT");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(current, { mode: 0o700 });
    }
  }
  const parent = await realpath(path.dirname(path.join(root, relativeTarget)));
  if (!isWithin(root, parent)) throw new Error("VAULT_ROOT_ESCAPE");
  return path.join(root, relativeTarget);
}

export async function writeManagedMarkdown(options: {
  vaultRoot: string;
  investigationSlug: string;
  relativeName: string;
  stableId: string;
  body: string;
  expectedRevision?: string;
}): Promise<ConnectorObject> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(options.investigationSlug)) throw new Error("INVALID_INVESTIGATION_SLUG");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.stableId)
      || options.expectedRevision !== undefined && !/^[0-9a-f]{64}$/.test(options.expectedRevision)
      || Buffer.byteLength(options.body, "utf8") > 1024 * 1024) {
    throw new Error("INVALID_MANAGED_NOTE");
  }
  const leaf = normalizeVaultRelativePath(options.relativeName);
  if (path.posix.extname(leaf).toLowerCase() !== ".md") throw new Error("MANAGED_NOTE_MUST_BE_MARKDOWN");
  const managedRelative = `Poli-Track/${options.investigationSlug}/${leaf}`;
  const root = await realpath(options.vaultRoot);
  const target = await ensureManagedParents(root, managedRelative);
  const lockPath = path.join(path.dirname(target), `.${path.basename(target)}.poli-track-lock`);
  try {
    await mkdir(lockPath, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("MANAGED_WRITE_BUSY");
    throw error;
  }
  const content = `---\npoli_track_id: ${JSON.stringify(options.stableId)}\nmanaged_by: poli-track\n---\n\n${options.body}`;
  const desiredDigest = createHash("sha256").update(content, "utf8").digest("hex");
  try {
    let targetExisted = false;
    try {
      const current = await hashNoFollow(target, 16 * 1024 * 1024);
      targetExisted = true;
      if (current.digest === desiredDigest) {
        return {
          remote_id: managedRelative, remote_revision: current.digest,
          byte_size: current.size, media_type: "text/markdown",
        };
      }
      if (!options.expectedRevision || current.digest !== options.expectedRevision) {
        throw new Error("REVISION_CONFLICT");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (options.expectedRevision) throw new Error("REVISION_CONFLICT");
    }

    const temp = `${target}.tmp-${process.pid}-${randomUUID()}`;
    const handle = await open(
      temp,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0),
      0o600,
    );
    let tempExists = true;
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      if (targetExisted) {
        const current = await hashNoFollow(target, 16 * 1024 * 1024);
        if (current.digest === desiredDigest) {
          return {
            remote_id: managedRelative, remote_revision: current.digest,
            byte_size: current.size, media_type: "text/markdown",
          };
        }
        if (current.digest !== options.expectedRevision) throw new Error("REVISION_CONFLICT");
        await rename(temp, target);
        tempExists = false;
      } else {
        try {
          await link(temp, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const current = await hashNoFollow(target, 16 * 1024 * 1024);
          if (current.digest !== desiredDigest) throw new Error("REVISION_CONFLICT");
          return {
            remote_id: managedRelative, remote_revision: current.digest,
            byte_size: current.size, media_type: "text/markdown",
          };
        }
        await unlink(temp);
        tempExists = false;
      }
      const directoryHandle = await open(path.dirname(target), fsConstants.O_RDONLY);
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    } finally {
      await handle.close().catch(() => undefined);
      if (tempExists) await unlink(temp).catch(() => undefined);
    }
    const final = await hashNoFollow(target, 16 * 1024 * 1024);
    if (final.digest !== desiredDigest) throw new Error("MANAGED_WRITE_VERIFICATION_FAILED");
    return {
      remote_id: managedRelative, remote_revision: final.digest,
      byte_size: final.size, media_type: "text/markdown",
    };
  } finally {
    await rmdir(lockPath);
  }
}

export async function readVaultMarkdown(options: {
  vaultRoot: string;
  relativePath: string;
  maximumBytes?: number;
}): Promise<{ content: string; remoteRevision: string; byteSize: number }> {
  const relative = normalizeVaultRelativePath(options.relativePath);
  if (path.posix.extname(relative).toLowerCase() !== ".md") {
    throw new Error("PULL_REQUIRES_EVIDENCE_PIPELINE");
  }
  const maximum = options.maximumBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 1024 * 1024) {
    throw new Error("INVALID_MARKDOWN_SIZE_BOUND");
  }
  const root = await realpath(options.vaultRoot);
  const candidate = path.join(root, ...relative.split("/"));
  const parent = await realpath(path.dirname(candidate));
  if (!isWithin(root, parent)) throw new Error("VAULT_ROOT_ESCAPE");
  const hashed = await hashNoFollow(candidate, maximum);
  const handle = await open(candidate, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    const bytes = await readFile(handle);
    const after = await handle.stat();
    if (!before.isFile() || bytes.byteLength !== hashed.size
        || createHash("sha256").update(bytes).digest("hex") !== hashed.digest
        || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error("VAULT_FILE_CHANGED_DURING_READ");
    }
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { content, remoteRevision: hashed.digest, byteSize: hashed.size };
  } finally {
    await handle.close();
  }
}
