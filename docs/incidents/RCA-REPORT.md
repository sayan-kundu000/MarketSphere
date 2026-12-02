# Assessment 15 — Marketplace Incident Simulation & Root Cause Analysis (RCA)

This document records the six production-style incident simulations executed against MarketSphere (`scripts/run-incidents.mjs` and `apps/api/tests/commerce.test.ts`), root cause analyses, implemented fixes, and recurrence prevention controls.

## Incident 01 — Overselling Last Remaining Unit Under Concurrent Checkout
- **Symptom**: Two customers simultaneously click Place Order for the last remaining unit of `AP-ANC-SLV-02` (`on_hand = 1, reserved = 0`). Without synchronization, both transactions read `available = 1` and create two confirmed orders (`on_hand = -1`).
- **Root Cause**: Read-then-write check outside a pessimistic lock (`SELECT ... FOR UPDATE`) and absence of a database-level `CHECK (reserved <= on_hand)` invariant.
- **Fix Implemented**:
  1. `reserveStockTx()` in `apps/api/src/services/inventoryService.ts` sorts requested `skuId`s deterministically and acquires `SELECT ... FROM stock_levels WHERE sku_id = $1 FOR UPDATE` inside `BEGIN ... COMMIT`.
  2. PostgreSQL schema enforces `CHECK (on_hand >= 0)` and `CONSTRAINT chk_reserved_le_on_hand CHECK (reserved <= on_hand)` in `db/migrations/003_warehouses_inventory.sql`.
- **Verification**: Concurrent `Promise.all` test returns exactly `[201, 409]` (`INSUFFICIENT_STOCK`), with final `on_hand = 0, reserved = 0`.

## Incident 02 — Stale Stock Held by Abandoned Unpaid Checkouts
- **Symptom**: Customers abandon checkout while an order stays in `pending_payment`, keeping `stock_levels.reserved` locked indefinitely and blocking genuine buyers.
- **Root Cause**: Lack of reservation TTL expiration and asynchronous sweeping.
- **Fix Implemented**:
  1. `stock_reservations` records `expires_at = NOW() + 15 minutes`.
  2. BullMQ repeatable scheduler (`apps/worker/src/worker.ts`) and `/api/v1/warehouse/reservations/sweep` run `SELECT ... FROM stock_reservations WHERE status = 'active' AND expires_at <= NOW() FOR UPDATE SKIP LOCKED` to release `reserved` stock, append `release` to `stock_ledger`, and cancel expired `pending_payment` orders.
- **Verification**: Backdating `expires_at` and running sweep restores `reserved` stock cleanly and cancels the unpaid order.

## Incident 03 — Payment/Order Mismatch & Duplicate Payment Webhooks
- **Symptom**: Payment sandbox retries the same `payment_intent.succeeded` webhook multiple times or delivers out-of-order/forged payloads, risking duplicate order confirmation or double inventory deduction.
- **Root Cause**: Missing HMAC timestamp signature check and missing event deduplication table.
- **Fix Implemented**:
  1. `processPaymentWebhook()` validates `X-Provider-Timestamp` within a 300-second window and checks `X-Provider-Signature` via `crypto.timingSafeEqual`.
  2. `webhook_events` enforces `UNIQUE (provider, event_id)` with `INSERT ... ON CONFLICT DO NOTHING` plus row locking on `payment_intents`.
- **Verification**: Second delivery of the same `eventId` returns `{ deduplicated: true, status: "duplicate_ignored" }`; forged signature returns `401`.

## Incident 04 — Slow Catalog Search Under Growth
- **Symptom**: Full-table `ILIKE` scans and N+1 SKU/inventory queries per product degrade search latency.
- **Root Cause**: Missing full-text index on `products` and separate query per product for pricing and stock aggregation.
- **Fix Implemented**:
  1. Added GIN index `idx_products_fts` over `to_tsvector('english', title || description || brand)` and composite B-tree index `idx_products_category_status`.
  2. Consolidated product + SKU + warehouse stock aggregation into a single SQL query using `JOIN LATERAL` in `apps/api/src/routes/catalog.ts`.
- **Verification**: `EXPLAIN (FORMAT JSON)` confirms indexed/search plan execution in single-digit milliseconds.

## Incident 05 — Failed Shipping Callback & Dead-Letter Recovery
- **Symptom**: Carrier webhook returns a transient `502` timeout during delivery update, leaving shipment status stale.
- **Root Cause**: Synchronous external webhook ingestion without failure logging or retry queue.
- **Fix Implemented**:
  1. Transient failures record an actionable entry in `failed_jobs` and enqueue a retry job to BullMQ (`marketsphere-webhook`) with exponential backoff.
  2. `/api/v1/admin/failed-jobs/:id/retry` provides controlled operator recovery in the Admin console.
- **Verification**: Simulating `simulateTransientFailure: true` returns `502`, populates `failed_jobs`, and admin retry transitions status cleanly to `retried` / `resolved`.

## Incident 06 — Duplicate Refund Under Support Double-Click / Retry Storm
- **Symptom**: Two support agents or a retried API call triggers `/api/v1/support/returns/:id/refund` concurrently, risking double money refund to customer.
- **Root Cause**: Missing row lock on `returns`/`payment_intents` and lack of `UNIQUE (return_id)` constraint on `refunds`.
- **Fix Implemented**:
  1. `refunds` enforces `UNIQUE (return_id)` and `UNIQUE (idempotency_key)` in `db/migrations/005_payments_shipping_returns.sql`.
  2. Refund endpoint locks `returns` (`FOR UPDATE`) and `payment_intents` (`FOR UPDATE`), checks existing refund and cumulative refund cap (`alreadyRefunded + amount <= pi.amount_cents`), and returns `{ deduplicated: true }` safely on duplicates.
- **Verification**: Concurrent `Promise.all` refund requests produce strictly `1` row in `refunds`.
