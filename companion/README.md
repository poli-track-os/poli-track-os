# Poli-Track local newsroom companion

This Node 22 package contains the local-only side of connector and E2EE
investigations. It is not a server worker and must never send an age identity
or plaintext local index to Supabase.

The package is pinned to the tested Node 22 line because `node:sqlite` remains
experimental there; moving to another Node major requires a dedicated
compatibility review and round-trip test.

Implemented execution path:

- one-use browser pairing with an Ed25519 request key and an independently
  confirmed fingerprint;
- signed, nonce-bound, five-minute companion requests over HTTPS (or exact
  loopback HTTP for local development);
- device-bound leasing, start, heartbeat, completion, failure, and revocation
  through the canonical newsroom queue;
- confined, no-follow Obsidian browse, exact Markdown pull, and managed
  Markdown push with tombstones, revision conflicts, no-clobber creates, and
  idempotent exact-write retries;
- deterministic pull planning with tombstones rather than source deletion;
- selected-collection Zotero Local API v3 browse and Markdown pull, including
  citations, child notes, attachment metadata, and bounded indexed full text;
- Zotero managed-note push with deterministic object keys, provider-version
  conflicts, and a fresh Zotero-native write authorization ceremony;
- streaming age encryption to every authorized device plus a distinct offline
  recovery recipient, using the official-author TypeScript implementation;
- streaming age decryption to a private, atomic, no-clobber output;
- one private SQLite FTS5 file per E2EE investigation.

The Ed25519 private key and age identity are stored as one item in the logged-in
Linux user's Secret Service collection (GNOME Keyring or another compatible
provider). `secret-tool` from `libsecret-tools` is a required runtime command.
Secrets travel to and from that command only through bounded process pipes;
they are never command arguments or logs. There is no plaintext-file fallback.
An unavailable or locked keyring fails closed and may trigger the desktop's
normal unlock prompt.

Secret Service protects private material at rest and while the desktop keyring
is locked. It does not protect against a malicious process already running as
the same logged-in user while that collection is unlocked. Treat the companion
desktop as a dedicated, patched journalist workstation and lock it whenever it
is unattended.

`device.json` is schema version 2 and contains only the public key, recipient,
fingerprint, opaque keyring item ID, server device ID, local root mappings, and
the Zotero server partition/schema identifiers needed to reject database swaps.
It remains `0600` inside a required `0700` directory because local root paths
are sensitive metadata. Keep the directory outside synchronized folders and
use full-disk encryption. Never paste `device.json` into the browser; the
browser accepts only the smaller public bundle printed by `init` or
`show-bundle`.

The SQLite index is local plaintext by design and is never synced. Removing a
recipient only protects future ciphertext; it cannot revoke files or identities
that a former member already downloaded.

## Pair and run an Obsidian root

Use absolute private paths. These commands emit bounded one-line JSON; no
private key or local path is sent to the newsroom.

Install and compile the companion under the declared runtime before invoking
it. `start` executes the compiled JavaScript and does not depend on a
repository-level TypeScript loader:

```bash
npm --prefix companion ci
npm --prefix companion run build
```

Before initialization, verify a Secret Service is available in the current
desktop session and install the distribution package that provides
`secret-tool`:

```bash
command -v secret-tool
busctl --user --list | grep org.freedesktop.secrets
```

```bash
npm --prefix companion start -- init --state-dir /absolute/private/poli-companion
npm --prefix companion start -- show-bundle --state-dir /absolute/private/poli-companion
npm --prefix companion start -- doctor --state-dir /absolute/private/poli-companion
```

Legacy schema-v1 owner-canary state can be moved into Secret Service without
printing its private fields:

```bash
npm --prefix companion start -- migrate-legacy-state \
  --state-dir /absolute/private/poli-companion
```

Migration atomically replaces the live JSON file, but it cannot erase copies
already retained by SSD wear levelling, snapshots, backups, or sync software.
For sensitive deployments, revoke the old device and create a fresh identity
after removing those copies according to the operator's retention policy.

Paste the public bundle into **Newsroom → Connectors**, confirm the fingerprint,
and issue a one-use pairing code. Pipe the exact JSON returned by the browser to:

```bash
npm --prefix companion start -- pair \
  --state-dir /absolute/private/poli-companion \
  --endpoint https://YOUR-SUPABASE/functions/v1/companion
```

Register one selected Obsidian vault, then paste the emitted `root_added` JSON
into the connector authorization form:

```bash
npm --prefix companion start -- add-root \
  --state-dir /absolute/private/poli-companion \
  --path /absolute/path/to/selected-vault
```

For Zotero 10 or newer, first enable **Settings → Advanced → Allow other
applications on this computer to communicate with Zotero**. Never forward or
proxy port `23119`; reads are intentionally unauthenticated and confined to
loopback. Register the running local database, list its collections, then paste
both public JSON lines into the Zotero connector form:

```bash
npm --prefix companion start -- add-zotero \
  --state-dir /absolute/private/poli-companion

npm --prefix companion start -- list-zotero-collections \
  --state-dir /absolute/private/poli-companion \
  --service-id THE_32_CHARACTER_ID_FROM_ADD_ZOTERO
```

Select no more than 32 collections in the browser. Pulls are confined to those
collection IDs and preserve Zotero's local server ID and object version in each
revision. Attachment bytes are never followed through Zotero's `file://`
redirect; binary evidence must use the newsroom evidence-upload pipeline.

Push creates or updates only deterministic Poli-Track note IDs inside the
app-created `Poli-Track` collection. Every write asks Zotero for a local API
key through its own confirmation dialog. The key is held only for that request,
is never persisted, logged, placed in a URL, or sent to the newsroom. A changed
Zotero database, schema, managed marker, item version, or local note version
stops the write as a conflict.

Process one job for diagnosis, or run the polling loop:

```bash
npm --prefix companion start -- run \
  --state-dir /absolute/private/poli-companion \
  --endpoint https://YOUR-SUPABASE/functions/v1/companion \
  --once

npm --prefix companion start -- run \
  --state-dir /absolute/private/poli-companion \
  --endpoint https://YOUR-SUPABASE/functions/v1/companion
```

After revoking the device in the newsroom, explicitly remove its local private
material by confirming the displayed fingerprint. This keeps the public state
file as a non-secret audit/recovery aid and prevents accidental retirement of a
different device:

```bash
npm --prefix companion start -- retire-local-secret \
  --state-dir /absolute/private/poli-companion \
  --confirm-fingerprint THE_64_HEX_FINGERPRINT
```

Run only one companion process for a state directory. Managed note writes use
an exclusive per-target lock and final revision recheck; Obsidian and other
external editors do not honor that lock, so an external edit in the final
filesystem replacement interval remains an acknowledged local-filesystem risk.
The write is verified after replacement and server completion remains
revision-bound.

State mutations deliberately fail with `DEVICE_STATE_BUSY` if the prior process
crashed while holding `.device-state.poli-track-lock`. Do not remove that lock
until you have confirmed no companion, migration, or retirement process is
using the same state directory. Automatic stale-lock deletion would allow two
writers after a paused or overloaded process resumes.

Run the real cryptographic round-trip and filesystem/search tests under the
declared runtime:

```bash
npx --yes -p node@22.22.2 -c 'npm --prefix companion ci && npm --prefix companion test'
```

The age format and recipient behavior follow the upstream
[`age`](https://github.com/FiloSottile/age) project.
