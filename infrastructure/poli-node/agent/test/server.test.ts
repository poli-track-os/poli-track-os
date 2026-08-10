import assert from "node:assert/strict";
import test from "node:test";
import { emptyReadResult } from "../src/server.js";

test("an installed node without a release returns bounded empty read results", () => {
  assert.deepEqual(emptyReadResult("data_search"), { items: [], answerability: "none" });
  assert.deepEqual(emptyReadResult("entity_get"), { item: null, release_id: null });
  assert.deepEqual(emptyReadResult("claim_get"), { item: null, release_id: null });
  assert.deepEqual(emptyReadResult("graph_traverse"), { edges: [], release_id: null });
  assert.deepEqual(emptyReadResult("provenance_explain", { claim_id: "11111111-1111-4111-8111-111111111111" }), {
    claim_id: "11111111-1111-4111-8111-111111111111",
    evidence: null,
    policy_version: null,
    publisher_name: null,
    release_id: null,
  });
});

test("node metadata tools cannot accidentally use a generic empty data result", () => {
  for (const name of ["node_release_info", "node_health", "node_sources"] as const) {
    assert.throws(() => emptyReadResult(name), /not defined/);
  }
});
