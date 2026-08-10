import { ClamAvScanner } from "./clamav.js";
import type { WorkerConfig } from "./config.js";
import { PostgresWorkerQueue } from "./database.js";
import { assertVaultHealth } from "./vault.js";
import { VaultKvStore } from "./vault-kv.js";

export async function checkWorkerHealth(config: WorkerConfig): Promise<void> {
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(
    new DOMException("Health check timed out", "AbortError"),
  ), 8_000);
  timeout.unref();
  const queue = new PostgresWorkerQueue(config.databaseUrl, config.workerIdentity, config.jobTypes);
  try {
    const checks: Promise<void>[] = [queue.health()];
    if (config.vault) checks.push(assertVaultHealth(config.vault.address, abortController.signal));
    if (config.evidence) {
      checks.push(new ClamAvScanner(config.evidence.clamavSocketPath, 5_000).health(abortController.signal));
    }
    if (config.googleDrive) {
      if (!config.vault) throw new Error("GOOGLE_DRIVE_REQUIRES_VAULT_CONFIGURATION");
      checks.push(new VaultKvStore({
        address: config.vault.address,
        token: config.vault.token,
        namespace: config.vault.namespace,
        mount: config.googleDrive.vaultKvMount,
      }).assertCapabilities(abortController.signal));
    }
    await Promise.all(checks);
  } finally {
    clearTimeout(timeout);
    await queue.close();
  }
}
