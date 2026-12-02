# MarketSphere — Multi-Vendor Commerce, Inventory & Order Platform

> **Orion LMS Project 04** | Multi-vendor marketplace built with Next.js App Router, Express.js, Python FastAPI, PostgreSQL, Redis + BullMQ, Docker, and GitHub Actions.
> Hosted on GitHub at **`https://github.com/sayan-kundu000/MarketSphere`**.

## Architecture Overview

- **Frontend (`apps/web`, Port `3000`)**: Next.js 15 App Router, React 19, TypeScript, Tailwind CSS, TanStack Query, Zod, Vitest + React Testing Library, and Playwright E2E. Serves the Storefront, Product Details, Cart, Checkout, Order Tracking, Seller Portal, Warehouse Console, Support Desk, and Admin Dashboard, plus proxies `/api/*` and `/api-docs` seamlessly.
- **Core Commerce API (`apps/api`, Port `4000`)**: Express.js + TypeScript modular REST API owning users/RBAC (`customer`, `seller`, `warehouse_operator`, `support_agent`, `admin`), JWT + refresh token rotation/revocation, sellers, catalog, inventory reservations, atomic checkout, payments/shipping webhooks, returns/refunds, settlements, and Swagger UI (`/api-docs`).
- **Async Worker (`apps/worker`)**: BullMQ background workers running reservation TTL expiry sweeps (`FOR UPDATE SKIP LOCKED`), sandbox email delivery, and failed webhook retry recovery.
- **Python Intelligence Engine (`services/engine`, Port `8000`)**: FastAPI + Pydantic v2 microservice handling deterministic promotion & commission calculations, bulk CSV/JSON catalog feed normalization (with SHA-256 deterministic digests), and explainable personalized + cold-start product recommendations.
- **Data Stores**: PostgreSQL (`db/migrations/001..006_*.sql`) as the authoritative system of record + Redis for BullMQ streams and queues.

See detailed Mermaid diagrams in:
- [Architecture Diagram](docs/diagrams/architecture.md)
- [Database ER Diagram](docs/diagrams/er-diagram.md)
- [Concurrency & Checkout Data Flow](docs/diagrams/data-flow.md)
- [All 15 Assessments Matrix & Trade-offs](docs/assessments/ALL_ASSESSMENTS.md)
- [Incident Simulation & RCA Report](docs/incidents/RCA-REPORT.md)
- [Complete 37-Topic / 37-Page Documentation (PDF)](docs/MarketSphere_37_Page_Documentation.pdf)
- [Narrated Website Tour & Architecture Walkthrough (MP4)](docs/MarketSphere_Website_Tour.mp4)

## Quick Start (Local Native Stack — Port 3000)

### Prerequisites
- Node.js `>= 22` & npm `>= 10`
- `uv` Python package manager (`Python >= 3.12`)
- Optional for containerized runs: Docker & Docker Compose

### 1. Configure Environment & Dependencies
```bash
cp .env.example .env
npm install
npm run build --workspace=packages/shared
uv sync --project services/engine --extra dev
```

### 2. Start Everything Locally (Postgres + Redis + FastAPI + Express + Worker + Next.js)
```bash
npm run dev
```
This boots PostgreSQL (`127.0.0.1:5432`), Redis (`127.0.0.1:6379`), Python FastAPI (`http://localhost:8000`), Express API (`http://localhost:4000`), BullMQ Worker, and Next.js (`http://localhost:3000`), automatically running all SQL migrations and seeding synthetic data.

### Demo Accounts (Password: `MarketSphere!2026`)
| Role | Email | Portal |
|---|---|---|
| Customer 1 | `customer@marketsphere.local` | `http://localhost:3000/` |
| Customer 2 | `buyer2@marketsphere.local` | `http://localhost:3000/` |
| Seller (AeroPulse) | `seller@marketsphere.local` | `http://localhost:3000/seller` |
| Seller (LumbarFlow) | `seller2@marketsphere.local` | `http://localhost:3000/seller` |
| Warehouse Operator | `warehouse@marketsphere.local` | `http://localhost:3000/warehouse` |
| Support Agent | `support@marketsphere.local` | `http://localhost:3000/support` |
| Marketplace Admin | `admin@marketsphere.local` | `http://localhost:3000/admin` |

## Testing & Verification Commands
```bash
npm run typecheck          # TypeScript checks across shared, api, worker, web
npm run test:python        # Python FastAPI pytest + HTTPX suite
npm run test:api           # Supertest + PostgreSQL concurrency, webhook, security & refund tests
npm run test:web           # Vitest + React Testing Library UI component tests
npm run test:e2e           # Playwright browser end-to-end suite
npm run test:incidents     # Assessment 15 6-incident simulation & verification
node scripts/backup.mjs    # PostgreSQL pg_dump backup + pg_restore manifest verification
```

## Docker Compose Deployment
```bash
docker compose up --build -d
# Production-like HTTPS reverse proxy & private DB isolation:
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

## Explicitly Sandboxed / Simulated Components
- **Payments (`sandbox_pay`)**: Local deterministic payment intent & HMAC-SHA256 webhook simulator. No real card numbers or real funds are processed.
- **Shipping (`sandbox_ship`)**: Local carrier label generator & HMAC-signed tracking callback simulator.
- **Email (`email_outbox`)**: Persists outbound order/shipment/refund emails to PostgreSQL and delivers via BullMQ worker for safe inspection in `/support`.
- **Object Storage (`/uploads`)**: Local filesystem bucket enforcing extension, MIME, and magic-byte validation (`X-Content-Type-Options: nosniff`).
