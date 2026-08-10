import { beforeAll, describe, expect, it, vi } from "vitest";

type AssertEvidenceBlobUploaded = (
  db: never,
  uploadId: string,
  declaredSize: number,
  pause?: (milliseconds: number) => Promise<void>,
) => Promise<void>;

let assertEvidenceBlobUploaded: AssertEvidenceBlobUploaded;

beforeAll(async () => {
  const modulePath = "../../supabase/functions/_shared/evidence-storage.ts";
  const loaded = await import(/* @vite-ignore */ modulePath) as {
    assertEvidenceBlobUploaded: AssertEvidenceBlobUploaded;
  };
  assertEvidenceBlobUploaded = loaded.assertEvidenceBlobUploaded;
});

const blobPath = "private/503354ec-7003-4669-a947-da52d1b4085e/d7b98b5a-b194-4684-a5c9-4d1d6c0d8ada/1";

function fakeClient(
  infoResults: Array<{ data: Record<string, unknown> | null; error: Record<string, unknown> | null }>,
  allocationResult: { data: Record<string, unknown> | null; error: Record<string, unknown> | null } = {
    data: {
      blob_path: blobPath, expected_size_bytes: 101,
      expires_at: new Date(Date.now() + 60_000).toISOString(), status: "uploading",
    },
    error: null,
  },
) {
  const info = vi.fn(async () => infoResults.shift() ?? { data: null, error: { status: 404 } });
  const rpc = vi.fn(async () => allocationResult);
  const db = {
    rpc,
    storage: { from: () => ({ info }) },
  };
  return { db: db as never, info, rpc };
}

describe("exact evidence upload verification", () => {
  it("accepts only exact-path immutable ciphertext metadata", async () => {
    const { db, info, rpc } = fakeClient([{ data: {
      name: blobPath, size: 101, contentType: "application/octet-stream",
    }, error: null }]);
    await expect(assertEvidenceBlobUploaded(db, crypto.randomUUID(), 101)).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledWith(blobPath);
    expect(rpc).toHaveBeenCalledWith("newsroom_evidence_upload_inspection", {
      p_upload_id: expect.any(String),
    });
  });

  it("waits a bounded interval for post-upload metadata propagation", async () => {
    const pauses: number[] = [];
    const { db, info } = fakeClient([
      { data: null, error: { status: 404 } },
      { data: null, error: { status: 404 } },
      { data: { name: blobPath, size: 101, contentType: "application/octet-stream" }, error: null },
    ]);
    await expect(assertEvidenceBlobUploaded(db, crypto.randomUUID(), 101, async (delay) => {
      pauses.push(delay);
    })).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledTimes(3);
    expect(pauses).toEqual([100, 250]);
  });

  it.each([
    ["wrong path", { name: `${blobPath}-other`, size: 101, contentType: "application/octet-stream" }],
    ["wrong size", { name: blobPath, size: 100, contentType: "application/octet-stream" }],
    ["transformed type", { name: blobPath, size: 101, contentType: "text/plain" }],
  ])("rejects %s metadata", async (_name, object) => {
    const { db } = fakeClient([{ data: object, error: null }]);
    await expect(assertEvidenceBlobUploaded(db, crypto.randomUUID(), 101))
      .rejects.toThrow("UPLOAD_OBJECT_MISMATCH");
  });

  it("distinguishes a missing object from unavailable storage after bounded retries", async () => {
    const noPause = async () => undefined;
    const missing = fakeClient(Array.from({ length: 5 }, () => ({ data: null, error: { status: 404 } })));
    await expect(assertEvidenceBlobUploaded(missing.db, crypto.randomUUID(), 101, noPause))
      .rejects.toThrow("UPLOAD_NOT_READY");
    expect(missing.info).toHaveBeenCalledTimes(5);

    const unavailable = fakeClient(Array.from({ length: 5 }, () => ({ data: null, error: { status: 503 } })));
    await expect(assertEvidenceBlobUploaded(unavailable.db, crypto.randomUUID(), 101, noPause))
      .rejects.toThrow("UPLOAD_STORAGE_UNAVAILABLE");
  });

  it("fails closed when the service-only allocation capability is unavailable or malformed", async () => {
    const rpcDenied = fakeClient([], { data: null, error: { status: 403 } });
    await expect(assertEvidenceBlobUploaded(rpcDenied.db, crypto.randomUUID(), 101))
      .rejects.toThrow("UPLOAD_STORAGE_UNAVAILABLE");
    expect(rpcDenied.info).not.toHaveBeenCalled();

    const malformed = fakeClient([], { data: {
      blob_path: "private/not-an-allocation", expected_size_bytes: 101,
      expires_at: "not-a-time", status: "uploading",
    }, error: null });
    await expect(assertEvidenceBlobUploaded(malformed.db, crypto.randomUUID(), 101))
      .rejects.toThrow("UPLOAD_STORAGE_UNAVAILABLE");
    expect(malformed.info).not.toHaveBeenCalled();
  });

  it("does not retry non-transient storage authorization failures", async () => {
    const client = fakeClient([{ data: null, error: { status: 403 } }]);
    await expect(assertEvidenceBlobUploaded(client.db, crypto.randomUUID(), 101, async () => undefined))
      .rejects.toThrow("UPLOAD_STORAGE_UNAVAILABLE");
    expect(client.info).toHaveBeenCalledTimes(1);
  });
});
