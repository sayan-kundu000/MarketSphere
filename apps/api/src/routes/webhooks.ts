import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import {
  createSignedSandboxHeaders,
  processPaymentWebhook,
  processShippingWebhook,
} from '../services/webhookService.js';

export const webhooksRouter = Router();

webhooksRouter.post(
  '/payments',
  asyncHandler(async (req, res) => {
    const signature = (req.headers['x-provider-signature'] as string | undefined) ?? '';
    const timestamp = (req.headers['x-provider-timestamp'] as string | undefined) ?? '';
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const { eventId, eventType, providerIntentId, failureReason } = req.body ?? {};

    if (!eventId || !eventType || !providerIntentId) {
      throw new AppError(400, 'INVALID_WEBHOOK_PAYLOAD', 'eventId, eventType, and providerIntentId required');
    }

    const result = await processPaymentWebhook({
      eventId: String(eventId),
      eventType,
      providerIntentId: String(providerIntentId),
      failureReason,
      timestamp,
      signature,
      rawBody,
      payload: req.body,
    });

    res.json({ ok: true, requestId: req.requestId, data: result });
  })
);

webhooksRouter.post(
  '/shipping',
  asyncHandler(async (req, res) => {
    const signature = (req.headers['x-provider-signature'] as string | undefined) ?? '';
    const timestamp = (req.headers['x-provider-timestamp'] as string | undefined) ?? '';
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const { eventId, trackingNumber, status, simulateTransientFailure } = req.body ?? {};

    if (!eventId || !trackingNumber || !status) {
      throw new AppError(400, 'INVALID_WEBHOOK_PAYLOAD', 'eventId, trackingNumber, and status required');
    }

    const result = await processShippingWebhook({
      eventId: String(eventId),
      trackingNumber: String(trackingNumber),
      status,
      simulateTransientFailure: Boolean(simulateTransientFailure),
      timestamp,
      signature,
      rawBody,
      payload: req.body,
    });

    res.json({ ok: true, requestId: req.requestId, data: result });
  })
);

/**
 * Authenticated sandbox simulators so UI users / tests can fire legitimate HMAC-signed
 * payment or shipping callbacks without exposing HMAC secrets to the browser.
 */
webhooksRouter.post(
  '/sandbox/simulate-payment',
  authenticate,
  asyncHandler(async (req, res) => {
    const { orderId, outcome, duplicateTest } = req.body ?? {};
    if (!orderId) throw new AppError(400, 'ORDER_ID_REQUIRED', 'orderId is required');

    const piRes = await query<{
      provider_intent_id: string;
      customer_id: string;
      amount_cents: number;
    }>(
      `SELECT pi.provider_intent_id, o.customer_id, pi.amount_cents
       FROM payment_intents pi
       JOIN orders o ON o.id = pi.order_id
       WHERE o.id = $1`,
      [orderId]
    );
    const row = piRes.rows[0];
    if (!row) throw new AppError(404, 'PAYMENT_INTENT_NOT_FOUND', 'Payment intent not found');
    if (req.user!.role !== 'admin' && req.user!.role !== 'support_agent' && row.customer_id !== req.user!.sub) {
      throw new AppError(403, 'FORBIDDEN', 'Cannot trigger payment sandbox for another customer order');
    }

    const eventType = outcome === 'fail' ? 'payment_intent.failed' : 'payment_intent.succeeded';
    const eventId = `evt_sim_${row.provider_intent_id}_${outcome === 'fail' ? 'fail' : 'ok'}`;
    const payload = {
      eventId,
      eventType,
      providerIntentId: row.provider_intent_id,
      amountCents: row.amount_cents,
    };
    const signed = createSignedSandboxHeaders(config.paymentWebhookSecret, payload);

    const first = await processPaymentWebhook({
      eventId,
      eventType,
      providerIntentId: row.provider_intent_id,
      timestamp: signed.timestamp,
      signature: signed.signature,
      rawBody: signed.rawBody,
      payload,
    });

    let second = null;
    if (duplicateTest) {
      second = await processPaymentWebhook({
        eventId,
        eventType,
        providerIntentId: row.provider_intent_id,
        timestamp: signed.timestamp,
        signature: signed.signature,
        rawBody: signed.rawBody,
        payload,
      });
    }

    res.json({ ok: true, requestId: req.requestId, data: { first, duplicateSecond: second } });
  })
);

webhooksRouter.post(
  '/sandbox/simulate-shipping',
  authenticate,
  requireRoles('warehouse_operator', 'support_agent', 'admin'),
  asyncHandler(async (req, res) => {
    const { trackingNumber, status, simulateTransientFailure } = req.body ?? {};
    if (!trackingNumber || !status) {
      throw new AppError(400, 'VALIDATION_ERROR', 'trackingNumber and status required');
    }

    const eventId = `evt_ship_${uuidv4().slice(0, 12)}`;
    const payload = {
      eventId,
      trackingNumber,
      status,
      simulateTransientFailure: Boolean(simulateTransientFailure),
    };
    const signed = createSignedSandboxHeaders(config.shippingWebhookSecret, payload);

    const result = await processShippingWebhook({
      eventId,
      trackingNumber,
      status,
      simulateTransientFailure: Boolean(simulateTransientFailure),
      timestamp: signed.timestamp,
      signature: signed.signature,
      rawBody: signed.rawBody,
      payload,
    });

    res.json({ ok: true, requestId: req.requestId, data: result });
  })
);

webhooksRouter.get(
  '/shipping-label/:trackingNumber',
  asyncHandler(async (req, res) => {
    res.type('text/plain').send(
      `MARKETSPHERE SANDBOX SHIPPING LABEL\nTracking: ${req.params.trackingNumber}\nCarrier: SandboxShip Express\nGenerated: ${new Date().toISOString()}\n`
    );
  })
);
