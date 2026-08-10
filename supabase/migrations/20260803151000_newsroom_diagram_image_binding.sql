-- Bind every persisted image element to the deterministic file identifier for
-- its immutable evidence version. Scene files remain empty; bytes are hydrated
-- only after the evidence authorization and integrity checks run.

CREATE OR REPLACE FUNCTION public.newsroom_diagram_scene_image_bindings_valid(
  p_scene jsonb
) RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, extensions
AS $$
DECLARE
  v_element jsonb;
  v_match text[];
  v_expected_file_id text;
BEGIN
  IF jsonb_typeof(p_scene->'elements') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  FOR v_element IN SELECT value FROM jsonb_array_elements(p_scene->'elements')
  LOOP
    IF v_element->>'type' IS DISTINCT FROM 'image' THEN
      CONTINUE;
    END IF;
    v_match := regexp_match(
      coalesce(v_element->>'link', ''),
      '^poli-track://evidence/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:\?locator=[A-Za-z0-9._~-]+)?$',
      'i'
    );
    IF v_match IS NULL THEN
      RETURN false;
    END IF;
    v_expected_file_id := substr(encode(extensions.digest(
      convert_to('poli-track-evidence-image-v1', 'UTF8') || decode('00', 'hex') ||
      convert_to(lower(v_match[1]), 'UTF8'),
      'sha256'
    ), 'hex'), 1, 40);
    IF v_element->>'fileId' IS DISTINCT FROM v_expected_file_id THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_diagram_scene_image_bindings_valid(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.investigation_diagram_versions
  ADD CONSTRAINT investigation_diagram_versions_image_binding
  CHECK (
    scene_json IS NULL OR
    public.newsroom_diagram_scene_image_bindings_valid(scene_json)
  );

COMMENT ON FUNCTION public.newsroom_diagram_scene_image_bindings_valid(jsonb) IS
  'Rejects immutable image scenes whose file ID is not derived from the exact evidence-version UUID.';
