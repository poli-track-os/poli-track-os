import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { link, mkdir, open, realpath, rename, rmdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { deriveAgeRecipient, generateAgeDeviceIdentity } from "./e2ee.js";
import {
  secretServiceStore,
  parseDeviceSecrets,
  type DeviceSecrets,
  type DeviceSecretStore,
} from "./secret-store.js";

const STATE_FILE = "device.json";
const STATE_LOCK = ".device-state.poli-track-lock";

export interface DevicePublicState {
  schema_version: 2;
  device_id?: string;
  key_id: string;
  request_public_key: string;
  fingerprint: string;
  age_recipient: string;
  secret_store: { kind: "secret_service"; item_id: string };
  roots: Record<string, string>;
  services?: Record<string, { kind: "zotero"; server_id: string; schema_version: number }>;
}

export interface DeviceState extends DevicePublicState, DeviceSecrets {}

interface LegacyDeviceState extends Omit<DeviceState, "schema_version" | "secret_store"> {
  schema_version: 1;
}

export interface DevicePairingBundle {
  key_id: string;
  request_public_key: string;
  fingerprint: string;
  age_recipient: string;
}

function validateStateDirectory(stateDirectory: string): string {
  if (!path.isAbsolute(stateDirectory)) throw new Error("STATE_DIRECTORY_MUST_BE_ABSOLUTE");
  return path.resolve(stateDirectory);
}

function statePath(stateDirectory: string): string {
  return path.join(validateStateDirectory(stateDirectory), STATE_FILE);
}

function validDeviceId(value: string | undefined): boolean {
  return value === undefined
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validatePublicState(value: unknown): asserts value is DevicePublicState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_DEVICE_STATE");
  const state = value as Partial<DevicePublicState>;
  if (state.schema_version !== 2 || typeof state.key_id !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(state.key_id)
      || !/^ed25519-spki:[A-Za-z0-9_-]{50,100}$/.test(state.request_public_key ?? "")
      || !/^[0-9a-f]{64}$/.test(state.fingerprint ?? "")
      || !/^age1[0-9a-z]{20,4096}$/.test(state.age_recipient ?? "")
      || !state.secret_store || state.secret_store.kind !== "secret_service"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(state.secret_store.item_id ?? "")
      || !state.roots || typeof state.roots !== "object" || Array.isArray(state.roots)
      || !validDeviceId(state.device_id)) {
    throw new Error("INVALID_DEVICE_STATE");
  }
  const rootMap = state.roots;
  const roots = Object.entries(rootMap);
  if (roots.length > 32 || roots.some(([rootId, rootPath]) =>
    !/^[A-Za-z0-9_-]{32}$/.test(rootId) || typeof rootPath !== "string"
    || !path.isAbsolute(rootPath) || rootPath.length > 4096)) {
    throw new Error("INVALID_DEVICE_STATE");
  }
  const services = Object.entries(state.services ?? {});
  if (services.length > 16 || services.some(([serviceId, service]) =>
    !/^[A-Za-z0-9_-]{32}$/.test(serviceId)
    || !service || typeof service !== "object" || Array.isArray(service)
    || service.kind !== "zotero" || !/^[A-Za-z0-9_-]{8,128}$/.test(service.server_id)
    || !Number.isSafeInteger(service.schema_version) || service.schema_version < 0
    || Object.hasOwn(rootMap, serviceId))
  ) {
    throw new Error("INVALID_DEVICE_STATE");
  }
  try {
    const requestPublicKey = String(state.request_public_key);
    const fingerprint = String(state.fingerprint);
    const encoded = requestPublicKey.slice("ed25519-spki:".length);
    const spki = Buffer.from(encoded, "base64url");
    const key = createPublicKey({ key: spki, type: "spki", format: "der" });
    const canonical = key.export({ type: "spki", format: "der" });
    if (key.asymmetricKeyType !== "ed25519" || !canonical.equals(spki)
        || createHash("sha256").update(spki).digest("hex") !== fingerprint) {
      throw new Error("invalid");
    }
  } catch {
    throw new Error("INVALID_DEVICE_STATE");
  }
}

async function validateDeviceState(state: DeviceState): Promise<void> {
  validatePublicState(state);
  parseDeviceSecrets(state);
  try {
    const derivedSpki = createPublicKey(state.request_private_key_pem)
      .export({ type: "spki", format: "der" });
    const encoded = `ed25519-spki:${derivedSpki.toString("base64url")}`;
    const fingerprint = createHash("sha256").update(derivedSpki).digest("hex");
    const ageRecipient = await deriveAgeRecipient(state.age_identity);
    if (encoded !== state.request_public_key || fingerprint !== state.fingerprint
        || ageRecipient !== state.age_recipient) {
      throw new Error("INVALID_DEVICE_STATE");
    }
  } catch {
    throw new Error("INVALID_DEVICE_STATE");
  }
}

function publicState(state: DeviceState): DevicePublicState {
  return {
    schema_version: 2,
    ...(state.device_id ? { device_id: state.device_id } : {}),
    key_id: state.key_id,
    request_public_key: state.request_public_key,
    fingerprint: state.fingerprint,
    age_recipient: state.age_recipient,
    secret_store: { ...state.secret_store },
    roots: { ...state.roots },
    ...(state.services ? { services: structuredClone(state.services) } : {}),
  };
}

async function prepareStateDirectory(stateDirectory: string): Promise<string> {
  const directory = validateStateDirectory(stateDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return inspectStateDirectory(directory);
}

async function inspectStateDirectory(stateDirectory: string): Promise<string> {
  const directory = validateStateDirectory(stateDirectory);
  const resolvedDirectory = await realpath(directory);
  if (resolvedDirectory !== directory) throw new Error("STATE_DIRECTORY_SYMLINK_DENIED");
  const directoryStat = await stat(directory);
  const currentUid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (!directoryStat.isDirectory()
      || (directoryStat.mode & 0o077) !== 0
      || currentUid !== undefined && directoryStat.uid !== currentUid) {
    throw new Error("UNSAFE_STATE_DIRECTORY");
  }
  return directory;
}

async function writePublicState(
  stateDirectory: string,
  state: DevicePublicState,
  replace: boolean,
): Promise<void> {
  validatePublicState(state);
  const directory = await prepareStateDirectory(stateDirectory);
  const target = statePath(directory);
  const temporary = path.join(directory, `.device.tmp-${process.pid}-${randomBytes(8).toString("hex")}`);
  const handle = await open(
    temporary,
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    if (replace) {
      await rename(temporary, target);
    } else {
      try {
        await link(temporary, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error("DEVICE_STATE_ALREADY_EXISTS");
        }
        throw error;
      }
      await unlink(temporary);
    }
    const directoryHandle = await open(directory, fsConstants.O_RDONLY);
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function readStateValue(stateDirectory: string): Promise<unknown> {
  const directory = await inspectStateDirectory(stateDirectory);
  const filePath = statePath(directory);
  const handle = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const fileStat = await handle.stat();
    const currentUid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (!fileStat.isFile() || fileStat.nlink !== 1 || (fileStat.mode & 0o077) !== 0
        || fileStat.size > 128 * 1024
        || currentUid !== undefined && fileStat.uid !== currentUid) {
      throw new Error("UNSAFE_DEVICE_STATE");
    }
    try {
      return JSON.parse(await handle.readFile("utf8")) as unknown;
    } catch {
      throw new Error("INVALID_DEVICE_STATE");
    }
  } finally {
    await handle.close();
  }
}

async function withStateMutationLock<T>(stateDirectory: string, operation: () => Promise<T>): Promise<T> {
  const directory = await prepareStateDirectory(stateDirectory);
  const lockPath = path.join(directory, STATE_LOCK);
  try {
    await mkdir(lockPath, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("DEVICE_STATE_BUSY");
    throw error;
  }
  try {
    return await operation();
  } finally {
    await rmdir(lockPath);
  }
}

async function compensateSecret(store: DeviceSecretStore, itemId: string, original: unknown): Promise<never> {
  try {
    await store.clear(itemId);
  } catch {
    throw new Error("SECRET_STORE_COMPENSATION_FAILED");
  }
  throw original;
}

async function putSecret(
  store: DeviceSecretStore,
  itemId: string,
  secrets: DeviceSecrets,
): Promise<void> {
  try {
    await store.put(itemId, secrets);
  } catch (error) {
    return compensateSecret(store, itemId, error);
  }
}

export async function initializeDevice(
  stateDirectory: string,
  store: DeviceSecretStore = secretServiceStore(),
): Promise<DevicePairingBundle> {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ type: "spki", format: "der" });
  const fingerprint = createHash("sha256").update(spki).digest("hex");
  const age = await generateAgeDeviceIdentity();
  const itemId = randomUUID();
  const secrets: DeviceSecrets = {
    request_private_key_pem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    age_identity: age.identity,
  };
  const state: DeviceState = {
    schema_version: 2,
    key_id: `device-${fingerprint.slice(0, 24)}`,
    request_public_key: `ed25519-spki:${spki.toString("base64url")}`,
    fingerprint,
    age_recipient: age.recipient,
    secret_store: { kind: "secret_service", item_id: itemId },
    roots: {},
    services: {},
    ...secrets,
  };
  await validateDeviceState(state);
  await putSecret(store, itemId, secrets);
  try {
    await writePublicState(stateDirectory, publicState(state), false);
  } catch (error) {
    return compensateSecret(store, itemId, error);
  }
  return pairingBundle(state);
}

export async function loadDevicePublic(stateDirectory: string): Promise<DevicePublicState> {
  const value = await readStateValue(stateDirectory);
  validatePublicState(value);
  return value;
}

export async function loadDevice(
  stateDirectory: string,
  store: DeviceSecretStore = secretServiceStore(),
): Promise<DeviceState> {
  const stored = await loadDevicePublic(stateDirectory);
  const secrets = await store.get(stored.secret_store.item_id);
  const state: DeviceState = { ...stored, ...secrets };
  await validateDeviceState(state);
  return state;
}

export async function setDeviceId(
  stateDirectory: string,
  deviceId: string,
  expectedFingerprint: string,
): Promise<void> {
  if (!validDeviceId(deviceId) || deviceId === undefined || !/^[0-9a-f]{64}$/.test(expectedFingerprint)) {
    throw new Error("INVALID_DEVICE_BINDING");
  }
  await withStateMutationLock(stateDirectory, async () => {
    const stored = await loadDevicePublic(stateDirectory);
    if (stored.fingerprint !== expectedFingerprint
        || stored.device_id !== undefined && stored.device_id !== deviceId) {
      throw new Error("DEVICE_BINDING_CONFLICT");
    }
    await writePublicState(stateDirectory, { ...stored, device_id: deviceId }, true);
  });
}

export function pairingBundle(state: DevicePublicState): DevicePairingBundle {
  return {
    key_id: state.key_id,
    request_public_key: state.request_public_key,
    fingerprint: state.fingerprint,
    age_recipient: state.age_recipient,
  };
}

export function signCompanionPayload(state: DeviceState, payload: Uint8Array): string {
  return sign(null, payload, state.request_private_key_pem).toString("base64url");
}

export async function addRoot(
  stateDirectory: string,
  rootPath: string,
): Promise<{ root_id: string; root_path: string }> {
  if (!path.isAbsolute(rootPath)) throw new Error("VAULT_ROOT_MUST_BE_ABSOLUTE");
  const root = await realpath(rootPath);
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) throw new Error("VAULT_ROOT_MUST_BE_DIRECTORY");
  return withStateMutationLock(stateDirectory, async () => {
    const state = await loadDevicePublic(stateDirectory);
    if (Object.keys(state.roots).length >= 32) throw new Error("VAULT_ROOT_LIMIT_REACHED");
    let rootId: string;
    do rootId = randomBytes(24).toString("base64url");
    while (Object.hasOwn(state.roots, rootId) || Object.hasOwn(state.services ?? {}, rootId));
    state.roots[rootId] = root;
    await writePublicState(stateDirectory, state, true);
    return { root_id: rootId, root_path: root };
  });
}

export async function addZoteroService(
  stateDirectory: string,
  serverId: string,
  schemaVersion: number,
): Promise<{ service_id: string; service: "zotero" }> {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(serverId)
      || !Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
    throw new Error("INVALID_ZOTERO_SERVICE");
  }
  return withStateMutationLock(stateDirectory, async () => {
    const state = await loadDevicePublic(stateDirectory);
    const services = state.services ?? {};
    const existing = Object.entries(services).find(([, service]) =>
      service.kind === "zotero" && service.server_id === serverId);
    if (existing) {
      if (existing[1].schema_version !== schemaVersion) {
        state.services = {
          ...services,
          [existing[0]]: { kind: "zotero", server_id: serverId, schema_version: schemaVersion },
        };
        await writePublicState(stateDirectory, state, true);
      }
      return { service_id: existing[0], service: "zotero" };
    }
    if (Object.keys(services).length >= 16) throw new Error("LOCAL_SERVICE_LIMIT_REACHED");
    let serviceId: string;
    do serviceId = randomBytes(24).toString("base64url");
    while (Object.hasOwn(state.roots, serviceId) || Object.hasOwn(services, serviceId));
    state.services = {
      ...services,
      [serviceId]: { kind: "zotero", server_id: serverId, schema_version: schemaVersion },
    };
    await writePublicState(stateDirectory, state, true);
    return { service_id: serviceId, service: "zotero" };
  });
}

async function validatedLegacyState(value: unknown): Promise<LegacyDeviceState> {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || (value as { schema_version?: unknown }).schema_version !== 1) {
    throw new Error("INVALID_LEGACY_DEVICE_STATE");
  }
  const legacy = value as LegacyDeviceState;
  const projected: DevicePublicState = {
    schema_version: 2,
    ...(legacy.device_id ? { device_id: legacy.device_id } : {}),
    key_id: legacy.key_id,
    request_public_key: legacy.request_public_key,
    fingerprint: legacy.fingerprint,
    age_recipient: legacy.age_recipient,
    secret_store: { kind: "secret_service", item_id: randomUUID() },
    roots: legacy.roots,
    services: legacy.services,
  };
  validatePublicState(projected);
  parseDeviceSecrets(legacy);
  await validateDeviceState({ ...projected, ...legacy, schema_version: 2, secret_store: projected.secret_store });
  return legacy;
}

export async function migrateLegacyDevice(
  stateDirectory: string,
  store: DeviceSecretStore = secretServiceStore(),
): Promise<DevicePairingBundle> {
  return withStateMutationLock(stateDirectory, async () => {
    const legacy = await validatedLegacyState(await readStateValue(stateDirectory));
    const itemId = randomUUID();
    const secrets: DeviceSecrets = {
      request_private_key_pem: legacy.request_private_key_pem,
      age_identity: legacy.age_identity,
    };
    const migrated: DevicePublicState = {
      schema_version: 2,
      ...(legacy.device_id ? { device_id: legacy.device_id } : {}),
      key_id: legacy.key_id,
      request_public_key: legacy.request_public_key,
      fingerprint: legacy.fingerprint,
      age_recipient: legacy.age_recipient,
      secret_store: { kind: "secret_service", item_id: itemId },
      roots: { ...legacy.roots },
      ...(legacy.services ? { services: structuredClone(legacy.services) } : {}),
    };
    await putSecret(store, itemId, secrets);
    try {
      await writePublicState(stateDirectory, migrated, true);
    } catch (error) {
      return compensateSecret(store, itemId, error);
    }
    return pairingBundle(migrated);
  });
}

export async function retireLocalSecret(
  stateDirectory: string,
  expectedFingerprint: string,
  store: DeviceSecretStore = secretServiceStore(),
): Promise<{ device_id?: string; fingerprint: string; local_secret_status: "cleared" }> {
  if (!/^[0-9a-f]{64}$/.test(expectedFingerprint)) throw new Error("INVALID_RETIRE_CONFIRMATION");
  return withStateMutationLock(stateDirectory, async () => {
    const state = await loadDevicePublic(stateDirectory);
    if (state.fingerprint !== expectedFingerprint) throw new Error("INVALID_RETIRE_CONFIRMATION");
    await store.clear(state.secret_store.item_id);
    return {
      ...(state.device_id ? { device_id: state.device_id } : {}),
      fingerprint: state.fingerprint,
      local_secret_status: "cleared" as const,
    };
  });
}
