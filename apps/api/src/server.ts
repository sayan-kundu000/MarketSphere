import { config } from './config.js';
import { createApp } from './app.js';
import { runMigrations } from './db/migrate.js';
import { runSeed } from './db/seed.js';
import { pool } from './db/pool.js';
import { closeRedisAndQueues, redis } from './lib/redis.js';
import { logger } from './lib/logger.js';

async function main() {
  await runMigrations();
  await runSeed();

  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Redis initial connect deferred; continuing');
  }

  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.appEnv }, 'MarketSphere Express API listening');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');
    server.close(async () => {
      await closeRedisAndQueues();
      await pool.end();
      logger.info('API shutdown complete');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal API startup error');
  process.exit(1);
});
