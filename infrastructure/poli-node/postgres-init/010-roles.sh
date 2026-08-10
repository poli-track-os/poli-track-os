#!/bin/sh
set -eu

psql --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=importer_password="$NODE_IMPORTER_PASSWORD" \
  --set=api_password="$NODE_API_PASSWORD" \
  --set=authenticator_password="$NODE_AUTHENTICATOR_PASSWORD" <<'SQL'
CREATE ROLE node_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE node_authenticator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'authenticator_password';
CREATE ROLE node_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD :'api_password';
CREATE ROLE node_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'importer_password';
GRANT node_reader TO node_authenticator, node_api;
GRANT CONNECT ON DATABASE postgres TO node_authenticator, node_api, node_importer;
GRANT CREATE ON DATABASE postgres TO node_importer;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
