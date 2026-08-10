# @poli-track-os/mcp-server

Model Context Protocol server for [Poli-Track](https://github.com/poli-track-os/poli-track-os) — the open-source EU political data explorer.

Exposes 11 public read tools, 4 prompts, and 1 resource to MCP-compatible LLM
clients. Supplying `POLI_TRACK_ACCESS_TOKEN` adds one OAuth-protected,
proposal-only writer. The writer cannot publish or directly edit graph data.

> **Pre-alpha release status:** the source-checkout stdio server works. The npm
> package is not published, and the Supabase remote function must be deployed
> and verified separately. Do not advertise either as live until its release
> check succeeds.

## Run from source

Build the stdio server:

```bash
cd mcp-server
npm ci
npm run build
```

Configure Claude Desktop or Cursor with the absolute path to the built entry
point:

Add this to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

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

Restart the client. The server should expose 11 tools without a token and 12
with a valid proposal token.

After `@poli-track-os/mcp-server` is actually published, the command can be
replaced with `npx -y @poli-track-os/mcp-server`.

### Remote HTTP (Streamable HTTP transport)

After the Supabase `mcp` function is deployed, the expected endpoint is:

```
https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1/mcp
```

Verify it with a real `tools/list` request before distributing the URL. Both
checked-in transports use the official SDK v2 and MCP protocol `2026-07-28`.
The remote OAuth/migration/functions still require deployment.

## Tools

| Tool | Purpose |
|---|---|
| `search_politicians` | List politicians optionally filtered by country and name substring. |
| `get_politician` | Full dossier: events, finances, associates, lobby meetings, committees, country and party context. |
| `get_country` | Country composite: politicians by party, proposals, latest budget snapshot. |
| `search_proposals` | Unified proposals table filtered by country, status, policy area, text. |
| `get_proposal` | Full proposal detail with sponsors and related events. |
| `get_budget` | Eurostat COFOG budget snapshot for a country + year. |
| `get_lobby_org` | Lobby organisation detail: spend history + meetings. |
| `get_entity_card` | Canonical entity Markdown card (person, party, country, proposal, lobby_org, ...). |
| `search_entities` | Global search across the canonical graph. |
| `get_timeline` | Paginated keyset-sorted stream of political events. |
| `get_graph` | Bounded BFS graph slice rooted at a canonical entity. |
| `relationships_propose` | OAuth-only evidence and relationship proposals; always quarantined. |

## Prompts

| Prompt | Purpose |
|---|---|
| `investigate_politician` | Assembles a dossier on one politician via multiple tool calls. |
| `compare_countries` | Side-by-side comparison on a named topic. |
| `trace_money_flow` | Lobby org → meetings → voting record chain of evidence. |
| `find_committee_members` | Current members of an EP or national committee with lobby context. |

## Development

```bash
cd mcp-server
npm install
npm run build
POLI_TRACK_API_BASE=https://zygnkwyogazhwxfeatfc.supabase.co/functions/v1 node dist/stdio.js
```

The server reads MCP JSON-RPC frames from stdin and writes responses to stdout. Use [`@modelcontextprotocol/inspector`](https://github.com/modelcontextprotocol/inspector) to poke at it interactively.

## License

MIT. See [LICENSE](../LICENSE) in the parent repo.
