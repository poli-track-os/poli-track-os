import { createWriteStream } from "node:fs";
import { spawn } from "node:child_process";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { mkdir, mkdtemp, readFile, readlink, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { canonicalJson, sha256Bytes, sha256File } from "./canonical.js";
import { run } from "./process.js";

const INTEGRITY_FILE = ".poli-track-integrity.json";
const MAXIMUM_APP_TAR_BYTES = 2 * 1024 ** 3;

export async function stageReleaseApp(releaseDirectory: string, stateDirectory: string, sequence: number): Promise<string> {
  const state = resolve(stateDirectory);
  const apps = join(state, "apps");
  const sequenceKey = String(sequence).padStart(12, "0");
  let destination = join(apps, sequenceKey);
  const archivePath = join(resolve(releaseDirectory), "app-dist.tar.zst");
  const archiveSha256 = await sha256File(archivePath);
  await mkdir(apps, { recursive: true });
  const activeRepair = await activeRepairDirectory(state, apps, sequenceKey);
  if (activeRepair) {
    try {
      await verifyStagedApp(activeRepair, archiveSha256);
      return activeRepair;
    } catch {
      // Rebuild below from the signed archive; never keep serving this path as
      // the updater's selected release.
    }
  }
  try {
    if ((await readdir(destination)).length > 0) {
      await verifyStagedApp(destination, archiveSha256);
      return destination;
    }
    destination = join(apps, `${sequenceKey}-repair-${process.pid}-${Date.now()}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      destination = join(apps, `${sequenceKey}-repair-${process.pid}-${Date.now()}`);
    }
  }
  const temporary = await mkdtemp(join(apps, ".staging-"));
  const tarPath = join(temporary, "app.tar");
  try {
    await decompressBounded(archivePath, tarPath, MAXIMUM_APP_TAR_BYTES);
    const listing = await capture("tar", ["-tf", tarPath], 16 * 1024 * 1024);
    const names = listing.split("\n").filter(Boolean);
    if (!names.length || names.some((name) => name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || (name !== "app-dist" && !name.startsWith("app-dist/")))) {
      throw new Error("app archive contains an unsafe path");
    }
    const verboseListing = await capture("tar", ["--list", "--verbose", "--quoting-style=escape", "--file", tarPath], 16 * 1024 * 1024);
    if (verboseListing.split("\n").filter(Boolean).some((line) => line[0] !== "-" && line[0] !== "d")) {
      throw new Error("app archive may contain only regular files and directories");
    }
    const unpacked = join(temporary, "unpacked");
    await mkdir(unpacked);
    await run("tar", ["--extract", "--file", tarPath, "--directory", unpacked, "--strip-components=1", "--no-same-owner", "--no-same-permissions"]);
    await rm(tarPath);
    await writeFile(join(unpacked, INTEGRITY_FILE), `${canonicalJson({
      archive_sha256: archiveSha256,
      tree_sha256: await appTreeDigest(unpacked),
    })}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(unpacked, destination);
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function activeRepairDirectory(state: string, apps: string, sequenceKey: string): Promise<string | null> {
  try {
    const target = resolve(state, await readlink(join(state, "current-app")));
    const confined = relative(apps, target);
    if (confined === ".." || confined.startsWith(`..${sep}`)) throw new Error("active app link escaped node state");
    return basename(target).startsWith(`${sequenceKey}-repair-`) ? target : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function verifyStagedApp(directory: string, archiveSha256: string): Promise<void> {
  const marker = JSON.parse(await readFile(join(directory, INTEGRITY_FILE), "utf8")) as Record<string, unknown>;
  if (marker.archive_sha256 !== archiveSha256 || marker.tree_sha256 !== await appTreeDigest(directory)) {
    throw new Error("staged application integrity check failed");
  }
}

async function appTreeDigest(root: string): Promise<string> {
  const entries: Array<{ path: string; sha256: string }> = [];
  async function visit(directory: string) {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name, "en"))) {
      if (entry.name === INTEGRITY_FILE && directory === root) continue;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("staged application contains a symlink");
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) entries.push({ path: relative(root, path).split(sep).join("/"), sha256: await sha256File(path) });
      else throw new Error("staged application contains a non-regular file");
    }
  }
  await visit(root);
  return sha256Bytes(canonicalJson(entries));
}

async function decompressBounded(input: string, output: string, maximumBytes: number): Promise<void> {
  const child = spawn("zstd", ["-dc", "--", input], { stdio: ["ignore", "pipe", "pipe"] });
  let bytes = 0;
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-16_384); });
  const completion = new Promise<number | null>((resolveCompletion, reject) => {
    child.on("error", reject);
    child.on("close", resolveCompletion);
  });
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > maximumBytes ? new Error("application archive exceeds its decompressed size limit") : null, chunk);
    },
  });
  try {
    await pipeline(child.stdout, limiter, createWriteStream(output, { flags: "wx", mode: 0o600 }));
    const code = await completion;
    if (code !== 0) throw new Error(`zstd decompression failed (${code}): ${stderr}`);
  } catch (error) {
    child.kill("SIGKILL");
    await completion.catch(() => undefined);
    throw error;
  }
}

export async function activateReleaseApp(stateDirectory: string, appDirectory: string): Promise<void> {
  const state = resolve(stateDirectory);
  const current = join(state, "current-app");
  const temporary = join(state, `.current-app-${process.pid}-${Date.now()}`);
  const target = relative(state, resolve(appDirectory));
  if (!target || target === ".." || target.startsWith(`..${sep}`)) throw new Error("app directory is outside node state");
  try {
    await symlink(target, temporary, "dir");
    await rename(temporary, current);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function capture(command: string, args: string[], maximum: number): Promise<string> {
  return new Promise<string>((resolveCapture, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maximum) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-16_384); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 && bytes <= maximum ? resolveCapture(Buffer.concat(chunks).toString("utf8")) : reject(new Error(`${command} listing failed (${code}): ${stderr}`)));
  });
}
