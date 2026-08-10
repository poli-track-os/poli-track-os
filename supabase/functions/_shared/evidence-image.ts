const MAGIC = new Uint8Array([0x50, 0x4f, 0x4c, 0x49, 0x45, 0x56, 0x31, 0x00]);
const HEADER_BYTES = 20;
const TAG_BYTES = 16;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 25_000_000;

export type SafeEvidenceImage = {
  bytes: Uint8Array;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
  sha256: string;
};

function fail(): never {
  throw new Error("EVIDENCE_IMAGE_UNSAFE");
}

function decodeKey(value: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) fail();
  try {
    const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
    if (bytes.length !== 32) fail();
    return bytes;
  } catch {
    return fail();
  }
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, "0")).join("");
}

function uint16be(bytes: Uint8Array, offset: number): number {
  return bytes[offset] * 256 + bytes[offset + 1];
}

function uint24le(bytes: Uint8Array, offset: number): number {
  return bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65_536;
}

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffff_ffff;
  for (let offset = start; offset < end; offset += 1) {
    crc ^= bytes[offset];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb8_8320 : 0);
    }
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 57 || signature.some((value, index) => bytes[index] !== value)) fail();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = signature.length;
  let first = true;
  let sawImageData = false;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    if (length > bytes.length - offset - 12) fail();
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const type = new TextDecoder().decode(bytes.subarray(typeStart, dataStart));
    if (!/^[A-Za-z]{4}$/.test(type)
        || view.getUint32(dataEnd) !== crc32(bytes, typeStart, dataEnd)) fail();
    if (first) {
      if (type !== "IHDR" || length !== 13) fail();
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const allowedDepths: Record<number, readonly number[]> = {
        0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
      };
      if (!allowedDepths[colorType]?.includes(bitDepth)
          || bytes[dataStart + 10] !== 0 || bytes[dataStart + 11] !== 0
          || bytes[dataStart + 12] > 1) fail();
      first = false;
    } else if (type === "IHDR") fail();
    if (type === "IDAT") sawImageData = true;
    if (type === "IEND") {
      if (length !== 0 || !sawImageData || dataEnd + 4 !== bytes.length) fail();
      return { width: view.getUint32(16), height: view.getUint32(20) };
    }
    offset = dataEnd + 4;
  }
  return fail();
}

function dimensions(bytes: Uint8Array, mediaType: string): { width: number; height: number } {
  if (mediaType === "image/png") {
    return pngDimensions(bytes);
  }
  if (mediaType === "image/jpeg") {
    if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) fail();
    let offset = 2;
    const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) fail();
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) fail();
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) fail();
      const length = uint16be(bytes, offset);
      if (length < 2 || offset + length > bytes.length) fail();
      if (frameMarkers.has(marker)) {
        if (length < 7) fail();
        return { height: uint16be(bytes, offset + 3), width: uint16be(bytes, offset + 5) };
      }
      offset += length;
    }
    return fail();
  }
  if (mediaType === "image/webp") {
    const label = (start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));
    if (bytes.length < 30 || label(0, 4) !== "RIFF" || label(8, 12) !== "WEBP") fail();
    const chunk = label(12, 16);
    if (chunk === "VP8X") {
      return { width: uint24le(bytes, 24) + 1, height: uint24le(bytes, 27) + 1 };
    }
    if (chunk === "VP8 ") {
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) fail();
      return { width: uint16be(new Uint8Array([bytes[27], bytes[26]]), 0) & 0x3fff,
        height: uint16be(new Uint8Array([bytes[29], bytes[28]]), 0) & 0x3fff };
    }
    if (chunk === "VP8L") {
      if (bytes[20] !== 0x2f) fail();
      return {
        width: 1 + bytes[21] + ((bytes[22] & 0x3f) << 8),
        height: 1 + (bytes[22] >> 6) + (bytes[23] << 2) + ((bytes[24] & 0x0f) << 10),
      };
    }
  }
  return fail();
}

export async function decryptSafeEvidenceImage(input: {
  envelope: Uint8Array;
  plaintextKeyBase64: string;
  encryptionContext: string;
  expectedPlaintextSha256: string;
  mediaType: string;
}): Promise<SafeEvidenceImage> {
  if (input.envelope.byteLength < HEADER_BYTES + TAG_BYTES
      || input.envelope.byteLength > MAX_IMAGE_BYTES + HEADER_BYTES + TAG_BYTES
      || input.mediaType !== "image/png" && input.mediaType !== "image/jpeg" && input.mediaType !== "image/webp"
      || !/^[0-9a-f]{64}$/.test(input.expectedPlaintextSha256)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.encryptionContext)
      || MAGIC.some((value, index) => input.envelope[index] !== value)) fail();
  const keyBytes = decodeKey(input.plaintextKeyBase64);
  try {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["decrypt"]);
    const plaintext = new Uint8Array(await crypto.subtle.decrypt({
      name: "AES-GCM",
      iv: Uint8Array.from(input.envelope.subarray(MAGIC.length, HEADER_BYTES)),
      additionalData: new TextEncoder().encode(`poli-track-evidence-v1\0${input.encryptionContext}`),
      tagLength: 128,
    }, key, Uint8Array.from(input.envelope.subarray(HEADER_BYTES))));
    if (plaintext.byteLength < 1 || plaintext.byteLength > MAX_IMAGE_BYTES) fail();
    const sha256 = hex(await crypto.subtle.digest("SHA-256", plaintext));
    if (sha256 !== input.expectedPlaintextSha256) fail();
    const { width, height } = dimensions(plaintext, input.mediaType);
    if (width < 1 || height < 1 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION
        || width * height > MAX_IMAGE_PIXELS) fail();
    return { bytes: plaintext, mediaType: input.mediaType, width, height, sha256 } as SafeEvidenceImage;
  } catch (error) {
    if (error instanceof Error && error.message === "EVIDENCE_IMAGE_UNSAFE") throw error;
    return fail();
  } finally {
    keyBytes.fill(0);
  }
}
