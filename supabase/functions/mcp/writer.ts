import { McpServer, type AuthInfo } from "npm:@modelcontextprotocol/server@2.0.0";
import { createClient } from "npm:@supabase/supabase-js@2.112.0";
import { z } from "npm:zod@4.2.0";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.iso.datetime({ offset: true });
const httpsUrl = z.url().refine((value) => {
  const parsed = new URL(value);
  return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "";
}, "HTTPS URL without embedded credentials required");

const evidenceSchema = z.object({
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
  source_uri: httpsUrl.max(4096),
  source_record_id: z.string().max(512).optional(),
  media_type: z.string().min(3).max(255),
  content_base64: z.string().min(4).max(349_528).regex(/^[A-Za-z0-9+/]*={0,2}$/),
  content_sha256: sha256,
  observed_at: timestamp.optional(),
  retrieved_at: timestamp,
  connector_name: z.string().min(1).max(128),
  connector_version: z.string().min(1).max(64),
}).strict();

const proposalSchema = z.object({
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

export const relationshipProposalInputSchema = z.object({
  idempotency_key: z.string().min(16).max(128).regex(/^[A-Za-z0-9._:-]+$/),
  evidence: evidenceSchema,
  proposals: z.array(proposalSchema).min(1).max(100),
}).strict();

export type RelationshipProposalInput = z.infer<typeof relationshipProposalInputSchema>;

function subjectFromAuth(authInfo: AuthInfo): string {
  const subject = authInfo.extra?.subject;
  if (typeof subject !== "string" || subject.length === 0) {
    throw new Error("Authenticated token lacks a subject");
  }
  return subject;
}

export async function submitRelationshipProposals(
  input: RelationshipProposalInput,
  authInfo: AuthInfo,
  requestId: string,
): Promise<Record<string, unknown>> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) throw new Error("Supabase service configuration is missing");
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.rpc("submit_mcp_relationship_proposals", {
    p_subject: subjectFromAuth(authInfo),
    p_oauth_client_id: authInfo.clientId,
    p_idempotency_key: input.idempotency_key,
    p_evidence: input.evidence,
    p_proposals: input.proposals,
    p_request_id: requestId,
  });
  if (error) {
    const safeMessage = error.code === "42501"
      ? "Writer grant or predicate permission denied"
      : error.code === "54000"
        ? "Daily proposal quota exceeded"
        : "Proposal submission failed validation";
    const failure = new Error(safeMessage) as Error & { code?: string };
    failure.code = error.code;
    throw failure;
  }
  return data as Record<string, unknown>;
}

export function registerWriterTool(server: McpServer, authInfo: AuthInfo): void {
  if (!authInfo.scopes.includes("evidence:submit") || !authInfo.scopes.includes("relationships:propose")) {
    return;
  }

  server.registerTool(
    "relationships_propose",
    {
      title: "Propose evidence-backed relationships",
      description:
        "Quarantine one immutable evidence artifact and 1-100 relationship proposals. This never publishes or verifies a relationship.",
      inputSchema: relationshipProposalInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input, context) => {
      const requestId = context.http?.req?.headers.get("x-request-id") ?? crypto.randomUUID();
      try {
        const receipt = await submitRelationshipProposals(input, authInfo, requestId);
        return {
          content: [{
            type: "text" as const,
            text: `Quarantined ${String(receipt.proposal_count)} relationship proposal(s) in submission ${String(receipt.submission_id)}.`,
          }],
          structuredContent: receipt,
        };
      } catch (error) {
        const code = error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : "VALIDATION_FAILED";
        const safeMessage = error instanceof Error ? error.message : "Proposal submission failed validation";
        return {
          content: [{ type: "text" as const, text: safeMessage }],
          structuredContent: { error: { code, message: safeMessage } },
          isError: true,
        };
      }
    },
  );
}
