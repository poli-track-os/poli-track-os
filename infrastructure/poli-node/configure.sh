#!/bin/sh
set -eu

mode="${1:-local-archive}"
storage_max="${2:-50GB}"
case "$storage_max" in
  [1-9]*MB|[1-9]*GB|[1-9]*TB) ;;
  *) echo "storage maximum must look like 500MB, 50GB, or 2TB" >&2; exit 2 ;;
esac
storage_number="${storage_max%??}"
case "$storage_number" in
  *[!0-9]*) echo "storage maximum must use an integer amount" >&2; exit 2 ;;
esac
case "$mode" in
  # Caddy terminates plaintext HTTP in this package. Keep it on loopback in
  # every mode; a public query endpoint must sit behind an operator-managed
  # HTTPS reverse proxy. Public IPFS reachability is configured independently.
  public-mirror) http_bind="127.0.0.1"; swarm_bind="0.0.0.0"; compose_profiles="" ;;
  onion-mirror) http_bind="127.0.0.1"; swarm_bind="127.0.0.1"; compose_profiles="onion,tor" ;;
  local-archive) http_bind="127.0.0.1"; swarm_bind="127.0.0.1"; compose_profiles="" ;;
  *) echo "usage: ./configure.sh [public-mirror|onion-mirror|local-archive]" >&2; exit 2 ;;
esac

if [ ! -s trust/root.json ]; then
  echo "Install the threshold-signed TUF root at trust/root.json before configuration." >&2
  exit 1
fi

if [ -e .env ]; then
  echo "Refusing to overwrite existing .env" >&2
  exit 1
fi

random_secret() { openssl rand -hex 32; }
umask 077
sed \
  -e "s/^POLI_NODE_MODE=.*/POLI_NODE_MODE=$mode/" \
  -e "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=$compose_profiles/" \
  -e "s/^POLI_NODE_HTTP_BIND=.*/POLI_NODE_HTTP_BIND=$http_bind/" \
  -e "s/^POLI_NODE_SWARM_BIND=.*/POLI_NODE_SWARM_BIND=$swarm_bind/" \
  -e "s/^POLI_NODE_STORAGE_MAX=.*/POLI_NODE_STORAGE_MAX=$storage_max/" \
  -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(random_secret)/" \
  -e "s/^NODE_IMPORTER_PASSWORD=.*/NODE_IMPORTER_PASSWORD=$(random_secret)/" \
  -e "s/^NODE_API_PASSWORD=.*/NODE_API_PASSWORD=$(random_secret)/" \
  -e "s/^NODE_AUTHENTICATOR_PASSWORD=.*/NODE_AUTHENTICATOR_PASSWORD=$(random_secret)/" \
  -e "s/^PGRST_JWT_SECRET=.*/PGRST_JWT_SECRET=$(random_secret)/" \
  .env.example > .env

echo "Created mode=$mode storage_max=$storage_max configuration in .env. Set the real TUF URLs, then run: docker compose config"
