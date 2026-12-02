'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, ShoppingBag, Star, ShieldCheck } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

interface ProductDetail {
  id: string;
  title: string;
  slug: string;
  description: string;
  brand: string;
  avg_rating: number;
  review_count: number;
  category_name: string;
  store_name: string;
  skus: Array<{
    id: string;
    sku_code: string;
    variant_name: string;
    price_cents: number;
    compare_at_cents: number | null;
    image_url: string | null;
    on_hand: number;
    reserved: number;
    available: number;
  }>;
  reviews: Array<{
    id: string;
    rating: number;
    title: string;
    body: string;
    seller_reply: string | null;
    customer_name: string;
    created_at: string;
  }>;
}

export default function ProductDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = params?.slug;
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const productQuery = useQuery({
    queryKey: ['product', slug],
    queryFn: () => apiFetch<ProductDetail>(`/api/v1/products/${slug}`),
    enabled: Boolean(slug),
  });

  const product = productQuery.data?.data;
  const [selectedSkuId, setSelectedSkuId] = useState<string>('');
  const [quantity, setQuantity] = useState(1);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (product?.skus?.[0] && !selectedSkuId) {
      setSelectedSkuId(product.skus[0].id);
    }
  }, [product, selectedSkuId]);

  const recsQuery = useQuery({
    queryKey: ['similar', product?.id],
    queryFn: () =>
      apiFetch<{
        recommendations: Array<{
          product_id: string;
          title: string;
          slug: string;
          reason_badge: string;
          score: number;
        }>;
      }>(`/api/v1/recommendations?limit=3&excludeProductId=${product!.id}`),
    enabled: Boolean(product?.id),
  });

  const addMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/cart/items', {
        method: 'POST',
        body: JSON.stringify({ skuId: selectedSkuId, quantity }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cart'] });
      setFeedback('Added to cart! Proceed to Cart or Checkout to reserve stock.');
    },
    onError: (err: Error) => {
      setFeedback(`Could not add: ${err.message}`);
    },
  });

  if (productQuery.isLoading) {
    return <div className="h-96 animate-pulse rounded-3xl bg-slate-200" />;
  }

  if (!product) {
    return (
      <div className="rounded-2xl bg-white p-10 text-center">
        <p className="font-semibold text-slate-700">Product not found.</p>
        <Link href="/" className="mt-3 inline-block text-sm text-indigo-600 underline">
          Return to storefront
        </Link>
      </div>
    );
  }

  const activeSku = product.skus.find((s) => s.id === selectedSkuId) ?? product.skus[0];

  return (
    <div className="space-y-8">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-indigo-600"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Catalog
      </Link>

      <div className="grid grid-cols-1 gap-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm lg:grid-cols-2 lg:p-8">
        <div>
          <img
            src={activeSku?.image_url || '/images/default-product.svg'}
            alt={product.title}
            className="h-80 w-full rounded-2xl object-cover shadow-inner"
          />
        </div>

        <div className="flex flex-col space-y-5">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-indigo-600">
              <span>{product.category_name}</span>
              <span>•</span>
              <span>Sold by {product.store_name}</span>
            </div>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 sm:text-3xl">
              {product.title}
            </h1>
            <div className="mt-2 flex items-center gap-2 text-sm text-slate-600">
              <span className="flex items-center gap-1 font-semibold text-amber-600">
                <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
                {product.avg_rating.toFixed(1)}
              </span>
              <span>({product.review_count} verified reviews)</span>
            </div>
          </div>

          <p className="text-sm leading-relaxed text-slate-600">{product.description}</p>

          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Select Variant / SKU
            </div>
            <div className="flex flex-wrap gap-2">
              {product.skus.map((sku) => (
                <button
                  key={sku.id}
                  type="button"
                  onClick={() => setSelectedSkuId(sku.id)}
                  className={`rounded-xl border px-3.5 py-2 text-left text-xs transition ${
                    sku.id === activeSku?.id
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900 ring-1 ring-indigo-600'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <div className="font-bold">{sku.variant_name}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {sku.sku_code} • {formatCurrency(sku.price_cents)}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {activeSku && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-baseline justify-between">
                <div>
                  <span className="text-2xl font-extrabold text-slate-900">
                    {formatCurrency(activeSku.price_cents)}
                  </span>
                  {activeSku.compare_at_cents && (
                    <span className="ml-2 text-sm text-slate-400 line-through">
                      {formatCurrency(activeSku.compare_at_cents)}
                    </span>
                  )}
                </div>
                <span className="text-xs font-medium text-slate-600">
                  On Hand: {activeSku.on_hand} • Reserved: {activeSku.reserved} •{' '}
                  <strong className="text-emerald-700">Available: {activeSku.available}</strong>
                </span>
              </div>
              {activeSku.available === 1 && (
                <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                  <AlertTriangle className="h-4 w-4" />
                  Last unit remaining — protected by PostgreSQL row-level checkout locking!
                </div>
              )}
            </div>
          )}

          {feedback && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-medium text-indigo-900">
              {feedback}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              Qty:
              <input
                type="number"
                min={1}
                max={Math.max(1, activeSku?.available ?? 1)}
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
                className="w-20 rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
            <button
              type="button"
              disabled={
                !activeSku ||
                activeSku.available <= 0 ||
                addMutation.isPending ||
                !user ||
                (user.role !== 'customer' && user.role !== 'admin')
              }
              onClick={() => addMutation.mutate()}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:bg-slate-300 disabled:text-slate-600"
            >
              <ShoppingBag className="h-4 w-4" />
              {!user
                ? 'Sign in as Customer to Buy'
                : activeSku?.available === 0
                  ? 'Out of Stock'
                  : addMutation.isPending
                    ? 'Adding...'
                    : 'Add to Cart'}
            </button>
          </div>
        </div>
      </div>

      {/* Verified Reviews */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-4 text-lg font-bold text-slate-900">Verified Buyer Reviews</h2>
        {product.reviews.length === 0 ? (
          <p className="text-sm text-slate-500">No reviews yet. Delivered buyers can submit verified reviews from their order page.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {product.reviews.map((rev) => (
              <div key={rev.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-900">{rev.customer_name}</span>
                  <span className="flex items-center gap-1 font-semibold text-emerald-700">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Verified Purchase • {rev.rating}/5
                  </span>
                </div>
                <h3 className="mt-1 text-sm font-semibold text-slate-900">{rev.title}</h3>
                <p className="mt-1 text-xs text-slate-600">{rev.body}</p>
                {rev.seller_reply && (
                  <div className="mt-2 rounded-lg bg-white p-2 text-xs text-slate-600">
                    <strong className="text-indigo-700">Seller reply:</strong> {rev.seller_reply}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Complementary Picks */}
      {recsQuery.data?.data?.recommendations && recsQuery.data.data.recommendations.length > 0 && (
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-3 text-lg font-bold text-slate-900">You Might Also Like</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {recsQuery.data.data.recommendations.map((r) => (
              <Link
                key={r.product_id}
                href={`/products/${r.slug}`}
                className="rounded-2xl border border-slate-200 p-4 hover:border-indigo-400"
              >
                <span className="text-[11px] font-semibold text-indigo-600">{r.reason_badge}</span>
                <div className="mt-1 font-bold text-slate-900">{r.title}</div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
