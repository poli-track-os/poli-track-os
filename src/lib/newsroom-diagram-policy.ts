const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const internalLinkPattern = new RegExp(`^poli-track://(entity|assertion|evidence)/(${UUID_PATTERN})(?:\\?locator=([A-Za-z0-9._~-]+))?$`, "i");
const uuidPattern = new RegExp(`^${UUID_PATTERN}$`, "i");

export type DiagramReference = {
  element_id: string;
  target_type: "entity" | "assertion" | "evidence";
  target_id: string;
  locator: { whole_artifact: true } | { token: string };
};

export function parseDiagramInternalLink(value: string | null | undefined): Omit<DiagramReference, "element_id"> | null {
  if (!value) return null;
  const match = internalLinkPattern.exec(value);
  if (!match) return null;
  const [, targetType, targetId, locator] = match;
  return {
    target_type: targetType.toLowerCase() as DiagramReference["target_type"],
    target_id: targetId.toLowerCase(),
    locator: locator ? { token: locator } : { whole_artifact: true },
  };
}

export function diagramReferences(elements: readonly { id: string; link?: string | null }[]): DiagramReference[] {
  const references: DiagramReference[] = [];
  for (const element of elements) {
    const parsed = parseDiagramInternalLink(element.link);
    if (parsed) references.push({ element_id: element.id, ...parsed });
  }
  return references;
}

export function safeDiagramLink(value: string | null | undefined): string | null {
  if (!value || value.length > 2048) return null;
  if (internalLinkPattern.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}

export function safeDiagramFilename(value: string): string {
  return value.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 120) || "diagram";
}

export function newsroomPathForDiagramLink(value: string, investigationId: string): string | null {
  const parsed = parseDiagramInternalLink(value);
  if (!parsed || !uuidPattern.test(investigationId)) return null;
  const kind = parsed.target_type;
  const objectId = parsed.target_id;
  const locator = "token" in parsed.locator ? parsed.locator.token : undefined;
  const section = kind === "evidence" ? "evidence" : "publish";
  const params = new URLSearchParams({ [kind]: objectId });
  if (locator) params.set("locator", locator);
  return `/newsroom/investigations/${investigationId}/${section}?${params}`;
}
