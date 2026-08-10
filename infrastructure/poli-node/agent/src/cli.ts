#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { buildPublicRelease, stageTufTargets } from "./release-builder.js";
import { exportPublicDatabase } from "./database-export.js";
import { importVerifiedRelease } from "./importer.js";
import { pinReleaseWithKubo } from "./kubo.js";
import { activateReleaseApp, stageReleaseApp } from "./app-release.js";
import { reconcileInstalledRelease } from "./reconcile.js";
import { serveNode, writeRuntimeConfig } from "./server.js";
import { downloadVerifiedRelease, writeCurrentState } from "./tuf-update.js";

const VERSION = "0.1.0";

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const flags = parseFlags(args);
  if (command === "export-db") {
    await exportPublicDatabase(required(flags, "database-url", "DATABASE_URL"), required(flags, "output"), required(flags, "schema-version"));
    return;
  }
  if (command === "build-release") {
    const mirrors = JSON.parse(value(flags, "mirrors", "POLI_NODE_MIRRORS") ?? "[]") as Array<{ url: string; kind: "https" | "onion" }>;
    const release = await buildPublicRelease({
      sourceDir: required(flags, "source"), outputDir: required(flags, "output"),
      sequence: Number(required(flags, "sequence")), previousReleaseCid: value(flags, "previous-cid") ?? null,
      createdAt: required(flags, "created-at"), expiresAt: required(flags, "expires-at"),
      minimumNodeVersion: value(flags, "minimum-node-version") ?? VERSION,
      publicationPolicySha256: required(flags, "publication-policy-sha256"),
      auditTransparencyRoot: required(flags, "audit-root"), mirrors,
    });
    process.stdout.write(`${JSON.stringify(release)}\n`);
    return;
  }
  if (command === "stage-tuf") {
    process.stdout.write(`${await stageTufTargets(required(flags, "release"), required(flags, "targets"))}\n`);
    return;
  }
  if (command === "update" || command === "update-loop") {
    const stateDirectory = required(flags, "state-dir", "POLI_NODE_STATE_DIR");
    const databaseUrl = required(flags, "database-url", "DATABASE_URL");
    const runtimeConfig = value(flags, "runtime-config", "RUNTIME_CONFIG_PATH");
    const jwtSecret = value(flags, "postgrest-jwt-secret", "PGRST_JWT_SECRET");
    const reconcile = () => reconcileInstalledRelease({
      connectionString: databaseUrl,
      stateDirectory,
      runtimeConfigPath: runtimeConfig,
      postgrestJwtSecret: jwtSecret,
    });
    const update = async () => {
      // PostgreSQL is the commit record. Repair app/state after a process or
      // host crash before consulting TUF's latest pointer.
      await reconcile();
      const downloaded = await downloadVerifiedRelease({
        metadataBaseUrl: required(flags, "metadata-url", "TUF_METADATA_URL"),
        targetBaseUrl: required(flags, "targets-url", "TUF_TARGETS_URL"),
        stateDir: stateDirectory,
        bootstrapRoot: required(flags, "root", "TUF_BOOTSTRAP_ROOT"),
        torSocksUrl: value(flags, "tor-socks-url", "TOR_SOCKS_URL"), nodeVersion: VERSION,
      });
      if (!downloaded) return false;
      const appDirectory = await stageReleaseApp(downloaded.directory, stateDirectory, downloaded.manifest.release_sequence);
      const kuboUrl = value(flags, "kubo-url", "KUBO_API_URL");
      if (kuboUrl) await pinReleaseWithKubo(kuboUrl, downloaded.directory, downloaded.manifest);
      await importVerifiedRelease(databaseUrl, downloaded.directory, downloaded.manifest);
      await activateReleaseApp(stateDirectory, appDirectory);
      await writeCurrentState(stateDirectory, downloaded.manifest);
      if (runtimeConfig && jwtSecret) await writeRuntimeConfig(runtimeConfig, jwtSecret, downloaded.manifest.release_content_cid);
      return true;
    };
    if (command === "update") {
      process.stdout.write(`${JSON.stringify({ updated: await update() })}\n`);
      return;
    }
    const interval = Number(value(flags, "interval-seconds", "UPDATE_INTERVAL_SECONDS") ?? 3600);
    if (!Number.isSafeInteger(interval) || interval < 300 || interval > 86_400) throw new Error("update interval must be 300-86400 seconds");
    while (true) {
      try { process.stdout.write(`${JSON.stringify({ checked_at: new Date().toISOString(), updated: await update() })}\n`); }
      catch (error) { process.stderr.write(`${JSON.stringify({ checked_at: new Date().toISOString(), error: error instanceof Error ? error.message : "unknown" })}\n`); }
      await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    }
  }
  if (command === "serve") {
    await serveNode({
      connectionString: required(flags, "database-url", "DATABASE_URL"),
      host: value(flags, "host") ?? "0.0.0.0", port: Number(value(flags, "port") ?? 8788),
      stateDir: required(flags, "state-dir", "POLI_NODE_STATE_DIR"),
      runtimeConfigPath: value(flags, "runtime-config", "RUNTIME_CONFIG_PATH"),
      postgrestJwtSecret: value(flags, "postgrest-jwt-secret", "PGRST_JWT_SECRET"),
    });
    return;
  }
  if (command === "verify-release") {
    const { releaseManifestSchema } = await import("./spec.js");
    const release = releaseManifestSchema.parse(JSON.parse(await readFile(required(flags, "manifest"), "utf8")));
    process.stdout.write(`${JSON.stringify({ valid: true, release_sequence: release.release_sequence, release_content_cid: release.release_content_cid })}\n`);
    return;
  }
  throw new Error("usage: poli-node <export-db|build-release|stage-tuf|update|update-loop|serve|verify-release> [--flag value]");
}

function parseFlags(args: string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith("--") || value === undefined || value.startsWith("--")) throw new Error(`invalid flag near ${key ?? "end of input"}`);
    const name = key.slice(2);
    if (flags.has(name)) throw new Error(`duplicate flag: ${key}`);
    flags.set(name, value);
  }
  return flags;
}

function value(flags: Map<string, string>, name: string, environment?: string): string | undefined {
  return flags.get(name) ?? (environment ? process.env[environment] : undefined);
}

function required(flags: Map<string, string>, name: string, environment?: string): string {
  const result = value(flags, name, environment);
  if (!result) throw new Error(`missing --${name}${environment ? ` or ${environment}` : ""}`);
  return result;
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
