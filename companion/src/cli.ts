import process from "node:process";
import { CompanionClient, completePairing } from "./client.js";
import {
  addRoot,
  addZoteroService,
  initializeDevice,
  loadDevice,
  loadDevicePublic,
  migrateLegacyDevice,
  retireLocalSecret,
  setDeviceId,
} from "./device.js";
import { runOneCompanionJob } from "./runner.js";
import { secretServiceStore } from "./secret-store.js";
import { probeZoteroLocal, ZoteroLocalClient } from "./zotero.js";

function option(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith("--")) throw new Error(`MISSING_${name.slice(2).replace(/-/g, "_").toUpperCase()}`);
  return value;
}

function emit(event: string, detail: object): void {
  process.stdout.write(`${JSON.stringify({ event, ...detail })}\n`);
}

async function readPairingInput(): Promise<{ device_id: string; pairing_code: string }> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let combined: Buffer | undefined;
  try {
    for await (const chunk of process.stdin) {
      const copy = Buffer.from(chunk);
      if (Buffer.isBuffer(chunk)) chunk.fill(0);
      chunks.push(copy);
      totalBytes += copy.length;
      if (totalBytes > 4096) throw new Error("PAIRING_INPUT_TOO_LARGE");
    }
    combined = Buffer.concat(chunks);
    let value: unknown;
    try {
      value = JSON.parse(combined.toString("utf8")) as unknown;
    } catch {
      throw new Error("INVALID_PAIRING_INPUT");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)
        || !/^[0-9a-f-]{36}$/.test(String((value as Record<string, unknown>).device_id ?? ""))
        || !/^[0-9a-f]{64}$/.test(String((value as Record<string, unknown>).pairing_code ?? ""))) {
      throw new Error("INVALID_PAIRING_INPUT");
    }
    return value as { device_id: string; pairing_code: string };
  } finally {
    combined?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "init") {
    emit("device_initialized", await initializeDevice(option("--state-dir"), secretServiceStore()));
    return;
  }
  if (command === "add-root") {
    const root = await addRoot(option("--state-dir"), option("--path"));
    emit("root_added", { root_id: root.root_id });
    return;
  }
  if (command === "add-zotero") {
    const stateDirectory = option("--state-dir");
    const identity = await probeZoteroLocal();
    emit("zotero_added", await addZoteroService(
      stateDirectory, identity.server_id, identity.schema_version,
    ));
    return;
  }
  if (command === "list-zotero-collections") {
    const state = await loadDevicePublic(option("--state-dir"));
    const serviceId = option("--service-id");
    const service = state.services?.[serviceId];
    if (!service || service.kind !== "zotero") throw new Error("ZOTERO_SERVICE_NOT_CONFIGURED");
    const client = new ZoteroLocalClient({
      server_id: service.server_id,
      schema_version: service.schema_version,
      api_version: 3,
    });
    emit("zotero_collections", {
      service_id: serviceId,
      collections: await client.listCollections(),
    });
    return;
  }
  if (command === "pair") {
    const stateDirectory = option("--state-dir");
    const state = await loadDevice(stateDirectory, secretServiceStore());
    if (state.device_id) throw new Error("DEVICE_ALREADY_PAIRED");
    const input = await readPairingInput();
    await completePairing({
      endpoint: option("--endpoint"), state,
      deviceId: input.device_id, pairingCode: input.pairing_code,
    });
    await setDeviceId(stateDirectory, input.device_id, state.fingerprint);
    emit("device_paired", { device_id: input.device_id, fingerprint: state.fingerprint });
    return;
  }
  if (command === "run") {
    const state = await loadDevice(option("--state-dir"), secretServiceStore());
    const client = new CompanionClient(option("--endpoint"), state);
    const once = process.argv.includes("--once");
    do {
      const result = await runOneCompanionJob(client, state);
      emit("companion_job", result);
      if (once) return;
      await new Promise((resolve) => setTimeout(resolve, result.state === "idle" ? 5_000 : 250));
    } while (!once);
  }
  if (command === "show-bundle") {
    const state = await loadDevicePublic(option("--state-dir"));
    emit("device_bundle", {
      key_id: state.key_id, request_public_key: state.request_public_key,
      fingerprint: state.fingerprint, age_recipient: state.age_recipient,
    });
    return;
  }
  if (command === "doctor") {
    const state = await loadDevice(option("--state-dir"), secretServiceStore());
    emit("device_healthy", {
      ...(state.device_id ? { device_id: state.device_id } : {}),
      fingerprint: state.fingerprint,
      local_secret_status: "available",
      request_signing_key: "valid",
      age_identity: "valid",
    });
    return;
  }
  if (command === "migrate-legacy-state") {
    emit("device_state_migrated", await migrateLegacyDevice(
      option("--state-dir"), secretServiceStore(),
    ));
    return;
  }
  if (command === "retire-local-secret") {
    emit("local_secret_retired", await retireLocalSecret(
      option("--state-dir"), option("--confirm-fingerprint"), secretServiceStore(),
    ));
    return;
  }
  throw new Error("USAGE: init|show-bundle|add-root|add-zotero|list-zotero-collections|pair|run|doctor|migrate-legacy-state|retire-local-secret");
}

main().catch((error: unknown) => {
  const code = error instanceof Error && /^[A-Z0-9_:-]{3,120}$/.test(error.message)
    ? error.message : "COMPANION_FAILED";
  process.stderr.write(`${JSON.stringify({ event: "companion_error", code })}\n`);
  process.exitCode = 1;
});
