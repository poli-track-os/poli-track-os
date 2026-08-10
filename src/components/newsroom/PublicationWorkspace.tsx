import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createIdempotencyKey, newsroomAction } from "@/lib/newsroom-api";

type InvestigationRef = {
  id: string;
  membership: { role: "owner" | "editor" | "reviewer" | "viewer" };
};

type ChangeItemInput = {
  operation: "create" | "correct" | "retract";
  subject_entity_id: string;
  predicate: string;
  object_entity_id?: string;
  object_value?: unknown;
  assertion_kind: "observation" | "extraction" | "inference" | "human_assertion";
  valid_from?: string;
  valid_to?: string;
  evidence_version_id: string;
  evidence_locator: Record<string, unknown>;
  public_rendering: string;
  supersedes_assertion_id?: string;
};

type ChangesetSummary = {
  changeset_id: string;
  title: string;
  rationale: string;
  status: "draft" | "previewed" | "awaiting_review" | "published" | "rejected";
  content_sha256: string;
  preview_sha256?: string | null;
  preview_canonical_version?: number | null;
  preview_reasons?: unknown[];
  requires_review?: boolean | null;
  created_by_name: string;
  publisher_name?: string | null;
  published_at?: string | null;
  created_at: string;
  item_count: number;
  current_preview_review_count: number;
  can_review?: boolean;
  review_ineligible_reason?: "self_review" | "already_reviewed" | "not_awaiting_review" | null;
};

type ChangesetDetail = ChangesetSummary & {
  investigation_id: string;
  items: Array<ChangeItemInput & {
    ordinal: number;
    change_item_id: string;
    evidence_label: string;
    evidence_sensitivity: string;
    evidence_redistribution: string;
    evidence_source_type: string;
    evidence_source_uri?: string | null;
    evidence_source_record_id?: string | null;
    evidence_verification_state: string;
    item_sha256: string;
  }>;
  reviews: Array<{
    review_id: string;
    reviewer_name: string;
    decision: "approve" | "reject" | "changes_requested";
    notes: string;
    preview_sha256: string;
    policy_version: string;
    created_at: string;
  }>;
};

type ItemDraft = {
  operation: ChangeItemInput["operation"];
  subjectEntityId: string;
  predicate: string;
  objectKind: "entity" | "value";
  objectEntityId: string;
  objectValue: string;
  assertionKind: ChangeItemInput["assertion_kind"];
  validFrom: string;
  validTo: string;
  evidenceVersionId: string;
  evidenceLocator: string;
  publicRendering: string;
  supersedesAssertionId: string;
};

const blankItem: ItemDraft = {
  operation: "create",
  subjectEntityId: "",
  predicate: "held_office",
  objectKind: "entity",
  objectEntityId: "",
  objectValue: "",
  assertionKind: "observation",
  validFrom: "",
  validTo: "",
  evidenceVersionId: "",
  evidenceLocator: "{}",
  publicRendering: "",
  supersedesAssertionId: "",
};

const knownPredicates = [
  "held_office", "member_of", "authored_post", "named_in_filing",
  "registered_as_lobbyist", "received_donation", "awarded_contract",
  "company_officer_of", "declared_employment", "beneficial_owner_of",
  "potential_conflict_signal",
];

function parseObject(value: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  if (Object.keys(parsed).length === 0) {
    throw new Error(`${label} must identify an exact field, page, row, or other locator.`);
  }
  return parsed as Record<string, unknown>;
}

function parseValue(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Object value must be valid JSON, such as a quoted string, number, or object.");
  }
}

function optionalIso(value: string): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error("Validity dates must be valid timestamps.");
  return parsed.toISOString();
}

function statusLabel(status: ChangesetSummary["status"]): string {
  return status.replace(/_/g, " ").toUpperCase();
}

function formatDate(value?: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export default function PublicationWorkspace({ investigation }: { investigation: InvestigationRef }) {
  const role = investigation.membership.role;
  const canAuthor = role === "owner" || role === "editor";
  const canReview = role === "owner" || role === "reviewer";
  const [changesets, setChangesets] = useState<ChangesetSummary[]>([]);
  const [reviewQueue, setReviewQueue] = useState<ChangesetSummary[]>([]);
  const [detail, setDetail] = useState<ChangesetDetail | null>(null);
  const [title, setTitle] = useState("");
  const [rationale, setRationale] = useState("");
  const [itemDraft, setItemDraft] = useState<ItemDraft>(blankItem);
  const [draftItems, setDraftItems] = useState<ChangeItemInput[]>([]);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [disputeAssertionId, setDisputeAssertionId] = useState("");
  const [disputeReason, setDisputeReason] = useState("");
  const [disputeEvidenceUri, setDisputeEvidenceUri] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const requests: Array<Promise<{ kind: "changesets" | "reviews"; items: ChangesetSummary[] }>> = [
      newsroomAction<{ items: ChangesetSummary[] }>("changeset_list", {
        investigation_id: investigation.id, limit: 50,
      }).then((result) => ({ kind: "changesets", items: result.items })),
    ];
    if (canReview) {
      requests.push(newsroomAction<{ items: ChangesetSummary[] }>("review_queue_get", {
        investigation_id: investigation.id, limit: 50,
      }).then((result) => ({ kind: "reviews", items: result.items })));
    }
    const results = await Promise.allSettled(requests);
    const failures: string[] = [];
    for (const result of results) {
      if (result.status === "rejected") {
        failures.push(result.reason instanceof Error ? result.reason.message : "Publication data could not be loaded.");
      } else if (result.value.kind === "changesets") {
        setChangesets(result.value.items);
      } else {
        setReviewQueue(result.value.items);
      }
    }
    if (failures.length > 0) setError(failures.join(" "));
  }, [canReview, investigation.id]);

  useEffect(() => { void load(); }, [load]);

  const selectedIsReviewable = useMemo(
    () => Boolean(detail?.can_review && reviewQueue.some((item) => item.changeset_id === detail.changeset_id)),
    [detail, reviewQueue],
  );

  function updateItem<K extends keyof ItemDraft>(key: K, value: ItemDraft[K]) {
    setItemDraft((current) => ({ ...current, [key]: value }));
  }

  function addItem(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      if (draftItems.length >= 100) throw new Error("A changeset cannot contain more than 100 items.");
      const locator = parseObject(itemDraft.evidenceLocator, "Evidence locator");
      const validFrom = optionalIso(itemDraft.validFrom);
      const validTo = optionalIso(itemDraft.validTo);
      if (validFrom && validTo && validTo < validFrom) {
        throw new Error("Validity end cannot be before validity start.");
      }
      if (itemDraft.operation !== "create" && !itemDraft.supersedesAssertionId) {
        throw new Error("Corrections and retractions require the exact active assertion UUID.");
      }
      const item: ChangeItemInput = {
        operation: itemDraft.operation,
        subject_entity_id: itemDraft.subjectEntityId,
        predicate: itemDraft.predicate,
        assertion_kind: itemDraft.assertionKind,
        evidence_version_id: itemDraft.evidenceVersionId,
        evidence_locator: locator,
        public_rendering: itemDraft.publicRendering,
        ...(itemDraft.objectKind === "entity"
          ? { object_entity_id: itemDraft.objectEntityId }
          : { object_value: parseValue(itemDraft.objectValue) }),
        ...(validFrom ? { valid_from: validFrom } : {}),
        ...(validTo ? { valid_to: validTo } : {}),
        ...(itemDraft.operation === "create"
          ? {}
          : { supersedes_assertion_id: itemDraft.supersedesAssertionId }),
      };
      setDraftItems((current) => [...current, item]);
      setItemDraft(blankItem);
      setMessage("Immutable item added to the local changeset draft.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The change item is invalid.");
    }
  }

  async function createChangeset() {
    setError("");
    setMessage("");
    setBusy("create");
    try {
      const result = await newsroomAction<{ changeset_id: string }>("changeset_create", {
        investigation_id: investigation.id,
        title,
        rationale,
        items: draftItems,
        idempotency_key: createIdempotencyKey("changeset-create"),
      });
      setTitle("");
      setRationale("");
      setDraftItems([]);
      setMessage(`Changeset ${result.changeset_id} created as an immutable draft.`);
      await load();
      await inspect(result.changeset_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Changeset creation failed.");
    } finally {
      setBusy("");
    }
  }

  async function inspect(changesetId: string) {
    setError("");
    setBusy(`inspect:${changesetId}`);
    try {
      setDetail(await newsroomAction<ChangesetDetail>("changeset_get", { changeset_id: changesetId }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Changeset inspection failed.");
    } finally {
      setBusy("");
    }
  }

  async function preview(changesetId: string) {
    setError("");
    setMessage("");
    setBusy(`preview:${changesetId}`);
    try {
      const result = await newsroomAction<{ requires_review: boolean }>("changeset_preview", {
        changeset_id: changesetId,
        idempotency_key: createIdempotencyKey("changeset-preview"),
      });
      setMessage(result.requires_review
        ? "Preview completed. Independent review is required."
        : "Preview completed and all direct-publication gates passed.");
      await load();
      await inspect(changesetId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Changeset preview failed.");
    } finally {
      setBusy("");
    }
  }

  async function publish(changeset: ChangesetSummary) {
    if (!changeset.preview_sha256 || changeset.preview_canonical_version == null) return;
    if (!window.confirm(`Publish the exact preview for “${changeset.title}” to the canonical dataset?`)) return;
    setError("");
    setMessage("");
    setBusy(`publish:${changeset.changeset_id}`);
    try {
      const result = await newsroomAction<{ canonical_version: number; publisher_name: string }>("changeset_publish", {
        changeset_id: changeset.changeset_id,
        preview_sha256: changeset.preview_sha256,
        expected_canonical_version: changeset.preview_canonical_version,
        idempotency_key: createIdempotencyKey("changeset-publish"),
      });
      setMessage(`Canonical version ${result.canonical_version} published as ${result.publisher_name}.`);
      await load();
      await inspect(changeset.changeset_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Publication failed.");
    } finally {
      setBusy("");
    }
  }

  async function recordReview(changesetId: string, decision: "approve" | "reject" | "changes_requested") {
    const notes = reviewNotes[changesetId]?.trim() ?? "";
    if (!selectedIsReviewable || detail?.changeset_id !== changesetId) {
      setError("Inspect this exact changeset before recording a review.");
      return;
    }
    if (notes.length < 10) {
      setError("Review notes must contain at least 10 characters.");
      return;
    }
    if (decision !== "approve" && !window.confirm(`Record ${decision.replace("_", " ")} for this immutable preview?`)) return;
    setError("");
    setMessage("");
    setBusy(`review:${changesetId}`);
    try {
      await newsroomAction("review_record", {
        changeset_id: changesetId,
        decision,
        notes,
        idempotency_key: createIdempotencyKey("changeset-review"),
      });
      setMessage(`Independent review recorded: ${decision.replace("_", " ")}.`);
      setReviewNotes((current) => ({ ...current, [changesetId]: "" }));
      await load();
      await inspect(changesetId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Review recording failed.");
    } finally {
      setBusy("");
    }
  }

  async function createDispute(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    setBusy("dispute");
    try {
      const result = await newsroomAction<{ dispute_id: string }>("dispute_create", {
        assertion_id: disputeAssertionId,
        reason: disputeReason,
        ...(disputeEvidenceUri ? { evidence_uri: disputeEvidenceUri } : {}),
        idempotency_key: createIdempotencyKey("assertion-dispute"),
      });
      setMessage(`Blocking dispute ${result.dispute_id} was recorded.`);
      setDisputeAssertionId("");
      setDisputeReason("");
      setDisputeEvidenceUri("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Dispute creation failed.");
    } finally {
      setBusy("");
    }
  }

  return (
    <main className="container space-y-5 py-8">
      <div>
        <h1 className="text-xl">PUBLICATION</h1>
        <p className="text-xs text-muted-foreground">Immutable changesets, exact previews, separation of duties, corrections, and disputes.</p>
      </div>
      <section className="brutalist-border border-primary bg-primary/5 p-4">
        <h2 className="font-mono text-xs font-bold">CANONICAL PUBLISHER</h2>
        <p className="mt-1 text-xs">Low-risk official-source assertions publish directly only when every predicate gate passes. Sensitive, inferred, disputed, private-person, and retraction changes require a different named reviewer.</p>
      </section>
      {error && <p role="alert" className="brutalist-border border-destructive p-3 text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="brutalist-border border-primary p-3 text-sm">{message}</p>}

      {canAuthor && (
        <section className="brutalist-border space-y-4 bg-card p-4">
          <div><h2 className="font-mono text-sm font-bold">AUTHOR A CHANGESET</h2><p className="text-xs text-muted-foreground">Each submitted item becomes immutable. Corrections and retractions must target the exact active assertion.</p></div>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="CHANGESET TITLE" value={title} onChange={setTitle} minLength={2} maxLength={240} />
            <label className="block text-xs font-mono font-bold md:col-span-2">RATIONALE<textarea aria-label="RATIONALE" className="mt-1 min-h-24 w-full brutalist-border bg-background p-2 font-sans font-normal" minLength={10} maxLength={8000} value={rationale} onChange={(event) => setRationale(event.target.value)} /></label>
          </div>

          <form className="brutalist-border space-y-3 bg-background p-3" onSubmit={addItem}>
            <h3 className="font-mono text-xs font-bold">ADD IMMUTABLE ITEM</h3>
            <div className="grid gap-3 md:grid-cols-2">
              <Select label="OPERATION" value={itemDraft.operation} onChange={(value) => updateItem("operation", value as ItemDraft["operation"])} options={[["create", "Create"], ["correct", "Correct"], ["retract", "Retract"]]} />
              <Field label="SUBJECT ENTITY UUID" value={itemDraft.subjectEntityId} onChange={(value) => updateItem("subjectEntityId", value)} required />
              <label className="block text-xs font-mono font-bold">PREDICATE<input aria-label="PREDICATE" className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" list="publication-predicates" maxLength={80} pattern="[a-z][a-z0-9_]*" required value={itemDraft.predicate} onChange={(event) => updateItem("predicate", event.target.value)} /><datalist id="publication-predicates">{knownPredicates.map((predicate) => <option key={predicate} value={predicate} />)}</datalist></label>
              <Select label="OBJECT KIND" value={itemDraft.objectKind} onChange={(value) => updateItem("objectKind", value as ItemDraft["objectKind"])} options={[["entity", "Entity UUID"], ["value", "Typed JSON value"]]} />
              {itemDraft.objectKind === "entity"
                ? <Field label="OBJECT ENTITY UUID" value={itemDraft.objectEntityId} onChange={(value) => updateItem("objectEntityId", value)} required />
                : <label className="block text-xs font-mono font-bold">OBJECT VALUE JSON<textarea aria-label="OBJECT VALUE JSON" className="mt-1 min-h-20 w-full brutalist-border bg-background p-2 font-mono font-normal" required value={itemDraft.objectValue} onChange={(event) => updateItem("objectValue", event.target.value)} /></label>}
              <Select label="ASSERTION KIND" value={itemDraft.assertionKind} onChange={(value) => updateItem("assertionKind", value as ItemDraft["assertionKind"])} options={[["observation", "Observation"], ["extraction", "Extraction"], ["inference", "Inference"], ["human_assertion", "Human assertion"]]} />
              <Field label="EVIDENCE VERSION UUID" value={itemDraft.evidenceVersionId} onChange={(value) => updateItem("evidenceVersionId", value)} required />
              <label className="block text-xs font-mono font-bold md:col-span-2">EVIDENCE LOCATOR JSON<textarea aria-label="EVIDENCE LOCATOR JSON" className="mt-1 min-h-20 w-full brutalist-border bg-background p-2 font-mono font-normal" maxLength={8192} required value={itemDraft.evidenceLocator} onChange={(event) => updateItem("evidenceLocator", event.target.value)} /></label>
              <label className="block text-xs font-mono font-bold md:col-span-2">PUBLIC RENDERING<textarea aria-label="PUBLIC RENDERING" className="mt-1 min-h-20 w-full brutalist-border bg-background p-2 font-sans font-normal" minLength={10} maxLength={4000} required value={itemDraft.publicRendering} onChange={(event) => updateItem("publicRendering", event.target.value)} /></label>
              <label className="block text-xs font-mono font-bold">VALID FROM<input aria-label="VALID FROM" className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" type="datetime-local" value={itemDraft.validFrom} onChange={(event) => updateItem("validFrom", event.target.value)} /></label>
              <label className="block text-xs font-mono font-bold">VALID TO<input aria-label="VALID TO" className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" type="datetime-local" value={itemDraft.validTo} onChange={(event) => updateItem("validTo", event.target.value)} /></label>
              {itemDraft.operation !== "create" && <Field label="SUPERSEDES ASSERTION UUID" value={itemDraft.supersedesAssertionId} onChange={(value) => updateItem("supersedesAssertionId", value)} required />}
            </div>
            <button className="brutalist-border px-3 py-2 font-mono text-xs font-bold disabled:opacity-50" disabled={draftItems.length >= 100} type="submit">ADD ITEM</button>
          </form>

          <div className="space-y-2">
            <h3 className="font-mono text-xs font-bold">LOCAL DRAFT ITEMS ({draftItems.length}/100)</h3>
            {draftItems.map((item, index) => (
              <div className="brutalist-border flex items-start justify-between gap-3 p-3 text-xs" key={`${item.predicate}:${index}`}>
                <div><strong>{index + 1}. {item.operation.toUpperCase()} {item.predicate}</strong><p>{item.public_rendering}</p><code>{item.evidence_version_id}</code></div>
                <button aria-label={`REMOVE ITEM ${index + 1}`} className="font-mono text-destructive" onClick={() => setDraftItems((current) => current.filter((_, itemIndex) => itemIndex !== index))} type="button">REMOVE</button>
              </div>
            ))}
          </div>
          <button className="brutalist-border bg-primary px-4 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50" disabled={busy === "create" || title.length < 2 || rationale.length < 10 || draftItems.length === 0} onClick={() => void createChangeset()} type="button">CREATE IMMUTABLE CHANGESET</button>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="font-mono text-sm font-bold">CASE CHANGESETS ({changesets.length})</h2>
        {!changesets.length && <p className="brutalist-border p-3 text-sm text-muted-foreground">No publication changesets in this investigation.</p>}
        {changesets.map((changeset) => (
          <article className="brutalist-border space-y-2 bg-card p-4" key={changeset.changeset_id}>
            <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-mono text-sm font-bold">{changeset.title}</h3><p className="text-xs">By {changeset.created_by_name} · {changeset.item_count} item(s) · {formatDate(changeset.created_at)}</p></div><span className="evidence-tag">{statusLabel(changeset.status)}</span></div>
            <p className="text-sm">{changeset.rationale}</p>
            {changeset.requires_review && <p className="text-xs font-semibold text-destructive">Independent review required · current reviews: {changeset.current_preview_review_count}</p>}
            {changeset.publisher_name && <p className="text-xs">Published by {changeset.publisher_name} at {formatDate(changeset.published_at)}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="brutalist-border px-3 py-1.5 font-mono text-xs" disabled={busy === `inspect:${changeset.changeset_id}`} onClick={() => void inspect(changeset.changeset_id)} type="button">INSPECT</button>
              {canAuthor && !["published", "rejected"].includes(changeset.status) && <button className="brutalist-border px-3 py-1.5 font-mono text-xs" disabled={Boolean(busy)} onClick={() => void preview(changeset.changeset_id)} type="button">PREVIEW</button>}
              {canAuthor && changeset.preview_sha256 && changeset.preview_canonical_version != null && ["previewed", "awaiting_review"].includes(changeset.status) && <button className="brutalist-border bg-primary px-3 py-1.5 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={Boolean(busy) || detail?.changeset_id !== changeset.changeset_id || detail.preview_sha256 !== changeset.preview_sha256} onClick={() => void publish(changeset)} title="Inspect the exact current preview before publishing." type="button">PUBLISH EXACT PREVIEW</button>}
            </div>
          </article>
        ))}
      </section>

      {detail && <ChangesetInspection detail={detail} />}

      {canReview && (
        <section className="space-y-3">
          <h2 className="font-mono text-sm font-bold">INDEPENDENT REVIEW QUEUE ({reviewQueue.length})</h2>
          {!reviewQueue.length && <p className="brutalist-border p-3 text-sm text-muted-foreground">No changesets currently await your review.</p>}
          {reviewQueue.map((changeset) => {
            const inspected = detail?.changeset_id === changeset.changeset_id;
            const notes = reviewNotes[changeset.changeset_id] ?? "";
            return (
              <article className="brutalist-border space-y-3 bg-card p-4" key={changeset.changeset_id}>
                <div><h3 className="font-mono text-sm font-bold">{changeset.title}</h3><p className="text-xs">Proposed by {changeset.created_by_name}</p></div>
                <p className="text-sm">{changeset.rationale}</p>
                <button className="brutalist-border px-3 py-1.5 font-mono text-xs" onClick={() => void inspect(changeset.changeset_id)} type="button">{inspected ? "RE-INSPECT EXACT PREVIEW" : "INSPECT BEFORE REVIEW"}</button>
                {!changeset.can_review && <p className="text-xs font-semibold text-muted-foreground">{changeset.review_ineligible_reason === "already_reviewed" ? "You already recorded a decision for this exact preview hash." : "You may inspect this changeset, but its author cannot review their own preview."}</p>}
                <label className="block text-xs font-mono font-bold">REVIEW NOTES<textarea aria-label={`REVIEW NOTES ${changeset.title}`} className="mt-1 min-h-24 w-full brutalist-border bg-background p-2 font-sans font-normal" disabled={!changeset.can_review} minLength={10} maxLength={8000} value={notes} onChange={(event) => setReviewNotes((current) => ({ ...current, [changeset.changeset_id]: event.target.value }))} /></label>
                <div className="flex flex-wrap gap-2">
                  <button className="brutalist-border bg-primary px-3 py-1.5 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={!changeset.can_review || !inspected || notes.trim().length < 10 || Boolean(busy)} onClick={() => void recordReview(changeset.changeset_id, "approve")} type="button">APPROVE EXACT PREVIEW</button>
                  <button className="brutalist-border px-3 py-1.5 font-mono text-xs disabled:opacity-50" disabled={!changeset.can_review || !inspected || notes.trim().length < 10 || Boolean(busy)} onClick={() => void recordReview(changeset.changeset_id, "changes_requested")} type="button">REQUEST CHANGES</button>
                  <button className="brutalist-border border-destructive px-3 py-1.5 font-mono text-xs text-destructive disabled:opacity-50" disabled={!changeset.can_review || !inspected || notes.trim().length < 10 || Boolean(busy)} onClick={() => void recordReview(changeset.changeset_id, "reject")} type="button">REJECT PREVIEW</button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      <form className="brutalist-border space-y-3 bg-card p-4" onSubmit={createDispute}>
        <div><h2 className="font-mono text-sm font-bold">CHALLENGE A PUBLISHED ASSERTION</h2><p className="text-xs text-muted-foreground">A dispute is immediately blocking and becomes part of the correction history.</p></div>
        <Field label="PUBLISHED ASSERTION UUID" value={disputeAssertionId} onChange={setDisputeAssertionId} required />
        <label className="block text-xs font-mono font-bold">DISPUTE REASON<textarea aria-label="DISPUTE REASON" className="mt-1 min-h-24 w-full brutalist-border bg-background p-2 font-sans font-normal" minLength={20} maxLength={8000} required value={disputeReason} onChange={(event) => setDisputeReason(event.target.value)} /></label>
        <Field label="HTTPS SUPPORTING EVIDENCE URI (OPTIONAL)" value={disputeEvidenceUri} onChange={setDisputeEvidenceUri} type="url" />
        <button className="brutalist-border border-destructive px-4 py-2 font-mono text-xs font-bold text-destructive disabled:opacity-50" disabled={busy === "dispute" || disputeReason.length < 20 || !disputeAssertionId} type="submit">CREATE BLOCKING DISPUTE</button>
      </form>
    </main>
  );
}

function ChangesetInspection({ detail }: { detail: ChangesetDetail }) {
  return (
    <section aria-label="INSPECTED CHANGESET" className="brutalist-border space-y-4 bg-secondary/30 p-4">
      <div><h2 className="font-mono text-sm font-bold">INSPECTED: {detail.title}</h2><p className="text-xs">Exact immutable content hash <code>{detail.content_sha256}</code></p></div>
      {detail.preview_reasons && detail.preview_reasons.length > 0 && <details><summary className="cursor-pointer font-mono text-xs font-bold">POLICY PREVIEW REASONS</summary><pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs">{JSON.stringify(detail.preview_reasons, null, 2)}</pre></details>}
      <div className="space-y-3">
        {detail.items.map((item) => (
          <article className="brutalist-border space-y-2 bg-background p-3 text-xs" key={item.change_item_id}>
            <h3 className="font-mono font-bold">ITEM {item.ordinal} · {item.operation.toUpperCase()} · {item.predicate}</h3>
            <p className="text-sm">{item.public_rendering}</p>
            <dl className="grid gap-1 sm:grid-cols-2"><dt>Subject</dt><dd><code>{item.subject_entity_id}</code></dd><dt>Object</dt><dd><code>{item.object_entity_id ?? JSON.stringify(item.object_value)}</code></dd><dt>Assertion kind</dt><dd>{item.assertion_kind}</dd><dt>Evidence</dt><dd>{item.evidence_label} · {item.evidence_verification_state}</dd><dt>Source</dt><dd>{item.evidence_source_type} · {item.evidence_source_record_id ?? "no record ID"}</dd><dt>Redistribution</dt><dd>{item.evidence_redistribution} · {item.evidence_sensitivity}</dd></dl>
            {item.evidence_source_uri && <a className="break-all underline" href={item.evidence_source_uri} rel="noreferrer" target="_blank">{item.evidence_source_uri}</a>}
            <details><summary className="cursor-pointer font-mono">EXACT LOCATOR</summary><pre className="mt-1 overflow-x-auto whitespace-pre-wrap">{JSON.stringify(item.evidence_locator, null, 2)}</pre></details>
          </article>
        ))}
      </div>
      <div className="space-y-2"><h3 className="font-mono text-xs font-bold">REVIEWS FOR CURRENT PREVIEW ({detail.current_preview_review_count})</h3>{detail.reviews.map((review) => <article className="brutalist-border bg-background p-3 text-xs" key={review.review_id}><strong>{review.reviewer_name} · {review.decision.replace("_", " ").toUpperCase()}</strong><p>{review.notes}</p><p>{review.policy_version} · {formatDate(review.created_at)}</p></article>)}{!detail.reviews.length && <p className="text-xs text-muted-foreground">No review is bound to the current preview hash.</p>}</div>
    </section>
  );
}

function Field({ label, value, onChange, required = false, minLength, maxLength, type = "text" }: { label: string; value: string; onChange: (value: string) => void; required?: boolean; minLength?: number; maxLength?: number; type?: string }) {
  return <label className="block text-xs font-mono font-bold">{label}<input aria-label={label} className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" maxLength={maxLength} minLength={minLength} onChange={(event) => onChange(event.target.value)} required={required} type={type} value={value} /></label>;
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: Array<[string, string]> }) {
  return <label className="block text-xs font-mono font-bold">{label}<select aria-label={label} className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" onChange={(event) => onChange(event.target.value)} value={value}>{options.map(([optionValue, text]) => <option key={optionValue} value={optionValue}>{text}</option>)}</select></label>;
}
