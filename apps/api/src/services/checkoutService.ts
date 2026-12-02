import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { withTransaction } from '../db/pool.js';
import { sha256 } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { callEnginePricingQuote, type EnginePromotionInput } from './engineClient.js';
import { reserveStockTx } from './inventoryService.js';
import { createSignedSandboxHeaders, processPaymentWebhook } from './webhookService.js';

export interface CheckoutInput {
  customerId: string;
  idempotencyKey: string;
  shippingAddress: Record<string, string | undefined>;
  promoCode?: string | null;
  paymentSimulationMode:
    | 'auto_approve'
    | 'require_webhook'
    | 'decline'
    | 'duplicate_webhook_test';
}

export async function executeCheckout(input: CheckoutInput) {
  const requestHash = sha256(JSON.stringify({
    customerId: input.customerId,
    shippingAddress: input.shippingAddress,
    promoCode: input.promoCode ?? null,
    mode: input.paymentSimulationMode,
  }));

  // Step 1: Transactionally reserve stock, validate promo limits, and persist order + payment intent
  const created = await withTransaction(async (client) => {
    // Check idempotency key first
    const idemRes = await client.query<{
      request_hash: string;
      response_status: number;
      response_body: unknown;
    }>(
      'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key = $1',
      [`checkout:${input.customerId}:${input.idempotencyKey}`]
    );
    if (idemRes.rowCount && idemRes.rows[0]) {
      const existing = idemRes.rows[0];
      if (existing.request_hash !== requestHash) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_REUSED_DIFFERENT_PAYLOAD',
          'Idempotency-Key was already used with a different checkout payload'
        );
      }
      return { replayed: true, statusCode: existing.response_status, body: existing.response_body };
    }

    // Load cart items
    const cartRes = await client.query<{
      cart_id: string;
      sku_id: string;
      quantity: number;
      sku_code: string;
      variant_name: string;
      price_cents: number;
      product_id: string;
      product_title: string;
      seller_id: string;
      seller_commission_bps: number;
      onboarding_status: string;
      category_slug: string;
      category_commission_bps: number;
    }>(
      `SELECT
         c.id AS cart_id,
         ci.sku_id,
         ci.quantity,
         s.sku_code,
         s.variant_name,
         s.price_cents,
         p.id AS product_id,
         p.title AS product_title,
         p.seller_id,
         sel.commission_rate_bps AS seller_commission_bps,
         sel.onboarding_status,
         cat.slug AS category_slug,
         cat.commission_rate_bps AS category_commission_bps
       FROM carts c
       JOIN cart_items ci ON ci.cart_id = c.id
       JOIN product_skus s ON s.id = ci.sku_id
       JOIN products p ON p.id = s.product_id
       JOIN sellers sel ON sel.id = p.seller_id
       JOIN categories cat ON cat.id = p.category_id
       WHERE c.customer_id = $1 AND s.is_active = TRUE AND p.status = 'active'
       ORDER BY ci.sku_id ASC`,
      [input.customerId]
    );

    if (cartRes.rowCount === 0) {
      throw new AppError(400, 'EMPTY_CART', 'Your shopping cart is empty');
    }

    const cartId = cartRes.rows[0].cart_id;
    for (const row of cartRes.rows) {
      if (row.onboarding_status !== 'approved') {
        throw new AppError(
          400,
          'SELLER_NOT_APPROVED',
          `Seller for SKU ${row.sku_code} is not currently approved for checkout`
        );
      }
    }

    // Promo validation + abuse prevention (FOR UPDATE row lock on promotion!)
    let promoId: string | null = null;
    let promoInput: EnginePromotionInput | null = null;
    if (input.promoCode) {
      const code = input.promoCode.trim().toUpperCase();
      const promoRes = await client.query<{
        id: string;
        code: string;
        rule_type: 'percentage' | 'fixed_cents' | 'category_percentage';
        value: number;
        min_order_cents: number;
        max_discount_cents: number | null;
        category_slug: string | null;
        max_redemptions: number | null;
        redemption_count: number;
        per_customer_limit: number;
        is_active: boolean;
        starts_at: Date;
        ends_at: Date;
      }>(
        `SELECT pr.*, cat.slug AS category_slug
         FROM promotions pr
         LEFT JOIN categories cat ON cat.id = pr.category_id
         WHERE pr.code = $1
         FOR UPDATE OF pr`,
        [code]
      );
      const promo = promoRes.rows[0];
      if (!promo || !promo.is_active) {
        throw new AppError(400, 'INVALID_PROMO_CODE', `Promotion code '${code}' is invalid or inactive`);
      }
      const now = new Date();
      if (now < new Date(promo.starts_at) || now > new Date(promo.ends_at)) {
        throw new AppError(400, 'PROMO_EXPIRED', `Promotion code '${code}' is outside its active date window`);
      }
      if (promo.max_redemptions !== null && promo.redemption_count >= promo.max_redemptions) {
        throw new AppError(409, 'PROMO_LIMIT_REACHED', `Promotion code '${code}' has reached its maximum global redemptions`);
      }
      const userRedemptions = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM promotion_redemptions
         WHERE promotion_id = $1 AND customer_id = $2`,
        [promo.id, input.customerId]
      );
      if (Number(userRedemptions.rows[0]?.cnt ?? 0) >= promo.per_customer_limit) {
        throw new AppError(
          409,
          'PROMO_CUSTOMER_LIMIT_REACHED',
          `You have already claimed promotion '${code}' the maximum number of times`
        );
      }
      promoId = promo.id;
      promoInput = {
        code: promo.code,
        rule_type: promo.rule_type,
        value: promo.value,
        min_order_cents: promo.min_order_cents,
        max_discount_cents: promo.max_discount_cents,
        category_slug: promo.category_slug,
      };
    }

    // Call Python FastAPI Pricing & Commission Engine
    const quote = await callEnginePricingQuote(
      cartRes.rows.map((r) => ({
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

    if (promoInput && !quote.promo_applied) {
      throw new AppError(
        400,
        'PROMO_CRITERIA_NOT_MET',
        quote.promo_reason ?? 'Promotion criteria not met for cart items'
      );
    }

    const orderId = uuidv4();
    const orderNumber = `MS-${new Date().getFullYear()}-${orderId.slice(0, 8).toUpperCase()}`;

    // Atomically lock and reserve stock across warehouses (prevents simultaneous overselling!)
    const allocations = await reserveStockTx(
      client,
      cartRes.rows.map((r) => ({ skuId: r.sku_id, quantity: r.quantity })),
      orderId,
      input.customerId,
      input.idempotencyKey,
      config.reservationTtlMinutes
    );

    await client.query(
      `INSERT INTO orders
         (id, order_number, customer_id, status, subtotal_cents, discount_cents, shipping_cents, tax_cents, total_cents, promo_code, shipping_address, idempotency_key)
       VALUES ($1, $2, $3, 'pending_payment', $4, $5, $6, $7, $8, $9, $10::jsonb, $11)`,
      [
        orderId,
        orderNumber,
        input.customerId,
        quote.subtotal_cents,
        quote.discount_cents,
        quote.shipping_cents,
        quote.tax_cents,
        quote.total_cents,
        quote.promo_applied ? promoInput?.code ?? null : null,
        JSON.stringify(input.shippingAddress),
        `${input.customerId}:${input.idempotencyKey}`,
      ]
    );

    if (promoId && quote.promo_applied) {
      await client.query(
        `UPDATE promotions SET redemption_count = redemption_count + 1 WHERE id = $1`,
        [promoId]
      );
      await client.query(
        `INSERT INTO promotion_redemptions (promotion_id, customer_id, order_id, discount_cents)
         VALUES ($1, $2, $3, $4)`,
        [promoId, input.customerId, orderId, quote.discount_cents]
      );
    }

    // Create seller suborders & order items
    const suborderBySeller = new Map<string, string>();
    let sellerIdx = 1;
    for (const sb of quote.seller_breakdown) {
      const subId = uuidv4();
      const subNumber = `${orderNumber}-S${sellerIdx++}`;
      suborderBySeller.set(sb.seller_id, subId);
      await client.query(
        `INSERT INTO seller_suborders
           (id, order_id, seller_id, suborder_number, status, subtotal_cents, discount_cents, commission_cents, net_seller_cents)
         VALUES ($1, $2, $3, $4, 'pending_payment', $5, $6, $7, $8)`,
        [
          subId,
          orderId,
          sb.seller_id,
          subNumber,
          sb.gross_cents,
          sb.discount_cents,
          sb.commission_cents,
          sb.net_seller_cents,
        ]
      );
    }

    const rowBySku = new Map(cartRes.rows.map((r) => [r.sku_id, r]));
    const pricedBySkuCode = new Map(quote.items.map((i) => [i.sku_code, i]));
    const warehouseBySku = new Map<string, string>();
    for (const al of allocations) {
      if (!warehouseBySku.has(al.skuId)) {
        warehouseBySku.set(al.skuId, al.warehouseId);
      }
    }

    for (const r of cartRes.rows) {
      const priced = pricedBySkuCode.get(r.sku_code)!;
      const whId = warehouseBySku.get(r.sku_id)!;
      const subId = suborderBySeller.get(r.seller_id)!;
      await client.query(
        `INSERT INTO order_items
           (order_id, suborder_id, seller_id, sku_id, warehouse_id, product_title, variant_name, sku_code, quantity, unit_price_cents, discount_cents, commission_cents, net_seller_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          orderId,
          subId,
          r.seller_id,
          r.sku_id,
          whId,
          r.product_title,
          r.variant_name,
          r.sku_code,
          r.quantity,
          r.price_cents,
          priced.discount_cents,
          priced.commission_cents,
          priced.net_seller_cents,
        ]
      );
      // Record purchase/checkout intent telemetry
      await client.query(
        `INSERT INTO browsing_events (customer_id, session_id, product_id, event_type, weight)
         VALUES ($1, 'checkout', $2, 'purchase', 6.0)`,
        [input.customerId, r.product_id]
      );
    }

    const providerIntentId = `pi_sandbox_${orderId.replace(/-/g, '').slice(0, 16)}`;
    await client.query(
      `INSERT INTO payment_intents
         (order_id, provider, provider_intent_id, amount_cents, status, client_secret_masked, idempotency_key)
       VALUES ($1, 'sandbox_pay', $2, $3, 'requires_payment', $4, $5)`,
      [
        orderId,
        providerIntentId,
        quote.total_cents,
        `pi_sec_****${providerIntentId.slice(-6)}`,
        `pi:${input.customerId}:${input.idempotencyKey}`,
      ]
    );

    await client.query(
      `INSERT INTO order_events (order_id, event_type, to_status, actor_id, notes)
       VALUES ($1, 'order_created', 'pending_payment', $2, $3)`,
      [orderId, input.customerId, `Reserved ${allocations.length} warehouse allocation(s)`]
    );

    // Clear customer cart
    await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
    await client.query('UPDATE carts SET promo_code = NULL, updated_at = NOW() WHERE id = $1', [cartId]);

    const responseBody = {
      orderId,
      orderNumber,
      status: 'pending_payment',
      providerIntentId,
      subtotalCents: quote.subtotal_cents,
      discountCents: quote.discount_cents,
      taxCents: quote.tax_cents,
      shippingCents: quote.shipping_cents,
      totalCents: quote.total_cents,
      reservationExpiresInMinutes: config.reservationTtlMinutes,
    };

    await client.query(
      `INSERT INTO idempotency_keys (key, scope, user_id, request_hash, response_status, response_body)
       VALUES ($1, 'checkout', $2, $3, 201, $4::jsonb)`,
      [`checkout:${input.customerId}:${input.idempotencyKey}`, input.customerId, requestHash, JSON.stringify(responseBody)]
    );

    return { replayed: false, statusCode: 201, body: responseBody };
  });

  if (created.replayed) {
    return created;
  }

  const body = created.body as {
    orderId: string;
    orderNumber: string;
    status: string;
    providerIntentId: string;
    totalCents: number;
  };

  // Step 2: Simulate sandbox payment webhook flow outside checkout reservation TX
  if (
    input.paymentSimulationMode === 'auto_approve' ||
    input.paymentSimulationMode === 'duplicate_webhook_test'
  ) {
    const eventId = `evt_pay_${body.providerIntentId}`;
    const payload = {
      eventId,
      eventType: 'payment_intent.succeeded' as const,
      providerIntentId: body.providerIntentId,
      amountCents: body.totalCents,
    };
    const signed = createSignedSandboxHeaders(config.paymentWebhookSecret, payload);
    const w1 = await processPaymentWebhook({
      ...payload,
      timestamp: signed.timestamp,
      signature: signed.signature,
      rawBody: signed.rawBody,
      payload,
    });

    let duplicateResult = null;
    if (input.paymentSimulationMode === 'duplicate_webhook_test') {
      duplicateResult = await processPaymentWebhook({
        ...payload,
        timestamp: signed.timestamp,
        signature: signed.signature,
        rawBody: signed.rawBody,
        payload,
      });
    }

    return {
      replayed: false,
      statusCode: 201,
      body: {
        ...body,
        status: 'confirmed',
        webhookResult: w1,
        ...(duplicateResult ? { duplicateWebhookResult: duplicateResult } : {}),
      },
    };
  }

  if (input.paymentSimulationMode === 'decline') {
    const eventId = `evt_pay_fail_${body.providerIntentId}`;
    const payload = {
      eventId,
      eventType: 'payment_intent.failed' as const,
      providerIntentId: body.providerIntentId,
      failureReason: 'Simulated card insufficient funds',
    };
    const signed = createSignedSandboxHeaders(config.paymentWebhookSecret, payload);
    const wFail = await processPaymentWebhook({
      ...payload,
      timestamp: signed.timestamp,
      signature: signed.signature,
      rawBody: signed.rawBody,
      payload,
    });
    return {
      replayed: false,
      statusCode: 201,
      body: {
        ...body,
        status: 'cancelled',
        webhookResult: wFail,
      },
    };
  }

  return created;
}
