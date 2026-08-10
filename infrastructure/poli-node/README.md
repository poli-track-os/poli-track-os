# Poli-Track read-only public node

This package mirrors only threshold-signed public releases. It never accepts
newsroom credentials, investigations, connector state, proposals, reviews, or
publication writes.

## Security model

- TUF establishes publisher trust and rejects rollback, freeze, and
  mix-and-match attacks.
- Every downloaded artifact is checked against its signed size, SHA-256, and
  fixed-profile CID before use.
- Import happens in a new PostgreSQL schema. Row counts, foreign keys, and
  publication-projection invariants must pass before the `published` views
  switch.
- The read API connects as `node_api`, which only inherits `node_reader`.
  Import and schema switching use a separate `node_importer` role.
- Kubo RPC, PostgREST, PostgreSQL, and the updater have no host ports.
- A failed update keeps the last verified release. A stale release remains
  readable and is reported as stale.

Content addressing is not publisher authentication. The signed TUF root is the
trust anchor; an IPFS CID only identifies bytes.

## Install

Requirements: Linux on `amd64` or `arm64`, Docker Engine with Compose v2,
OpenSSL, and a separately authenticated copy of the publisher's threshold-
signed TUF root.

1. Put that root at `trust/root.json`. Do not fetch it from the same untrusted
   mirror you are about to use.
2. Choose one mode:

   ```bash
   ./configure.sh local-archive
   ./configure.sh onion-mirror
   ./configure.sh public-mirror
   ```

3. Edit only the TUF URLs and resource choices in `.env`. Keep the generated
   database/JWT values private.
4. Validate and start:

   ```bash
   docker compose config
   docker compose build
   docker compose up -d
   docker compose ps
   curl --fail http://127.0.0.1:8080/healthz
   ```

For `onion-mirror`, read the onion hostname without publishing it in logs:

```bash
docker compose exec tor-onion sh -c 'cat /var/lib/tor/onion-service/hostname'
```

The `tor-onion` health check proves that the service has bootstrapped and owns
the hostname. The separate `tor-client` health check fetches `/healthz` through
that onion from an independent Tor process; require both to be healthy before
advertising the endpoint. Its SOCKS listener shares a dedicated Docker network
with the updater only and is never published to the host.

## Modes

| Mode | HTTP bind | IPFS behavior | Tor endpoint |
|---|---|---|---|
| `public-mirror` | loopback; put behind HTTPS to publish | public DHT/swarm | no |
| `onion-mirror` | loopback | no swarm, bootstrap, mDNS, or DHT routing | yes |
| `local-archive` | loopback | no swarm, bootstrap, mDNS, or DHT routing | no |

The onion endpoint hides the service's network location from clients. It does
not anonymize administrator accounts, source browsing, Git activity, billing,
host compromise, writing style, or timing correlations. Public-mirror mode
intentionally makes the node's network address discoverable.

The bundled Caddy listener is plaintext HTTP and therefore stays on loopback
in every mode. To publish the read API or app on the clear web, put port 8080
behind a separately managed TLS reverse proxy. Never expose port 8080 directly
to the Internet.

## Publisher release workflow

The `agent` package requires Node 22.22.2 or newer:

```bash
cd agent
npm ci
npm run build
node dist/src/cli.js export-db \
  --database-url "$PUBLISHER_READ_URL" \
  --output /safe/staging/source \
  --schema-version 1
```

Add the production `dist/` as `app-dist/`, the reviewed `licenses.json` and
`corrections.json`, and only approved CAR files beneath `public-evidence/`.
Then build and stage an immutable release:

```bash
node dist/src/cli.js build-release \
  --source /safe/staging/source \
  --output /safe/releases/42 \
  --sequence 42 \
  --previous-cid "$PREVIOUS_RELEASE_CID" \
  --created-at 2026-08-03T12:00:00.000Z \
  --expires-at 2026-08-10T12:00:00.000Z \
  --publication-policy-sha256 "$POLICY_SHA256" \
  --audit-root "$TRANSPARENCY_ROOT"

node dist/src/cli.js stage-tuf \
  --release /safe/releases/42 \
  --targets /safe/tuf/unsigned-targets
```

Sign the staged targets in a separate TUF ceremony. The repository deliberately
does not generate root keys or accept private keys on the release-builder
command line. Root metadata uses a 2-of-3 offline threshold; online timestamp
and snapshot roles are short-lived and narrowly delegated. Publish metadata
only after an independent operator verifies the unsigned target inventory.

## Operations and recovery

- Back up PostgreSQL, `node-state`, IPFS blocks/pins, the onion key (if used),
  `.env`, and the bootstrap root independently and encrypted.
- Test restoring them into an isolated host. A file-only backup is not a
  restore proof.
- The current implementation preserves every installed schema and release.
  Storage quota is enforced by Kubo, but automatic release deletion/unpinning
  is intentionally disabled until operator-approved retention tooling exists.
- Container networking cannot provide an honest universal bytes-per-second
  limit. Enforce bandwidth at the host firewall/qdisc or hosting provider;
  do not rely on a decorative Compose variable.
- Never expose port 5001 (Kubo RPC), 5432 (PostgreSQL), or 3000 (PostgREST).

Before claiming resilience, run three independently administered nodes and
prove the app, API, MCP, and release download still work after the publisher
and one mirror are stopped.
