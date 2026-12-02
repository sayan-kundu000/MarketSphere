'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  apiFetch,
  clearAuthSession,
  getStoredToken,
  saveAuthSession,
} from '@/lib/api';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: 'customer' | 'seller' | 'warehouse_operator' | 'support_agent' | 'admin';
  seller?: {
    id: string;
    store_name: string;
    onboarding_status: string;
  } | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    role: 'customer' | 'seller';
    storeName?: string;
  }) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const DEMO_ACCOUNTS = [
  { label: 'Customer (Aarav)', email: 'customer@marketsphere.local', role: 'customer' },
  { label: 'Customer 2 (Maya)', email: 'buyer2@marketsphere.local', role: 'customer' },
  { label: 'Seller (AeroPulse)', email: 'seller@marketsphere.local', role: 'seller' },
  { label: 'Seller 2 (LumbarFlow)', email: 'seller2@marketsphere.local', role: 'seller' },
  { label: 'Warehouse Operator', email: 'warehouse@marketsphere.local', role: 'warehouse_operator' },
  { label: 'Support Agent', email: 'support@marketsphere.local', role: 'support_agent' },
  { label: 'Marketplace Admin', email: 'admin@marketsphere.local', role: 'admin' },
] as const;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const res = await apiFetch<AuthUser>('/api/v1/auth/me');
      setUser(res.data);
    } catch {
      clearAuthSession();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const login = async (email: string, password: string) => {
    const res = await apiFetch<{
      user: AuthUser;
      accessToken: string;
      refreshToken: string;
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    saveAuthSession(res.data);
    setUser(res.data.user);
    return res.data.user;
  };

  const register = async (payload: {
    email: string;
    password: string;
    fullName: string;
    role: 'customer' | 'seller';
    storeName?: string;
  }) => {
    const res = await apiFetch<{
      user: AuthUser;
      accessToken: string;
      refreshToken: string;
    }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    saveAuthSession(res.data);
    setUser(res.data.user);
    return res.data.user;
  };

  const logout = async () => {
    const refreshToken =
      typeof window !== 'undefined' ? localStorage.getItem('ms_refresh_token') : null;
    try {
      await apiFetch('/api/v1/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken }),
      });
    } catch {
      // Ignore logout network error
    }
    clearAuthSession();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
