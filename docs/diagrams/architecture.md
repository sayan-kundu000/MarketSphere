# MarketSphere Architecture Diagram

```mermaid
flowchart LR
  User["Customers / Sellers / Warehouse / Support / Admin"] -->|"HTTPS (TLS 1.3)"| Nginx["Nginx Reverse Proxy\nRate Limiting + Static Cache"]
  Nginx -->|"Port 3000"| Web["Next.js 15 App Router\nReact + Tailwind + TanStack Query"]
  Web -->|"/api/v1/* Rewrite"| Api["Node.js + Express REST API\nJWT RBAC + Zod + Swagger UI"]
  Api -->|"SQL Transactions\nRow Locks (FOR UPDATE)"| Pg[("PostgreSQL 16/19\nSystem of Record")]
  Api -->|"Cache & Job Enqueue"| Redis[("Redis\nStreams + Queues")]
  Api -->|"HTTP + Timeouts/Retries"| Engine["Python 3.12 + FastAPI\nPricing, Feeds & Recommendations"]
  Worker["BullMQ Background Workers\nReservation Expiry, Email, Webhook Retry"] -->|"Poll & Recovery"| Redis
  Worker -->|"Idempotent Updates"| Pg
```

## Service Boundaries & Data Ownership

- **Next.js Frontend (`apps/web`)**: Presentation, URL routing, client caching, and optimistic UI; owns zero authoritative business state.
- **Express API (`apps/api`)**: Authoritative REST API owning auth/RBAC, sellers, catalog, carts, atomic checkout, stock reservations, orders, payments, shipping, returns, refunds, and settlements inside PostgreSQL.
- **BullMQ Worker (`apps/worker`)**: Asynchronous idempotent execution for reservation expiry sweeps, sandbox email outbox delivery, and failed webhook retries.
- **Python FastAPI Engine (`services/engine`)**: Stateless deterministic calculation engine for promotion discounts, commission splits, bulk catalog feed normalization, and explainable product recommendations.
