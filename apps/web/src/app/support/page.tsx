'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Headphones, RotateCcw, Webhook, Mail } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

export default function SupportPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const canAccess = user && (user.role === 'support_agent' || user.role === 'admin');

  const returnsQuery = useQuery({
    queryKey: ['support-returns'],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          return_number: string;
          order_number: string;
          product_title: string;
          customer_name: string;
          store_name: string;
          status: string;
          refund_amount_cents: number;
          reason: string;
          refund: { provider_refund_id: string; status: string } | null;
        }>
      >('/api/v1/support/returns'),
    enabled: Boolean(canAccess),
  });

  const webhooksQuery = useQuery({
    queryKey: ['support-webhooks'],
    queryFn: () =>
      apiFetch<
        Array<{ id: string; provider: string; event_id: string; event_type: string; status: string; created_at: string }>
      >('/api/v1/support/webhooks'),
    enabled: Boolean(canAccess),
  });

  const emailsQuery = useQuery({
    queryKey: ['support-emails'],
    queryFn: () =>
      apiFetch<Array<{ id: string; recipient: string; subject: string; status: string; created_at: string }>>(
        '/api/v1/support/emails'
      ),
    enabled: Boolean(canAccess),
  });

  const refundMutation = useMutation({
    mutationFn: ({ returnId, restockDecision }: { returnId: string; restockDecision: 'restock' | 'damaged_writeoff' }) =>
      apiFetch<{ deduplicated: boolean; refund: { provider_refund_id: string; amount_cents: number } }>(
        `/api/v1/support/returns/${returnId}/refund`,
        {
          method: 'POST',
          idempotencyKey: `ui-refund-${returnId}`,
          body: JSON.stringify({ restockDecision }),
        }
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['support-returns'] });
      setMsg(
        res.data.deduplicated
          ? `Duplicate refund blocked safely! Returned existing refund ${res.data.refund.provider_refund_id}.`
          : `Refund issued: ${res.data.refund.provider_refund_id} (${formatCurrency(res.data.refund.amount_cents)}).`
      );
    },
    onError: (e: Error) => setMsg(e.message),
  });

  if (!canAccess) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <Headphones className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
        <h1 className="text-xl font-bold">Support Agent Console</h1>
        <p className="mt-1 text-sm text-slate-600">
          Switch role to <strong>Support Agent</strong> or <strong>Admin</strong> in the header.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-extrabold text-slate-900">Support Desk, Returns & Event Inspector</h1>

      {msg && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-mono text-indigo-900">
          {msg}
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
          <RotateCcw className="h-4 w-4 text-indigo-600" />
          Customer Return Requests & Idempotent Refunds
        </h2>
        {(returnsQuery.data?.data ?? []).length === 0 ? (
          <p className="text-xs text-slate-500">No return requests submitted yet.</p>
        ) : (
          <div className="space-y-3">
            {(returnsQuery.data?.data ?? []).map((ret) => (
              <div key={ret.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-4 text-xs">
                <div>
                  <div className="font-bold text-slate-900">
                    {ret.return_number} • Order {ret.order_number} • {ret.product_title}
                  </div>
                  <div className="text-slate-600">
                    Buyer: {ret.customer_name} • Seller: {ret.store_name} • Reason: {ret.reason}
                  </div>
                  <div className="mt-1 font-semibold text-indigo-700">
                    Status: {ret.status.toUpperCase()} • Refund: {formatCurrency(ret.refund_amount_cents)}
                    {ret.refund ? ` • Provider ID: ${ret.refund.provider_refund_id}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => refundMutation.mutate({ returnId: ret.id, restockDecision: 'restock' })}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                  >
                    {ret.status === 'refunded' ? 'Test Duplicate Refund Guard' : 'Refund + Restock'}
                  </button>
                  {ret.status !== 'refunded' && (
                    <button
                      type="button"
                      onClick={() =>
                        refundMutation.mutate({ returnId: ret.id, restockDecision: 'damaged_writeoff' })
                      }
                      className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
                    >
                      Refund + Damaged Write-off
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
            <Webhook className="h-4 w-4 text-indigo-600" />
            Webhook Deduplication Log
          </h2>
          <div className="space-y-2 text-xs">
            {(webhooksQuery.data?.data ?? []).slice(0, 12).map((w) => (
              <div key={w.id} className="flex justify-between rounded-lg bg-slate-50 p-2.5">
                <span className="font-mono">
                  {w.provider} / {w.event_type} ({w.event_id.slice(0, 18)})
                </span>
                <span className="font-bold uppercase text-indigo-700">{w.status}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
            <Mail className="h-4 w-4 text-indigo-600" />
            Sandbox Email Outbox
          </h2>
          <div className="space-y-2 text-xs">
            {(emailsQuery.data?.data ?? []).slice(0, 12).map((em) => (
              <div key={em.id} className="flex justify-between rounded-lg bg-slate-50 p-2.5">
                <div>
                  <div className="font-semibold text-slate-800">{em.subject}</div>
                  <div className="text-slate-500">To: {em.recipient}</div>
                </div>
                <span className="font-bold uppercase text-emerald-700">{em.status}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
