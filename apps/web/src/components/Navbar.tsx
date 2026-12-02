'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ShoppingBag,
  Store,
  PackageCheck,
  Headphones,
  ShieldCheck,
  Boxes,
  FileCode2,
  LogOut,
  UserCheck,
  ChevronDown,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { DEMO_ACCOUNTS, useAuth } from './AuthContext';

export function Navbar() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { user, login, register, logout } = useAuth();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('customer@marketsphere.local');
  const [password, setPassword] = useState('MarketSphere!2026');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<'customer' | 'seller'>('customer');
  const [storeName, setStoreName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const cartQuery = useQuery({
    queryKey: ['cart'],
    queryFn: () => apiFetch<{ items: Array<{ quantity: number }> }>('/api/v1/cart'),
    enabled: Boolean(user && (user.role === 'customer' || user.role === 'admin')),
    retry: false,
  });

  const cartCount =
    cartQuery.data?.data?.items?.reduce((sum, i) => sum + i.quantity, 0) ?? 0;

  const handleQuickDemo = async (demoEmail: string) => {
    setAuthError(null);
    setSubmitting(true);
    try {
      await login(demoEmail, 'MarketSphere!2026');
      await queryClient.invalidateQueries();
      setAuthModalOpen(false);
    } catch (e) {
      setAuthError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        await register({
          email,
          password,
          fullName,
          role,
          ...(role === 'seller' ? { storeName } : {}),
        });
      }
      await queryClient.invalidateQueries();
      setAuthModalOpen(false);
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const navLinks = [
    { href: '/', label: 'Storefront', icon: Store },
    { href: '/orders', label: 'Orders', icon: PackageCheck },
    { href: '/seller', label: 'Seller', icon: Store },
    { href: '/warehouse', label: 'Warehouse', icon: Boxes },
    { href: '/support', label: 'Support', icon: Headphones },
    { href: '/admin', label: 'Admin', icon: ShieldCheck },
  ];

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-6">
            <Link href="/" className="flex items-center gap-2 font-bold text-slate-900">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
                M
              </span>
              <span className="text-lg tracking-tight">
                Market<span className="text-indigo-600">Sphere</span>
              </span>
            </Link>

            <nav className="hidden items-center gap-1 md:flex" aria-label="Primary navigation">
              {navLinks.map((item) => {
                const Icon = item.icon;
                const active =
                  item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                      active
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </Link>
                );
              })}
              <a
                href="/api-docs"
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                <FileCode2 className="h-4 w-4" />
                API Docs
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/cart"
              className="relative flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
            >
              <ShoppingBag className="h-4 w-4" />
              <span>Cart</span>
              {cartCount > 0 && (
                <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-semibold text-white">
                  {cartCount}
                </span>
              )}
            </Link>

            {user ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-sm font-medium text-indigo-900 hover:bg-indigo-100"
                >
                  <UserCheck className="h-4 w-4 text-indigo-600" />
                  <span className="max-w-[140px] truncate">{user.fullName}</span>
                  <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                    {user.role.replace('_', ' ')}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await logout();
                    await queryClient.invalidateQueries();
                  }}
                  title="Sign out"
                  aria-label="Sign out"
                  className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
              >
                Sign In / Switch Role
              </button>
            )}
          </div>
        </div>

        {/* Mobile navigation row */}
        <div className="flex gap-1 overflow-x-auto border-t border-slate-100 px-4 py-2 md:hidden">
          {navLinks.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              {item.label}
            </Link>
          ))}
        </div>
      </header>

      {authModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                MarketSphere Access & Demo Role Switcher
              </h2>
              <button
                type="button"
                onClick={() => setAuthModalOpen(false)}
                className="rounded-lg px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
              >
                Close
              </button>
            </div>

            <div className="mb-5 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-indigo-800">
                1-Click Synthetic Sandbox Sign-In (Password: MarketSphere!2026)
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    disabled={submitting}
                    onClick={() => handleQuickDemo(acc.email)}
                    className="flex items-center justify-between rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-left text-xs font-medium text-slate-800 hover:border-indigo-400 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    <span>{acc.label}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                      {acc.role}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-3 flex gap-2 border-b border-slate-200 pb-2">
              <button
                type="button"
                onClick={() => setMode('login')}
                className={`rounded-lg px-3 py-1 text-sm font-medium ${
                  mode === 'login' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => setMode('register')}
                className={`rounded-lg px-3 py-1 text-sm font-medium ${
                  mode === 'register' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Register Account
              </button>
            </div>

            {authError && (
              <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {authError}
              </div>
            )}

            <form onSubmit={handleFormSubmit} className="space-y-3">
              {mode === 'register' && (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Full Name
                    </label>
                    <input
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      placeholder="Alex Mercer"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">Role</label>
                      <select
                        value={role}
                        onChange={(e) => setRole(e.target.value as 'customer' | 'seller')}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      >
                        <option value="customer">Customer</option>
                        <option value="seller">Seller</option>
                      </select>
                    </div>
                    {role === 'seller' && (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700">
                          Store Name
                        </label>
                        <input
                          required
                          value={storeName}
                          onChange={(e) => setStoreName(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          placeholder="Apex Gear Studio"
                        />
                      </div>
                    )}
                  </div>
                </>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-indigo-600 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting ? 'Authenticating...' : mode === 'login' ? 'Sign In' : 'Create Account'}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
