import React, { createContext, useState, useEffect, useRef, useCallback, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { isAccountEnumerationError, mapAuthError, type AuthUiError } from './authErrors';
import { incrementAuthGeneration } from '../services/syncTab';

export type AuthStatus =
  | 'config-unavailable'
  | 'initializing'
  | 'anonymous'
  | 'authenticated'
  | 'error';

export interface Profile {
  displayName: string;
  avatarUrl: string | null;
}

export interface SignUpInput {
  email: string;
  password?: string;
  displayName?: string;
}

export interface SignInInput {
  email: string;
  password?: string;
}

export interface AuthActionResult {
  success: boolean;
  error?: AuthUiError;
}

export interface AvatarUpdateResult extends AuthActionResult {
  avatarUrl?: string;
}

export interface AuthContextValue {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  error: AuthUiError | null;
  isPasswordRecoveryFlow: boolean;
  signUp(input: SignUpInput): Promise<AuthActionResult>;
  signIn(input: SignInInput): Promise<AuthActionResult>;
  signOut(): Promise<AuthActionResult>;
  requestPasswordReset(email: string): Promise<AuthActionResult>;
  updatePassword(password: string): Promise<AuthActionResult>;
  updateAvatar(file: File): Promise<AvatarUpdateResult>;
  clearError(): void;
  setRecoveryFlow(active: boolean): void;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function profileFromUser(user: User): Profile {
  return {
    displayName: user.user_metadata?.display_name || user.email?.split('@')[0] || 'User',
    avatarUrl: null,
  };
}

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [status, setStatus] = useState<AuthStatus>(
    isSupabaseConfigured ? 'initializing' : 'config-unavailable'
  );
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<AuthUiError | null>(null);
  const [isPasswordRecoveryFlow, setIsPasswordRecoveryFlow] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem('novel-reader:auth:recovery-active') === 'true';
    }
    return false;
  });

  const isMounted = useRef<boolean>(true);
  const prevUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    const avatarPath = typeof user?.user_metadata?.avatar_path === 'string' ? user.user_metadata.avatar_path : null;
    if (!supabase || !user || !avatarPath || !avatarPath.startsWith(`${user.id}/`)) return;
    let active = true;
    supabase.storage.from('avatars').createSignedUrl(avatarPath, 3600).then(({ data }) => {
      if (active && data?.signedUrl) {
        setProfile((current) => current ? { ...current, avatarUrl: data.signedUrl } : current);
      }
    });
    return () => { active = false; };
  }, [user]);
  // Safely update state only if component is mounted
  const safeUpdate = (fn: () => void) => {
    if (isMounted.current) {
      fn();
    }
  };

  useEffect(() => {
    isMounted.current = true;

    if (!isSupabaseConfigured || !supabase) {
      safeUpdate(() => {
        setStatus('config-unavailable');
      });
      return () => {
        isMounted.current = false;
      };
    }

    let activeSubscription = true;

    // Safari can leave IndexedDB-backed session reads pending indefinitely.
    // Fall back to anonymous mode so the library remains usable; a late session still restores the account.
    const sessionTimeoutId = window.setTimeout(() => {
      if (!activeSubscription) return;
      safeUpdate(() => setStatus((current) => current === 'initializing' ? 'anonymous' : current));
    }, 7000);
    // Fetch initial session once
    supabase.auth.getSession()
      .then(({ data: { session: initialSession } }) => {
        window.clearTimeout(sessionTimeoutId);
        if (!activeSubscription) return;
        prevUserIdRef.current = initialSession?.user?.id || null;
        safeUpdate(() => {
          if (initialSession) {
            setSession(initialSession);
            setUser(initialSession.user);
            setProfile(profileFromUser(initialSession.user));
            setStatus('authenticated');
          } else {
            setStatus('anonymous');
          }
        });
      })
      .catch((err) => {
        window.clearTimeout(sessionTimeoutId);
        if (!activeSubscription) return;
        // Do not leak raw errors to console in production
        safeUpdate(() => {
          setError(mapAuthError(err));
          setStatus('anonymous');
        });
      });

    // Listen to Auth State Changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, currentSession) => {
      const newUserId = currentSession?.user?.id || null;
      const isIdentityChanged = event === 'SIGNED_OUT' || newUserId !== prevUserIdRef.current;
      if (isIdentityChanged) {
        incrementAuthGeneration();
        prevUserIdRef.current = newUserId;
      }
      if (!activeSubscription) return;

      safeUpdate(() => {
        if (event === 'PASSWORD_RECOVERY') {
          setIsPasswordRecoveryFlow(true);
          if (typeof window !== 'undefined') {
            sessionStorage.setItem('novel-reader:auth:recovery-active', 'true');
          }
        }

        if (currentSession) {
          setSession(currentSession);
          setUser(currentSession.user);
          setProfile(profileFromUser(currentSession.user));
          setStatus('authenticated');
        } else {
          setSession(null);
          setUser(null);
          setProfile(null);
          setStatus('anonymous');
          if (event === 'SIGNED_OUT') {
            setIsPasswordRecoveryFlow(false);
            if (typeof window !== 'undefined') {
              sessionStorage.removeItem('novel-reader:auth:recovery-active');
            }
          }
        }
      });
    });

    return () => {
      window.clearTimeout(sessionTimeoutId);
      activeSubscription = false;
      isMounted.current = false;
      subscription.unsubscribe();
    };
  }, []);

  const signUp = useCallback(async (input: SignUpInput): Promise<AuthActionResult> => {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: mapAuthError(new Error('configuration_missing')) };
    }

    try {
      const { data, error: signupError } = await supabase.auth.signUp({
        email: input.email,
        password: input.password!,
        options: {
          data: {
            display_name: input.displayName || input.email.split('@')[0],
          },
          emailRedirectTo: `${window.location.origin}/auth/callback?type=signup`,
        },
      });

      if (signupError) throw signupError;

      // Handle the case where email verification is required and no session is returned immediately
      if (data && !data.session) {
        return { success: true };
      }

      safeUpdate(() => {
        if (data.session) {
          setSession(data.session);
          setUser(data.user);
          if (data.user) setProfile(profileFromUser(data.user));
          setStatus('authenticated');
        }
      });

      return { success: true };
    } catch (err) {
      const mapped = mapAuthError(err);
      safeUpdate(() => setError(mapped));
      return { success: false, error: mapped };
    }
  }, []);

  const signIn = useCallback(async (input: SignInInput): Promise<AuthActionResult> => {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: mapAuthError(new Error('configuration_missing')) };
    }

    try {
      const { data, error: signinError } = await supabase.auth.signInWithPassword({
        email: input.email,
        password: input.password!,
      });

      if (signinError) throw signinError;

      safeUpdate(() => {
        if (data.session) {
          setSession(data.session);
          setUser(data.user);
          if (data.user) setProfile(profileFromUser(data.user));
          setStatus('authenticated');
          setError(null);
        }
      });

      return { success: true };
    } catch (err) {
      const mapped = mapAuthError(err);
      safeUpdate(() => setError(mapped));
      return { success: false, error: mapped };
    }
  }, []);

  const signOut = useCallback(async (): Promise<AuthActionResult> => {
    if (!isSupabaseConfigured || !supabase) {
      safeUpdate(() => {
        setSession(null);
        setUser(null);
        setProfile(null);
        setStatus('anonymous');
      });
      return { success: true };
    }

    try {
      const { error: signoutError } = await supabase.auth.signOut();
      if (signoutError) throw signoutError;

      safeUpdate(() => {
        setSession(null);
        setUser(null);
        setProfile(null);
        setStatus('anonymous');
        setIsPasswordRecoveryFlow(false);
        setError(null);
      });

      return { success: true };
    } catch (err) {
      const mapped = mapAuthError(err);
      safeUpdate(() => setError(mapped));
      return { success: false, error: mapped };
    }
  }, []);

  const requestPasswordReset = useCallback(async (email: string): Promise<AuthActionResult> => {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: mapAuthError(new Error('configuration_missing')) };
    }

    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/auth/callback?type=recovery`,
      });

      if (resetError) throw resetError;

      return { success: true };
    } catch (err) {
      const mapped = mapAuthError(err);
      // Only treat invalid credentials / user not found as success (neutral response)
      if (isAccountEnumerationError(mapped)) {
        return { success: true };
      }
      // Network, rate limit, configuration, and unknown server failures must fail
      safeUpdate(() => setError(mapped));
      return { success: false, error: mapped };
    }
  }, []);

  const updatePassword = useCallback(async (password: string): Promise<AuthActionResult> => {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: mapAuthError(new Error('configuration_missing')) };
    }

    try {
      const { error: updateError } = await supabase.auth.updateUser({
        password: password,
      });

      if (updateError) throw updateError;

      safeUpdate(() => {
        setIsPasswordRecoveryFlow(false);
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem('novel-reader:auth:recovery-active');
        }
        setError(null);
      });

      return { success: true };
    } catch (err) {
      const mapped = mapAuthError(err);
      safeUpdate(() => setError(mapped));
      return { success: false, error: mapped };
    }
  }, []);

  const updateAvatar = useCallback(async (file: File): Promise<AvatarUpdateResult> => {
    if (!isSupabaseConfigured || !supabase || !user) {
      return { success: false, error: mapAuthError(new Error('configuration_missing')) };
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      return { success: false, error: { code: 'unknown', message: 'Ảnh phải là JPG, PNG hoặc WebP và không vượt quá 2 MB.' } };
    }

    const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const objectPath = `${user.id}/${globalThis.crypto.randomUUID()}.${extension}`;
    try {
      const bucket = supabase.storage.from('avatars');
      const { error: uploadError } = await bucket.upload(objectPath, file, {
        cacheControl: '3600', contentType: file.type, upsert: false,
      });
      if (uploadError) throw uploadError;
      const { data: signedData, error: signedError } = await bucket.createSignedUrl(objectPath, 3600);
      if (signedError || !signedData?.signedUrl) throw signedError || new Error('avatar_sign_failed');
      const avatarUrl = signedData.signedUrl;
      const previousPath = typeof user.user_metadata?.avatar_path === 'string' ? user.user_metadata.avatar_path : null;
      const { data, error: updateError } = await supabase.auth.updateUser({
        data: { ...user.user_metadata, avatar_path: objectPath },
      });
      if (updateError || !data.user) {
        await bucket.remove([objectPath]);
        if (updateError) throw updateError;
        throw new Error('avatar_update_failed');
      }
      if (previousPath && previousPath !== objectPath && previousPath.startsWith(`${user.id}/`)) {
        void bucket.remove([previousPath]);
      }
      safeUpdate(() => {
        setUser(data.user);
        setProfile({ ...profileFromUser(data.user), avatarUrl });
        setError(null);
      });
      return { success: true, avatarUrl };
    } catch (err) {
      const mapped = mapAuthError(err);
      safeUpdate(() => setError(mapped));
      return { success: false, error: mapped };
    }
  }, [user]);
  const clearError = useCallback(() => {
    safeUpdate(() => setError(null));
  }, []);

  const setRecoveryFlow = useCallback((active: boolean) => {
    safeUpdate(() => {
      setIsPasswordRecoveryFlow(active);
      if (typeof window !== 'undefined') {
        if (active) {
          sessionStorage.setItem('novel-reader:auth:recovery-active', 'true');
        } else {
          sessionStorage.removeItem('novel-reader:auth:recovery-active');
        }
      }
    });
  }, []);

  return (
    <AuthContext.Provider
      value={{
        status,
        session,
        user,
        profile,
        error,
        isPasswordRecoveryFlow,
        signUp,
        signIn,
        signOut,
        requestPasswordReset,
        updatePassword,
        updateAvatar,
        clearError,
        setRecoveryFlow,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
