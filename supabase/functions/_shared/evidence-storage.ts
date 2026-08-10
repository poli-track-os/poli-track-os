import type { SupabaseClient } from "npm:@supabase/supabase-js@2.112.0";

type UploadAllocation = {
  blob_path: string;
  expected_size_bytes: number;
  expires_at: string;
  status: string;
};

/** Fail closed unless the exact allocated object exists and has the declared ciphertext byte size. */
export async function assertEvidenceBlobUploaded(
  db: SupabaseClient,
  uploadId: string,
  declaredSize: number,
  pause: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<void> {
  const { data: allocation, error: allocationError } = await db.rpc(
    "newsroom_evidence_upload_inspection",
    { p_upload_id: uploadId },
  );
  if (allocationError) throw new Error("UPLOAD_STORAGE_UNAVAILABLE");
  if (!allocation) throw new Error("UPLOAD_NOT_READY");
  if (typeof allocation !== "object" || Array.isArray(allocation)
      || typeof allocation.blob_path !== "string"
      || !/^private\/[0-9a-f-]+\/[0-9a-f-]+\/[1-9][0-9]*$/.test(allocation.blob_path)
      || !Number.isSafeInteger(Number(allocation.expected_size_bytes))
      || typeof allocation.expires_at !== "string"
      || !Number.isFinite(new Date(allocation.expires_at).getTime())
      || !["uploading", "committed"].includes(String(allocation.status))) {
    throw new Error("UPLOAD_STORAGE_UNAVAILABLE");
  }
  const inspected = allocation as UploadAllocation;
  if (inspected.status !== "uploading") throw new Error("UPLOAD_NOT_READY");
  if (new Date(inspected.expires_at).getTime() <= Date.now()) throw new Error("UPLOAD_EXPIRED");
  if (Number(inspected.expected_size_bytes) !== declaredSize) throw new Error("UPLOAD_SIZE_MISMATCH");

  let unavailable = false;
  for (const delay of [0, 100, 250, 500, 1_000]) {
    if (delay) await pause(delay);
    const { data: object, error } = await db.storage
      .from("newsroom-evidence")
      .info(inspected.blob_path);
    if (error || !object) {
      const parsedStatus = Number((error as { status?: unknown } | null)?.status);
      if (parsedStatus === 429 || parsedStatus >= 500) unavailable = true;
      else if (parsedStatus !== 404) throw new Error("UPLOAD_STORAGE_UNAVAILABLE");
      continue;
    }
    const storedSize = Number(object.size);
    if (object.name !== inspected.blob_path
        || object.contentType !== "application/octet-stream"
        || !Number.isSafeInteger(storedSize)
        || storedSize !== declaredSize) {
      throw new Error("UPLOAD_OBJECT_MISMATCH");
    }
    return;
  }
  if (unavailable) throw new Error("UPLOAD_STORAGE_UNAVAILABLE");
  throw new Error("UPLOAD_NOT_READY");
}

/** Prevent an expired idempotent allocation from minting a fresh upload capability. */
export function assertUploadAllocationFresh(result: Record<string, unknown>): void {
  if (typeof result.expires_at !== "string" || new Date(result.expires_at).getTime() <= Date.now()) {
    throw new Error("UPLOAD_EXPIRED");
  }
  if (result.status !== "uploading") throw new Error("UPLOAD_NOT_READY");
}
