export type DevicePairingBundle = {
  key_id: string;
  request_public_key: string;
  fingerprint: string;
  age_recipient: string;
};

export type PairingReceipt = {
  device_id: string;
  pairing_code: string;
  fingerprint: string;
  expires_at: string;
};

export type ZoteroCollectionRegistration = {
  remote_id: string;
  name: string;
  version: number;
  parent_remote_id?: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseObject(text: string, maximumBytes: number): Record<string, unknown> {
  if (new TextEncoder().encode(text).byteLength > maximumBytes) throw new Error("LOCAL_BUNDLE_TOO_LARGE");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("INVALID_LOCAL_BUNDLE");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_LOCAL_BUNDLE");
  return value as Record<string, unknown>;
}

export function parseDevicePairingBundle(text: string): DevicePairingBundle {
  const value = parseObject(text, 4_096);
  if ("request_private_key_pem" in value || "age_identity" in value) {
    throw new Error("PRIVATE_DEVICE_MATERIAL_REJECTED");
  }
  if (value.event !== undefined && !["device_initialized", "device_bundle"].includes(String(value.event))
      || typeof value.key_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(value.key_id)
      || typeof value.request_public_key !== "string"
      || !/^ed25519-spki:[A-Za-z0-9_-]{59,128}$/.test(value.request_public_key)
      || typeof value.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(value.fingerprint)
      || typeof value.age_recipient !== "string" || !/^age1[0-9a-z]{20,100}$/.test(value.age_recipient)) {
    throw new Error("INVALID_DEVICE_PAIRING_BUNDLE");
  }
  return {
    key_id: value.key_id,
    request_public_key: value.request_public_key,
    fingerprint: value.fingerprint,
    age_recipient: value.age_recipient,
  };
}

export function parseRootRegistration(text: string): string {
  const trimmed = text.trim();
  if (/^[A-Za-z0-9_-]{32}$/.test(trimmed)) return trimmed;
  const value = parseObject(trimmed, 4_096);
  if (value.event !== undefined && value.event !== "root_added"
      || typeof value.root_id !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(value.root_id)) {
    throw new Error("INVALID_LOCAL_ROOT_BUNDLE");
  }
  return value.root_id;
}

export function parseZoteroServiceRegistration(text: string): string {
  const trimmed = text.trim();
  if (/^[A-Za-z0-9_-]{32}$/.test(trimmed)) return trimmed;
  const value = parseObject(trimmed, 4_096);
  if (value.event !== undefined && value.event !== "zotero_added"
      || value.service !== "zotero"
      || typeof value.service_id !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(value.service_id)) {
    throw new Error("INVALID_ZOTERO_SERVICE_BUNDLE");
  }
  return value.service_id;
}

export function parseZoteroCollections(
  text: string,
  expectedServiceId: string,
): ZoteroCollectionRegistration[] {
  if (!/^[A-Za-z0-9_-]{32}$/.test(expectedServiceId)) throw new Error("INVALID_ZOTERO_SERVICE_BUNDLE");
  const value = parseObject(text.trim(), 128 * 1024);
  if (value.event !== "zotero_collections" || value.service_id !== expectedServiceId
      || !Array.isArray(value.collections) || value.collections.length > 200) {
    throw new Error("INVALID_ZOTERO_COLLECTION_BUNDLE");
  }
  const collections = value.collections.map((entry): ZoteroCollectionRegistration => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("INVALID_ZOTERO_COLLECTION_BUNDLE");
    }
    const collection = entry as Record<string, unknown>;
    if (typeof collection.remote_id !== "string"
        || !/^collection:[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(collection.remote_id)
        || typeof collection.name !== "string" || collection.name.length < 1 || collection.name.length > 500
        || !Number.isSafeInteger(collection.version) || Number(collection.version) < 0
        || collection.parent_remote_id !== undefined
          && (typeof collection.parent_remote_id !== "string"
            || !/^collection:[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(collection.parent_remote_id))) {
      throw new Error("INVALID_ZOTERO_COLLECTION_BUNDLE");
    }
    return {
      remote_id: collection.remote_id,
      name: collection.name,
      version: Number(collection.version),
      ...(collection.parent_remote_id === undefined ? {} : {
        parent_remote_id: collection.parent_remote_id as string,
      }),
    };
  });
  if (new Set(collections.map((collection) => collection.remote_id)).size !== collections.length) {
    throw new Error("INVALID_ZOTERO_COLLECTION_BUNDLE");
  }
  return collections;
}

export function pairingInputForCompanion(receipt: PairingReceipt): string {
  if (!uuid.test(receipt.device_id) || !/^[0-9a-f]{64}$/.test(receipt.pairing_code)) {
    throw new Error("INVALID_PAIRING_RECEIPT");
  }
  return `${JSON.stringify({ device_id: receipt.device_id, pairing_code: receipt.pairing_code })}\n`;
}
