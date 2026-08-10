import { describe, expect, it } from "vitest";
import {
  pairingInputForCompanion,
  parseDevicePairingBundle,
  parseRootRegistration,
  parseZoteroCollections,
  parseZoteroServiceRegistration,
} from "@/lib/newsroom-companion";

const publicBundle = {
  event: "device_initialized",
  key_id: "device-12345678",
  request_public_key: `ed25519-spki:${"A".repeat(59)}`,
  fingerprint: "a".repeat(64),
  age_recipient: `age1${"q".repeat(58)}`,
};

describe("newsroom companion browser handoff", () => {
  it("accepts only the public CLI bundle and strips the event field", () => {
    expect(parseDevicePairingBundle(JSON.stringify(publicBundle))).toEqual({
      key_id: publicBundle.key_id,
      request_public_key: publicBundle.request_public_key,
      fingerprint: publicBundle.fingerprint,
      age_recipient: publicBundle.age_recipient,
    });
    expect(() => parseDevicePairingBundle(JSON.stringify({
      ...publicBundle, age_identity: "AGE-SECRET-KEY-1MUSTNOTLEAVEDEVICE",
    }))).toThrow("PRIVATE_DEVICE_MATERIAL_REJECTED");
  });

  it("accepts an opaque root ID without retaining the local filesystem path", () => {
    const rootId = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
    expect(parseRootRegistration(JSON.stringify({
      event: "root_added", root_id: rootId, root_path: "/private/reporting",
    }))).toBe(rootId);
    expect(parseRootRegistration(rootId)).toBe(rootId);
    expect(() => parseRootRegistration("/private/reporting")).toThrow("INVALID_LOCAL_BUNDLE");
  });

  it("returns only the bounded one-use fields consumed by companion pair", () => {
    const text = pairingInputForCompanion({
      device_id: "70000000-0000-4000-8000-000000000001",
      pairing_code: "b".repeat(64), fingerprint: "a".repeat(64),
      expires_at: "2026-08-03T12:00:00Z",
    });
    expect(JSON.parse(text)).toEqual({
      device_id: "70000000-0000-4000-8000-000000000001",
      pairing_code: "b".repeat(64),
    });
    expect(text).not.toContain("fingerprint");
  });

  it("accepts only the public Zotero service and matching collection list", () => {
    const serviceId = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
    expect(parseZoteroServiceRegistration(JSON.stringify({
      event: "zotero_added", service: "zotero", service_id: serviceId,
    }))).toBe(serviceId);
    const collections = parseZoteroCollections(JSON.stringify({
      event: "zotero_collections", service_id: serviceId,
      collections: [{
        remote_id: "collection:ABCD2345", name: "Public filings", version: 7,
      }],
    }), serviceId);
    expect(collections).toEqual([{
      remote_id: "collection:ABCD2345", name: "Public filings", version: 7,
    }]);
    expect(() => parseZoteroCollections(JSON.stringify({
      event: "zotero_collections", service_id: "x".repeat(32),
      collections: [{ remote_id: "collection:ABCD2345", name: "Wrong service", version: 7 }],
    }), serviceId)).toThrow("INVALID_ZOTERO_COLLECTION_BUNDLE");
    expect(() => parseZoteroCollections(JSON.stringify({
      event: "zotero_collections", service_id: serviceId,
      collections: [{ remote_id: "collection:ABCD2345", name: "A", version: 7 },
        { remote_id: "collection:ABCD2345", name: "Duplicate", version: 8 }],
    }), serviceId)).toThrow("INVALID_ZOTERO_COLLECTION_BUNDLE");
  });
});
