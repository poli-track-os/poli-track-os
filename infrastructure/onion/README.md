# Onion-only MCP gateway

This deployment publishes an MCP upstream as a Tor v3 onion service without
opening a host port. It is an opt-in privacy layer for the remote MCP endpoint;
it does not grant write scopes or turn an unrelated API key into an edit key.

## Security boundary

The gateway provides these concrete protections:

- Clients learn an onion address rather than the gateway host's IP address.
- Docker publishes no host ports. Tor reaches Caddy through a shared Unix socket
  whose group permissions exclude unrelated containers and host users.
- Caddy runs as an unprivileged user with a read-only root filesystem, no Linux
  capabilities, a process limit, and a memory limit.
- Request bodies are limited to 1 MiB. Requests with an `Origin` header are
  rejected, and only `POST`/`OPTIONS /mcp` are proxied.
- Common client-IP forwarding headers are removed before the upstream request.
- Caddy access logging is not enabled. Tor uses `SafeLogging 1`.
- The onion identity key lives in a named volume instead of the repository.

This does **not** provide complete anonymity. In the default configuration,
Caddy connects directly to Supabase, so Supabase can observe the gateway's
egress IP. Git hosting, Supabase accounts, payment records, administrator login
records, commit metadata, source-document metadata, timing patterns, and an
already-public identity remain separate disclosure channels. Do not advertise
this gateway as hiding the operator from the upstream provider or a capable
global adversary.

For stronger separation, run the gateway on a host that is not attributable to
the operator and administer it only through a separately designed anonymous
workflow. Routing Caddy's egress through Tor is deliberately not improvised
here: a partial proxy setup can leak DNS or silently fall back to a direct
connection.

## Prerequisites

- Docker Engine with Compose v2.
- A deployed MCP HTTP upstream. The repository contains a Supabase `mcp` edge
  function, but deployment is independent of this Compose stack.
- A Tor-capable MCP client. Ordinary HTTP clients cannot resolve `.onion` names.

## Start and verify

From this directory:

```bash
docker compose config
docker compose build --pull
docker compose up --detach
docker compose ps
docker compose logs tor
docker compose exec tor cat /var/lib/tor/onion-service/hostname
```

Wait until the Tor log says `Bootstrapped 100% (done)` and the gateway, Tor,
and independent onion-probe services are healthy. The probe uses a separate
Tor process and does not publish a SOCKS port. The last command prints the
public onion hostname. The MCP URL is:

```text
http://<generated-hostname>.onion/mcp
```

There is no TCP listener for Caddy at all: Tor reaches it through a permissioned
Unix socket. Confirm that Docker did not publish a host port:

```bash
docker compose ps
docker inspect "$(docker compose ps --quiet gateway)" \
  --format '{{json .HostConfig.PortBindings}}'
```

The second command must print `{}`. `docker compose ps` may still show ports
declared as image metadata; those are not listeners or host-published ports.

To test from a machine running a Tor SOCKS listener on port 9050:

```bash
curl --socks5-hostname 127.0.0.1:9050 \
  --max-time 60 \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  'http://<generated-hostname>.onion/mcp'
```

Use `--socks5-hostname`, not `--socks5`, so hostname resolution also happens
through Tor. Establishing the first Tor circuit can take several seconds; the
explicit timeout prevents a broken route from hanging indefinitely.

## Point at another upstream

Override all three values together; mismatching the TLS host and upstream host
will correctly fail certificate validation.

```bash
POLI_TRACK_MCP_UPSTREAM_ORIGIN='https://mcp.example.org' \
POLI_TRACK_MCP_UPSTREAM_HOST='mcp.example.org' \
POLI_TRACK_MCP_UPSTREAM_PATH='/mcp' \
docker compose up --detach
```

The gateway never disables upstream TLS verification.

## Key handling and shutdown

`onion-keys` contains the onion service's private identity key. Anyone who gets
that key can impersonate the service. Back it up only into encrypted storage,
never copy it into the repository, and restrict access to the Docker daemon.

Stopping containers preserves the identity:

```bash
docker compose down
```

Do not add `--volumes` unless intentionally destroying the onion identity. That
operation is not recoverable without a backup.
