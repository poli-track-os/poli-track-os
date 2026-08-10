import { z } from "zod";
import type { ToolDef } from "./types.js";

const timestamp = z.iso.datetime({ offset: true });
const evidence = z.object({
  source_type: z.enum([
    "official_registry",
    "official_filing",
    "parliamentary_declaration",
    "lobby_register",
    "procurement_register",
    "court_record",
    "sanctions_register",
    "reputable_secondary",
    "other",
  ]),
  source_uri: z.url().max(4096).refine((value) => {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "";
  }, "HTTPS URL without embedded credentials required"),
  source_record_id: z.string().max(512).optional(),
  media_type: z.string().min(3).max(255),
  content_base64: z.string().min(4).max(349_528).regex(/^[A-Za-z0-9+/]*={0,2}$/),
  content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  observed_at: timestamp.optional(),
  retrieved_at: timestamp,
  connector_name: z.string().min(1).max(128),
  connector_version: z.string().min(1).max(64),
}).strict();

const proposal = z.object({
  subject_entity_id: z.uuid(),
  predicate: z.string().min(1).max(80).regex(/^[a-z][a-z0-9_]*$/),
  object_entity_id: z.uuid(),
  valid_from: timestamp.optional(),
  valid_to: timestamp.optional(),
  role: z.string().max(500).optional(),
  context: z.string().max(4000).optional(),
  evidence_locator: z.record(z.string(), z.unknown()).optional(),
  exact_quote: z.string().min(1).max(4000).optional(),
}).strict().refine(
  (value) => value.evidence_locator !== undefined || value.exact_quote !== undefined,
  "An evidence locator or exact quote is required",
);

const inputSchema = {
  idempotency_key: z.string().min(16).max(128).regex(/^[A-Za-z0-9._:-]+$/),
  evidence,
  proposals: z.array(proposal).min(1).max(100),
};

export const relationshipsPropose: ToolDef<typeof inputSchema> = {
  name: "relationships_propose",
  title: "Propose evidence-backed relationships",
  description:
    "Quarantine one immutable evidence artifact and 1-100 relationship proposals for review. This cannot publish or verify graph relationships.",
  inputSchema,
  async handler(input, { api }) {
    const receipt = await api.post<Record<string, unknown>>("/relationship-proposals", input);
    return {
      text: `Quarantined ${String(receipt.proposal_count)} relationship proposal(s) in submission ${String(receipt.submission_id)}.`,
      structured: receipt,
    };
  },
};
