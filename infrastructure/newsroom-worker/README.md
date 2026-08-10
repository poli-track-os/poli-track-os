# Private newsroom evidence worker

This Compose package runs the private evidence verifier and selected-file
Google Drive server connector through one capability-leased queue, plus the
local ClamAV daemon. PostgreSQL/Supabase and Vault remain separately administered
trust domains. The package never contains a development Vault, database owner
credential, browser credential, or plaintext evidence volume.

## Security boundary

- The worker image is pinned to Node 22.22.2, runs as uid/gid 1000, has a
  read-only root filesystem, drops every Linux capability, and receives no host
  port or Docker socket.
- Plaintext exists only beneath the `noexec,nosuid,nodev` tmpfs at
  `/run/newsroom-worker`; the one-shot job directory is removed on every exit.
- ClamAV is reached only through its shared Unix socket. Its signature database
  and logs are separate volumes; the worker mounts the socket volume read-only.
  Readiness compares the signature generation loaded by `clamd` with the
  validated generation on disk and requests a reload before accepting scans if
  `freshclam` won the container-start race.
- A no-network secret custodian reads owner-only Compose source files and
  atomically copies the exact configured secret set into a shared tmpfs. It then
  drops supplementary groups, gid, uid, and effective capabilities before
  idling solely to keep that tmpfs mounted. The worker mounts it read-only and
  sees uid/gid 1000, mode `0400` files; credentials are never worker environment
  variables or persistent volumes.
- The database login can only `SET ROLE newsroom_worker`, whose usable surface
  is the leased, opaque-capability function set. It has no private-table grant.
- The worker Vault token should have only the checked-in evidence-decrypt and
  versioned Drive-token paths. The Edge upload/OAuth service requires a
  separately administered token with its own data-key and PKCE permissions.

## Provision

Apply all Supabase migrations first. In a controlled database maintenance
session, generate a long random password and create the runtime login once:

```bash
psql "$DATABASE_OWNER_URL" \
  --set=worker_password="$NEWSROOM_WORKER_PASSWORD" \
  --file=create-runtime-role.sql
```

The script refuses to rotate an existing login. Credential rotation and role
removal are security-sensitive operator actions and are intentionally not
automated by Compose.

Create `secrets/` with mode `0700` and these newline-terminated files with mode
`0600`, or point the `_SECRET_FILE` settings at owner-readable files from
your host secret manager:

```text
worker-database-url         postgresql://newsroom_worker_runtime:...@.../postgres
supabase-service-role-key   the project service-role credential
vault-token                 a token bound to vault-worker-policy.hcl
google-drive-client-id      the OAuth web client ID used for this deployment
google-drive-client-secret  the matching OAuth client secret
```

For a non-loopback PostgreSQL host, the URL must include exactly
`sslmode=verify-full`; weaker or implicit TLS modes are rejected. `http` service
URLs are accepted only for an in-process loopback development smoke. Production
Supabase and Vault URLs must be root-level `https` origins.

Copy `.env.example` to `.env`, configure only service URLs, source-file paths,
and a stable unique worker identity, then validate and build. The rendered
configuration contains paths and secret names, not their values:

```bash
docker compose config
docker compose build --pull
docker compose up -d
docker compose ps
docker compose logs --no-log-prefix worker
```

Local Compose silently ignores uid/gid remapping for file-backed secrets. The
custodian exists so operators can keep source files at `0600` while the main
worker remains non-root. It validates that its destination really is tmpfs and
refuses unexpected files. For credential rotation, update the source files and
stop the worker, force-recreate `secret-custodian`, wait for it to become
healthy, then force-recreate the worker. Never edit the runtime tmpfs.

Drive execution is enabled only when `connector_browse`, `connector_sync`, and
`connector_watch_renew` are all present, so a partial connector executor cannot
consume work it cannot finish. `GOOGLE_DRIVE_NOTIFICATION_URL` must be the
public HTTPS `google-drive-notifications` Edge endpoint registered with Google;
it must not contain credentials or query parameters. This hardened Compose
bundle provisions all five files;
an evidence-only custom deployment may set `WORKER_JOB_TYPES=evidence_verify`
and omit the Google variables outside this bundle.

An analysis-only deployment may select any subset of
`evidence_compare`, `entity_resolve_candidates`, `case_graph_trace`,
`case_timeline_build`, `contradictions_find`, and `dossier_build`. The process
then accepts only `WORKER_DATABASE_URL`, the ordinary lease/timing settings,
and its stable identity: it does not read Supabase, Vault, Drive, ClamAV,
parser, or plaintext-storage configuration, constructs no corresponding
adapters, and its health check probes only the function-only database
capability. A custom analysis-only secret custodian copies only
`worker_database_url`. The bundled Compose topology intentionally remains the
all-capability deployment; remove unused services and secret mounts in a
separately reviewed override rather than setting dummy credentials.

Healthy means the separate health-check process can connect as the function-
only database role, validate ClamAV's engine/signature response, and confirm
Vault is initialized and unsealed. When Drive execution is enabled, it also
uses Vault's `sys/capabilities-self` endpoint to prove that the worker token has
only the required create/read/update and version-retirement capabilities; it does not
read or write a provider secret. The token must inherit Vault's standard
self-capabilities permission. The health check does not lease a job or decrypt
evidence.

The ClamAV service has a separate readiness contract: it is not healthy until
the running daemon has loaded the same numeric signature generation that
`freshclam` validated on disk. A newer on-disk generation triggers the daemon's
documented reload command; an invalid or inconsistent version fails closed.

## Operator verification

1. Upload a disposable, non-sensitive text artifact through the real AAL2
   newsroom UI.
2. Observe one `job_leased` and one `job_finished` record with no plaintext,
   key material, source URI, or service credential in logs.
3. Verify the job is `completed`, evidence is `available/verified`, all digest,
   malware, and MIME checks passed, and the exact expected text/locators were
   indexed.
4. Verify the investigation audit chain and restore a database/blob backup in
   an isolated environment.
5. Enable a disposable Drive watch, verify one hashed channel row per selected
   file, send a provider-shaped empty callback, observe one coalesced browse,
   and confirm periodic reconciliation and pre-expiry renewal are scheduled.
6. Disable the watch and verify callbacks are rejected immediately while the
   worker stops provider channels best-effort. No raw callback token may appear
   in database rows, terminal job results, logs, or audit payloads.

Do not point this package at production until OAuth/AAL2 enrollment, Vault
policy, Supabase deployment, encrypted backups, and incident procedures have
been independently reviewed.
