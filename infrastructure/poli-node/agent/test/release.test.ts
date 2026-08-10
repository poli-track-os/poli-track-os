import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canonicalJson, sha256File } from "../src/canonical.js";
import { isPrivateAddress, SafeCurlFetcher } from "../src/fetcher.js";
import { isPublicReleaseColumn, publicReleaseWhereClause } from "../src/database-export.js";
import { buildPublicRelease, stageTufTargets } from "../src/release-builder.js";
import { verifyReleaseDirectory } from "../src/release-verifier.js";
import { schemaManifestSchema } from "../src/spec.js";

const digest = "a".repeat(64);

test("public release output is byte-for-byte deterministic with fixed release inputs", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "poli-release-test-"));
  try {
    const source = join(temporary, "source");
    await fixture(source);
    const options = {
      sourceDir: source,
      sequence: 1,
      previousReleaseCid: null,
      createdAt: "2026-08-03T12:00:00.000Z",
      expiresAt: "2026-08-10T12:00:00.000Z",
      minimumNodeVersion: "0.1.0",
      publicationPolicySha256: digest,
      auditTransparencyRoot: "b".repeat(64),
      mirrors: [{ url: "https://mirror.example/releases/", kind: "https" as const }],
    };
    const first = await buildPublicRelease({ ...options, outputDir: join(temporary, "one") });
    const second = await buildPublicRelease({ ...options, outputDir: join(temporary, "two") });
    assert.equal(first.release_content_cid, second.release_content_cid);
    assert.equal(await sha256File(join(temporary, "one", "release.json")), await sha256File(join(temporary, "two", "release.json")));
    for (const artifact of first.artifacts) {
      assert.equal(await sha256File(join(temporary, "one", artifact.path)), await sha256File(join(temporary, "two", artifact.path)), artifact.path);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("schema allowlist rejects private, raw-news, and unreviewed relationship tables", () => {
  for (const name of ["investigations", "raw_news_articles", "beneficial_ownership", "politician_associations"]) {
    assert.throws(() => schemaManifestSchema.parse({
      format: "poli-track-node-schema-v1", schema_version: "1",
      tables: [{ name, columns: [{ name: "id", postgres_type: "uuid", nullable: false }], primary_key: ["id"] }],
    }), /allowlisted/, name);
  }
});

test("database export excludes raw payload and processing-only columns", () => {
  for (const name of ["raw_data", "raw_payload", "source_payload", "wikipedia_data", "body_text", "processing_error", "candidate_entity_ids", "future_sensitive_column"]) {
    assert.equal(isPublicReleaseColumn("politicians", name), false, name);
  }
  assert.equal(isPublicReleaseColumn("public_assertion_projections", "source_record_id"), true);
  assert.equal(isPublicReleaseColumn("not_allowlisted", "source_record_id"), false);
  assert.equal(publicReleaseWhereClause("political_events"), "pending_review IS NOT TRUE");
  assert.equal(publicReleaseWhereClause("entities"), "TRUE");
  assert.throws(() => publicReleaseWhereClause("investigations"), /not public-release allowlisted/);
});

test("release builder rejects symlinks in the signed application", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "poli-release-symlink-"));
  try {
    const source = join(temporary, "source");
    await fixture(source);
    await symlink("/etc/passwd", join(source, "app-dist", "escape"));
    await assert.rejects(buildPublicRelease({
      sourceDir: source, outputDir: join(temporary, "release"), sequence: 1, previousReleaseCid: null,
      createdAt: "2026-08-03T12:00:00.000Z", expiresAt: "2026-08-10T12:00:00.000Z",
      minimumNodeVersion: "0.1.0", publicationPolicySha256: digest,
      auditTransparencyRoot: "b".repeat(64), mirrors: [],
    }), /symlink rejected/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("TUF staging advances the latest pointer without overwriting release directories", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "poli-release-stage-"));
  try {
    const source = join(temporary, "source");
    await fixture(source);
    const base = {
      sourceDir: source, createdAt: "2026-08-03T12:00:00.000Z", expiresAt: "2026-08-10T12:00:00.000Z",
      minimumNodeVersion: "0.1.0", publicationPolicySha256: digest,
      auditTransparencyRoot: "b".repeat(64), mirrors: [],
    };
    const first = await buildPublicRelease({ ...base, outputDir: join(temporary, "one"), sequence: 1, previousReleaseCid: null });
    const second = await buildPublicRelease({ ...base, outputDir: join(temporary, "two"), sequence: 2, previousReleaseCid: first.release_content_cid });
    const targets = join(temporary, "targets");
    await stageTufTargets(join(temporary, "one"), targets);
    await stageTufTargets(join(temporary, "two"), targets);
    const latest = JSON.parse(await readFile(join(targets, "releases", "latest.json"), "utf8"));
    assert.deepEqual(latest, { release_sequence: 2, release_target: "releases/000000000002/release.json" });
    assert.equal(JSON.parse(await readFile(join(targets, "releases", "000000000001", "release.json"), "utf8")).release_sequence, 1);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("release verification rejects post-download tampering and an unbound release CID", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "poli-release-tamper-"));
  try {
    const source = join(temporary, "source");
    const output = join(temporary, "release");
    await fixture(source);
    const release = await buildPublicRelease({
      sourceDir: source, outputDir: output, sequence: 1, previousReleaseCid: null,
      createdAt: "2026-08-03T12:00:00.000Z", expiresAt: "2026-08-10T12:00:00.000Z",
      minimumNodeVersion: "0.1.0", publicationPolicySha256: digest,
      auditTransparencyRoot: "b".repeat(64), mirrors: [],
    });
    await verifyReleaseDirectory(output, release);
    const correctionsPath = join(output, "corrections.json");
    const corrections = await readFile(correctionsPath, "utf8");
    await writeFile(correctionsPath, `${corrections} `);
    await assert.rejects(verifyReleaseDirectory(output, release), /size mismatch/);
    await writeFile(correctionsPath, corrections);
    const manifestPath = join(output, "release.json");
    const unbound = { ...release, release_content_cid: release.artifacts[0]!.cid };
    await writeFile(manifestPath, `${canonicalJson(unbound)}\n`);
    await assert.rejects(verifyReleaseDirectory(output), /does not bind/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("mirror fetch policy permits only globally routable unicast addresses", () => {
  for (const address of [
    "127.0.0.1", "10.0.0.4", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
    "192.0.2.1", "198.51.100.2", "203.0.113.3", "224.0.0.1", "bad-address",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "fd00::1", "febf::1", "ff02::1", "2001:db8::1",
  ]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  assert.equal(isPrivateAddress("1.1.1.1"), false);
  assert.equal(isPrivateAddress("2606:4700:4700::1111"), false);
  assert.doesNotThrow(() => new SafeCurlFetcher("socks5h://tor-client:9050"));
  assert.throws(() => new SafeCurlFetcher("http://tor-client:9050"), /local socks5h/);
  assert.throws(() => new SafeCurlFetcher("socks5h://proxy.example:9050"), /local socks5h/);
  assert.throws(() => new SafeCurlFetcher("socks5h://user:secret@127.0.0.1:9050"), /local socks5h/);
});

async function fixture(root: string) {
  await mkdir(join(root, "tables"), { recursive: true });
  await mkdir(join(root, "app-dist"), { recursive: true });
  await mkdir(join(root, "public-evidence"), { recursive: true });
  const schema = {
    format: "poli-track-node-schema-v1", schema_version: "test-1",
    tables: [
      { name: "entities", columns: [{ name: "id", postgres_type: "uuid", nullable: false }, { name: "canonical_name", postgres_type: "text", nullable: false }], primary_key: ["id"] },
      { name: "public_assertion_projections", columns: [{ name: "assertion_id", postgres_type: "uuid", nullable: false }, { name: "subject_entity_id", postgres_type: "uuid", nullable: false }, { name: "object_entity_id", postgres_type: "uuid", nullable: true }, { name: "object_value", postgres_type: "jsonb", nullable: true }, { name: "evidence_locator", postgres_type: "jsonb", nullable: false }, { name: "policy_version", postgres_type: "text", nullable: false }, { name: "publisher_name", postgres_type: "text", nullable: false }], primary_key: ["assertion_id"] },
    ],
  };
  await writeFile(join(root, "schema-version.json"), `${canonicalJson(schema)}\n`);
  await writeFile(join(root, "licenses.json"), `${canonicalJson({ format: "poli-track-public-licenses-v1", sources: [], public_evidence: [] })}\n`);
  await writeFile(join(root, "corrections.json"), `${canonicalJson({ corrections: [], tombstones: [] })}\n`);
  await writeFile(join(root, "app-dist", "index.html"), "<!doctype html><title>verified test app</title>\n");
  await writeFile(join(root, "tables", "entities.jsonl"), `${canonicalJson({ canonical_name: "Example", id: "11111111-1111-4111-8111-111111111111" })}\n`);
  await writeFile(join(root, "tables", "public_assertion_projections.jsonl"), `${canonicalJson({ assertion_id: "22222222-2222-4222-8222-222222222222", evidence_locator: { page: 1 }, object_entity_id: null, object_value: "recorded value", policy_version: "v1", publisher_name: "Named Editor", subject_entity_id: "11111111-1111-4111-8111-111111111111" })}\n`);
}
