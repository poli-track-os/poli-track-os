import { beforeEach, describe, expect, it } from "vitest";
import { openGoogleDrivePicker } from "@/lib/google-drive-picker";

const events: string[] = [];

class DocsView {
  setIncludeFolders(value: boolean) { events.push(`include:${value}`); return this; }
  setSelectFolderEnabled(value: boolean) { events.push(`folders:${value}`); return this; }
}

class PickerBuilder {
  callback?: (data: Record<string, unknown>) => void;
  addView() { events.push("view"); return this; }
  enableFeature(feature: string) { events.push(`feature:${feature}`); return this; }
  setOAuthToken(value: string) { events.push(`token:${value}`); return this; }
  setDeveloperKey(value: string) { events.push(`key:${value}`); return this; }
  setAppId(value: string) { events.push(`app:${value}`); return this; }
  setOrigin(value: string) { events.push(`origin:${value}`); return this; }
  setCallback(callback: (data: Record<string, unknown>) => void) { this.callback = callback; return this; }
  build() {
    return { setVisible: () => this.callback?.({ action: "picked", docs: [{ id: "fileAlpha" }, { id: "fileBeta" }] }) };
  }
}

describe("Google Picker browser adapter", () => {
  beforeEach(() => {
    events.length = 0;
    window.google = { picker: {
      Action: { PICKED: "picked", CANCEL: "cancel" }, DocsView, PickerBuilder,
      Feature: { MULTISELECT_ENABLED: "multi", SUPPORT_DRIVES: "drives" }, ViewId: { DOCS: "docs" },
    } };
  });

  it("uses only the short-lived session and returns exact selected IDs", async () => {
    const result = await openGoogleDrivePicker({
      connector_id: "72000000-0000-4000-8000-000000000001",
      access_token: "short-lived-access", picker_api_key: "picker-api-key",
      picker_app_id: "123456789", scope: "https://www.googleapis.com/auth/drive.file",
    });
    expect(result).toEqual(["fileAlpha", "fileBeta"]);
    expect(events).toEqual([
      "include:false", "folders:false", "view", "feature:multi", "feature:drives",
      "token:short-lived-access", "key:picker-api-key", "app:123456789",
      `origin:${window.location.origin}`,
    ]);
  });

  it("rejects a broadened scope before loading Picker", async () => {
    await expect(openGoogleDrivePicker({
      connector_id: "72000000-0000-4000-8000-000000000001",
      access_token: "short-lived-access", picker_api_key: "picker-api-key",
      picker_app_id: "123456789", scope: "https://www.googleapis.com/auth/drive" as never,
    })).rejects.toThrow("GOOGLE_DRIVE_PICKER_SESSION_INVALID");
    expect(events).toEqual([]);
  });
});
