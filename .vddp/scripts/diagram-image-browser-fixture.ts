import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { createMfaUser, required, sql } from "./browser-fixture-auth.ts";

const apiUrl = required("POLI_SUPABASE_URL");
const anonKey = required("POLI_SUPABASE_ANON_KEY");
const serviceKey = required("POLI_SUPABASE_SERVICE_KEY");
const outputPath = required("POLI_FIXTURE_OUTPUT");
const vaultKeyPath = required("POLI_VAULT_KEY_OUTPUT");
const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const auth = createClient(apiUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const owner = await createMfaUser(admin, auth, "diagram-image-owner");
const principalId = randomUUID();
const editorId = randomUUID();
const investigationId = randomUUID();
const evidenceId = randomUUID();
const evidenceVersionId = randomUUID();
const diagramId = randomUUID();
const diagramVersionId = randomUUID();
const encryptionContext = randomUUID();
const key = randomBytes(32);
// Deterministic 160x100 RGBA canary: dark border, red/blue panels, white divider.
const plaintext = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAYAAAABtjuPAAABe0lEQVR4nO3SMRHCUBQAwYj4DhBBjRfE4iA2aFKDAGZS8rhhi+uv2G2t9ZKm2qYH9N8BqNEA1GgfAPfrTScdx/O0y/2hkwAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAABLAcggACGAxBAAMsBCCCA4QAEEMByAAIIYDgAAQSwHIAAAhgOQAB/G6D0zQDUaABqNAA12htZ7g01EUeKzgAAAABJRU5ErkJggg==", "base64");
const nonce = randomBytes(12);
const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["encrypt"]);
const encrypted = Buffer.from(await crypto.subtle.encrypt({
  name: "AES-GCM", iv: nonce,
  additionalData: new TextEncoder().encode(`poli-track-evidence-v1\0${encryptionContext}`), tagLength: 128,
}, cryptoKey, plaintext));
const envelope = Buffer.concat([Buffer.from([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]), nonce, encrypted]);
const plaintextSha256 = createHash("sha256").update(plaintext).digest("hex");
const ciphertextSha256 = createHash("sha256").update(envelope).digest("hex");
const blobPath = `private/${investigationId}/${evidenceId}/1`;

sql(`
  INSERT INTO public.mcp_writer_principals (
    id, subject, oauth_client_id, resource_audience, label, permissions,
    allowed_predicates, max_proposals_per_day
  ) VALUES (
    '${principalId}', '${owner.userId}', 'local-newsroom-browser',
    'https://data.example.test/functions/v1/mcp', 'Diagram image browser owner',
    ARRAY['investigations:read','investigations:write','diagrams:read','diagrams:write','evidence:read','evidence:write'],
    ARRAY['held_office'], 100
  );
  INSERT INTO public.editor_profiles (
    id, principal_id, public_name, public_name_verified_at, mfa_state
  ) VALUES ('${editorId}', '${principalId}', 'Iris Image', now(), 'active');
  INSERT INTO public.investigations (
    id, slug, title, summary, encryption_mode, owner_editor_id
  ) VALUES (
    '${investigationId}', 'image-case-${randomBytes(4).toString("hex")}', 'Verified image canary',
    'A disposable verified evidence image attachment canary.', 'server_searchable', '${editorId}'
  );
  INSERT INTO public.investigation_memberships (
    investigation_id, editor_profile_id, role, access_state, granted_by_editor_id
  ) VALUES ('${investigationId}', '${editorId}', 'owner', 'active', '${editorId}');
  INSERT INTO public.investigation_evidence (
    id, investigation_id, label, sensitivity, redistribution_policy, retention_policy,
    current_version, status, created_by_editor_id
  ) VALUES (
    '${evidenceId}', '${investigationId}', 'Verified filing image canary', 'restricted',
    'forbidden', 'test-canary', 1, 'available', '${editorId}'
  );
  INSERT INTO public.investigation_evidence_versions (
    id, evidence_id, version, encryption_mode, blob_path, plaintext_sha256,
    ciphertext_sha256, size_bytes, media_type, source_type, source_uri,
    source_record_id, retrieved_at, connector_name, connector_version, locators,
    derivation, wrapped_key_ref, verification_state, created_by_editor_id
  ) VALUES (
    '${evidenceVersionId}', '${evidenceId}', 1, 'server_searchable', '${blobPath}',
    '${plaintextSha256}', '${ciphertextSha256}', ${envelope.byteLength}, 'image/png',
    'official_filing', 'https://registry.example.test/image/1', 'IMAGE-1', now(),
    'browser-fixture', '1.0.0', '[{"page":1}]'::jsonb,
    '{"envelope_format":"poli-aes256-gcm-v1","envelope_context":"${encryptionContext}"}'::jsonb,
    'vault:v1:browser-fixture-ciphertext', 'verified', '${editorId}'
  );
  INSERT INTO public.investigation_diagrams (
    id, investigation_id, title, current_version, created_by_editor_id
  ) VALUES ('${diagramId}', '${investigationId}', 'Verified image board', 1, '${editorId}');
  INSERT INTO public.investigation_diagram_versions (
    id, diagram_id, version, scene_json, scene_sha256, created_by_editor_id
  ) VALUES (
    '${diagramVersionId}', '${diagramId}', 1,
    '{"type":"excalidraw","version":2,"source":"poli-track-newsroom","elements":[],"appState":{},"files":{}}'::jsonb,
    encode(extensions.digest(convert_to('{"type":"excalidraw","version":2,"source":"poli-track-newsroom","elements":[],"appState":{},"files":{}}'::jsonb::text, 'UTF8'), 'sha256'), 'hex'),
    '${editorId}'
  );
`);

const upload = await admin.storage.from("newsroom-evidence").upload(blobPath, envelope, {
  contentType: "application/octet-stream", upsert: false,
});
if (upload.error) throw upload.error;
await writeFile(vaultKeyPath, `POLI_VAULT_PLAINTEXT_B64=${key.toString("base64")}\nPOLI_VAULT_TOKEN=test-token\n`, { mode: 0o600 });
await chmod(vaultKeyPath, 0o600);
await writeFile(outputPath, JSON.stringify({
  owner: { email: owner.email, password: owner.password, totpSecret: owner.totpSecret },
  investigationId, evidenceId, evidenceVersionId, diagramId,
}, null, 2), { mode: 0o600 });
await chmod(outputPath, 0o600);
process.stdout.write(JSON.stringify({ investigation_id: investigationId, diagram_id: diagramId,
  evidence_version_id: evidenceVersionId, fixture_path: outputPath }) + "\n");
