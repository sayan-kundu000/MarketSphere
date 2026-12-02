# MarketSphere Service & Concurrency Data Flow Diagram

```mermaid
sequenceDiagram
  autonumber
  actor C1 as Customer 1
  actor C2 as Customer 2
  participant Web as Next.js Storefront
  participant API as Express Checkout API
  participant Py as FastAPI Pricing Engine
  participant PG as PostgreSQL (stock_levels + orders)
  participant Pay as Payment Sandbox Webhook

  C1->>Web: Click Place Order (Last 1 unit)
  C2->>Web: Click Place Order simultaneously (Last 1 unit)
  C1->>API: POST /api/v1/checkout (Idempotency-Key: K1)
  C2->>API: POST /api/v1/checkout (Idempotency-Key: K2)
  API->>Py: POST /pricing/quote (items + promo)
  Py-->>API: Deterministic cent totals + commissions
  API->>PG: BEGIN + SELECT ... FROM stock_levels WHERE sku_id=... FOR UPDATE
  Note over PG: C1 acquires row lock first; C2 waits cleanly
  PG-->>API: Available = 1 -> UPDATE reserved = reserved + 1, INSERT stock_reservations
  API->>PG: INSERT orders, seller_suborders, order_items, payment_intents + COMMIT
  API-->>C1: 201 Created (Stock reserved for 15 min)
  Note over PG: C2 now reads Available = 0 under FOR UPDATE
  API-->>C2: 409 Conflict INSUFFICIENT_STOCK (Zero overselling!)
  Pay->>API: POST /api/v1/webhooks/payments (HMAC signed, eventId=E1)
  API->>PG: INSERT webhook_events ON CONFLICT DO NOTHING + Commit Reservation
  Pay->>API: Duplicate retry (eventId=E1)
  API-->>Pay: 200 OK { deduplicated: true, status: "duplicate_ignored" }
```
