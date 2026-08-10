import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { AlertTriangle, Boxes, Database, Network, ShieldCheck } from "lucide-react";
import PublicationWorkspace from "@/components/newsroom/PublicationWorkspace";
import { createIdempotencyKey, newsroomAction } from "@/lib/newsroom-api";
import {
  pairingInputForCompanion,
  parseDevicePairingBundle,
  parseRootRegistration,
  parseZoteroCollections,
  parseZoteroServiceRegistration,
  type PairingReceipt,
  type ZoteroCollectionRegistration,
} from "@/lib/newsroom-companion";
import { uploadServerSearchableEvidence, type EvidenceSourceType } from "@/lib/newsroom-evidence";
import { openGoogleDrivePicker, type GoogleDrivePickerSession } from "@/lib/google-drive-picker";

type InvestigationBase = {
  id: string;
  slug: string;
  title: string;
  summary?: string;
  encryption_mode: "server_searchable" | "end_to_end";
  status: string;
  version: number;
  updated_at: string;
};

type Investigation = InvestigationBase & {
  membership: {
    role: "owner" | "editor" | "reviewer" | "viewer";
    access_state: "active" | "pending_reencryption" | "revoked";
  };
  counts?: { evidence: number; notes: number; diagrams: number };
};

type InvestigationSummary = InvestigationBase & {
  role: "owner" | "editor" | "reviewer" | "viewer";
};

type InvestigationList = { items: InvestigationSummary[]; limit: number; offset: number };
type ConnectorCatalog = { connectors: Array<Record<string, unknown>> };
type EditorDevice = {
  device_id: string;
  key_id: string;
  fingerprint: string;
  status: "pending" | "active" | "revoked" | "lost";
  paired_at?: string;
  last_used_at?: string;
  created_at: string;
  active_connector_count: number;
};
type DeviceList = { items: EditorDevice[] };

const tabs = [
  ["evidence", "Evidence"], ["canvas", "Canvas"], ["graph", "Graph"],
  ["timeline", "Timeline"], ["publish", "Publish"], ["audit", "Audit"],
] as const;

export default function Newsroom() {
  return <NewsroomShell />;
}

function NewsroomShell() {
  const { id } = useParams();
  const location = useLocation();
  const [investigation, setInvestigation] = useState<Investigation | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!id) return;
    setError("");
    newsroomAction<Investigation>("investigation_get", { investigation_id: id })
      .then(setInvestigation)
      .catch((reason: Error) => setError(reason.message));
  }, [id]);

  const section = useMemo(() => location.pathname.split("/").filter(Boolean).at(-1), [location.pathname]);

  return (
    <div className="min-h-screen bg-background">
      <header className="brutalist-border-b bg-card">
        <div className="container flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <Link className="font-mono text-base font-extrabold" to="/newsroom/investigations">POLI·TRACK / PRIVATE NEWSROOM</Link>
            <p className="font-mono text-[10px] text-muted-foreground">NAMED EDITORS · MFA · EVIDENCE-BOUND PUBLICATION</p>
          </div>
          <nav className="flex flex-wrap gap-2 font-mono text-[11px]">
            <Link className="brutalist-border px-2 py-1" to="/newsroom/investigations">CASES</Link>
            <Link className="brutalist-border px-2 py-1" to="/newsroom/connectors">CONNECTORS</Link>
            <Link className="brutalist-border px-2 py-1" to="/newsroom/node">BECOME A NODE</Link>
            <Link className="brutalist-border px-2 py-1" to="/newsroom/tips">TIPS / SECUREDROP</Link>
          </nav>
        </div>
      </header>

      {id && investigation && (
        <div className="brutalist-border-b bg-secondary/50">
          <div className="container py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h1 className="text-lg">{investigation.title}</h1>
              <span className="evidence-tag">{investigation.encryption_mode === "end_to_end" ? "E2EE · LOCAL ONLY" : "SERVER SEARCHABLE"}</span>
            </div>
            <nav className="mt-3 flex flex-wrap gap-1">
              {tabs.map(([path, label]) => (
                <Link key={path} className={`brutalist-border px-3 py-1.5 font-mono text-xs ${section === path ? "bg-primary text-primary-foreground" : "bg-background"}`} to={`/newsroom/investigations/${id}/${path}`}>
                  {label.toUpperCase()}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      )}

      {error && <div role="alert" className="container mt-5 brutalist-border border-destructive p-3 text-sm text-destructive">{error}</div>}
      {!id && location.pathname === "/newsroom/investigations" && <InvestigationIndex />}
      {!id && section === "connectors" && <ConnectorIndex />}
      {!id && section === "node" && <NodePage />}
      {!id && section === "tips" && <TipsPage />}
      {!id && section === "editors" && <EditorAdminPage />}
      {id && investigation && section === "evidence" && <EvidenceWorkspace investigation={investigation} />}
      {id && investigation && (section === "graph" || section === "timeline") && <AnalysisWorkspace investigation={investigation} section={section} />}
      {id && investigation && section === "publish" && <PublicationWorkspace investigation={investigation} />}
      {id && investigation && section === "audit" && <AuditWorkspace investigation={investigation} />}
    </div>
  );
}

function InvestigationIndex() {
  const navigate = useNavigate();
  const [items, setItems] = useState<InvestigationSummary[]>([]);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [mode, setMode] = useState<Investigation["encryption_mode"]>("server_searchable");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => newsroomAction<InvestigationList>("investigation_list", { limit: 50, offset: 0 })
    .then((result) => setItems(result.items))
    .catch((error: Error) => setMessage(error.message));

  useEffect(() => { void load(); }, []);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const slug = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
    try {
      const result = await newsroomAction<{ investigation_id: string }>("investigation_create", {
        title, slug, summary, encryption_mode: mode, idempotency_key: createIdempotencyKey("case-create"),
      });
      navigate(`/newsroom/investigations/${result.investigation_id}/evidence`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Creation failed.");
      setBusy(false);
    }
  }

  return (
    <main className="container py-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl">INVESTIGATIONS</h1><p className="text-xs text-muted-foreground">Private workspaces never enter public node releases.</p></div>
        <Link className="brutalist-border px-3 py-2 font-mono text-xs" to="/newsroom/admin/editors">EDITOR ADMIN</Link>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
        <section className="grid content-start gap-3 sm:grid-cols-2">
          {items.map((item) => (
            <Link key={item.id} to={`/newsroom/investigations/${item.id}/evidence`} className="brutalist-border bg-card p-4 transition-colors hover:bg-secondary">
              <div className="mb-2 flex items-start justify-between gap-3"><h2 className="text-base">{item.title}</h2><span className="font-mono text-[10px]">{item.role?.toUpperCase()}</span></div>
              <p className="line-clamp-3 text-xs text-muted-foreground">{item.summary || "No summary yet."}</p>
              <div className="mt-3 flex justify-between font-mono text-[10px]"><span>{item.encryption_mode === "end_to_end" ? "E2EE" : "SEARCHABLE"}</span><span>V{item.version}</span></div>
            </Link>
          ))}
          {!items.length && <div className="brutalist-border p-5 text-sm text-muted-foreground">No authorized investigations.</div>}
        </section>
        <form className="brutalist-border h-fit space-y-3 bg-card p-4" onSubmit={create}>
          <h2 className="font-mono text-sm">CREATE CASE</h2>
          <Input label="TITLE" value={title} onChange={setTitle} required />
          <label className="block text-xs font-mono font-bold">SUMMARY<textarea className="mt-1 min-h-24 w-full brutalist-border bg-background p-2 font-sans font-normal" maxLength={4000} value={summary} onChange={(event) => setSummary(event.target.value)} /></label>
          <label className="block text-xs font-mono font-bold">ENCRYPTION MODE<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" value={mode} onChange={(event) => setMode(event.target.value as Investigation["encryption_mode"])}><option value="server_searchable">Server-searchable (KMS)</option><option value="end_to_end">End-to-end (local companion)</option></select></label>
          <p className="text-[11px] text-muted-foreground">The encryption mode is permanent. E2EE search, OCR, diagrams, and exports run only on paired devices.</p>
          <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50" disabled={busy || title.length < 2} type="submit">CREATE</button>
          {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
        </form>
      </div>
    </main>
  );
}

function EvidenceWorkspace({ investigation }: { investigation: Investigation }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [sourceType, setSourceType] = useState<EvidenceSourceType>("official_filing");
  const [busy, setBusy] = useState(false);

  async function search(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    try {
      const result = await newsroomAction<{ items: Array<Record<string, unknown>> }>("evidence_search", { investigation_id: investigation.id, query, limit: 20 });
      setItems(result.items);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Search failed."); }
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await uploadServerSearchableEvidence({
        investigationId: investigation.id,
        file,
        label,
        sensitivity: "restricted",
        redistributionPolicy: "forbidden",
        retentionPolicy: "retain-until-case-review",
        sourceType,
        sourceUri: sourceUri || undefined,
      });
      setMessage(`Encrypted evidence is quarantined for verification. Job ${result.job_id}.`);
      setFile(null);
      setLabel("");
      setSourceUri("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Evidence upload failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Workspace title="EVIDENCE" description="Immutable encrypted artifacts, exact locators, annotations, and verification state.">
      {investigation.encryption_mode === "end_to_end" ? (
        <SafetyNotice title="LOCAL COMPANION REQUIRED">The server stores ciphertext and non-sensitive metadata only. Search, OCR, decryption, and evidence-linked image handling must run on a paired device.</SafetyNotice>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <form className="brutalist-border space-y-3 bg-card p-4" onSubmit={upload}>
            <h3 className="font-mono text-xs font-bold">ENCRYPT AND QUARANTINE EVIDENCE</h3>
            <Input label="LABEL" value={label} onChange={setLabel} required />
            <label className="block text-xs font-mono font-bold">FILE<input className="mt-1 block w-full text-xs font-normal" type="file" required accept="text/plain,text/markdown,text/csv,application/json,application/pdf,image/png,image/jpeg,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
            <label className="block text-xs font-mono font-bold">SOURCE TYPE<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" value={sourceType} onChange={(event) => setSourceType(event.target.value as EvidenceSourceType)}><option value="official_registry">Official registry</option><option value="official_filing">Official filing</option><option value="parliamentary_declaration">Parliamentary declaration</option><option value="lobby_register">Lobby register</option><option value="procurement_register">Procurement register</option><option value="court_record">Court record</option><option value="sanctions_register">Sanctions register</option><option value="reputable_secondary">Reputable secondary</option><option value="other">Other</option></select></label>
            <Input label="HTTPS SOURCE URI (OPTIONAL)" value={sourceUri} onChange={setSourceUri} />
            <p className="text-[11px] text-muted-foreground">The browser encrypts up to 50 MiB locally. Larger files require the companion. Uploads remain restricted and non-redistributable by default.</p>
            <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50" disabled={busy || !file || !label} type="submit">{busy ? "ENCRYPTING…" : "ENCRYPT + UPLOAD"}</button>
          </form>
          <form className="flex h-fit gap-2" onSubmit={search}><input className="min-w-0 flex-1 brutalist-border bg-background p-2 text-sm" minLength={2} maxLength={500} placeholder="Search verified extracted evidence" value={query} onChange={(event) => setQuery(event.target.value)} /><button className="brutalist-border bg-primary px-4 font-mono text-xs text-primary-foreground" type="submit">SEARCH</button></form>
        </div>
      )}
      <SafetyNotice title="CONTROLLED INGESTION">Raw bytes never pass through MCP or the newsroom Edge Function. Server-searchable files use a one-use Vault data key, direct private-storage upload, and independent malware/MIME/hash verification before retrieval or search.</SafetyNotice>
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      <div className="space-y-2">{items.map((item, index) => <pre key={String(item.chunk_id ?? index)} className="brutalist-border overflow-x-auto whitespace-pre-wrap p-3 text-xs">{JSON.stringify(item, null, 2)}</pre>)}</div>
    </Workspace>
  );
}

function AnalysisWorkspace({ investigation, section }: { investigation: Investigation; section: string }) {
  const [receipt, setReceipt] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState("");
  const tool = section === "timeline" ? "case_timeline_build" : "case_graph_trace";
  async function run() {
    setMessage("");
    try {
      setReceipt(await newsroomAction(tool, { investigation_id: investigation.id, input: { maximum_depth: 3, maximum_edges: 500 }, idempotency_key: createIdempotencyKey(tool) }));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Analysis failed."); }
  }
  return (
    <Workspace title={section.toUpperCase()} description="Bounded analysis over evidence and case-local assertions.">
      {investigation.encryption_mode === "end_to_end" ? <SafetyNotice title="LOCAL ONLY">This E2EE analysis runs through the paired companion and never sends plaintext to the server.</SafetyNotice> : <button className="brutalist-border bg-primary px-4 py-2 font-mono text-xs text-primary-foreground" onClick={run}>CREATE BOUNDED JOB</button>}
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      {receipt && <pre className="brutalist-border p-3 text-xs">{JSON.stringify(receipt, null, 2)}</pre>}
    </Workspace>
  );
}

function AuditWorkspace({ investigation }: { investigation: Investigation }) {
  return (
    <Workspace title="AUDIT" description="Append-only per-investigation events with chained hashes.">
      <div className="grid gap-3 sm:grid-cols-3">
        <Metric label="EVIDENCE" value={investigation.counts?.evidence ?? 0} />
        <Metric label="NOTES" value={investigation.counts?.notes ?? 0} />
        <Metric label="DIAGRAMS" value={investigation.counts?.diagrams ?? 0} />
      </div>
      <SafetyNotice title="CHAIN VERIFICATION">Audit payloads are hashed and chained in transaction with state changes. Public releases carry transparency roots without private event payloads.</SafetyNotice>
    </Workspace>
  );
}

function ConnectorIndex() {
  const location = useLocation();
  const [catalog, setCatalog] = useState<ConnectorCatalog | null>(null);
  const [devices, setDevices] = useState<EditorDevice[]>([]);
  const [investigations, setInvestigations] = useState<InvestigationSummary[]>([]);
  const [message, setMessage] = useState("");
  const loadDevices = useCallback(() => newsroomAction<DeviceList>("device_list", {})
    .then((result) => setDevices(result.items)), []);
  useEffect(() => {
    void newsroomAction<ConnectorCatalog>("connector_list", {}).then(setCatalog)
      .catch((error: Error) => setMessage(error.message));
    void newsroomAction<InvestigationList>("investigation_list", { limit: 100, offset: 0 })
      .then((result) => setInvestigations(result.items))
      .catch((error: Error) => setMessage(error.message));
    void loadDevices().catch((error: Error) => setMessage(error.message));
  }, [loadDevices]);
  const cards = [
    ["GOOGLE DRIVE", "Per-file drive.file grants, Google Picker, PKCE; push only to app-created folders."],
    ["OBSIDIAN", "Paired companion; one opaque vault root; no traversal, symlinks, hidden paths, or .obsidian access."],
    ["ZOTERO", "Loopback Web API v3; selected collections; provider versions and conflicts retained."],
  ];
  async function revoke(deviceId: string) {
    if (!window.confirm("Revoke this device, its connectors, and any running local jobs?")) return;
    setMessage("");
    try {
      await newsroomAction("device_revoke", {
        device_id: deviceId, idempotency_key: createIdempotencyKey("device-revoke"),
      });
      await loadDevices();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Device revocation failed.");
    }
  }
  return (
    <Workspace title="CONNECTORS" description="Plan-first, reversible pull/push synchronization. Originals and deletions are never propagated.">
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      <div className="grid gap-3 md:grid-cols-3">{cards.map(([title, body], index) => <div className="brutalist-border bg-card p-4" key={title}><Boxes className="mb-3 h-5 w-5" /><h2 className="font-mono text-sm">{title}</h2><p className="mt-2 text-xs text-muted-foreground">{body}</p><p className="mt-3 font-mono text-[10px]">{catalog?.connectors[index] ? "AVAILABLE" : "CHECKING…"}</p></div>)}</div>
      <SafetyNotice title="HANDSHAKE">Every run is bound to a stable plan hash, explicit confirmation, idempotency key, exact permissions, byte estimate, and authorization-owned job receipt.</SafetyNotice>
      <div className="grid gap-5 xl:grid-cols-2">
        <PairDeviceForm onPaired={() => loadDevices().catch((error: Error) => setMessage(error.message))} />
        <AuthorizeObsidianForm devices={devices} investigations={investigations} />
        <AuthorizeZoteroForm devices={devices} investigations={investigations} />
        <AuthorizeGoogleDriveForm investigations={investigations} callbackSearch={location.search} />
      </div>
      <section className="brutalist-border space-y-3 bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-mono text-sm">PAIRED DEVICES</h2>
          <button className="brutalist-border px-3 py-1 font-mono text-xs" type="button" onClick={() => loadDevices().catch((error: Error) => setMessage(error.message))}>REFRESH</button>
        </div>
        {!devices.length && <p className="text-xs text-muted-foreground">No devices registered.</p>}
        {devices.map((device) => (
          <div className="brutalist-border flex flex-wrap items-center justify-between gap-3 p-3" key={device.device_id}>
            <div className="min-w-0"><p className="font-mono text-xs font-bold">{device.key_id}</p><p className="break-all font-mono text-[10px] text-muted-foreground">{device.fingerprint}</p><p className="mt-1 font-mono text-[10px]">{device.status.toUpperCase()} · {device.active_connector_count} CONNECTORS</p></div>
            {device.status !== "revoked" && <button className="brutalist-border border-destructive px-3 py-1 font-mono text-xs text-destructive" type="button" onClick={() => void revoke(device.device_id)}>REVOKE</button>}
          </div>
        ))}
      </section>
    </Workspace>
  );
}

function AuthorizeGoogleDriveForm({
  investigations,
  callbackSearch,
}: {
  investigations: InvestigationSummary[];
  callbackSearch: string;
}) {
  const navigate = useNavigate();
  const writableInvestigations = investigations.filter((item) =>
    (item.role === "owner" || item.role === "editor") && item.encryption_mode === "server_searchable");
  const callback = useMemo(() => {
    const params = new URLSearchParams(callbackSearch);
    const connectorId = params.get("drive_connector") ?? "";
    const status = params.get("drive_status") ?? "";
    return {
      connectorId: /^[0-9a-f-]{36}$/.test(connectorId) ? connectorId : "",
      status: status === "select" || status === "error" ? status : "",
    };
  }, [callbackSearch]);
  const [investigationId, setInvestigationId] = useState("");
  const [displayName, setDisplayName] = useState("Selected Google Drive files");
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const [connectorId, setConnectorId] = useState(callback.connectorId);
  const [message, setMessage] = useState(callback.status === "error"
    ? "Google authorization did not complete. Start a new one-use handshake."
    : "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (callback.connectorId) setConnectorId(callback.connectorId);
  }, [callback.connectorId]);

  async function authorize(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setAuthorizationUrl("");
    try {
      const result = await newsroomAction<Record<string, unknown>>("connector_authorize", {
        investigation_id: investigationId,
        connector_type: "google_drive",
        execution_mode: "server",
        display_name: displayName,
        selected_remote_ids: [],
        idempotency_key: createIdempotencyKey("drive-authorize"),
      });
      const candidate = typeof result.authorization_url === "string" ? new URL(result.authorization_url) : null;
      if (!candidate || candidate.origin !== "https://accounts.google.com"
          || candidate.pathname !== "/o/oauth2/v2/auth"
          || candidate.searchParams.get("scope") !== "https://www.googleapis.com/auth/drive.file"
          || result.picker_required !== true || typeof result.connector_id !== "string") {
        throw new Error("INVALID_GOOGLE_DRIVE_AUTHORIZATION_RECEIPT");
      }
      setConnectorId(result.connector_id);
      setAuthorizationUrl(candidate.toString());
      setMessage("The one-use Google authorization is ready. Continue, then return here to select exact files.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Google Drive authorization failed.");
    } finally {
      setBusy(false);
    }
  }

  async function selectFiles() {
    if (!connectorId) return;
    setBusy(true);
    setMessage("");
    try {
      const session = await newsroomAction<GoogleDrivePickerSession>("connector_picker_session", {
        connector_id: connectorId,
      });
      const selectedRemoteIds = await openGoogleDrivePicker(session);
      if (selectedRemoteIds.length === 0) {
        setMessage("No files were selected; the pending connector remains inactive.");
        return;
      }
      const result = await newsroomAction<{ selected_remote_count: number }>("connector_selection_complete", {
        connector_id: connectorId,
        selected_remote_ids: selectedRemoteIds,
      });
      setAuthorizationUrl("");
      setMessage(`Drive is active for exactly ${result.selected_remote_count} selected files.`);
      navigate("/newsroom/connectors", { replace: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Google Picker selection failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="brutalist-border space-y-3 bg-card p-4" onSubmit={authorize}>
      <h2 className="font-mono text-sm">4 · AUTHORIZE GOOGLE DRIVE FILES</h2>
      <p className="text-xs text-muted-foreground">The server generates S256 PKCE and requests only <code>drive.file</code>. Google Picker grants access to the files you explicitly choose. Tokens remain in Vault; this page receives only a short-lived Picker session.</p>
      <label className="block font-mono text-xs font-bold">INVESTIGATION<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" required value={investigationId} onChange={(event) => setInvestigationId(event.target.value)}><option value="">Select…</option>{writableInvestigations.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <Input label="DISPLAY NAME" value={displayName} onChange={setDisplayName} required />
      <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={busy || !investigationId || !displayName} type="submit">START ONE-USE GOOGLE HANDSHAKE</button>
      {authorizationUrl && <a className="block w-fit brutalist-border px-3 py-2 font-mono text-xs" href={authorizationUrl} rel="noreferrer">CONTINUE WITH GOOGLE</a>}
      {callback.status === "select" && connectorId && <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={busy} type="button" onClick={() => void selectFiles()}>SELECT EXACT FILES WITH GOOGLE PICKER</button>}
      {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
    </form>
  );
}

function PairDeviceForm({ onPaired }: { onPaired: () => void }) {
  const [bundleText, setBundleText] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [receipt, setReceipt] = useState<PairingReceipt | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => {
    if (!bundleText.trim()) return null;
    try { return { bundle: parseDevicePairingBundle(bundleText), error: "" }; }
    catch (error) { return { bundle: null, error: error instanceof Error ? error.message : "INVALID_DEVICE_PAIRING_BUNDLE" }; }
  }, [bundleText]);
  const suffix = parsed?.bundle?.fingerprint.slice(-12) ?? "";
  const configuredUrl = window.POLI_TRACK_RUNTIME_CONFIG?.supabaseUrl || import.meta.env.VITE_SUPABASE_URL;
  let endpoint = "https://YOUR-SUPABASE/functions/v1/companion";
  try {
    if (configuredUrl) endpoint = new URL("/functions/v1/companion", configuredUrl).toString();
  } catch {
    // The shared Supabase client reports invalid deployment configuration. Keep
    // this help text inert rather than crashing the connector workspace.
  }

  async function begin(event: FormEvent) {
    event.preventDefault();
    if (!parsed?.bundle || confirmation !== suffix) return;
    setBusy(true);
    setMessage("");
    setReceipt(null);
    try {
      const result = await newsroomAction<PairingReceipt>("device_pairing_begin", {
        ...parsed.bundle, idempotency_key: createIdempotencyKey("device-pair"),
      });
      if (result.fingerprint !== parsed.bundle.fingerprint
          || !/^[0-9a-f-]{36}$/.test(result.device_id)
          || !/^[0-9a-f]{64}$/.test(result.pairing_code)
          || Number.isNaN(Date.parse(result.expires_at)) || Date.parse(result.expires_at) <= Date.now()) {
        throw new Error("INVALID_PAIRING_RECEIPT");
      }
      setReceipt(result);
      onPaired();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Device pairing failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="brutalist-border space-y-3 bg-card p-4" onSubmit={begin}>
      <h2 className="font-mono text-sm">1 · PAIR LOCAL COMPANION</h2>
      <p className="text-xs text-muted-foreground">Run <code>npm --prefix companion start -- init --state-dir /private/path</code>, then paste its single public JSON line here. Private keys are rejected.</p>
      <label className="block font-mono text-xs font-bold">PUBLIC DEVICE BUNDLE<textarea className="mt-1 min-h-28 w-full brutalist-border bg-background p-2 font-mono text-[11px] font-normal" maxLength={4096} value={bundleText} onChange={(event) => { setBundleText(event.target.value); setReceipt(null); }} /></label>
      {parsed?.error && <p role="alert" className="text-xs text-destructive">{parsed.error}</p>}
      {parsed?.bundle && <div className="brutalist-border bg-background p-3"><p className="font-mono text-[10px]">CONFIRM THIS FINGERPRINT ON THE LOCAL DEVICE</p><p className="mt-1 break-all font-mono text-xs">{parsed.bundle.fingerprint}</p><Input label={`TYPE FINAL 12 CHARACTERS (${suffix})`} value={confirmation} onChange={setConfirmation} required /></div>}
      <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={busy || !parsed?.bundle || confirmation !== suffix} type="submit">ISSUE ONE-USE PAIRING CODE</button>
      {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
      {receipt && <div className="brutalist-border space-y-2 border-destructive p-3"><p className="font-mono text-xs font-bold text-destructive">ONE USE · EXPIRES {new Date(receipt.expires_at).toLocaleString()}</p><p className="text-xs">Pipe this exact JSON to the companion. It cannot be retrieved again after this response.</p><pre className="overflow-x-auto bg-background p-2 text-[10px]">{pairingInputForCompanion(receipt)}</pre><pre className="overflow-x-auto bg-background p-2 text-[10px]">npm --prefix companion start -- pair --state-dir /private/path --endpoint {endpoint}</pre></div>}
    </form>
  );
}

function AuthorizeObsidianForm({ devices, investigations }: { devices: EditorDevice[]; investigations: InvestigationSummary[] }) {
  const activeDevices = devices.filter((device) => device.status === "active");
  const writableInvestigations = investigations.filter((item) =>
    (item.role === "owner" || item.role === "editor") && item.encryption_mode === "server_searchable");
  const [investigationId, setInvestigationId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [displayName, setDisplayName] = useState("Reporting Vault");
  const [rootBundle, setRootBundle] = useState("");
  const [receipt, setReceipt] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function authorize(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setReceipt(null);
    try {
      const localRootId = parseRootRegistration(rootBundle);
      setReceipt(await newsroomAction("connector_authorize", {
        investigation_id: investigationId, connector_type: "obsidian",
        execution_mode: "local_companion", display_name: displayName,
        local_root_id: localRootId, device_id: deviceId, selected_remote_ids: [],
        idempotency_key: createIdempotencyKey("obsidian-authorize"),
      }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Connector authorization failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="brutalist-border space-y-3 bg-card p-4" onSubmit={authorize}>
      <h2 className="font-mono text-sm">2 · AUTHORIZE OBSIDIAN ROOT</h2>
      <p className="text-xs text-muted-foreground">Run <code>add-root</code> locally and paste its public JSON line. Only the opaque root ID reaches the server; the filesystem path stays on the device.</p>
      <label className="block font-mono text-xs font-bold">INVESTIGATION<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" required value={investigationId} onChange={(event) => setInvestigationId(event.target.value)}><option value="">Select…</option>{writableInvestigations.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label className="block font-mono text-xs font-bold">ACTIVE DEVICE<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" required value={deviceId} onChange={(event) => setDeviceId(event.target.value)}><option value="">Select…</option>{activeDevices.map((device) => <option key={device.device_id} value={device.device_id}>{device.key_id} · {device.fingerprint.slice(-12)}</option>)}</select></label>
      <Input label="DISPLAY NAME" value={displayName} onChange={setDisplayName} required />
      <label className="block font-mono text-xs font-bold">PUBLIC ROOT BUNDLE OR ROOT ID<textarea className="mt-1 min-h-20 w-full brutalist-border bg-background p-2 font-mono text-[11px] font-normal" maxLength={4096} required value={rootBundle} onChange={(event) => setRootBundle(event.target.value)} /></label>
      <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={busy || !investigationId || !deviceId || !rootBundle || !displayName} type="submit">AUTHORIZE SELECTED ROOT</button>
      {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
      {receipt && <pre className="overflow-x-auto brutalist-border bg-background p-2 text-[10px]">{JSON.stringify(receipt, null, 2)}</pre>}
    </form>
  );
}

function AuthorizeZoteroForm({ devices, investigations }: { devices: EditorDevice[]; investigations: InvestigationSummary[] }) {
  const activeDevices = devices.filter((device) => device.status === "active");
  const writableInvestigations = investigations.filter((item) =>
    (item.role === "owner" || item.role === "editor") && item.encryption_mode === "server_searchable");
  const [investigationId, setInvestigationId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [displayName, setDisplayName] = useState("Selected Zotero collections");
  const [serviceBundle, setServiceBundle] = useState("");
  const [collectionBundle, setCollectionBundle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [receipt, setReceipt] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo<{ serviceId: string; collections: ZoteroCollectionRegistration[]; error: string } | null>(() => {
    if (!serviceBundle.trim() || !collectionBundle.trim()) return null;
    try {
      const serviceId = parseZoteroServiceRegistration(serviceBundle);
      return { serviceId, collections: parseZoteroCollections(collectionBundle, serviceId), error: "" };
    } catch (error) {
      return {
        serviceId: "", collections: [],
        error: error instanceof Error ? error.message : "INVALID_ZOTERO_COLLECTION_BUNDLE",
      };
    }
  }, [serviceBundle, collectionBundle]);

  function toggle(remoteId: string) {
    setSelected((current) => current.includes(remoteId)
      ? current.filter((value) => value !== remoteId)
      : current.length >= 32 ? current : [...current, remoteId].sort());
  }

  async function authorize(event: FormEvent) {
    event.preventDefault();
    if (!parsed?.serviceId || selected.length < 1 || selected.length > 32
        || selected.some((remoteId) => !parsed.collections.some((item) => item.remote_id === remoteId))) return;
    setBusy(true);
    setMessage("");
    setReceipt(null);
    try {
      setReceipt(await newsroomAction("connector_authorize", {
        investigation_id: investigationId, connector_type: "zotero",
        execution_mode: "local_companion", display_name: displayName,
        local_root_id: parsed.serviceId, device_id: deviceId,
        selected_remote_ids: selected,
        idempotency_key: createIdempotencyKey("zotero-authorize"),
      }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Zotero authorization failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="brutalist-border space-y-3 bg-card p-4" onSubmit={authorize}>
      <h2 className="font-mono text-sm">3 · AUTHORIZE ZOTERO COLLECTIONS</h2>
      <p className="text-xs text-muted-foreground">Enable the Zotero local API, run <code>add-zotero</code>, then <code>list-zotero-collections</code> with its service ID. Paste the two public JSON lines below. Write operations still require Zotero&apos;s own confirmation dialog. E2EE Zotero sync stays unavailable until encrypted local result storage is implemented.</p>
      <label className="block font-mono text-xs font-bold">INVESTIGATION<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" required value={investigationId} onChange={(event) => setInvestigationId(event.target.value)}><option value="">Select…</option>{writableInvestigations.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label className="block font-mono text-xs font-bold">ACTIVE DEVICE<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" required value={deviceId} onChange={(event) => setDeviceId(event.target.value)}><option value="">Select…</option>{activeDevices.map((device) => <option key={device.device_id} value={device.device_id}>{device.key_id} · {device.fingerprint.slice(-12)}</option>)}</select></label>
      <Input label="DISPLAY NAME" value={displayName} onChange={setDisplayName} required />
      <label className="block font-mono text-xs font-bold">PUBLIC ZOTERO SERVICE BUNDLE<textarea className="mt-1 min-h-20 w-full brutalist-border bg-background p-2 font-mono text-[11px] font-normal" maxLength={4096} required value={serviceBundle} onChange={(event) => { setServiceBundle(event.target.value); setSelected([]); }} /></label>
      <label className="block font-mono text-xs font-bold">PUBLIC COLLECTION LIST<textarea className="mt-1 min-h-24 w-full brutalist-border bg-background p-2 font-mono text-[11px] font-normal" maxLength={131072} required value={collectionBundle} onChange={(event) => { setCollectionBundle(event.target.value); setSelected([]); }} /></label>
      {parsed?.error && <p role="alert" className="text-xs text-destructive">{parsed.error}</p>}
      {parsed && !parsed.error && <fieldset className="brutalist-border max-h-64 space-y-2 overflow-y-auto p-3"><legend className="px-1 font-mono text-xs font-bold">SELECT 1–32 COLLECTIONS</legend>{parsed.collections.map((collection) => <label className="flex items-start gap-2 text-xs" key={collection.remote_id}><input type="checkbox" checked={selected.includes(collection.remote_id)} disabled={!selected.includes(collection.remote_id) && selected.length >= 32} onChange={() => toggle(collection.remote_id)} /><span><span className="font-medium">{collection.name}</span><span className="block font-mono text-[10px] text-muted-foreground">{collection.remote_id}</span></span></label>)}</fieldset>}
      <button className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground disabled:opacity-50" disabled={busy || !investigationId || !deviceId || !parsed?.serviceId || selected.length < 1 || !displayName} type="submit">AUTHORIZE SELECTED COLLECTIONS</button>
      {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
      {receipt && <pre className="overflow-x-auto brutalist-border bg-background p-2 text-[10px]">{JSON.stringify(receipt, null, 2)}</pre>}
    </form>
  );
}

function NodePage() {
  const [mode, setMode] = useState("local-archive");
  const [storage, setStorage] = useState("50GB");
  const [copied, setCopied] = useState(false);
  const command = `cd infrastructure/poli-node\n./configure.sh ${mode} ${storage}\n# Set the authenticated TUF URLs in .env, then:\ndocker compose config\ndocker compose up -d`;
  async function copyCommand() {
    try { await navigator.clipboard.writeText(command); setCopied(true); }
    catch { setCopied(false); }
  }
  return (
    <Workspace title="BECOME A NODE" description="Opt in to preserve verified public releases without receiving newsroom data.">
      <div className="grid gap-3 md:grid-cols-3">
        <Mode icon={<Network />} title="PUBLIC MIRROR">
          Joins the public IPFS DHT, so your network address is discoverable. Its query gateway stays on loopback until you put it behind HTTPS.
        </Mode>
        <Mode icon={<ShieldCheck />} title="ONION MIRROR">No public DHT announcement. Fetches through Tor/trusted gateways and exposes an onion endpoint.</Mode>
        <Mode icon={<Database />} title="LOCAL ARCHIVE">Keeps verified releases for local, LAN, or offline access without public discovery.</Mode>
      </div>
      <SafetyNotice title="PUBLIC MEANS IRREVERSIBLE">Only published records and explicitly redistributable evidence enter releases. Old P2P copies can survive corrections or takedowns; every release carries current corrections and tombstones.</SafetyNotice>
      <section className="brutalist-border space-y-3 bg-card p-4">
        <h2 className="font-mono text-sm">OPERATOR CONFIGURATION</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="font-mono text-xs font-bold">PRIVACY MODE<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" value={mode} onChange={(event) => setMode(event.target.value)}><option value="local-archive">Local archive</option><option value="onion-mirror">Onion mirror</option><option value="public-mirror">Public mirror (IP visible)</option></select></label>
          <label className="font-mono text-xs font-bold">IPFS STORAGE LIMIT<select className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" value={storage} onChange={(event) => setStorage(event.target.value)}><option value="10GB">10 GB</option><option value="50GB">50 GB</option><option value="100GB">100 GB</option><option value="500GB">500 GB</option></select></label>
        </div>
        <pre className="overflow-x-auto brutalist-border bg-background p-3 text-xs">{command}</pre>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="brutalist-border bg-primary px-3 py-2 font-mono text-xs text-primary-foreground" onClick={copyCommand}>{copied ? "COPIED" : "COPY COMMAND"}</button>
          <a className="brutalist-border px-3 py-2 font-mono text-xs" href="https://github.com/poli-track-os/poli-track-os/tree/main/infrastructure/poli-node" rel="noreferrer" target="_blank">OPEN INSTALLER</a>
        </div>
        <p className="text-[11px] text-muted-foreground">The installer generates secrets locally and refuses to download its trust root. Bandwidth shaping must be enforced by the host or provider; the Compose package does not claim a cosmetic limit.</p>
      </section>
      <p className="text-sm">The Compose package verifies threshold-rooted TUF metadata, imports into a staging schema, checks invariants, and switches only after verification. A failed update is reconciled to PostgreSQL's last committed release before the next check.</p>
    </Workspace>
  );
}

function TipsPage() {
  return <Workspace title="SECURE TIPS" description="SecureDrop is a separate operational system—not a newsroom connector."><SafetyNotice title="NO SECUREDROP MIRROR">Poli-Track never reads the Journalist API and never stores source identities, codenames, messages, counts, credentials, or raw submissions.</SafetyNotice><p className="text-sm">A dedicated SecureDrop deployment requires independent hardware, onion services, administrators, Tails journalist workstations, MFA, an air-gapped Secure Viewing Station, and an independent readiness review. Only deliberately sanitized exports may enter an E2EE investigation through the local companion.</p></Workspace>;
}

function EditorAdminPage() {
  return <Workspace title="EDITOR ADMIN" description="Owner-issued grants only."><SafetyNotice title="NO PUBLIC ENROLLMENT">Editors require a verified public name, private owner metadata, active MFA, exact scopes, predicate allowlists, expiry, quotas, and separately paired device keys. Membership can only narrow the global grant.</SafetyNotice><p className="text-sm">Enrollment remains an owner-side administrative ceremony. This browser page intentionally cannot mint principals, broaden permissions, bypass independent review, or receive provider secrets.</p></Workspace>;
}

function Workspace({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return <main className="container space-y-5 py-8"><div className="brutalist-border-b pb-3"><h1 className="text-xl">{title}</h1><p className="text-xs text-muted-foreground">{description}</p></div>{children}</main>;
}

function SafetyNotice({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="brutalist-border flex gap-3 bg-secondary/40 p-4"><AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" /><div><h3 className="font-mono text-xs">{title}</h3><div className="mt-1 text-xs text-muted-foreground">{children}</div></div></div>;
}

function Input({ label, value, onChange, required = false }: { label: string; value: string; onChange: (value: string) => void; required?: boolean }) {
  return <label className="block text-xs font-mono font-bold">{label}<input className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" maxLength={240} required={required} value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function Metric({ label, value }: { label: string; value: number }) { return <div className="brutalist-border bg-card p-4"><div className="text-2xl font-extrabold">{value}</div><div className="font-mono text-[10px]">{label}</div></div>; }
function Mode({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) { return <div className="brutalist-border bg-card p-4"><div className="mb-3 h-5 w-5">{icon}</div><h2 className="font-mono text-sm">{title}</h2><p className="mt-2 text-xs text-muted-foreground">{children}</p></div>; }
