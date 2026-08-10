-- A pulled original and its separately managed push destination are distinct
-- synchronization roles. Permit one of each for a local object while still
-- preventing duplicate source mappings or duplicate managed destinations.

ALTER TABLE public.connector_sync_mappings
  DROP CONSTRAINT connector_sync_mappings_connector_account_id_local_object_t_key;

ALTER TABLE public.connector_sync_mappings
  ADD CONSTRAINT connector_sync_mappings_local_object_role_key UNIQUE (
    connector_account_id, local_object_type, local_object_id, managed_destination
  );

COMMENT ON CONSTRAINT connector_sync_mappings_local_object_role_key
  ON public.connector_sync_mappings IS
  'One imported-original mapping and one managed-destination mapping per connector-local object.';
