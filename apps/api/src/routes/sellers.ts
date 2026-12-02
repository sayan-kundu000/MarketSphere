import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import {
  ALLOWED_RETURN_TRANSITIONS,
  canTransition,
  createProductSchema,
  type ReturnStatus,
} from '@marketsphere/shared';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { attachSellerContext, authenticate } from '../middleware/auth.js';
import { callEngineNormalizeFeed } from '../services/engineClient.js';
import { adjustStockIdempotent } from '../services/inventoryService.js';

export const sellersRouter = Router();

sellersRouter.use(authenticate, attachSellerContext);

async function resolveSellerId(req: Express.Request & { user?: { sellerId?: string | null; role: string }; query: Record<string, unknown> }) {
  if (req.user?.sellerId) return req.user.sellerId;
  const qSeller = typeof req.query.sellerId === 'string' ? req.query.sellerId : null;
  if (qSeller) return qSeller;
  const first = await query<{ id: string }>('SELECT id FROM sellers ORDER BY created_at ASC LIMIT 1');
  if (!first.rows[0]) throw new AppError(404, 'SELLER_NOT_FOUND', 'No sellers registered');
  return first.rows[0].id;
}

sellersRouter.get(
  '/profile',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const sRes = await query('SELECT * FROM sellers WHERE id = $1', [sellerId]);
    if (!sRes.rows[0]) throw new AppError(404, 'SELLER_NOT_FOUND', 'Seller not found');
    res.json({ ok: true, requestId: req.requestId, data: sRes.rows[0] });
  })
);

sellersRouter.patch(
  '/profile',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const storeName = typeof req.body?.storeName === 'string' ? req.body.storeName.trim() : undefined;
    const businessEmail = typeof req.body?.businessEmail === 'string' ? req.body.businessEmail.trim() : undefined;
    const taxId = typeof req.body?.taxId === 'string' ? req.body.taxId.trim() : undefined;

    const updated = await query(
      `UPDATE sellers
       SET store_name = COALESCE($2, store_name),
           business_email = COALESCE($3, business_email),
           tax_id = COALESCE($4, tax_id),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [sellerId, storeName ?? null, businessEmail ?? null, taxId ?? null]
    );
    res.json({ ok: true, requestId: req.requestId, data: updated.rows[0] });
  })
);

sellersRouter.get(
  '/products',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const rows = await query(
      `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
              COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                  'id', s.id,
                  'skuCode', s.sku_code,
                  'variantName', s.variant_name,
                  'priceCents', s.price_cents,
                  'isActive', s.is_active,
                  'onHand', COALESCE((SELECT SUM(on_hand)::int FROM stock_levels sl WHERE sl.sku_id = s.id), 0),
                  'reserved', COALESCE((SELECT SUM(reserved)::int FROM stock_levels sl WHERE sl.sku_id = s.id), 0)
                ) ORDER BY s.price_cents ASC)
                FROM product_skus s WHERE s.product_id = p.id),
                '[]'::jsonb
              ) AS skus
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE p.seller_id = $1
       ORDER BY p.created_at DESC`,
      [sellerId]
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

sellersRouter.post(
  '/products',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const body = createProductSchema.parse(req.body);

    const sellerCheck = await query<{ onboarding_status: string }>(
      'SELECT onboarding_status FROM sellers WHERE id = $1',
      [sellerId]
    );
    if (sellerCheck.rows[0]?.onboarding_status !== 'approved' && req.user!.role !== 'admin') {
      throw new AppError(403, 'SELLER_NOT_APPROVED', 'Seller onboarding must be approved before publishing products');
    }

    const defaultWh = await query<{ id: string }>('SELECT id FROM warehouses ORDER BY code ASC LIMIT 1');
    const fallbackWhId = defaultWh.rows[0]?.id;
    if (!fallbackWhId) throw new AppError(500, 'WAREHOUSE_MISSING', 'No warehouse configured');

    const created = await withTransaction(async (client) => {
      const productId = uuidv4();
      const baseSlug =
        body.slug ??
        `${body.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '')}-${productId.slice(0, 6)}`;

      const pRes = await client.query(
        `INSERT INTO products (id, seller_id, category_id, title, slug, description, brand, status, attributes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         RETURNING *`,
        [
          productId,
          sellerId,
          body.categoryId,
          body.title,
          baseSlug,
          body.description,
          body.brand,
          body.status,
          JSON.stringify(body.attributes),
        ]
      );

      const createdSkus = [];
      for (const s of body.skus) {
        const skuId = uuidv4();
        const whId = s.warehouseId ?? fallbackWhId;
        const skuRes = await client.query(
          `INSERT INTO product_skus
             (id, product_id, seller_id, sku_code, variant_name, variant_attributes, price_cents, compare_at_cents, weight_grams, image_url)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
           RETURNING *`,
          [
            skuId,
            productId,
            sellerId,
            s.skuCode,
            s.variantName,
            JSON.stringify(s.variantAttributes),
            s.priceCents,
            s.compareAtCents ?? null,
            s.weightGrams,
            s.imageUrl ?? '/images/default-product.svg',
          ]
        );
        await client.query(
          `INSERT INTO stock_levels (sku_id, warehouse_id, on_hand, reserved)
           VALUES ($1, $2, $3, 0)`,
          [skuId, whId, s.initialStock]
        );
        if (s.initialStock > 0) {
          await client.query(
            `INSERT INTO stock_ledger (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
             VALUES ($1, $2, $3, 0, 'restock', 'product_create', $4, $5, $6, 'Initial SKU inventory')`,
            [skuId, whId, s.initialStock, productId, `init-${skuId}`, req.user!.sub]
          );
        }
        createdSkus.push(skuRes.rows[0]);
      }

      return { ...pRes.rows[0], skus: createdSkus };
    });

    res.status(201).json({ ok: true, requestId: req.requestId, data: created });
  })
);

sellersRouter.patch(
  '/products/:id',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const check = await query<{ seller_id: string }>('SELECT seller_id FROM products WHERE id = $1', [
      req.params.id,
    ]);
    if (!check.rows[0]) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    }
    if (check.rows[0].seller_id !== sellerId && req.user!.role !== 'admin') {
      throw new AppError(403, 'SELLER_OWNERSHIP_VIOLATION', 'You cannot modify another seller product');
    }

    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : null;
    const status = typeof req.body?.status === 'string' ? req.body.status : null;
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : null;

    const updated = await query(
      `UPDATE products
       SET title = COALESCE($2, title),
           status = COALESCE($3, status),
           description = COALESCE($4, description),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [req.params.id, title, status, description]
    );
    res.json({ ok: true, requestId: req.requestId, data: updated.rows[0] });
  })
);

sellersRouter.post(
  '/inventory/adjust',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const { skuId, warehouseId, deltaOnHand, notes, idempotencyKey } = req.body ?? {};
    if (!skuId || !warehouseId || !Number.isInteger(deltaOnHand)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'skuId, warehouseId, and integer deltaOnHand required');
    }
    const skuRes = await query<{ seller_id: string }>('SELECT seller_id FROM product_skus WHERE id = $1', [
      skuId,
    ]);
    if (!skuRes.rows[0]) throw new AppError(404, 'SKU_NOT_FOUND', 'SKU not found');
    if (skuRes.rows[0].seller_id !== sellerId && req.user!.role !== 'admin') {
      throw new AppError(403, 'SELLER_OWNERSHIP_VIOLATION', 'Cannot adjust another seller inventory');
    }

    const result = await adjustStockIdempotent({
      skuId,
      warehouseId,
      deltaOnHand,
      movementType: deltaOnHand >= 0 ? 'restock' : 'adjustment',
      referenceType: 'seller_adjustment',
      referenceId: sellerId,
      idempotencyKey: idempotencyKey || `seller-adj-${uuidv4()}`,
      actorId: req.user!.sub,
      notes: notes || 'Seller stock update',
    });
    res.json({ ok: true, requestId: req.requestId, data: result });
  })
);

sellersRouter.post(
  '/feeds/import',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const format = req.body?.format === 'csv' ? 'csv' : 'json';
    const normalized = (await callEngineNormalizeFeed({
      seller_id: sellerId,
      format,
      rows: req.body?.rows,
      csv_text: req.body?.csvText,
    })) as {
      total_rows: number;
      accepted_count: number;
      rejected_count: number;
      deterministic_digest: string;
      items: Array<{
        sku_code: string;
        title: string;
        slug: string;
        brand: string;
        category_slug: string;
        variant_name: string;
        price_cents: number;
        stock: number;
        attributes: Record<string, string>;
      }>;
      errors: Array<{ row_number: number; raw_sku?: string; error: string }>;
    };

    const whRes = await query<{ id: string }>('SELECT id FROM warehouses ORDER BY code ASC LIMIT 1');
    const whId = whRes.rows[0]?.id;
    const catRows = await query<{ id: string; slug: string }>('SELECT id, slug FROM categories');
    const catBySlug = new Map(catRows.rows.map((c) => [c.slug, c.id]));
    const fallbackCatId = catRows.rows[0]?.id;

    let upsertedSkus = 0;
    await withTransaction(async (client) => {
      for (const item of normalized.items) {
        const catId = catBySlug.get(item.category_slug) ?? fallbackCatId;
        if (!catId || !whId) continue;

        const existingSku = await client.query<{ id: string; seller_id: string }>(
          'SELECT id, seller_id FROM product_skus WHERE sku_code = $1',
          [item.sku_code]
        );
        if (existingSku.rows[0]) {
          if (existingSku.rows[0].seller_id !== sellerId) continue;
          await client.query(
            `UPDATE product_skus SET price_cents = $2, variant_name = $3, updated_at = NOW() WHERE id = $1`,
            [existingSku.rows[0].id, item.price_cents, item.variant_name]
          );
          await client.query(
            `INSERT INTO stock_levels (sku_id, warehouse_id, on_hand, reserved)
             VALUES ($1, $2, $3, 0)
             ON CONFLICT (sku_id, warehouse_id)
             DO UPDATE SET on_hand = GREATEST(stock_levels.reserved, EXCLUDED.on_hand), updated_at = NOW()`,
            [existingSku.rows[0].id, whId, item.stock]
          );
          upsertedSkus += 1;
        } else {
          const prodId = uuidv4();
          const skuId = uuidv4();
          await client.query(
            `INSERT INTO products (id, seller_id, category_id, title, slug, description, brand, status, attributes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8::jsonb)
             ON CONFLICT (slug) DO NOTHING`,
            [
              prodId,
              sellerId,
              catId,
              item.title,
              `${item.slug}-${sellerId.slice(0, 4)}`,
              `${item.brand} ${item.title} imported via normalized catalog feed.`,
              item.brand,
              JSON.stringify(item.attributes),
            ]
          );
          await client.query(
            `INSERT INTO product_skus (id, product_id, seller_id, sku_code, variant_name, price_cents, image_url)
             VALUES ($1, $2, $3, $4, $5, $6, '/images/default-product.svg')`,
            [skuId, prodId, sellerId, item.sku_code, item.variant_name, item.price_cents]
          );
          await client.query(
            `INSERT INTO stock_levels (sku_id, warehouse_id, on_hand, reserved) VALUES ($1, $2, $3, 0)`,
            [skuId, whId, item.stock]
          );
          upsertedSkus += 1;
        }
      }
    });

    res.status(200).json({
      ok: true,
      requestId: req.requestId,
      data: { ...normalized, upsertedSkus },
    });
  })
);

sellersRouter.get(
  '/orders',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const rows = await query(
      `SELECT ss.*, o.order_number, o.created_at AS order_created_at,
              u.full_name AS customer_name,
              COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                  'id', oi.id,
                  'productTitle', oi.product_title,
                  'variantName', oi.variant_name,
                  'skuCode', oi.sku_code,
                  'quantity', oi.quantity,
                  'unitPriceCents', oi.unit_price_cents,
                  'fulfilledQuantity', oi.fulfilled_quantity
                )) FROM order_items oi WHERE oi.suborder_id = ss.id),
                '[]'::jsonb
              ) AS items
       FROM seller_suborders ss
       JOIN orders o ON o.id = ss.order_id
       JOIN users u ON u.id = o.customer_id
       WHERE ss.seller_id = $1
       ORDER BY ss.created_at DESC`,
      [sellerId]
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

sellersRouter.get(
  '/returns',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const rows = await query(
      `SELECT r.*, o.order_number, oi.product_title, oi.sku_code, u.full_name AS customer_name
       FROM returns r
       JOIN orders o ON o.id = r.order_id
       JOIN order_items oi ON oi.id = r.order_item_id
       JOIN users u ON u.id = r.customer_id
       WHERE r.seller_id = $1
       ORDER BY r.created_at DESC`,
      [sellerId]
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

sellersRouter.patch(
  '/returns/:id/review',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const decision = req.body?.decision === 'approved' ? 'approved' : 'rejected';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';

    const retRes = await query<{ id: string; seller_id: string; status: ReturnStatus }>(
      'SELECT id, seller_id, status FROM returns WHERE id = $1',
      [req.params.id]
    );
    const ret = retRes.rows[0];
    if (!ret) throw new AppError(404, 'RETURN_NOT_FOUND', 'Return request not found');
    if (ret.seller_id !== sellerId && req.user!.role !== 'admin') {
      throw new AppError(403, 'SELLER_OWNERSHIP_VIOLATION', 'Cannot review return for another seller');
    }
    if (!canTransition(ALLOWED_RETURN_TRANSITIONS, ret.status, decision)) {
      throw new AppError(409, 'INVALID_STATE_TRANSITION', `Return in '${ret.status}' cannot transition to '${decision}'`);
    }

    const upd = await query(
      `UPDATE returns SET status = $2, reviewed_by = $3, resolution_notes = $4, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [ret.id, decision, req.user!.sub, notes || `Seller ${decision} return`]
    );
    res.json({ ok: true, requestId: req.requestId, data: upd.rows[0] });
  })
);

sellersRouter.get(
  '/settlements',
  asyncHandler(async (req, res) => {
    const sellerId = await resolveSellerId(req as never);
    const rows = await query(
      `SELECT * FROM seller_settlements WHERE seller_id = $1 ORDER BY created_at DESC`,
      [sellerId]
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);
