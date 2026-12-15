'use client';

import { createContext, useContext, useCallback, useMemo, ReactNode, useEffect } from 'react';
import type { User } from '@supabase/supabase-js';

interface AuthContextType {
  token: string | null;
  user: User | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  refresh: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Local-first AuthProvider: sign-in and Readest Cloud accounts are disabled.
 * Keeps the hook contract intact while avoiding any Supabase auth network calls.
 */
export const AuthProvider = ({ children }: { children: ReactNode }) => {
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('token');
      localStorage.removeItem('refresh_token');
      localStorage.removeItem('user');
    }
  }, []);

  const refresh = useCallback(async () => false, []);
  const login = useCallback((_newToken: string, _newUser: User) => {}, []);
  const logout = useCallback(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('token');
      localStorage.removeItem('refresh_token');
      localStorage.removeItem('user');
    }
  }, []);

  const value = useMemo(
    () => ({ token: null, user: null, login, logout, refresh }),
    [login, logout, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
