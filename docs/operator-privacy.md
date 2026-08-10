# MCP operator privacy

An onion service is useful here, but it protects one boundary: it hides the
service location and IP address from connecting clients. It is not a general
identity-erasure mechanism.

## Current repository reality

| Surface | Current behavior |
|---|---|
| Local MCP | Working SDK v2 stdio server with 11 public reads and one token-gated proposal writer. |
| npm package | Package metadata exists, but publishing is still marked pending. |
| Remote MCP | Supabase edge-function source exists; deployment must be verified separately. |
| OAuth writer | Implemented in source with scoped JWT verification and quarantine; remote migration/functions are not deployed. |
| Legacy API key | Not an edit key and unsuitable for external writers. |

Do not issue a current `api_keys` row as an “edit key.” The new writer instead
requires a short-lived OAuth token, an owner-approved principal, exact scopes,
immutable evidence, and proposal quarantine. Deployment still has to be
completed before it can be offered to contributors.

## Threat boundaries

| Observer | What an onion gateway hides | What can still identify the operator |
|---|---|---|
| MCP client | Home/server IP and physical service location | Onion address, response timing, content fingerprints |
| Upstream API host | Nothing in the default gateway | Gateway egress IP, account, billing, request timing |
| Git host | Nothing | Account identity, SSH keys, commits, access logs |
| Source websites | The Tor-routed Wikidata seeder hides the host IP | Tor exit, API accounts, query patterns, content fingerprint |
| Host or Docker administrator | Nothing | Onion private key, configuration, runtime metadata |

The repository's opt-in deployment is in
[`infrastructure/onion/`](../infrastructure/onion/README.md). It publishes no
host port, strips forwarding headers, disables access logs, and keeps onion keys
outside Git. The Wikidata seeder routes both source reads and Supabase writes
through a dedicated loopback-only Tor SOCKS service and has no implicit
clearnet fallback. Older collectors have not all been migrated and must not be
assumed Tor-safe.

## Operational precautions

1. Keep the ordinary public endpoint on a cloud edge if public-web compatibility
   is required; do not expose a home router port for MCP.
2. Use the onion endpoint for clients that can route HTTP through Tor.
3. Keep operator administration separate from public browsing and contributor
   identities. Do not reuse identifying email addresses, usernames, SSH keys,
   recovery channels, or payment instruments if pseudonymity is required.
4. Strip author fields and hidden metadata from uploaded PDFs, images, office
   documents, and exported datasets before publication, while retaining an
   access-controlled original when provenance requires it.
5. Do not log bearer tokens, onion client-authorization keys, raw sensitive
   evidence, or client-supplied forwarding headers.
6. Encrypt the host and backups. Treat Docker access and the onion service key
   as administrator-level secrets.
7. Publish a safe contact channel and incident process that do not expose a
   personal account.
8. Get a professional threat-model review before relying on this setup against
   a state-level or legally empowered adversary.

## Writer rollout status

The checked-in proposal writer now implements these boundaries:

- OAuth/OIDC access tokens with explicit audience, expiry, revocation, and
  narrow scopes; do not use a permanent bearer string as proof of identity.
- Separate read, proposal, dispute, and human-review scopes.
- Immutable evidence snapshots and exact evidence locators.
- Quarantine as the only external-writer destination.
- Deterministic validation, quotas, replay protection, and idempotency.
- Audit records for every authorization decision and state change.
- No collector capability that directly publishes, verifies, or edits a graph
  projection.

The remaining blocker is deployment and operator registration. Even after that,
the tool remains a proposal surface, never a direct edit or publication toggle.
