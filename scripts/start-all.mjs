import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startRuntimeServices } from './dev-runtime.mjs';

const ROOT = process.cwd();

function waitForHttp(url, timeoutMs = 45_000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const res = await fetch(url);
        if (res.ok || res.status < 500) {
          resolve();
          return;
        }
      } catch {
        // retry
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timed out waiting for ${url}`));
        return;
      }
      setTimeout(check, 400);
    };
    check();
  });
}

function spawnProc(name, bin, args, cwd = ROOT, extraEnv = {}) {
  const proc = spawn(bin, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  proc.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  return proc;
}

async function main() {
  const runtime = await startRuntimeServices();
  const children = [];

  const dbUrl =
    process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/marketsphere';
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

  const pythonExe = path.join(ROOT, 'services', 'engine', '.venv', 'Scripts', 'python.exe');
  const engineProc = spawnProc(
    'engine',
    fs.existsSync(pythonExe) ? pythonExe : 'python',
    ['-m', 'uvicorn', 'marketsphere_engine.main:app', '--host', '127.0.0.1', '--port', '8000'],
    path.join(ROOT, 'services', 'engine'),
    { PYTHONPATH: path.join(ROOT, 'services', 'engine', 'src') }
  );
  children.push(engineProc);
  await waitForHttp('http://127.0.0.1:8000/health');

  const apiProc = spawnProc(
    'api',
    process.execPath,
    [path.join(ROOT, 'apps', 'api', 'dist', 'server.js')],
    path.join(ROOT, 'apps', 'api'),
    {
      DATABASE_URL: dbUrl,
      REDIS_URL: redisUrl,
      PYTHON_ENGINE_URL: 'http://127.0.0.1:8000',
      STORAGE_LOCAL_DIR: path.join(ROOT, 'uploads'),
    }
  );
  children.push(apiProc);
  await waitForHttp('http://127.0.0.1:4000/health');

  const workerProc = spawnProc(
    'worker',
    process.execPath,
    [path.join(ROOT, 'apps', 'worker', 'dist', 'worker.js')],
    path.join(ROOT, 'apps', 'worker'),
    {
      DATABASE_URL: dbUrl,
      REDIS_URL: redisUrl,
    }
  );
  children.push(workerProc);

  const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  const webMode = process.argv.includes('--dev') ? 'dev' : 'start';
  const webProc = spawnProc(
    'web',
    process.execPath,
    [nextBin, webMode, '-p', '3000'],
    path.join(ROOT, 'apps', 'web'),
    {
      API_INTERNAL_URL: 'http://127.0.0.1:4000',
    }
  );
  children.push(webProc);
  await waitForHttp('http://127.0.0.1:3000/');

  console.log('\n======================================================');
  console.log('MarketSphere Live Stack Ready!');
  console.log('Storefront:   http://localhost:3000/');
  console.log('API Swagger:  http://localhost:3000/api-docs');
  console.log('Express API:  http://localhost:4000/health');
  console.log('FastAPI:      http://localhost:8000/docs');
  console.log('======================================================\n');

  const shutdown = async () => {
    for (const c of children) {
      if (!c.killed) c.kill('SIGTERM');
    }
    await runtime.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[start-all] Fatal error:', err);
  process.exit(1);
});
