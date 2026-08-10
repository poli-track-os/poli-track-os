import { createClient } from "npm:@supabase/supabase-js@2.112.0";
import {
  assertEmptyGoogleDriveNotificationBody,
  parseGoogleDriveNotification,
} from "../_shared/google-drive-notification.ts";

function empty(status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(null, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return empty(405, { allow: "POST" });
  let notification: ReturnType<typeof parseGoogleDriveNotification>;
  try {
    await assertEmptyGoogleDriveNotificationBody(request);
    notification = parseGoogleDriveNotification(request.headers);
  } catch (error) {
    const code = error instanceof Error ? error.message : "INVALID_DRIVE_NOTIFICATION";
    return empty(code === "INVALID_DRIVE_NOTIFICATION_BODY" ? 413 : 400);
  }
  let supabaseUrl: string;
  let serviceRoleKey: string;
  try {
    supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const origin = new URL(supabaseUrl);
    const loopbackHttp = origin.protocol === "http:"
      && (origin.hostname === "127.0.0.1" || origin.hostname === "localhost" || origin.hostname === "[::1]");
    const localGateway = origin.protocol === "http:" && origin.hostname === "kong" && origin.port === "8000";
    if ((origin.protocol !== "https:" && !loopbackHttp && !localGateway) || origin.username || origin.password
        || origin.search || origin.hash || !["", "/"].includes(origin.pathname)
        || serviceRoleKey.length < 32 || serviceRoleKey.length > 16_384 || /[\r\n\0]/.test(serviceRoleKey)) {
      return empty(503);
    }
  } catch {
    return empty(503);
  }
  try {
    const db = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { "x-client-info": "poli-track-drive-notifications/1" } },
    });
    const { error } = await db.rpc("newsroom_drive_watch_receive", {
      p_channel_id: notification.channelId,
      p_channel_token: notification.channelToken,
      p_resource_id: notification.resourceId,
      p_resource_state: notification.resourceState,
      p_message_number: notification.messageNumber,
    });
    if (error) return empty(503);
    return empty(204);
  } catch {
    return empty(503);
  }
});
