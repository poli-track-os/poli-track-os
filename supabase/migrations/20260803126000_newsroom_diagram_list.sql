-- Bounded diagram discovery for the authenticated newsroom canvas.

CREATE OR REPLACE FUNCTION public.newsroom_diagram_list(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_limit integer DEFAULT 100
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'diagrams:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid diagram limit' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
    'items', coalesce(jsonb_agg(item ORDER BY item->>'updated_at' DESC, item->>'id'), '[]'::jsonb)
  ) INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'id', d.id,
      'investigation_id', d.investigation_id,
      'title', d.title,
      'current_version', d.current_version,
      'editor_lease_expires_at', d.editor_lease_expires_at,
      'updated_at', d.updated_at,
      'has_conflicts', EXISTS (
        SELECT 1
        FROM public.investigation_diagram_versions v
        WHERE v.diagram_id = d.id AND v.is_conflict_copy = true
      )
    ) AS item
    FROM public.investigation_diagrams d
    WHERE d.investigation_id = p_investigation_id
    ORDER BY d.updated_at DESC, d.id
    LIMIT p_limit
  ) rows;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_diagram_list(text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_diagram_list(text, text, uuid, integer)
  TO service_role;

COMMENT ON FUNCTION public.newsroom_diagram_list(text, text, uuid, integer) IS
  'Lists bounded diagram metadata after editor grant and investigation membership checks.';
