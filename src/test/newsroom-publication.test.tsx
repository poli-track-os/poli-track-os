import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Newsroom from "@/pages/Newsroom";
import { newsroomAction } from "@/lib/newsroom-api";

vi.mock("@/components/NewsroomAccessGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/lib/newsroom-api", () => ({
  createIdempotencyKey: (prefix: string) => `${prefix}:00000000-0000-4000-8000-000000000001`,
  newsroomAction: vi.fn(),
}));

const action = vi.mocked(newsroomAction);
const investigationId = "71000000-0000-4000-8000-000000000001";
const changesetId = "72000000-0000-4000-8000-000000000001";
const subjectId = "73000000-0000-4000-8000-000000000001";
const objectId = "73000000-0000-4000-8000-000000000002";
const evidenceVersionId = "74000000-0000-4000-8000-000000000001";
const assertionId = "75000000-0000-4000-8000-000000000001";

const summary = {
  changeset_id: changesetId,
  title: "Review official appointment",
  rationale: "Publish the exact appointment as represented in the cited official register.",
  status: "awaiting_review",
  content_sha256: "a".repeat(64),
  preview_sha256: "b".repeat(64),
  preview_canonical_version: 12,
  preview_reasons: [{ ordinal: 1, reasons: ["loaded_or_allegational_rendering"] }],
  requires_review: true,
  created_by_name: "Alice Reporter",
  created_at: "2026-08-03T20:00:00Z",
  item_count: 1,
  current_preview_review_count: 0,
  can_review: true,
  review_ineligible_reason: null,
};

const detail = {
  ...summary,
  investigation_id: investigationId,
  items: [{
    change_item_id: "76000000-0000-4000-8000-000000000001",
    ordinal: 1,
    operation: "create",
    subject_entity_id: subjectId,
    predicate: "held_office",
    object_entity_id: objectId,
    assertion_kind: "observation",
    evidence_version_id: evidenceVersionId,
    evidence_locator: { page: 4, heading: "Appointments" },
    public_rendering: "The official register records Example Person as holding Example Office.",
    evidence_label: "Appointment register",
    evidence_sensitivity: "public",
    evidence_redistribution: "metadata_only",
    evidence_source_type: "official_registry",
    evidence_source_uri: "https://registry.example.test/appointments/1",
    evidence_source_record_id: "APPOINTMENT-1",
    evidence_verification_state: "verified",
    item_sha256: "c".repeat(64),
  }],
  reviews: [],
};

function installApiMock(listItems: typeof summary[] = [summary], detailResult = detail) {
  action.mockImplementation(async (name: string) => {
    if (name === "investigation_get") return {
      id: investigationId,
      slug: "publication-case",
      title: "Publication case",
      encryption_mode: "server_searchable",
      status: "active",
      version: 1,
      membership: { role: "owner", access_state: "active" },
      updated_at: "2026-08-03T20:00:00Z",
    };
    if (name === "changeset_list") return { items: listItems, limit: 50 };
    if (name === "review_queue_get") return { items: listItems };
    if (name === "changeset_get") return detailResult;
    if (name === "changeset_create") return { changeset_id: changesetId, status: "draft" };
    if (name === "changeset_preview") return { requires_review: true, preview_sha256: "b".repeat(64) };
    if (name === "changeset_publish") return { canonical_version: 13, publisher_name: "Alice Reporter" };
    if (name === "review_record") return { review_id: "77000000-0000-4000-8000-000000000001" };
    if (name === "dispute_create") return { dispute_id: "78000000-0000-4000-8000-000000000001" };
    throw new Error(`UNEXPECTED_ACTION_${name}`);
  });
}

function renderPublication() {
  return render(
    <MemoryRouter initialEntries={[`/newsroom/investigations/${investigationId}/publish`]}>
      <Routes>
        <Route path="/newsroom/investigations/:id/:section" element={<Newsroom />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("newsroom publication workflow", () => {
  beforeEach(() => {
    action.mockReset();
    installApiMock();
  });

  it("builds and submits one strict evidence-bound immutable item", async () => {
    installApiMock([]);
    renderPublication();
    await screen.findByRole("heading", { name: "AUTHOR A CHANGESET" });

    fireEvent.change(screen.getByLabelText("CHANGESET TITLE"), { target: { value: "Publish appointment" } });
    fireEvent.change(screen.getByLabelText("RATIONALE"), { target: { value: "Publish the exact official appointment with its direct locator." } });
    fireEvent.change(screen.getByLabelText("SUBJECT ENTITY UUID"), { target: { value: subjectId } });
    fireEvent.change(screen.getByLabelText("OBJECT ENTITY UUID"), { target: { value: objectId } });
    fireEvent.change(screen.getByLabelText("EVIDENCE VERSION UUID"), { target: { value: evidenceVersionId } });
    fireEvent.change(screen.getByLabelText("EVIDENCE LOCATOR JSON"), { target: { value: "{\"page\":4,\"heading\":\"Appointments\"}" } });
    fireEvent.change(screen.getByLabelText("PUBLIC RENDERING"), { target: { value: "The official register records Example Person as holding Example Office." } });
    fireEvent.click(screen.getByRole("button", { name: "ADD ITEM" }));
    expect(await screen.findByText("LOCAL DRAFT ITEMS (1/100)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "CREATE IMMUTABLE CHANGESET" }));
    await waitFor(() => expect(action).toHaveBeenCalledWith("changeset_create", {
      investigation_id: investigationId,
      title: "Publish appointment",
      rationale: "Publish the exact official appointment with its direct locator.",
      items: [{
        operation: "create",
        subject_entity_id: subjectId,
        predicate: "held_office",
        object_entity_id: objectId,
        assertion_kind: "observation",
        evidence_version_id: evidenceVersionId,
        evidence_locator: { page: 4, heading: "Appointments" },
        public_rendering: "The official register records Example Person as holding Example Office.",
      }],
      idempotency_key: "changeset-create:00000000-0000-4000-8000-000000000001",
    }));
    expect(await screen.findByLabelText("INSPECTED CHANGESET")).toHaveTextContent("Appointment register");
  });

  it("rejects an empty or non-specific locator before any publication write", async () => {
    installApiMock([]);
    renderPublication();
    await screen.findByRole("heading", { name: "AUTHOR A CHANGESET" });
    fireEvent.change(screen.getByLabelText("SUBJECT ENTITY UUID"), { target: { value: subjectId } });
    fireEvent.change(screen.getByLabelText("OBJECT ENTITY UUID"), { target: { value: objectId } });
    fireEvent.change(screen.getByLabelText("EVIDENCE VERSION UUID"), { target: { value: evidenceVersionId } });
    fireEvent.change(screen.getByLabelText("PUBLIC RENDERING"), { target: { value: "This rendering is long enough to submit." } });
    fireEvent.click(screen.getByRole("button", { name: "ADD ITEM" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("must identify an exact field");
    expect(action).not.toHaveBeenCalledWith("changeset_create", expect.anything());
  });

  it("requires exact inspection before recording an independent review", async () => {
    renderPublication();
    const notes = await screen.findByLabelText("REVIEW NOTES Review official appointment");
    fireEvent.change(notes, { target: { value: "I checked the exact locator and official record." } });
    expect(screen.getByRole("button", { name: "APPROVE EXACT PREVIEW" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "INSPECT BEFORE REVIEW" }));
    expect(await screen.findByLabelText("INSPECTED CHANGESET")).toHaveTextContent("APPOINTMENT-1");
    const approve = screen.getByRole("button", { name: "APPROVE EXACT PREVIEW" });
    expect(approve).toBeEnabled();
    fireEvent.click(approve);
    await waitFor(() => expect(action).toHaveBeenCalledWith("review_record", {
      changeset_id: changesetId,
      decision: "approve",
      notes: "I checked the exact locator and official record.",
      idempotency_key: "changeset-review:00000000-0000-4000-8000-000000000001",
    }));
  });

  it("does not offer a self-review action to the changeset author", async () => {
    const authoredSummary = { ...summary, can_review: false, review_ineligible_reason: "self_review" };
    installApiMock([authoredSummary], { ...detail, can_review: false, review_ineligible_reason: "self_review" });
    renderPublication();
    const notes = await screen.findByLabelText("REVIEW NOTES Review official appointment");
    expect(notes).toBeDisabled();
    expect(screen.getByText(/author cannot review their own preview/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "APPROVE EXACT PREVIEW" })).toBeDisabled();
  });

  it("disables every decision after this reviewer has acted on the exact preview", async () => {
    const reviewedSummary = { ...summary, can_review: false, review_ineligible_reason: "already_reviewed" as const };
    installApiMock([reviewedSummary], { ...detail, can_review: false, review_ineligible_reason: "already_reviewed" });
    renderPublication();
    expect(await screen.findByText(/already recorded a decision for this exact preview hash/i)).toBeInTheDocument();
    for (const name of ["APPROVE EXACT PREVIEW", "REQUEST CHANGES", "REJECT PREVIEW"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("previews, confirms the bound canonical publish, and files a blocking dispute", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPublication();
    expect((await screen.findAllByText("Review official appointment")).length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "PREVIEW" }));
    await waitFor(() => expect(action).toHaveBeenCalledWith("changeset_preview", {
      changeset_id: changesetId,
      idempotency_key: "changeset-preview:00000000-0000-4000-8000-000000000001",
    }));
    fireEvent.click(screen.getByRole("button", { name: "PUBLISH EXACT PREVIEW" }));
    await waitFor(() => expect(action).toHaveBeenCalledWith("changeset_publish", {
      changeset_id: changesetId,
      preview_sha256: "b".repeat(64),
      expected_canonical_version: 12,
      idempotency_key: "changeset-publish:00000000-0000-4000-8000-000000000001",
    }));

    fireEvent.change(screen.getByLabelText("PUBLISHED ASSERTION UUID"), { target: { value: assertionId } });
    fireEvent.change(screen.getByLabelText("DISPUTE REASON"), { target: { value: "The official register now contains a contradictory correction notice." } });
    fireEvent.change(screen.getByLabelText("HTTPS SUPPORTING EVIDENCE URI (OPTIONAL)"), { target: { value: "https://registry.example.test/corrections/1" } });
    fireEvent.click(screen.getByRole("button", { name: "CREATE BLOCKING DISPUTE" }));
    await waitFor(() => expect(action).toHaveBeenCalledWith("dispute_create", {
      assertion_id: assertionId,
      reason: "The official register now contains a contradictory correction notice.",
      evidence_uri: "https://registry.example.test/corrections/1",
      idempotency_key: "assertion-dispute:00000000-0000-4000-8000-000000000001",
    }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Publish the exact preview"));
    confirm.mockRestore();
  });
});
