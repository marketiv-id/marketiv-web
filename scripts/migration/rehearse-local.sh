#!/usr/bin/env bash
# Gladi LOKAL end-to-end di Postgres lokal (local-pg): fixture -> import-users -> transform-load -> copy-storage -> reconcile.
# FROM_BACKUP=<folder backup_marketiv> memakai backup prod (import-backup.ts) sebagai ganti fixture. Mencatat durasi tiap skrip. Tidak menyentuh jaringan eksternal. Pemakaian:
#   ./rehearse-local.sh <label> [--anomalies] [--synthetic-ledger --scale N] [--reset] [--rerun <run-dir>]
set -uo pipefail
umask 077
cd "$(dirname "$0")"
export PATH="$HOME/.brew/bin:$HOME/.brew/opt/postgresql@17/bin:$PATH"
ROOT="${MIGRATION_DATA_ROOT:-$HOME/migration-data}"
LABEL="${1:?label}"; shift || true
RESET=0; RERUN=""; FIXARGS=()
while [ $# -gt 0 ]; do case "$1" in
  --reset) RESET=1;; --rerun) RERUN="$2"; shift;; *) FIXARGS+=("$1");; esac; shift; done
export SUPABASE_URL="http://127.0.0.1:54321" SUPABASE_SERVICE_ROLE_KEY="local-dummy"
export SUPABASE_STAGING_DB_URL="$(./local-pg/local-pg.sh url)" APP_ORIGIN="http://127.0.0.1:3000"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RUN="${RERUN:-$ROOT/$STAMP-synthetic-local}"
[ "$RESET" = 1 ] && ./local-pg/local-pg.sh reset >/dev/null
node local-pg/storage-server.mjs "$ROOT/local-storage" 54321 & SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
declare -A MS
step() { local n="$1"; shift; local t0=$(date +%s%N); "$@" >"$RUN/logs/rehearse-$n.out" 2>"$RUN/logs/rehearse-$n.err"; local rc=$?; MS[$n]=$(( ($(date +%s%N)-t0)/1000000 )); echo "$n rc=$rc ms=${MS[$n]}"; return $rc; }
if [ -z "$RERUN" ]; then
  if [ -n "${FROM_BACKUP:-}" ]; then node import-backup.ts --backup-dir "$FROM_BACKUP" --target local --run-dir "$RUN" --kind rehearsal1 >/dev/null || { echo "import-backup gagal"; exit 2; }
  else node make-fixture.ts --out "$RUN" "${FIXARGS[@]}" >/dev/null || exit 2; fi
fi
mkdir -p "$RUN/logs"
C=(--target local --run-dir "$RUN")
step import-users node import-users.ts "${C[@]}" --auth-backend pg
step transform-load node transform-load.ts "${C[@]}" ${REQ_EMPTY:+--require-empty} ${ALLOW_REJECT:+--allow-reject "$ALLOW_REJECT"}
step copy-storage node copy-storage.ts "${C[@]}" --storage pg ${ALLOW_REJECT:+--allow-reject "$ALLOW_REJECT"}
step reconcile node reconcile.ts "${C[@]}" ${ALLOW_REJECT:+--allow-reject "$ALLOW_REJECT"}
echo "RUN=$RUN"
