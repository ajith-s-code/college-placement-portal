import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, apiRequest, setCsrfToken } from '../lib/api';

export type UserRole = 'super_admin' | 'admin' | 'coordinator' | 'student';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  departmentId: number | null;
  mustChangePassword: boolean;
  mfaEnabled?: boolean;
}

export interface LoginOutcome {
  user: AuthUser;
  mfaRequired: boolean;
  mfaEnrolled: boolean;
}

export interface PublicAppConfig {
  demoMode: boolean;
  uploadsEnabled: boolean;
  emailEnabled: boolean;
}

const DEFAULT_CONFIG: PublicAppConfig = {
  demoMode: false,
  uploadsEnabled: true,
  emailEnabled: true,
};

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  mfaRequired: boolean;
  mfaEnrolled: boolean;
  config: PublicAppConfig;
  login: (email: string, password: string, turnstileToken: string) => Promise<LoginOutcome>;
  setMfaCompleted: (nextUser: AuthUser, csrfToken?: string) => void;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function getHomePathForRole(role: UserRole): string {
  switch (role) {
    case 'super_admin':
      return '/admin';
    case 'admin':
      return '/officer';
    case 'coordinator':
      return '/coordinator';
    case 'student':
    default:
      return '/';
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaEnrolled, setMfaEnrolled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<PublicAppConfig>(DEFAULT_CONFIG);

  const refresh = useCallback(async () => {
    try {
      const data = await apiRequest<{
        user: AuthUser;
        csrfToken: string;
        mfaRequired?: boolean;
        mfaEnrolled?: boolean;
      }>('/api/auth/me');
      setCsrfToken(data.csrfToken);
      setUser(data.user);
      setMfaRequired(Boolean(data.mfaRequired));
      setMfaEnrolled(Boolean(data.mfaEnrolled ?? data.user.mfaEnabled));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setCsrfToken(null);
        setUser(null);
        setMfaRequired(false);
        setMfaEnrolled(false);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    void apiRequest<PublicAppConfig>('/api/config')
      .then((next) => {
        if (next && typeof next.demoMode === 'boolean') {
          setConfig({
            demoMode: next.demoMode,
            uploadsEnabled: next.uploadsEnabled ?? true,
            emailEnabled: next.emailEnabled ?? true,
          });
        }
      })
      .catch(() => {
        // Keep safe defaults if /api/config is unavailable (e.g. older mocks).
      });
  }, [refresh]);

  const login = useCallback(async (email: string, password: string, turnstileToken: string) => {
    const data = await apiRequest<{
      user: AuthUser;
      csrfToken: string;
      mfaRequired?: boolean;
      mfaEnrolled?: boolean;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, turnstileToken }),
    });
    const nextMfaRequired = Boolean(data.mfaRequired);
    const nextMfaEnrolled = Boolean(data.mfaEnrolled ?? data.user.mfaEnabled);
    setCsrfToken(data.csrfToken);
    setUser(data.user);
    setMfaRequired(nextMfaRequired);
    setMfaEnrolled(nextMfaEnrolled);
    return {
      user: data.user,
      mfaRequired: nextMfaRequired,
      mfaEnrolled: nextMfaEnrolled,
    };
  }, []);

  const setMfaCompleted = useCallback((nextUser: AuthUser, csrfToken?: string) => {
    if (csrfToken) setCsrfToken(csrfToken);
    setUser(nextUser);
    setMfaRequired(false);
    setMfaEnrolled(true);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      setCsrfToken(null);
      setUser(null);
      setMfaRequired(false);
      setMfaEnrolled(false);
    }
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await apiRequest('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setUser((prev) => (prev ? { ...prev, mustChangePassword: false } : prev));
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        mfaRequired,
        mfaEnrolled,
        config,
        login,
        setMfaCompleted,
        logout,
        refresh,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return ctx;
}
