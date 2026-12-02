import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { signHmacSha256, verifyHmacSha256 } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { enqueueEmail, enqueueWebhookRetry } from '../lib/redis.js';
import { metricsState } from '../middleware/requestContext.js';
import {
  commitOrderReservationsTx,
  releaseOrderReservationsTx,
} from './inventoryService.js';

export async function queueSandboxEmail(
  recipient: string,
  subject: string,
  template: string,
  data: Record<string, unknown>
): Promise<void> {
  const res = await query<{ id: string }>(
    `INSERT INTO email_outbox (recipient, subject, template, payload, status)
     VALUES ($1, $2, $3, $4::jsonb, 'queued')
     RETURNING id`,
    [recipient, subject, template, JSON.stringify(data)]
  );
  if (res.rows[0]) {
    await enqueueEmail({
      outboxId: res.rows[0].id,
      recipient,
      subject,
      template,
      data,
    });
  }
}

export async function processPaymentWebhook(params: {
  eventId: string;
  eventType: 'payment_intent.succeeded' | 'payment_intent.failed';
  providerIntentId: string;
  failureReason?: string;
  timestamp: string;
  signature: string;
  rawBody: string;
  payload: Record<string, unknown>;
}) {
  // Replay timestamp window check (5 minutes)
  const tsNum = Number(params.timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) {
    throw new AppError(401, 'WEBHOOK_TIMESTAMP_EXPIRED', 'Webhook timestamp outside replay window');
  }

  const validSig = verifyHmacSha256(
    config.paymentWebhookSecret,
    params.timestamp,
    params.rawBody,
    params.signature
  );
  if (!validSig) {
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Payment webhook HMAC signature invalid');
  }

  return withTransaction(async (client) => {
    const insertEv = await client.query<{ id: string }>(
      `INSERT INTO webhook_events (provider, event_id, event_type, signature_valid, payload, status)
       VALUES ('sandbox_pay', $1, $2, TRUE, $3::jsonb, 'received')
       ON CONFLICT (provider, event_id) DO NOTHING
       RETURNING id`,
      [params.eventId, params.eventType, JSON.stringify(params.payload)]
    );

    if (insertEv.rowCount === 0) {
      metricsState.webhookDuplicatesIgnoredTotal += 1;
      logger.info({ eventId: params.eventId }, 'Duplicate payment webhook ignored');
      return { deduplicated: true, status: 'duplicate_ignored' };
    }

    const webhookId = insertEv.rows[0].id;
    const piRes = await client.query<{
      id: string;
      order_id: string;
      status: string;
      amount_cents: number;
    }>(
      `SELECT id, order_id, status, amount_cents
       FROM payment_intents
       WHERE provider_intent_id = $1
       FOR UPDATE`,
      [params.providerIntentId]
    );

    const pi = piRes.rows[0];
    if (!pi) {
      await client.query(
        `UPDATE webhook_events SET status = 'failed', last_error = 'Unknown provider_intent_id' WHERE id = $1`,
        [webhookId]
      );
      throw new AppError(404, 'PAYMENT_INTENT_NOT_FOUND', 'Payment intent not found');
    }

    const ordRes = await client.query<{
      id: string;
      status: string;
      customer_id: string;
      order_number: string;
      email: string;
    }>(
      `SELECT o.id, o.status, o.customer_id, o.order_number, u.email
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       WHERE o.id = $1
       FOR UPDATE OF o`,
      [pi.order_id]
    );
    const order = ordRes.rows[0];

    if (params.eventType === 'payment_intent.succeeded') {
      if (pi.status === 'succeeded') {
        await client.query(
          `UPDATE webhook_events SET status = 'duplicate_ignored', processed_at = NOW() WHERE id = $1`,
          [webhookId]
        );
        return { deduplicated: true, status: 'already_succeeded', orderId: pi.order_id };
      }

      await client.query(
        `UPDATE payment_intents SET status = 'succeeded', updated_at = NOW() WHERE id = $1`,
        [pi.id]
      );
      await commitOrderReservationsTx(client, pi.order_id, order.customer_id);
      await client.query(
        `UPDATE orders SET status = 'confirmed', updated_at = NOW() WHERE id = $1 AND status = 'pending_payment'`,
        [pi.order_id]
      );
      await client.query(
        `UPDATE seller_suborders SET status = 'confirmed', updated_at = NOW() WHERE order_id = $1 AND status = 'pending_payment'`,
        [pi.order_id]
      );
      await client.query(
        `INSERT INTO order_events (order_id, event_type, from_status, to_status, notes)
         VALUES ($1, 'payment_confirmed', $2, 'confirmed', $3)`,
        [pi.order_id, order.status, `Sandbox payment verified via webhook ${params.eventId}`]
      );
      await client.query(
        `UPDATE webhook_events SET status = 'processed', processed_at = NOW() WHERE id = $1`,
        [webhookId]
      );

      // Fire-and-forget outbox insert (non-blocking)
      setImmediate(() => {
        queueSandboxEmail(
          order.email,
          `Order ${order.order_number} confirmed`,
          'order_confirmed',
          { orderNumber: order.order_number, amountCents: pi.amount_cents }
        ).catch(() => {});
      });

      return { deduplicated: false, status: 'processed', orderId: pi.order_id, orderStatus: 'confirmed' };
    } else {
      // payment_intent.failed
      if (pi.status === 'failed' || pi.status === 'succeeded') {
        await client.query(
          `UPDATE webhook_events SET status = 'duplicate_ignored', processed_at = NOW() WHERE id = $1`,
          [webhookId]
        );
        return { deduplicated: true, status: 'ignored_terminal_state', orderId: pi.order_id };
      }

      await client.query(
        `UPDATE payment_intents SET status = 'failed', failure_reason = $2, updated_at = NOW() WHERE id = $1`,
        [pi.id, params.failureReason ?? 'Card declined by payment sandbox']
      );
      await releaseOrderReservationsTx(client, pi.order_id, 'released', order.customer_id);
      await client.query(
        `UPDATE orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND status = 'pending_payment'`,
        [pi.order_id]
      );
      await client.query(
        `UPDATE seller_suborders SET status = 'cancelled', updated_at = NOW() WHERE order_id = $1 AND status = 'pending_payment'`,
        [pi.order_id]
      );
      await client.query(
        `INSERT INTO order_events (order_id, event_type, from_status, to_status, notes)
         VALUES ($1, 'payment_failed', $2, 'cancelled', $3)`,
        [pi.order_id, order.status, params.failureReason ?? 'Payment declined; reserved stock released']
      );
      await client.query(
        `UPDATE webhook_events SET status = 'processed', processed_at = NOW() WHERE id = $1`,
        [webhookId]
      );

      return { deduplicated: false, status: 'processed', orderId: pi.order_id, orderStatus: 'cancelled' };
    }
  });
}

export async function processShippingWebhook(params: {
  eventId: string;
  trackingNumber: string;
  status: 'label_created' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'delivery_failed';
  simulateTransientFailure?: boolean;
  timestamp: string;
  signature: string;
  rawBody: string;
  payload: Record<string, unknown>;
}) {
  const validSig = verifyHmacSha256(
    config.shippingWebhookSecret,
    params.timestamp,
    params.rawBody,
    params.signature
  );
  if (!validSig) {
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Shipping webhook HMAC signature invalid');
  }

  // Record webhook first
  const inserted = await query<{ id: string }>(
    `INSERT INTO webhook_events (provider, event_id, event_type, signature_valid, payload, status)
     VALUES ('sandbox_ship', $1, $2, TRUE, $3::jsonb, 'received')
     ON CONFLICT (provider, event_id) DO NOTHING
     RETURNING id`,
    [params.eventId, `shipment.${params.status}`, JSON.stringify(params.payload)]
  );
  if (inserted.rowCount === 0) {
    metricsState.webhookDuplicatesIgnoredTotal += 1;
    return { deduplicated: true, status: 'duplicate_ignored' };
  }

  const webhookId = inserted.rows[0].id;
  if (params.simulateTransientFailure) {
    await query(
      `UPDATE webhook_events SET status = 'failed', last_error = 'Simulated downstream shipping callback timeout' WHERE id = $1`,
      [webhookId]
    );
    await query(
      `INSERT INTO failed_jobs (queue_name, job_id, job_name, payload, error_message, attempts, status)
       VALUES ('marketsphere-webhook', $1, 'process-shipping-callback', $2::jsonb, 'Simulated downstream shipping callback timeout', 1, 'failed')`,
      [params.eventId, JSON.stringify(params.payload)]
    );
    await enqueueWebhookRetry({
      webhookEventId: webhookId,
      provider: 'sandbox_ship',
      eventId: params.eventId,
      eventType: `shipment.${params.status}`,
      data: params.payload,
    });
    throw new AppError(502, 'SHIPPING_CALLBACK_TRANSIENT_FAILURE', 'Simulated shipping callback failure queued for retry');
  }

  return withTransaction(async (client) => {
    const shpRes = await client.query<{
      id: string;
      order_id: string;
      suborder_id: string;
      status: string;
    }>(
      `SELECT id, order_id, suborder_id, status
       FROM shipments WHERE tracking_number = $1 FOR UPDATE`,
      [params.trackingNumber]
    );
    const shp = shpRes.rows[0];
    if (!shp) {
      await client.query(
        `UPDATE webhook_events SET status = 'failed', last_error = 'Tracking number not found' WHERE id = $1`,
        [webhookId]
      );
      throw new AppError(404, 'SHIPMENT_NOT_FOUND', `Shipment ${params.trackingNumber} not found`);
    }

    await client.query(
      `UPDATE shipments SET status = $2, last_callback_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [shp.id, params.status]
    );

    if (params.status === 'in_transit' || params.status === 'out_for_delivery') {
      await client.query(
        `UPDATE seller_suborders SET status = 'shipped', updated_at = NOW()
         WHERE id = $1 AND status IN ('confirmed', 'packing')`,
        [shp.suborder_id]
      );
    } else if (params.status === 'delivered') {
      await client.query(
        `UPDATE seller_suborders SET status = 'delivered', updated_at = NOW()
         WHERE id = $1 AND status IN ('confirmed', 'packing', 'shipped')`,
        [shp.suborder_id]
      );
    }

    // Recompute parent order aggregate fulfillment status
    const subRes = await client.query<{ status: string }>(
      'SELECT status FROM seller_suborders WHERE order_id = $1',
      [shp.order_id]
    );
    const statuses = subRes.rows.map((r) => r.status);
    let nextOrderStatus: string | null = null;
    if (statuses.length > 0 && statuses.every((s) => s === 'delivered')) {
      nextOrderStatus = 'delivered';
    } else if (statuses.length > 0 && statuses.every((s) => s === 'shipped' || s === 'delivered')) {
      nextOrderStatus = 'shipped';
    } else if (statuses.some((s) => s === 'shipped' || s === 'delivered')) {
      nextOrderStatus = 'partially_shipped';
    }

    if (nextOrderStatus) {
      await client.query(
        `UPDATE orders SET status = $2, updated_at = NOW() WHERE id = $1 AND status NOT IN ('cancelled', 'refunded')`,
        [shp.order_id, nextOrderStatus]
      );
    }

    await client.query(
      `INSERT INTO order_events (order_id, suborder_id, event_type, to_status, notes)
       VALUES ($1, $2, 'shipping_callback', $3, $4)`,
      [shp.order_id, shp.suborder_id, params.status, `Tracking ${params.trackingNumber} -> ${params.status}`]
    );
    await client.query(
      `UPDATE webhook_events SET status = 'processed', processed_at = NOW() WHERE id = $1`,
      [webhookId]
    );

    return { deduplicated: false, status: 'processed', trackingNumber: params.trackingNumber, shipmentStatus: params.status };
  });
}

export function createSignedSandboxHeaders(secret: string, bodyObj: unknown) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify(bodyObj);
  const signature = signHmacSha256(secret, timestamp, rawBody);
  return { timestamp, signature, rawBody };
}
