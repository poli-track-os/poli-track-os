import { constants } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Updater } from "tuf-js";
import { canonicalJson, sha256File, unixFsCid } from "./canonical.js";
import { SafeCurlFetcher } from "./fetcher.js";
import { verifyReleaseDirectory } from "./release-verifier.js";
import { latestPointerSchema, releaseManifestSchema, type ReleaseManifest } from "./spec.js";

type UpdateOptions = {
  metadataBaseUrl: string;
  targetBaseUrl: string;
  stateDir: string;
  bootstrapRoot: string;
  torSocksUrl?: string;
  nodeVersion: string;
};

export type DownloadedRelease = { directory: string; manifest: ReleaseManifest };

export async function downloadVerifiedRelease(options: UpdateOptions): Promise<DownloadedRelease | null> {
  validateBaseUrl(options.metadataBaseUrl, options.torSocksUrl);
  validateBaseUrl(options.targetBaseUrl, options.torSocksUrl);
  const stateDir = resolve(options.stateDir);
  const metadataDir = join(stateDir, "metadata");
  const targetDir = join(stateDir, "targets");
  await mkdir(metadataDir, { recursive: true });
  await mkdir(targetDir, { recursive: true });
  try {
    await copyFile(options.bootstrapRoot, join(metadataDir, "root.json"), constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const updater = new Updater({
    metadataDir,
    metadataBaseUrl: ensureTrailingSlash(options.metadataBaseUrl),
    targetDir,
    targetBaseUrl: ensureTrailingSlash(options.targetBaseUrl),
    fetcher: new SafeCurlFetcher(options.torSocksUrl),
    config: {
      rootMaxLength: 512 * 1024,
      timestampMaxLength: 128 * 1024,
      snapshotMaxLength: 2 * 1024 * 1024,
      targetsMaxLength: 8 * 1024 * 1024,
      maxRootRotations: 32,
      maxDelegations: 32,
      fetchTimeout: 120_000,
      fetchRetries: 2,
    },
  });
  await updater.refresh();
  const latestInfo = await updater.getTargetInfo("releases/latest.json");
  if (!latestInfo) throw new Error("TUF targets do not contain releases/latest.json");
  const latestPath = await updater.downloadTarget(latestInfo, join(targetDir, "latest.json"));
  const latest = latestPointerSchema.parse(JSON.parse(await readFile(latestPath, "utf8")));
  const current = await readCurrentState(stateDir);
  if (current && latest.release_sequence <= current.release_sequence) return null;
  const manifestInfo = await updater.getTargetInfo(latest.release_target);
  if (!manifestInfo) throw new Error(`TUF targets do not contain ${latest.release_target}`);
  const releaseDirectory = join(stateDir, "downloads", String(latest.release_sequence).padStart(12, "0"));
  await mkdir(releaseDirectory, { recursive: true });
  const manifestPath = await updater.downloadTarget(manifestInfo, join(releaseDirectory, "release.json"));
  const manifest = releaseManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
  if (manifest.release_sequence !== latest.release_sequence) throw new Error("latest pointer and release sequence differ");
  validateReleaseForInstall(manifest, current, options.nodeVersion);

  const prefix = dirname(latest.release_target);
  for (const artifact of manifest.artifacts) {
    const targetPath = `${prefix}/${artifact.path}`;
    const info = await updater.getTargetInfo(targetPath);
    if (!info) throw new Error(`artifact is absent from signed TUF targets: ${targetPath}`);
    const local = join(releaseDirectory, artifact.path);
    await mkdir(dirname(local), { recursive: true });
    await updater.downloadTarget(info, local);
    if ((await stat(local)).size !== artifact.size_bytes || await sha256File(local) !== artifact.sha256 || await unixFsCid(local) !== artifact.cid) {
      throw new Error(`artifact verification failed: ${artifact.path}`);
    }
  }
  await verifyReleaseDirectory(releaseDirectory, manifest);
  return { directory: releaseDirectory, manifest };
}

export async function writeCurrentState(stateDir: string, manifest: ReleaseManifest): Promise<void> {
  const target = join(resolve(stateDir), "current-release.json");
  const temporary = `${target}.tmp`;
  await writeFile(temporary, `${canonicalJson({
    release_sequence: manifest.release_sequence,
    release_content_cid: manifest.release_content_cid,
    schema_version: manifest.schema_version,
    installed_at: new Date().toISOString(),
  })}\n`, { mode: 0o600 });
  await import("node:fs/promises").then(({ rename }) => rename(temporary, target));
}

async function readCurrentState(stateDir: string): Promise<{ release_sequence: number; release_content_cid: string } | null> {
  try {
    const value = JSON.parse(await readFile(join(resolve(stateDir), "current-release.json"), "utf8"));
    if (!Number.isSafeInteger(value.release_sequence) || typeof value.release_content_cid !== "string") throw new Error("invalid local release state");
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function validateBaseUrl(raw: string, torSocksUrl?: string) {
  const url = new URL(raw);
  const onion = url.protocol === "http:" && url.hostname.endsWith(".onion");
  if ((!onion && url.protocol !== "https:") || url.username || url.password) throw new Error("TUF URLs must use HTTPS or an HTTP onion service without credentials");
  if (onion && !torSocksUrl) throw new Error("onion TUF URL requires TOR_SOCKS_URL");
}

function ensureTrailingSlash(value: string): string { return value.endsWith("/") ? value : `${value}/`; }

function compareSemver(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0);
  }
  return 0;
}

export function validateReleaseForInstall(
  manifest: ReleaseManifest,
  current: { release_sequence: number; release_content_cid: string } | null,
  nodeVersion: string,
  referenceTime = Date.now(),
): void {
  if (new Date(manifest.expires_at).getTime() <= referenceTime) throw new Error("release manifest expired");
  if (compareSemver(nodeVersion, manifest.minimum_node_version) < 0) throw new Error(`node ${nodeVersion} is below required ${manifest.minimum_node_version}`);
  if (current && manifest.release_sequence <= current.release_sequence) throw new Error("release rollback or replay rejected");
  if (current && manifest.previous_release_cid !== current.release_content_cid) throw new Error("release chain does not extend the current verified release");
  if (!current && manifest.release_sequence > 1 && !manifest.previous_release_cid) throw new Error("non-genesis release is missing its previous release CID");
}
