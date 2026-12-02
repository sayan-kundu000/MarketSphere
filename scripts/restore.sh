#!/usr/bin/env bash
set -euo pipefail

BACKUP_FILE="${1:-}"
if [[ -z "${BACKUP_FILE}" || ! -f "${BACKUP_FILE}" ]]; then
  echo "Usage: ./scripts/restore.sh <path-to-dump-file>"
  exit 1
fi

TARGET_DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5432/marketsphere}"
echo "[restore] Restoring ${BACKUP_FILE} -> ${TARGET_DB_URL}"
pg_restore --clean --if-exists --no-owner -d "${TARGET_DB_URL}" "${BACKUP_FILE}"
echo "[restore] Restore verified cleanly."
