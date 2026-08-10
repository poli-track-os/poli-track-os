import { type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Download, ImageOff, Plus, Save, ShieldAlert } from "lucide-react";
import { Excalidraw, convertToExcalidrawElements, exportToBlob, exportToSvg } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { createIdempotencyKey, newsroomAction } from "@/lib/newsroom-api";
import { emptyScene, sceneForStorage, type DiagramDraft, type StoredScene } from "@/lib/newsroom-diagram";
import { createEvidenceImageAttachment, hydrateEvidenceImageFiles } from "@/lib/newsroom-diagram-images";
import { diagramReferences, newsroomPathForDiagramLink, safeDiagramFilename, safeDiagramLink } from "@/lib/newsroom-diagram-policy";
import { uploadServerSearchableEvidence } from "@/lib/newsroom-evidence";

type Investigation = {
  id: string;
  title: string;
  encryption_mode: "server_searchable" | "end_to_end";
  membership: { role: "owner" | "editor" | "reviewer" | "viewer" };
};

type DiagramSummary = {
  id: string;
  title: string;
  current_version: number;
  has_conflicts: boolean;
  updated_at: string;
};

type Diagram = DiagramSummary & {
  investigation_id: string;
  scene: {
    version_id: string;
    version: number;
    parent_version_id?: string | null;
    is_conflict_copy: boolean;
    conflict_of_version?: number | null;
    scene_json: StoredScene | null;
    scene_ciphertext: string | null;
    scene_sha256: string;
    created_at: string;
  };
  conflicts: Array<{
    version_id: string;
    version: number;
    scene_sha256: string;
    conflict_of_version: number;
    created_by_name: string;
    created_at: string;
  }>;
};

type EvidenceImageCandidate = {
  evidence_id: string;
  evidence_version_id: string;
  version: number;
  label: string;
  media_type: "image/png" | "image/jpeg" | "image/webp";
  size_bytes: number;
  source_type: string;
  verification_state: "verified";
};

const MAX_SCENE_BYTES = 10 * 1024 * 1024;
const MAX_EXPORT_BYTES = 25 * 1024 * 1024;

export default function NewsroomCanvas() {
  return <CanvasWorkspace />;
}

function CanvasWorkspace() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [investigation, setInvestigation] = useState<Investigation | null>(null);
  const [diagrams, setDiagrams] = useState<DiagramSummary[]>([]);
  const [diagram, setDiagram] = useState<Diagram | null>(null);
  const [title, setTitle] = useState("Evidence map");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [imageCandidates, setImageCandidates] = useState<EvidenceImageCandidate[]>([]);
  const draftRef = useRef<DiagramDraft | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const hydratedVersionRef = useRef<string | null>(null);
  const selectedId = searchParams.get("diagram");

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    Promise.all([
      newsroomAction<Investigation>("investigation_get", { investigation_id: id }),
      newsroomAction<{ items: DiagramSummary[] }>("diagram_list", { investigation_id: id, limit: 100 }),
    ]).then(([caseData, list]) => {
      if (cancelled) return;
      setInvestigation(caseData);
      setDiagrams(list.items);
      if (!selectedId && list.items[0]) setSearchParams({ diagram: list.items[0].id }, { replace: true });
    }).catch((error: Error) => setMessage(error.message));
    return () => { cancelled = true; };
  }, [id, selectedId, setSearchParams]);

  useEffect(() => {
    if (!selectedId) { setDiagram(null); return; }
    setMessage("");
    newsroomAction<Diagram>("diagram_get", { diagram_id: selectedId })
      .then((loaded) => {
        setDiagram(loaded);
        draftRef.current = null;
      })
      .catch((error: Error) => setMessage(error.message));
  }, [selectedId]);

  const canEdit = investigation?.membership.role === "owner" || investigation?.membership.role === "editor";
  const e2ee = investigation?.encryption_mode === "end_to_end";
  const viewingConflict = Boolean(diagram?.scene.is_conflict_copy);

  async function loadDiagram(diagramId: string, version?: number) {
    const loaded = await newsroomAction<Diagram>("diagram_get", {
      diagram_id: diagramId, ...(version ? { version } : {}),
    });
    setDiagram(loaded);
    draftRef.current = null;
  }

  async function selectDiagramVersion(version?: number) {
    if (!diagram || busy) return;
    setBusy(true);
    setMessage("");
    try {
      await loadDiagram(diagram.id, version);
      setMessage(version
        ? `Inspecting immutable conflict copy version ${version}. Editing and export are disabled.`
        : `Returned to accepted version ${diagram.current_version}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Diagram version could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshDiagramList() {
    if (!id) return;
    const list = await newsroomAction<{ items: DiagramSummary[] }>("diagram_list", {
      investigation_id: id, limit: 100,
    });
    setDiagrams(list.items);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!id || e2ee) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await newsroomAction<{ diagram_id: string }>("diagram_create", {
        investigation_id: id,
        title: title.trim(),
        scene_json: emptyScene(),
        idempotency_key: createIdempotencyKey("diagram-create"),
      });
      setSearchParams({ diagram: result.diagram_id });
      const list = await newsroomAction<{ items: DiagramSummary[] }>("diagram_list", { investigation_id: id, limit: 100 });
      setDiagrams(list.items);
      setMessage("Canvas created with an immutable first version.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Canvas creation failed."); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!diagram || !draftRef.current || !canEdit || e2ee || viewingConflict) return;
    setBusy(true);
    setMessage("");
    try {
      const scene = sceneForStorage(draftRef.current);
      const size = new Blob([JSON.stringify(scene)]).size;
      if (size > MAX_SCENE_BYTES) throw new Error("The scene exceeds the 10 MiB version limit.");
      const result = await newsroomAction<{ version: number; conflict_copy: boolean }>("diagram_save", {
        diagram_id: diagram.id,
        expected_version: diagram.current_version,
        scene_json: scene,
        references: diagramReferences(scene.elements),
        idempotency_key: createIdempotencyKey("diagram-save"),
      });
      if (result.conflict_copy) {
        await Promise.all([loadDiagram(diagram.id), refreshDiagramList()]);
        setMessage("A newer accepted version exists. Your work was preserved as an immutable conflict copy; inspect it before merging.");
      } else {
        await Promise.all([loadDiagram(diagram.id), refreshDiagramList()]);
        setMessage(`Saved version ${result.version}.`);
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Save failed."); }
    finally { setBusy(false); }
  }

  async function exportDiagram(format: "png" | "svg") {
    const scene = diagram?.scene.scene_json;
    if (!diagram || !scene || e2ee || viewingConflict) return;
    setBusy(true);
    setMessage("");
    try {
      const elements = scene.elements.filter((element) => !element.isDeleted);
      const hydratedFiles = await hydrateEvidenceImageFiles(scene);
      const files = Object.fromEntries(hydratedFiles.map((file) => [file.id, file])) as BinaryFiles;
      let blob: Blob;
      if (format === "png") {
        blob = await exportToBlob({ elements, appState: scene.appState, files, mimeType: "image/png", maxWidthOrHeight: 8192 });
      } else {
        const svg = await exportToSvg({ elements, appState: scene.appState, files, renderEmbeddables: false });
        blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
      }
      if (blob.size > MAX_EXPORT_BYTES) throw new Error("The rendered derivative exceeds the 25 MiB browser export limit.");
      const exportSha256 = await sha256Blob(blob);
      const receipt = await newsroomAction<{ job_id: string }>("diagram_export", {
        diagram_id: diagram.id, format,
        expected_version: diagram.scene.version,
        expected_scene_sha256: diagram.scene.scene_sha256,
        idempotency_key: createIdempotencyKey("diagram-export"),
      });
      await newsroomAction("diagram_export_complete", {
        job_id: receipt.job_id, export_sha256: exportSha256, size_bytes: blob.size,
        idempotency_key: createIdempotencyKey("diagram-export-complete"),
      });
      downloadBlob(blob, `${safeDiagramFilename(diagram.title)}.${format}`);
      setMessage(`Downloaded saved version ${diagram.scene.version}; provenance job ${receipt.job_id} records ${exportSha256.slice(0, 12)}….`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Export failed."); }
    finally { setBusy(false); }
  }

  function blockRawImageDrag(event: DragEvent<HTMLDivElement>) {
    if (event.dataTransfer.types.includes("Files")) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  async function ingestDroppedImage(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!id || !canEdit || e2ee || busy) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length !== 1 || !["image/png", "image/jpeg", "image/webp"].includes(files[0].type)
        || files[0].size < 1 || files[0].size > 10 * 1024 * 1024) {
      setMessage("Drop exactly one PNG, JPEG, or WebP image no larger than 10 MiB.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await uploadServerSearchableEvidence({
        investigationId: id, file: files[0], label: files[0].name,
        sensitivity: "restricted", redistributionPolicy: "forbidden",
        retentionPolicy: "retain-until-case-review", sourceType: "other",
      });
      setMessage(`Image evidence is quarantined in job ${result.job_id}. Refresh verified images after the worker approves it.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Image evidence upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshImageCandidates() {
    if (!id || e2ee || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await newsroomAction<{ items: EvidenceImageCandidate[] }>("diagram_image_candidates", {
        investigation_id: id, limit: 50,
      });
      setImageCandidates(result.items);
      setMessage(result.items.length ? `Loaded ${result.items.length} verified evidence image${result.items.length === 1 ? "" : "s"}.` : "No verified image evidence is ready to attach.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Verified images could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  async function attachEvidenceImage(candidate: EvidenceImageCandidate) {
    const api = apiRef.current;
    if (!api || !canEdit || e2ee || viewingConflict || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const attachment = await createEvidenceImageAttachment(candidate.evidence_version_id);
      const element = convertToExcalidrawElements([attachment.element], { regenerateIds: true });
      api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), ...element] });
      // Excalidraw only populates its image cache for files referenced by the
      // current scene, so register the element before adding its verified file.
      api.addFiles([attachment.file]);
      setMessage(`Attached verified evidence “${candidate.label}”. Save a new immutable version to persist its reference.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Verified image attachment failed.");
    } finally {
      setBusy(false);
    }
  }

  async function hydrateCanvasImages(api: ExcalidrawImperativeAPI, loaded: Diagram) {
    if (!loaded.scene.scene_json || hydratedVersionRef.current === loaded.scene.version_id) return;
    hydratedVersionRef.current = loaded.scene.version_id;
    try {
      const files = await hydrateEvidenceImageFiles(loaded.scene.scene_json);
      if (files.length) api.addFiles(files);
    } catch (error) {
      hydratedVersionRef.current = null;
      setMessage(error instanceof Error ? error.message : "Evidence images could not be hydrated.");
    }
  }

  if (!id) return <div className="container py-8">Missing investigation ID.</div>;
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="brutalist-border-b bg-card">
        <div className="container flex flex-wrap items-center justify-between gap-3 py-3">
          <div><Link className="font-mono text-sm font-extrabold" to={`/newsroom/investigations/${id}/evidence`}>← {investigation?.title ?? "INVESTIGATION"}</Link><h1 className="text-lg">VISUAL WORKSPACE</h1></div>
          <div className="flex flex-wrap gap-2">
            <button className="brutalist-border px-3 py-2 font-mono text-xs disabled:opacity-40" disabled={busy || !diagram || e2ee || viewingConflict} onClick={() => void exportDiagram("svg")} title="Export the exact accepted saved version"><Download className="mr-1 inline h-3 w-3" />SAVED SVG</button>
            <button className="brutalist-border px-3 py-2 font-mono text-xs disabled:opacity-40" disabled={busy || !diagram || e2ee || viewingConflict} onClick={() => void exportDiagram("png")} title="Export the exact accepted saved version"><Download className="mr-1 inline h-3 w-3" />SAVED PNG</button>
            <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground disabled:opacity-40" disabled={busy || !diagram || !canEdit || e2ee || viewingConflict} onClick={() => void save()}><Save className="mr-1 inline h-3 w-3" />SAVE VERSION</button>
          </div>
        </div>
      </header>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[260px_1fr]">
        <aside className="brutalist-border-b space-y-4 bg-card p-4 lg:border-b-0 lg:border-r-2">
          <form className="space-y-2" onSubmit={create}>
            <label className="block font-mono text-[10px] font-bold">NEW CANVAS<input className="mt-1 w-full brutalist-border bg-background p-2 font-sans text-xs font-normal" maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            <button className="brutalist-border w-full px-2 py-1.5 font-mono text-xs disabled:opacity-40" disabled={!canEdit || e2ee || busy || !title.trim()} type="submit"><Plus className="mr-1 inline h-3 w-3" />CREATE</button>
          </form>
          <nav className="space-y-1">
            <h2 className="font-mono text-[10px] text-muted-foreground">CANVASES</h2>
            {diagrams.map((item) => <button key={item.id} className={`w-full brutalist-border p-2 text-left text-xs ${selectedId === item.id ? "bg-primary text-primary-foreground" : "bg-background"}`} onClick={() => setSearchParams({ diagram: item.id })}><span className="block font-bold">{item.title}</span><span className="font-mono text-[9px]">V{item.current_version}{item.has_conflicts ? " · CONFLICT" : ""}</span></button>)}
          </nav>
          {diagram?.conflicts.length ? <section className="space-y-1">
            <h2 className="font-mono text-[10px] text-muted-foreground">IMMUTABLE CONFLICT COPIES</h2>
            {diagram.conflicts.map((conflict) => <button key={conflict.version_id} className="w-full brutalist-border bg-background p-2 text-left text-[10px] disabled:opacity-40" disabled={busy} onClick={() => void selectDiagramVersion(conflict.version)} type="button"><span className="block font-bold">VERSION {conflict.version} · BASE {conflict.conflict_of_version}</span><span>{conflict.created_by_name}</span></button>)}
            {viewingConflict && <button className="w-full brutalist-border bg-primary p-2 font-mono text-[10px] text-primary-foreground disabled:opacity-40" disabled={busy} onClick={() => void selectDiagramVersion()} type="button">RETURN TO ACCEPTED VERSION</button>}
          </section> : null}
          <div className="brutalist-border p-3 text-[11px] text-muted-foreground"><ImageOff className="mb-2 h-4 w-4" />Images are accepted only through verified evidence ingestion. External embeds, arbitrary iframes, scripts, cloud collaboration, and telemetry are disabled.</div>
          {!e2ee && <section className="space-y-2">
            <button className="brutalist-border w-full px-2 py-1.5 font-mono text-[10px] disabled:opacity-40" disabled={busy} onClick={() => void refreshImageCandidates()} type="button">REFRESH VERIFIED IMAGES</button>
            {imageCandidates.map((candidate) => <button className="brutalist-border w-full bg-background p-2 text-left text-[10px] disabled:opacity-40" disabled={busy || !canEdit || viewingConflict} key={candidate.evidence_version_id} onClick={() => void attachEvidenceImage(candidate)} type="button"><span className="block font-bold">ATTACH · {candidate.label}</span><span>{candidate.media_type} · V{candidate.version}</span></button>)}
          </section>}
        </aside>
        <main className="relative min-h-[70vh] overflow-hidden">
          {e2ee ? (
            <div className="m-6 max-w-xl brutalist-border p-5"><ShieldAlert className="mb-3 h-6 w-6" /><h2 className="font-mono text-sm">OPEN IN THE LOCAL COMPANION</h2><p className="mt-2 text-xs text-muted-foreground">E2EE scene JSON, embedded evidence, fonts, local search, and exports stay encrypted from this server. The ordinary browser UI never receives the plaintext.</p></div>
          ) : diagram?.scene.scene_json ? (
            <div className="h-full min-h-[70vh]" onDragOverCapture={blockRawImageDrag} onDropCapture={(event) => void ingestDroppedImage(event)}>
              <Excalidraw
                key={diagram.scene.version_id}
                initialData={diagram.scene.scene_json}
                excalidrawAPI={(api) => {
                  apiRef.current = api;
                  void hydrateCanvasImages(api, diagram);
                }}
                onChange={(elements, appState, files) => {
                  if (!viewingConflict) draftRef.current = { elements, appState, files };
                }}
                onPaste={(data) => {
                  if (data.files?.length) { setMessage("Pasted images must enter through verified evidence ingestion."); return false; }
                  return true;
                }}
                onLinkOpen={(element, event) => {
                  event.detail.nativeEvent.preventDefault();
                  const link = safeDiagramLink(element.link);
                  const internalPath = link ? newsroomPathForDiagramLink(link, id) : null;
                  if (internalPath) navigate(internalPath);
                  else if (link?.startsWith("https://")) window.open(link, "_blank", "noopener,noreferrer");
                  else setMessage("Unsafe or malformed diagram link blocked.");
                }}
                validateEmbeddable={() => false}
                isCollaborating={false}
                viewModeEnabled={!canEdit || viewingConflict}
                aiEnabled={false}
                UIOptions={{
                  tools: { image: false },
                  canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false },
                }}
              />
            </div>
          ) : <div className="m-6 text-sm text-muted-foreground">Create or choose a canvas.</div>}
        </main>
      </div>
      {message && <div role="status" className="brutalist-border-t bg-secondary px-4 py-2 text-xs">{message}</div>}
    </div>
  );
}

async function sha256Blob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
