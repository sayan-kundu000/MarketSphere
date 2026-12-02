'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, RefreshCw, DollarSign, Users, Activity } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

export default function AdminDashboardPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const canAccess = user?.role === 'admin';

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () =>
      apiFetch<{
        orders: { total_orders: number; active_orders: number; gmv_cents: string };
        sellers: { approved_sellers: number; pending_sellers: number };
        inventory: { total_on_hand: number; total_reserved: number; low_stock_skus: number };
        failedJobsCount: number;
        openReturnsCount: number;
      }>('/api/v1/admin/overview'),
    enabled: Boolean(canAccess),
  });

  const sellersQuery = useQuery({
    queryKey: ['admin-sellers'],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          store_name: string;
          account_email: string;
          onboarding_status: string;
          commission_rate_bps: number;
          product_count: number;
        }>
      >('/api/v1/admin/sellers'),
    enabled: Boolean(canAccess),
  });

  const settlementsQuery = useQuery({
    queryKey: ['admin-settlements'],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          settlement_number: string;
          store_name: string;
          gross_cents: number;
          commission_cents: number;
          refund_deduction_cents: number;
          net_payout_cents: number;
          status: string;
          payout_reference: string | null;
        }>
      >('/api/v1/admin/settlements'),
    enabled: Boolean(canAccess),
  });

  const failedJobsQuery = useQuery({
    queryKey: ['admin-failed-jobs'],
    queryFn: () =>
      apiFetch<
        Array<{ id: string; queue_name: string; job_name: string; error_message: string; status: string }>
      >('/api/v1/admin/failed-jobs'),
    enabled: Boolean(canAccess),
  });

  const sellerStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      apiFetch(`/api/v1/admin/sellers/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-sellers'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      setMsg('Seller onboarding status updated.');
    },
  });

  const generateSettlements = useMutation({
    mutationFn: () => apiFetch<unknown[]>('/api/v1/admin/settlements/generate', { method: 'POST' }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['admin-settlements'] });
      setMsg(`Generated ${res.data.length} seller settlement batch(es).`);
    },
  });

  const paySettlement = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/admin/settlements/${id}/pay`, { method: 'PATCH' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-settlements'] });
      setMsg('Seller settlement marked paid via Sandbox Payout.');
    },
  });

  const retryJob = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/admin/failed-jobs/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-failed-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      setMsg('Failed job requeued into BullMQ recovery pipeline.');
    },
  });

  if (!canAccess) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <ShieldCheck className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
        <h1 className="text-xl font-bold">Marketplace Admin Console</h1>
        <p className="mt-1 text-sm text-slate-600">
          Switch role to <strong>Marketplace Admin</strong> in the header to manage sellers, settlements, and DLQ jobs.
        </p>
      </div>
    );
  }

  const ov = overviewQuery.data?.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold text-slate-900">Marketplace Operations & Admin</h1>
        <button
          type="button"
          onClick={() => generateSettlements.mutate()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
        >
          <DollarSign className="h-4 w-4" />
          Generate Seller Settlement Batches
        </button>
      </div>

      {msg && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-mono text-indigo-900">
          {msg}
        </div>
      )}

      {ov && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">Marketplace GMV</div>
            <div className="mt-1 text-xl font-extrabold text-slate-900">
              {formatCurrency(Number(ov.orders.gmv_cents))}
            </div>
            <div className="text-[11px] text-slate-500">{ov.orders.total_orders} total orders</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">Sellers</div>
            <div className="mt-1 text-xl font-extrabold text-emerald-700">
              {ov.sellers.approved_sellers} approved
            </div>
            <div className="text-[11px] text-amber-600">{ov.sellers.pending_sellers} pending review</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">Warehouse Stock</div>
            <div className="mt-1 text-xl font-extrabold text-slate-900">
              {ov.inventory.total_on_hand} on hand
            </div>
            <div className="text-[11px] text-indigo-600">{ov.inventory.total_reserved} currently reserved</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">Queue & Returns</div>
            <div className="mt-1 text-xl font-extrabold text-rose-700">
              {ov.failedJobsCount} failed jobs
            </div>
            <div className="text-[11px] text-slate-500">{ov.openReturnsCount} open returns</div>
          </div>
        </div>
      )}

      {/* Seller Onboarding */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
          <Users className="h-4 w-4 text-indigo-600" />
          Seller Onboarding & Governance
        </h2>
        <div className="space-y-2 text-xs">
          {(sellersQuery.data?.data ?? []).map((sel) => (
            <div key={sel.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3">
              <div>
                <span className="font-bold text-slate-900">{sel.store_name}</span> ({sel.account_email}) •{' '}
                <span>{sel.product_count} products</span> • Fee {(sel.commission_rate_bps / 100).toFixed(1)}%
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-white px-2.5 py-0.5 font-bold uppercase text-indigo-700">
                  {sel.onboarding_status}
                </span>
                {sel.onboarding_status !== 'approved' && (
                  <button
                    type="button"
                    onClick={() => sellerStatusMutation.mutate({ id: sel.id, status: 'approved' })}
                    className="rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white"
                  >
                    Approve
                  </button>
                )}
                {sel.onboarding_status === 'approved' && (
                  <button
                    type="button"
                    onClick={() => sellerStatusMutation.mutate({ id: sel.id, status: 'suspended' })}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white"
                  >
                    Suspend
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Settlements & Failed Jobs DLQ */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 text-base font-bold text-slate-900">Seller Settlements</h2>
          <div className="space-y-2 text-xs">
            {(settlementsQuery.data?.data ?? []).map((st) => (
              <div key={st.id} className="flex items-center justify-between rounded-xl bg-slate-50 p-3">
                <div>
                  <div className="font-mono font-bold">{st.settlement_number}</div>
                  <div className="text-slate-500">
                    {st.store_name} • Net {formatCurrency(st.net_payout_cents)} (Fee{' '}
                    {formatCurrency(st.commission_cents)})
                  </div>
                </div>
                {st.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => paySettlement.mutate(st.id)}
                    className="rounded-lg bg-slate-900 px-3 py-1 font-semibold text-white"
                  >
                    Mark Paid
                  </button>
                ) : (
                  <span className="font-bold uppercase text-emerald-700">{st.status}</span>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
            <Activity className="h-4 w-4 text-rose-600" />
            BullMQ Failed Jobs & DLQ Recovery
          </h2>
          {(failedJobsQuery.data?.data ?? []).length === 0 ? (
            <p className="text-xs text-slate-500">No failed jobs recorded. Trigger a shipping 502 callback failure from /warehouse to test DLQ recovery.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {(failedJobsQuery.data?.data ?? []).map((fj) => (
                <div key={fj.id} className="flex items-center justify-between rounded-xl bg-rose-50 p-3">
                  <div>
                    <div className="font-bold text-rose-900">
                      {fj.queue_name} / {fj.job_name}
                    </div>
                    <div className="text-rose-700">{fj.error_message}</div>
                  </div>
                  {fj.status === 'failed' ? (
                    <button
                      type="button"
                      onClick={() => retryJob.mutate(fj.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Retry
                    </button>
                  ) : (
                    <span className="font-bold uppercase text-emerald-700">{fj.status}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
