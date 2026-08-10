import { join } from "node:path";
import { activateReleaseApp, stageReleaseApp } from "./app-release.js";
import { readImportedRelease } from "./importer.js";
import { writeRuntimeConfig } from "./server.js";
import { writeCurrentState } from "./tuf-update.js";

type ReconcileOptions = {
  connectionString: string;
  stateDirectory: string;
  runtimeConfigPath?: string;
  postgrestJwtSecret?: string;
};

/**
 * Repair filesystem state from PostgreSQL, the cross-system commit record.
 * This makes an interrupted update converge before another TUF transition.
 */
export async function reconcileInstalledRelease(options: ReconcileOptions): Promise<boolean> {
  const active = await readImportedRelease(options.connectionString);
  if (!active) return false;
  const sequence = String(active.release_sequence).padStart(12, "0");
  const releaseDirectory = join(options.stateDirectory, "downloads", sequence);
  const appDirectory = await stageReleaseApp(releaseDirectory, options.stateDirectory, active.release_sequence);
  await activateReleaseApp(options.stateDirectory, appDirectory);
  await writeCurrentState(options.stateDirectory, active);
  if (options.runtimeConfigPath && options.postgrestJwtSecret) {
    await writeRuntimeConfig(options.runtimeConfigPath, options.postgrestJwtSecret, active.release_content_cid);
  }
  return true;
}
