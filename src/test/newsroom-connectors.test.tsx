import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Newsroom from "@/pages/Newsroom";
import { newsroomAction } from "@/lib/newsroom-api";
import { openGoogleDrivePicker } from "@/lib/google-drive-picker";

vi.mock("@/components/NewsroomAccessGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/lib/newsroom-api", () => ({
  createIdempotencyKey: (prefix: string) => `${prefix}:00000000-0000-4000-8000-000000000001`,
  newsroomAction: vi.fn(),
}));

vi.mock("@/lib/google-drive-picker", () => ({
  openGoogleDrivePicker: vi.fn(),
}));

const mockedAction = vi.mocked(newsroomAction);
const mockedPicker = vi.mocked(openGoogleDrivePicker);
const device = {
  device_id: "70000000-0000-4000-8000-000000000001",
  key_id: "device-12345678", fingerprint: "a".repeat(64), status: "active",
  created_at: "2026-08-03T10:00:00Z", active_connector_count: 0,
};
const investigation = {
  id: "71000000-0000-4000-8000-000000000001", slug: "reporting-case",
  title: "Reporting case", encryption_mode: "server_searchable", status: "active",
  version: 1, role: "owner", updated_at: "2026-08-03T10:00:00Z",
};

function installApiMock() {
  mockedAction.mockImplementation(async (action: string, input: Record<string, unknown>) => {
    if (action === "connector_list") return { connectors: [{}, {}, {}] };
    if (action === "investigation_list") return { items: [investigation], limit: 100, offset: 0 };
    if (action === "device_list") return { items: [device] };
    if (action === "device_pairing_begin") return {
      device_id: device.device_id, pairing_code: "b".repeat(64), fingerprint: "a".repeat(64),
      expires_at: "2099-08-03T12:10:00Z",
    };
    if (action === "connector_authorize" && input.connector_type === "google_drive") return {
      connector_id: "72000000-0000-4000-8000-000000000009", status: "pending",
      picker_required: true,
      authorization_url: "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
    };
    if (action === "connector_authorize") return {
      connector_id: "72000000-0000-4000-8000-000000000001", status: "active",
    };
    if (action === "connector_picker_session") return {
      connector_id: input.connector_id, access_token: "short-lived-access",
      picker_api_key: "picker-api-key", picker_app_id: "123456789",
      scope: "https://www.googleapis.com/auth/drive.file",
    };
    if (action === "connector_selection_complete") return { selected_remote_count: 2, status: "active" };
    if (action === "device_revoke") return { device_id: device.device_id, status: "revoked" };
    throw new Error(`UNEXPECTED_ACTION_${action}`);
  });
}

function renderConnectors() {
  return render(<MemoryRouter initialEntries={["/newsroom/connectors"]}><Newsroom /></MemoryRouter>);
}

describe("newsroom connector ceremony", () => {
  beforeEach(() => {
    mockedAction.mockReset();
    mockedPicker.mockReset();
    mockedPicker.mockResolvedValue(["fileAlpha", "fileBeta"]);
    installApiMock();
  });

  it("pairs only after explicit fingerprint confirmation and reveals a one-use CLI payload", async () => {
    renderConnectors();
    const bundle = {
      event: "device_initialized", key_id: device.key_id,
      request_public_key: `ed25519-spki:${"A".repeat(59)}`,
      fingerprint: device.fingerprint, age_recipient: `age1${"q".repeat(58)}`,
    };
    fireEvent.change(await screen.findByLabelText("PUBLIC DEVICE BUNDLE"), {
      target: { value: JSON.stringify(bundle) },
    });
    const issue = screen.getByRole("button", { name: "ISSUE ONE-USE PAIRING CODE" });
    expect(issue).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/TYPE FINAL 12 CHARACTERS/), {
      target: { value: device.fingerprint.slice(-12) },
    });
    fireEvent.click(issue);
    expect(await screen.findByText(/ONE USE · EXPIRES/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`"pairing_code":"${"b".repeat(64)}"`))).toBeInTheDocument();
    expect(mockedAction).toHaveBeenCalledWith("device_pairing_begin", expect.objectContaining({
      key_id: device.key_id, request_public_key: bundle.request_public_key,
      fingerprint: device.fingerprint, age_recipient: bundle.age_recipient,
    }));
  });

  it("authorizes only the selected investigation, active device, and opaque root ID", async () => {
    renderConnectors();
    fireEvent.change((await screen.findAllByLabelText("INVESTIGATION"))[0], { target: { value: investigation.id } });
    fireEvent.change(screen.getAllByLabelText("ACTIVE DEVICE")[0], { target: { value: device.device_id } });
    fireEvent.change(screen.getByLabelText("PUBLIC ROOT BUNDLE OR ROOT ID"), {
      target: { value: JSON.stringify({
        event: "root_added", root_id: "AbCdEfGhIjKlMnOpQrStUvWxYz012345",
        root_path: "/private/reporting",
      }) },
    });
    fireEvent.click(screen.getByRole("button", { name: "AUTHORIZE SELECTED ROOT" }));
    await waitFor(() => expect(mockedAction).toHaveBeenCalledWith("connector_authorize", expect.objectContaining({
      investigation_id: investigation.id, connector_type: "obsidian",
      execution_mode: "local_companion", device_id: device.device_id,
      local_root_id: "AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    })));
    expect(await screen.findByText(/72000000-0000-4000-8000-000000000001/)).toBeInTheDocument();
  });

  it("authorizes only checked Zotero collections from the matching local service bundle", async () => {
    renderConnectors();
    const serviceId = "ZtCdEfGhIjKlMnOpQrStUvWxYz012345";
    const investigationSelects = await screen.findAllByLabelText("INVESTIGATION");
    const deviceSelects = screen.getAllByLabelText("ACTIVE DEVICE");
    fireEvent.change(investigationSelects[1], { target: { value: investigation.id } });
    fireEvent.change(deviceSelects[1], { target: { value: device.device_id } });
    fireEvent.change(screen.getByLabelText("PUBLIC ZOTERO SERVICE BUNDLE"), {
      target: { value: JSON.stringify({
        event: "zotero_added", service: "zotero", service_id: serviceId,
      }) },
    });
    fireEvent.change(screen.getByLabelText("PUBLIC COLLECTION LIST"), {
      target: { value: JSON.stringify({
        event: "zotero_collections", service_id: serviceId,
        collections: [
          { remote_id: "collection:ABCD2345", name: "Public filings", version: 7 },
          { remote_id: "collection:BCDE3456", name: "Bank records", version: 8 },
        ],
      }) },
    });
    fireEvent.click(await screen.findByLabelText(/Public filings/));
    fireEvent.click(screen.getByRole("button", { name: "AUTHORIZE SELECTED COLLECTIONS" }));
    await waitFor(() => expect(mockedAction).toHaveBeenCalledWith(
      "connector_authorize",
      expect.objectContaining({
        investigation_id: investigation.id, connector_type: "zotero",
        execution_mode: "local_companion", device_id: device.device_id,
        local_root_id: serviceId, selected_remote_ids: ["collection:ABCD2345"],
      }),
    ));
  });

  it("requires confirmation before revoking the exact device", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderConnectors();
    fireEvent.click(await screen.findByRole("button", { name: "REVOKE" }));
    await waitFor(() => expect(mockedAction).toHaveBeenCalledWith("device_revoke", expect.objectContaining({
      device_id: device.device_id,
    })));
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  it("starts server-generated Drive OAuth and never sends browser PKCE material", async () => {
    renderConnectors();
    const investigations = await screen.findAllByLabelText("INVESTIGATION");
    fireEvent.change(investigations[2], { target: { value: investigation.id } });
    fireEvent.click(screen.getByRole("button", { name: "START ONE-USE GOOGLE HANDSHAKE" }));
    const link = await screen.findByRole("link", { name: "CONTINUE WITH GOOGLE" });
    expect(link).toHaveAttribute("href", expect.stringContaining("https://accounts.google.com/o/oauth2/v2/auth"));
    await waitFor(() => expect(mockedAction).toHaveBeenCalledWith("connector_authorize", {
      investigation_id: investigation.id,
      connector_type: "google_drive",
      execution_mode: "server",
      display_name: "Selected Google Drive files",
      selected_remote_ids: [],
      idempotency_key: "drive-authorize:00000000-0000-4000-8000-000000000001",
    }));
    expect(JSON.stringify(mockedAction.mock.calls)).not.toContain("pkce");
  });

  it("finishes an OAuth callback through exact Picker IDs and no stored browser token", async () => {
    render(<MemoryRouter initialEntries={[
      "/newsroom/connectors?drive_status=select&drive_connector=72000000-0000-4000-8000-000000000009",
    ]}><Newsroom /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "SELECT EXACT FILES WITH GOOGLE PICKER" }));
    await waitFor(() => expect(mockedPicker).toHaveBeenCalledWith(expect.objectContaining({
      connector_id: "72000000-0000-4000-8000-000000000009",
      scope: "https://www.googleapis.com/auth/drive.file",
    })));
    await waitFor(() => expect(mockedAction).toHaveBeenCalledWith("connector_selection_complete", {
      connector_id: "72000000-0000-4000-8000-000000000009",
      selected_remote_ids: ["fileAlpha", "fileBeta"],
    }));
    expect(await screen.findByText("Drive is active for exactly 2 selected files.")).toBeInTheDocument();
  });
});
