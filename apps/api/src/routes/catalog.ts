import { Router } from 'express';
import { reviewSchema } from '@marketsphere/shared';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate, authenticateOptional, requireRoles } from '../middleware/auth.js';
import { callEngineRecommendations } from '../services/engineClient.js';

export const catalogRouter = Router();

catalogRouter.get(
  '/categories',
  asyncHandler(async (req, res) => {
    const cats = await query(
      `SELECT id, name, slug, commission_rate_bps, description
       FROM categories ORDER BY name ASC`
    );
    res.json({ ok: true, requestId: req.requestId, data: cats.rows });
  })
);

catalogRouter.get(
  '/products',
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const sellerSlug = typeof req.query.seller === 'string' ? req.query.seller.trim() : '';
    const minPrice = req.query.minPrice ? Number(req.query.minPrice) : null;
    const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : null;
    const inStock = req.query.inStock === 'true';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 12) || 12));
    const offset = (page - 1) * limit;

    const conditions: string[] = [`p.status = 'active'`, `sel.onboarding_status = 'approved'`];
    const params: unknown[] = [];

    if (q) {
      params.push(q);
      const pIdx = params.length;
      conditions.push(
        `(to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(p.description,'') || ' ' || coalesce(p.brand,'')) @@ websearch_to_tsquery('english', $${pIdx}) OR p.title ILIKE '%' || $${pIdx} || '%' OR p.brand ILIKE '%' || $${pIdx} || '%')`
      );
    }
    if (category) {
      params.push(category);
      conditions.push(`c.slug = $${params.length}`);
    }
    if (sellerSlug) {
      params.push(sellerSlug);
      conditions.push(`sel.slug = $${params.length}`);
    }
    if (minPrice !== null && Number.isFinite(minPrice)) {
      params.push(minPrice);
      conditions.push(`sku_stats.min_price_cents >= $${params.length}`);
    }
    if (maxPrice !== null && Number.isFinite(maxPrice)) {
      params.push(maxPrice);
      conditions.push(`sku_stats.min_price_cents <= $${params.length}`);
    }
    if (inStock) {
      conditions.push(`sku_stats.total_available > 0`);
    }

    const whereSql = conditions.join(' AND ');
    const orderSql =
      sort === 'price_asc'
        ? 'sku_stats.min_price_cents ASC'
        : sort === 'price_desc'
          ? 'sku_stats.min_price_cents DESC'
          : sort === 'rating'
            ? 'p.avg_rating DESC, p.review_count DESC'
            : 'p.created_at DESC';

    const baseFrom = `
      FROM products p
      JOIN sellers sel ON sel.id = p.seller_id
      JOIN categories c ON c.id = p.category_id
      JOIN LATERAL (
        SELECT
          MIN(s.price_cents) AS min_price_cents,
          MAX(s.price_cents) AS max_price_cents,
          COALESCE(SUM(GREATEST(0, sl.on_hand - sl.reserved)), 0)::int AS total_available,
          jsonb_agg(
            jsonb_build_object(
              'id', s.id,
              'skuCode', s.sku_code,
              'variantName', s.variant_name,
              'priceCents', s.price_cents,
              'compareAtCents', s.compare_at_cents,
              'imageUrl', s.image_url
            ) ORDER BY s.price_cents ASC
          ) FILTER (WHERE s.is_active) AS skus_json
        FROM product_skus s
        LEFT JOIN (
          SELECT sku_id, SUM(on_hand)::int AS on_hand, SUM(reserved)::int AS reserved
          FROM stock_levels
          GROUP BY sku_id
        ) sl ON sl.sku_id = s.id
        WHERE s.product_id = p.id AND s.is_active = TRUE
      ) sku_stats ON TRUE
      WHERE ${whereSql}
    `;

    const countRes = await query<{ total: string }>(`SELECT COUNT(*)::text AS total ${baseFrom}`, params);
    const total = Number(countRes.rows[0]?.total ?? 0);

    params.push(limit, offset);
    const rowsRes = await query(
      `SELECT
         p.id, p.title, p.slug, p.description, p.brand, p.avg_rating, p.review_count, p.attributes, p.created_at,
         c.id AS category_id, c.name AS category_name, c.slug AS category_slug,
         sel.id AS seller_id, sel.store_name, sel.slug AS seller_slug,
         sku_stats.min_price_cents, sku_stats.max_price_cents, sku_stats.total_available,
         sku_stats.skus_json AS skus
       ${baseFrom}
       ORDER BY ${orderSql}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({
      ok: true,
      requestId: req.requestId,
      data: rowsRes.rows,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  })
);

catalogRouter.get(
  '/products/:slug',
  authenticateOptional,
  asyncHandler(async (req, res) => {
    const { slug } = req.params;
    const pRes = await query<{
      id: string;
      title: string;
      slug: string;
      description: string;
      brand: string;
      avg_rating: string;
      review_count: number;
      attributes: Record<string, unknown>;
      category_id: string;
      category_name: string;
      category_slug: string;
      seller_id: string;
      store_name: string;
      seller_slug: string;
    }>(
      `SELECT
         p.id, p.title, p.slug, p.description, p.brand, p.avg_rating, p.review_count, p.attributes,
         c.id AS category_id, c.name AS category_name, c.slug AS category_slug,
         sel.id AS seller_id, sel.store_name, sel.slug AS seller_slug
       FROM products p
       JOIN sellers sel ON sel.id = p.seller_id
       JOIN categories c ON c.id = p.category_id
       WHERE p.slug = $1 AND p.status = 'active'`,
      [slug]
    );
    const product = pRes.rows[0];
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', `Product '${slug}' not found`);
    }

    const skusRes = await query(
      `SELECT
         s.id, s.sku_code, s.variant_name, s.variant_attributes, s.price_cents, s.compare_at_cents,
         s.currency, s.weight_grams, s.image_url,
         COALESCE(SUM(sl.on_hand), 0)::int AS on_hand,
         COALESCE(SUM(sl.reserved), 0)::int AS reserved,
         COALESCE(SUM(GREATEST(0, sl.on_hand - sl.reserved)), 0)::int AS available
       FROM product_skus s
       LEFT JOIN stock_levels sl ON sl.sku_id = s.id
       WHERE s.product_id = $1 AND s.is_active = TRUE
       GROUP BY s.id
       ORDER BY s.price_cents ASC`,
      [product.id]
    );

    const reviewsRes = await query(
      `SELECT r.id, r.rating, r.title, r.body, r.seller_reply, r.is_verified_purchase, r.created_at,
              u.full_name AS customer_name
       FROM reviews r
       JOIN users u ON u.id = r.customer_id
       WHERE r.product_id = $1
       ORDER BY r.created_at DESC
       LIMIT 25`,
      [product.id]
    );

    if (req.user?.sub) {
      query(
        `INSERT INTO browsing_events (customer_id, session_id, product_id, event_type, weight)
         VALUES ($1, 'web', $2, 'view', 1.0)`,
        [req.user.sub, product.id]
      ).catch(() => {});
    }

    res.json({
      ok: true,
      requestId: req.requestId,
      data: {
        ...product,
        avg_rating: Number(product.avg_rating),
        skus: skusRes.rows,
        reviews: reviewsRes.rows,
      },
    });
  })
);

catalogRouter.post(
  '/products/:id/reviews',
  authenticate,
  requireRoles('customer', 'admin'),
  asyncHandler(async (req, res) => {
    const body = reviewSchema.parse(req.body);
    const productId = req.params.id;

    const created = await withTransaction(async (client) => {
      const oiRes = await client.query<{
        id: string;
        order_status: string;
        customer_id: string;
        sku_product_id: string;
      }>(
        `SELECT oi.id, o.status AS order_status, o.customer_id, s.product_id AS sku_product_id
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN product_skus s ON s.id = oi.sku_id
         WHERE oi.id = $1`,
        [body.orderItemId]
      );
      const oi = oiRes.rows[0];
      if (!oi || oi.sku_product_id !== productId) {
        throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'Matching purchased order item not found');
      }
      if (oi.customer_id !== req.user!.sub && req.user!.role !== 'admin') {
        throw new AppError(403, 'FORBIDDEN', 'You can only review items you purchased');
      }
      if (oi.order_status !== 'delivered') {
        throw new AppError(400, 'ORDER_NOT_DELIVERED', 'Reviews can only be submitted after delivery');
      }

      const existing = await client.query('SELECT id FROM reviews WHERE order_item_id = $1', [
        body.orderItemId,
      ]);
      if (existing.rowCount) {
        throw new AppError(409, 'REVIEW_ALREADY_EXISTS', 'You have already reviewed this purchase');
      }

      const rev = await client.query(
        `INSERT INTO reviews (product_id, order_item_id, customer_id, rating, title, body, is_verified_purchase)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE)
         RETURNING id, rating, title, body, created_at`,
        [productId, body.orderItemId, req.user!.sub, body.rating, body.title, body.body]
      );

      await client.query(
        `UPDATE products
         SET avg_rating = COALESCE((SELECT ROUND(AVG(rating)::numeric, 2) FROM reviews WHERE product_id = $1), 0),
             review_count = (SELECT COUNT(*)::int FROM reviews WHERE product_id = $1),
             updated_at = NOW()
         WHERE id = $1`,
        [productId]
      );
      return rev.rows[0];
    });

    res.status(201).json({ ok: true, requestId: req.requestId, data: created });
  })
);

catalogRouter.get(
  '/recommendations',
  authenticateOptional,
  asyncHandler(async (req, res) => {
    const limit = Math.min(12, Math.max(1, Number(req.query.limit ?? 4) || 4));
    const excludeId = typeof req.query.excludeProductId === 'string' ? req.query.excludeProductId : null;

    const prodRes = await query<{
      id: string;
      title: string;
      slug: string;
      category_slug: string;
      brand: string;
      avg_rating: string;
      review_count: number;
      attributes: { tags?: string[] };
      min_price_cents: number;
      total_available: number;
    }>(
      `SELECT p.id, p.title, p.slug, c.slug AS category_slug, p.brand, p.avg_rating, p.review_count, p.attributes,
              COALESCE(MIN(s.price_cents), 0)::int AS min_price_cents,
              COALESCE(SUM(GREATEST(0, sl.on_hand - sl.reserved)), 0)::int AS total_available
       FROM products p
       JOIN categories c ON c.id = p.category_id
       JOIN sellers sel ON sel.id = p.seller_id
       LEFT JOIN product_skus s ON s.product_id = p.id AND s.is_active = TRUE
       LEFT JOIN stock_levels sl ON sl.sku_id = s.id
       WHERE p.status = 'active' AND sel.onboarding_status = 'approved'
       GROUP BY p.id, c.slug`
    );

    const eventsRes = await query<{
      customer_id: string | null;
      product_id: string;
      event_type: 'view' | 'add_to_cart' | 'purchase';
      weight: string;
    }>(
      `SELECT customer_id, product_id, event_type, weight::text
       FROM browsing_events
       WHERE customer_id IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 300`
    );

    const catalogPayload = prodRes.rows.map((p) => ({
      product_id: p.id,
      title: p.title,
      slug: p.slug,
      category_slug: p.category_slug,
      brand: p.brand,
      price_cents: p.min_price_cents,
      avg_rating: Number(p.avg_rating),
      review_count: p.review_count,
      in_stock: p.total_available > 0,
      tags: Array.isArray(p.attributes?.tags) ? p.attributes.tags : [],
    }));

    const eventsPayload = eventsRes.rows.map((e) => ({
      customer_id: e.customer_id!,
      product_id: e.product_id,
      event_type: e.event_type,
      weight: Number(e.weight),
    }));

    const recs = await callEngineRecommendations({
      customer_id: req.user?.sub ?? null,
      limit,
      catalog: catalogPayload,
      events: eventsPayload,
      exclude_product_ids: excludeId ? [excludeId] : [],
    });

    res.json({ ok: true, requestId: req.requestId, data: recs });
  })
);
