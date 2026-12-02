import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { DEMO_PASSWORD, runSeed } from '../src/db/seed.js';
import { pool, query } from '../src/db/pool.js';
import { closeRedisAndQueues } from '../src/lib/redis.js';
import { config } from '../src/config.js';
import { createSignedSandboxHeaders } from '../src/services/webhookService.js';
import { sweepExpiredReservations } from '../src/services/inventoryService.js';

const app = createApp();

async function loginAs(email: string) {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: DEMO_PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data as {
    accessToken: string;
    refreshToken: string;
    user: { id: string; email: string; role: string };
  };
}

const VALID_ADDRESS = {
  recipientName: 'Test Buyer',
  line1: '100 Commerce Ave',
  city: 'Austin',
  state: 'TX',
  postalCode: '78701',
  country: 'US',
  phone: '555-0144',
};

describe('MarketSphere Commerce Integration & Capstone Concurrency Suite', () => {
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations();
    await runSeed();
  });

  afterAll(async () => {
    await closeRedisAndQueues();
    await pool.end();
  });

  it('prevents overselling when two customers simultaneously checkout the last 1 unit', async () => {
    // Reset Arctic Silver last-unit SKU stock to exactly on_hand=1, reserved=0
    const lastUnitSku = '66666666-6666-4666-8666-666666666602';
    const whEast = '44444444-4444-4444-8444-444444444401';
    await query(
      `UPDATE stock_levels SET on_hand = 1, reserved = 0 WHERE sku_id = $1 AND warehouse_id = $2`,
      [lastUnitSku, whEast]
    );
    await query(
      `UPDATE stock_levels SET on_hand = 0, reserved = 0 WHERE sku_id = $1 AND warehouse_id <> $2`,
      [lastUnitSku, whEast]
    );

    const c1 = await loginAs('customer@marketsphere.local');
    const c2 = await loginAs('buyer2@marketsphere.local');

    // Clear carts first
    await query('DELETE FROM cart_items');

    // Both add the last 1 unit to their respective carts before checkout
    const add1 = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .send({ skuId: lastUnitSku, quantity: 1 });
    expect(add1.status).toBe(201);

    const add2 = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .send({ skuId: lastUnitSku, quantity: 1 });
    expect(add2.status).toBe(201);

    // Concurrent simultaneous checkout!
    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/v1/checkout')
        .set('Authorization', `Bearer ${c1.accessToken}`)
        .set('Idempotency-Key', `race-c1-${Date.now()}`)
        .send({ shippingAddress: VALID_ADDRESS, paymentSimulationMode: 'auto_approve' }),
      request(app)
        .post('/api/v1/checkout')
        .set('Authorization', `Bearer ${c2.accessToken}`)
        .set('Idempotency-Key', `race-c2-${Date.now()}`)
        .send({ shippingAddress: VALID_ADDRESS, paymentSimulationMode: 'auto_approve' }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const levelCheck = await query<{ on_hand: number; reserved: number }>(
      'SELECT on_hand, reserved FROM stock_levels WHERE sku_id = $1 AND warehouse_id = $2',
      [lastUnitSku, whEast]
    );
    expect(levelCheck.rows[0].on_hand).toBe(0);
    expect(levelCheck.rows[0].reserved).toBe(0);
  });

  it('releases abandoned unpaid reservations when expiry sweep runs', async () => {
    const skuId = '66666666-6666-4666-8666-666666666608';
    const c1 = await loginAs('customer@marketsphere.local');
    await query('DELETE FROM cart_items');

    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .send({ skuId, quantity: 2 });

    const beforeStock = await query<{ reserved: number }>(
      'SELECT SUM(reserved)::int AS reserved FROM stock_levels WHERE sku_id = $1',
      [skuId]
    );

    const chk = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .set('Idempotency-Key', `abandon-${Date.now()}`)
      .send({ shippingAddress: VALID_ADDRESS, paymentSimulationMode: 'require_webhook' });
    expect(chk.status).toBe(201);
    const orderId = chk.body.data.orderId;

    // Backdate reservation expiry to simulate 15m TTL elapsing
    await query(
      `UPDATE stock_reservations SET expires_at = NOW() - INTERVAL '1 minute' WHERE order_id = $1`,
      [orderId]
    );

    const sweep = await sweepExpiredReservations();
    expect(sweep.releasedCount).toBeGreaterThanOrEqual(1);

    const afterStock = await query<{ reserved: number }>(
      'SELECT SUM(reserved)::int AS reserved FROM stock_levels WHERE sku_id = $1',
      [skuId]
    );
    expect(afterStock.rows[0].reserved).toBe(beforeStock.rows[0].reserved);

    const ord = await query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [orderId]);
    expect(ord.rows[0].status).toBe('cancelled');
  });

  it('deduplicates duplicate payment webhooks and rejects invalid signatures', async () => {
    const c1 = await loginAs('customer@marketsphere.local');
    const skuId = '66666666-6666-4666-8666-666666666608';
    await query('DELETE FROM cart_items');
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .send({ skuId, quantity: 1 });

    const chk = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .set('Idempotency-Key', `dup-wh-${Date.now()}`)
      .send({ shippingAddress: VALID_ADDRESS, paymentSimulationMode: 'require_webhook' });
    expect(chk.status).toBe(201);
    const { providerIntentId, totalCents, orderId } = chk.body.data;

    const payload = {
      eventId: `evt_dup_test_${orderId}`,
      eventType: 'payment_intent.succeeded',
      providerIntentId,
      amountCents: totalCents,
    };

    // Invalid signature must fail 401
    const badRes = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('X-Provider-Timestamp', String(Math.floor(Date.now() / 1000)))
      .set('X-Provider-Signature', 'invalid-hex-signature')
      .send(payload);
    expect(badRes.status).toBe(401);

    // Valid signed webhook processed once, second ignored
    const signed = createSignedSandboxHeaders(config.paymentWebhookSecret, payload);
    const first = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('X-Provider-Timestamp', signed.timestamp)
      .set('X-Provider-Signature', signed.signature)
      .set('Content-Type', 'application/json')
      .send(signed.rawBody);
    expect(first.status).toBe(200);
    expect(first.body.data.deduplicated).toBe(false);

    const second = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('X-Provider-Timestamp', signed.timestamp)
      .set('X-Provider-Signature', signed.signature)
      .set('Content-Type', 'application/json')
      .send(signed.rawBody);
    expect(second.status).toBe(200);
    expect(second.body.data.deduplicated).toBe(true);
  });

  it('blocks discount code abuse beyond per_customer_limit', async () => {
    const c2 = await loginAs('buyer2@marketsphere.local');
    const skuId = '66666666-6666-4666-8666-666666666608';
    await query('DELETE FROM cart_items');
    await query(
      `DELETE FROM promotion_redemptions WHERE promotion_id = '77777777-7777-4777-8777-777777777704' AND customer_id = $1`,
      [c2.user.id]
    );
    await query(
      `UPDATE promotions SET redemption_count = (SELECT COUNT(*)::int FROM promotion_redemptions WHERE promotion_id = '77777777-7777-4777-8777-777777777704')
       WHERE id = '77777777-7777-4777-8777-777777777704'`
    );

    // First claim of LIMITED5 (per_customer_limit = 1)
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .send({ skuId, quantity: 1 });
    const first = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .set('Idempotency-Key', `promo1-${Date.now()}`)
      .send({ shippingAddress: VALID_ADDRESS, promoCode: 'LIMITED5', paymentSimulationMode: 'auto_approve' });
    expect(first.status).toBe(201);

    // Second attempt by same customer with LIMITED5 must fail 409
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .send({ skuId, quantity: 1 });
    const second = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .set('Idempotency-Key', `promo2-${Date.now()}`)
      .send({ shippingAddress: VALID_ADDRESS, promoCode: 'LIMITED5', paymentSimulationMode: 'auto_approve' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('PROMO_CUSTOMER_LIMIT_REACHED');
  });

  it('enforces seller isolation and customer order privacy', async () => {
    const seller1 = await loginAs('seller@marketsphere.local');
    const seller2 = await loginAs('seller2@marketsphere.local');
    const c2 = await loginAs('buyer2@marketsphere.local');

    // Seller2 cannot modify Seller1 product
    const s1Prod = '55555555-5555-4555-8555-555555555501';
    const patchRes = await request(app)
      .patch(`/api/v1/seller/products/${s1Prod}`)
      .set('Authorization', `Bearer ${seller2.accessToken}`)
      .send({ title: 'Hijacked Title' });
    expect(patchRes.status).toBe(403);
    expect(patchRes.body.error.code).toBe('SELLER_OWNERSHIP_VIOLATION');

    // Seller1 can read own products
    const listOwn = await request(app)
      .get('/api/v1/seller/products')
      .set('Authorization', `Bearer ${seller1.accessToken}`);
    expect(listOwn.status).toBe(200);

    // Customer2 cannot view Customer1 seeded order
    const privacyRes = await request(app)
      .get('/api/v1/orders/88888888-8888-4888-8888-888888888801')
      .set('Authorization', `Bearer ${c2.accessToken}`);
    expect(privacyRes.status).toBe(403);
  });

  it('blocks duplicate refunds for the same return request', async () => {
    const c1 = await loginAs('customer@marketsphere.local');
    const support = await loginAs('support@marketsphere.local');
    const seededOrderId = '88888888-8888-4888-8888-888888888801';
    const seededItemId = '88888888-8888-4888-8888-888888888821';

    // Clean any test returns on this item if rerun
    await query('DELETE FROM refunds WHERE order_id = $1', [seededOrderId]);
    await query('DELETE FROM returns WHERE order_id = $1', [seededOrderId]);

    const retRes = await request(app)
      .post(`/api/v1/orders/${seededOrderId}/returns`)
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .send({ orderItemId: seededItemId, quantity: 1, reason: 'Testing idempotent return refund flow' });
    expect(retRes.status).toBe(201);
    const returnId = retRes.body.data.id;

    // Issue refund twice (even with different Idempotency-Keys!)
    const ref1 = await request(app)
      .post(`/api/v1/support/returns/${returnId}/refund`)
      .set('Authorization', `Bearer ${support.accessToken}`)
      .set('Idempotency-Key', `ref-a-${Date.now()}`)
      .send({ restockDecision: 'restock' });
    expect(ref1.status).toBe(200);
    expect(ref1.body.data.deduplicated).toBe(false);

    const ref2 = await request(app)
      .post(`/api/v1/support/returns/${returnId}/refund`)
      .set('Authorization', `Bearer ${support.accessToken}`)
      .set('Idempotency-Key', `ref-b-${Date.now()}`)
      .send({ restockDecision: 'restock' });
    expect(ref2.status).toBe(200);
    expect(ref2.body.data.deduplicated).toBe(true);

    const countRes = await query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM refunds WHERE return_id = $1',
      [returnId]
    );
    expect(Number(countRes.rows[0].cnt)).toBe(1);
  });

  it('rejects unsafe uploads and rotates/revokes refresh tokens cleanly', async () => {
    const c1 = await loginAs('customer@marketsphere.local');

    // Spoofed PNG upload without valid PNG magic bytes must be rejected
    const badUpload = await request(app)
      .post('/api/v1/storage/upload')
      .set('Authorization', `Bearer ${c1.accessToken}`)
      .attach('file', Buffer.from('<script>alert(1)</script>'), {
        filename: 'evil.png',
        contentType: 'image/png',
      });
    expect(badUpload.status).toBe(400);
    expect(badUpload.body.error.code).toBe('INVALID_FILE_SIGNATURE');

    // Refresh token rotation and reuse detection
    const r1 = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: c1.refreshToken });
    expect(r1.status).toBe(200);

    // Reusing rotated token must fail 401 and revoke family
    const reuse = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: c1.refreshToken });
    expect(reuse.status).toBe(401);
  });
});
