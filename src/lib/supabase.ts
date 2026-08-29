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

export interface InitialCallbackState {
  hasIntent: boolean;
  type: 'signup' | 'recovery' | null;
  code: string | null;
  tokenHash: string | null;
  error: string | null;
}

export const parseInitialCallbackState = (
  location: Pick<Location, 'search' | 'hash' | 'pathname'>
): InitialCallbackState => {
  const { search, hash, pathname } = location;
  const searchParams = new URLSearchParams(search);
  const hashParams = new URLSearchParams(hash.replace(/^#/, '?'));

  let error = searchParams.get('error') || hashParams.get('error') || null;
  const code = searchParams.get('code') || null;
  const tokenHash = searchParams.get('token_hash') || null;
  const typeParam = searchParams.get('type') || hashParams.get('type') || null;

  let type: 'signup' | 'recovery' | null = null;
  if (typeParam) {
    if (typeParam === 'recovery') {
      type = 'recovery';
    } else if (typeParam === 'signup' || typeParam === 'email') {
      type = 'signup';
    } else {
      error = 'unsupported-type';
    }
  }

  // Fallback type identification based on active route
  if (!type && !error) {
    if (pathname.includes('/dat-lai-mat-khau') || pathname.includes('recovery')) {
      type = 'recovery';
    } else if (pathname.includes('signup') || pathname.includes('confirm')) {
      type = 'signup';
    }
  }

  const hasIntent = !!(code || tokenHash || hashParams.has('access_token') || error);

  return { hasIntent, type, code, tokenHash, error };
};

export const initialCallbackState: InitialCallbackState = typeof window === 'undefined'
  ? { hasIntent: false, type: null, code: null, tokenHash: null, error: null }
  : parseInitialCallbackState(window.location);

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

export let isSupabaseConfigured = isConfigured && supabaseInstance !== null;
export let supabase = supabaseInstance; // Nullable instance
export function getSupabase(): SupabaseClient | null {
  return supabaseInstance;
}
export function setSupabaseInstance(client: unknown): void {
  supabaseInstance = client as SupabaseClient;
  supabase = client as SupabaseClient;
  isSupabaseConfigured = client !== null;
}
