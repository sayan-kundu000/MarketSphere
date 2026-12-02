import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { enqueueWebhookRetry } from '../lib/redis.js';

export const adminRouter = Router();

adminRouter.use(authenticate, requireRoles('admin'));

adminRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const [ordersAgg, sellersAgg, stockAgg, failedJobsAgg, returnsAgg] = await Promise.all([
      query(
        `SELECT
           COUNT(*)::int AS total_orders,
           COUNT(*) FILTER (WHERE status NOT IN ('cancelled', 'refunded'))::int AS active_orders,
           COALESCE(SUM(total_cents) FILTER (WHERE status NOT IN ('cancelled')), 0)::bigint AS gmv_cents
         FROM orders`
      ),
      query(
        `SELECT
           COUNT(*) FILTER (WHERE onboarding_status = 'approved')::int AS approved_sellers,
           COUNT(*) FILTER (WHERE onboarding_status = 'pending')::int AS pending_sellers
         FROM sellers`
      ),
      query(
        `SELECT
           COALESCE(SUM(on_hand), 0)::int AS total_on_hand,
           COALESCE(SUM(reserved), 0)::int AS total_reserved,
           COUNT(*) FILTER (WHERE (on_hand - reserved) <= 5)::int AS low_stock_skus
         FROM stock_levels`
      ),
      query(`SELECT COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_jobs_count FROM failed_jobs`),
      query(`SELECT COUNT(*) FILTER (WHERE status = 'requested')::int AS open_returns_count FROM returns`),
    ]);

    res.json({
      ok: true,
      requestId: req.requestId,
      data: {
        orders: ordersAgg.rows[0],
        sellers: sellersAgg.rows[0],
        inventory: stockAgg.rows[0],
        failedJobsCount: failedJobsAgg.rows[0]?.failed_jobs_count ?? 0,
        openReturnsCount: returnsAgg.rows[0]?.open_returns_count ?? 0,
      },
    });
  })
);

adminRouter.get(
  '/sellers',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT s.*, u.email AS account_email, u.full_name AS owner_name,
              (SELECT COUNT(*)::int FROM products p WHERE p.seller_id = s.id) AS product_count
       FROM sellers s
       JOIN users u ON u.id = s.user_id
       ORDER BY s.created_at DESC`
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

adminRouter.patch(
  '/sellers/:id/status',
  asyncHandler(async (req, res) => {
    const status = req.body?.status;
    if (!['pending', 'under_review', 'approved', 'suspended'].includes(status)) {
      throw new AppError(400, 'INVALID_SELLER_STATUS', 'Invalid seller onboarding status');
    }
    const commissionRateBps = req.body?.commissionRateBps;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : null;

    const updated = await query(
      `UPDATE sellers
       SET onboarding_status = $2,
           commission_rate_bps = COALESCE($3, commission_rate_bps),
           review_notes = COALESCE($4, review_notes),
           approved_by = CASE WHEN $2 = 'approved' THEN $5::uuid ELSE approved_by END,
           approved_at = CASE WHEN $2 = 'approved' THEN NOW() ELSE approved_at END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        req.params.id,
        status,
        Number.isInteger(commissionRateBps) ? commissionRateBps : null,
        notes,
        req.user!.sub,
      ]
    );
    if (!updated.rows[0]) throw new AppError(404, 'SELLER_NOT_FOUND', 'Seller not found');

    await query(
      `INSERT INTO audit_logs (actor_id, actor_role, action, entity_type, entity_id, metadata, request_id)
       VALUES ($1, 'admin', 'seller.status_updated', 'seller', $2, $3::jsonb, $4)`,
      [req.user!.sub, req.params.id, JSON.stringify({ status }), req.requestId]
    );

    res.json({ ok: true, requestId: req.requestId, data: updated.rows[0] });
  })
);

adminRouter.get(
  '/promotions',
  asyncHandler(async (req, res) => {
    const rows = await query('SELECT * FROM promotions ORDER BY created_at DESC');
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

adminRouter.post(
  '/promotions',
  asyncHandler(async (req, res) => {
    const { code, title, ruleType, value, minOrderCents, maxDiscountCents, maxRedemptions, perCustomerLimit } =
      req.body ?? {};
    if (!code || !title || !ruleType || !Number.isInteger(value)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'code, title, ruleType, and integer value are required');
    }
    const ins = await query(
      `INSERT INTO promotions
         (code, title, rule_type, value, min_order_cents, max_discount_cents, max_redemptions, per_customer_limit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        String(code).trim().toUpperCase(),
        String(title).trim(),
        ruleType,
        value,
        Number(minOrderCents ?? 0),
        maxDiscountCents ?? null,
        maxRedemptions ?? null,
        Number(perCustomerLimit ?? 1),
      ]
    );
    res.status(201).json({ ok: true, requestId: req.requestId, data: ins.rows[0] });
  })
);

adminRouter.get(
  '/settlements',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT st.*, sel.store_name
       FROM seller_settlements st
       JOIN sellers sel ON sel.id = st.seller_id
       ORDER BY st.created_at DESC`
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

adminRouter.post(
  '/settlements/generate',
  asyncHandler(async (req, res) => {
    const generated = await withTransaction(async (client) => {
      const eligible = await client.query<{
        seller_id: string;
        gross_cents: string;
        discount_cents: string;
        commission_cents: string;
        net_cents: string;
        suborder_ids: string[];
      }>(
        `SELECT
           ss.seller_id,
           SUM(ss.subtotal_cents)::text AS gross_cents,
           SUM(ss.discount_cents)::text AS discount_cents,
           SUM(ss.commission_cents)::text AS commission_cents,
           SUM(ss.net_seller_cents)::text AS net_cents,
           ARRAY_AGG(ss.id) AS suborder_ids
         FROM seller_suborders ss
         WHERE ss.settlement_id IS NULL
           AND ss.status IN ('delivered', 'shipped', 'confirmed')
         GROUP BY ss.seller_id`
      );

      const createdBatches = [];
      for (const row of eligible.rows) {
        const refundDed = await client.query<{ total: string }>(
          `SELECT COALESCE(SUM(rf.amount_cents), 0)::text AS total
           FROM refunds rf
           JOIN returns r ON r.id = rf.return_id
           WHERE r.seller_id = $1 AND rf.status = 'succeeded'
             AND rf.created_at >= NOW() - INTERVAL '30 days'`,
          [row.seller_id]
        );

        const gross = Number(row.gross_cents);
        const disc = Number(row.discount_cents);
        const comm = Number(row.commission_cents);
        const refDed = Number(refundDed.rows[0]?.total ?? 0);
        const net = Number(row.net_cents) - refDed;
        const settlementId = uuidv4();
        const num = `SET-${new Date().getFullYear()}-${settlementId.slice(0, 8).toUpperCase()}`;

        const st = await client.query(
          `INSERT INTO seller_settlements
             (id, settlement_number, seller_id, period_start, period_end, gross_cents, discount_cents, commission_cents, refund_deduction_cents, net_payout_cents, status)
           VALUES ($1, $2, $3, NOW() - INTERVAL '30 days', NOW(), $4, $5, $6, $7, $8, 'pending')
           RETURNING *`,
          [settlementId, num, row.seller_id, gross, disc, comm, refDed, net]
        );
        await client.query(
          `UPDATE seller_suborders SET settlement_id = $1, updated_at = NOW()
           WHERE id = ANY($2::uuid[])`,
          [settlementId, row.suborder_ids]
        );
        createdBatches.push(st.rows[0]);
      }
      return createdBatches;
    });

    res.status(201).json({ ok: true, requestId: req.requestId, data: generated });
  })
);

adminRouter.patch(
  '/settlements/:id/pay',
  asyncHandler(async (req, res) => {
    const ref = `PAYOUT-SANDBOX-${uuidv4().slice(0, 8).toUpperCase()}`;
    const upd = await query(
      `UPDATE seller_settlements
       SET status = 'paid', payout_reference = $2, updated_at = NOW()
       WHERE id = $1 AND status IN ('pending', 'approved')
       RETURNING *`,
      [req.params.id, ref]
    );
    if (!upd.rows[0]) {
      throw new AppError(404, 'SETTLEMENT_NOT_FOUND', 'Pending settlement not found');
    }
    res.json({ ok: true, requestId: req.requestId, data: upd.rows[0] });
  })
);

adminRouter.get(
  '/failed-jobs',
  asyncHandler(async (req, res) => {
    const rows = await query('SELECT * FROM failed_jobs ORDER BY created_at DESC LIMIT 100');
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

adminRouter.post(
  '/failed-jobs/:id/retry',
  asyncHandler(async (req, res) => {
    const jobRes = await query<{
      id: string;
      job_id: string;
      job_name: string;
      payload: Record<string, unknown>;
      status: string;
    }>('SELECT * FROM failed_jobs WHERE id = $1', [req.params.id]);
    const job = jobRes.rows[0];
    if (!job) throw new AppError(404, 'FAILED_JOB_NOT_FOUND', 'Failed job record not found');

    await enqueueWebhookRetry({
      webhookEventId: job.id,
      provider: 'recovery',
      eventId: job.job_id,
      eventType: job.job_name,
      data: job.payload,
    });

    const upd = await query(
      `UPDATE failed_jobs
       SET status = 'retried', attempts = attempts + 1, resolved_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [job.id]
    );
    res.json({ ok: true, requestId: req.requestId, data: upd.rows[0] });
  })
);

adminRouter.get(
  '/audit-logs',
  asyncHandler(async (req, res) => {
    const rows = await query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100');
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);
