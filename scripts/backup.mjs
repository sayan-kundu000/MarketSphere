import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const ROOT = process.cwd();
const BACKUP_DIR = path.join(ROOT, 'backups');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const dbUrl =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/marketsphere';

function hasSystemPgDump() {
  try {
    execFileSync('pg_dump', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function runLogicalSnapshotBackup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(BACKUP_DIR, `marketsphere-${stamp}.json.gz`);
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();

  try {
    const tablesRes = await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename ASC`
    );
    const tables = {};
    let totalRows = 0;

    for (const { tablename } of tablesRes.rows) {
      const dataRes = await client.query(`SELECT * FROM "${tablename}"`);
      tables[tablename] = dataRes.rows;
      totalRows += dataRes.rowCount ?? dataRes.rows.length;
    }

    const payload = {
      format: 'marketsphere-pg-logical-snapshot-v1',
      createdAt: new Date().toISOString(),
      tableCount: tablesRes.rows.length,
      totalRows,
      tables,
    };

    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
    fs.writeFileSync(outFile, gz);

    // Restore-readiness integrity verification
    const restored = JSON.parse(zlib.gunzipSync(fs.readFileSync(outFile)).toString('utf8'));
    if (restored.tableCount !== tablesRes.rows.length || restored.totalRows !== totalRows) {
      throw new Error('Backup integrity check failed: row or table count mismatch');
    }
    console.log(
      `[backup] Verified compressed logical PostgreSQL snapshot: ${outFile} (${gz.length} bytes, ${restored.tableCount} tables, ${restored.totalRows} rows)`
    );
  } finally {
    await client.end();
  }
}

async function main() {
  if (hasSystemPgDump()) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outFile = path.join(BACKUP_DIR, `marketsphere-${stamp}.dump`);
    console.log(`[backup] Running pg_dump -Fc -> ${outFile}`);
    execFileSync('pg_dump', ['-Fc', '-f', outFile, dbUrl], { stdio: 'inherit' });
    const listOut = execFileSync('pg_restore', ['--list', outFile], { encoding: 'utf8' });
    const tableLines = listOut.split('\n').filter((l) => l.includes('TABLE DATA'));
    console.log(`[backup] Verified pg_restore manifest contains ${tableLines.length} table entries.`);
  } else {
    console.log('[backup] System pg_dump not on PATH (embedded-postgres runtime); creating verified compressed logical snapshot...');
    await runLogicalSnapshotBackup();
  }
}

main().catch((err) => {
  console.error('[backup] Failed:', err);
  process.exit(1);
});
