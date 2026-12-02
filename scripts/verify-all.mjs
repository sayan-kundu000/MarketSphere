import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { startRuntimeServices } from './dev-runtime.mjs';

const ROOT = process.cwd();

function waitForHttp(url, timeoutMs = 30_000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve();
      } catch {
        // retry
      }
      if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for ${url}`));
      setTimeout(check, 400);
    };
    check();
  });
}

function runNodeScript(args, extraEnv = {}) {
  console.log(`\n>>> Running: node ${args.join(' ')}`);
  execFileSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
  });
}

async function main() {
  const runtime = await startRuntimeServices();
  const pythonExe = path.join(ROOT, 'services', 'engine', '.venv', 'Scripts', 'python.exe');
  const engineProc = spawn(
    fs.existsSync(pythonExe) ? pythonExe : 'python',
    ['-m', 'uvicorn', 'marketsphere_engine.main:app', '--host', '127.0.0.1', '--port', '8000'],
    {
      cwd: path.join(ROOT, 'services', 'engine'),
      env: { ...process.env, PYTHONPATH: path.join(ROOT, 'services', 'engine', 'src') },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  try {
    await waitForHttp('http://127.0.0.1:8000/health');
    console.log('[verify] Python FastAPI engine healthy on :8000');

    const dbEnv = {
      DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/marketsphere',
      REDIS_URL: 'redis://127.0.0.1:6379',
      PYTHON_ENGINE_URL: 'http://127.0.0.1:8000',
    };

    runNodeScript(['./node_modules/vitest/vitest.mjs', 'run', '--root', 'apps/api'], dbEnv);
    runNodeScript(['scripts/run-incidents.mjs'], dbEnv);
    runNodeScript(['scripts/backup.mjs'], dbEnv);

    console.log('\n[verify] ALL API INTEGRATION, INCIDENT SIMULATIONS, AND BACKUP VERIFICATIONS PASSED!');
  } finally {
    if (!engineProc.killed) engineProc.kill('SIGTERM');
    await runtime.stop();
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('[verify] Verification failed:', err);
  process.exit(1);
});
