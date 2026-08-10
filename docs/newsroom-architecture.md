# Investigative newsroom architecture

Poli-Track separates three trust domains:

1. The private newsroom stores authorized investigation work. Server-searchable
   cases use per-artifact AES-256-GCM keys wrapped outside PostgreSQL; end-to-end
   cases keep plaintext processing and SQLite FTS on paired local devices.
2. The canonical publisher turns immutable, evidence-located assertion versions
   into public projections only after predicate policy, source policy,
   attribution, contradiction, and independent-review gates pass.
3. Read-only public nodes consume deterministic TUF-signed releases. They have
   no publication or newsroom tools and cannot create competing histories.

## Implemented surfaces

- Forced-RLS editor/device/investigation membership and version tables.
- Immutable evidence allocations, attestations, locators, annotations, jobs,
  outbox events, and chained audit events.
- Risk-tiered changesets, exact preview hashes, different-principal review,
  corrections/disputes, and atomic public projections.
- Strict browser, remote MCP, and local MCP contracts for investigation,
  connector, analysis, diagram, and publication workflows.
- Plan/hash/confirm connector synchronization for Drive, Obsidian, and Zotero;
  connectors never propagate source deletion or overwrite imported originals.
- For server Drive, watch only the exact Picker-selected file IDs. Short-lived
  provider channels retain hashed callback tokens, renew before their one-day
  expiry, and are backed by version-bound periodic metadata reconciliation.
  Notifications and polls can queue bounded browse results only; they never
  publish or apply a sync plan without the existing editor confirmation.
- Streaming local age encryption with a mandatory distinct recovery recipient,
  real decrypt round-trips, and a private per-investigation SQLite FTS5 index.
- A self-hosted Excalidraw canvas with version conflicts, provenance links,
  server-side scene validation, local E2EE behavior, and bounded exports.
- PKCE browser authentication through an owner-configured SSO provider, with
  password sign-in available only in Vite development builds; MFA assurance is
  checked again before newsroom content renders.
- Deterministic database/application release construction and a read-only
  Docker node with TUF, PostgreSQL staging, PostgREST, Kubo, Caddy, and optional
  Tor onion serving.

## External production gates

Source code and local tests cannot manufacture the following trust anchors:

- Valid Supabase project-management authorization and an audited hosted deploy.
- OAuth/OIDC issuer, audience, short-lived tokens, editor enrollment, and MFA.
- Vault Transit/KMS and an offline recovery-key ceremony.
- Malware/OCR/parser worker sandboxes and ephemeral plaintext storage.
- 2-of-3 offline TUF root keys plus delegated online signing infrastructure.
- Three independently administered mirror hosts and a real failover drill.
- Legal review for political data, attribution, licensing, P2P irreversibility,
  retention, correction, and takedown.
- A separately reviewed SecureDrop deployment.

Until those gates are satisfied, the repository is a locally verified
implementation—not a production newsroom, anonymity guarantee, or resilient
public network.
