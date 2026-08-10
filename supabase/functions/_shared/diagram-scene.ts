const MAX_SCENE_BYTES = 10 * 1024 * 1024;
const MAX_ELEMENTS = 10_000;
const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const internalLinkPattern = new RegExp(`^poli-track://(entity|assertion|evidence)/${UUID_PATTERN}(?:\\?locator=[A-Za-z0-9._~-]+)?$`, "i");
const storedElementTypes = new Set(["rectangle", "diamond", "ellipse", "text", "line", "arrow", "freedraw", "frame", "magicframe", "image"]);
const sceneKeys = new Set(["type", "version", "source", "elements", "appState", "files"]);

function safeSceneLink(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== "string" || value.length > 2048) return false;
  if (internalLinkPattern.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function validateDiagramScene(scene: unknown): { valid: true } | { valid: false; reason: string } {
  if (!scene || typeof scene !== "object" || Array.isArray(scene)) return { valid: false, reason: "scene_not_object" };
  const record = scene as Record<string, unknown>;
  if (record.type !== "excalidraw" || record.version !== 2) return { valid: false, reason: "unsupported_scene_format" };
  if (Object.keys(record).some((key) => !sceneKeys.has(key)) || (record.source !== undefined && record.source !== "poli-track-newsroom")) {
    return { valid: false, reason: "unexpected_scene_field" };
  }
  if (!Array.isArray(record.elements) || record.elements.length > MAX_ELEMENTS) return { valid: false, reason: "invalid_element_count" };
  if (record.elements.filter((element) => element && typeof element === "object" && (element as Record<string, unknown>).type === "image").length > 50) {
    return { valid: false, reason: "too_many_evidence_images" };
  }
  if (!record.appState || typeof record.appState !== "object" || Array.isArray(record.appState)) return { valid: false, reason: "invalid_app_state" };
  if (!record.files || typeof record.files !== "object" || Array.isArray(record.files) || Object.keys(record.files as object).length > 0) {
    return { valid: false, reason: "embedded_files_require_evidence_ingestion" };
  }
  for (const element of record.elements) {
    if (!element || typeof element !== "object" || Array.isArray(element)) return { valid: false, reason: "invalid_element" };
    const candidate = element as Record<string, unknown>;
    if (typeof candidate.type !== "string" || !storedElementTypes.has(candidate.type)) return { valid: false, reason: "unsafe_element_type" };
    if (typeof candidate.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(candidate.id)) return { valid: false, reason: "invalid_element_id" };
    if (!safeSceneLink(candidate.link)) return { valid: false, reason: "unsafe_element_link" };
    if (candidate.type === "image") {
      if (typeof candidate.fileId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(candidate.fileId)
          || typeof candidate.link !== "string" || !new RegExp(`^poli-track://evidence/${UUID_PATTERN}(?:\\?locator=[A-Za-z0-9._~-]+)?$`, "i").test(candidate.link)) {
        return { valid: false, reason: "image_requires_evidence_reference" };
      }
    }
  }
  if (new TextEncoder().encode(JSON.stringify(scene)).byteLength > MAX_SCENE_BYTES) return { valid: false, reason: "scene_too_large" };
  return { valid: true };
}
