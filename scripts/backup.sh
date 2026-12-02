#!/usr/bin/env bash
set -euo pipefail

mkdir -p ./backups
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_FILE="./backups/marketsphere-${STAMP}.dump"

echo "[backup] Dumping PostgreSQL database..."
pg_dump -Fc "${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5432/marketsphere}" -f "${BACKUP_FILE}"
pg_restore --list "${BACKUP_FILE}" | grep -E "TABLE DATA|SCHEMA" | head -n 20
echo "[backup] Backup complete and verified: ${BACKUP_FILE}"
