import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { Key, Metadata, Root, Signature } from "@tufjs/models";
import { Role } from "@tufjs/models/dist/role.js";
import { releaseManifestSchema } from "../src/spec.js";
import { validateReleaseForInstall } from "../src/tuf-update.js";

test("a single compromised TUF root key cannot satisfy the 2-of-3 threshold", () => {
  const generated = ["root-one", "root-two", "root-three"].map((keyID) => {
    const pair = generateKeyPairSync("ed25519");
    return {
      keyID, privateKey: pair.privateKey,
      model: new Key({
        keyID, keyType: "ed25519", scheme: "ed25519",
        keyVal: { public: pair.publicKey.export({ format: "pem", type: "spki" }).toString() },
      }),
    };
  });
  const root = new Root({
    version: 1, specVersion: "1.0.34", expires: "2030-08-03T00:00:00.000Z",
    keys: Object.fromEntries(generated.map((key) => [key.keyID, key.model])),
    roles: Object.fromEntries(["root", "targets", "snapshot", "timestamp"].map((name) => [
      name, new Role({ keyIDs: generated.map((key) => key.keyID), threshold: 2 }),
    ])),
  });
  const metadata = new Metadata(root);
  const signer = (key: typeof generated[number]) => (data: Buffer) => new Signature({ keyID: key.keyID, sig: sign(null, data, key.privateKey).toString("hex") });
  metadata.sign(signer(generated[0]!));
  assert.throws(() => metadata.verifyDelegate("root", metadata), /signed by 1\/2 keys/);
  metadata.sign(signer(generated[1]!));
  assert.doesNotThrow(() => metadata.verifyDelegate("root", metadata));
});

test("release transition rejects freeze, rollback, broken chain, and unsupported node versions", () => {
  const cidA = `b${"a".repeat(58)}`;
  const cidB = `b${"b".repeat(58)}`;
  const manifest = releaseManifestSchema.parse({
    format: "poli-track-public-release-v1", release_sequence: 2, release_content_cid: cidB,
    previous_release_cid: cidA, schema_version: "1", minimum_node_version: "0.1.0",
    cid_profile: { cid_version: 1, hash: "sha2-256", raw_leaves: true, chunker: "size-262144", layout: "balanced-174" },
    publication_policy_sha256: "a".repeat(64), source_licenses_sha256: "b".repeat(64), audit_transparency_root: "c".repeat(64),
    created_at: "2026-08-03T00:00:00.000Z", expires_at: "2026-08-10T00:00:00.000Z", mirrors: [],
    artifacts: [
      { path: "app-dist.tar.zst", sha256: "1".repeat(64), size_bytes: 1, row_count: null, cid: cidA, media_type: "application/zstd" },
      { path: "schema-version.json", sha256: "2".repeat(64), size_bytes: 1, row_count: null, cid: cidA, media_type: "application/json" },
      { path: "licenses.json", sha256: "3".repeat(64), size_bytes: 1, row_count: null, cid: cidA, media_type: "application/json" },
      { path: "corrections.json", sha256: "4".repeat(64), size_bytes: 1, row_count: null, cid: cidA, media_type: "application/json" },
    ], public_evidence: { included_count: 0, policy: "redistribution-allowed-only" },
  });
  assert.doesNotThrow(() => validateReleaseForInstall(manifest, { release_sequence: 1, release_content_cid: cidA }, "0.1.0", Date.parse("2026-08-04T00:00:00Z")));
  assert.throws(() => validateReleaseForInstall(manifest, { release_sequence: 2, release_content_cid: cidB }, "0.1.0", Date.parse("2026-08-04T00:00:00Z")), /rollback or replay/);
  assert.throws(() => validateReleaseForInstall(manifest, { release_sequence: 1, release_content_cid: `b${"c".repeat(58)}` }, "0.1.0", Date.parse("2026-08-04T00:00:00Z")), /does not extend/);
  assert.throws(() => validateReleaseForInstall(manifest, { release_sequence: 1, release_content_cid: cidA }, "0.0.9", Date.parse("2026-08-04T00:00:00Z")), /below required/);
  assert.throws(() => validateReleaseForInstall(manifest, { release_sequence: 1, release_content_cid: cidA }, "0.1.0", Date.parse("2026-08-11T00:00:00Z")), /expired/);
  assert.throws(() => releaseManifestSchema.parse({
    ...manifest,
    artifacts: [...manifest.artifacts, {
      path: "tables/entities.jsonl.zst", sha256: "5".repeat(64), size_bytes: 1,
      row_count: 50_000_001, cid: cidA, media_type: "application/zstd",
    }],
  }), /row count exceeds safety limit/);
});
