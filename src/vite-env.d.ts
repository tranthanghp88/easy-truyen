/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string;
  readonly VITE_BUILD_TIME: string;
  readonly VITE_COMMIT_HASH: string;
  readonly VITE_SUPPORTED_NOVEL_SCHEMAS: string; // JSON string array
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
