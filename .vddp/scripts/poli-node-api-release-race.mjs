import assert from "node:assert/strict";
import { createRequire } from "node:module";

const requireFromAgent = createRequire(new URL("../../infrastructure/poli-node/agent/package.json", import.meta.url));
const pg = requireFromAgent("pg");
const endpoint = process.env.POLI_NODE_API_URL ?? "http://127.0.0.1:18668/api/search?q=Example&top_k=5";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required");

const oldReleaseCid = process.env.OLD_RELEASE_CID;
if (!oldReleaseCid) throw new Error("OLD_RELEASE_CID is required");
const newReleaseCid = "bafkreif4j3a4x5r6t7u2v3w4x5y6z7a2b3c4d5e6f7g2h3i4j5k6l7m2na";
const oldRendering = "Example Person held Example Office.";
const newRendering = "Example Person API-race holds Example Office.";

const updater = new pg.Client({ connectionString: databaseUrl });
await updater.connect();
try {
  await updater.query("BEGIN");
  await updater.query("LOCK TABLE published.public_assertion_projections IN ACCESS EXCLUSIVE MODE");
  await updater.query("UPDATE published.public_assertion_projections SET public_rendering = $1, canonical_version = 2", [newRendering]);
  await updater.query(`
    UPDATE node_control.active_release
       SET manifest = jsonb_set(
         jsonb_set(manifest, '{release_content_cid}', to_jsonb($1::text)),
         '{release_sequence}', '2'::jsonb
       ), activated_at = now()
     WHERE singleton
  `, [newReleaseCid]);
  const pending = fetch(endpoint);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const activity = await updater.query(`
      SELECT count(*)::int AS count
        FROM pg_stat_activity
       WHERE application_name = 'poli-node-read-api'
         AND wait_event_type = 'Lock'
    `);
    if ((activity.rows[0]?.count ?? 0) > 0) break;
    if (attempt === 49) throw new Error("search did not reach the intended relation lock");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await updater.query("COMMIT");
  const response = await pending;
  const body = await response.json();
  const observation = {
    status: response.status,
    release_id: response.headers.get("x-poli-track-release"),
    public_rendering: body.items?.[0]?.public_rendering,
  };
  process.stdout.write(`${JSON.stringify(observation, null, 2)}\n`);
  const oldSnapshot = observation.release_id === oldReleaseCid && observation.public_rendering === oldRendering;
  const newSnapshot = observation.release_id === newReleaseCid && observation.public_rendering === newRendering;
  assert.ok(oldSnapshot || newSnapshot, `mixed API release snapshot: ${JSON.stringify(observation)}`);
} finally {
  await updater.query("ROLLBACK").catch(() => undefined);
  await updater.end();
}
