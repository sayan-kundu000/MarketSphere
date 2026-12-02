'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Store, UploadCloud, PlusCircle, CheckCircle } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

export default function SellerPortalPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);

  const [title, setTitle] = useState('StudioFlow Monitor Arm');
  const [brand, setBrand] = useState('AeroPulse');
  const [skuCode, setSkuCode] = useState('AP-ARM-BLK-01');
  const [priceCents, setPriceCents] = useState(14900);
  const [initialStock, setInitialStock] = useState(20);
  const [csvFeed, setCsvFeed] = useState(
    'raw_sku,title,brand,category,price,currency,stock,variant_name\n ap-mic-usb-01 , StudioCondenser USB Mic , AeroPulse , audio , $119.00 , USD , 25 , Matte Black \n ap-arm-eur-02 , Pro Monitor Arm , AeroPulse , home , 135.00 , EUR , 12 , Silver '
  );

  const canAccess = user && (user.role === 'seller' || user.role === 'admin');

  const profileQuery = useQuery({
    queryKey: ['seller-profile', user?.id],
    queryFn: () => apiFetch<{ store_name: string; onboarding_status: string; commission_rate_bps: number }>('/api/v1/seller/profile'),
    enabled: Boolean(canAccess),
  });

  const productsQuery = useQuery({
    queryKey: ['seller-products', user?.id],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          title: string;
          status: string;
          category_name: string;
          skus: Array<{ skuCode: string; variantName: string; priceCents: number; onHand: number; reserved: number }>;
        }>
      >('/api/v1/seller/products'),
    enabled: Boolean(canAccess),
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => apiFetch<Array<{ id: string; name: string }>>('/api/v1/categories'),
  });

  const ordersQuery = useQuery({
    queryKey: ['seller-orders', user?.id],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          suborder_number: string;
          order_number: string;
          status: string;
          subtotal_cents: number;
          commission_cents: number;
          net_seller_cents: number;
        }>
      >('/api/v1/seller/orders'),
    enabled: Boolean(canAccess),
  });

  const settlementsQuery = useQuery({
    queryKey: ['seller-settlements', user?.id],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          settlement_number: string;
          gross_cents: number;
          commission_cents: number;
          net_payout_cents: number;
          status: string;
        }>
      >('/api/v1/seller/settlements'),
    enabled: Boolean(canAccess),
  });

  const createProd = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/seller/products', {
        method: 'POST',
        body: JSON.stringify({
          categoryId: categoriesQuery.data?.data?.[0]?.id,
          title,
          brand,
          description: `${title} engineered for modern multi-vendor commerce workspaces.`,
          skus: [
            {
              skuCode,
              variantName: 'Standard Edition',
              priceCents: Number(priceCents),
              initialStock: Number(initialStock),
            },
          ],
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['seller-products'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      setMsg(`Created product ${title} (${skuCode})`);
    },
    onError: (e: Error) => setMsg(e.message),
  });

  const importFeed = useMutation({
    mutationFn: () =>
      apiFetch<{ accepted_count: number; rejected_count: number; deterministic_digest: string; upsertedSkus: number }>(
        '/api/v1/seller/feeds/import',
        {
          method: 'POST',
          body: JSON.stringify({ format: 'csv', csvText: csvFeed }),
        }
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['seller-products'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      setMsg(
        `FastAPI Normalized Feed: ${res.data.accepted_count} accepted, ${res.data.rejected_count} rejected, digest ${res.data.deterministic_digest.slice(0, 16)}...`
      );
    },
    onError: (e: Error) => setMsg(e.message),
  });

  if (!canAccess) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <Store className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
        <h1 className="text-xl font-bold">Seller Portal</h1>
        <p className="mt-1 text-sm text-slate-600">
          Switch role to <strong>Seller (AeroPulse)</strong> or <strong>Admin</strong> in the header.
        </p>
      </div>
    );
  }

  const profile = profileQuery.data?.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">
            Seller Portal — {profile?.store_name ?? 'Vendor Workspace'}
          </h1>
          <p className="text-xs text-slate-500">
            Commission Rate: {((profile?.commission_rate_bps ?? 1000) / 100).toFixed(1)}% • Strictly
            isolated by seller ownership middleware
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold uppercase text-emerald-700">
          <CheckCircle className="h-3.5 w-3.5" />
          {profile?.onboarding_status ?? 'approved'}
        </span>
      </div>

      {msg && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-mono text-indigo-900">
          {msg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Create Product */}
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <PlusCircle className="h-4 w-4 text-indigo-600" />
            Add Catalog Product & SKU
          </h2>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Product Title"
              className="col-span-2 rounded-xl border border-slate-300 px-3 py-2"
            />
            <input
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              placeholder="Brand"
              className="rounded-xl border border-slate-300 px-3 py-2"
            />
            <input
              value={skuCode}
              onChange={(e) => setSkuCode(e.target.value)}
              placeholder="SKU Code"
              className="rounded-xl border border-slate-300 px-3 py-2 font-mono uppercase"
            />
            <input
              type="number"
              value={priceCents}
              onChange={(e) => setPriceCents(Number(e.target.value))}
              placeholder="Price (cents)"
              className="rounded-xl border border-slate-300 px-3 py-2"
            />
            <input
              type="number"
              value={initialStock}
              onChange={(e) => setInitialStock(Number(e.target.value))}
              placeholder="Initial Stock"
              className="rounded-xl border border-slate-300 px-3 py-2"
            />
          </div>
          <button
            type="button"
            onClick={() => createProd.mutate()}
            className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            Publish Product & Stock Ledger
          </button>
        </section>

        {/* Bulk CSV Feed via Python FastAPI */}
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <UploadCloud className="h-4 w-4 text-indigo-600" />
            Bulk CSV Feed Normalization (Python FastAPI)
          </h2>
          <textarea
            rows={4}
            value={csvFeed}
            onChange={(e) => setCsvFeed(e.target.value)}
            className="w-full rounded-xl border border-slate-300 p-3 font-mono text-[11px]"
          />
          <button
            type="button"
            onClick={() => importFeed.mutate()}
            className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Normalize & Import Feed
          </button>
        </section>
      </div>

      {/* Seller Products */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-base font-bold text-slate-900">Seller Catalog & Live SKUs</h2>
        <div className="divide-y divide-slate-100">
          {(productsQuery.data?.data ?? []).map((p) => (
            <div key={p.id} className="py-3 text-sm">
              <div className="flex justify-between font-bold text-slate-900">
                <span>{p.title}</span>
                <span className="text-xs font-semibold text-indigo-600">{p.category_name}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-2">
                {p.skus.map((s) => (
                  <span key={s.skuCode} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs">
                    <span className="font-mono font-bold">{s.skuCode}</span> • {formatCurrency(s.priceCents)} • OnHand{' '}
                    {s.onHand} / Reserved {s.reserved}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Suborders & Settlements */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 text-base font-bold text-slate-900">Seller Sub-Orders</h2>
          <div className="space-y-2">
            {(ordersQuery.data?.data ?? []).map((o) => (
              <div key={o.id} className="flex justify-between rounded-xl bg-slate-50 p-3 text-xs">
                <div>
                  <div className="font-mono font-bold">{o.suborder_number}</div>
                  <div className="text-slate-500">Order {o.order_number} • {o.status}</div>
                </div>
                <div className="text-right">
                  <div className="font-bold text-emerald-700">{formatCurrency(o.net_seller_cents)} net</div>
                  <div className="text-slate-500">Fee {formatCurrency(o.commission_cents)}</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 text-base font-bold text-slate-900">Settlement Statements</h2>
          {(settlementsQuery.data?.data ?? []).length === 0 ? (
            <p className="text-xs text-slate-500">No settlement batches generated yet (Admin can generate from /admin).</p>
          ) : (
            <div className="space-y-2">
              {(settlementsQuery.data?.data ?? []).map((st) => (
                <div key={st.id} className="flex justify-between rounded-xl bg-slate-50 p-3 text-xs">
                  <span className="font-mono font-bold">{st.settlement_number}</span>
                  <span>
                    {formatCurrency(st.net_payout_cents)} ({st.status})
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
