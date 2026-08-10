CREATE SCHEMA IF NOT EXISTS node_control;
CREATE TABLE IF NOT EXISTS node_control.active_release (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  release_sequence bigint NOT NULL,
  release_content_cid text NOT NULL,
  schema_version text NOT NULL,
  manifest jsonb NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT now()
);

CREATE SCHEMA IF NOT EXISTS published;

ALTER SCHEMA node_control OWNER TO node_importer;
ALTER SCHEMA published OWNER TO node_importer;
ALTER TABLE node_control.active_release OWNER TO node_importer;

GRANT USAGE ON SCHEMA node_control, published TO node_reader;
GRANT SELECT ON node_control.active_release TO node_reader;
