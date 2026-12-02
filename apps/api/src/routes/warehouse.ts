import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { stockAdjustmentSchema } from '@marketsphere/shared';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { adjustStockIdempotent, sweepExpiredReservations } from '../services/inventoryService.js';
import { queueSandboxEmail } from '../services/webhookService.js';

export const warehouseRouter = Router();

warehouseRouter.use(authenticate, requireRoles('warehouse_operator', 'admin'));

warehouseRouter.get(
  '/inventory',
  asyncHandler(async (req, res) => {
    const [warehouses, levels] = await Promise.all([
      query('SELECT * FROM warehouses ORDER BY code ASC'),
      query(
        `SELECT sl.sku_id, sl.warehouse_id, sl.on_hand, sl.reserved, (sl.on_hand - sl.reserved) AS available,
                sl.updated_at,
                s.sku_code, s.variant_name, s.price_cents,
                p.title AS product_title,
                sel.store_name,
                w.code AS warehouse_code, w.name AS warehouse_name
         FROM stock_levels sl
         JOIN product_skus s ON s.id = sl.sku_id
         JOIN products p ON p.id = s.product_id
         JOIN sellers sel ON sel.id = s.seller_id
         JOIN warehouses w ON w.id = sl.warehouse_id
         ORDER BY (sl.on_hand - sl.reserved) ASC, s.sku_code ASC`
      ),
    ]);
    res.json({ ok: true, requestId: req.requestId, data: { warehouses: warehouses.rows, levels: levels.rows } });
  })
);

warehouseRouter.get(
  '/ledger',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT l.*, s.sku_code, w.code AS warehouse_code
       FROM stock_ledger l
       JOIN product_skus s ON s.id = l.sku_id
       JOIN warehouses w ON w.id = l.warehouse_id
       ORDER BY l.created_at DESC
       LIMIT 100`
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

warehouseRouter.get(
  '/reservations',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT r.*, s.sku_code, w.code AS warehouse_code, o.order_number, u.email AS customer_email
       FROM stock_reservations r
       JOIN product_skus s ON s.id = r.sku_id
       JOIN warehouses w ON w.id = r.warehouse_id
       JOIN orders o ON o.id = r.order_id
       JOIN users u ON u.id = r.customer_id
       ORDER BY r.created_at DESC
       LIMIT 100`
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

warehouseRouter.post(
  '/reservations/sweep',
  asyncHandler(async (req, res) => {
    const summary = await sweepExpiredReservations();
    res.json({ ok: true, requestId: req.requestId, data: summary });
  })
);

warehouseRouter.post(
  '/adjust',
  asyncHandler(async (req, res) => {
    const body = stockAdjustmentSchema.parse(req.body);
    const result = await adjustStockIdempotent({
      skuId: body.skuId,
      warehouseId: body.warehouseId,
      deltaOnHand: body.deltaOnHand,
      movementType: body.movementType,
      referenceType: 'warehouse_manual',
      referenceId: req.user!.sub,
      idempotencyKey: body.idempotencyKey ?? `wh-adj-${uuidv4()}`,
      actorId: req.user!.sub,
      notes: body.notes,
    });
    res.json({ ok: true, requestId: req.requestId, data: result });
  })
);

warehouseRouter.get(
  '/fulfillments',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT ss.*, o.order_number, o.status AS order_status, o.shipping_address,
              sel.store_name,
              COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                  'id', oi.id, 'skuCode', oi.sku_code, 'productTitle', oi.product_title,
                  'quantity', oi.quantity, 'fulfilledQuantity', oi.fulfilled_quantity, 'warehouseId', oi.warehouse_id
                )) FROM order_items oi WHERE oi.suborder_id = ss.id),
                '[]'::jsonb
              ) AS items,
              (SELECT row_to_json(shp) FROM shipments shp WHERE shp.suborder_id = ss.id LIMIT 1) AS shipment
       FROM seller_suborders ss
       JOIN orders o ON o.id = ss.order_id
       JOIN sellers sel ON sel.id = ss.seller_id
       WHERE ss.status IN ('confirmed', 'packing', 'shipped', 'delivered')
       ORDER BY ss.created_at DESC`
    );
    res.json({ ok: true, requestId: req.requestId, data: rows.rows });
  })
);

warehouseRouter.post(
  '/suborders/:suborderId/ship',
  asyncHandler(async (req, res) => {
    const { suborderId } = req.params;
    const carrier = typeof req.body?.carrier === 'string' ? req.body.carrier : 'sandbox_ship';

    const shipped = await withTransaction(async (client) => {
      const subRes = await client.query<{
        id: string;
        order_id: string;
        status: string;
        order_number: string;
        customer_email: string;
      }>(
        `SELECT ss.id, ss.order_id, ss.status, o.order_number, u.email AS customer_email
         FROM seller_suborders ss
         JOIN orders o ON o.id = ss.order_id
         JOIN users u ON u.id = o.customer_id
         WHERE ss.id = $1
         FOR UPDATE OF ss`,
        [suborderId]
      );
      const sub = subRes.rows[0];
      if (!sub) throw new AppError(404, 'SUBORDER_NOT_FOUND', 'Seller suborder not found');
      if (!['confirmed', 'packing'].includes(sub.status)) {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', `Suborder in status '${sub.status}' cannot be shipped`);
      }

      const itemRes = await client.query<{ warehouse_id: string }>(
        'SELECT warehouse_id FROM order_items WHERE suborder_id = $1 LIMIT 1',
        [suborderId]
      );
      const whId = itemRes.rows[0]?.warehouse_id;
      if (!whId) throw new AppError(400, 'NO_ITEMS', 'Suborder has no items');

      const trackingNumber = `TRK-MS-${uuidv4().slice(0, 8).toUpperCase()}`;
      const providerShipmentId = `shp_${uuidv4().replace(/-/g, '').slice(0, 14)}`;

      const shpRes = await client.query(
        `INSERT INTO shipments
           (order_id, suborder_id, warehouse_id, carrier, tracking_number, provider_shipment_id, label_url, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'label_created')
         RETURNING *`,
        [
          sub.order_id,
          suborderId,
          whId,
          carrier,
          trackingNumber,
          providerShipmentId,
          `/api/v1/webhooks/shipping-label/${trackingNumber}`,
        ]
      );

      await client.query(
        `UPDATE order_items SET fulfilled_quantity = quantity WHERE suborder_id = $1`,
        [suborderId]
      );
      await client.query(
        `UPDATE seller_suborders SET status = 'shipped', updated_at = NOW() WHERE id = $1`,
        [suborderId]
      );

      const allSubs = await client.query<{ status: string }>(
        'SELECT status FROM seller_suborders WHERE order_id = $1',
        [sub.order_id]
      );
      const statuses = allSubs.rows.map((r) => r.status);
      const orderNextStatus = statuses.every((s) => s === 'shipped' || s === 'delivered')
        ? 'shipped'
        : 'partially_shipped';

      await client.query(
        `UPDATE orders SET status = $2, updated_at = NOW() WHERE id = $1`,
        [sub.order_id, orderNextStatus]
      );
      await client.query(
        `INSERT INTO order_events (order_id, suborder_id, event_type, from_status, to_status, actor_id, notes)
         VALUES ($1, $2, 'shipment_dispatched', $3, 'shipped', $4, $5)`,
        [sub.order_id, suborderId, sub.status, req.user!.sub, `Carrier ${carrier} tracking ${trackingNumber}`]
      );

      return { shipment: shpRes.rows[0], orderNextStatus, customerEmail: sub.customer_email, orderNumber: sub.order_number };
    });

    queueSandboxEmail(
      shipped.customerEmail,
      `Your MarketSphere shipment ${shipped.shipment.tracking_number} is on the way`,
      'shipment_dispatched',
      { orderNumber: shipped.orderNumber, trackingNumber: shipped.shipment.tracking_number }
    ).catch(() => {});

    res.status(201).json({ ok: true, requestId: req.requestId, data: shipped });
  })
);
