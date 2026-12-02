import type { PoolClient } from 'pg';
import { AppError } from '../lib/errors.js';
import { withTransaction } from '../db/pool.js';
import { metricsState } from '../middleware/requestContext.js';
import { logger } from '../lib/logger.js';

export interface ReserveRequestItem {
  skuId: string;
  quantity: number;
}

export interface ReservedAllocation {
  skuId: string;
  warehouseId: string;
  quantity: number;
  reservationId: string;
}

/**
 * Reserves stock inside an existing SQL transaction.
 * Locks stock_levels rows in ascending sku_id order to eliminate lock-order deadlocks.
 * PostgreSQL CHECK (reserved <= on_hand) provides a kernel-level safety net against overselling.
 */
export async function reserveStockTx(
  client: PoolClient,
  items: ReserveRequestItem[],
  orderId: string,
  customerId: string,
  idempotencyBase: string,
  ttlMinutes = 15
): Promise<ReservedAllocation[]> {
  const sorted = [...items].sort((a, b) => a.skuId.localeCompare(b.skuId));
  const allocations: ReservedAllocation[] = [];

  for (const reqItem of sorted) {
    const levelsRes = await client.query<{
      sku_id: string;
      warehouse_id: string;
      on_hand: number;
      reserved: number;
      available: number;
    }>(
      `SELECT sku_id, warehouse_id, on_hand, reserved, (on_hand - reserved) AS available
       FROM stock_levels
       WHERE sku_id = $1
       ORDER BY (on_hand - reserved) DESC, warehouse_id ASC
       FOR UPDATE`,
      [reqItem.skuId]
    );

    const totalAvailable = levelsRes.rows.reduce((sum, row) => sum + Math.max(0, row.available), 0);
    if (totalAvailable < reqItem.quantity) {
      metricsState.checkoutConflictsTotal += 1;
      throw new AppError(
        409,
        'INSUFFICIENT_STOCK',
        `Insufficient stock for SKU ${reqItem.skuId}: requested ${reqItem.quantity}, available ${totalAvailable}`,
        { skuId: reqItem.skuId, requested: reqItem.quantity, available: totalAvailable }
      );
    }

    let remaining = reqItem.quantity;
    for (const row of levelsRes.rows) {
      if (remaining <= 0) break;
      if (row.available <= 0) continue;

      const take = Math.min(remaining, row.available);
      const resKey = `${idempotencyBase}:${reqItem.skuId}:${row.warehouse_id}`;

      // Idempotent reservation check
      const existingRes = await client.query<{ id: string }>(
        'SELECT id FROM stock_reservations WHERE idempotency_key = $1',
        [resKey]
      );
      if (existingRes.rowCount && existingRes.rows[0]) {
        allocations.push({
          skuId: reqItem.skuId,
          warehouseId: row.warehouse_id,
          quantity: take,
          reservationId: existingRes.rows[0].id,
        });
        remaining -= take;
        continue;
      }

      await client.query(
        `UPDATE stock_levels
         SET reserved = reserved + $1, updated_at = NOW()
         WHERE sku_id = $2 AND warehouse_id = $3`,
        [take, reqItem.skuId, row.warehouse_id]
      );

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO stock_reservations
           (sku_id, warehouse_id, order_id, customer_id, quantity, status, expires_at, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, 'active', NOW() + ($6 || ' minutes')::interval, $7)
         RETURNING id`,
        [reqItem.skuId, row.warehouse_id, orderId, customerId, take, String(ttlMinutes), resKey]
      );

      await client.query(
        `INSERT INTO stock_ledger
           (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
         VALUES ($1, $2, 0, $3, 'reserve', 'order', $4, $5, $6, 'Checkout stock reservation')
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [reqItem.skuId, row.warehouse_id, take, orderId, `ledger-res-${resKey}`, customerId]
      );

      allocations.push({
        skuId: reqItem.skuId,
        warehouseId: row.warehouse_id,
        quantity: take,
        reservationId: inserted.rows[0].id,
      });
      remaining -= take;
    }
  }

  return allocations;
}

/**
 * Commits active reservations when payment succeeds: decrements both on_hand and reserved atomically.
 */
export async function commitOrderReservationsTx(
  client: PoolClient,
  orderId: string,
  actorId?: string | null
): Promise<number> {
  const resRows = await client.query<{
    id: string;
    sku_id: string;
    warehouse_id: string;
    quantity: number;
  }>(
    `SELECT id, sku_id, warehouse_id, quantity
     FROM stock_reservations
     WHERE order_id = $1 AND status = 'active'
     ORDER BY sku_id ASC
     FOR UPDATE`,
    [orderId]
  );

  for (const r of resRows.rows) {
    await client.query(
      `UPDATE stock_levels
       SET on_hand = on_hand - $1, reserved = reserved - $1, updated_at = NOW()
       WHERE sku_id = $2 AND warehouse_id = $3`,
      [r.quantity, r.sku_id, r.warehouse_id]
    );
    await client.query(
      `UPDATE stock_reservations SET status = 'committed', updated_at = NOW() WHERE id = $1`,
      [r.id]
    );
    await client.query(
      `INSERT INTO stock_ledger
         (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
       VALUES ($1, $2, $3, $3, 'commit_sale', 'reservation', $4, $5, $6, 'Payment confirmed; stock committed')
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [r.sku_id, r.warehouse_id, -r.quantity, r.id, `commit-${r.id}`, actorId ?? null]
    );
  }
  return resRows.rowCount ?? 0;
}

/**
 * Releases active reservations (e.g., payment failed or order cancelled before fulfillment).
 */
export async function releaseOrderReservationsTx(
  client: PoolClient,
  orderId: string,
  targetStatus: 'released' | 'expired' = 'released',
  actorId?: string | null
): Promise<number> {
  const resRows = await client.query<{
    id: string;
    sku_id: string;
    warehouse_id: string;
    quantity: number;
  }>(
    `SELECT id, sku_id, warehouse_id, quantity
     FROM stock_reservations
     WHERE order_id = $1 AND status = 'active'
     ORDER BY sku_id ASC
     FOR UPDATE`,
    [orderId]
  );

  for (const r of resRows.rows) {
    await client.query(
      `UPDATE stock_levels
       SET reserved = GREATEST(0, reserved - $1), updated_at = NOW()
       WHERE sku_id = $2 AND warehouse_id = $3`,
      [r.quantity, r.sku_id, r.warehouse_id]
    );
    await client.query(
      `UPDATE stock_reservations SET status = $2, updated_at = NOW() WHERE id = $1`,
      [r.id, targetStatus]
    );
    await client.query(
      `INSERT INTO stock_ledger
         (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
       VALUES ($1, $2, 0, $3, 'release', 'reservation', $4, $5, $6, $7)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        r.sku_id,
        r.warehouse_id,
        -r.quantity,
        r.id,
        `release-${r.id}`,
        actorId ?? null,
        `Reservation ${targetStatus}`,
      ]
    );
  }
  return resRows.rowCount ?? 0;
}

/**
 * Background / manual sweep that expires overdue unpaid reservations without blocking active checkouts.
 */
export async function sweepExpiredReservations(): Promise<{ releasedCount: number; cancelledOrders: number }> {
  return withTransaction(async (client) => {
    const expired = await client.query<{
      id: string;
      sku_id: string;
      warehouse_id: string;
      order_id: string;
      quantity: number;
    }>(
      `SELECT id, sku_id, warehouse_id, order_id, quantity
       FROM stock_reservations
       WHERE status = 'active' AND expires_at <= NOW()
       ORDER BY sku_id ASC
       FOR UPDATE SKIP LOCKED`
    );

    const touchedOrders = new Set<string>();
    for (const r of expired.rows) {
      await client.query(
        `UPDATE stock_levels
         SET reserved = GREATEST(0, reserved - $1), updated_at = NOW()
         WHERE sku_id = $2 AND warehouse_id = $3`,
        [r.quantity, r.sku_id, r.warehouse_id]
      );
      await client.query(
        `UPDATE stock_reservations SET status = 'expired', updated_at = NOW() WHERE id = $1`,
        [r.id]
      );
      await client.query(
        `INSERT INTO stock_ledger
           (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, notes)
         VALUES ($1, $2, 0, $3, 'release', 'reservation', $4, $5, 'Auto-released expired reservation')
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [r.sku_id, r.warehouse_id, -r.quantity, r.id, `expire-${r.id}`]
      );
      touchedOrders.add(r.order_id);
    }

    let cancelledOrders = 0;
    for (const orderId of touchedOrders) {
      const upd = await client.query(
        `UPDATE orders SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND status = 'pending_payment'
         RETURNING id`,
        [orderId]
      );
      if (upd.rowCount) {
        cancelledOrders += 1;
        await client.query(
          `UPDATE seller_suborders SET status = 'cancelled', updated_at = NOW()
           WHERE order_id = $1 AND status = 'pending_payment'`,
          [orderId]
        );
        await client.query(
          `INSERT INTO order_events (order_id, event_type, from_status, to_status, notes)
           VALUES ($1, 'reservation_expired', 'pending_payment', 'cancelled', 'Payment window expired; inventory released')`,
          [orderId]
        );
      }
    }

    if ((expired.rowCount ?? 0) > 0) {
      logger.info({ releasedCount: expired.rowCount, cancelledOrders }, 'Swept expired stock reservations');
    }
    return { releasedCount: expired.rowCount ?? 0, cancelledOrders };
  });
}

export async function adjustStockIdempotent(params: {
  skuId: string;
  warehouseId: string;
  deltaOnHand: number;
  movementType: 'restock' | 'adjustment' | 'return_restock' | 'damaged_writeoff';
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  actorId?: string | null;
  notes: string;
}) {
  return withTransaction(async (client) => {
    const existing = await client.query(
      'SELECT id FROM stock_ledger WHERE idempotency_key = $1',
      [params.idempotencyKey]
    );
    if (existing.rowCount) {
      const level = await client.query(
        'SELECT sku_id, warehouse_id, on_hand, reserved, (on_hand - reserved) AS available FROM stock_levels WHERE sku_id = $1 AND warehouse_id = $2',
        [params.skuId, params.warehouseId]
      );
      return { deduplicated: true, level: level.rows[0] ?? null };
    }

    const rowRes = await client.query<{ on_hand: number; reserved: number }>(
      `SELECT on_hand, reserved FROM stock_levels
       WHERE sku_id = $1 AND warehouse_id = $2
       FOR UPDATE`,
      [params.skuId, params.warehouseId]
    );

    if (rowRes.rowCount === 0) {
      if (params.deltaOnHand < 0) {
        throw new AppError(400, 'NEGATIVE_STOCK_DISALLOWED', 'Cannot reduce stock below zero');
      }
      await client.query(
        `INSERT INTO stock_levels (sku_id, warehouse_id, on_hand, reserved) VALUES ($1, $2, $3, 0)`,
        [params.skuId, params.warehouseId, params.deltaOnHand]
      );
    } else {
      const cur = rowRes.rows[0];
      const nextOnHand = cur.on_hand + params.deltaOnHand;
      if (nextOnHand < cur.reserved || nextOnHand < 0) {
        throw new AppError(
          409,
          'STOCK_BELOW_RESERVED',
          `Cannot adjust on_hand to ${nextOnHand} while ${cur.reserved} units are actively reserved`
        );
      }
      await client.query(
        `UPDATE stock_levels SET on_hand = $1, updated_at = NOW()
         WHERE sku_id = $2 AND warehouse_id = $3`,
        [nextOnHand, params.skuId, params.warehouseId]
      );
    }

    await client.query(
      `INSERT INTO stock_ledger
         (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
       VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8, $9)`,
      [
        params.skuId,
        params.warehouseId,
        params.deltaOnHand,
        params.movementType,
        params.referenceType,
        params.referenceId,
        params.idempotencyKey,
        params.actorId ?? null,
        params.notes,
      ]
    );

    const updated = await client.query(
      'SELECT sku_id, warehouse_id, on_hand, reserved, (on_hand - reserved) AS available FROM stock_levels WHERE sku_id = $1 AND warehouse_id = $2',
      [params.skuId, params.warehouseId]
    );
    return { deduplicated: false, level: updated.rows[0] };
  });
}
