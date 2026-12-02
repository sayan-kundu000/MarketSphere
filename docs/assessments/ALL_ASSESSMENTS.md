# MarketSphere — Assessment 01–15 Implementation & Verification Matrix

| Assessment | Title | Key Implementation Artifacts | Automated Verification |
|---|---|---|---|
| **01** | Marketplace storefront and seller UI | `apps/web/src/app/page.tsx`, `products/[slug]`, `cart`, `checkout`, `orders`, `seller`, `warehouse`, `support`, `admin` | `apps/web/tests/storefront.test.tsx` + `e2e/marketplace.spec.ts` |
| **02** | Commerce backend APIs | `apps/api/src/routes/*.ts`, `packages/shared/src/index.ts` state machine transitions | `apps/api/tests/commerce.test.ts` |
| **03** | Commerce database model | `db/migrations/001..006_*.sql`, `apps/api/src/db/migrate.ts`, `seed.ts` | PostgreSQL `CHECK` & `UNIQUE` invariants verified in integration tests |
| **04** | Marketplace security | `apps/api/src/middleware/auth.ts`, `rateLimit.ts`, `routes/storage.ts`, `lib/crypto.ts` | Seller isolation, order privacy, upload magic-byte & token reuse tests |
| **05** | Python pricing and feed engine | `services/engine/src/marketsphere_engine/pricing.py`, `feeds.py`, `scripts/benchmark_feeds.py` | `services/engine/tests/test_pricing_feeds.py` (pytest + HTTPX) |
| **06** | FastAPI recommendation service | `services/engine/src/marketsphere_engine/recommendations.py`, `apps/api/src/routes/catalog.ts` | `services/engine/tests/test_recommendations.py` |
| **07** | Inventory reservation engine | `apps/api/src/services/inventoryService.ts`, `apps/worker/src/worker.ts` | Concurrent last-unit race & expiry sweep tests |
| **08** | Commerce third-party integrations | `apps/api/src/services/webhookService.ts`, `routes/webhooks.ts`, `routes/storage.ts` | HMAC signature, replay window, event deduplication & email outbox tests |
| **09** | Docker marketplace environment | `docker-compose.yml`, `docker-compose.staging.yml`, `docker-compose.prod.yml`, service `Dockerfile`s | Internal `backend_net`, volumes, healthchecks, `.env.example` |
| **10** | Git collaboration and reviews | `.github/PULL_REQUEST_TEMPLATE.md`, `.github/CODEOWNERS`, feature branch commit history | Meaningful branch & merge commits on `sayan-kundu000/MarketSphere` |
| **11** | Marketplace CI/CD | `.github/workflows/ci.yml`, `.github/workflows/cd.yml` | Lint, typecheck, pytest, Vitest, Docker builds, staging & rollback gates |
| **12** | Commerce test suite | `apps/api/tests/commerce.test.ts`, `services/engine/tests/*.py`, `apps/web/tests/*.tsx`, `e2e/` | Executed locally against live PostgreSQL + Redis |
| **13** | Marketplace API documentation | `docs/api/openapi.yaml`, `docs/api/MarketSphere.postman_collection.json`, `/api-docs` Swagger UI | Live interactive Swagger UI at `http://localhost:3000/api-docs` |
| **14** | Marketplace deployment | `infra/nginx/nginx.conf`, `docker-compose.prod.yml`, `scripts/backup.mjs`, `backup.sh`, `restore.sh` | Verified `pg_dump` + `pg_restore --list` archive integrity |
| **15** | Marketplace incident simulation | `scripts/run-incidents.mjs`, `docs/incidents/RCA-REPORT.md` | All 6 incidents simulated, diagnosed, fixed, and verified passing |

## Key Design Decisions & Trade-Offs (Section 5 & Section 11)
1. **Explicit `pg` SQL Pool & Repository Transactions over Heavy ORM**: Chose `node-postgres` (`pg`) with numbered transactional SQL migrations (`db/migrations/*.sql`) instead of Prisma/TypeORM so critical inventory locking (`SELECT ... FOR UPDATE`, `FOR UPDATE SKIP LOCKED`, sorted lock order) and `JOIN LATERAL` aggregations stay completely transparent and free of ORM query surprises.
2. **Integer Minor Units (`cents` & `bps`) + Python `Decimal`**: All prices, discounts, taxes, commissions, and refunds are stored in integer cents and basis points (`10000 bps = 100%`) and allocated using largest-remainder integer math in Python so financial totals balance to the exact cent.
3. **Sandboxed Integrations (Explicitly Identified)**: Payment processing (`sandbox_pay`), carrier shipping labels/callbacks (`sandbox_ship`), email notifications (`email_outbox` + BullMQ worker), and object storage (`/uploads` + magic-byte checks) are deterministic local sandboxes built for safe educational testing with synthetic data — zero real financial or PII credentials are stored or transmitted.
4. **Local Native Runtime Parity**: On Windows hosts without Docker, `scripts/dev-runtime.mjs` starts a real local PostgreSQL cluster (`embedded-postgres`) and native Redis (`redis-server.exe`) so all SQL locks, BullMQ streams, and APIs execute identically to the Docker Compose production topology.
