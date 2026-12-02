import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import yaml from 'js-yaml';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { redis } from './lib/redis.js';
import { errorHandler } from './lib/errors.js';
import { getMetricsSnapshot, requestContext } from './middleware/requestContext.js';
import { globalRateLimiter } from './middleware/rateLimit.js';
import { authRouter } from './routes/auth.js';
import { catalogRouter } from './routes/catalog.js';
import { cartRouter } from './routes/cart.js';
import { checkoutRouter } from './routes/checkout.js';
import { ordersRouter } from './routes/orders.js';
import { sellersRouter } from './routes/sellers.js';
import { warehouseRouter } from './routes/warehouse.js';
import { supportRouter } from './routes/support.js';
import { adminRouter } from './routes/admin.js';
import { webhooksRouter } from './routes/webhooks.js';
import { storageRouter } from './routes/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPENAPI_PATH = path.resolve(__dirname, '../../../docs/api/openapi.yaml');

export function createApp() {
  const app = express();

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );
  app.use(
    cors({
      origin: config.corsOrigin === '*' ? true : [config.corsOrigin, 'http://127.0.0.1:3000'],
      credentials: true,
    })
  );

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(requestContext);
  app.use(globalRateLimiter);

  // Health, readiness, and operational metrics
  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'marketsphere-api', status: 'healthy', env: config.appEnv });
  });

  app.get('/ready', async (_req, res) => {
    const checks: Record<string, string> = { postgres: 'down', redis: 'down', pythonEngine: 'down' };
    let allHealthy = true;

    try {
      await pool.query('SELECT 1');
      checks.postgres = 'up';
    } catch {
      allHealthy = false;
    }

    try {
      if (redis.status === 'wait') await redis.connect();
      const pong = await redis.ping();
      checks.redis = pong === 'PONG' ? 'up' : 'degraded';
    } catch {
      checks.redis = 'down';
    }

    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1500);
      const r = await fetch(`${config.pythonEngineUrl}/health`, { signal: controller.signal });
      clearTimeout(t);
      checks.pythonEngine = r.ok ? 'up' : 'degraded';
    } catch {
      checks.pythonEngine = 'down';
    }

    res.status(allHealthy ? 200 : 503).json({
      ok: allHealthy,
      service: 'marketsphere-api',
      checks,
    });
  });

  app.get('/metrics', (req, res) => {
    res.json({ ok: true, requestId: req.requestId, data: getMetricsSnapshot() });
  });

  // Safe local uploads directory serving (nosniff prevents MIME execution)
  fs.mkdirSync(config.storageLocalDir, { recursive: true });
  app.use(
    '/uploads',
    express.static(config.storageLocalDir, {
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    })
  );

  // OpenAPI & Swagger UI
  const loadSpec = () => {
    if (fs.existsSync(OPENAPI_PATH)) {
      return yaml.load(fs.readFileSync(OPENAPI_PATH, 'utf8')) as Record<string, unknown>;
    }
    return { openapi: '3.0.3', info: { title: 'MarketSphere API', version: '1.0.0' }, paths: {} };
  };

  app.get('/openapi.json', (_req, res) => {
    res.json(loadSpec());
  });
  app.use('/api-docs', swaggerUi.serve, (req: express.Request, res: express.Response, next: express.NextFunction) => {
    return swaggerUi.setup(loadSpec())(req, res, next);
  });

  // Versioned REST API v1
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1', catalogRouter);
  app.use('/api/v1/cart', cartRouter);
  app.use('/api/v1/checkout', checkoutRouter);
  app.use('/api/v1/orders', ordersRouter);
  app.use('/api/v1/seller', sellersRouter);
  app.use('/api/v1/warehouse', warehouseRouter);
  app.use('/api/v1/support', supportRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/webhooks', webhooksRouter);
  app.use('/api/v1/storage', storageRouter);

  app.use((req, res) => {
    res.status(404).json({
      ok: false,
      requestId: req.requestId,
      error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.originalUrl} not found` },
    });
  });

  app.use(errorHandler);
  return app;
}
