export type GoogleDrivePickerSession = {
  connector_id: string;
  access_token: string;
  picker_api_key: string;
  picker_app_id: string;
  scope: "https://www.googleapis.com/auth/drive.file";
};

type PickerDocument = { id?: unknown };
type PickerResponse = { action?: unknown; docs?: unknown };

type PickerNamespace = {
  Action: { PICKED: string; CANCEL: string };
  DocsView: new (viewId: unknown) => {
    setIncludeFolders(value: boolean): unknown;
    setSelectFolderEnabled(value: boolean): unknown;
  };
  Feature: { MULTISELECT_ENABLED: unknown; SUPPORT_DRIVES: unknown };
  PickerBuilder: new () => {
    addView(view: unknown): unknown;
    enableFeature(feature: unknown): unknown;
    setOAuthToken(token: string): unknown;
    setDeveloperKey(key: string): unknown;
    setAppId(appId: string): unknown;
    setOrigin(origin: string): unknown;
    setCallback(callback: (data: PickerResponse) => void): unknown;
    build(): { setVisible(value: boolean): void };
  };
  ViewId: { DOCS: unknown };
};

declare global {
  interface Window {
    gapi?: { load(name: string, callback: { callback(): void; onerror(): void; timeout: number; ontimeout(): void }): void };
    google?: { picker?: PickerNamespace };
  }
}

let loader: Promise<PickerNamespace> | undefined;

function configuredPicker(): PickerNamespace | undefined {
  return window.google?.picker;
}

export function loadGoogleDrivePicker(): Promise<PickerNamespace> {
  const configured = configuredPicker();
  if (configured) return Promise.resolve(configured);
  if (loader) return loader;
  loader = new Promise<PickerNamespace>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>('script[data-poli-google-picker="true"]');
    const loadModule = () => {
      if (!window.gapi) {
        reject(new Error("GOOGLE_DRIVE_PICKER_UNAVAILABLE"));
        return;
      }
      window.gapi.load("picker", {
        callback: () => {
          const picker = configuredPicker();
          if (picker) resolve(picker);
          else reject(new Error("GOOGLE_DRIVE_PICKER_UNAVAILABLE"));
        },
        onerror: () => reject(new Error("GOOGLE_DRIVE_PICKER_UNAVAILABLE")),
        timeout: 10_000,
        ontimeout: () => reject(new Error("GOOGLE_DRIVE_PICKER_TIMEOUT")),
      });
    };
    if (script) {
      script.addEventListener("load", loadModule, { once: true });
      script.addEventListener("error", () => reject(new Error("GOOGLE_DRIVE_PICKER_UNAVAILABLE")), { once: true });
      return;
    }
    script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.referrerPolicy = "no-referrer";
    script.dataset.poliGooglePicker = "true";
    script.addEventListener("load", loadModule, { once: true });
    script.addEventListener("error", () => reject(new Error("GOOGLE_DRIVE_PICKER_UNAVAILABLE")), { once: true });
    document.head.append(script);
  }).catch((error) => {
    loader = undefined;
    throw error;
  });
  return loader;
}

function selectedIds(data: PickerResponse): string[] {
  if (!Array.isArray(data.docs) || data.docs.length < 1 || data.docs.length > 100) {
    throw new Error("GOOGLE_DRIVE_PICKER_SELECTION_INVALID");
  }
  const ids = data.docs.map((item: PickerDocument) => item?.id);
  if (ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(id))) {
    throw new Error("GOOGLE_DRIVE_PICKER_SELECTION_INVALID");
  }
  if (new Set(ids).size !== ids.length) throw new Error("GOOGLE_DRIVE_PICKER_SELECTION_INVALID");
  return ids as string[];
}

export async function openGoogleDrivePicker(session: GoogleDrivePickerSession): Promise<string[]> {
  if (!/^[0-9a-f-]{36}$/.test(session.connector_id)
      || session.scope !== "https://www.googleapis.com/auth/drive.file"
      || session.access_token.length < 8 || /[\s\0]/.test(session.access_token)
      || session.picker_api_key.length < 8 || /[\s\0]/.test(session.picker_api_key)
      || !/^[0-9]{6,32}$/.test(session.picker_app_id)) {
    throw new Error("GOOGLE_DRIVE_PICKER_SESSION_INVALID");
  }
  const picker = await loadGoogleDrivePicker();
  return new Promise<string[]>((resolve, reject) => {
    const view = new picker.DocsView(picker.ViewId.DOCS);
    view.setIncludeFolders(false);
    view.setSelectFolderEnabled(false);
    const builder = new picker.PickerBuilder();
    builder.addView(view);
    builder.enableFeature(picker.Feature.MULTISELECT_ENABLED);
    builder.enableFeature(picker.Feature.SUPPORT_DRIVES);
    builder.setOAuthToken(session.access_token);
    builder.setDeveloperKey(session.picker_api_key);
    builder.setAppId(session.picker_app_id);
    builder.setOrigin(window.location.origin);
    builder.setCallback((data) => {
      if (data.action === picker.Action.CANCEL) resolve([]);
      else if (data.action === picker.Action.PICKED) {
        try { resolve(selectedIds(data)); }
        catch (error) { reject(error); }
      }
    });
    builder.build().setVisible(true);
  });
}
