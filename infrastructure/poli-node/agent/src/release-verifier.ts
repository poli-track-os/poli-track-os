import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { canonicalJson, sha256Bytes, sha256File, unixFsCid, unixFsCidForBytes } from "./canonical.js";
import { releaseManifestSchema, type ReleaseManifest } from "./spec.js";

type LicenseManifest = {
  format: "poli-track-public-licenses-v1";
  sources: unknown[];
  public_evidence: Array<{ path: string; redistribution_status: "allowed"; license: string; source_uri: string }>;
};

export async function verifyReleaseDirectory(directory: string, expected?: ReleaseManifest): Promise<ReleaseManifest> {
  const root = resolve(directory);
  const manifest = releaseManifestSchema.parse(JSON.parse(await readFile(join(root, "release.json"), "utf8")));
  if (expected && canonicalJson(manifest) !== canonicalJson(expected)) throw new Error("release manifest differs from verified metadata");

  const descriptor = new TextEncoder().encode(`${canonicalJson(manifest.artifacts)}\n`);
  if (await unixFsCidForBytes(descriptor) !== manifest.release_content_cid) throw new Error("release content CID does not bind the artifact inventory");

  for (const artifact of manifest.artifacts) {
    const path = join(root, ...artifact.path.split("/"));
    const file = await stat(path);
    if (!file.isFile() || file.size !== artifact.size_bytes) throw new Error(`release artifact size mismatch: ${artifact.path}`);
    if (await sha256File(path) !== artifact.sha256) throw new Error(`release artifact SHA-256 mismatch: ${artifact.path}`);
    if (await unixFsCid(path) !== artifact.cid) throw new Error(`release artifact CID mismatch: ${artifact.path}`);
  }

  const licensesBytes = await readFile(join(root, "licenses.json"), "utf8");
  if (sha256Bytes(licensesBytes) !== manifest.source_licenses_sha256) throw new Error("source license hash mismatch");
  const licenses = validateLicenses(JSON.parse(licensesBytes));
  if (licenses.public_evidence.length !== manifest.public_evidence.included_count) throw new Error("public evidence license count mismatch");
  for (const evidence of licenses.public_evidence) {
    if (!manifest.artifacts.some((artifact) => artifact.path === `public-evidence/${evidence.path}`)) throw new Error(`licensed evidence is missing: ${evidence.path}`);
  }
  return manifest;
}

function validateLicenses(value: unknown): LicenseManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid licenses manifest");
  const manifest = value as LicenseManifest;
  if (manifest.format !== "poli-track-public-licenses-v1" || !Array.isArray(manifest.sources) || !Array.isArray(manifest.public_evidence)) throw new Error("invalid licenses manifest");
  if (manifest.sources.length > 10_000 || manifest.public_evidence.length > 10_000) throw new Error("licenses manifest is too large");
  for (const evidence of manifest.public_evidence) {
    if (!evidence || evidence.redistribution_status !== "allowed" || typeof evidence.path !== "string" || typeof evidence.license !== "string" || typeof evidence.source_uri !== "string") {
      throw new Error("invalid public evidence license entry");
    }
  }
  return manifest;
}
