import { describe, expect, it } from "vitest";
import { diagramReferences, newsroomPathForDiagramLink, safeDiagramFilename, safeDiagramLink } from "@/lib/newsroom-diagram-policy";
import { validateDiagramScene } from "../../supabase/functions/_shared/diagram-scene";

describe("newsroom diagram boundaries", () => {
  it("allows only HTTPS references without credentials or bounded internal provenance links", () => {
    expect(safeDiagramLink("https://registry.example/filing/42#row-7")).toBe("https://registry.example/filing/42#row-7");
    expect(safeDiagramLink("poli-track://evidence/11111111-1111-4111-8111-111111111111?locator=page-4")).toBe("poli-track://evidence/11111111-1111-4111-8111-111111111111?locator=page-4");
    expect(safeDiagramLink("javascript:alert(document.cookie)")).toBeNull();
    expect(safeDiagramLink("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeDiagramLink("https://user:secret@registry.example/filing")).toBeNull();
    expect(safeDiagramLink("http://registry.example/filing")).toBeNull();
    expect(safeDiagramLink("poli-track://evidence/------------------------------------")).toBeNull();
  });

  it("makes bounded filesystem-safe derivative names", () => {
    expect(safeDiagramFilename("  Ownership / procurement overlap  ")).toBe("Ownership-procurement-overlap");
    expect(safeDiagramFilename("../../")).toBe("diagram");
    expect(safeDiagramFilename("x".repeat(500))).toHaveLength(120);
  });

  it("routes internal evidence references without invoking an external protocol handler", () => {
    expect(newsroomPathForDiagramLink(
      "poli-track://evidence/11111111-1111-4111-8111-111111111111?locator=page-4",
      "22222222-2222-4222-8222-222222222222",
    )).toBe("/newsroom/investigations/22222222-2222-4222-8222-222222222222/evidence?evidence=11111111-1111-4111-8111-111111111111&locator=page-4");
    expect(newsroomPathForDiagramLink(
      "poli-track://evidence/11111111-1111-4111-8111-111111111111",
      "../../admin",
    )).toBeNull();
  });

  it("projects every internal element link into a deterministic version reference", () => {
    const scene = {
      type: "excalidraw", version: 2, appState: {}, files: {},
      elements: [
        { id: "evidence-image", type: "image", link: "poli-track://evidence/11111111-1111-4111-8111-111111111111", fileId: "a".repeat(40) },
        { id: "official", type: "rectangle", link: "https://registry.example/filing/42" },
        { id: "entity", type: "ellipse", link: "poli-track://entity/22222222-2222-4222-8222-222222222222?locator=row-7" },
      ],
    };
    expect(diagramReferences(scene.elements)).toEqual([
      { element_id: "evidence-image", target_type: "evidence", target_id: "11111111-1111-4111-8111-111111111111", locator: { whole_artifact: true } },
      { element_id: "entity", target_type: "entity", target_id: "22222222-2222-4222-8222-222222222222", locator: { token: "row-7" } },
    ]);
  });

  it("rejects untrusted image, iframe, file, and script-link scene submissions at the server boundary", () => {
    const base = { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} };
    expect(validateDiagramScene(base)).toEqual({ valid: true });
    expect(validateDiagramScene({ ...base, elements: [{ id: "image-1", type: "image", fileId: "a".repeat(40), link: "poli-track://evidence/11111111-1111-4111-8111-111111111111" }] })).toEqual({ valid: true });
    expect(validateDiagramScene({ ...base, elements: [{ id: "image-1", type: "image", fileId: "a".repeat(40), link: "https://example.test/unbound.png" }] })).toEqual({ valid: false, reason: "image_requires_evidence_reference" });
    expect(validateDiagramScene({ ...base, elements: [{ type: "embeddable", link: "https://example.test" }] })).toEqual({ valid: false, reason: "unsafe_element_type" });
    expect(validateDiagramScene({ ...base, elements: [{ id: "shape-1", type: "rectangle", link: "javascript:alert(1)" }] })).toEqual({ valid: false, reason: "unsafe_element_link" });
    expect(validateDiagramScene({ ...base, files: { secret: { dataURL: "data:image/png;base64,AAAA" } } })).toEqual({ valid: false, reason: "embedded_files_require_evidence_ingestion" });
    expect(validateDiagramScene({ ...base, elements: [{ type: "rectangle" }] })).toEqual({ valid: false, reason: "invalid_element_id" });
    expect(validateDiagramScene({ ...base, unexpected: "payload" })).toEqual({ valid: false, reason: "unexpected_scene_field" });
  });
});
