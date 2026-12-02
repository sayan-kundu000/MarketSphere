'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Truck, CreditCard, RotateCcw, XCircle } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';

interface OrderDetail {
  id: string;
  order_number: string;
  status: string;
  subtotal_cents: number;
  discount_cents: number;
  tax_cents: number;
  total_cents: number;
  promo_code: string | null;
  suborders: Array<{
    id: string;
    suborder_number: string;
    store_name: string;
    status: string;
    subtotal_cents: number;
    commission_cents: number;
    net_seller_cents: number;
  }>;
  items: Array<{
    id: string;
    product_title: string;
    variant_name: string;
    sku_code: string;
    quantity: number;
    unit_price_cents: number;
    fulfilled_quantity: number;
  }>;
  paymentIntent: {
    provider_intent_id: string;
    status: string;
    amount_cents: number;
    client_secret_masked: string;
  } | null;
  shipments: Array<{
    id: string;
    tracking_number: string;
    carrier: string;
    status: string;
  }>;
  events: Array<{
    id: string;
    event_type: string;
    from_status: string | null;
    to_status: string | null;
    notes: string;
    created_at: string;
  }>;
  returns: Array<{
    id: string;
    return_number: string;
    status: string;
    quantity: number;
    reason: string;
    refund_amount_cents: number;
  }>;
  reservations: Array<{
    id: string;
    quantity: number;
    status: string;
    expires_at: string;
  }>;
}

export default function OrderDetailPage() {
  const params = useParams<{ id: string }>();
  const orderId = params?.id;
  const queryClient = useQueryClient();
  const [returnItemId, setReturnItemId] = useState('');
  const [returnReason, setReturnReason] = useState('Item did not match desk setup dimensions');
  const [msg, setMsg] = useState<string | null>(null);

  const orderQuery = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => apiFetch<OrderDetail>(`/api/v1/orders/${orderId}`),
    enabled: Boolean(orderId),
  });

  const simPayMutation = useMutation({
    mutationFn: (opts: { outcome: 'ok' | 'fail'; duplicateTest?: boolean }) =>
      apiFetch('/api/v1/webhooks/sandbox/simulate-payment', {
        method: 'POST',
        body: JSON.stringify({ orderId, outcome: opts.outcome, duplicateTest: opts.duplicateTest }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['order', orderId] });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      setMsg(`Webhook simulator result: ${JSON.stringify(res.data)}`);
    },
    onError: (e: Error) => setMsg(e.message),
  });

  const cancelMutation = useMutation({
    mutationFn: () => apiFetch(`/api/v1/orders/${orderId}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['order', orderId] });
      setMsg('Order cancelled and active reservations released.');
    },
    onError: (e: Error) => setMsg(e.message),
  });

  const returnMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/orders/${orderId}/returns`, {
        method: 'POST',
        body: JSON.stringify({
          orderItemId: returnItemId || order?.items[0]?.id,
          quantity: 1,
          reason: returnReason,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['order', orderId] });
      setMsg('Return request submitted! Support or Seller can now approve and refund.');
    },
    onError: (e: Error) => setMsg(e.message),
  });

  const order = orderQuery.data?.data;
  if (orderQuery.isLoading) return <div className="h-64 animate-pulse rounded-3xl bg-slate-200" />;
  if (!order) return <div className="rounded-2xl bg-white p-8">Order not found or access denied.</div>;

  return (
    <div className="space-y-6">
      <Link href="/orders" className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-indigo-600">
        <ArrowLeft className="h-4 w-4" />
        Back to Orders
      </Link>

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-mono text-2xl font-extrabold text-slate-900">{order.order_number}</h1>
            <span className="rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold uppercase text-indigo-800">
              {order.status.replace('_', ' ')}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Total: {formatCurrency(order.total_cents)} • Discount: {formatCurrency(order.discount_cents)} • Tax:{' '}
            {formatCurrency(order.tax_cents)}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {order.status === 'pending_payment' && (
            <>
              <button
                type="button"
                onClick={() => simPayMutation.mutate({ outcome: 'ok', duplicateTest: true })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <CreditCard className="h-4 w-4" />
                Fire Signed Payment Webhook (x2 Dedupe Test)
              </button>
              <button
                type="button"
                onClick={() => simPayMutation.mutate({ outcome: 'fail' })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                Simulate Payment Decline
              </button>
            </>
          )}
          {['pending_payment', 'confirmed'].includes(order.status) && (
            <button
              type="button"
              onClick={() => cancelMutation.mutate()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <XCircle className="h-4 w-4" />
              Cancel Order
            </button>
          )}
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-mono text-indigo-900">
          {msg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Seller Suborders & Items */}
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Items & Multi-Seller Fulfillment Split</h2>
          {order.suborders.map((sub) => (
            <div key={sub.id} className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs">
              <div className="flex justify-between font-bold text-slate-800">
                <span>
                  {sub.suborder_number} ({sub.store_name})
                </span>
                <span className="uppercase text-indigo-700">{sub.status}</span>
              </div>
              <div className="mt-1 text-slate-500">
                Gross: {formatCurrency(sub.subtotal_cents)} • Platform Commission:{' '}
                {formatCurrency(sub.commission_cents)} • Net Seller:{' '}
                {formatCurrency(sub.net_seller_cents)}
              </div>
            </div>
          ))}
          <div className="divide-y divide-slate-100 pt-2">
            {order.items.map((item) => (
              <div key={item.id} className="flex items-center justify-between py-2.5 text-sm">
                <div>
                  <div className="font-semibold text-slate-900">{item.product_title}</div>
                  <div className="text-xs text-slate-500">
                    {item.variant_name} ({item.sku_code}) • Qty {item.quantity} (Fulfilled:{' '}
                    {item.fulfilled_quantity})
                  </div>
                </div>
                <div className="font-bold">{formatCurrency(item.unit_price_cents * item.quantity)}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Payment, Shipments, Reservations & Timeline */}
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Payment, Shipping & Reservations</h2>
          {order.paymentIntent && (
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <strong>Payment Intent:</strong> {order.paymentIntent.provider_intent_id} •{' '}
              <span className="font-bold uppercase text-indigo-700">{order.paymentIntent.status}</span>
            </div>
          )}
          {order.shipments.map((s) => (
            <div key={s.id} className="flex items-center justify-between rounded-xl bg-emerald-50 p-3 text-xs text-emerald-900">
              <span className="flex items-center gap-1.5 font-semibold">
                <Truck className="h-4 w-4" />
                {s.carrier}: {s.tracking_number}
              </span>
              <span className="font-bold uppercase">{s.status}</span>
            </div>
          ))}
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-slate-700">Audit Timeline</div>
            {order.events.map((ev) => (
              <div key={ev.id} className="border-l-2 border-indigo-300 pl-3 text-xs text-slate-600">
                <span className="font-semibold text-slate-800">{ev.event_type}</span>: {ev.notes}
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Return Request Section */}
      {['delivered', 'shipped', 'partially_shipped'].includes(order.status) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
            <RotateCcw className="h-4 w-4 text-indigo-600" />
            Request Return / Refund
          </h2>
          <div className="flex flex-wrap gap-3">
            <select
              value={returnItemId || order.items[0]?.id || ''}
              onChange={(e) => setReturnItemId(e.target.value)}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
            >
              {order.items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.product_title} ({it.sku_code})
                </option>
              ))}
            </select>
            <input
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={() => returnMutation.mutate()}
              className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Submit Return Request
            </button>
          </div>
          {order.returns.length > 0 && (
            <div className="mt-4 space-y-2">
              {order.returns.map((r) => (
                <div key={r.id} className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
                  <strong>{r.return_number}</strong> • Status: <span className="uppercase">{r.status}</span> •{' '}
                  Amount: {formatCurrency(r.refund_amount_cents)} • Reason: {r.reason}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
