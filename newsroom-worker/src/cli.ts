import { ClamAvScanner } from "./clamav.js";
import { loadConfig } from "./config.js";
import { PostgresWorkerQueue } from "./database.js";
import { createEvidenceHandler } from "./evidence-handler.js";
import { startupErrorCode } from "./errors.js";
import { checkWorkerHealth } from "./health.js";
import { log } from "./logger.js";
import { WorkerRunner } from "./runner.js";
import { createGoogleDriveHandler } from "./google-drive-handler.js";
import { GoogleDriveCredentialSession } from "./google-drive-session.js";
import { checkRuntimeSecrets, prepareRuntimeSecrets } from "./secret-preparer.js";
import { SupabaseArtifactSource } from "./storage.js";
import { VaultTransitKeyUnwrapper } from "./vault.js";
import { VaultKvStore } from "./vault-kv.js";
import { createAnalysisHandler } from "./analysis-handler.js";
import { ANALYSIS_JOB_TYPES, type JobHandler } from "./contracts.js";

function assertRuntime(): void {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (major !== 22 || (minor ?? 0) < 22 || ((minor ?? 0) === 22 && (patch ?? 0) < 2)) {
    throw new Error("NODE_22_22_2_REQUIRED");
  }
}

function dropRuntimePrivileges(): void {
  if (!process.setgroups || !process.setgid || !process.setuid) throw new Error("PRIVILEGE_DROP_UNAVAILABLE");
  process.setgroups([]);
  process.setgid(1000);
  process.setuid(1000);
}

async function main(): Promise<void> {
  assertRuntime();
  const args = new Set(process.argv.slice(2));
  const modes = ["--once", "--healthcheck", "--prepare-secrets", "--secret-healthcheck"];
  if ([...args].some((arg) => !modes.includes(arg)) || modes.filter((arg) => args.has(arg)).length > 1) {
    throw new Error("UNKNOWN_ARGUMENT");
  }
  if (args.has("--secret-healthcheck")) {
    dropRuntimePrivileges();
    await checkRuntimeSecrets();
    log("info", { event: "worker_secret_healthcheck", state: "healthy" });
    return;
  }
  if (args.has("--prepare-secrets")) {
    const count = await prepareRuntimeSecrets();
    dropRuntimePrivileges();
    log("info", { event: "worker_secrets_prepared", state: "prepared", count });
    await new Promise<void>((resolve) => {
      const keepAlive = setInterval(() => undefined, 60_000);
      const shutdown = (): void => {
        clearInterval(keepAlive);
        resolve();
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
    return;
  }
  const config = await loadConfig();
  if (args.has("--healthcheck")) {
    await checkWorkerHealth(config);
    log("info", { event: "worker_healthcheck", worker_identity: config.workerIdentity, state: "healthy" });
    return;
  }
  const queue = new PostgresWorkerQueue(config.databaseUrl, config.workerIdentity, config.jobTypes);
  const handlers = new Map<string, JobHandler>();
  if (config.evidence) {
    if (!config.vault) throw new Error("EVIDENCE_REQUIRES_VAULT_CONFIGURATION");
    const evidenceHandler = createEvidenceHandler({
      queue,
      artifactSource: new SupabaseArtifactSource(
        config.evidence.supabaseUrl,
        config.evidence.supabaseServiceRoleKey,
      ),
      keyUnwrapper: new VaultTransitKeyUnwrapper({
        address: config.vault.address,
        token: config.vault.token,
        namespace: config.vault.namespace,
        mount: config.evidence.vaultTransitMount,
        keyName: config.evidence.vaultTransitKey,
      }),
      malwareScanner: new ClamAvScanner(config.evidence.clamavSocketPath),
      temporaryRoot: config.evidence.temporaryRoot,
      parserVersion: config.evidence.parserVersion,
      maximumIndexBytes: config.evidence.maximumIndexBytes,
    });
    handlers.set("evidence_verify", evidenceHandler);
  }
  const analysisHandler = createAnalysisHandler({ queue });
  for (const jobType of ANALYSIS_JOB_TYPES) handlers.set(jobType, analysisHandler);
  if (config.googleDrive) {
    if (!config.vault) throw new Error("GOOGLE_DRIVE_REQUIRES_VAULT_CONFIGURATION");
    const vault = new VaultKvStore({
      address: config.vault.address, token: config.vault.token,
      namespace: config.vault.namespace, mount: config.googleDrive.vaultKvMount,
    });
    const credentials = new GoogleDriveCredentialSession({
      clientId: config.googleDrive.clientId,
      clientSecret: config.googleDrive.clientSecret,
      vault, queue,
    });
    const driveHandler = createGoogleDriveHandler({
      queue, credentials, notificationUrl: config.googleDrive.notificationUrl,
    });
    handlers.set("connector_browse", driveHandler);
    handlers.set("connector_sync", driveHandler);
    handlers.set("connector_watch_renew", driveHandler);
  }
  const runner = new WorkerRunner({
    queue,
    workerIdentity: config.workerIdentity,
    leaseSeconds: config.leaseSeconds,
    heartbeatSeconds: config.heartbeatSeconds,
    pollMilliseconds: config.pollMilliseconds,
    handlers,
  });
  const shutdown = (): void => runner.stop();
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    if (args.has("--once")) {
      const state = await runner.runOnce();
      log("info", { event: "worker_once_finished", worker_identity: config.workerIdentity, state });
    } else {
      log("info", { event: "worker_started", worker_identity: config.workerIdentity });
      await runner.runForever();
    }
  } finally {
    await queue.close();
  }
}

main().catch((error: unknown) => {
  log("error", { event: "worker_startup_failed", code: startupErrorCode(error) });
  process.exitCode = 1;
});
