-- Supabase grants service_role broad table privileges by default and that role
-- bypasses RLS.  Newsroom adapters use SECURITY DEFINER domain functions, so
-- retaining direct privileges would silently defeat the intended boundary.

REVOKE ALL ON TABLE public.connector_accounts FROM service_role;
REVOKE ALL ON TABLE public.connector_sync_mappings FROM service_role;
REVOKE ALL ON TABLE public.device_pairing_challenges FROM service_role;
REVOKE ALL ON TABLE public.diagram_evidence_links FROM service_role;
REVOKE ALL ON TABLE public.e2ee_reencryption_receipts FROM service_role;
REVOKE ALL ON TABLE public.editor_devices FROM service_role;
REVOKE ALL ON TABLE public.editor_profiles FROM service_role;
REVOKE ALL ON TABLE public.evidence_annotations FROM service_role;
REVOKE ALL ON TABLE public.evidence_key_allocations FROM service_role;
REVOKE ALL ON TABLE public.evidence_recipient_envelopes FROM service_role;
REVOKE ALL ON TABLE public.evidence_uploads FROM service_role;
REVOKE ALL ON TABLE public.evidence_verification_results FROM service_role;
REVOKE ALL ON TABLE public.investigation_diagram_versions FROM service_role;
REVOKE ALL ON TABLE public.investigation_diagrams FROM service_role;
REVOKE ALL ON TABLE public.investigation_evidence FROM service_role;
REVOKE ALL ON TABLE public.investigation_evidence_versions FROM service_role;
REVOKE ALL ON TABLE public.investigation_memberships FROM service_role;
REVOKE ALL ON TABLE public.investigation_note_versions FROM service_role;
REVOKE ALL ON TABLE public.investigation_notes FROM service_role;
REVOKE ALL ON TABLE public.investigation_text_chunks FROM service_role;
REVOKE ALL ON TABLE public.investigations FROM service_role;
REVOKE ALL ON TABLE public.newsroom_audit_events FROM service_role;
REVOKE ALL ON TABLE public.newsroom_idempotency_records FROM service_role;
REVOKE ALL ON TABLE public.newsroom_jobs FROM service_role;
REVOKE ALL ON TABLE public.newsroom_outbox_events FROM service_role;
REVOKE ALL ON TABLE public.public_assertion_projections FROM service_role;
REVOKE ALL ON TABLE public.publication_canonical_state FROM service_role;
REVOKE ALL ON TABLE public.publication_change_items FROM service_role;
REVOKE ALL ON TABLE public.publication_changesets FROM service_role;
REVOKE ALL ON TABLE public.publication_disputes FROM service_role;
REVOKE ALL ON TABLE public.publication_predicate_policies FROM service_role;
REVOKE ALL ON TABLE public.publication_reviews FROM service_role;
REVOKE ALL ON TABLE public.publication_source_hosts FROM service_role;
REVOKE ALL ON TABLE public.published_assertion_versions FROM service_role;
REVOKE ALL ON TABLE public.sync_plan_items FROM service_role;
REVOKE ALL ON TABLE public.sync_plans FROM service_role;
