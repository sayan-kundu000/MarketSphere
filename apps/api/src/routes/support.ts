import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { metricsState } from '../middleware/requestContext.js';
import { queueSandboxEmail } from '../services/webhookService.js';

export const supportRouter = Router();

supportRouter.use(authenticate, requireRoles('support_agent', 'admin'));

supportRouter.get(
  '/returns',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT r.*, o.order_number, oi.product_title, oi.sku_code, oi.warehouse_id, oi.sku_id,
              u.full_name AS customer_name, u.email AS customer_email,
              sel.store_name,
              (SELECT row_to_json(rf) FROM refunds rf WHERE rf.return_id = r.id LIMIT 1) AS refund
       FROM returns r
       JOIN orders o ON o.id = r.order_id
       JOIN order_items oi ON oi.id = r.order_item_id
       JOIN users u ON u.id = r.customer_id
       JOIN sellers sel ON sel.id = r.seller_id
       ORDER BY r.created_at DESC`
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

/**
 * Idempotent refund processor:
 * Enforces row-level lock + UNIQUE (return_id) + idempotency_key so duplicate requests
 * or concurrent support clicks NEVER refund twice.
 */
supportRouter.post(
  '/returns/:id/refund',
  asyncHandler(async (req, res) => {
    const returnId = req.params.id;
    const restockDecision =
      req.body?.restockDecision === 'damaged_writeoff' ? 'damaged_writeoff' : 'restock';
    const headerKey = (req.headers['idempotency-key'] as string | undefined)?.trim();
    const idempotencyKey = headerKey || `refund-return-${returnId}`;

    const result = await withTransaction(async (client) => {
      const retRes = await client.query<{
        id: string;
        return_number: string;
        order_id: string;
        order_item_id: string;
        customer_id: string;
        quantity: number;
        status: string;
        refund_amount_cents: number;
      }>(
        'SELECT * FROM returns WHERE id = $1 FOR UPDATE',
        [returnId]
      );
      const ret = retRes.rows[0];
      if (!ret) throw new AppError(404, 'RETURN_NOT_FOUND', 'Return request not found');
      if (ret.status === 'rejected') {
        throw new AppError(409, 'RETURN_REJECTED', 'Cannot refund a rejected return request');
      }

      const existingRefund = await client.query(
        'SELECT * FROM refunds WHERE return_id = $1 OR idempotency_key = $2',
        [returnId, idempotencyKey]
      );
      if (existingRefund.rowCount && existingRefund.rows[0]) {
        metricsState.refundDuplicatesBlockedTotal += 1;
        return { deduplicated: true, refund: existingRefund.rows[0], returnRecord: ret };
      }

      const piRes = await client.query<{
        id: string;
        amount_cents: number;
        status: string;
        order_number: string;
        customer_email: string;
      }>(
        `SELECT pi.id, pi.amount_cents, pi.status, o.order_number, u.email AS customer_email
         FROM payment_intents pi
         JOIN orders o ON o.id = pi.order_id
         JOIN users u ON u.id = o.customer_id
         WHERE pi.order_id = $1
         FOR UPDATE OF pi`,
        [ret.order_id]
      );
      const pi = piRes.rows[0];
      if (!pi || !['succeeded', 'partially_refunded'].includes(pi.status)) {
        throw new AppError(409, 'PAYMENT_NOT_REFUNDABLE', 'Order payment is not in a refundable state');
      }

      // Check cumulative refund cap
      const totalRefundedRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount_cents), 0)::text AS total
         FROM refunds WHERE payment_intent_id = $1 AND status = 'succeeded'`,
        [pi.id]
      );
      const alreadyRefunded = Number(totalRefundedRes.rows[0]?.total ?? 0);
      if (alreadyRefunded + ret.refund_amount_cents > pi.amount_cents) {
        throw new AppError(409, 'REFUND_EXCEEDS_PAYMENT', 'Cumulative refunds cannot exceed original payment amount');
      }

      const providerRefundId = `re_sandbox_${uuidv4().replace(/-/g, '').slice(0, 14)}`;
      const refundIns = await client.query(
        `INSERT INTO refunds
           (return_id, order_id, payment_intent_id, provider_refund_id, amount_cents, status, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, 'succeeded', $6, $7)
         RETURNING *`,
        [
          ret.id,
          ret.order_id,
          pi.id,
          providerRefundId,
          ret.refund_amount_cents,
          idempotencyKey,
          req.user!.sub,
        ]
      );

      const nextPiStatus =
        alreadyRefunded + ret.refund_amount_cents >= pi.amount_cents
          ? 'refunded'
          : 'partially_refunded';
      await client.query(`UPDATE payment_intents SET status = $2, updated_at = NOW() WHERE id = $1`, [
        pi.id,
        nextPiStatus,
      ]);

      await client.query(
        `UPDATE returns
         SET status = 'refunded', restock_decision = $2, reviewed_by = $3, updated_at = NOW()
         WHERE id = $1`,
        [ret.id, restockDecision, req.user!.sub]
      );

      if (nextPiStatus === 'refunded') {
        await client.query(`UPDATE orders SET status = 'refunded', updated_at = NOW() WHERE id = $1`, [
          ret.order_id,
        ]);
      }

      // Update inventory if item is restocked
      const oiRes = await client.query<{ sku_id: string; warehouse_id: string }>(
        'SELECT sku_id, warehouse_id FROM order_items WHERE id = $1',
        [ret.order_item_id]
      );
      const oi = oiRes.rows[0];
      if (oi) {
        if (restockDecision === 'restock') {
          await client.query(
            `UPDATE stock_levels SET on_hand = on_hand + $1, updated_at = NOW()
             WHERE sku_id = $2 AND warehouse_id = $3`,
            [ret.quantity, oi.sku_id, oi.warehouse_id]
          );
          await client.query(
            `INSERT INTO stock_ledger
               (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
             VALUES ($1, $2, $3, 0, 'return_restock', 'return', $4, $5, $6, 'Customer return restocked')
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [oi.sku_id, oi.warehouse_id, ret.quantity, ret.id, `ret-restock-${ret.id}`, req.user!.sub]
          );
        } else {
          await client.query(
            `INSERT INTO stock_ledger
               (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
             VALUES ($1, $2, 0, 0, 'damaged_writeoff', 'return', $3, $4, $5, 'Returned item written off as damaged')
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [oi.sku_id, oi.warehouse_id, ret.id, `ret-damaged-${ret.id}`, req.user!.sub]
          );
        }
      }

      await client.query(
        `INSERT INTO order_events (order_id, event_type, to_status, actor_id, notes)
         VALUES ($1, 'refund_issued', 'refunded', $2, $3)`,
        [
          ret.order_id,
          req.user!.sub,
          `Refund ${providerRefundId} (${ret.refund_amount_cents} cents) issued; disposition: ${restockDecision}`,
        ]
      );

      return {
        deduplicated: false,
        refund: refundIns.rows[0],
        customerEmail: pi.customer_email,
        orderNumber: pi.order_number,
        returnNumber: ret.return_number,
      };
    });

    if (!result.deduplicated && 'customerEmail' in result && result.customerEmail) {
      queueSandboxEmail(
        result.customerEmail,
        `Refund processed for ${result.orderNumber} (${result.returnNumber})`,
        'refund_issued',
        { orderNumber: result.orderNumber, amountCents: result.refund.amount_cents }
      ).catch(() => {});
    }

    res.json({ ok: true, requestId: req.requestId, data: result });
  })
);

supportRouter.get(
  '/webhooks',
  asyncHandler(async (req, res) => {
    const rows = await query('SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 100');
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

supportRouter.get(
  '/emails',
  asyncHandler(async (req, res) => {
    const rows = await query('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT 100');
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);
