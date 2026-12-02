import path from 'node:path';

function reqEnv(name: string, fallback: string): string {
  const val = process.env[name]?.trim();
  if (val) return val;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return fallback;
}

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  appEnv: process.env.APP_ENV ?? 'local',
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: reqEnv(
    'DATABASE_URL',
    'postgresql://postgres:postgres@127.0.0.1:5432/marketsphere'
  ),
  redisUrl: reqEnv('REDIS_URL', 'redis://127.0.0.1:6379'),
  pythonEngineUrl: process.env.PYTHON_ENGINE_URL ?? 'http://127.0.0.1:8000',
  jwtAccessSecret: reqEnv(
    'JWT_ACCESS_SECRET',
    'dev-only-marketsphere-access-secret-key-min-32'
  ),
  jwtRefreshSecret: reqEnv(
    'JWT_REFRESH_SECRET',
    'dev-only-marketsphere-refresh-secret-key-min-32'
  ),
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
  jwtRefreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS ?? 7),
  paymentWebhookSecret: reqEnv(
    'PAYMENT_WEBHOOK_SECRET',
    'dev-payment-webhook-hmac-secret-marketsphere'
  ),
  shippingWebhookSecret: reqEnv(
    'SHIPPING_WEBHOOK_SECRET',
    'dev-shipping-webhook-hmac-secret-marketsphere'
  ),
  storageLocalDir: path.resolve(process.cwd(), process.env.STORAGE_LOCAL_DIR ?? '../../uploads'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 5 * 1024 * 1024),
  reservationTtlMinutes: Number(process.env.RESERVATION_TTL_MINUTES ?? 15),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000),
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 600),
};
