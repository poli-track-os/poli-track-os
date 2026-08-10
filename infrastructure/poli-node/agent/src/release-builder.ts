import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { canonicalJson, readCanonicalJson, sha256Bytes, sha256File, unixFsCid, unixFsCidForBytes } from "./canonical.js";
import { run } from "./process.js";
import { PUBLIC_TABLE_SET, releaseManifestSchema, schemaManifestSchema, type ReleaseManifest } from "./spec.js";

type BuildOptions = {
  sourceDir: string;
  outputDir: string;
  sequence: number;
  previousReleaseCid: string | null;
  createdAt: string;
  expiresAt: string;
  minimumNodeVersion: string;
  publicationPolicySha256: string;
  auditTransparencyRoot: string;
  mirrors: Array<{ url: string; kind: "https" | "onion" }>;
};

type LicenseManifest = {
  format: "poli-track-public-licenses-v1";
  sources: Array<Record<string, unknown>>;
  public_evidence: Array<{ path: string; redistribution_status: "allowed"; license: string; source_uri: string }>;
};

const mediaTypes: Record<string, string> = {
  ".json": "application/json",
  ".zst": "application/zstd",
  ".car": "application/vnd.ipld.car",
};

export async function buildPublicRelease(options: BuildOptions): Promise<ReleaseManifest> {
  if (!Number.isSafeInteger(options.sequence) || options.sequence < 1) throw new Error("release sequence must be a positive safe integer");
  const sourceDir = resolve(options.sourceDir);
  const outputDir = resolve(options.outputDir);
  if (sourceDir === outputDir || outputDir.startsWith(`${sourceDir}${sep}`)) throw new Error("output directory must not overlap source input");
  await assertNewDirectory(outputDir);
  await mkdir(join(outputDir, "tables"), { recursive: true });
  await mkdir(join(outputDir, "public-evidence"), { recursive: true });

  const schema = schemaManifestSchema.parse(await readCanonicalJson(join(sourceDir, "schema-version.json")));
  const licenses = validateLicenses(await readCanonicalJson(join(sourceDir, "licenses.json")));
  const corrections = await readCanonicalJson(join(sourceDir, "corrections.json"));
  await writeCanonical(join(outputDir, "schema-version.json"), schema);
  await writeCanonical(join(outputDir, "licenses.json"), licenses);
  await writeCanonical(join(outputDir, "corrections.json"), corrections);

  const tableFiles = (await readdir(join(sourceDir, "tables"))).filter((name) => name.endsWith(".jsonl")).sort();
  const expected = [...schema.tables.map((table) => `${table.name}.jsonl`)].sort();
  if (canonicalJson(tableFiles) !== canonicalJson(expected)) throw new Error("table files must exactly match the signed schema allowlist");
  for (const filename of tableFiles) {
    const table = filename.slice(0, -".jsonl".length);
    if (!PUBLIC_TABLE_SET.has(table)) throw new Error(`private or unknown table rejected: ${table}`);
    const input = join(sourceDir, "tables", filename);
    await validateSortedJsonLines(input);
    await run("zstd", ["--quiet", "--force", "-19", "-T1", input, "-o", join(outputDir, "tables", `${filename}.zst`)]);
  }

  const appSource = join(sourceDir, "app-dist");
  const appFiles = await listFiles(appSource);
  if (!appFiles.some((file) => relative(appSource, file) === "index.html")) throw new Error("app-dist must contain index.html");
  const appTar = join(outputDir, "app-dist.tar");
  await run("tar", [
    "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner",
    "--format=ustar", "-cf", appTar, "-C", sourceDir, "app-dist",
  ]);
  await run("zstd", ["--quiet", "--force", "-19", "-T1", appTar, "-o", `${appTar}.zst`]);
  await rm(appTar);

  for (const evidence of licenses.public_evidence) {
    const input = confinedPath(join(sourceDir, "public-evidence"), evidence.path);
    if (!evidence.path.endsWith(".car")) throw new Error("public evidence must be a CAR archive");
    const target = confinedPath(join(outputDir, "public-evidence"), evidence.path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(input, target);
  }

  const files = await listFiles(outputDir);
  const artifacts: ReleaseManifest["artifacts"] = [];
  for (const file of files) {
    const artifactPath = relative(outputDir, file).split(sep).join("/");
    const fileStat = await stat(file);
    const tableMatch = /^tables\/(.+)\.jsonl\.zst$/.exec(artifactPath);
    artifacts.push({
      path: artifactPath,
      sha256: await sha256File(file),
      size_bytes: fileStat.size,
      row_count: tableMatch ? await countLines(join(sourceDir, "tables", `${tableMatch[1]}.jsonl`)) : null,
      cid: await unixFsCid(file),
      media_type: artifactPath === "app-dist.tar.zst" ? "application/zstd" : mediaTypes[artifactPath.slice(artifactPath.lastIndexOf("."))] ?? "application/octet-stream",
    });
  }
  artifacts.sort((left, right) => left.path.localeCompare(right.path, "en"));
  const contentDescriptor = new TextEncoder().encode(`${canonicalJson(artifacts)}\n`);
  const release: ReleaseManifest = releaseManifestSchema.parse({
    format: "poli-track-public-release-v1",
    release_sequence: options.sequence,
    release_content_cid: await unixFsCidForBytes(contentDescriptor),
    previous_release_cid: options.previousReleaseCid,
    schema_version: schema.schema_version,
    minimum_node_version: options.minimumNodeVersion,
    cid_profile: { cid_version: 1, hash: "sha2-256", raw_leaves: true, chunker: "size-262144", layout: "balanced-174" },
    publication_policy_sha256: options.publicationPolicySha256,
    source_licenses_sha256: sha256Bytes(`${canonicalJson(licenses)}\n`),
    audit_transparency_root: options.auditTransparencyRoot,
    created_at: options.createdAt,
    expires_at: options.expiresAt,
    mirrors: options.mirrors,
    artifacts,
    public_evidence: { included_count: licenses.public_evidence.length, policy: "redistribution-allowed-only" },
  });
  await writeCanonical(join(outputDir, "release.json"), release);
  return release;
}

export async function stageTufTargets(releaseDir: string, targetsDir: string): Promise<string> {
  const release = releaseManifestSchema.parse(await readCanonicalJson(join(releaseDir, "release.json")));
  const sequence = String(release.release_sequence).padStart(12, "0");
  const destination = join(resolve(targetsDir), "releases", sequence);
  await assertNewDirectory(destination);
  await mkdir(destination, { recursive: true });
  for (const file of await listFiles(resolve(releaseDir))) {
    const rel = relative(resolve(releaseDir), file);
    const target = join(destination, rel);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(file, target);
  }
  const latest = { release_sequence: release.release_sequence, release_target: `releases/${sequence}/release.json` };
  const latestPath = join(resolve(targetsDir), "releases", "latest.json");
  const latestTemporary = `${latestPath}.tmp-${process.pid}`;
  await writeCanonical(latestTemporary, latest);
  await rename(latestTemporary, latestPath);
  return destination;
}

async function validateSortedJsonLines(path: string): Promise<void> {
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let previous: string | null = null;
  let number = 0;
  for await (const line of lines) {
    number += 1;
    if (!line) throw new Error(`${basename(path)}:${number} empty JSONL rows are forbidden`);
    const parsed = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${basename(path)}:${number} is not a JSON object`);
    if (previous !== null && Buffer.compare(Buffer.from(previous), Buffer.from(line)) > 0) throw new Error(`${basename(path)} is not bytewise sorted`);
    previous = line;
  }
}

function validateLicenses(value: unknown): LicenseManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid licenses manifest");
  const manifest = value as LicenseManifest;
  if (manifest.format !== "poli-track-public-licenses-v1" || !Array.isArray(manifest.sources) || !Array.isArray(manifest.public_evidence)) throw new Error("invalid licenses manifest");
  const paths = new Set<string>();
  for (const entry of manifest.public_evidence) {
    if (!entry || entry.redistribution_status !== "allowed" || !entry.license || !entry.source_uri) throw new Error("every replicated evidence object needs an allowed redistribution policy, license, and source URI");
    confinedPath("/release-evidence-root", entry.path);
    if (paths.has(entry.path)) throw new Error(`duplicate public evidence path: ${entry.path}`);
    paths.add(entry.path);
  }
  return manifest;
}

function confinedPath(root: string, child: string): string {
  if (!child || child.includes("\\") || child.split("/").includes("..") || child.startsWith("/")) throw new Error(`unsafe release path: ${child}`);
  const resolvedRoot = resolve(root);
  const result = resolve(resolvedRoot, child);
  if (!result.startsWith(`${resolvedRoot}${sep}`)) throw new Error(`release path escaped its root: ${child}`);
  return result;
}

async function assertNewDirectory(path: string) {
  try {
    const entries = await readdir(path);
    if (entries.length > 0) throw new Error(`refusing to overwrite non-empty directory: ${path}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function writeCanonical(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalJson(value)}\n`, { encoding: "utf8", flag: "wx" });
}

async function listFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  async function visit(dir: string) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`symlink rejected from release input: ${path}`);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) result.push(path);
      else throw new Error(`non-regular release input rejected: ${path}`);
    }
  }
  await visit(root);
  return result;
}

async function countLines(path: string): Promise<number> {
  let count = 0;
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const _line of lines) count += 1;
  return count;
}
