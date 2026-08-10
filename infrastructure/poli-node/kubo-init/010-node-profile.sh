#!/bin/sh
set -eu

mode="${POLI_NODE_MODE:-local-archive}"
case "$mode" in
  public-mirror)
    ipfs config profile apply announce-on >/dev/null
    ;;
  onion-mirror|local-archive)
    ipfs config profile apply announce-off >/dev/null
    ipfs config --json Addresses.Swarm '[]'
    ipfs config --json Bootstrap '[]'
    ipfs config --json Discovery.MDNS.Enabled false
    ipfs config Routing.Type none
    ipfs config --json AutoTLS.Enabled false
    ;;
  *)
    echo "unsupported POLI_NODE_MODE: $mode" >&2
    exit 1
    ;;
esac

ipfs config --json Gateway.NoFetch true
ipfs config Datastore.StorageMax "${POLI_NODE_STORAGE_MAX:-50GB}"
