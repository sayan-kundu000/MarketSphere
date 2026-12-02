'use client';

import React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { PackageCheck, ArrowRight } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

interface OrderSummary {
  id: string;
  order_number: string;
  status: string;
  total_cents: number;
  discount_cents: number;
  promo_code: string | null;
  created_at: string;
  items: Array<{
    id: string;
    productTitle: string;
    variantName: string;
    quantity: number;
    fulfilledQuantity: number;
  }>;
}

export default function OrdersPage() {
  const { user } = useAuth();
  const ordersQuery = useQuery({
    queryKey: ['orders', user?.id],
    queryFn: () => apiFetch<OrderSummary[]>('/api/v1/orders'),
    enabled: Boolean(user),
  });

  if (!user) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <PackageCheck className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
        <h1 className="text-xl font-bold">Sign in to view orders</h1>
        <p className="mt-1 text-sm text-slate-600">
          Use the header role switcher to sign in as a Customer, Support Agent, or Admin.
        </p>
      </div>
    );
  }

  const orders = ordersQuery.data?.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-extrabold text-slate-900">Orders & Fulfillment Tracking</h1>
        <span className="text-xs font-medium text-slate-500">{orders.length} order(s)</span>
      </div>

      {orders.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
          No orders found yet.
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((ord) => (
            <div
              key={ord.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold text-slate-900">
                    {ord.order_number}
                  </span>
                  <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold uppercase text-indigo-700">
                    {ord.status.replace('_', ' ')}
                  </span>
                  {ord.promo_code && (
                    <span className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                      Promo: {ord.promo_code}
                    </span>
                  )}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {ord.items.map((i) => `${i.quantity}x ${i.productTitle}`).join(' • ')}
                </div>
              </div>

              <div className="flex items-center gap-4">
                <div className="text-right">
                  <div className="text-base font-extrabold text-slate-900">
                    {formatCurrency(ord.total_cents)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {new Date(ord.created_at).toLocaleString()}
                  </div>
                </div>
                <Link
                  href={`/orders/${ord.id}`}
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Track & Manage
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
