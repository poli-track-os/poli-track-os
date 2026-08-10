/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_NEWSROOM_SSO_PROVIDER_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  EXCALIDRAW_ASSET_PATH: string;
  POLI_TRACK_RUNTIME_CONFIG?: {
    supabaseUrl?: string;
    publishableKey?: string;
    releaseId?: string;
    allowRemoteMedia?: boolean;
  };
}
