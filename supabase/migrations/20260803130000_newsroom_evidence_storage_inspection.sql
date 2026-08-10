-- Narrow service-only metadata capability used before an evidence upload commit.
--
-- The Edge adapter must verify the corresponding private Storage object, but
-- forced RLS deliberately prevents service_role from reading evidence_uploads
-- directly.  Return only non-secret allocation metadata; commit authorization
-- and token verification remain in newsroom_evidence_upload_commit.

CREATE OR REPLACE FUNCTION public.newsroom_evidence_upload_inspection(
  p_upload_id uuid
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'blob_path', upload.blob_path,
    'expected_size_bytes', upload.expected_size_bytes,
    'expires_at', upload.expires_at,
    'status', CASE
      WHEN upload.committed_at IS NULL THEN 'uploading'
      ELSE 'committed'
    END
  )
  FROM public.evidence_uploads AS upload
  WHERE upload.id = p_upload_id;
$$;

REVOKE ALL ON FUNCTION public.newsroom_evidence_upload_inspection(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_evidence_upload_inspection(uuid)
  TO service_role;

COMMENT ON FUNCTION public.newsroom_evidence_upload_inspection(uuid) IS
  'Returns non-secret upload metadata to the service adapter for exact private Storage verification; does not authorize commit.';
