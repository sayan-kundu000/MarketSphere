import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import StorefrontPage from '../src/app/page';
import { AuthProvider } from '../src/components/AuthContext';

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...props }, children),
}));

describe('StorefrontPage UI', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/categories')) {
          return new Response(
            JSON.stringify({ ok: true, data: [{ id: 'c1', name: 'Electronics', slug: 'electronics' }] }),
            { status: 200 }
          );
        }
        if (url.includes('/api/v1/recommendations')) {
          return new Response(
            JSON.stringify({
              ok: true,
              data: {
                strategy_used: 'explainable_cold_start',
                cold_start: true,
                recommendations: [
                  {
                    product_id: 'p1',
                    title: 'AeroPulse ANC Wireless Headphones',
                    slug: 'aeropulse-anc-wireless-headphones',
                    category_slug: 'electronics',
                    score: 4.8,
                    strategy: 'explainable_cold_start',
                    reason_badge: 'Top-rated in Electronics',
                    factors: [{ signal: 'bayesian_rating', weight: 4.8, detail: '4.8 stars across 142 reviews' }],
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            data: [
              {
                id: 'p1',
                title: 'AeroPulse ANC Wireless Headphones',
                slug: 'aeropulse-anc-wireless-headphones',
                description: 'Studio ANC headphones',
                brand: 'AeroPulse',
                avg_rating: 4.85,
                review_count: 12,
                category_name: 'Electronics',
                category_slug: 'electronics',
                store_name: 'AeroPulse Audio',
                min_price_cents: 19900,
                total_available: 15,
                skus: [
                  {
                    id: 'sku1',
                    skuCode: 'AP-ANC-BLK-01',
                    variantName: 'Matte Black',
                    priceCents: 19900,
                    compareAtCents: null,
                    imageUrl: '/images/headphones-black.svg',
                  },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      })
    );
  });

  it('renders catalog products and explainable recommendations from FastAPI', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <StorefrontPage />
        </AuthProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getAllByText('AeroPulse ANC Wireless Headphones').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText('$199.00')).toBeInTheDocument();
    expect(screen.getByText('Top-rated in Electronics')).toBeInTheDocument();
    expect(screen.getByText('15 available')).toBeInTheDocument();
  });
});
