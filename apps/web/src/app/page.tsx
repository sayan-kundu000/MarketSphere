'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search, Sparkles, Star, CheckCircle2, ShoppingCart, SlidersHorizontal } from 'lucide-react';
import { apiFetch, formatCurrency } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

interface ProductRow {
  id: string;
  title: string;
  slug: string;
  description: string;
  brand: string;
  avg_rating: string | number;
  review_count: number;
  category_name: string;
  category_slug: string;
  store_name: string;
  min_price_cents: number;
  total_available: number;
  skus: Array<{
    id: string;
    skuCode: string;
    variantName: string;
    priceCents: number;
    compareAtCents: number | null;
    imageUrl: string | null;
  }>;
}

interface RecommendationItem {
  product_id: string;
  title: string;
  slug: string;
  category_slug: string;
  score: number;
  strategy: string;
  reason_badge: string;
  factors: Array<{ signal: string; weight: number; detail: string }>;
}

export default function StorefrontPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('newest');
  const [inStock, setInStock] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () =>
      apiFetch<Array<{ id: string; name: string; slug: string }>>('/api/v1/categories'),
  });

  const productsQuery = useQuery({
    queryKey: ['products', { q, category, sort, inStock }],
    queryFn: () => {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (category) params.set('category', category);
      if (sort) params.set('sort', sort);
      if (inStock) params.set('inStock', 'true');
      return apiFetch<ProductRow[]>(`/api/v1/products?${params.toString()}`);
    },
  });

  const recsQuery = useQuery({
    queryKey: ['recommendations', user?.id ?? 'anon'],
    queryFn: () =>
      apiFetch<{
        strategy_used: string;
        cold_start: boolean;
        recommendations: RecommendationItem[];
      }>('/api/v1/recommendations?limit=4'),
  });

  const addToCart = useMutation({
    mutationFn: (skuId: string) =>
      apiFetch('/api/v1/cart/items', {
        method: 'POST',
        body: JSON.stringify({ skuId, quantity: 1 }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cart'] });
      setToast('Added to cart! View cart or continue shopping.');
      setTimeout(() => setToast(null), 3500);
    },
    onError: (err: Error) => {
      setToast(`Error: ${err.message}`);
      setTimeout(() => setToast(null), 4000);
    },
  });

  const products = productsQuery.data?.data ?? [];
  const categories = categoriesQuery.data?.data ?? [];
  const recs = recsQuery.data?.data;

  return (
    <div className="space-y-8">
      {/* Hero Banner */}
      <section className="rounded-3xl bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 p-8 text-white shadow-lg">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-semibold text-indigo-200 ring-1 ring-indigo-400/30">
              <Sparkles className="h-3.5 w-3.5" />
              Multi-Vendor Marketplace • Atomic Inventory & FastAPI Pricing
            </span>
            <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
              Discover curated hardware & workspace gear from verified sellers.
            </h1>
            <p className="text-sm text-slate-300 sm:text-base">
              Real-time PostgreSQL warehouse reservations, Python FastAPI pricing & explainable
              recommendations, and sandboxed multi-seller fulfillment.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQ(searchInput);
            }}
            className="flex w-full max-w-md items-center gap-2 rounded-2xl bg-white/10 p-1.5 backdrop-blur ring-1 ring-white/20"
          >
            <Search className="ml-3 h-4 w-4 text-slate-300" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search headphones, ergonomic chair, USB-C..."
              aria-label="Search marketplace products"
              className="w-full bg-transparent px-2 py-2 text-sm text-white placeholder-slate-300 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-xl bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-400"
            >
              Search
            </button>
          </form>
        </div>
      </section>

      {toast && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-900 shadow-sm">
          {toast}
        </div>
      )}

      {/* Filter & Sort Controls */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCategory('')}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              category === ''
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            All Categories
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.slug)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                category === c.slug
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {c.name}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={inStock}
              onChange={(e) => setInStock(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            In Stock Only
          </label>
          <div className="flex items-center gap-1.5">
            <SlidersHorizontal className="h-4 w-4 text-slate-400" />
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              aria-label="Sort products"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="newest">Newest Arrivals</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="rating">Top Rated</option>
            </select>
          </div>
        </div>
      </section>

      {/* Catalog Grid */}
      <section>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">Marketplace Catalog</h2>
          <span className="text-xs font-medium text-slate-500">
            {products.length} product(s) shown
          </span>
        </div>

        {productsQuery.isLoading ? (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-80 animate-pulse rounded-2xl bg-slate-200" />
            ))}
          </div>
        ) : products.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
            <p className="text-sm font-medium text-slate-600">
              No products matched your filters. Try clearing the search or category filter.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {products.map((prod) => {
              const primarySku = prod.skus?.[0];
              const img = primarySku?.imageUrl || '/images/default-product.svg';
              return (
                <article
                  key={prod.id}
                  className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:shadow-md"
                >
                  <Link href={`/products/${prod.slug}`} className="block bg-slate-900">
                    <img
                      src={img}
                      alt={prod.title}
                      className="h-44 w-full object-cover"
                    />
                  </Link>
                  <div className="flex flex-1 flex-col p-5">
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-semibold text-indigo-600">{prod.category_name}</span>
                      <span className="flex items-center gap-1 font-medium text-amber-600">
                        <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                        {Number(prod.avg_rating).toFixed(1)} ({prod.review_count})
                      </span>
                    </div>
                    <Link
                      href={`/products/${prod.slug}`}
                      className="mb-1 text-base font-bold text-slate-900 hover:text-indigo-600"
                    >
                      {prod.title}
                    </Link>
                    <p className="mb-3 line-clamp-2 text-xs text-slate-500">{prod.description}</p>
                    <div className="mt-auto flex items-center justify-between border-t border-slate-100 pt-3">
                      <div>
                        <div className="text-lg font-extrabold text-slate-900">
                          {formatCurrency(prod.min_price_cents)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          by {prod.store_name} •{' '}
                          <span
                            className={
                              prod.total_available > 0 ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'
                            }
                          >
                            {prod.total_available > 0
                              ? `${prod.total_available} available`
                              : 'Out of stock'}
                          </span>
                        </div>
                      </div>

                      {primarySku && (
                        <button
                          type="button"
                          disabled={
                            prod.total_available <= 0 ||
                            addToCart.isPending ||
                            !user ||
                            (user.role !== 'customer' && user.role !== 'admin')
                          }
                          onClick={() => addToCart.mutate(primarySku.id)}
                          title={
                            !user
                              ? 'Sign in as a Customer to add items'
                              : 'Quick add primary SKU to cart'
                          }
                          className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                        >
                          <ShoppingCart className="h-3.5 w-3.5" />
                          Add
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Explainable Recommendations Shelf (FastAPI) */}
      {recs && recs.recommendations.length > 0 && (
        <section className="rounded-3xl border border-indigo-100 bg-gradient-to-r from-indigo-50/80 via-white to-sky-50/70 p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <Sparkles className="h-5 w-5 text-indigo-600" />
                Recommended For You (Python FastAPI Discovery Engine)
              </h2>
              <p className="text-xs text-slate-600">
                Strategy: <span className="font-mono font-semibold">{recs.strategy_used}</span>{' '}
                {recs.cold_start
                  ? '(Explainable cold-start ranking with Bayesian rating + popularity)'
                  : '(Personalized co-occurrence + attribute affinity)'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {recs.recommendations.map((rec) => (
              <Link
                key={rec.product_id}
                href={`/products/${rec.slug}`}
                className="flex flex-col justify-between rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm transition hover:border-indigo-300"
              >
                <div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                    <CheckCircle2 className="h-3 w-3" />
                    {rec.reason_badge}
                  </span>
                  <h3 className="mt-2 text-sm font-bold text-slate-900">{rec.title}</h3>
                </div>
                <div className="mt-3 space-y-1 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                  <div>
                    Score: <span className="font-semibold text-slate-800">{rec.score}</span>
                  </div>
                  {rec.factors[0] && <p className="line-clamp-2">{rec.factors[0].detail}</p>}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
