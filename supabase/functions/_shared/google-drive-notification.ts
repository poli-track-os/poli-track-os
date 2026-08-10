export type GoogleDriveNotification = {
  channelId: string;
  channelToken: string;
  resourceId: string;
  resourceState: string;
  messageNumber: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function boundedHeader(headers: Headers, name: string, maximum: number): string {
  const value = headers.get(name)?.trim() ?? "";
  if (value.length < 1 || value.length > maximum || /[\0\r\n]/.test(value)) {
    throw new Error("INVALID_DRIVE_NOTIFICATION");
  }
  return value;
}

export function parseGoogleDriveNotification(headers: Headers): GoogleDriveNotification {
  const channelId = boundedHeader(headers, "x-goog-channel-id", 64);
  const channelToken = boundedHeader(headers, "x-goog-channel-token", 256);
  const resourceId = boundedHeader(headers, "x-goog-resource-id", 1024);
  const resourceState = boundedHeader(headers, "x-goog-resource-state", 80);
  const messageNumber = boundedHeader(headers, "x-goog-message-number", 20);
  if (!UUID.test(channelId) || !/^[0-9a-f]{64}$/.test(channelToken)
      || !/^[a-z][a-z0-9_-]{0,79}$/.test(resourceState)
      || !/^[1-9][0-9]{0,19}$/.test(messageNumber)) {
    throw new Error("INVALID_DRIVE_NOTIFICATION");
  }
  return { channelId, channelToken, resourceId, resourceState, messageNumber };
}

export async function assertEmptyGoogleDriveNotificationBody(
  request: Request,
  timeoutMilliseconds = 2_000,
): Promise<void> {
  if (!Number.isSafeInteger(timeoutMilliseconds) || timeoutMilliseconds < 1 || timeoutMilliseconds > 2_000) {
    throw new Error("INVALID_DRIVE_NOTIFICATION_BODY");
  }
  const length = request.headers.get("content-length");
  if (length !== null && (!/^[0-9]{1,12}$/.test(length) || Number(length) !== 0)) {
    throw new Error("INVALID_DRIVE_NOTIFICATION_BODY");
  }
  if (!request.body) return;
  const reader = request.body.getReader();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const first = await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("INVALID_DRIVE_NOTIFICATION_BODY")), timeoutMilliseconds);
      }),
    ]);
    if (!first.done && (first.value?.byteLength ?? 0) > 0) {
      throw new Error("INVALID_DRIVE_NOTIFICATION_BODY");
    }
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    await reader.cancel().catch(() => undefined);
  }
}
