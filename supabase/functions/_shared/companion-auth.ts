const PUBLIC_KEY_PREFIX = "ed25519-spki:";

function decodeBase64Url(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("INVALID_DEVICE_PUBLIC_KEY");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error("INVALID_DEVICE_PUBLIC_KEY");
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const canonical = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  if (canonical !== value) throw new Error("INVALID_DEVICE_PUBLIC_KEY");
  return bytes;
}

function encodeHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: Uint8Array | string): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : Uint8Array.from(value);
  return encodeHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export function companionSigningPayload(options: {
  method: string;
  pathname: string;
  signedAt: string;
  nonce: string;
  bodySha256: string;
}) {
  if (options.method !== "POST" || options.pathname !== "/functions/v1/companion"
      || !/^[A-Za-z0-9_-]{32,128}$/.test(options.nonce)
      || !/^[0-9a-f]{64}$/.test(options.bodySha256)
      || Number.isNaN(Date.parse(options.signedAt))) {
    throw new Error("INVALID_COMPANION_SIGNATURE_INPUT");
  }
  return new TextEncoder().encode([
    "poli-companion-v1", options.method, options.pathname,
    options.signedAt, options.nonce, options.bodySha256,
  ].join("\n"));
}

export async function devicePublicKeyFingerprint(requestPublicKey: string): Promise<string> {
  if (!requestPublicKey.startsWith(PUBLIC_KEY_PREFIX)) throw new Error("INVALID_DEVICE_PUBLIC_KEY");
  const spki = decodeBase64Url(requestPublicKey.slice(PUBLIC_KEY_PREFIX.length));
  if (spki.byteLength !== 44) throw new Error("INVALID_DEVICE_PUBLIC_KEY");
  try {
    await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
  } catch {
    throw new Error("INVALID_DEVICE_PUBLIC_KEY");
  }
  return sha256Hex(spki);
}

export async function verifyCompanionSignature(options: {
  requestPublicKey: string;
  signatureBase64Url: string;
  payload: Uint8Array;
}): Promise<boolean> {
  if (!options.requestPublicKey.startsWith(PUBLIC_KEY_PREFIX)) return false;
  try {
    const spki = decodeBase64Url(options.requestPublicKey.slice(PUBLIC_KEY_PREFIX.length));
    const signature = decodeBase64Url(options.signatureBase64Url);
    if (spki.byteLength !== 44 || signature.byteLength !== 64) return false;
    const key = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    return crypto.subtle.verify("Ed25519", key, signature, Uint8Array.from(options.payload));
  } catch {
    return false;
  }
}
