# Poli-Track MCP Server

> **Status**: pre-alpha. The source-checkout stdio server works; npm publishing
> and remote deployment are separate release steps and must be verified before
> advertising their URLs. Eleven reads are public. A twelfth, proposal-only
> writer appears only when a scoped OAuth access token is configured.

The Poli-Track MCP server gives any [Model Context Protocol](https://modelcontextprotocol.io/) client direct access to the Poli-Track dataset via a small set of typed, schema-validated tools. Claude Desktop, Cursor, VS Code Copilot (with MCP extension), and custom agents can all use it.

Read access is public. The server is a thin wrapper around the [Poli-Track HTTP
API](./api.md); no database credentials are needed for reads. Writes can only
create evidence-backed quarantined proposals and require OAuth scopes.

---

## Two ways to run it

### 1. stdio — source checkout (currently supported)

The stdio transport runs Poli-Track as a child process of your MCP client. Zero network overhead, no public endpoint, and the client manages the lifecycle.

Build it from this repository:

```bash
cd mcp-server
npm ci
npm run build
```

Configure **Claude Desktop** — edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "poli-track": {
      "command": "node",
      "args": ["/absolute/path/to/poli-track-os/mcp-server/dist/stdio.js"],
      "env": {
        "POLI_TRACK_API_BASE": "https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1",
        "POLI_TRACK_ACCESS_TOKEN": "optional-short-lived-oauth-token"
      }
    }
  }
}
```

Restart Claude Desktop. Without a token, `poli-track` should expose 11 tools,
4 prompts, and 1 resource. A valid token adds `relationships_propose`.

Configure **Cursor** — add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "poli-track": {
      "command": "node",
      "args": ["/absolute/path/to/poli-track-os/mcp-server/dist/stdio.js"],
      "env": { "POLI_TRACK_API_BASE": "https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1" }
    }
  }
}
```

After the npm package is actually published, these source paths can be replaced
with `npx -y @poli-track-os/mcp-server`.

### 2. Streamable HTTP — deployment target

After the Supabase `mcp` function is deployed, its expected URL is:

```
https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1/mcp
```

The checked-in endpoint is a stateless JSON-RPC 2.0 surface (no sessions and no
legacy initialization handshake). Features supported: `tools/list`,
`tools/call`, `server/discover`, `prompts/list`, `prompts/get`, `resources/list`,
`resources/read`, and `ping`. Every 2026 request carries matching
`MCP-Protocol-Version` and `MCP-Method` headers plus the protocol version,
client info, and capabilities in its per-request `_meta` envelope. Deployment
is separate from source availability; verify a modern `tools/list` request
before distributing the URL.

Both checked-in transports use the official SDK v2 and negotiate MCP protocol
`2026-07-28`. The HTTP writer validates issuer, JWKS signature, audience,
expiry, owner-approved principal status, exact scopes, predicate allowlists,
daily quotas, idempotency, evidence bytes/hash, and evidence locators. It calls
one database RPC that can only create immutable evidence and relationship
proposals; it cannot publish or modify graph edges.

The OAuth server, token hook, proposal migration, and Edge Functions must all be
deployed before remote writes work. Do not describe a legacy `api_keys` row or
a long-lived bearer string as an edit key. The checked-in Supabase OAuth flow is
for short-lived user access tokens; machine client credentials require a
separate supported identity provider or future Supabase support.

The repository enables `public.mcp_custom_access_token_hook` through
`[auth.hook.custom_access_token]` in `supabase/config.toml`; the deployment
script applies that project configuration only after migrations and functions
succeed. The owner must still enable the hosted Supabase OAuth 2.1 server,
register each approved client, and create the matching
`mcp_writer_principals` grant. Unapproved clients keep the ordinary Supabase
audience and receive no Poli-Track scopes.

The MCP and proposal functions validate both the upstream `Host` and every
`X-Forwarded-Host` hop against `MCP_ALLOWED_HOSTS`. The terminating proxy must
overwrite or remove any client-supplied `X-Forwarded-Host`; the Supabase Kong
gateway does this, and the onion Caddy configuration removes the inbound value
before proxying. A custom ingress that blindly preserves this header is not a
supported deployment boundary.

For an opt-in onion-only gateway and an honest description of what it does and
does not anonymize, see [MCP operator privacy](./operator-privacy.md).

---

## Tools

All tools return both a Markdown summary (for the model to read) and
`structuredContent` (the typed data object selected from the underlying API
envelope, so downstream code does not have to parse Markdown).

| Tool | Input | Purpose |
|---|---|---|
| `search_politicians` | `query?`, `country?`, `limit?`, `offset?` | Paginated politicians list. |
| `get_politician` | `id` | Full dossier (events, finances, associates, lobby meetings, committees, country, party). |
| `get_country` | `code` | Country composite (politicians by party, proposals, budget). |
| `search_proposals` | `query?`, `country?`, `status?`, `area?`, `limit?`, `offset?` | Unified proposals list. |
| `get_proposal` | `id` | Proposal detail with sponsors + related events. |
| `get_budget` | `country`, `year?` | Eurostat COFOG snapshot. |
| `get_lobby_org` | `transparency_id` | Lobby org with spend history + meetings. |
| `get_entity_card` | `kind`, `slug` | Canonical entity Markdown card. |
| `search_entities` | `query`, `kind?`, `limit?` | Global search across the canonical graph. |
| `get_timeline` | `subject_id?`, `country?`, `event_type?`, `from?`, `to?`, `limit?`, `cursor?` | Keyset-paginated event stream. |
| `get_graph` | `seed`, `depth?`, `limit?`, `predicates?` | BFS slice rooted at an entity. |
| `relationships_propose` | evidence object + bounded proposals | OAuth-only; stage immutable evidence and relationship proposals for review. |

The authenticated newsroom adds scope-filtered investigation, evidence,
connector/sync, analysis, diagram, changeset, review, and dispute tools. The
canvas tools manage versions and bounded exports; scene editing itself remains
in the self-hosted Excalidraw UI. Public volunteer nodes expose only the public
read tools plus `node_release_info`, `node_health`, and `node_sources`; they do
not carry proposal, newsroom, connector, review, or publication tools.

Source files live in [`mcp-server/src/tools/`](../mcp-server/src/tools/). The
reads are thin HTTP wrappers. The writer sends its strict payload to the
dedicated `relationship-proposals` Edge Function.

---

## Prompts

Reusable investigative templates that appear in the client's "suggested prompts" menu.

| Prompt | Arguments | What it does |
|---|---|---|
| `investigate_politician` | `name_or_id` | Assembles a 1-page briefing: committees, lobby relationships, recent events. |
| `compare_countries` | `countries`, `topic` | Side-by-side Markdown comparison table. |
| `trace_money_flow` | `lobby_org` | Lobby org → meetings → votes chain of evidence. |
| `find_committee_members` | `committee` | Current committee members with lobby context. |

Each prompt emits a structured system message that tells the model which tools to call in which order. See [`mcp-server/src/prompts.ts`](../mcp-server/src/prompts.ts).

---

## Example session

**User**: "Give me a briefing on MEP Jane Example."

The agent:
1. Calls `search_politicians({ query: "Jane Example" })` → gets the UUID.
2. Calls `get_politician({ id: "<uuid>" })` → reads events, lobby meetings, finances in one round trip.
3. For each of the top 3 lobby orgs they met with, calls `get_lobby_org({ transparency_id: "..." })` to see declared spend.
4. Writes a 200-word markdown briefing with inline citations to `source_url` fields.

All four API round trips complete in well under a second because the per-page aggregator is a single SQL fan-out.

---

## Running locally

```bash
git clone https://github.com/poli-track-os/poli-track-os.git
cd poli-track-os/mcp-server
npm install
npm run build
POLI_TRACK_API_BASE=https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1 node dist/stdio.js
```

Or in dev mode with hot reload:

```bash
POLI_TRACK_API_BASE=https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1 npx tsx src/stdio.ts
```

Point a local MCP client at the binary. The [`@modelcontextprotocol/inspector`](https://github.com/modelcontextprotocol/inspector) tool is the easiest way to poke at tools interactively:

```bash
npx @modelcontextprotocol/inspector node dist/stdio.js
```

---

## Data quality and trust

Every tool response includes a `provenance` array from the underlying API. Use `trust_level` to decide how much weight to put on any given field:

1. **Official record** — parliament/commission/transparency register
2. **Reputable aggregator** — Parltrack, LobbyFacts, curated Wikipedia
3. **Community curation** — auto-imported Wikipedia, press RSS
4. **LLM extraction** — structured output from Claude over raw text

The server does not filter responses by trust level — it surfaces everything and lets the caller decide. When building agents that act on this data (e.g. publishing briefings), we recommend requiring trust level ≤ 2 for any factual claim.

---

## Known limitations

- **Proposal writes are not edits.** The optional writer can only add immutable,
  quarantined evidence/proposals. Review and publication remain separate.
- **Remote deployment is not verified.** Source and tests exist, but the saved
  Supabase management credential did not authorize deployment during the
  2026-08-02 audit.
- **No sampling / elicitation.** The server doesn't ask the client to run completions or request input.
- **Stateless only.** The Streamable HTTP transport does not currently support sessions or SSE — every request is independent. Upgrade to the SDK's stateful transport is planned for when we need resumability.
- **No realtime.** Poli-Track is batch-updated; subscribe to the [releases RSS](https://github.com/poli-track-os/poli-track-os/releases.atom) if you want change notifications.

---

## Related

- [Poli-Track HTTP API](./api.md) — the underlying HTTP surface this server wraps.
- [`mcp-server/README.md`](../mcp-server/README.md) — package-level install instructions.
- [`API_MCP_PLAN.md`](../API_MCP_PLAN.md) — the design doc this implementation follows.
- [Model Context Protocol spec](https://modelcontextprotocol.io/specification)
