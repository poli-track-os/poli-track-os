import type { ExcalidrawElement, FileId } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";
import { newsroomBinaryAction } from "@/lib/newsroom-api";
import { parseDiagramInternalLink, safeDiagramLink } from "@/lib/newsroom-diagram-policy";
import type { StoredScene } from "@/lib/newsroom-diagram";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHED_IMAGES = 50;

async function evidenceFileId(evidenceVersionId: string): Promise<FileId> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`poli-track-evidence-image-v1\0${evidenceVersionId}`),
  );
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("").slice(0, 40) as FileId;
}

async function dataUrl(blob: Blob): Promise<DataURL> {
  return new Promise<DataURL>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The verified image could not be loaded."));
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result as DataURL)
      : reject(new Error("The verified image could not be loaded."));
    reader.readAsDataURL(blob);
  });
}

async function verifiedImage(evidenceVersionId: string): Promise<{
  file: BinaryFileData; width: number; height: number; link: string;
}> {
  const verified = await newsroomBinaryAction("diagram_image_get", { evidence_version_id: evidenceVersionId });
  const { blob } = verified;
  if (!new Set(["image/png", "image/jpeg", "image/webp"]).has(blob.type)
      || blob.size < 1 || blob.size > MAX_IMAGE_BYTES) {
    throw new Error("The server returned an unsafe evidence image.");
  }
  const bitmap = await createImageBitmap(blob);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 25_000_000) {
    throw new Error("The evidence image dimensions are unsafe.");
  }
  if (width !== verified.width || height !== verified.height) {
    throw new Error("The verified image dimensions did not match the response receipt.");
  }
  const id = await evidenceFileId(evidenceVersionId);
  const link = safeDiagramLink(`poli-track://evidence/${evidenceVersionId}`);
  if (!link) throw new Error("The evidence image reference is invalid.");
  return {
    file: { id, mimeType: blob.type as BinaryFileData["mimeType"], dataURL: await dataUrl(blob), created: Date.now() },
    width, height, link,
  };
}

export async function createEvidenceImageAttachment(evidenceVersionId: string): Promise<{
  file: BinaryFileData;
  element: { type: "image"; x: number; y: number; width: number; height: number; fileId: FileId; link: string; status: "saved" };
}> {
  const image = await verifiedImage(evidenceVersionId);
  const scale = Math.min(1, 600 / image.width, 450 / image.height);
  return {
    file: image.file,
    element: {
      type: "image", x: 80, y: 80,
      width: Math.max(1, Math.round(image.width * scale)),
      height: Math.max(1, Math.round(image.height * scale)),
      fileId: image.file.id, link: image.link, status: "saved",
    },
  };
}

export async function hydrateEvidenceImageFiles(scene: StoredScene): Promise<BinaryFileData[]> {
  const images = scene.elements.filter((element) => element.type === "image");
  if (images.length > MAX_ATTACHED_IMAGES) throw new Error("The scene contains too many evidence images.");
  return Promise.all(images.map(async (element) => {
    const parsed = parseDiagramInternalLink(element.link);
    if (parsed?.target_type !== "evidence" || !element.fileId) {
      throw new Error("The scene contains an unbound image.");
    }
    const image = await verifiedImage(parsed.target_id);
    if (image.file.id !== element.fileId) throw new Error("The evidence image file binding is invalid.");
    return image.file;
  }));
}

export function evidenceImageElements(elements: readonly ExcalidrawElement[]): number {
  return elements.filter((element) => element.type === "image").length;
}
