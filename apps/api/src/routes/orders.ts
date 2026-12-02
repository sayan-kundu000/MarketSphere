import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import {
  ALLOWED_ORDER_TRANSITIONS,
  canTransition,
  createReturnSchema,
  type OrderStatus,
} from '@marketsphere/shared';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate } from '../middleware/auth.js';
import { releaseOrderReservationsTx } from '../services/inventoryService.js';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

ordersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const isPrivileged = req.user!.role === 'admin' || req.user!.role === 'support_agent';
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    const offset = (page - 1) * limit;

    const whereSql = isPrivileged ? 'TRUE' : 'o.customer_id = $1';
    const params = isPrivileged ? [limit, offset] : [req.user!.sub, limit, offset];
    const limitParam = isPrivileged ? '$1' : '$2';
    const offsetParam = isPrivileged ? '$2' : '$3';

    const ordersRes = await query(
      `SELECT o.id, o.order_number, o.customer_id, o.status, o.currency, o.subtotal_cents,
              o.discount_cents, o.shipping_cents, o.tax_cents, o.total_cents, o.promo_code,
              o.created_at, o.updated_at,
              u.full_name AS customer_name, u.email AS customer_email,
              COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                  'id', oi.id,
                  'productTitle', oi.product_title,
                  'variantName', oi.variant_name,
                  'skuCode', oi.sku_code,
                  'quantity', oi.quantity,
                  'unitPriceCents', oi.unit_price_cents,
                  'fulfilledQuantity', oi.fulfilled_quantity
                )) FROM order_items oi WHERE oi.order_id = o.id),
                '[]'::jsonb
              ) AS items
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       WHERE ${whereSql}
       ORDER BY o.created_at DESC
       LIMIT ${limitParam} OFFSET ${offsetParam}`,
      params
    );

    res.json({ ok: true, requestId: req.requestId, data: ordersRes.rows });
  })
);

ordersRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const ordRes = await query<{
      id: string;
      order_number: string;
      customer_id: string;
      status: OrderStatus;
      currency: string;
      subtotal_cents: number;
      discount_cents: number;
      shipping_cents: number;
      tax_cents: number;
      total_cents: number;
      promo_code: string | null;
      shipping_address: Record<string, unknown>;
      created_at: Date;
    }>('SELECT * FROM orders WHERE id = $1', [req.params.id]);

    const order = ordRes.rows[0];
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    const isPrivileged = req.user!.role === 'admin' || req.user!.role === 'support_agent';
    if (!isPrivileged && order.customer_id !== req.user!.sub) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this order');
    }

    const [suborders, items, payment, shipments, events, returns, reservations] = await Promise.all([
      query(
        `SELECT ss.*, sel.store_name FROM seller_suborders ss
         JOIN sellers sel ON sel.id = ss.seller_id
         WHERE ss.order_id = $1 ORDER BY ss.suborder_number ASC`,
        [order.id]
      ),
      query('SELECT * FROM order_items WHERE order_id = $1 ORDER BY created_at ASC', [order.id]),
      query('SELECT id, provider, provider_intent_id, amount_cents, status, client_secret_masked, failure_reason, created_at FROM payment_intents WHERE order_id = $1', [order.id]),
      query('SELECT * FROM shipments WHERE order_id = $1 ORDER BY created_at ASC', [order.id]),
      query('SELECT * FROM order_events WHERE order_id = $1 ORDER BY created_at ASC', [order.id]),
      query('SELECT * FROM returns WHERE order_id = $1 ORDER BY created_at DESC', [order.id]),
      query('SELECT id, sku_id, warehouse_id, quantity, status, expires_at FROM stock_reservations WHERE order_id = $1', [order.id]),
    ]);

    res.json({
      ok: true,
      requestId: req.requestId,
      data: {
        ...order,
        suborders: suborders.rows,
        items: items.rows,
        paymentIntent: payment.rows[0] ?? null,
        shipments: shipments.rows,
        events: events.rows,
        returns: returns.rows,
        reservations: reservations.rows,
      },
    });
  })
);

ordersRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const orderId = req.params.id;
    const updated = await withTransaction(async (client) => {
      const ordRes = await client.query<{ id: string; customer_id: string; status: OrderStatus }>(
        'SELECT id, customer_id, status FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      const order = ordRes.rows[0];
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }
      if (req.user!.role !== 'admin' && req.user!.role !== 'support_agent' && order.customer_id !== req.user!.sub) {
        throw new AppError(403, 'FORBIDDEN', 'Cannot cancel another customer order');
      }
      if (!canTransition(ALLOWED_ORDER_TRANSITIONS, order.status, 'cancelled')) {
        throw new AppError(
          409,
          'INVALID_STATE_TRANSITION',
          `Order in status '${order.status}' cannot be cancelled`
        );
      }

      await releaseOrderReservationsTx(client, order.id, 'released', req.user!.sub);
      await client.query(`UPDATE orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [
        order.id,
      ]);
      await client.query(
        `UPDATE seller_suborders SET status = 'cancelled', updated_at = NOW() WHERE order_id = $1`,
        [order.id]
      );
      await client.query(
        `INSERT INTO order_events (order_id, event_type, from_status, to_status, actor_id, notes)
         VALUES ($1, 'order_cancelled', $2, 'cancelled', $3, 'Order cancelled prior to fulfillment')`,
        [order.id, order.status, req.user!.sub]
      );
      return { orderId: order.id, status: 'cancelled' };
    });

    res.json({ ok: true, requestId: req.requestId, data: updated });
  })
);

ordersRouter.post(
  '/:id/returns',
  asyncHandler(async (req, res) => {
    const body = createReturnSchema.parse(req.body);
    const orderId = req.params.id;

    const created = await withTransaction(async (client) => {
      const ordRes = await client.query<{ id: string; customer_id: string; status: OrderStatus }>(
        'SELECT id, customer_id, status FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      const order = ordRes.rows[0];
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }
      if (order.customer_id !== req.user!.sub && req.user!.role !== 'admin') {
        throw new AppError(403, 'FORBIDDEN', 'Cannot request return for another customer order');
      }
      if (!['delivered', 'partially_shipped', 'shipped'].includes(order.status)) {
        throw new AppError(400, 'RETURN_NOT_ELIGIBLE', `Order in status '${order.status}' is not eligible for return`);
      }

      const itemRes = await client.query<{
        id: string;
        seller_id: string;
        quantity: number;
        unit_price_cents: number;
        discount_cents: number;
      }>(
        'SELECT id, seller_id, quantity, unit_price_cents, discount_cents FROM order_items WHERE id = $1 AND order_id = $2',
        [body.orderItemId, orderId]
      );
      const item = itemRes.rows[0];
      if (!item) {
        throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'Order item does not belong to this order');
      }

      const existingReturns = await client.query<{ returned_qty: string }>(
        `SELECT COALESCE(SUM(quantity), 0)::text AS returned_qty
         FROM returns
         WHERE order_item_id = $1 AND status <> 'rejected'`,
        [item.id]
      );
      const alreadyReturned = Number(existingReturns.rows[0]?.returned_qty ?? 0);
      if (alreadyReturned + body.quantity > item.quantity) {
        throw new AppError(
          409,
          'RETURN_QUANTITY_EXCEEDED',
          `Cannot return ${body.quantity} unit(s); purchased ${item.quantity}, already requested ${alreadyReturned}`
        );
      }

      const perUnitPaid = Math.max(
        1,
        Math.round((item.unit_price_cents * item.quantity - item.discount_cents) / item.quantity)
      );
      const refundAmountCents = perUnitPaid * body.quantity;
      const returnId = uuidv4();
      const returnNumber = `RET-${returnId.slice(0, 8).toUpperCase()}`;

      const ins = await client.query(
        `INSERT INTO returns
           (id, return_number, order_id, order_item_id, customer_id, seller_id, quantity, reason, status, refund_amount_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'requested', $9)
         RETURNING *`,
        [
          returnId,
          returnNumber,
          orderId,
          item.id,
          order.customer_id,
          item.seller_id,
          body.quantity,
          body.reason,
          refundAmountCents,
        ]
      );

      await client.query(
        `INSERT INTO order_events (order_id, event_type, actor_id, notes)
         VALUES ($1, 'return_requested', $2, $3)`,
        [orderId, req.user!.sub, `Return ${returnNumber} requested for ${body.quantity} unit(s)`]
      );

      return ins.rows[0];
    });

    res.status(201).json({ ok: true, requestId: req.requestId, data: created });
  })
);
