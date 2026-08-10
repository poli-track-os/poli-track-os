import { McpServer, type CallToolResult } from "npm:@modelcontextprotocol/server@2.0.0";
import { z } from "npm:zod@4.2.0";

interface ProxyPlan {
  path: string;
  query?: Record<string, unknown>;
  accept?: string;
}

async function callApi(apiBase: string, plan: ProxyPlan): Promise<Record<string, unknown>> {
  const base = new URL(apiBase.endsWith("/") ? apiBase : `${apiBase}/`);
  const relativePath = plan.path.replace(/^\//, "");
  const url = new URL(relativePath, base);
  for (const [key, value] of Object.entries(plan.query ?? {})) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, {
    headers: { Accept: plan.accept ?? "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  const mediaType = response.headers.get("content-type") ?? "";
  if (mediaType.includes("text/markdown")) {
    const markdown = await response.text();
    if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
    return { markdown };
  }
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || body === null) throw new Error(`Upstream returned HTTP ${response.status}`);
  return body;
}

function renderResult(body: Record<string, unknown>): CallToolResult {
  const envelope = body as { ok?: boolean; data?: unknown; error?: { message?: string } };
  if (envelope.ok === false) {
    return {
      content: [{ type: "text" as const, text: `Error: ${envelope.error?.message ?? "upstream request failed"}` }],
      isError: true,
    };
  }
  if (typeof body.markdown === "string") {
    return {
      content: [{ type: "text" as const, text: body.markdown }],
      structuredContent: body,
    };
  }
  const data = Object.hasOwn(body, "data") ? envelope.data : body;
  const structuredContent = (data && typeof data === "object" ? data : { value: data }) as Record<string, unknown>;
  return {
    content: [{ type: "text" as const, text: `\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`` }],
    structuredContent,
  };
}

function registerProxyTool<S extends z.ZodType<Record<string, unknown>>>(
  server: McpServer,
  apiBase: string,
  definition: {
    name: string;
    title: string;
    description: string;
    schema: S;
    plan: (input: z.infer<S>) => ProxyPlan;
  },
): void {
  const config = {
      title: definition.title,
      description: definition.description,
      inputSchema: definition.schema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
  const callback = async (input: unknown): Promise<CallToolResult> => {
      try {
        const parsed = definition.schema.parse(input);
        return renderResult(await callApi(apiBase, definition.plan(parsed)));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upstream request failed";
        return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
      }
    };
  // The SDK's two registerTool overloads resolve Zod nominal types differently
  // under Deno npm isolation. Runtime validation is still performed twice: by
  // the SDK schema and explicitly above with the strict schema.
  server.registerTool(definition.name, config as never, callback as never);
}

const uuid = z.uuid();
const iso2 = z.string().length(2);

export function registerReadSurface(server: McpServer, apiBase: string): void {
  registerProxyTool(server, apiBase, {
    name: "search_politicians",
    title: "Search politicians",
    description: "Search tracked politicians by name and country.",
    schema: z.object({
      query: z.string().max(200).optional(),
      country: iso2.optional(),
      limit: z.number().int().min(1).max(200).default(20),
      offset: z.number().int().min(0).max(100_000).default(0),
    }).strict(),
    plan: (input) => ({ path: "page/actors", query: { ...input, country: input.country?.toUpperCase() } }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_politician",
    title: "Get politician dossier",
    description: "Return one politician dossier with provenance.",
    schema: z.object({ id: uuid }).strict(),
    plan: ({ id }) => ({ path: `page/actor/${encodeURIComponent(id)}` }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_country",
    title: "Get country dossier",
    description: "Return one country composite.",
    schema: z.object({ code: iso2 }).strict(),
    plan: ({ code }) => ({ path: `page/country/${encodeURIComponent(code.toUpperCase())}` }),
  });
  registerProxyTool(server, apiBase, {
    name: "search_proposals",
    title: "Search parliamentary proposals",
    description: "Search parliamentary proposals with bounded pagination.",
    schema: z.object({
      query: z.string().max(300).optional(),
      country: iso2.optional(),
      status: z.string().max(80).optional(),
      area: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(200).default(30),
      offset: z.number().int().min(0).max(100_000).default(0),
    }).strict(),
    plan: (input) => ({ path: "page/proposals", query: { ...input, country: input.country?.toUpperCase() } }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_proposal",
    title: "Get proposal detail",
    description: "Return one parliamentary proposal with sponsors and provenance.",
    schema: z.object({ id: uuid }).strict(),
    plan: ({ id }) => ({ path: `page/proposal/${encodeURIComponent(id)}` }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_budget",
    title: "Get country budget snapshot",
    description: "Return a bounded Eurostat COFOG snapshot.",
    schema: z.object({ country: iso2, year: z.number().int().min(2000).max(2100).optional() }).strict(),
    plan: ({ country, year }) => ({ path: `page/budget/${encodeURIComponent(country.toUpperCase())}`, query: { year } }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_lobby_org",
    title: "Get lobby organisation",
    description: "Return an EU lobby organisation, declared spend, and disclosed meetings.",
    schema: z.object({ transparency_id: z.string().min(1).max(200) }).strict(),
    plan: ({ transparency_id }) => ({ path: `page/lobby/${encodeURIComponent(transparency_id)}` }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_entity_card",
    title: "Get canonical entity card",
    description: "Return a canonical entity card with claims and relationships.",
    schema: z.object({ kind: z.string().min(1).max(80), slug: z.string().min(1).max(300) }).strict(),
    plan: ({ kind, slug }) => ({ path: "entity", query: { kind, slug, format: "markdown" }, accept: "text/markdown" }),
  });
  registerProxyTool(server, apiBase, {
    name: "search_entities",
    title: "Search the canonical graph",
    description: "Search canonical entities and aliases.",
    schema: z.object({
      query: z.string().min(2).max(300),
      kind: z.string().max(80).optional(),
      limit: z.number().int().min(1).max(100).default(20),
    }).strict(),
    plan: ({ query, kind, limit }) => ({ path: "search", query: { q: query, kind, limit } }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_timeline",
    title: "Get political event timeline",
    description: "Return a bounded, keyset-paginated political event timeline.",
    schema: z.object({
      subject_id: uuid.optional(),
      country: iso2.optional(),
      event_type: z.string().max(80).optional(),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      limit: z.number().int().min(1).max(200).default(50),
      cursor: z.string().max(1000).optional(),
    }).strict(),
    plan: (input) => ({ path: "timeline", query: { ...input, country: input.country?.toUpperCase() } }),
  });
  registerProxyTool(server, apiBase, {
    name: "get_graph",
    title: "Get graph slice",
    description: "Traverse a bounded canonical graph slice.",
    schema: z.object({
      seed: uuid,
      depth: z.number().int().min(1).max(3).default(1),
      limit: z.number().int().min(1).max(500).default(100),
      predicates: z.string().max(1000).optional(),
    }).strict(),
    plan: (input) => ({ path: "graph", query: input }),
  });

  registerPromptsAndResource(server, apiBase);
}

function registerPromptsAndResource(server: McpServer, apiBase: string): void {
  server.registerPrompt(
    "investigate_politician",
    {
      title: "Investigate a politician",
      description: "Build an evidence-linked politician dossier.",
      argsSchema: z.object({ name_or_id: z.string().min(1).max(300) }).strict(),
    },
    ({ name_or_id }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Resolve ${name_or_id}, retrieve the politician dossier and relevant lobby organisations, then report only evidence-linked findings with source URLs. Distinguish direct records from inference.`,
        },
      }],
    }),
  );
  server.registerPrompt(
    "trace_money_flow",
    {
      title: "Trace declared influence",
      description: "Trace filings, money, meetings, and relevant political activity without implying causation.",
      argsSchema: z.object({ lobby_org: z.string().min(1).max(300) }).strict(),
    },
    ({ lobby_org }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Trace declared records for ${lobby_org}. Cite each link, preserve dates, and never describe temporal overlap as proof of influence or wrongdoing.`,
        },
      }],
    }),
  );
  server.registerPrompt(
    "compare_countries",
    {
      title: "Compare countries on a topic",
      description: "Compare multiple countries using evidence-linked country, budget, or proposal records.",
      argsSchema: z.object({
        countries: z.string().min(2).max(100),
        topic: z.string().min(1).max(200),
      }).strict(),
    },
    ({ countries, topic }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Compare ${countries} on ${topic}. Retrieve each country dossier and the relevant bounded budget or proposal records. Cite source URLs and distinguish absent data from zero values.`,
        },
      }],
    }),
  );
  server.registerPrompt(
    "find_committee_members",
    {
      title: "Find committee members",
      description: "Find committee members and summarise disclosed activity with provenance.",
      argsSchema: z.object({ committee: z.string().min(1).max(200) }).strict(),
    },
    ({ committee }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Find current members of ${committee}. Resolve people through search, retrieve their dossiers, and report country, party, role, and disclosed meetings. Cite every source and do not infer membership from a name match alone.`,
        },
      }],
    }),
  );
  server.registerResource(
    "poli-track-api-info",
    "poli-track://api-info",
    {
      title: "Poli-Track API info",
      description: "Remote API and publication boundary.",
      mimeType: "application/json",
    },
    async () => ({
      contents: [{
        uri: "poli-track://api-info",
        mimeType: "application/json",
        text: JSON.stringify({
          name: "Poli-Track",
          protocol: "2026-07-28",
          api_base: apiBase,
          writes: "Evidence-backed proposals are quarantined and never directly published.",
        }),
      }],
    }),
  );
}
