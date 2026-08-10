import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, lstat, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import type {
  AnalysisResult,
  AnalysisWorkerQueue,
  ArtifactSource,
  EvidenceContext,
  JobHandler,
  KeyUnwrapper,
  MalwareScanner,
  SafeFailure,
  SafeProgress,
  TextChunk,
  WorkerLease,
  WorkerQueue,
  WorkerResult,
} from "../src/contracts.js";
import { parseAnalysisResult, parseEvidenceContext, parseLease } from "../src/contracts.js";
import { createAnalysisHandler } from "../src/analysis-handler.js";
import { ClamAvScanner } from "../src/clamav.js";
import { chunkTextFile } from "../src/chunks.js";
import { loadConfig, parseWorkerJobTypes } from "../src/config.js";
import { createEvidenceHandler } from "../src/evidence-handler.js";
import { decryptEvidenceEnvelope, evidenceAad } from "../src/evidence-envelope.js";
import { startupErrorCode, WorkerFailure } from "../src/errors.js";
import { detectMediaType } from "../src/mime.js";
import { WorkerRunner } from "../src/runner.js";
import { checkRuntimeSecrets, prepareRuntimeSecrets } from "../src/secret-preparer.js";
import { SupabaseArtifactSource } from "../src/storage.js";
import { assertVaultHealth, VaultTransitKeyUnwrapper } from "../src/vault.js";

const temporaryRoots: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "poli-newsroom-worker-"));
  temporaryRoots.push(root);
  await chmod(root, 0o700);
  return root;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function envelope(plaintext: Buffer, key: Buffer, encryptionContext: string): Buffer {
  const magic = Buffer.from([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(evidenceAad(encryptionContext));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([magic, nonce, ciphertext, cipher.getAuthTag()]);
}

function baseLease(): WorkerLease {
  return {
    job_id: "54000000-0000-4000-8000-000000000004",
    investigation_id: "53000000-0000-4000-8000-000000000001",
    job_type: "evidence_verify",
    input: { evidence_version_id: "56000000-0000-4000-8000-000000000001" },
    attempt: 1,
    max_attempts: 5,
    lease_token: "1".repeat(64),
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

test("database response contracts reject extra fields and malformed identities", () => {
  const lease = baseLease();
  assert.deepEqual(parseLease(lease), lease);
  assert.throws(() => parseLease({ ...lease, raw_access_token: "must-not-pass" }), /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseLease({ ...lease, job_id: "not-a-uuid" }), /INVALID_WORKER_DATABASE_RESPONSE/);

  const context: EvidenceContext = {
    job_id: lease.job_id,
    investigation_id: lease.investigation_id!,
    evidence_id: "55000000-0000-4000-8000-000000000001",
    evidence_version_id: "56000000-0000-4000-8000-000000000001",
    encryption_mode: "server_searchable",
    blob_path: "private/53000000-0000-4000-8000-000000000001/55000000-0000-4000-8000-000000000001/1",
    plaintext_sha256: "a".repeat(64), ciphertext_sha256: "b".repeat(64), size_bytes: 128,
    media_type: "text/plain", wrapped_key_ref: "vault:v1:wrapped", locators: [],
    derivation: {}, verification_state: "pending_hash",
  };
  assert.deepEqual(parseEvidenceContext(context), context);
  assert.throws(() => parseEvidenceContext({ ...context, size_bytes: 2_000_000_000 }), /INVALID_WORKER_DATABASE_RESPONSE/);
});

test("analysis job types and result envelopes are strict and bounded", () => {
  const analysisTypes = [
    "evidence_compare", "entity_resolve_candidates", "case_graph_trace",
    "case_timeline_build", "contradictions_find", "dossier_build",
  ].join(",");
  assert.equal(parseWorkerJobTypes(analysisTypes).length, 6);
  assert.equal(parseWorkerJobTypes(`evidence_verify,connector_browse,connector_sync,connector_watch_renew,${analysisTypes}`).length, 10);
  assert.throws(() => parseWorkerJobTypes("connector_browse,case_graph_trace"), /DRIVE_WORKER_REQUIRES_BROWSE_SYNC_AND_WATCH/);

  const lease: WorkerLease = {
    ...baseLease(), job_type: "case_graph_trace",
    input: { entity_id: "84000000-0000-4000-8000-000000000001", maximum_depth: 2, maximum_edges: 50 },
  };
  const result: AnalysisResult = {
    format: "poli-track-analysis-v1", analysis_version: "deterministic-v1",
    job_type: "case_graph_trace", investigation_id: lease.investigation_id!,
    candidate_only: true, method: "case_scoped_cycle_safe_breadth_first_graph_v1",
    summary: { returned_edges: 1 }, items: [{ evidence_version_id: "86000000-0000-4000-8000-000000000001" }],
    warnings: ["Candidate-only result."], source_fingerprint_sha256: "a".repeat(64),
  };
  assert.deepEqual(parseAnalysisResult(result, lease), result);
  assert.throws(() => parseAnalysisResult({ ...result, raw_private_token: "must-not-pass" }, lease), /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseAnalysisResult({ ...result, job_type: "dossier_build" }, lease), /INVALID_WORKER_DATABASE_RESPONSE/);
  assert.throws(() => parseAnalysisResult({ ...result, candidate_only: false }, lease), /INVALID_WORKER_DATABASE_RESPONSE/);
});

test("AES-256-GCM evidence envelopes authenticate bytes and encryption context", async () => {
  const root = await temporaryRoot();
  const key = randomBytes(32);
  const encryptionContext = randomUUID();
  const plaintext = Buffer.from("Complete filing evidence: Example Person is an officer.\n", "utf8");
  const encrypted = envelope(plaintext, key, encryptionContext);
  const inputPath = path.join(root, "evidence.bin");
  const outputPath = path.join(root, "evidence.txt");
  await writeFile(inputPath, encrypted, { mode: 0o600 });
  const result = await decryptEvidenceEnvelope({
    inputPath, outputPath, key, encryptionContext, maximumPlaintextBytes: 1024,
    signal: new AbortController().signal,
  });
  assert.equal(result.plaintextSha256, sha256(plaintext));
  assert.equal(await readFile(outputPath, "utf8"), plaintext.toString("utf8"));

  const tampered = Buffer.from(encrypted);
  tampered[24] = (tampered[24] ?? 0) ^ 1;
  await writeFile(path.join(root, "tampered.bin"), tampered, { mode: 0o600 });
  await assert.rejects(decryptEvidenceEnvelope({
    inputPath: path.join(root, "tampered.bin"), outputPath: path.join(root, "tampered.txt"),
    key, encryptionContext, maximumPlaintextBytes: 1024, signal: new AbortController().signal,
  }), (error: unknown) => error instanceof WorkerFailure && error.code === "EVIDENCE_AUTHENTICATION_FAILED");
  await assert.rejects(decryptEvidenceEnvelope({
    inputPath, outputPath: path.join(root, "wrong-context.txt"), key,
    encryptionContext: randomUUID(), maximumPlaintextBytes: 1024,
    signal: new AbortController().signal,
  }), (error: unknown) => error instanceof WorkerFailure && error.code === "EVIDENCE_AUTHENTICATION_FAILED");
});

test("private Supabase storage adapter streams exact bytes with authorization and no redirects", async () => {
  const root = await temporaryRoot();
  const artifact = Buffer.from("encrypted-artifact-bytes");
  let observedPath = "";
  const server = createHttpServer((request, response) => {
    observedPath = request.url ?? "";
    assert.equal(request.headers.apikey, "service-secret");
    assert.equal(request.headers.authorization, "Bearer service-secret");
    response.writeHead(200, { "content-length": artifact.length, "content-type": "application/octet-stream" });
    response.end(artifact);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert(address && typeof address === "object");
    const source = new SupabaseArtifactSource(new URL(`http://127.0.0.1:${address.port}`), "service-secret");
    const destination = path.join(root, "downloaded.bin");
    const result = await source.download(
      "private/53000000-0000-4000-8000-000000000001/55000000-0000-4000-8000-000000000001/1",
      destination, artifact.length, new AbortController().signal,
    );
    assert.equal(result.sha256, sha256(artifact));
    assert.deepEqual(await readFile(destination), artifact);
    assert.equal(observedPath,
      "/storage/v1/object/authenticated/newsroom-evidence/private/53000000-0000-4000-8000-000000000001/55000000-0000-4000-8000-000000000001/1");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Vault Transit adapter sends only the wrapped DEK and accepts exactly 32 plaintext bytes", async () => {
  const key = randomBytes(32);
  let requestBody = "";
  const server = createHttpServer((request, response) => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/transit/decrypt/newsroom-evidence");
    assert.equal(request.headers["x-vault-token"], "vault-token");
    request.on("data", (chunk) => { requestBody += String(chunk); });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: { plaintext: key.toString("base64") } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert(address && typeof address === "object");
    const unwrap = new VaultTransitKeyUnwrapper({
      address: new URL(`http://127.0.0.1:${address.port}`), token: "vault-token",
      mount: "transit", keyName: "newsroom-evidence",
    });
    const result = await unwrap.unwrap("vault:v1:YWJjZGVmZ2hpamtsbW5vcA==", new AbortController().signal);
    assert.deepEqual(result, key);
    assert.deepEqual(JSON.parse(requestBody), { ciphertext: "vault:v1:YWJjZGVmZ2hpamtsbW5vcA==" });
    assert.doesNotMatch(requestBody, /artifact|plaintext/i);
    result.fill(0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Vault health check accepts only an unsealed healthy response", async () => {
  let status = 200;
  const server = createHttpServer((request, response) => {
    assert.equal(request.url, "/v1/sys/health?standbyok=true&perfstandbyok=true");
    response.writeHead(status, { "content-type": "application/json" });
    response.end(status === 200 ? '{"initialized":true,"sealed":false}' : '{"sealed":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert(address && typeof address === "object");
    const url = new URL(`http://127.0.0.1:${address.port}`);
    await assert.doesNotReject(assertVaultHealth(url, new AbortController().signal));
    status = 503;
    await assert.rejects(
      assertVaultHealth(url, new AbortController().signal),
      (error: unknown) => error instanceof WorkerFailure && error.code === "VAULT_UNAVAILABLE",
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("production config reads the database credential from exactly one secret source", async () => {
  const root = await temporaryRoot();
  const databaseSecret = path.join(root, "database-url");
  const serviceSecret = path.join(root, "service-role-key");
  const vaultSecret = path.join(root, "vault-token");
  await writeFile(
    databaseSecret,
    "postgresql://worker:secret@database.example.test:5432/postgres?sslmode=verify-full\n",
    { mode: 0o600 },
  );
  await writeFile(serviceSecret, "service-role-secret\n", { mode: 0o600 });
  await writeFile(vaultSecret, "vault-secret\n", { mode: 0o600 });
  const names = [
    "WORKER_DATABASE_URL", "WORKER_DATABASE_URL_FILE", "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SERVICE_ROLE_KEY_FILE", "VAULT_TOKEN", "VAULT_TOKEN_FILE",
    "SUPABASE_URL", "VAULT_ADDR", "CLAMAV_SOCKET", "WORKER_TMP_DIR",
    "WORKER_IDENTITY", "WORKER_LEASE_SECONDS", "WORKER_HEARTBEAT_SECONDS",
    "WORKER_POLL_MS", "WORKER_MAX_INDEX_BYTES", "WORKER_PARSER_VERSION",
    "VAULT_NAMESPACE", "VAULT_TRANSIT_MOUNT", "VAULT_TRANSIT_KEY", "WORKER_JOB_TYPES",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    process.env.WORKER_DATABASE_URL_FILE = databaseSecret;
    process.env.SUPABASE_SERVICE_ROLE_KEY_FILE = serviceSecret;
    process.env.VAULT_TOKEN_FILE = vaultSecret;
    process.env.SUPABASE_URL = "https://data.example.test";
    process.env.VAULT_ADDR = "https://vault.example.test";
    process.env.CLAMAV_SOCKET = path.join(root, "clamd.sock");
    process.env.WORKER_TMP_DIR = path.join(root, "plaintext");
    const config = await loadConfig();
    assert.equal(
      config.databaseUrl,
      "postgresql://worker:secret@database.example.test:5432/postgres?sslmode=verify-full",
    );
    assert.equal(config.evidence?.supabaseServiceRoleKey, "service-role-secret");
    assert.equal(config.vault?.token, "vault-secret");

    process.env.WORKER_TMP_DIR = "relative-plaintext";
    await assert.rejects(loadConfig(), /INVALID_WORKER_TMP_DIR/);
    process.env.WORKER_TMP_DIR = "/";
    await assert.rejects(loadConfig(), /INVALID_WORKER_TMP_DIR/);
    process.env.WORKER_TMP_DIR = path.join(root, "plaintext");
    process.env.CLAMAV_SOCKET = "relative-clamd.sock";
    await assert.rejects(loadConfig(), /INVALID_CLAMAV_SOCKET/);
    process.env.CLAMAV_SOCKET = "/";
    await assert.rejects(loadConfig(), /INVALID_CLAMAV_SOCKET/);
    process.env.CLAMAV_SOCKET = path.join(root, "clamd.sock");

    process.env.WORKER_DATABASE_URL = "postgresql://other:secret@database.example.test/postgres";
    await assert.rejects(loadConfig(), /CONFIGURE_EXACTLY_ONE_WORKER_DATABASE_URL_SOURCE/);
    delete process.env.WORKER_DATABASE_URL;
    await writeFile(databaseSecret, "postgresql://worker:secret@database.example.test/postgres\n");
    await assert.rejects(loadConfig(), /INVALID_WORKER_DATABASE_URL/);
    await writeFile(
      databaseSecret,
      "postgresql://worker:secret@database.example.test/postgres?sslmode=verify-full&sslmode=disable\n",
    );
    await assert.rejects(loadConfig(), /INVALID_WORKER_DATABASE_URL/);
    await writeFile(databaseSecret, "postgresql://worker:secret@127.0.0.1/postgres\n");
    await assert.doesNotReject(loadConfig());
    process.env.SUPABASE_URL = "ftp://127.0.0.1";
    await assert.rejects(loadConfig(), /INVALID_SUPABASE_URL/);
    process.env.SUPABASE_URL = "https://data.example.test/proxy-prefix";
    await assert.rejects(loadConfig(), /INVALID_SUPABASE_URL/);
    process.env.SUPABASE_URL = "https://data.example.test";
    process.env.VAULT_ADDR = "https://vault.example.test/proxy-prefix";
    await assert.rejects(loadConfig(), /INVALID_VAULT_ADDR/);
    process.env.VAULT_ADDR = "ftp://127.0.0.1";
    await assert.rejects(loadConfig(), /INVALID_VAULT_ADDR/);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("analysis-only configuration requires no evidence or connector service capabilities", async () => {
  const names = [
    "WORKER_DATABASE_URL", "WORKER_DATABASE_URL_FILE", "WORKER_JOB_TYPES",
    "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_ROLE_KEY_FILE",
    "VAULT_ADDR", "VAULT_TOKEN", "VAULT_TOKEN_FILE", "CLAMAV_SOCKET",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    process.env.WORKER_DATABASE_URL = "postgresql://analysis:secret@127.0.0.1/postgres";
    process.env.WORKER_JOB_TYPES = "dossier_build,case_graph_trace";
    const config = await loadConfig();
    assert.deepEqual(config.jobTypes, ["dossier_build", "case_graph_trace"]);
    assert.equal(config.evidence, undefined);
    assert.equal(config.vault, undefined);
    assert.equal(config.googleDrive, undefined);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("startup diagnostics expose only bounded internal error codes", () => {
  assert.equal(
    startupErrorCode(new WorkerFailure("VAULT_UNAVAILABLE", "contains operational detail")),
    "VAULT_UNAVAILABLE",
  );
  assert.equal(startupErrorCode(new Error("INVALID_WORKER_DATABASE_URL")), "INVALID_WORKER_DATABASE_URL");
  assert.equal(startupErrorCode(new Error("password authentication failed for secret-user")), "WORKER_STARTUP_FAILED");
  assert.equal(startupErrorCode({ code: "ECONNREFUSED" }), "WORKER_STARTUP_FAILED");
});

test("secret preparer copies only bounded values into a private tmpfs", async () => {
  const source = await temporaryRoot();
  const output = await mkdtemp("/dev/shm/poli-newsroom-worker-secrets-");
  temporaryRoots.push(output);
  await chmod(output, 0o700);
  const values = new Map([
    ["worker_database_url", "postgresql://worker:secret@database.example/postgres?sslmode=verify-full"],
    ["supabase_service_role_key", "service-role-value"],
    ["vault_token", "vault-token-value"],
  ]);
  for (const [name, value] of values) await writeFile(path.join(source, name), `${value}\n`, { mode: 0o600 });
  const uid = 1000;
  const gid = 1000;
  assert.equal(await prepareRuntimeSecrets({ sourceDirectory: source, outputDirectory: output, ownerUid: uid, ownerGid: gid }), 3);
  assert.deepEqual(await readdir(output), [...values.keys()].sort());
  for (const [name, value] of values) {
    const target = path.join(output, name);
    const metadata = await lstat(target);
    assert.equal(metadata.mode & 0o777, 0o400);
    assert.equal(metadata.uid, uid);
    assert.equal(metadata.gid, gid);
    assert.equal(await readFile(target, "utf8"), value);
  }
  await assert.doesNotReject(checkRuntimeSecrets({ outputDirectory: output, ownerUid: uid, ownerGid: gid }));
  await chmod(path.join(output, "vault_token"), 0o600);
  await assert.rejects(
    checkRuntimeSecrets({ outputDirectory: output, ownerUid: uid, ownerGid: gid }),
    /INVALID_RUNTIME_SECRET/,
  );
  await assert.rejects(
    prepareRuntimeSecrets({ sourceDirectory: source, outputDirectory: await temporaryRoot(), ownerUid: uid, ownerGid: gid }),
    /RUNTIME_SECRETS_NOT_TMPFS/,
  );
});

test("Drive-enabled secret preparation copies the exact five-file capability set", async () => {
  const previousJobTypes = process.env.WORKER_JOB_TYPES;
  const source = await temporaryRoot();
  const output = await mkdtemp("/dev/shm/poli-newsroom-drive-secrets-");
  temporaryRoots.push(output);
  await chmod(output, 0o700);
  const values = new Map([
    ["worker_database_url", "postgresql://worker:secret@database.example/postgres?sslmode=verify-full"],
    ["supabase_service_role_key", "service-role-value"],
    ["vault_token", "vault-token-value"],
    ["google_drive_client_id", "google-client-id"],
    ["google_drive_client_secret", "google-client-secret"],
  ]);
  try {
    process.env.WORKER_JOB_TYPES = "evidence_verify,connector_browse,connector_sync,connector_watch_renew";
    for (const [name, value] of values) await writeFile(path.join(source, name), `${value}\n`, { mode: 0o600 });
    assert.equal(await prepareRuntimeSecrets({
      sourceDirectory: source, outputDirectory: output, ownerUid: 1000, ownerGid: 1000,
    }), 5);
    assert.deepEqual(await readdir(output), [...values.keys()].sort());
    await assert.doesNotReject(checkRuntimeSecrets({ outputDirectory: output, ownerUid: 1000, ownerGid: 1000 }));
  } finally {
    if (previousJobTypes === undefined) delete process.env.WORKER_JOB_TYPES;
    else process.env.WORKER_JOB_TYPES = previousJobTypes;
  }
});

test("analysis-only secret preparation copies only the database capability", async () => {
  const previousJobTypes = process.env.WORKER_JOB_TYPES;
  const source = await temporaryRoot();
  const output = await mkdtemp("/dev/shm/poli-newsroom-analysis-secrets-");
  temporaryRoots.push(output);
  await chmod(output, 0o700);
  try {
    process.env.WORKER_JOB_TYPES = "dossier_build,case_graph_trace";
    await writeFile(
      path.join(source, "worker_database_url"),
      "postgresql://analysis:secret@database.example/postgres?sslmode=verify-full\n",
      { mode: 0o600 },
    );
    assert.equal(await prepareRuntimeSecrets({
      sourceDirectory: source, outputDirectory: output, ownerUid: 1000, ownerGid: 1000,
    }), 1);
    assert.deepEqual(await readdir(output), ["worker_database_url"]);
    await assert.doesNotReject(checkRuntimeSecrets({ outputDirectory: output, ownerUid: 1000, ownerGid: 1000 }));
  } finally {
    if (previousJobTypes === undefined) delete process.env.WORKER_JOB_TYPES;
    else process.env.WORKER_JOB_TYPES = previousJobTypes;
  }
});

test("ClamAV adapter drives VERSION and framed INSTREAM over a private Unix socket", async () => {
  const root = await temporaryRoot();
  const socketPath = path.join(root, "clamd.sock");
  const evidence = Buffer.from("scanner receives these complete bytes");
  const evidencePath = path.join(root, "evidence.txt");
  await writeFile(evidencePath, evidence, { mode: 0o600 });
  let scanned = Buffer.alloc(0);
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.subarray(0, 9).toString("binary") === "zVERSION\0") {
        socket.end("ClamAV 1.5.3/28081/Mon Aug  3 06:25:52 2026\0");
        return;
      }
      const prefix = Buffer.from("zINSTREAM\0");
      if (buffer.length < prefix.length || !buffer.subarray(0, prefix.length).equals(prefix)) return;
      let offset = prefix.length;
      const chunks: Buffer[] = [];
      while (buffer.length >= offset + 4) {
        const size = buffer.readUInt32BE(offset);
        if (size === 0) {
          scanned = Buffer.concat(chunks);
          socket.end("stream: OK\0");
          return;
        }
        if (buffer.length < offset + 4 + size) return;
        chunks.push(buffer.subarray(offset + 4, offset + 4 + size));
        offset += 4 + size;
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    const result = await new ClamAvScanner(socketPath, 5_000).scan(evidencePath, new AbortController().signal);
    assert.deepEqual(result, {
      clean: true,
      engine: "ClamAV",
      signatureVersion: "ClamAV 1.5.3/28081/Mon Aug  3 06:25:52 2026",
    });
    assert.deepEqual(scanned, evidence);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("ClamAV adapter rejects a VERSION reply without a numeric signature database", async () => {
  const root = await temporaryRoot();
  const socketPath = path.join(root, "clamd.sock");
  const evidencePath = path.join(root, "evidence.txt");
  await writeFile(evidencePath, "must not be scanned after invalid version metadata", { mode: 0o600 });
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.once("data", () => socket.end("ClamAV 1.5.3/not-a-database/unsafe\nmetadata\0"));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    await assert.rejects(
      new ClamAvScanner(socketPath, 5_000).scan(evidencePath, new AbortController().signal),
      (error: unknown) => error instanceof WorkerFailure && error.code === "INVALID_CLAMAV_VERSION",
    );
    assert.equal(connections, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("MIME and chunk extraction read complete UTF-8 content with concrete line locators", async () => {
  const root = await temporaryRoot();
  const body = "  First filing line.  \nSecond line names Example Person.\nThird line names Example Company.\n";
  const inputPath = path.join(root, "filing.txt");
  await writeFile(inputPath, body, { mode: 0o600 });
  assert.equal(await detectMediaType(inputPath, "text/plain"), "text/plain");
  const chunks: TextChunk[] = [];
  for await (const chunk of chunkTextFile(inputPath, new AbortController().signal)) chunks.push(chunk);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0]?.content, body.slice(0, -1));
  assert.deepEqual(chunks[0]?.locator, { line_from: 1, line_to: 3 });
  const invalidPath = path.join(root, "invalid-late.txt");
  await writeFile(invalidPath, Buffer.concat([Buffer.alloc(9_000, 0x61), Buffer.from([0xff])]));
  await assert.rejects(
    detectMediaType(invalidPath, "text/plain"),
    (error: unknown) => error instanceof WorkerFailure && error.code === "INVALID_TEXT_ENCODING",
  );
});

class EvidenceQueue implements WorkerQueue {
  readonly leaseValue = baseLease();
  readonly context: EvidenceContext;
  readonly checks: Array<{ type: string; passed: boolean; input: string; detail: Record<string, unknown> }> = [];
  readonly chunks: TextChunk[] = [];

  constructor(context: EvidenceContext) { this.context = context; }
  async lease(): Promise<WorkerLease | null> { return this.leaseValue; }
  async start(): Promise<{ state: "running" }> { return { state: "running" }; }
  async heartbeat(): Promise<{ cancel_requested: boolean }> { return { cancel_requested: false }; }
  async complete(): Promise<{ state: "completed" }> { return { state: "completed" }; }
  async fail(): Promise<{ state: string }> { return { state: "failed" }; }
  async evidenceContext(): Promise<EvidenceContext> { return this.context; }
  async recordEvidenceCheck(
    _lease: WorkerLease, type: "ciphertext_sha256" | "plaintext_sha256" | "malware_scan" | "mime_validation" | "locator_validation",
    passed: boolean, input: string, detail: Record<string, unknown>,
  ): Promise<{ verification_state: "pending_hash" | "verified" | "rejected" }> {
    this.checks.push({ type, passed, input, detail });
    return { verification_state: passed && type === "mime_validation" ? "verified" : passed ? "pending_hash" : "rejected" };
  }
  async storeTextChunks(_lease: WorkerLease, _version: string, chunks: TextChunk[]): Promise<{
    inserted: number; reused: number; chunk_count: number;
  }> {
    this.chunks.push(...chunks);
    return { inserted: chunks.length, reused: 0, chunk_count: chunks.length };
  }
  async close(): Promise<void> {}
}

test("evidence handler drives download, authenticated decryption, scan, MIME, and indexing end to end", async () => {
  const root = await temporaryRoot();
  const key = randomBytes(32);
  const encryptionContext = randomUUID();
  const plaintext = Buffer.from("Official filing\nExample Person is an officer of Example Company.\n", "utf8");
  const encrypted = envelope(plaintext, key, encryptionContext);
  const context: EvidenceContext = {
    job_id: baseLease().job_id, investigation_id: baseLease().investigation_id!,
    evidence_id: "55000000-0000-4000-8000-000000000001",
    evidence_version_id: "56000000-0000-4000-8000-000000000001",
    encryption_mode: "server_searchable",
    blob_path: "private/53000000-0000-4000-8000-000000000001/55000000-0000-4000-8000-000000000001/1",
    plaintext_sha256: sha256(plaintext), ciphertext_sha256: sha256(encrypted), size_bytes: encrypted.length,
    media_type: "text/plain", wrapped_key_ref: "vault:v1:wrapped-key-material", locators: [],
    derivation: { envelope_format: "poli-aes256-gcm-v1", envelope_context: encryptionContext },
    verification_state: "pending_hash",
  };
  const queue = new EvidenceQueue(context);
  const artifactSource: ArtifactSource = {
    async download(_blobPath, destinationPath) {
      await writeFile(destinationPath, encrypted, { mode: 0o600, flag: "wx" });
      return { sha256: sha256(encrypted), sizeBytes: encrypted.length };
    },
  };
  const keyUnwrapper: KeyUnwrapper = { async unwrap() { return Buffer.from(key); } };
  const malwareScanner: MalwareScanner = {
    async scan(inputPath) {
      assert.deepEqual(await readFile(inputPath), plaintext);
      return { clean: true, engine: "ClamAV", signatureVersion: "ClamAV/1.4.3/test-signatures" };
    },
  };
  const handler = createEvidenceHandler({
    queue, artifactSource, keyUnwrapper, malwareScanner, temporaryRoot: root,
    parserVersion: "plain-text-v1", maximumIndexBytes: 1024,
  });
  const stages: string[] = [];
  const result = await handler(baseLease(), {
    signal: new AbortController().signal,
    async progress(update) { stages.push(update.stage); },
  });
  assert.deepEqual(queue.checks.map((check) => [check.type, check.passed]), [
    ["ciphertext_sha256", true], ["plaintext_sha256", true],
    ["malware_scan", true], ["mime_validation", true],
  ]);
  assert.equal(queue.chunks.length, 1);
  assert.equal(queue.chunks[0]?.content, plaintext.toString("utf8").trim());
  assert.deepEqual(stages, ["evidence.download", "evidence.decrypt", "evidence.malware_scan", "evidence.mime_validation"]);
  assert.deepEqual(result, {
    evidence_version_id: context.evidence_version_id,
    verification_state: "verified",
    ciphertext_sha256: context.ciphertext_sha256,
    plaintext_sha256: context.plaintext_sha256,
    media_type: "text/plain",
    index_status: "indexed",
    indexed_chunks: 1,
  });
  assert.deepEqual(await readdir(root), []);
});

class RunnerQueue implements WorkerQueue {
  leaseValue: WorkerLease | null = baseLease();
  completed?: WorkerResult;
  failed?: { failure: SafeFailure; retryable: boolean; delay: number };
  cancelOnHeartbeat = false;
  async lease(): Promise<WorkerLease | null> { const value = this.leaseValue; this.leaseValue = null; return value; }
  async start(): Promise<{ state: "running" }> { return { state: "running" }; }
  async heartbeat(_lease: WorkerLease, _progress: SafeProgress): Promise<{ cancel_requested: boolean }> {
    return { cancel_requested: this.cancelOnHeartbeat };
  }
  async complete(_lease: WorkerLease, result: WorkerResult): Promise<{ state: "completed" }> {
    this.completed = result; return { state: "completed" };
  }
  async fail(_lease: WorkerLease, failure: SafeFailure, retryable: boolean, delay: number): Promise<{ state: string }> {
    this.failed = { failure, retryable, delay }; return { state: retryable ? "created" : "failed" };
  }
  async evidenceContext(): Promise<EvidenceContext> { throw new Error("unused"); }
  async recordEvidenceCheck(): Promise<{ verification_state: "verified" }> { throw new Error("unused"); }
  async storeTextChunks(): Promise<{ inserted: number; reused: number; chunk_count: number }> { throw new Error("unused"); }
  async close(): Promise<void> {}
}

class AnalysisQueue extends RunnerQueue implements AnalysisWorkerQueue {
  readonly analysis: AnalysisResult;
  constructor(lease: WorkerLease, analysis: AnalysisResult) {
    super();
    this.leaseValue = lease;
    this.analysis = analysis;
  }
  async analysisResult(lease: WorkerLease): Promise<AnalysisResult> {
    return parseAnalysisResult(this.analysis, lease);
  }
}

function runner(queue: WorkerQueue, handler: JobHandler): WorkerRunner {
  return new WorkerRunner({
    queue, workerIdentity: "worker:test", leaseSeconds: 60,
    heartbeatSeconds: 20, pollMilliseconds: 250,
    handlers: new Map([["evidence_verify", handler]]),
  });
}

test("runner completes safe results and schedules bounded retry failures", async () => {
  const successQueue = new RunnerQueue();
  const success = await runner(successQueue, async (_lease, runtime) => {
    await runtime.progress({ stage: "test.running" });
    return { verified: true };
  }).runOnce();
  assert.equal(success, "completed");
  assert.deepEqual(successQueue.completed, { verified: true });

  const retryQueue = new RunnerQueue();
  const retry = await runner(retryQueue, async () => {
    throw new WorkerFailure("DEPENDENCY_UNAVAILABLE", "A dependency is temporarily unavailable.", {
      retryable: true, retryDelaySeconds: 45,
    });
  }).runOnce();
  assert.equal(retry, "retry_scheduled");
  assert.deepEqual(retryQueue.failed, {
    failure: { code: "DEPENDENCY_UNAVAILABLE", message: "A dependency is temporarily unavailable." },
    retryable: true, delay: 45,
  });
});

test("runner honors cooperative cancellation without attempting a stale failure transition", async () => {
  const queue = new RunnerQueue();
  queue.cancelOnHeartbeat = true;
  const state = await runner(queue, async (_lease, runtime) => {
    await runtime.progress({ stage: "test.cancellable" });
    throw new Error("must be replaced by cancellation");
  }).runOnce();
  assert.equal(state, "cancelled");
  assert.equal(queue.failed, undefined);
  assert.equal(queue.completed, undefined);
});

test("analysis handler reads the lease-bound result and completes through the shared runner", async () => {
  const lease: WorkerLease = {
    ...baseLease(), job_type: "dossier_build",
    input: { entity_id: "84000000-0000-4000-8000-000000000001", limit: 100 },
  };
  const analysis: AnalysisResult = {
    format: "poli-track-analysis-v1", analysis_version: "deterministic-v1",
    job_type: "dossier_build", investigation_id: lease.investigation_id!,
    candidate_only: true, method: "bounded_case_entity_evidence_index_v1",
    summary: { returned_records: 1 }, items: [{ change_item_id: "88000000-0000-4000-8000-000000000001" }],
    warnings: ["This is not a verified conclusion."], source_fingerprint_sha256: "b".repeat(64),
  };
  const queue = new AnalysisQueue(lease, analysis);
  const state = await new WorkerRunner({
    queue, workerIdentity: "worker:test", leaseSeconds: 60,
    heartbeatSeconds: 20, pollMilliseconds: 250,
    handlers: new Map([["dossier_build", createAnalysisHandler({ queue })]]),
  }).runOnce();
  assert.equal(state, "completed");
  assert.deepEqual(queue.completed, analysis);
});
