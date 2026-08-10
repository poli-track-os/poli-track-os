-- Bounded private reads needed to resume and independently inspect immutable
-- publication changesets. These functions expose no public table privileges.

CREATE OR REPLACE FUNCTION public.newsroom_changeset_list(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_limit integer DEFAULT 50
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
  v_editor_id := public.newsroom_require_editor(
    p_subject, p_oauth_client_id, 'investigations:read'
  );
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );
  IF p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid changeset list limit' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
    'items', coalesce(jsonb_agg(row_data.item ORDER BY row_data.created_at DESC, row_data.id), '[]'::jsonb),
    'limit', p_limit
  )
  INTO v_result
  FROM (
    SELECT c.id, c.created_at, jsonb_build_object(
      'changeset_id', c.id,
      'title', c.title,
      'rationale', c.rationale,
      'status', c.status,
      'content_sha256', c.content_sha256,
      'preview_sha256', c.preview_sha256,
      'preview_canonical_version', c.preview_canonical_version,
      'preview_policy_revision', c.preview_policy_revision,
      'preview_reasons', c.preview_reasons,
      'requires_review', c.requires_review,
      'created_by_name', creator.public_name,
      'publisher_name', c.publisher_name_snapshot,
      'published_at', c.published_at,
      'created_at', c.created_at,
      'updated_at', c.updated_at,
      'item_count', (
        SELECT count(*) FROM public.publication_change_items ci WHERE ci.changeset_id = c.id
      ),
      'current_preview_review_count', (
        SELECT count(*) FROM public.publication_reviews r
        WHERE r.changeset_id = c.id AND r.preview_sha256 = c.preview_sha256
      )
    ) AS item
    FROM public.publication_changesets c
    JOIN public.editor_profiles creator ON creator.id = c.created_by_editor_id
    WHERE c.investigation_id = p_investigation_id
    ORDER BY c.created_at DESC, c.id
    LIMIT p_limit
  ) AS row_data;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_changeset_get(
  p_subject text,
  p_oauth_client_id text,
  p_changeset_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_editor_id uuid;
  v_changeset public.publication_changesets%ROWTYPE;
  v_creator_name text;
  v_result jsonb;
BEGIN
  v_editor_id := public.newsroom_require_editor(
    p_subject, p_oauth_client_id, 'investigations:read'
  );
  SELECT *
  INTO v_changeset
  FROM public.publication_changesets c
  WHERE c.id = p_changeset_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'changeset not found' USING ERRCODE = '22023';
  END IF;
  SELECT public_name
  INTO v_creator_name
  FROM public.editor_profiles
  WHERE id = v_changeset.created_by_editor_id;
  PERFORM public.newsroom_require_membership(
    v_changeset.investigation_id, v_editor_id,
    ARRAY['owner', 'editor', 'reviewer', 'viewer']
  );

  SELECT jsonb_build_object(
    'changeset_id', v_changeset.id,
    'investigation_id', v_changeset.investigation_id,
    'title', v_changeset.title,
    'rationale', v_changeset.rationale,
    'status', v_changeset.status,
    'content_sha256', v_changeset.content_sha256,
    'preview_sha256', v_changeset.preview_sha256,
    'preview_canonical_version', v_changeset.preview_canonical_version,
    'preview_policy_revision', v_changeset.preview_policy_revision,
    'preview_reasons', v_changeset.preview_reasons,
    'requires_review', v_changeset.requires_review,
    'can_review', v_changeset.status = 'awaiting_review'
      AND v_changeset.created_by_editor_id <> v_editor_id
      AND NOT EXISTS (
        SELECT 1 FROM public.publication_reviews current_review
        WHERE current_review.changeset_id = v_changeset.id
          AND current_review.reviewer_editor_id = v_editor_id
          AND current_review.preview_sha256 = v_changeset.preview_sha256
      ),
    'review_ineligible_reason', CASE
      WHEN v_changeset.status <> 'awaiting_review' THEN 'not_awaiting_review'
      WHEN v_changeset.created_by_editor_id = v_editor_id THEN 'self_review'
      WHEN EXISTS (
        SELECT 1 FROM public.publication_reviews current_review
        WHERE current_review.changeset_id = v_changeset.id
          AND current_review.reviewer_editor_id = v_editor_id
          AND current_review.preview_sha256 = v_changeset.preview_sha256
      ) THEN 'already_reviewed'
      ELSE NULL
    END,
    'created_by_name', v_creator_name,
    'publisher_name', v_changeset.publisher_name_snapshot,
    'published_at', v_changeset.published_at,
    'created_at', v_changeset.created_at,
    'updated_at', v_changeset.updated_at,
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'change_item_id', ci.id,
        'ordinal', ci.ordinal,
        'operation', ci.operation,
        'subject_entity_id', ci.subject_entity_id,
        'predicate', ci.predicate,
        'object_entity_id', ci.object_entity_id,
        'object_value', ci.object_value,
        'assertion_kind', ci.assertion_kind,
        'valid_from', ci.valid_from,
        'valid_to', ci.valid_to,
        'evidence_version_id', ci.evidence_version_id,
        'evidence_label', evidence.label,
        'evidence_sensitivity', evidence.sensitivity,
        'evidence_redistribution', evidence.redistribution_policy,
        'evidence_source_type', version.source_type,
        'evidence_source_uri', version.source_uri,
        'evidence_source_record_id', version.source_record_id,
        'evidence_verification_state', version.verification_state,
        'evidence_locator', ci.evidence_locator,
        'public_rendering', ci.public_rendering,
        'supersedes_assertion_id', ci.supersedes_assertion_id,
        'item_sha256', ci.item_sha256
      ) ORDER BY ci.ordinal)
      FROM public.publication_change_items ci
      JOIN public.investigation_evidence_versions version ON version.id = ci.evidence_version_id
      JOIN public.investigation_evidence evidence ON evidence.id = version.evidence_id
      WHERE ci.changeset_id = v_changeset.id
    ), '[]'::jsonb),
    'reviews', coalesce((
      SELECT jsonb_agg(review_row.item ORDER BY review_row.created_at, review_row.id)
      FROM (
        SELECT r.id, r.created_at, jsonb_build_object(
          'review_id', r.id,
          'reviewer_name', reviewer.public_name,
          'decision', r.decision,
          'notes', r.notes,
          'preview_sha256', r.preview_sha256,
          'policy_version', r.policy_version,
          'created_at', r.created_at
        ) AS item
        FROM public.publication_reviews r
        JOIN public.editor_profiles reviewer ON reviewer.id = r.reviewer_editor_id
        WHERE r.changeset_id = v_changeset.id
          AND r.preview_sha256 = v_changeset.preview_sha256
        ORDER BY r.created_at, r.id
        LIMIT 100
      ) AS review_row
    ), '[]'::jsonb),
    'current_preview_review_count', (
      SELECT count(*) FROM public.publication_reviews r
      WHERE r.changeset_id = v_changeset.id
        AND r.preview_sha256 = v_changeset.preview_sha256
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.newsroom_review_queue_get(
  p_subject text,
  p_oauth_client_id text,
  p_investigation_id uuid,
  p_limit integer DEFAULT 50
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
  v_editor_id := public.newsroom_require_editor(p_subject, p_oauth_client_id, 'review:read');
  PERFORM public.newsroom_require_membership(
    p_investigation_id, v_editor_id, ARRAY['owner', 'reviewer']
  );
  IF p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid review queue limit' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
    'items', coalesce(jsonb_agg(row_data.item ORDER BY row_data.created_at, row_data.id), '[]'::jsonb),
    'limit', p_limit
  )
  INTO v_result
  FROM (
    SELECT c.id, c.created_at, jsonb_build_object(
      'changeset_id', c.id,
      'title', c.title,
      'rationale', c.rationale,
      'status', c.status,
      'content_sha256', c.content_sha256,
      'requires_review', c.requires_review,
      'preview_sha256', c.preview_sha256,
      'preview_canonical_version', c.preview_canonical_version,
      'preview_reasons', c.preview_reasons,
      'created_by_name', creator.public_name,
      'created_at', c.created_at,
      'item_count', (
        SELECT count(*) FROM public.publication_change_items ci WHERE ci.changeset_id = c.id
      ),
      'current_preview_review_count', (
        SELECT count(*) FROM public.publication_reviews r
        WHERE r.changeset_id = c.id AND r.preview_sha256 = c.preview_sha256
      ),
      'can_review', c.created_by_editor_id <> v_editor_id AND NOT EXISTS (
        SELECT 1 FROM public.publication_reviews own_review
        WHERE own_review.changeset_id = c.id
          AND own_review.reviewer_editor_id = v_editor_id
          AND own_review.preview_sha256 = c.preview_sha256
      ),
      'review_ineligible_reason', CASE
        WHEN c.created_by_editor_id = v_editor_id THEN 'self_review'
        WHEN EXISTS (
          SELECT 1 FROM public.publication_reviews own_review
          WHERE own_review.changeset_id = c.id
            AND own_review.reviewer_editor_id = v_editor_id
            AND own_review.preview_sha256 = c.preview_sha256
        ) THEN 'already_reviewed'
        ELSE NULL
      END
    ) AS item
    FROM public.publication_changesets c
    JOIN public.editor_profiles creator ON creator.id = c.created_by_editor_id
    WHERE c.investigation_id = p_investigation_id
      AND c.status = 'awaiting_review'
    ORDER BY c.created_at, c.id
    LIMIT p_limit
  ) AS row_data;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.newsroom_changeset_list(text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_changeset_get(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsroom_review_queue_get(text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsroom_changeset_list(text, text, uuid, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_changeset_get(text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.newsroom_review_queue_get(text, text, uuid, integer)
  TO service_role;

COMMENT ON FUNCTION public.newsroom_changeset_list(text, text, uuid, integer) IS
  'Lists bounded private publication summaries for an authorized investigation member.';
COMMENT ON FUNCTION public.newsroom_changeset_get(text, text, uuid) IS
  'Returns one private changeset with exact item, evidence, and current-preview review metadata for inspection.';
