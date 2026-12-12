/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DATA_BASE_URL?: string;
  readonly VITE_POSTHOG_KEY?: string;
  readonly VITE_POSTHOG_HOST?: string;
  readonly VITE_POSTHOG_UI_HOST?: string;
  readonly VITE_POSTHOG_SESSION_REPLAY?: string;
  readonly VITE_POSTHOG_APP?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
