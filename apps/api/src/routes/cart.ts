import { Router } from 'express';
import { cartItemSchema } from '@marketsphere/shared';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { callEnginePricingQuote, type EnginePromotionInput } from '../services/engineClient.js';

export const cartRouter = Router();

cartRouter.use(authenticate, requireRoles('customer', 'admin'));

async function getOrCreateCart(customerId: string) {
  let res = await query<{ id: string; promo_code: string | null }>(
    'SELECT id, promo_code FROM carts WHERE customer_id = $1',
    [customerId]
  );
  if (res.rowCount === 0) {
    res = await query<{ id: string; promo_code: string | null }>(
      'INSERT INTO carts (customer_id) VALUES ($1) RETURNING id, promo_code',
      [customerId]
    );
  }
  return res.rows[0];
}

async function buildCartResponse(customerId: string) {
  const cart = await getOrCreateCart(customerId);
  const itemsRes = await query<{
    cart_item_id: string;
    sku_id: string;
    quantity: number;
    sku_code: string;
    variant_name: string;
    price_cents: number;
    image_url: string | null;
    product_id: string;
    product_title: string;
    product_slug: string;
    seller_id: string;
    store_name: string;
    seller_commission_bps: number;
    category_slug: string;
    category_commission_bps: number;
    available: number;
  }>(
    `SELECT
       ci.id AS cart_item_id, ci.sku_id, ci.quantity,
       s.sku_code, s.variant_name, s.price_cents, s.image_url,
       p.id AS product_id, p.title AS product_title, p.slug AS product_slug,
       sel.id AS seller_id, sel.store_name, sel.commission_rate_bps AS seller_commission_bps,
       cat.slug AS category_slug, cat.commission_rate_bps AS category_commission_bps,
       COALESCE(SUM(GREATEST(0, sl.on_hand - sl.reserved)), 0)::int AS available
     FROM cart_items ci
     JOIN product_skus s ON s.id = ci.sku_id
     JOIN products p ON p.id = s.product_id
     JOIN sellers sel ON sel.id = p.seller_id
     JOIN categories cat ON cat.id = p.category_id
     LEFT JOIN stock_levels sl ON sl.sku_id = s.id
     WHERE ci.cart_id = $1
     GROUP BY ci.id, s.id, p.id, sel.id, cat.id
     ORDER BY ci.created_at ASC`,
    [cart.id]
  );

  let promoInput: EnginePromotionInput | null = null;
  if (cart.promo_code) {
    const pRes = await query<{
      code: string;
      rule_type: 'percentage' | 'fixed_cents' | 'category_percentage';
      value: number;
      min_order_cents: number;
      max_discount_cents: number | null;
      category_slug: string | null;
    }>(
      `SELECT pr.code, pr.rule_type, pr.value, pr.min_order_cents, pr.max_discount_cents, cat.slug AS category_slug
       FROM promotions pr
       LEFT JOIN categories cat ON cat.id = pr.category_id
       WHERE pr.code = $1 AND pr.is_active = TRUE`,
      [cart.promo_code]
    );
    promoInput = pRes.rows[0] ?? null;
  }

  let quote = null;
  if (itemsRes.rows.length > 0) {
    quote = await callEnginePricingQuote(
      itemsRes.rows.map((r) => ({
        sku_code: r.sku_code,
        product_id: r.product_id,
        seller_id: r.seller_id,
        category_slug: r.category_slug,
        unit_price_cents: r.price_cents,
        quantity: r.quantity,
        seller_commission_bps: r.seller_commission_bps,
        category_commission_bps: r.category_commission_bps,
      })),
      promoInput,
      0,
      800
    );
  }

  return {
    cartId: cart.id,
    promoCode: cart.promo_code,
    items: itemsRes.rows,
    quote: quote ?? {
      subtotal_cents: 0,
      discount_cents: 0,
      promo_applied: false,
      promo_reason: null,
      shipping_cents: 0,
      tax_cents: 0,
      total_cents: 0,
      total_commission_cents: 0,
      items: [],
      seller_breakdown: [],
    },
  };
}

cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const data = await buildCartResponse(req.user!.sub);
    res.json({ ok: true, requestId: req.requestId, data });
  })
);

cartRouter.post(
  '/items',
  asyncHandler(async (req, res) => {
    const body = cartItemSchema.parse(req.body);
    const cart = await getOrCreateCart(req.user!.sub);

    const skuRes = await query<{ product_id: string; available: number; is_active: boolean }>(
      `SELECT s.product_id, s.is_active, COALESCE(SUM(GREATEST(0, sl.on_hand - sl.reserved)), 0)::int AS available
       FROM product_skus s
       JOIN products p ON p.id = s.product_id
       JOIN sellers sel ON sel.id = p.seller_id
       LEFT JOIN stock_levels sl ON sl.sku_id = s.id
       WHERE s.id = $1 AND p.status = 'active' AND sel.onboarding_status = 'approved'
       GROUP BY s.id`,
      [body.skuId]
    );
    const sku = skuRes.rows[0];
    if (!sku || !sku.is_active) {
      throw new AppError(404, 'SKU_NOT_FOUND', 'Product SKU not found or unavailable');
    }

    const existing = await query<{ quantity: number }>(
      'SELECT quantity FROM cart_items WHERE cart_id = $1 AND sku_id = $2',
      [cart.id, body.skuId]
    );
    const desiredQty = (existing.rows[0]?.quantity ?? 0) + body.quantity;
    if (desiredQty > sku.available) {
      throw new AppError(
        409,
        'INSUFFICIENT_STOCK',
        `Only ${sku.available} units currently available for this SKU`
      );
    }

    await query(
      `INSERT INTO cart_items (cart_id, sku_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (cart_id, sku_id)
       DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity, updated_at = NOW()`,
      [cart.id, body.skuId, body.quantity]
    );

    query(
      `INSERT INTO browsing_events (customer_id, session_id, product_id, event_type, weight)
       VALUES ($1, 'web', $2, 'add_to_cart', 3.0)`,
      [req.user!.sub, sku.product_id]
    ).catch(() => {});

    const data = await buildCartResponse(req.user!.sub);
    res.status(201).json({ ok: true, requestId: req.requestId, data });
  })
);

cartRouter.patch(
  '/items/:skuId',
  asyncHandler(async (req, res) => {
    const qty = Number(req.body?.quantity);
    if (!Number.isInteger(qty) || qty < 0 || qty > 50) {
      throw new AppError(400, 'INVALID_QUANTITY', 'quantity must be an integer between 0 and 50');
    }
    const cart = await getOrCreateCart(req.user!.sub);

    if (qty === 0) {
      await query('DELETE FROM cart_items WHERE cart_id = $1 AND sku_id = $2', [
        cart.id,
        req.params.skuId,
      ]);
    } else {
      const stockRes = await query<{ available: number }>(
        `SELECT COALESCE(SUM(GREATEST(0, on_hand - reserved)), 0)::int AS available
         FROM stock_levels WHERE sku_id = $1`,
        [req.params.skuId]
      );
      const avail = stockRes.rows[0]?.available ?? 0;
      if (qty > avail) {
        throw new AppError(409, 'INSUFFICIENT_STOCK', `Only ${avail} units available`);
      }
      await query(
        `UPDATE cart_items SET quantity = $1, updated_at = NOW()
         WHERE cart_id = $2 AND sku_id = $3`,
        [qty, cart.id, req.params.skuId]
      );
    }

    const data = await buildCartResponse(req.user!.sub);
    res.json({ ok: true, requestId: req.requestId, data });
  })
);

cartRouter.delete(
  '/items/:skuId',
  asyncHandler(async (req, res) => {
    const cart = await getOrCreateCart(req.user!.sub);
    await query('DELETE FROM cart_items WHERE cart_id = $1 AND sku_id = $2', [
      cart.id,
      req.params.skuId,
    ]);
    const data = await buildCartResponse(req.user!.sub);
    res.json({ ok: true, requestId: req.requestId, data });
  })
);

cartRouter.post(
  '/promo',
  asyncHandler(async (req, res) => {
    const code = typeof req.body?.promoCode === 'string' ? req.body.promoCode.trim().toUpperCase() : null;
    const cart = await getOrCreateCart(req.user!.sub);

    if (code) {
      const promo = await query(
        `SELECT id, is_active, max_redemptions, redemption_count FROM promotions WHERE code = $1`,
        [code]
      );
      const p = promo.rows[0];
      if (!p || !p.is_active) {
        throw new AppError(400, 'INVALID_PROMO_CODE', `Promotion '${code}' is invalid or inactive`);
      }
      if (p.max_redemptions !== null && p.redemption_count >= p.max_redemptions) {
        throw new AppError(409, 'PROMO_LIMIT_REACHED', `Promotion '${code}' has been fully claimed`);
      }
    }

    await query('UPDATE carts SET promo_code = $1, updated_at = NOW() WHERE id = $2', [
      code || null,
      cart.id,
    ]);
    const data = await buildCartResponse(req.user!.sub);
    res.json({ ok: true, requestId: req.requestId, data });
  })
);
