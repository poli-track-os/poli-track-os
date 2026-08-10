import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { CompanionClient, completePairing } from "../../companion/src/client.js";
import {
  addRoot,
  initializeDevice,
  loadDevice,
  loadDevicePublic,
  retireLocalSecret,
  setDeviceId,
} from "../../companion/src/device.js";
import { runOneCompanionJob } from "../../companion/src/runner.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`MISSING_${name}`);
  return value;
}

function decodeBase32(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const character of value.replace(/=+$/g, "").toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error("INVALID_TOTP_SECRET");
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
}

function totp(secret: string, timestamp = Date.now()): string {
  const counter = Math.floor(timestamp / 30_000);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeBase32(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return binary.toString().padStart(6, "0");
}

function sql(query: string): string {
  return execFileSync("docker", [
    "exec", "supabase_db_zygnkwyogazhwxfeatfc", "psql", "-X", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres", "-Atc", query,
  ], { encoding: "utf8" }).trim();
}

const apiUrl = required("POLI_SUPABASE_URL");
const anonKey = required("POLI_SUPABASE_ANON_KEY");
const serviceKey = required("POLI_SUPABASE_SERVICE_KEY");
const browserOrigin = "http://127.0.0.1:4173";
const authAdmin = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const authClient = createClient(apiUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const suffix = randomBytes(6).toString("hex");
const email = `companion-smoke-${suffix}@example.test`;
const password = `Smoke-${randomBytes(24).toString("base64url")}!`;
const principalId = randomUUID();
const editorId = randomUUID();

const created = await authAdmin.auth.admin.createUser({ email, password, email_confirm: true });
if (created.error || !created.data.user) throw created.error ?? new Error("AUTH_USER_CREATE_FAILED");
const userId = created.data.user.id;
sql(`
  INSERT INTO public.mcp_writer_principals (
    id, subject, oauth_client_id, resource_audience, label, permissions,
    allowed_predicates, max_proposals_per_day
  ) VALUES (
    '${principalId}', '${userId}', 'local-newsroom-browser',
    'https://data.example.test/functions/v1/mcp', 'Companion live smoke',
    ARRAY['investigations:read','investigations:write','connectors:read','connectors:write','jobs:read','jobs:cancel'],
    ARRAY['held_office'], 100
  );
  INSERT INTO public.editor_profiles (
    id, principal_id, public_name, public_name_verified_at, mfa_state
  ) VALUES ('${editorId}', '${principalId}', 'Companion Smoke Editor', now(), 'active');
`);

const signedIn = await authClient.auth.signInWithPassword({ email, password });
if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error("SIGN_IN_FAILED");
const enrolled = await authClient.auth.mfa.enroll({ factorType: "totp", friendlyName: `smoke-${suffix}` });
if (enrolled.error) throw enrolled.error;
const factorId = enrolled.data.id;
const secret = enrolled.data.totp.secret;
const challenged = await authClient.auth.mfa.challenge({ factorId });
if (challenged.error) throw challenged.error;
const millisecondsIntoWindow = Date.now() % 30_000;
if (millisecondsIntoWindow > 27_000) {
  await new Promise((resolve) => setTimeout(resolve, 30_500 - millisecondsIntoWindow));
}
const verified = await authClient.auth.mfa.verify({
  factorId, challengeId: challenged.data.id, code: totp(secret),
});
if (verified.error || !verified.data.access_token) throw verified.error ?? new Error("MFA_VERIFY_FAILED");
const accessToken = verified.data.access_token;
const payload = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"));
if (payload.aal !== "aal2") throw new Error("AAL2_NOT_ISSUED");

type JsonRecord = Record<string, unknown>;

function jsonRecord(value: unknown, errorCode: string): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(errorCode);
  return value as JsonRecord;
}

async function newsroom(action: string, input: Record<string, unknown>): Promise<JsonRecord> {
  const response = await fetch(`${apiUrl}/functions/v1/newsroom`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: anonKey,
      "Content-Type": "application/json",
      Origin: browserOrigin,
      "x-request-id": randomUUID(),
    },
    body: JSON.stringify({ action, input }),
  });
  const body = jsonRecord(await response.json(), "INVALID_NEWSROOM_RESPONSE");
  const error = body.error && typeof body.error === "object" && !Array.isArray(body.error)
    ? body.error as JsonRecord : {};
  if (!response.ok) throw new Error(`${action}:${response.status}:${String(error.code ?? "UNKNOWN")}`);
  return body;
}

const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "poli-companion-live-"));
const stateDirectory = path.join(temporaryRoot, "state");
const vault = path.join(temporaryRoot, "vault");
await mkdir(path.join(vault, "Sources"), { recursive: true, mode: 0o700 });
const sourceContent = "# Official filing\nExample Person was appointed director on 2026-07-01.\n";
await writeFile(path.join(vault, "Sources", "appointment.md"), sourceContent, { mode: 0o600 });

const bundle = await initializeDevice(stateDirectory);
const pairing = await newsroom("device_pairing_begin", {
  ...bundle, idempotency_key: `pairing:${randomUUID()}`,
});
let state = await loadDevice(stateDirectory);
await completePairing({
  endpoint: `${apiUrl}/functions/v1/companion`, state,
  deviceId: pairing.device_id, pairingCode: pairing.pairing_code,
});
await setDeviceId(stateDirectory, String(pairing.device_id), state.fingerprint);
const registered = await addRoot(stateDirectory, vault);
state = await loadDevice(stateDirectory);

const investigationSlug = `live-companion-${suffix}`;
const investigation = await newsroom("investigation_create", {
  title: "Live companion investigation", slug: investigationSlug,
  summary: "Synthetic end-to-end connector smoke.", encryption_mode: "server_searchable",
  idempotency_key: `investigation:${randomUUID()}`,
});
const connector = await newsroom("connector_authorize", {
  investigation_id: investigation.investigation_id,
  connector_type: "obsidian", execution_mode: "local_companion",
  display_name: "Live smoke vault", local_root_id: registered.root_id,
  device_id: state.device_id, selected_remote_ids: [],
  idempotency_key: `connector:${randomUUID()}`,
});
const browserClient = new CompanionClient(`${apiUrl}/functions/v1/companion`, state);
const authCheck = await browserClient.call<Record<string, unknown>>("auth_check", {});
if (authCheck?.active !== true || authCheck.device_id !== state.device_id) {
  throw new Error("COMPANION_AUTH_CHECK_FAILED");
}

const browse = await newsroom("connector_browse", {
  connector_id: connector.connector_id,
  query: { maximum_files: 100, maximum_bytes: 1_048_576 },
  idempotency_key: `browse:${randomUUID()}`,
});
const browseRun = await runOneCompanionJob(browserClient, state);
const browseStatus = await newsroom("sync_status", { job_id: browse.job_id });
const browseResult = jsonRecord(browseStatus.result, "INVALID_BROWSE_RESULT");
if (!Array.isArray(browseResult.items)) throw new Error("INVALID_BROWSE_ITEMS");
const browsedItem = browseResult.items.map((item) => jsonRecord(item, "INVALID_BROWSE_ITEM"))
  .find((item) => item.remote_id === "Sources/appointment.md");
if (browseRun.state !== "completed" || browseStatus.state !== "completed" || !browsedItem) {
  throw new Error("BROWSE_DID_NOT_COMPLETE");
}

const pullPlan = await newsroom("sync_plan", {
  connector_id: connector.connector_id, direction: "pull",
  items: [{
    action: "add", remote_id: browsedItem.remote_id,
    remote_revision: browsedItem.remote_revision, byte_size: browsedItem.byte_size,
    detail: { media_type: browsedItem.media_type },
  }], requested_permissions: ["filesystem:selected-root"],
  idempotency_key: `pull-plan:${randomUUID()}`,
});
const pullJob = await newsroom("sync_run", {
  plan_id: pullPlan.plan_id, plan_hash: pullPlan.plan_hash, confirmation: true,
  idempotency_key: `pull-run:${randomUUID()}`,
});
const pullRun = await runOneCompanionJob(browserClient, state);
const pullStatus = await newsroom("sync_status", { job_id: pullJob.job_id });
if (pullRun.state !== "completed" || pullStatus.state !== "completed") throw new Error("PULL_DID_NOT_COMPLETE");

const mappingRow = sql(`
  SELECT local_object_id::text || '|' || local_version::text
  FROM public.connector_sync_mappings
  WHERE connector_account_id = '${connector.connector_id}' AND remote_id = 'Sources/appointment.md'
`);
const [noteId, localVersionText] = mappingRow.split("|");
if (!/^[0-9a-f-]{36}$/.test(noteId) || localVersionText !== "1") throw new Error("PULL_MAPPING_INVALID");
const managedRemote = `Poli-Track/${investigationSlug}/appointment-copy.md`;
const pushPlan = await newsroom("sync_plan", {
  connector_id: connector.connector_id, direction: "push",
  items: [{
    action: "add", remote_id: managedRemote,
    local_object_type: "note", local_object_id: noteId,
    byte_size: Buffer.byteLength(sourceContent),
    detail: { managed_destination: true, local_version: 1 },
  }], requested_permissions: ["filesystem:selected-root"],
  idempotency_key: `push-plan:${randomUUID()}`,
});
const pushJob = await newsroom("sync_run", {
  plan_id: pushPlan.plan_id, plan_hash: pushPlan.plan_hash, confirmation: true,
  idempotency_key: `push-run:${randomUUID()}`,
});
const pushRun = await runOneCompanionJob(browserClient, state);
const pushStatus = await newsroom("sync_status", { job_id: pushJob.job_id });
if (pushRun.state !== "completed" || pushStatus.state !== "completed") throw new Error("PUSH_DID_NOT_COMPLETE");
const managedContent = await readFile(path.join(vault, ...managedRemote.split("/")), "utf8");
if (!managedContent.includes(sourceContent) || !managedContent.includes(`poli_track_id: "${noteId}"`)) {
  throw new Error("MANAGED_FILE_CONTENT_INVALID");
}
const devicesBeforeRevoke = await newsroom("device_list", {});
if (!Array.isArray(devicesBeforeRevoke.items)
    || !devicesBeforeRevoke.items.map((item) => jsonRecord(item, "INVALID_DEVICE_ITEM"))
      .some((item) => item.device_id === state.device_id && item.status === "active")) {
  throw new Error("ACTIVE_DEVICE_NOT_LISTED");
}
const revoked = await newsroom("device_revoke", {
  device_id: state.device_id, idempotency_key: `device-revoke:${randomUUID()}`,
});
let revokedRequestCode = "";
try {
  await browserClient.call("lease", { job_types: ["connector_browse"], lease_seconds: 60 });
} catch (error) {
  revokedRequestCode = error instanceof Error ? error.message : "UNKNOWN";
}
if (revoked.status !== "revoked" || revoked.revoked_connectors !== 1 || revokedRequestCode !== "42501") {
  throw new Error("DEVICE_REVOCATION_NOT_ENFORCED");
}
const audit = JSON.parse(sql(`SELECT public.newsroom_verify_audit_chain('${investigation.investigation_id}'::uuid)::text`));
const nonceCount = Number(sql(`SELECT count(*) FROM public.companion_request_nonces WHERE device_id = '${state.device_id}'`));
const publicState = await loadDevicePublic(stateDirectory);
const retired = await retireLocalSecret(stateDirectory, publicState.fingerprint);
let secretAfterClear = "";
try {
  await loadDevice(stateDirectory);
} catch (error) {
  secretAfterClear = error instanceof Error ? error.message : "UNKNOWN";
}
if (secretAfterClear !== "DEVICE_SECRET_NOT_FOUND") throw new Error("LOCAL_SECRET_CLEAR_FAILED");

process.stdout.write(`${JSON.stringify({
  aal: payload.aal,
  user_id: userId,
  device_id: state.device_id,
  device_fingerprint: state.fingerprint,
  investigation_id: investigation.investigation_id,
  connector_id: connector.connector_id,
  root_id: registered.root_id,
  browse_job: { id: browse.job_id, state: browseStatus.state, items: browseStatus.result.items },
  pull_job: { id: pullJob.job_id, state: pullStatus.state, result: pullStatus.result },
  push_job: { id: pushJob.job_id, state: pushStatus.state, result: pushStatus.result },
  pulled_note: { id: noteId, version: Number(localVersionText), exact_content: sourceContent },
  managed_file: { path: managedRemote, exact_content: managedContent },
  accepted_signed_request_nonces: nonceCount,
  auth_check: authCheck,
  local_secret_lifecycle: { ...retired, reload_code: secretAfterClear },
  device_lifecycle: {
    listed_active: true,
    revoked_status: revoked.status,
    revoked_connectors: revoked.revoked_connectors,
    post_revoke_request_code: revokedRequestCode,
  },
  audit,
  temporary_root: temporaryRoot,
}, null, 2)}\n`);
