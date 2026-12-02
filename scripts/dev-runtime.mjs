import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const ROOT = process.cwd();
const PG_DIR = path.join(ROOT, '.runtime', 'pgdata');
const REDIS_DIR = path.join(ROOT, '.runtime', 'redis-data');
const REDIS_BIN = path.join(ROOT, '.runtime', 'redis-msvc', 'redis-server.exe');

function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.setTimeout(500);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function ensureDatabaseExists() {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
    database: 'postgres',
  });
  await client.connect();
  const dbName = process.env.PGDATABASE || 'marketsphere';
  const res = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (res.rowCount === 0) {
    await client.query(
      `CREATE DATABASE ${dbName} WITH ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`
    );
    console.log(`[runtime] Created UTF8 PostgreSQL database '${dbName}'`);
  }
  await client.end();
}

export async function startRuntimeServices() {
  fs.mkdirSync(PG_DIR, { recursive: true });
  fs.mkdirSync(REDIS_DIR, { recursive: true });

  let pgInstance = null;
  let redisProc = null;

  const pgPort = Number(process.env.PGPORT || 5432);
  if (!(await isPortOpen(pgPort))) {
    const isInitialized = fs.existsSync(path.join(PG_DIR, 'PG_VERSION'));
    pgInstance = new EmbeddedPostgres({
      databaseDir: PG_DIR,
      user: process.env.PGUSER || 'postgres',
      password: process.env.PGPASSWORD || 'postgres',
      port: pgPort,
      persistent: true,
    });
    if (!isInitialized) {
      console.log('[runtime] Initializing PostgreSQL cluster in .runtime/pgdata ...');
      await pgInstance.initialise();
    }
    console.log(`[runtime] Starting PostgreSQL on 127.0.0.1:${pgPort} ...`);
    await pgInstance.start();
    await ensureDatabaseExists();
    console.log('[runtime] PostgreSQL ready.');
  } else {
    console.log(`[runtime] PostgreSQL already listening on 127.0.0.1:${pgPort}`);
    await ensureDatabaseExists();
  }

  const redisPort = 6379;
  if (!(await isPortOpen(redisPort))) {
    if (!fs.existsSync(REDIS_BIN)) {
      throw new Error(`Portable Redis binary missing at ${REDIS_BIN}`);
    }
    console.log(`[runtime] Starting Redis on 127.0.0.1:${redisPort} ...`);
    redisProc = spawn(
      REDIS_BIN,
      ['--port', String(redisPort), '--dir', REDIS_DIR, '--save', '60', '1'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    redisProc.stdout.on('data', (chunk) => {
      const msg = chunk.toString();
      if (msg.includes('Ready to accept connections')) {
        console.log('[runtime] Redis ready.');
      }
    });
    redisProc.stderr.on('data', (chunk) => {
      console.error('[redis]', chunk.toString().trim());
    });
    for (let i = 0; i < 30; i += 1) {
      if (await isPortOpen(redisPort)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  } else {
    console.log(`[runtime] Redis already listening on 127.0.0.1:${redisPort}`);
  }

  const stop = async () => {
    console.log('[runtime] Stopping local Postgres and Redis...');
    if (redisProc && !redisProc.killed) {
      redisProc.kill('SIGTERM');
    }
    if (pgInstance) {
      await pgInstance.stop();
    }
  };

  return { stop };
}

if (process.argv[1] && process.argv[1].endsWith('dev-runtime.mjs')) {
  startRuntimeServices()
    .then(({ stop }) => {
      const shutdown = async () => {
        await stop();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      if (process.argv.includes('--check-only')) {
        shutdown();
      }
    })
    .catch((err) => {
      console.error('[runtime] Fatal startup error:', err);
      process.exit(1);
    });
}
