import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const getEnvUrl = (): string | undefined => {
  if (typeof import.meta.env !== 'undefined' && import.meta.env.DEV && typeof window !== 'undefined') {
    if (window.__MOCK_SUPABASE_DISABLED__) return undefined;
    if (window.__MOCK_SUPABASE_URL__) return window.__MOCK_SUPABASE_URL__;
  }
  if (typeof import.meta.env !== 'undefined' && import.meta.env.VITE_SUPABASE_URL) {
    return import.meta.env.VITE_SUPABASE_URL;
  }
  if (typeof process !== 'undefined') {
    return process.env.VITE_SUPABASE_URL;
  }
  return undefined;
};

const getEnvKey = (): string | undefined => {
  if (typeof import.meta.env !== 'undefined' && import.meta.env.DEV && typeof window !== 'undefined') {
    if (window.__MOCK_SUPABASE_DISABLED__) return undefined;
    if (window.__MOCK_SUPABASE_KEY__) return window.__MOCK_SUPABASE_KEY__;
  }
  if (typeof import.meta.env !== 'undefined' && (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY)) {
    return import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY;
  }
  if (typeof process !== 'undefined') {
    return process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? process.env.VITE_SUPABASE_ANON_KEY;
  }
  return undefined;
};

const supabaseUrl = getEnvUrl();
const supabaseKey = getEnvKey();

let isConfigured = false;

if (supabaseUrl && supabaseKey) {
  try {
    const parsedUrl = new URL(supabaseUrl.trim());
    if (
      (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') &&
      supabaseKey.trim() !== ''
    ) {
      isConfigured = true;
    }
  } catch {
    isConfigured = false;
  }
}

let supabaseInstance: SupabaseClient | null = null;

if (isConfigured) {
  try {
    supabaseInstance = createClient(supabaseUrl!.trim(), supabaseKey!.trim(), {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  } catch {
    console.error('Failed to initialize Supabase client.');
    supabaseInstance = null;
    isConfigured = false;
  }
} else {
  console.warn(
    'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY) are missing or invalid. Auth features will be disabled.'
  );
}

export const isSupabaseConfigured = isConfigured && supabaseInstance !== null;
export const supabase = supabaseInstance; // Nullable instance
export function getSupabase(): SupabaseClient | null {
  return supabaseInstance;
}
