import { describe, expect, it } from "vitest";
import {
  assertEmptyGoogleDriveNotificationBody,
  parseGoogleDriveNotification,
} from "../../supabase/functions/_shared/google-drive-notification";

const validHeaders = {
  "x-goog-channel-id": "97000000-0000-4000-8000-000000000001",
  "x-goog-channel-token": "0".repeat(64),
  "x-goog-resource-id": "provider-resource-alpha",
  "x-goog-resource-state": "update",
  "x-goog-message-number": "18446744073709551615",
};

describe("Google Drive notification boundary", () => {
  it("parses only bounded provider headers without trusting a body", () => {
    expect(parseGoogleDriveNotification(new Headers(validHeaders))).toEqual({
      channelId: validHeaders["x-goog-channel-id"],
      channelToken: validHeaders["x-goog-channel-token"],
      resourceId: validHeaders["x-goog-resource-id"],
      resourceState: "update",
      messageNumber: "18446744073709551615",
    });
    expect(() => parseGoogleDriveNotification(new Headers({
      ...validHeaders, "x-goog-channel-token": "provider-access-token",
    }))).toThrow("INVALID_DRIVE_NOTIFICATION");
    expect(() => parseGoogleDriveNotification(new Headers({
      ...validHeaders, "x-goog-message-number": "0",
    }))).toThrow("INVALID_DRIVE_NOTIFICATION");
  });

  it("accepts an empty POST and rejects notification payload bytes", async () => {
    await expect(assertEmptyGoogleDriveNotificationBody(new Request(
      "https://data.example.test/functions/v1/google-drive-notifications", { method: "POST" },
    ))).resolves.toBeUndefined();
    await expect(assertEmptyGoogleDriveNotificationBody(new Request(
      "https://data.example.test/functions/v1/google-drive-notifications",
      { method: "POST", body: "untrusted payload" },
    ))).rejects.toThrow("INVALID_DRIVE_NOTIFICATION_BODY");
    const stalled = new ReadableStream<Uint8Array>({ start() {} });
    await expect(assertEmptyGoogleDriveNotificationBody(new Request(
      "https://data.example.test/functions/v1/google-drive-notifications",
      { method: "POST", body: stalled, duplex: "half" } as RequestInit,
    ), 5)).rejects.toThrow("INVALID_DRIVE_NOTIFICATION_BODY");
  });
});
