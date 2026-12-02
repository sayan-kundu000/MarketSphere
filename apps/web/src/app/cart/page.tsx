'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2, Tag, ArrowRight, ShoppingBag } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

interface CartData {
  cartId: string;
  promoCode: string | null;
  items: Array<{
    cart_item_id: string;
    sku_id: string;
    quantity: number;
    sku_code: string;
    variant_name: string;
    price_cents: number;
    product_title: string;
    product_slug: string;
    store_name: string;
    available: number;
  }>;
  quote: {
    subtotal_cents: number;
    discount_cents: number;
    promo_applied: boolean;
    promo_reason: string | null;
    tax_cents: number;
    total_cents: number;
  };
}

export default function CartPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [promoInput, setPromoInput] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const cartQuery = useQuery({
    queryKey: ['cart'],
    queryFn: () => apiFetch<CartData>('/api/v1/cart'),
    enabled: Boolean(user && (user.role === 'customer' || user.role === 'admin')),
  });

  const updateQty = useMutation({
    mutationFn: ({ skuId, quantity }: { skuId: string; quantity: number }) =>
      apiFetch<CartData>(`/api/v1/cart/items/${skuId}`, {
        method: 'PATCH',
        body: JSON.stringify({ quantity }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['cart'] }),
    onError: (e: Error) => setMsg(e.message),
  });

  const applyPromo = useMutation({
    mutationFn: (code: string | null) =>
      apiFetch<CartData>('/api/v1/cart/promo', {
        method: 'POST',
        body: JSON.stringify({ promoCode: code }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['cart'] });
      setMsg(res.data.quote.promo_reason || 'Promo updated');
    },
    onError: (e: Error) => setMsg(e.message),
  });

  if (!user || (user.role !== 'customer' && user.role !== 'admin')) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <ShoppingBag className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
        <h1 className="text-xl font-bold text-slate-900">Customer Sign-In Required</h1>
        <p className="mt-1 text-sm text-slate-600">
          Use the <strong>Sign In / Switch Role</strong> button in the header to sign in as a Customer.
        </p>
      </div>
    );
  }

  const cart = cartQuery.data?.data;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-extrabold text-slate-900">Shopping Cart</h1>

      {msg && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm text-indigo-900">
          {msg}
        </div>
      )}

      {!cart || cart.items.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <p className="text-sm font-medium text-slate-600">Your cart is currently empty.</p>
          <Link
            href="/"
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Browse Marketplace
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            {cart.items.map((item) => (
              <div
                key={item.cart_item_id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
              >
                <div>
                  <Link
                    href={`/products/${item.product_slug}`}
                    className="font-bold text-slate-900 hover:text-indigo-600"
                  >
                    {item.product_title}
                  </Link>
                  <div className="text-xs text-slate-500">
                    {item.variant_name} • <span className="font-mono">{item.sku_code}</span> • Seller:{' '}
                    {item.store_name}
                  </div>
                  <div className="mt-1 text-xs font-medium text-emerald-700">
                    {item.available} available in warehouse stock
                  </div>
                </div>

                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateQty.mutate({ skuId: item.sku_id, quantity: item.quantity - 1 })
                      }
                      className="h-8 w-8 rounded-lg border border-slate-200 font-bold hover:bg-slate-100"
                    >
                      -
                    </button>
                    <span className="w-8 text-center text-sm font-semibold">{item.quantity}</span>
                    <button
                      type="button"
                      disabled={item.quantity >= item.available}
                      onClick={() =>
                        updateQty.mutate({ skuId: item.sku_id, quantity: item.quantity + 1 })
                      }
                      className="h-8 w-8 rounded-lg border border-slate-200 font-bold hover:bg-slate-100 disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                  <div className="w-24 text-right font-bold text-slate-900">
                    {formatCurrency(item.price_cents * item.quantity)}
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${item.product_title}`}
                    onClick={() => updateQty.mutate({ skuId: item.sku_id, quantity: 0 })}
                    className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <aside className="h-fit space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-bold text-slate-900">Python Pricing Quote</h2>
            <div className="space-y-2">
              <div className="flex gap-2">
                <input
                  value={promoInput}
                  onChange={(e) => setPromoInput(e.target.value)}
                  placeholder="Promo code (WELCOME10)"
                  className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs uppercase"
                />
                <button
                  type="button"
                  onClick={() => applyPromo.mutate(promoInput)}
                  className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Apply
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {['WELCOME10', 'SAVE25', 'TECH15', 'LIMITED5'].map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      setPromoInput(code);
                      applyPromo.mutate(code);
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 font-medium text-indigo-700 hover:bg-indigo-100"
                  >
                    <Tag className="h-3 w-3" />
                    {code}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-3 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span>{formatCurrency(cart.quote.subtotal_cents)}</span>
              </div>
              <div className="flex justify-between text-emerald-700">
                <span>Discount {cart.promoCode ? `(${cart.promoCode})` : ''}</span>
                <span>-{formatCurrency(cart.quote.discount_cents)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Estimated Tax (8%)</span>
                <span>{formatCurrency(cart.quote.tax_cents)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-slate-900">
                <span>Total</span>
                <span>{formatCurrency(cart.quote.total_cents)}</span>
              </div>
            </div>

            <Link
              href="/checkout"
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Proceed to Secure Checkout
              <ArrowRight className="h-4 w-4" />
            </Link>
          </aside>
        </div>
      )}
    </div>
  );
}
