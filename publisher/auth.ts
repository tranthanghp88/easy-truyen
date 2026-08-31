import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface AuthResult {
  isAuthenticated: boolean;
  isAdmin: boolean;
  userId?: string;
  error?: string;
}

let mockAuthVerifier: ((token: string) => Promise<AuthResult>) | null = null;
let cachedAuthClient: {
  url: string;
  key: string;
  client: SupabaseClient;
} | null = null;

function getAuthClient(): SupabaseClient | null {
  const url = process.env.VITE_SUPABASE_URL?.trim();
  const key = (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY
  )?.trim();
  if (!url || !key) return null;

  if (!cachedAuthClient || cachedAuthClient.url !== url || cachedAuthClient.key !== key) {
    cachedAuthClient = {
      url,
      key,
      client: createClient(url, key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        }
      })
    };
  }
  return cachedAuthClient.client;
}


export function setMockAuthVerifier(verifier: typeof mockAuthVerifier): void {
  mockAuthVerifier = verifier;
}

export async function verifyAuthToken(token: string): Promise<AuthResult> {
  if (mockAuthVerifier) {
    return mockAuthVerifier(token);
  }

  const authClient = getAuthClient();
  if (!authClient) {
    return { isAuthenticated: false, isAdmin: false, error: "Supabase client is not configured" };
  }

  try {
    const { data: { user }, error } = await authClient.auth.getUser(token);
    if (error || !user) {
      return { isAuthenticated: false, isAdmin: false, error: "Invalid session token" };
    }

    const isAdmin = user.app_metadata?.role === "admin";
    return {
      isAuthenticated: true,
      isAdmin,
      userId: user.id
    };
  } catch {
    return { isAuthenticated: false, isAdmin: false, error: "Authentication service unavailable" };
  }
}
