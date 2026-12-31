import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { httpClient } from '../services/api';

// ==========================================
// Types
// ==========================================
export interface User {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role?: string;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  kycStatus: string;
  bvnVerified?: boolean;
  hasBvn?: boolean;
  kycDocuments?: any[];
  twoFactorEnabled: boolean;
  referralCode: string;
  avatar?: string;
  wallet?: any;
}

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

interface AuthContextType extends AuthState {
  login: (email: string, password: string, twoFactorCode?: string) => Promise<{ requires2FA?: boolean; authenticated?: boolean }>;
  loginWithGoogle: () => Promise<void>;
  register: (data: RegisterData) => Promise<{ authenticated: boolean; message?: string }>;
  logout: () => Promise<void>;
  resetAuth: () => Promise<void>;
  updateUser: (user: Partial<User>) => void;
}

interface RegisterData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  password: string;
  referralCode?: string;
}

// ==========================================
// Constants
// ==========================================
const AuthContext = createContext<AuthContextType | undefined>(undefined);

const clearCachedAuthStorage = () => {
  if (typeof localStorage === 'undefined') return;

  localStorage.removeItem('nadi_token');
  Object.keys(localStorage)
    .filter((key) => key.startsWith('sb-') && key.includes('-auth-token'))
    .forEach((key) => localStorage.removeItem(key));
};

const signedOutState: AuthState = {
  user: null,
  token: null,
  isAuthenticated: false,
  isLoading: false,
};

const withTimeout = async <T,>(promise: Promise<T>, timeoutMs = 8000): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('Authentication request timed out')), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};

// ==========================================
// Provider
// ==========================================
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    token: null,
    isAuthenticated: false,
    isLoading: true,
  });
  const isResettingRef = useRef(false);
  const resetPromise = useRef<Promise<void> | null>(null);
  const authVersion = useRef(0);

  const clearLocalAuthState = useCallback(() => {
    authVersion.current += 1;
    clearCachedAuthStorage();
    httpClient.clearToken();
    setState(signedOutState);
  }, []);

  const clearAuthState = useCallback(() => {
    clearLocalAuthState();
    if (resetPromise.current) return resetPromise.current;
    isResettingRef.current = true;
    resetPromise.current = withTimeout(supabase.auth.signOut({ scope: 'local' }), 3000)
      .then(() => undefined).catch(() => undefined).finally(() => {
      isResettingRef.current = false;
      clearLocalAuthState();
      resetPromise.current = null;
    });
    return resetPromise.current;
  }, [clearLocalAuthState]);

  const clearAuthFromEvent = useCallback(() => {
    clearLocalAuthState();
  }, [clearLocalAuthState]);

  // Helper to fetch user profile via API using the given token
  const fetchProfile = useCallback(async (token: string): Promise<User> => {
    const response = await withTimeout(httpClient.getWithToken<{ user: User }>('/auth/profile', token), 8000);
    if (response.error || !response.data?.user) {
      throw new Error(response.error || 'Failed to fetch user profile');
    }
    return response.data.user;
  }, []);

  useEffect(() => {
    let disposed = false;
    const applySession = async (session: { access_token: string } | null, version: number) => {
      if (disposed || version !== authVersion.current || isResettingRef.current) return;
      if (!session) {
        clearAuthFromEvent();
        return;
      }
      try {
        const profile = await fetchProfile(session.access_token);
        if (disposed || version !== authVersion.current || isResettingRef.current) return;
        httpClient.setToken(session.access_token);
        setState({ user: profile, token: session.access_token, isAuthenticated: true, isLoading: false });
      } catch {
        if (!disposed && version === authVersion.current) await clearAuthState();
      }
    };
    const initialVersion = ++authVersion.current;
    const timer = setTimeout(() => {
      if (!disposed && authVersion.current === initialVersion) void clearAuthState();
    }, 10000);
    void withTimeout(supabase.auth.getSession()).then(({ data }) => {
      return applySession(data.session, initialVersion);
    }).catch(() => {
      if (!disposed && authVersion.current === initialVersion) void clearAuthState();
    }).finally(() => clearTimeout(timer));

    // Keep Supabase calls outside its synchronous auth event callback.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (isResettingRef.current) return;
      const version = ++authVersion.current;
      setTimeout(() => { void applySession(session, version); }, 0);
    });
    return () => {
      disposed = true;
      authVersion.current += 1;
      clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [fetchProfile, clearAuthState, clearAuthFromEvent]);

  const login = useCallback(async (email: string, password: string, twoFactorCode?: string) => {
    // CRITICAL: Clear any existing session before attempting login.
    // This prevents a stale cached session from interfering with the new login attempt.
    await clearAuthState();

    const requestVersion = authVersion.current;
    const response = await httpClient.post<{ requires2FA?: boolean; token: string; refreshToken: string; user: User }>(
      '/auth/login',
      { email, password, twoFactorCode }
    );
    if (requestVersion !== authVersion.current) throw new Error('Sign-in was cancelled. Please try again.');

    if (response.data?.requires2FA) {
      await clearAuthState();
      return { requires2FA: true };
    }

    if (response.error) {
      await clearAuthState();
      throw new Error(response.error);
    }

    if (response.data?.token && response.data?.refreshToken) {
      // Set the session in Supabase client to sync session state
      const { error: sessionError } = await supabase.auth.setSession({
        access_token: response.data.token,
        refresh_token: response.data.refreshToken,
      });

      if (sessionError) {
        await clearAuthState();
        throw new Error(sessionError.message);
      }

      const version = authVersion.current;
      try {
        const profile = await fetchProfile(response.data.token);
        if (version !== authVersion.current) throw new Error('Session changed. Please sign in again.');
        httpClient.setToken(response.data.token);
        setState({ user: profile, token: response.data.token, isAuthenticated: true, isLoading: false });
        return { authenticated: true };
      } catch (error) {
        await clearAuthState();
        throw error;
      }
    }

    await clearAuthState();
    throw new Error('Login failed. Please check your credentials.');
  }, [clearAuthState, fetchProfile]);

  const loginWithGoogle = useCallback(async () => {
    await clearAuthState();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        queryParams: {
          prompt: 'select_account'
        }
      }
    });
    if (error) {
      throw new Error(error.message || 'Google sign-in failed to start.');
    }
  }, [clearAuthState]);

  const register = useCallback(async (registerData: RegisterData) => {
    await clearAuthState();
    const requestVersion = authVersion.current;
    const response = await httpClient.post<{ token?: string; refreshToken?: string; user: User; message?: string }>(
      '/auth/register',
      registerData
    );
    if (requestVersion !== authVersion.current) throw new Error('Registration response arrived after the session changed. Please sign in.');

    if (response.error) {
      throw new Error(response.error);
    }

    if (response.data?.token && response.data?.refreshToken) {
      const { error: sessionError } = await supabase.auth.setSession({
        access_token: response.data.token,
        refresh_token: response.data.refreshToken,
      });

      if (sessionError) {
        await clearAuthState();
        throw new Error(sessionError.message);
      }

      const version = authVersion.current;
      try {
        const profile = await fetchProfile(response.data.token);
        if (version !== authVersion.current) throw new Error('Session changed. Please sign in again.');
        httpClient.setToken(response.data.token);
        setState({ user: profile, token: response.data.token, isAuthenticated: true, isLoading: false });
        return { authenticated: true };
      } catch (error) {
        await clearAuthState();
        throw error;
      }
    }

    return {
      authenticated: false,
      message: response.data?.message || 'Registration successful. Please login.',
    };
  }, [clearAuthState, fetchProfile]);

  const logout = useCallback(async () => {
    try {
      await httpClient.post('/auth/logout', {});
    } catch {
      // Ignore backend errors
    } finally {
      await clearAuthState();
    }
  }, [clearAuthState]);

  const updateUser = useCallback((updates: Partial<User>) => {
    setState(prev => ({
      ...prev,
      user: prev.user ? { ...prev.user, ...updates } : null,
    }));
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, login, loginWithGoogle, register, logout, resetAuth: clearAuthState, updateUser }}>
      {children}
    </AuthContext.Provider>
  );
}

// ==========================================
// Hook
// ==========================================
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export default AuthContext;
