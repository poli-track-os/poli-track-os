import { randomBytes, randomUUID } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { createMfaUser, required, sql } from "./browser-fixture-auth.ts";

const apiUrl = required("POLI_SUPABASE_URL");
const anonKey = required("POLI_SUPABASE_ANON_KEY");
const serviceKey = required("POLI_SUPABASE_SERVICE_KEY");
const outputPath = required("POLI_FIXTURE_OUTPUT");
const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const auth = createClient(apiUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const owner = await createMfaUser(admin, auth, "diagram-owner");
const principalId = randomUUID();
const editorId = randomUUID();
const clientId = "local-newsroom-browser";

sql(`
  INSERT INTO public.mcp_writer_principals (
    id, subject, oauth_client_id, resource_audience, label, permissions,
    allowed_predicates, max_proposals_per_day
  ) VALUES (
    '${principalId}', '${owner.userId}', '${clientId}',
    'https://data.example.test/functions/v1/mcp', 'Diagram browser owner',
    ARRAY['investigations:read','investigations:write','diagrams:read','diagrams:write'],
    ARRAY['held_office'], 100
  );
  INSERT INTO public.editor_profiles (
    id, principal_id, public_name, public_name_verified_at, mfa_state
  ) VALUES ('${editorId}', '${principalId}', 'Dana Diagrammer', now(), 'active');
`);

const searchable = JSON.parse(sql(`SELECT public.newsroom_create_investigation(
  '${owner.userId}', '${clientId}', 'diagram-case-${randomUUID()}',
  'Visual browser canary', 'visual-browser-${randomBytes(4).toString("hex")}',
  'A disposable AAL2 visual workspace used for save, conflict, and export proof.',
  'server_searchable', 'diagram-browser-create'
)`)) as { investigation_id: string };
const e2ee = JSON.parse(sql(`SELECT public.newsroom_create_investigation(
  '${owner.userId}', '${clientId}', 'diagram-e2ee-${randomUUID()}',
  'Encrypted visual canary', 'encrypted-visual-${randomBytes(4).toString("hex")}',
  'A disposable E2EE visual workspace used to prove local-only rendering.',
  'end_to_end', 'diagram-e2ee-create'
)`)) as { investigation_id: string };
const diagram = JSON.parse(sql(`SELECT public.newsroom_diagram_create(
  '${owner.userId}', '${clientId}', '${searchable.investigation_id}', 'Evidence relationship map',
  jsonb_build_object(
    'type', 'excalidraw', 'version', 2, 'source', 'poli-track-newsroom',
    'elements', '[]'::jsonb, 'appState', '{}'::jsonb, 'files', '{}'::jsonb
  ), NULL, 'diagram-browser-seed-1', 'diagram-browser-seed'
)`)) as { diagram_id: string };
const encryptedDiagram = JSON.parse(sql(`SELECT public.newsroom_diagram_create(
  '${owner.userId}', '${clientId}', '${e2ee.investigation_id}', 'Encrypted relationship map',
  NULL, 'age-encrypted-excalidraw-fixture', 'diagram-e2ee-seed-001', 'diagram-e2ee-seed'
)`)) as { diagram_id: string };

await writeFile(outputPath, JSON.stringify({
  apiUrl,
  owner: { email: owner.email, password: owner.password, totpSecret: owner.totpSecret },
  ownerSubject: owner.userId,
  investigationId: searchable.investigation_id,
  diagramId: diagram.diagram_id,
  e2eeInvestigationId: e2ee.investigation_id,
  e2eeDiagramId: encryptedDiagram.diagram_id,
}, null, 2), { mode: 0o600 });
await chmod(outputPath, 0o600);
process.stdout.write(JSON.stringify({
  investigation_id: searchable.investigation_id,
  diagram_id: diagram.diagram_id,
  e2ee_investigation_id: e2ee.investigation_id,
  fixture_path: outputPath,
}) + "\n");
