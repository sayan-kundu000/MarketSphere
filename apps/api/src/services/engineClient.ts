import { config } from '../config.js';
import { logger } from '../lib/logger.js';

export interface EnginePricingLineItem {
  sku_code: string;
  product_id: string;
  seller_id: string;
  category_slug: string;
  unit_price_cents: number;
  quantity: number;
  seller_commission_bps: number;
  category_commission_bps?: number | null;
}

export interface EnginePromotionInput {
  code: string;
  rule_type: 'percentage' | 'fixed_cents' | 'category_percentage';
  value: number;
  min_order_cents: number;
  max_discount_cents?: number | null;
  category_slug?: string | null;
}

export interface EnginePricingQuote {
  subtotal_cents: number;
  discount_cents: number;
  promo_applied: boolean;
  promo_reason: string | null;
  shipping_cents: number;
  tax_cents: number;
  total_cents: number;
  total_commission_cents: number;
  items: Array<{
    sku_code: string;
    product_id: string;
    seller_id: string;
    quantity: number;
    unit_price_cents: number;
    gross_cents: number;
    discount_cents: number;
    taxable_cents: number;
    commission_bps: number;
    commission_cents: number;
    net_seller_cents: number;
  }>;
  seller_breakdown: Array<{
    seller_id: string;
    gross_cents: number;
    discount_cents: number;
    commission_cents: number;
    net_seller_cents: number;
  }>;
}

async function fetchWithRetry(path: string, body: unknown, timeoutMs = 3000): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${config.pythonEngineUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status < 500) return res;
      lastErr = new Error(`Engine returned HTTP ${res.status}`);
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr;
}

function fallbackPricingQuote(
  items: EnginePricingLineItem[],
  promotion: EnginePromotionInput | null,
  shippingCents: number,
  taxRateBps: number
): EnginePricingQuote {
  const subtotal = items.reduce((sum, i) => sum + i.unit_price_cents * i.quantity, 0);
  let discount = 0;
  let promoApplied = false;
  let promoReason: string | null = null;

  if (promotion) {
    if (subtotal < promotion.min_order_cents) {
      promoReason = `Minimum order of ${promotion.min_order_cents} cents required for ${promotion.code}`;
    } else if (promotion.rule_type === 'fixed_cents') {
      discount = Math.min(promotion.value, subtotal);
      promoApplied = discount > 0;
    } else if (promotion.rule_type === 'percentage') {
      discount = Math.round((subtotal * promotion.value) / 100);
      if (promotion.max_discount_cents) {
        discount = Math.min(discount, promotion.max_discount_cents);
      }
      promoApplied = discount > 0;
    } else if (promotion.rule_type === 'category_percentage') {
      const catSum = items
        .filter((i) => i.category_slug === promotion.category_slug)
        .reduce((s, i) => s + i.unit_price_cents * i.quantity, 0);
      if (catSum === 0) {
        promoReason = `No items in category '${promotion.category_slug}'`;
      } else {
        discount = Math.round((catSum * promotion.value) / 100);
        if (promotion.max_discount_cents) {
          discount = Math.min(discount, promotion.max_discount_cents);
        }
        promoApplied = discount > 0;
      }
    }
  }

  let remainingDisc = discount;
  const priced = items.map((item, idx) => {
    const gross = item.unit_price_cents * item.quantity;
    const itemDisc =
      idx === items.length - 1
        ? remainingDisc
        : subtotal > 0
          ? Math.floor((discount * gross) / subtotal)
          : 0;
    remainingDisc -= itemDisc;
    const taxable = Math.max(0, gross - itemDisc);
    const bps = item.category_commission_bps ?? item.seller_commission_bps;
    const commission = Math.round((taxable * bps) / 10000);
    return {
      sku_code: item.sku_code,
      product_id: item.product_id,
      seller_id: item.seller_id,
      quantity: item.quantity,
      unit_price_cents: item.unit_price_cents,
      gross_cents: gross,
      discount_cents: itemDisc,
      taxable_cents: taxable,
      commission_bps: bps,
      commission_cents: commission,
      net_seller_cents: taxable - commission,
    };
  });

  const taxableSubtotal = Math.max(0, subtotal - discount);
  const taxCents = Math.round((taxableSubtotal * taxRateBps) / 10000);
  const sellerMap = new Map<string, { seller_id: string; gross_cents: number; discount_cents: number; commission_cents: number; net_seller_cents: number }>();
  for (const p of priced) {
    const cur = sellerMap.get(p.seller_id) ?? {
      seller_id: p.seller_id,
      gross_cents: 0,
      discount_cents: 0,
      commission_cents: 0,
      net_seller_cents: 0,
    };
    cur.gross_cents += p.gross_cents;
    cur.discount_cents += p.discount_cents;
    cur.commission_cents += p.commission_cents;
    cur.net_seller_cents += p.net_seller_cents;
    sellerMap.set(p.seller_id, cur);
  }

  return {
    subtotal_cents: subtotal,
    discount_cents: discount,
    promo_applied: promoApplied,
    promo_reason: promoReason,
    shipping_cents: shippingCents,
    tax_cents: taxCents,
    total_cents: taxableSubtotal + shippingCents + taxCents,
    total_commission_cents: priced.reduce((s, i) => s + i.commission_cents, 0),
    items: priced,
    seller_breakdown: [...sellerMap.values()],
  };
}

export async function callEnginePricingQuote(
  items: EnginePricingLineItem[],
  promotion: EnginePromotionInput | null,
  shippingCents = 0,
  taxRateBps = 800
): Promise<EnginePricingQuote> {
  try {
    const res = await fetchWithRetry('/pricing/quote', {
      items,
      promotion,
      shipping_cents: shippingCents,
      tax_rate_bps: taxRateBps,
    });
    if (res.ok) {
      return (await res.json()) as EnginePricingQuote;
    }
    logger.warn({ status: res.status }, 'Python engine pricing quote non-OK; using deterministic fallback');
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Python engine unreachable for pricing; using fallback');
  }
  return fallbackPricingQuote(items, promotion, shippingCents, taxRateBps);
}

export async function callEngineNormalizeFeed(payload: {
  seller_id: string;
  format: 'json' | 'csv';
  rows?: unknown[];
  csv_text?: string;
}) {
  const res = await fetchWithRetry('/feeds/normalize', payload, 5000);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message ?? `Feed engine error HTTP ${res.status}`);
  }
  return res.json();
}

export async function callEngineRecommendations(payload: {
  customer_id: string | null;
  limit: number;
  catalog: unknown[];
  events: unknown[];
  exclude_product_ids?: string[];
}) {
  try {
    const res = await fetchWithRetry('/recommendations/for-user', payload, 2500);
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Python recommendation engine unavailable; returning fallback');
  }
  // Safe deterministic explainable fallback when Python service is offline
  const catalog = payload.catalog as Array<{
    product_id: string;
    title: string;
    slug: string;
    category_slug: string;
    avg_rating?: number;
    review_count?: number;
    in_stock?: boolean;
  }>;
  const ranked = [...catalog]
    .filter((c) => c.in_stock !== false)
    .sort((a, b) => (b.avg_rating ?? 0) - (a.avg_rating ?? 0))
    .slice(0, payload.limit)
    .map((p) => ({
      product_id: p.product_id,
      title: p.title,
      slug: p.slug,
      category_slug: p.category_slug,
      score: p.avg_rating ?? 4.5,
      strategy: 'explainable_cold_start',
      reason_badge: 'Top-rated marketplace pick',
      factors: [
        {
          signal: 'fallback_rating',
          weight: p.avg_rating ?? 4.5,
          detail: `${p.avg_rating ?? 4.5} average buyer rating`,
        },
      ],
    }));
  return {
    customer_id: payload.customer_id,
    strategy_used: 'explainable_cold_start_fallback',
    cold_start: true,
    recommendations: ranked,
  };
}
