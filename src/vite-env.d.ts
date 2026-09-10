/// <reference types="vite/client" />

import type { SyncTransport } from "./services/syncTypes";

declare global {
  interface Window {
    __E2E_MODE__?: boolean;
    __E2E_SYNC_TRANSPORT__?: SyncTransport;
    __commitLocalAndEnqueue?: typeof import("./services/syncTransaction").commitLocalAndEnqueue;
    __recoverInterruptedTransactions?: typeof import("./services/syncTransaction").recoverInterruptedTransactions;
    __syncOutbox?: typeof import("./services/syncOutbox").syncOutbox;
    __MOCK_SUPABASE_URL__?: string;
    __MOCK_SUPABASE_KEY__?: string;
    __MOCK_SUPABASE_DISABLED__?: boolean;
  }
}

interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string;
  readonly VITE_BUILD_TIME: string;
  readonly VITE_COMMIT_HASH: string;
  readonly VITE_SUPPORTED_NOVEL_SCHEMAS: string; // JSON string array
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_NOVEL_DATA_BASE_URL?: string;
  readonly VITE_PUBLISHER_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
