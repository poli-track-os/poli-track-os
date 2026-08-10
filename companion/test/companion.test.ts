import assert from "node:assert/strict";
import { createHash, verify } from "node:crypto";
import { chmod, link, symlink, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { browseObsidianVault, normalizeVaultRelativePath, readVaultMarkdown, writeManagedMarkdown } from "../src/obsidian.js";
import { buildPullPlan, hashSyncPlan } from "../src/sync-plan.js";
import {
  probeZoteroLocal,
  managedZoteroItemId,
  ZoteroLocalClient,
  zoteroBackoffMilliseconds,
  zoteroLocalUrl,
  zoteroRequestHeaders,
} from "../src/zotero.js";
import { decryptEvidenceFile, encryptEvidenceFile, generateAgeDeviceIdentity } from "../src/e2ee.js";
import { LocalEvidenceIndex } from "../src/local-search.js";
import { CompanionClient, completePairing } from "../src/client.js";
import {
  addRoot,
  addZoteroService,
  initializeDevice,
  loadDevice,
  loadDevicePublic,
  migrateLegacyDevice,
  retireLocalSecret,
  setDeviceId,
} from "../src/device.js";
import { runOneCompanionJob } from "../src/runner.js";
import { SecretServiceStore, type DeviceSecrets, type DeviceSecretStore } from "../src/secret-store.js";

const temporaryRoots: string[] = [];
afterEach(async () => {
  delete process.env.POLI_COMPANION_TEST_SENTINEL;
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "poli-track-companion-"));
  temporaryRoots.push(root);
  return root;
}

function objectRecordForTest(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

class MemorySecretStore implements DeviceSecretStore {
  readonly items = new Map<string, DeviceSecrets>();

  async put(itemId: string, secrets: DeviceSecrets): Promise<void> {
    this.items.set(itemId, { ...secrets });
  }

  async get(itemId: string): Promise<DeviceSecrets> {
    const value = this.items.get(itemId);
    if (!value) throw new Error("DEVICE_SECRET_NOT_FOUND");
    return { ...value };
  }

  async clear(itemId: string): Promise<void> {
    this.items.delete(itemId);
  }
}

class UncertainWriteSecretStore extends MemorySecretStore {
  override async put(itemId: string, secrets: DeviceSecrets): Promise<void> {
    await super.put(itemId, secrets);
    throw new Error("SIMULATED_UNCERTAIN_KEYRING_WRITE");
  }
}

test("Obsidian paths reject traversal, hidden roots, and cross-platform escapes", () => {
  for (const candidate of ["../secret", ".obsidian/plugins/x", "safe/.hidden/x", "/etc/passwd", "C:\\secret", "a//b"]) {
    assert.throws(() => normalizeVaultRelativePath(candidate), /UNSAFE_VAULT_PATH/);
  }
  assert.equal(normalizeVaultRelativePath("Reporting/source.md"), "Reporting/source.md");
});

test("Obsidian browse is bounded, deterministic, and never follows symlinks", async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await mkdir(path.join(root, "Sources"));
  await mkdir(path.join(root, ".obsidian"));
  await writeFile(path.join(root, "Sources", "filing.md"), "# Filing\nEvidence");
  await writeFile(path.join(root, ".obsidian", "workspace.json"), "secret");
  await writeFile(path.join(outside, "outside.md"), "must not be read");
  await symlink(path.join(outside, "outside.md"), path.join(root, "Sources", "escape.md"));
  const result = await browseObsidianVault(root);
  assert.deepEqual(result.map((item) => item.remote_id), ["Sources/filing.md"]);
  assert.equal(result[0].media_type, "text/markdown");
  assert.match(result[0].remote_revision, /^[0-9a-f]{64}$/);
  await assert.rejects(
    browseObsidianVault(root, { maxFiles: 501 }),
    /INVALID_VAULT_BROWSE_BOUND/,
  );
});

test("Obsidian browse rejects directory-depth exhaustion before scanning files", async () => {
  const root = await tempRoot();
  let current = root;
  for (let index = 0; index < 34; index += 1) {
    current = path.join(current, `level-${index}`);
    await mkdir(current);
  }
  await assert.rejects(browseObsidianVault(root), /VAULT_DIRECTORY_LIMIT_EXCEEDED/);
});

test("managed Obsidian writes are atomic, scoped, and stop on revision conflict", async () => {
  const root = await tempRoot();
  const created = await writeManagedMarkdown({
    vaultRoot: root, investigationSlug: "case-one", relativeName: "briefing.md",
    stableId: "72000000-0000-4000-8000-000000000001", body: "First version",
  });
  assert.equal(created.remote_id, "Poli-Track/case-one/briefing.md");
  const body = await readFile(path.join(root, created.remote_id), "utf8");
  assert.match(body, /poli_track_id: "72000000-0000-4000-8000-000000000001"/);
  const replayed = await writeManagedMarkdown({
    vaultRoot: root, investigationSlug: "case-one", relativeName: "briefing.md",
    stableId: "72000000-0000-4000-8000-000000000001", body: "First version",
  });
  assert.equal(replayed.remote_revision, created.remote_revision);
  assert.equal(await readFile(path.join(root, created.remote_id), "utf8"), body);
  await assert.rejects(writeManagedMarkdown({
    vaultRoot: root, investigationSlug: "case-one", relativeName: "briefing.md",
    stableId: "72000000-0000-4000-8000-000000000001", body: "Stale overwrite", expectedRevision: "0".repeat(64),
  }), /REVISION_CONFLICT/);
  assert.equal(await readFile(path.join(root, created.remote_id), "utf8"), body);
});

test("concurrent managed creates never overwrite the first committed note", async () => {
  const root = await tempRoot();
  const attempts = await Promise.allSettled([
    writeManagedMarkdown({
      vaultRoot: root, investigationSlug: "case-race", relativeName: "briefing.md",
      stableId: "72000000-0000-4000-8000-000000000002", body: "Candidate A",
    }),
    writeManagedMarkdown({
      vaultRoot: root, investigationSlug: "case-race", relativeName: "briefing.md",
      stableId: "72000000-0000-4000-8000-000000000003", body: "Candidate B",
    }),
  ]);
  assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
  assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
  const committed = await readFile(path.join(root, "Poli-Track", "case-race", "briefing.md"), "utf8");
  assert.equal(/Candidate A/.test(committed) !== /Candidate B/.test(committed), true);
  assert.equal(await lstat(path.join(root, "Poli-Track", "case-race", "briefing.md.poli-track-lock"))
    .then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT"), true);
});

test("Obsidian Markdown pull reads exact UTF-8 bytes without following parent symlinks", async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await mkdir(path.join(root, "Sources"));
  await writeFile(path.join(root, "Sources", "record.md"), "# Record\nExact row 42.");
  const read = await readVaultMarkdown({ vaultRoot: root, relativePath: "Sources/record.md" });
  assert.equal(read.content, "# Record\nExact row 42.");
  assert.equal(read.remoteRevision, createHash("sha256").update(read.content).digest("hex"));
  await mkdir(path.join(outside, "Hidden"));
  await writeFile(path.join(outside, "Hidden", "secret.md"), "must not escape");
  await symlink(path.join(outside, "Hidden"), path.join(root, "Linked"));
  await assert.rejects(
    readVaultMarkdown({ vaultRoot: root, relativePath: "Linked/secret.md" }),
    /VAULT_ROOT_ESCAPE/,
  );
  await writeFile(path.join(root, "Sources", "binary.pdf"), "%PDF");
  await assert.rejects(
    readVaultMarkdown({ vaultRoot: root, relativePath: "Sources/binary.pdf" }),
    /PULL_REQUIRES_EVIDENCE_PIPELINE/,
  );
});

test("pull plans retain prior revision lineage, remote tombstones, and canonical hashes", () => {
  const updated = buildPullPlan([{
    remote_id: "changed.md", remote_revision: "new-revision", byte_size: 12,
    media_type: "text/markdown", detail: { title: "Changed" },
  }], [{
    remote_id: "changed.md", local_object_type: "note", local_object_id: "local-2",
    local_version: 1, last_synced_local_version: 1,
    last_remote_revision: "old-revision", byte_size: 10, managed_destination: false,
  }]);
  assert.equal(updated[0].action, "update");
  assert.equal(updated[0].remote_revision, "new-revision");
  assert.equal(updated[0].detail.previous_remote_revision, "old-revision");

  const plan = buildPullPlan([], [{
    remote_id: "missing.md", local_object_type: "note", local_object_id: "local-1",
    local_version: 0, last_synced_local_version: 0,
    last_remote_revision: "abc", byte_size: 10, managed_destination: false,
  }]);
  assert.equal(plan[0].action, "tombstone");
  assert.equal(plan[0].detail.deletion_propagated, false);
  assert.equal(hashSyncPlan({ b: 2, a: 1 }), hashSyncPlan({ a: 1, b: 2 }));
});

test("Zotero adapter pins loopback API v3 and bounds provider backoff", () => {
  assert.equal(zoteroLocalUrl("/api/users/1/items", { since: 12 }).toString(),
    "http://127.0.0.1:23119/api/users/1/items?v=3&since=12");
  assert.throws(() => zoteroLocalUrl("https://evil.test/api/items"), /INVALID_ZOTERO_PATH/);
  assert.throws(() => zoteroLocalUrl("/api/%2e%2e/private"), /INVALID_ZOTERO_ORIGIN/);
  assert.equal((zoteroRequestHeaders(4) as Record<string, string>)["If-Modified-Since-Version"], "4");
  assert.equal(zoteroBackoffMilliseconds(new Headers({ Backoff: "2" })), 2_000);
  assert.equal(zoteroBackoffMilliseconds(new Headers({ "Retry-After": "999999" })), 3_600_000);
});

test("Zotero local reads pin server identity and render selected evidence deterministically", async () => {
  const serverId = "sPMHtLD6HHBd";
  const requests: Array<{ url: string; headers: Headers; redirect?: string }> = [];
  const response = (value: unknown, status = 200, extraHeaders: Record<string, string> = {}) => new Response(
    JSON.stringify(value), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Zotero-API-Version": "3",
        "Zotero-Server-ID": serverId,
        "Zotero-Schema-Version": "42",
        "Last-Modified-Version": "17",
        ...extraHeaders,
      },
    },
  );
  const parentItem = {
    key: "ITEM2345", version: 7, citation: "<span>Doe &amp; Bank</span>",
    data: {
      key: "ITEM2345", version: 7, itemType: "journalArticle",
      title: "Bank\u0000 & Board <script>alert('x')</script>",
      creators: [{ creatorType: "author", firstName: "Alice", lastName: "Doe" }],
      abstractNote: "Registry <b>abstract</b>.", publicationTitle: "Public Gazette",
      date: "2026-07", url: "https://example.test/filing", DOI: "10.1234/example",
      accessDate: "2026-08-03T09:00:00Z", language: "en", extra: "Row 42",
      tags: [{ tag: "ownership" }], collections: ["ABCD2345"],
      dateModified: "2026-08-03T08:00:00Z",
    },
  };
  const implementation = (async (input, init) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect });
    const parsed = new URL(url);
    if (parsed.pathname === "/api/") return response({ version: "7.0" });
    if (parsed.pathname.endsWith("/collections/ABCD2345/items/top")) return response([parentItem]);
    if (parsed.pathname.endsWith("/items/ITEM2345")) return response(parentItem);
    if (parsed.pathname.endsWith("/items/ITEM2345/children")) return response([
      { key: "NATE2345", version: 8, data: {
        key: "NATE2345", version: 8, itemType: "note",
        note: "<p>Exact <strong>note</strong>.</p><script>bad()</script>",
      } },
      { key: "FILE2345", version: 9, data: {
        key: "FILE2345", version: 9, itemType: "attachment", title: "Filing.pdf",
        contentType: "application/pdf", filename: "filing.pdf", linkMode: "imported_file",
      } },
    ]);
    if (parsed.pathname.endsWith("/items/FILE2345/fulltext")) {
      return response({ content: "Indexed account #42.\nSecond line.", indexedPages: 2, totalPages: 2 });
    }
    throw new Error(`UNEXPECTED_TEST_REQUEST:${parsed.pathname}`);
  }) as typeof fetch;

  const identity = await probeZoteroLocal(implementation);
  assert.deepEqual(identity, { server_id: serverId, schema_version: 42, api_version: 3 });
  const client = new ZoteroLocalClient(identity, implementation);
  const items = await client.browseSelectedCollections(["collection:ABCD2345"]);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].detail, {
    collection_ids: ["collection:ABCD2345"],
    item_type: "journalArticle",
    title: "Bank & Board",
    child_count: 2,
  });
  assert.match(items[0].remote_revision, /^zotero-local-v3:7:[0-9a-f]{64}$/);
  const hydrated = await client.readSelectedItem("item:ITEM2345", ["collection:ABCD2345"]);
  assert.equal(hydrated.content_markdown, `# Bank & Board

- Zotero item: \`ITEM2345\`
- Item type: journalArticle
- Creators: author: Alice Doe
- Date: 2026\\-07
- Publication: Public Gazette
- URL: https://example\\.test/filing
- DOI: 10\\.1234/example
- Accessed: 2026\\-08\\-03T09:00:00Z
- Language: en
- Tags: ownership

## Citation

Doe & Bank

## Abstract

Registry abstract\\.

## Extra

Row 42

## Notes

### Note \`NATE2345\`

Exact note\\.

## Attachments

### Filing\\.pdf

- Zotero attachment: \`FILE2345\`
- Content type: application/pdf
- Filename: filing\\.pdf
- Link mode: imported\\_file

#### Indexed text

Indexed account \\#42\\.
Second line\\.
`);
  assert.doesNotMatch(hydrated.content_markdown, /script|alert|bad\(\)/i);
  assert.equal(requests.every((request) => request.redirect === "manual"), true);
  assert.equal(requests.slice(1).every((request) =>
    request.headers.get("Zotero-Server-ID") === serverId
    && request.headers.get("Zotero-API-Version") === "3"), true);
});

test("Zotero local reads fail closed on redirects and server changes", async () => {
  const redirecting = (async () => new Response(null, {
    status: 302,
    headers: {
      Location: "file:///private/attachment.pdf",
      "Zotero-API-Version": "3",
      "Zotero-Server-ID": "sPMHtLD6HHBd",
      "Zotero-Schema-Version": "42",
    },
  })) as typeof fetch;
  await assert.rejects(probeZoteroLocal(redirecting), /ZOTERO_REDIRECT_DENIED/);
  const changed = (async () => new Response("[]", {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Zotero-API-Version": "3",
      "Zotero-Server-ID": "differentServer",
      "Zotero-Schema-Version": "42",
    },
  })) as typeof fetch;
  const client = new ZoteroLocalClient({
    server_id: "sPMHtLD6HHBd", schema_version: 42, api_version: 3,
  }, changed);
  await assert.rejects(client.listCollections(), /ZOTERO_SERVER_CHANGED/);
});

test("Zotero managed note writes are authorized, deterministic, idempotent, and version-guarded", async () => {
  const stableId = "72000000-0000-4000-8000-000000000004";
  const itemRemoteId = managedZoteroItemId(stableId);
  const itemKey = itemRemoteId.slice("item:".length);
  const collectionKey = managedZoteroItemId("00000000-0000-4000-8000-000000000001").slice("item:".length);
  let libraryVersion = 10;
  let collectionExists = false;
  let item: Record<string, unknown> | undefined;
  let authorizationCounter = 0;
  const writeRequests: Array<{ pathname: string; method: string; headers: Headers; body: string }> = [];
  const response = (value: unknown, status = 200) => new Response(
    status === 204 ? null : JSON.stringify(value), {
      status,
      headers: {
        ...(status === 204 ? {} : { "Content-Type": "application/json" }),
        "Zotero-API-Version": "3", "Zotero-Server-ID": "sPMHtLD6HHBd",
        "Zotero-Schema-Version": "42", "Last-Modified-Version": String(libraryVersion),
      },
    },
  );
  const implementation = (async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? "");
    if (method !== "GET") writeRequests.push({ pathname: url.pathname, method, headers, body });
    if (url.pathname === "/api/local/authorize" && method === "POST") {
      authorizationCounter += 1;
      return response({ key: String(authorizationCounter).padStart(32, "A"), remember: false });
    }
    if (url.pathname === `/api/users/0/collections/${collectionKey}` && method === "GET") {
      return collectionExists ? response({
        key: collectionKey, version: 11,
        data: { key: collectionKey, version: 11, name: "Poli-Track", parentCollection: false },
      }) : response({}, 404);
    }
    if (url.pathname === "/api/users/0/collections" && method === "GET") return response([]);
    if (url.pathname === "/api/users/0/collections" && method === "POST") {
      assert.equal(headers.get("If-Unmodified-Since-Version"), "10");
      collectionExists = true;
      libraryVersion = 11;
      return response({ successful: { "0": { key: collectionKey, version: 11 } }, unchanged: {}, failed: {} });
    }
    if (url.pathname === `/api/users/0/items/${itemKey}` && method === "GET") {
      return item ? response(item) : response({}, 404);
    }
    if (url.pathname === `/api/users/0/items/${itemKey}/children` && method === "GET") return response([]);
    if (url.pathname === "/api/users/0/items" && method === "POST") {
      assert.equal(headers.get("If-Unmodified-Since-Version"), "11");
      const created = (JSON.parse(body) as Array<Record<string, unknown>>)[0];
      libraryVersion = 12;
      item = {
        key: itemKey, version: 12,
        data: { ...created, key: itemKey, version: 12, dateModified: "2026-08-03T09:00:00Z" },
      };
      return response({ successful: { "0": { key: itemKey, version: 12 } }, unchanged: {}, failed: {} });
    }
    if (url.pathname === `/api/users/0/items/${itemKey}` && method === "PATCH") {
      assert.equal(headers.get("If-Unmodified-Since-Version"), "12");
      const patchBody = JSON.parse(body) as Record<string, unknown>;
      libraryVersion = 13;
      item = {
        ...(item as Record<string, unknown>), version: 13,
        data: { ...objectRecordForTest((item as Record<string, unknown>).data), ...patchBody, version: 13 },
      };
      return response(undefined, 204);
    }
    throw new Error(`UNEXPECTED_TEST_REQUEST:${method}:${url.pathname}`);
  }) as typeof fetch;
  const client = new ZoteroLocalClient({
    server_id: "sPMHtLD6HHBd", schema_version: 42, api_version: 3,
  }, implementation);
  const created = await client.writeManagedNote({
    investigationSlug: "case-one", stableId, remoteId: itemRemoteId,
    markdown: "First <script>alert('x')</script> version.",
  });
  assert.equal(created.object.remote_id, itemRemoteId);
  assert.match(created.object.remote_revision, /^zotero-local-v3:12:[0-9a-f]{64}$/);
  const persistedNote = String(objectRecordForTest(item?.data).note);
  assert.match(persistedNote, /Poli-Track ID: 72000000-0000-4000-8000-000000000004/);
  assert.match(persistedNote, /&lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt;/);
  const authorizationCountAfterCreate = authorizationCounter;
  const replay = await client.writeManagedNote({
    investigationSlug: "case-one", stableId, remoteId: itemRemoteId,
    markdown: "First <script>alert('x')</script> version.",
  });
  assert.equal(replay.object.remote_revision, created.object.remote_revision);
  assert.equal(authorizationCounter, authorizationCountAfterCreate);
  const updated = await client.writeManagedNote({
    investigationSlug: "case-one", stableId, remoteId: itemRemoteId,
    markdown: "Second version.", expectedRevision: created.object.remote_revision,
  });
  assert.match(updated.object.remote_revision, /^zotero-local-v3:13:[0-9a-f]{64}$/);
  assert.notEqual(updated.object.remote_revision, created.object.remote_revision);
  assert.equal(writeRequests.every((request) =>
    request.headers.get("Zotero-Server-ID") === "sPMHtLD6HHBd"
    && request.headers.get("Zotero-API-Version") === "3"
    && !new URL(`http://127.0.0.1${request.pathname}`).searchParams.has("key")), true);
  assert.equal(writeRequests.filter((request) => request.pathname === "/api/local/authorize")
    .every((request) => !request.headers.has("Zotero-API-Key")), true);
  assert.equal(writeRequests.filter((request) => request.pathname !== "/api/local/authorize")
    .every((request) => /^[A-Z0-9]{32}$/.test(request.headers.get("Zotero-API-Key") ?? "")), true);
  await assert.rejects(client.writeManagedNote({
    investigationSlug: "case-one", stableId, remoteId: itemRemoteId,
    markdown: "Stale overwrite.", expectedRevision: created.object.remote_revision,
  }), /ZOTERO_VERSION_CONFLICT/);
});

test("E2EE evidence is encrypted to authorized and offline recovery recipients", async () => {
  const root = await tempRoot();
  const authorized = await generateAgeDeviceIdentity();
  const recovery = await generateAgeDeviceIdentity();
  const wrong = await generateAgeDeviceIdentity();
  const plaintextPath = path.join(root, "source.txt");
  const ciphertextPath = path.join(root, "source.txt.age");
  const restoredPath = path.join(root, "restored.txt");
  const sensitive = "Evidence: account 456 appears in official filing CHE-123.\n";
  await writeFile(plaintextPath, sensitive, { mode: 0o600 });
  const encrypted = await encryptEvidenceFile({
    inputPath: plaintextPath,
    outputPath: ciphertextPath,
    authorizedRecipients: [authorized.recipient],
    recoveryRecipient: recovery.recipient,
    maximumPlaintextBytes: 1024,
  });
  assert.deepEqual(encrypted.recipients, [authorized.recipient, recovery.recipient]);
  const ciphertext = await readFile(ciphertextPath);
  assert.equal(encrypted.plaintextSha256, createHash("sha256").update(sensitive).digest("hex"));
  assert.equal(encrypted.ciphertextSha256, createHash("sha256").update(ciphertext).digest("hex"));
  assert.doesNotMatch(ciphertext.toString("utf8"), /account 456|CHE-123/);
  const decrypted = await decryptEvidenceFile({
    inputPath: ciphertextPath,
    outputPath: restoredPath,
    identity: recovery.identity,
    maximumPlaintextBytes: 1024,
  });
  assert.equal(decrypted.plaintextSha256, encrypted.plaintextSha256);
  assert.equal(decrypted.ciphertextSha256, encrypted.ciphertextSha256);
  assert.equal(await readFile(restoredPath, "utf8"), sensitive);
  await assert.rejects(decryptEvidenceFile({
    inputPath: ciphertextPath,
    outputPath: path.join(root, "wrong.txt"),
    identity: wrong.identity,
    maximumPlaintextBytes: 1024,
  }));
  await assert.rejects(readFile(path.join(root, "wrong.txt")), /ENOENT/);
  await assert.rejects(decryptEvidenceFile({
    inputPath: ciphertextPath,
    outputPath: restoredPath,
    identity: recovery.identity,
    maximumPlaintextBytes: 1024,
  }), /EVIDENCE_OUTPUT_EXISTS/);
  assert.equal(await readFile(restoredPath, "utf8"), sensitive);
  const symlinkedPlaintext = path.join(root, "symlinked-source.txt");
  await symlink(plaintextPath, symlinkedPlaintext);
  await assert.rejects(encryptEvidenceFile({
    inputPath: symlinkedPlaintext,
    outputPath: path.join(root, "symlinked.age"),
    authorizedRecipients: [authorized.recipient],
    recoveryRecipient: recovery.recipient,
  }));
  await assert.rejects(encryptEvidenceFile({
    inputPath: plaintextPath,
    outputPath: path.join(root, "unsafe.age"),
    authorizedRecipients: [authorized.recipient],
    recoveryRecipient: authorized.recipient,
  }), /RECOVERY_RECIPIENT_MUST_BE_DISTINCT/);
});

test("E2EE local SQLite FTS is private, bounded, and updates without duplicate rows", async () => {
  const root = await tempRoot();
  const databasePath = path.join(root, "case-one", "evidence.sqlite");
  const index = await LocalEvidenceIndex.open(databasePath);
  try {
    index.upsert({
      evidenceId: "evidence-1", title: "Commercial register",
      body: "The Swiss register records Example Person as a company officer.",
      locator: { page: 4, heading: "Officers" },
    });
    index.upsert({
      evidenceId: "evidence-2", title: "Unrelated schedule",
      body: "A public meeting took place in Bern.", locator: { row: 2 },
    });
    const matches = index.search("Swiss register", 5);
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].locator, { page: 4, heading: "Officers" });
    assert.match(matches[0].excerpt, /Swiss register/);
    index.upsert({
      evidenceId: "evidence-1", title: "Corrected register",
      body: "The corrected filing records a director appointment.",
      locator: { page: 5 },
    });
    assert.equal(index.search("Swiss register", 5).length, 0);
    assert.equal(index.search("director appointment", 5).length, 1);
    index.remove("evidence-1");
    assert.equal(index.search("director appointment", 5).length, 0);
    assert.throws(() => index.search("***", 5), /INVALID_SEARCH_QUERY/);
  } finally {
    index.close();
  }
  assert.equal((await lstat(databasePath)).mode & 0o077, 0);
});

test("device initialization persists only public state and signs with keyring material", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  const bundle = await initializeDevice(stateDirectory, secrets);
  assert.deepEqual(Object.keys(bundle).sort(), ["age_recipient", "fingerprint", "key_id", "request_public_key"]);
  const state = await loadDevice(stateDirectory, secrets);
  assert.equal((await lstat(path.join(stateDirectory, "device.json"))).mode & 0o077, 0);
  const publicBytes = await readFile(path.join(stateDirectory, "device.json"), "utf8");
  assert.doesNotMatch(publicBytes, /PRIVATE KEY|AGE-SECRET-KEY|request_private_key_pem|age_identity/);
  assert.equal((await loadDevicePublic(stateDirectory)).schema_version, 2);
  await setDeviceId(
    stateDirectory, "70000000-0000-4000-8000-000000000001", state.fingerprint,
  );
  const pairedState = await loadDevice(stateDirectory, secrets);
  let inspected = false;
  const client = new CompanionClient(
    "http://127.0.0.1:54321/functions/v1/companion",
    pairedState,
    (async (_input, init) => {
      const headers = new Headers(init?.headers);
      const body = String(init?.body);
      const bodyHash = createHash("sha256").update(body).digest("hex");
      const payload = Buffer.from([
        "poli-companion-v1", "POST", "/functions/v1/companion",
        headers.get("x-poli-signed-at"), headers.get("x-poli-nonce"), bodyHash,
      ].join("\n"));
      const spki = Buffer.from(pairedState.request_public_key.slice("ed25519-spki:".length), "base64url");
      inspected = verify(
        null, payload, { key: spki, type: "spki", format: "der" },
        Buffer.from(headers.get("x-poli-signature")!, "base64url"),
      );
      return new Response(JSON.stringify({ accepted: true }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  );
  assert.deepEqual(await client.call("lease", { job_types: ["connector_browse"], lease_seconds: 60 }),
    { accepted: true });
  assert.equal(inspected, true);
  await assert.rejects(initializeDevice(stateDirectory, secrets), /DEVICE_STATE_ALREADY_EXISTS/);
  assert.equal(secrets.items.size, 1);
  assert.throws(
    () => new CompanionClient("http://example.test/functions/v1/companion", pairedState),
    /INVALID_COMPANION_ENDPOINT/,
  );
});

test("Zotero service registration is opaque, idempotent, and public-state only", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  await initializeDevice(stateDirectory, secrets);
  const first = await addZoteroService(stateDirectory, "sPMHtLD6HHBd", 42);
  const replay = await addZoteroService(stateDirectory, "sPMHtLD6HHBd", 42);
  assert.deepEqual(replay, first);
  const schemaRefresh = await addZoteroService(stateDirectory, "sPMHtLD6HHBd", 43);
  assert.deepEqual(schemaRefresh, first);
  assert.match(first.service_id, /^[A-Za-z0-9_-]{32}$/);
  const publicState = await loadDevicePublic(stateDirectory);
  assert.deepEqual(publicState.services?.[first.service_id], {
    kind: "zotero", server_id: "sPMHtLD6HHBd", schema_version: 43,
  });
  const persisted = await readFile(path.join(stateDirectory, "device.json"), "utf8");
  assert.doesNotMatch(persisted, /Zotero-API-Key|Authorization|Bearer|PRIVATE KEY|AGE-SECRET-KEY/);
});

test("device reads reject unsafe state directories and mismatched age identities", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const aliasDirectory = path.join(root, "state-alias");
  const secrets = new MemorySecretStore();
  await initializeDevice(stateDirectory, secrets);
  await chmod(stateDirectory, 0o755);
  await assert.rejects(loadDevicePublic(stateDirectory), /UNSAFE_STATE_DIRECTORY/);
  await chmod(stateDirectory, 0o700);
  await symlink(stateDirectory, aliasDirectory);
  await assert.rejects(loadDevicePublic(aliasDirectory), /STATE_DIRECTORY_SYMLINK_DENIED/);

  const publicState = await loadDevicePublic(stateDirectory);
  const stored = await secrets.get(publicState.secret_store.item_id);
  const unrelated = await generateAgeDeviceIdentity();
  await secrets.put(publicState.secret_store.item_id, {
    ...stored, age_identity: unrelated.identity,
  });
  await assert.rejects(loadDevice(stateDirectory, secrets), /INVALID_DEVICE_STATE/);

  const deviceFile = path.join(stateDirectory, "device.json");
  const corrupted = JSON.parse(await readFile(deviceFile, "utf8")) as Record<string, unknown>;
  corrupted.request_public_key = `ed25519-spki:${"A".repeat(59)}`;
  await writeFile(deviceFile, `${JSON.stringify(corrupted)}\n`, { mode: 0o600 });
  await assert.rejects(loadDevicePublic(stateDirectory), /INVALID_DEVICE_STATE/);
});

test("local secret retirement requires the exact public fingerprint", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  const bundle = await initializeDevice(stateDirectory, secrets);
  await assert.rejects(
    retireLocalSecret(stateDirectory, "0".repeat(64), secrets),
    /INVALID_RETIRE_CONFIRMATION/,
  );
  assert.equal(secrets.items.size, 1);
  assert.deepEqual(await retireLocalSecret(stateDirectory, bundle.fingerprint, secrets), {
    fingerprint: bundle.fingerprint,
    local_secret_status: "cleared",
  });
  await assert.rejects(loadDevice(stateDirectory, secrets), /DEVICE_SECRET_NOT_FOUND/);
  assert.equal((await loadDevicePublic(stateDirectory)).fingerprint, bundle.fingerprint);
});

test("uncertain keyring writes are compensated before public state exists", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new UncertainWriteSecretStore();
  await assert.rejects(
    initializeDevice(stateDirectory, secrets),
    /SIMULATED_UNCERTAIN_KEYRING_WRITE/,
  );
  assert.equal(secrets.items.size, 0);
  await assert.rejects(readFile(path.join(stateDirectory, "device.json")), /ENOENT/);
});

test("device state hard links and stranded mutation locks fail closed", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const vault = path.join(root, "vault");
  const secrets = new MemorySecretStore();
  await mkdir(vault, { mode: 0o700 });
  const bundle = await initializeDevice(stateDirectory, secrets);
  await link(path.join(stateDirectory, "device.json"), path.join(root, "public-state-copy.json"));
  await assert.rejects(loadDevicePublic(stateDirectory), /UNSAFE_DEVICE_STATE/);
  await rm(path.join(root, "public-state-copy.json"));
  await mkdir(path.join(stateDirectory, ".device-state.poli-track-lock"), { mode: 0o700 });
  await assert.rejects(addRoot(stateDirectory, vault), /DEVICE_STATE_BUSY/);
  await assert.rejects(
    retireLocalSecret(stateDirectory, bundle.fingerprint, secrets),
    /DEVICE_STATE_BUSY/,
  );
});

test("Secret Service adapter passes private material only through bounded pipes", async () => {
  const root = await tempRoot();
  const executable = path.join(root, "secret-tool");
  await writeFile(executable, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const idIndex = args.indexOf("device-id");
if (idIndex < 0 || !args[idIndex + 1]) process.exit(9);
const directory = path.join(path.dirname(process.argv[1]), "fake-keyring");
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const item = path.join(directory, args[idIndex + 1]);
fs.writeFileSync(path.join(directory, "last-args.json"), JSON.stringify(args), { mode: 0o600 });
fs.writeFileSync(path.join(directory, "sentinel.txt"), process.env.POLI_COMPANION_TEST_SENTINEL || "", { mode: 0o600 });
if (args[0] === "store") {
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", () => fs.writeFileSync(item, Buffer.concat(chunks), { mode: 0o600 }));
} else if (args[0] === "lookup") {
  if (!fs.existsSync(item)) process.exit(1);
  process.stdout.write(fs.readFileSync(item));
} else if (args[0] === "clear") {
  if (fs.existsSync(item)) fs.unlinkSync(item);
} else process.exit(8);
`);
  await chmod(executable, 0o700);
  process.env.POLI_COMPANION_TEST_SENTINEL = "must-not-reach-secret-tool";
  const store = new SecretServiceStore(executable, 5_000);
  const itemId = "73000000-0000-4000-8000-000000000001";
  const secret = {
    request_private_key_pem: "-----BEGIN PRIVATE KEY-----\nnon-sensitive-fixture",
    age_identity: `AGE-SECRET-KEY-1${"A".repeat(24)}`,
  };
  await store.put(itemId, secret);
  assert.deepEqual(await store.get(itemId), secret);
  const argumentsText = await readFile(path.join(root, "fake-keyring", "last-args.json"), "utf8");
  assert.doesNotMatch(argumentsText, /PRIVATE KEY|AGE-SECRET-KEY/);
  assert.equal(await readFile(path.join(root, "fake-keyring", "sentinel.txt"), "utf8"), "");
  await store.clear(itemId);
  await assert.rejects(store.get(itemId), /DEVICE_SECRET_NOT_FOUND/);
  assert.throws(
    () => new SecretServiceStore(path.join(root, "missing-secret-tool"), 1_000),
    /SECRET_STORE_UNAVAILABLE/,
  );
});

test("Secret Service adapter kills oversized and stalled helpers", async () => {
  const root = await tempRoot();
  const oversized = path.join(root, "oversized-secret-tool");
  await writeFile(oversized, `#!${process.execPath}
if (process.argv[2] === "lookup") process.stdout.write(Buffer.alloc(129 * 1024, 65));
else process.exit(0);
`);
  await chmod(oversized, 0o700);
  const oversizedStore = new SecretServiceStore(oversized, 5_000);
  await assert.rejects(
    oversizedStore.get("73000000-0000-4000-8000-000000000002"),
    /SECRET_STORE_RESPONSE_TOO_LARGE/,
  );

  const stalled = path.join(root, "stalled-secret-tool");
  await writeFile(stalled, `#!${process.execPath}
setInterval(() => undefined, 1000);
`);
  await chmod(stalled, 0o700);
  const stalledStore = new SecretServiceStore(stalled, 1_000);
  await assert.rejects(
    stalledStore.get("73000000-0000-4000-8000-000000000003"),
    /SECRET_STORE_TIMEOUT/,
  );
  await chmod(stalled, 0o770);
  assert.throws(() => new SecretServiceStore(stalled, 1_000), /SECRET_STORE_UNAVAILABLE/);
});

test("legacy private JSON migration preserves identity and leaves only public state", async () => {
  const root = await tempRoot();
  const sourceDirectory = path.join(root, "source");
  const legacyDirectory = path.join(root, "legacy");
  const sourceSecrets = new MemorySecretStore();
  await initializeDevice(sourceDirectory, sourceSecrets);
  const source = await loadDevice(sourceDirectory, sourceSecrets);
  await mkdir(legacyDirectory, { mode: 0o700 });
  await writeFile(path.join(legacyDirectory, "device.json"), `${JSON.stringify({
    schema_version: 1,
    ...(source.device_id ? { device_id: source.device_id } : {}),
    key_id: source.key_id,
    request_public_key: source.request_public_key,
    request_private_key_pem: source.request_private_key_pem,
    fingerprint: source.fingerprint,
    age_recipient: source.age_recipient,
    age_identity: source.age_identity,
    roots: source.roots,
  }, null, 2)}\n`, { mode: 0o600 });
  const destinationSecrets = new MemorySecretStore();
  const migrated = await migrateLegacyDevice(legacyDirectory, destinationSecrets);
  assert.equal(migrated.fingerprint, source.fingerprint);
  const stored = await readFile(path.join(legacyDirectory, "device.json"), "utf8");
  assert.doesNotMatch(stored, /PRIVATE KEY|AGE-SECRET-KEY|request_private_key_pem|age_identity/);
  assert.equal((await loadDevice(legacyDirectory, destinationSecrets)).age_identity, source.age_identity);
});

test("concurrent device initialization never replaces the first private identity", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  const attempts = await Promise.allSettled([
    initializeDevice(stateDirectory, secrets), initializeDevice(stateDirectory, secrets),
  ]);
  assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
  assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
  const persisted = await loadDevice(stateDirectory, secrets);
  const fulfilled = attempts.find((attempt) => attempt.status === "fulfilled") as PromiseFulfilledResult<{
    fingerprint: string;
  }>;
  assert.equal(persisted.fingerprint, fulfilled.value.fingerprint);
  assert.equal(secrets.items.size, 1);
});

test("pairing recovers when activation commits but its HTTP response is lost", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  await initializeDevice(stateDirectory, secrets);
  const state = await loadDevice(stateDirectory, secrets);
  const deviceId = "70000000-0000-4000-8000-000000000004";
  const actions: string[] = [];
  const recovered = await completePairing({
    endpoint: "http://127.0.0.1:54321/functions/v1/companion",
    state, deviceId, pairingCode: "c".repeat(64),
    fetchImplementation: (async (_input, init) => {
      const action = (JSON.parse(String(init?.body)) as { action: string }).action;
      actions.push(action);
      if (action === "pair_complete") {
        return new Response(JSON.stringify({ error: { code: "SERVICE_UNAVAILABLE" } }), {
          status: 503, headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ device_id: deviceId, active: true }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  });
  assert.deepEqual(actions, ["pair_complete", "auth_check"]);
  assert.deepEqual(recovered, { device_id: deviceId, active: true });
});

test("companion runner drives real Obsidian pull and managed push effects", async () => {
  const root = await tempRoot();
  const vault = path.join(root, "vault");
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  await mkdir(vault, { mode: 0o700 });
  await mkdir(path.join(vault, "Sources"));
  const source = "# Filing\nDirector appointment.";
  await writeFile(path.join(vault, "Sources", "filing.md"), source);
  await initializeDevice(stateDirectory, secrets);
  const registered = await addRoot(stateDirectory, vault);
  let state = await loadDevice(stateDirectory, secrets);
  await setDeviceId(
    stateDirectory, "70000000-0000-4000-8000-000000000002", state.fingerprint,
  );
  state = await loadDevice(stateDirectory, secrets);
  const revision = createHash("sha256").update(source).digest("hex");
  const pullCalls: Array<{ action: string; input: Record<string, unknown> }> = [];
  const pullClient = {
    async call(action: string, input: Record<string, unknown>) {
      pullCalls.push({ action, input });
      if (action === "lease") return { job_id: "71000000-0000-4000-8000-000000000001", job_type: "connector_sync", lease_token: "a".repeat(64) };
      if (action === "context") return {
        job_id: "71000000-0000-4000-8000-000000000001", job_type: "connector_sync",
        connector_type: "obsidian", local_root_id: registered.root_id,
        selected_remote_ids: [],
        investigation_slug: "case-one", direction: "pull",
        items: [{ action: "add", remote_id: "Sources/filing.md", remote_revision: revision,
          byte_size: Buffer.byteLength(source), detail: { media_type: "text/markdown" } }],
      };
      return { state: action === "complete" ? "completed" : "running" };
    },
  } as unknown as CompanionClient;
  assert.deepEqual(await runOneCompanionJob(pullClient, state), {
    state: "completed", job_id: "71000000-0000-4000-8000-000000000001", job_type: "connector_sync",
  });
  const pullCompletion = pullCalls.find((call) => call.action === "complete")!;
  assert.deepEqual(pullCompletion.input.result, { items: [{
    remote_id: "Sources/filing.md", status: "applied", remote_revision: revision,
    content_markdown: source,
  }] });

  const pushCalls: Array<{ action: string; input: Record<string, unknown> }> = [];
  const pushClient = {
    async call(action: string, input: Record<string, unknown>) {
      pushCalls.push({ action, input });
      if (action === "lease") return { job_id: "71000000-0000-4000-8000-000000000002", job_type: "connector_sync", lease_token: "b".repeat(64) };
      if (action === "context") return {
        job_id: "71000000-0000-4000-8000-000000000002", job_type: "connector_sync",
        connector_type: "obsidian", local_root_id: registered.root_id,
        selected_remote_ids: [],
        investigation_slug: "case-one", direction: "push",
        items: [{ action: "add", remote_id: "Poli-Track/case-one/briefing.md",
          local_object_type: "note", local_object_id: "72000000-0000-4000-8000-000000000001",
          byte_size: 17, detail: { managed_destination: true, local_version: 3 },
          content_markdown: "Managed briefing.", local_version: 3 }],
      };
      return { state: action === "complete" ? "completed" : "running" };
    },
  } as unknown as CompanionClient;
  assert.equal((await runOneCompanionJob(pushClient, state)).state, "completed");
  const managed = await readFile(path.join(vault, "Poli-Track", "case-one", "briefing.md"), "utf8");
  assert.match(managed, /poli_track_id: "72000000-0000-4000-8000-000000000001"/);
  assert.match(managed, /Managed briefing\./);
  const pushCompletion = pushCalls.find((call) => call.action === "complete")!;
  assert.equal((pushCompletion.input.result as { items: Array<Record<string, unknown>> }).items[0].source_local_version, "3");
});

test("companion runner pulls a selected Zotero item through the canonical job lifecycle", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  await initializeDevice(stateDirectory, secrets);
  const registered = await addZoteroService(stateDirectory, "sPMHtLD6HHBd", 42);
  const state = await loadDevice(stateDirectory, secrets);
  const parent = {
    key: "ITEM2345", version: 7,
    data: {
      key: "ITEM2345", version: 7, itemType: "report", title: "Official filing",
      creators: [], tags: [], collections: ["ABCD2345"], dateModified: "2026-08-03T08:00:00Z",
    },
  };
  const zoteroFetch = (async (input) => {
    const pathname = new URL(String(input)).pathname;
    const value = pathname.endsWith("/items/ITEM2345") ? parent
      : pathname.endsWith("/items/ITEM2345/children") ? [] : undefined;
    if (value === undefined) throw new Error(`UNEXPECTED_TEST_REQUEST:${pathname}`);
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: {
        "Content-Type": "application/json", "Zotero-API-Version": "3",
        "Zotero-Server-ID": "sPMHtLD6HHBd", "Zotero-Schema-Version": "42",
        "Last-Modified-Version": "17",
      },
    });
  }) as typeof fetch;
  const expected = await new ZoteroLocalClient({
    server_id: "sPMHtLD6HHBd", schema_version: 42, api_version: 3,
  }, zoteroFetch).readSelectedItem("item:ITEM2345", ["collection:ABCD2345"]);
  const calls: Array<{ action: string; input: Record<string, unknown> }> = [];
  const client = {
    async call(action: string, input: Record<string, unknown>) {
      calls.push({ action, input });
      if (action === "lease") return {
        job_id: "71000000-0000-4000-8000-000000000003",
        job_type: "connector_sync", lease_token: "c".repeat(64),
      };
      if (action === "context") return {
        job_id: "71000000-0000-4000-8000-000000000003", job_type: "connector_sync",
        connector_type: "zotero", local_root_id: registered.service_id,
        selected_remote_ids: ["collection:ABCD2345"], investigation_slug: "case-one",
        direction: "pull", items: [{
          action: "add", remote_id: "item:ITEM2345", remote_revision: expected.object.remote_revision,
          byte_size: expected.object.byte_size, detail: expected.object.detail,
        }],
      };
      return { state: action === "complete" ? "completed" : "running" };
    },
  } as unknown as CompanionClient;
  assert.deepEqual(await runOneCompanionJob(client, state, zoteroFetch), {
    state: "completed", job_id: "71000000-0000-4000-8000-000000000003", job_type: "connector_sync",
  });
  assert.deepEqual(calls.find((call) => call.action === "complete")?.input.result, {
    items: [{
      remote_id: "item:ITEM2345", status: "applied",
      remote_revision: expected.object.remote_revision,
      content_markdown: expected.content_markdown,
    }],
  });
  assert.equal(expected.content_markdown, `# Official filing

- Zotero item: \`ITEM2345\`
- Item type: report
`);
});

test("companion runner preserves bounded Zotero provider backoff in the durable retry", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  await initializeDevice(stateDirectory, secrets);
  const registered = await addZoteroService(stateDirectory, "sPMHtLD6HHBd", 42);
  const state = await loadDevice(stateDirectory, secrets);
  const calls: Array<{ action: string; input: Record<string, unknown> }> = [];
  const client = {
    async call(action: string, input: Record<string, unknown>) {
      calls.push({ action, input });
      if (action === "lease") return {
        job_id: "71000000-0000-4000-8000-000000000005",
        job_type: "connector_browse", lease_token: "e".repeat(64),
      };
      if (action === "context") return {
        job_id: "71000000-0000-4000-8000-000000000005", job_type: "connector_browse",
        connector_type: "zotero", local_root_id: registered.service_id,
        selected_remote_ids: ["collection:ABCD2345"], investigation_slug: "case-one",
        query: { maximum_items: 10, maximum_bytes: 100_000 }, items: [],
      };
      return { state: action === "fail" ? "created" : "running" };
    },
  } as unknown as CompanionClient;
  const unavailable = (async () => new Response(JSON.stringify({ error: "busy" }), {
    status: 503,
    headers: {
      "Content-Type": "application/json", "Zotero-API-Version": "3",
      "Zotero-Server-ID": "sPMHtLD6HHBd", "Zotero-Schema-Version": "42",
      Backoff: "120",
    },
  })) as typeof fetch;

  assert.equal((await runOneCompanionJob(client, state, unavailable)).state, "failed");
  const failure = calls.find((call) => call.action === "fail")?.input;
  assert.deepEqual(failure, {
    job_id: "71000000-0000-4000-8000-000000000005", lease_token: "e".repeat(64),
    error: {
      code: "ZOTERO_SERVICE_UNAVAILABLE",
      message: "A required companion dependency is temporarily unavailable.",
    },
    retryable: true, retry_delay_seconds: 120,
  });
});

test("companion runner pushes only the confirmed managed Zotero note version", async () => {
  const root = await tempRoot();
  const stateDirectory = path.join(root, "state");
  const secrets = new MemorySecretStore();
  await initializeDevice(stateDirectory, secrets);
  const registered = await addZoteroService(stateDirectory, "sPMHtLD6HHBd", 42);
  const state = await loadDevice(stateDirectory, secrets);
  const stableId = "72000000-0000-4000-8000-000000000005";
  const remoteId = managedZoteroItemId(stableId);
  const itemKey = remoteId.slice(5);
  const collectionKey = managedZoteroItemId("00000000-0000-4000-8000-000000000001").slice(5);
  let item: Record<string, unknown> | undefined;
  const localFetch = (async (input, init) => {
    const pathname = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    const headers = {
      "Content-Type": "application/json", "Zotero-API-Version": "3",
      "Zotero-Server-ID": "sPMHtLD6HHBd", "Zotero-Schema-Version": "42",
      "Last-Modified-Version": item ? "12" : "11",
    };
    if (pathname === `/api/users/0/collections/${collectionKey}` && method === "GET") {
      return new Response(JSON.stringify({
        key: collectionKey, version: 11,
        data: { key: collectionKey, version: 11, name: "Poli-Track", parentCollection: false },
      }), { status: 200, headers });
    }
    if (pathname === `/api/users/0/items/${itemKey}` && method === "GET") {
      return new Response(JSON.stringify(item ?? {}), { status: item ? 200 : 404, headers });
    }
    if (pathname === "/api/local/authorize" && method === "POST") {
      return new Response(JSON.stringify({ key: "A".repeat(32), remember: false }), { status: 200, headers });
    }
    if (pathname === "/api/users/0/items" && method === "POST") {
      const created = (JSON.parse(String(init?.body)) as Array<Record<string, unknown>>)[0];
      item = { key: itemKey, version: 12, data: { ...created, key: itemKey, version: 12 } };
      return new Response(JSON.stringify({
        successful: { "0": { key: itemKey, version: 12 } }, unchanged: {}, failed: {},
      }), { status: 200, headers: { ...headers, "Last-Modified-Version": "12" } });
    }
    if (pathname === `/api/users/0/items/${itemKey}/children` && method === "GET") {
      return new Response("[]", { status: 200, headers: { ...headers, "Last-Modified-Version": "12" } });
    }
    throw new Error(`UNEXPECTED_TEST_REQUEST:${method}:${pathname}`);
  }) as typeof fetch;
  const calls: Array<{ action: string; input: Record<string, unknown> }> = [];
  const client = {
    async call(action: string, input: Record<string, unknown>) {
      calls.push({ action, input });
      if (action === "lease") return {
        job_id: "71000000-0000-4000-8000-000000000004",
        job_type: "connector_sync", lease_token: "d".repeat(64),
      };
      if (action === "context") return {
        job_id: "71000000-0000-4000-8000-000000000004", job_type: "connector_sync",
        connector_type: "zotero", local_root_id: registered.service_id,
        selected_remote_ids: ["collection:ABCD2345"], investigation_slug: "case-one",
        direction: "push", items: [{
          action: "add", remote_id: remoteId, local_object_type: "note", local_object_id: stableId,
          byte_size: 18, detail: { managed_destination: true, local_version: 4 },
          content_markdown: "Confirmed version.", local_version: 4,
        }],
      };
      return { state: action === "complete" ? "completed" : "running" };
    },
  } as unknown as CompanionClient;
  assert.equal((await runOneCompanionJob(client, state, localFetch)).state, "completed");
  const result = calls.find((call) => call.action === "complete")?.input.result as {
    items: Array<Record<string, unknown>>;
  };
  assert.equal(result.items[0].remote_id, remoteId);
  assert.equal(result.items[0].status, "applied");
  assert.equal(result.items[0].source_local_version, "4");
  assert.match(String(result.items[0].remote_revision), /^zotero-local-v3:12:[0-9a-f]{64}$/);
});
