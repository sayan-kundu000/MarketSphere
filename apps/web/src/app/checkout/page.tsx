'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Lock } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

export default function CheckoutPage() {
  const { user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [recipientName, setRecipientName] = useState('Aarav Patel');
  const [line1, setLine1] = useState('420 Market St');
  const [city, setCity] = useState('San Francisco');
  const [state, setState] = useState('CA');
  const [postalCode, setPostalCode] = useState('94105');
  const [phone, setPhone] = useState('555-0192');
  const [paymentMode, setPaymentMode] = useState<
    'auto_approve' | 'require_webhook' | 'decline' | 'duplicate_webhook_test'
  >('auto_approve');
  const [idempotencyKey] = useState(() => `chk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [error, setError] = useState<string | null>(null);

  const cartQuery = useQuery({
    queryKey: ['cart'],
    queryFn: () =>
      apiFetch<{
        promoCode: string | null;
        items: Array<{ sku_code: string; product_title: string; quantity: number; price_cents: number }>;
        quote: { subtotal_cents: number; discount_cents: number; tax_cents: number; total_cents: number };
      }>('/api/v1/cart'),
    enabled: Boolean(user),
  });

  const checkoutMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ orderId: string; orderNumber: string; status: string }>('/api/v1/checkout', {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify({
          shippingAddress: {
            recipientName,
            line1,
            city,
            state,
            postalCode,
            country: 'US',
            phone,
          },
          promoCode: cartQuery.data?.data?.promoCode ?? null,
          paymentSimulationMode: paymentMode,
        }),
      }),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ['cart'] });
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
      router.push(`/orders/${res.data.orderId}`);
    },
    onError: (err: Error) => setError(err.message),
  });

  const cart = cartQuery.data?.data;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Atomic Checkout & Reservation</h1>
          <p className="text-xs text-slate-500">
            Idempotency-Key: <span className="font-mono">{idempotencyKey}</span>
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
          <Lock className="h-3.5 w-3.5" />
          Transactional Row Lock Protection
        </span>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            checkoutMutation.mutate();
          }}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <h2 className="text-base font-bold text-slate-900">1. Shipping Address</h2>
          <div className="space-y-3 text-sm">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Recipient Name</label>
              <input
                required
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Street Address</label>
              <input
                required
                value={line1}
                onChange={(e) => setLine1(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">City</label>
                <input
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">State</label>
                <input
                  required
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Postal</label>
                <input
                  required
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Phone</label>
              <input
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
          </div>

          <h2 className="pt-2 text-base font-bold text-slate-900">2. Payment Sandbox Mode</h2>
          <select
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value as typeof paymentMode)}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="auto_approve">Instant Sandbox Approval (Signed Webhook)</option>
            <option value="require_webhook">Reserve Stock Only (Pending Payment 15m)</option>
            <option value="duplicate_webhook_test">Duplicate Webhook Deduplication Test</option>
            <option value="decline">Simulate Card Decline & Auto-Release</option>
          </select>

          <button
            type="submit"
            disabled={checkoutMutation.isPending || !cart || cart.items.length === 0}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700 disabled:bg-slate-300"
          >
            <ShieldCheck className="h-4 w-4" />
            {checkoutMutation.isPending ? 'Locking Inventory & Processing...' : 'Place Order'}
          </button>
        </form>

        <div className="h-fit space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Order Summary</h2>
          {cart?.items.map((item) => (
            <div key={item.sku_code} className="flex justify-between text-xs text-slate-700">
              <span>
                {item.quantity}x {item.product_title}
              </span>
              <span className="font-semibold">
                {formatCurrency(item.price_cents * item.quantity)}
              </span>
            </div>
          ))}
          {cart && (
            <div className="space-y-1.5 border-t border-slate-100 pt-3 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span>{formatCurrency(cart.quote.subtotal_cents)}</span>
              </div>
              <div className="flex justify-between text-emerald-700">
                <span>Discount</span>
                <span>-{formatCurrency(cart.quote.discount_cents)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Tax</span>
                <span>{formatCurrency(cart.quote.tax_cents)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 font-extrabold text-slate-900">
                <span>Total</span>
                <span>{formatCurrency(cart.quote.total_cents)}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
