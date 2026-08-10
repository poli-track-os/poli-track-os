import { serializeAsJSON } from "@excalidraw/excalidraw";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { AppState } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import {
  parseDiagramInternalLink,
  safeDiagramLink,
} from "@/lib/newsroom-diagram-policy";

export type StoredScene = {
  type: "excalidraw";
  version: number;
  source?: string;
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
};

export type DiagramDraft = {
  elements: readonly ExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
};

export function emptyScene(): StoredScene {
  return { type: "excalidraw", version: 2, source: "poli-track-newsroom", elements: [], appState: {}, files: {} };
}

export function sceneForStorage(draft: DiagramDraft): StoredScene {
  const serialized = JSON.parse(serializeAsJSON(draft.elements, draft.appState, draft.files, "database")) as StoredScene;
  if (serialized.elements.some((element) => element.type === "embeddable")) {
    throw new Error("Embedded web content is not permitted in investigation diagrams.");
  }
  for (const element of serialized.elements) {
    if (element.type !== "image") continue;
    const reference = parseDiagramInternalLink(element.link);
    if (reference?.target_type !== "evidence" || !element.fileId || !draft.files[element.fileId]) {
      throw new Error("Every image must be a loaded, verified evidence attachment.");
    }
  }
  const elements = serialized.elements.map((element) => {
    if (!element.link) return element;
    const link = safeDiagramLink(element.link);
    return link ? { ...element, link } : { ...element, link: null };
  }) as readonly ExcalidrawElement[];
  return { ...serialized, source: "poli-track-newsroom", elements, files: {} };
}
