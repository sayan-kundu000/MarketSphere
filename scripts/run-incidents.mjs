/**
 * Assessment 15 - Reproducible Marketplace Incident Simulation & Verification Script
 * Verifies all 6 required incident scenarios against live PostgreSQL + Redis + Express API.
 */

import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { DEMO_PASSWORD, runSeed } from '../apps/api/dist/db/seed.js';
import { pool, query } from '../apps/api/dist/db/pool.js';
import { createApp } from '../apps/api/dist/app.js';
import { closeRedisAndQueues } from '../apps/api/dist/lib/redis.js';
import { sweepExpiredReservations } from '../apps/api/dist/services/inventoryService.js';
import { config } from '../apps/api/dist/config.js';
import { createSignedSandboxHeaders } from '../apps/api/dist/services/webhookService.js';

async function main() {
  await runMigrations();
  await runSeed();

  const app = createApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 4099;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(path, opts = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }

  async function login(email) {
    const r = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: DEMO_PASSWORD }),
    });
    return r.body.data.accessToken;
  }

  const addr = {
    recipientName: 'Incident Verifier',
    line1: '100 Resilience Blvd',
    city: 'Seattle',
    state: 'WA',
    postalCode: '98101',
    country: 'US',
    phone: '555-0188',
  };

  const results = [];

  // Incident 1: Simultaneous Last-Unit Overselling Prevention
  {
    const skuId = '66666666-6666-4666-8666-666666666602';
    const whEast = '44444444-4444-4444-8444-444444444401';
    await query('UPDATE stock_levels SET on_hand = 1, reserved = 0 WHERE sku_id = $1 AND warehouse_id = $2', [skuId, whEast]);
    await query('DELETE FROM cart_items');
    const t1 = await login('customer@marketsphere.local');
    const t2 = await login('buyer2@marketsphere.local');
    await api('/api/v1/cart/items', { method: 'POST', headers: { Authorization: `Bearer ${t1}` }, body: JSON.stringify({ skuId, quantity: 1 }) });
    await api('/api/v1/cart/items', { method: 'POST', headers: { Authorization: `Bearer ${t2}` }, body: JSON.stringify({ skuId, quantity: 1 }) });
    const [r1, r2] = await Promise.all([
      api('/api/v1/checkout', { method: 'POST', headers: { Authorization: `Bearer ${t1}`, 'Idempotency-Key': `inc1-a-${Date.now()}` }, body: JSON.stringify({ shippingAddress: addr }) }),
      api('/api/v1/checkout', { method: 'POST', headers: { Authorization: `Bearer ${t2}`, 'Idempotency-Key': `inc1-b-${Date.now()}` }, body: JSON.stringify({ shippingAddress: addr }) }),
    ]);
    const codes = [r1.status, r2.status].sort();
    results.push({ incident: '01-Overselling-Prevention', statuses: codes, passed: codes[0] === 201 && codes[1] === 409 });
  }

  // Incident 2: Stale Stock Release from Abandoned Reservation
  {
    const skuId = '66666666-6666-4666-8666-666666666608';
    await query('DELETE FROM cart_items');
    const t1 = await login('customer@marketsphere.local');
    await api('/api/v1/cart/items', { method: 'POST', headers: { Authorization: `Bearer ${t1}` }, body: JSON.stringify({ skuId, quantity: 3 }) });
    const chk = await api('/api/v1/checkout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${t1}`, 'Idempotency-Key': `inc2-${Date.now()}` },
      body: JSON.stringify({ shippingAddress: addr, paymentSimulationMode: 'require_webhook' }),
    });
    const orderId = chk.body.data.orderId;
    await query(`UPDATE stock_reservations SET expires_at = NOW() - INTERVAL '5 minutes' WHERE order_id = $1`, [orderId]);
    const sweep = await sweepExpiredReservations();
    results.push({ incident: '02-Stale-Stock-Expiry', releasedCount: sweep.releasedCount, passed: sweep.releasedCount >= 1 });
  }

  // Incident 3: Payment/Order Mismatch & Duplicate Payment Webhook
  {
    const skuId = '66666666-6666-4666-8666-666666666608';
    await query('DELETE FROM cart_items');
    const t1 = await login('customer@marketsphere.local');
    await api('/api/v1/cart/items', { method: 'POST', headers: { Authorization: `Bearer ${t1}` }, body: JSON.stringify({ skuId, quantity: 1 }) });
    const chk = await api('/api/v1/checkout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${t1}`, 'Idempotency-Key': `inc3-${Date.now()}` },
      body: JSON.stringify({ shippingAddress: addr, paymentSimulationMode: 'require_webhook' }),
    });
    const payload = {
      eventId: `evt_inc3_${chk.body.data.orderId}`,
      eventType: 'payment_intent.succeeded',
      providerIntentId: chk.body.data.providerIntentId,
      amountCents: chk.body.data.totalCents,
    };
    const signed = createSignedSandboxHeaders(config.paymentWebhookSecret, payload);
    const w1 = await api('/api/v1/webhooks/payments', {
      method: 'POST',
      headers: { 'X-Provider-Timestamp': signed.timestamp, 'X-Provider-Signature': signed.signature },
      body: signed.rawBody,
    });
    const w2 = await api('/api/v1/webhooks/payments', {
      method: 'POST',
      headers: { 'X-Provider-Timestamp': signed.timestamp, 'X-Provider-Signature': signed.signature },
      body: signed.rawBody,
    });
    results.push({
      incident: '03-Payment-Webhook-Deduplication',
      first: w1.body.data.deduplicated,
      second: w2.body.data.deduplicated,
      passed: w1.body.data.deduplicated === false && w2.body.data.deduplicated === true,
    });
  }

  // Incident 4: Catalog Search Index & Latency Verification
  {
    const t0 = performance.now();
    const res = await api('/api/v1/products?q=headphones&inStock=true&sort=rating');
    const elapsedMs = Number((performance.now() - t0).toFixed(2));
    const explain = await query(
      `EXPLAIN (FORMAT JSON)
       SELECT p.id FROM products p
       WHERE to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(p.description,'') || ' ' || coalesce(p.brand,'')) @@ websearch_to_tsquery('english', 'headphones')`
    );
    results.push({
      incident: '04-Search-Index-Performance',
      elapsedMs,
      hits: res.body.data.length,
      planNode: explain.rows[0]['QUERY PLAN'][0].Plan['Node Type'],
      passed: res.status === 200 && elapsedMs < 250,
    });
  }

  // Incident 5: Failed Shipping Callback & Admin DLQ Retry Recovery
  {
    const adminToken = await login('admin@marketsphere.local');
    const whRes = await api('/api/v1/webhooks/sandbox/simulate-shipping', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        trackingNumber: 'TRK-MS-90001',
        status: 'delivered',
        simulateTransientFailure: true,
      }),
    });
    const failedList = await api('/api/v1/admin/failed-jobs', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const targetJob = failedList.body.data.find((j) => j.status === 'failed');
    let retriedStatus = null;
    if (targetJob) {
      const retried = await api(`/api/v1/admin/failed-jobs/${targetJob.id}/retry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      retriedStatus = retried.body.data.status;
    }
    results.push({
      incident: '05-Failed-Shipping-Callback-Recovery',
      simulatedStatus: whRes.status,
      retriedStatus,
      passed: whRes.status === 502 && retriedStatus === 'retried',
    });
  }

  // Incident 6: Duplicate Refund Prevention
  {
    const supportToken = await login('support@marketsphere.local');
    const c1Token = await login('customer@marketsphere.local');
    const seededOrderId = '88888888-8888-4888-8888-888888888801';
    const seededItemId = '88888888-8888-4888-8888-888888888821';
    await query('DELETE FROM refunds WHERE order_id = $1', [seededOrderId]);
    await query('DELETE FROM returns WHERE order_id = $1', [seededOrderId]);

    const ret = await api(`/api/v1/orders/${seededOrderId}/returns`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c1Token}` },
      body: JSON.stringify({ orderItemId: seededItemId, quantity: 1, reason: 'Incident 6 duplicate refund guard test' }),
    });
    const returnId = ret.body.data.id;
    const [rf1, rf2] = await Promise.all([
      api(`/api/v1/support/returns/${returnId}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${supportToken}`, 'Idempotency-Key': `inc6-a-${Date.now()}` },
        body: JSON.stringify({ restockDecision: 'restock' }),
      }),
      api(`/api/v1/support/returns/${returnId}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${supportToken}`, 'Idempotency-Key': `inc6-b-${Date.now()}` },
        body: JSON.stringify({ restockDecision: 'restock' }),
      }),
    ]);
    const cnt = await query('SELECT COUNT(*)::int AS cnt FROM refunds WHERE return_id = $1', [returnId]);
    results.push({
      incident: '06-Duplicate-Refund-Guard',
      refundRows: cnt.rows[0].cnt,
      statuses: [rf1.status, rf2.status],
      passed: cnt.rows[0].cnt === 1,
    });
  }

  console.log('\n=== MARKETSPHERE ASSESSMENT 15 INCIDENT VERIFICATION ===');
  console.table(results);

  const allPassed = results.every((r) => r.passed);
  await new Promise((resolve) => server.close(resolve));
  await closeRedisAndQueues();
  await pool.end();
  if (!allPassed) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await closeRedisAndQueues().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(1);
});
