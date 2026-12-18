#!/usr/bin/env bash
# =============================================================================
# local-pg.sh — Postgres 17 lokal (tanpa Docker) pengganti `supabase start`.
#
# Cluster di $MIGRATION_DATA_ROOT/pgdata-local (default ~/migration-data),
# port 54329, listen 127.0.0.1 saja, auth trust, DB `postgres`.
# HANYA lokal: tidak menyentuh jaringan Appwrite/Supabase.
#
# Pemakaian:
#   local-pg.sh up            init (sekali) + start cluster
#   local-pg.sh down          stop cluster
#   local-pg.sh reset         drop & buat ulang DB, apply shim + semua migration
#   local-pg.sh psql [args]   psql ke DB lokal
#   local-pg.sh url           cetak URL koneksi
#   local-pg.sh status        status cluster
#   local-pg.sh pgtap [file…] jalankan uji pgTAP (default: supabase/tests/**/*.sql)
#   local-pg.sh install-pgtap build+pasang pgTAP dari source (butuh internet ke github.com)
#
# Env: MIGRATION_DATA_ROOT, PG_BIN (dir bin PostgreSQL 17), LOCAL_PG_PORT,
#      MIGRATIONS_DIR, TESTS_DIR, PGTAP_VERSION.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

DATA_ROOT="${MIGRATION_DATA_ROOT:-$HOME/migration-data}"
PGDATA_DIR="$DATA_ROOT/pgdata-local"
LOG_FILE="$DATA_ROOT/pgdata-local.log"
PORT="${LOCAL_PG_PORT:-54329}"
HOST="127.0.0.1"
DB="postgres"
SUPERUSER="postgres"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-$REPO_ROOT/supabase/migrations}"
TESTS_DIR="${TESTS_DIR:-$REPO_ROOT/supabase/tests}"
PGTAP_VERSION="${PGTAP_VERSION:-1.3.3}"

# --- Lokasi binary PostgreSQL ------------------------------------------------
if [ -n "${PG_BIN:-}" ]; then
  export PATH="$PG_BIN:$PATH"
elif ! command -v pg_ctl >/dev/null 2>&1; then
  export PATH="$HOME/.brew/opt/postgresql@17/bin:$PATH"
fi
for bin in pg_ctl initdb psql pg_config; do
  command -v "$bin" >/dev/null 2>&1 || {
    echo "local-pg: '$bin' tidak ditemukan. Set PG_BIN atau: export PATH=\$HOME/.brew/opt/postgresql@17/bin:\$PATH" >&2
    exit 2
  }
done

# Kebijakan keamanan: data dir tidak boleh di dalam repo.
case "$PGDATA_DIR" in
  "$REPO_ROOT"/*) echo "local-pg: MIGRATION_DATA_ROOT tidak boleh di dalam repo ($PGDATA_DIR)" >&2; exit 2 ;;
esac

# Jangan sampai terbawa env koneksi milik target lain (Supabase/Appwrite).
unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE PGSSLMODE DATABASE_URL

url() { printf 'postgresql://%s@%s:%s/%s\n' "$SUPERUSER" "$HOST" "$PORT" "$DB"; }

psql_base() { PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning" psql -X -h "$HOST" -p "$PORT" -U "$SUPERUSER" "$@"; }

is_running() { pg_ctl -D "$PGDATA_DIR" status >/dev/null 2>&1; }

sharedir_ext() { printf '%s/extension' "$(pg_config --sharedir)"; }

# --- Ekstensi stub pg_cron ---------------------------------------------------
# pg_cron asli tidak ada; migration memanggil `create extension pg_cron`.
# Pasang stub (ext/) ke direktori extension PostgreSQL user-level, kecuali
# yang terpasang adalah pg_cron asli (bukan stub kita).
ensure_stub_extension() {
  local dest ctl
  dest="$(sharedir_ext)"
  ctl="$dest/pg_cron.control"
  if [ -f "$ctl" ] && ! grep -q 'LOCAL-PG STUB' "$ctl"; then
    echo "local-pg: pg_cron asli terdeteksi di $dest; stub tidak dipasang." >&2
    return 0
  fi
  install -m 644 "$SCRIPT_DIR/ext/pg_cron.control" "$SCRIPT_DIR/ext/pg_cron--1.6.sql" "$dest/"
}

# --- Perintah ----------------------------------------------------------------
cmd_up() {
  mkdir -p "$DATA_ROOT"
  if [ ! -f "$PGDATA_DIR/PG_VERSION" ]; then
    echo "local-pg: initdb di $PGDATA_DIR"
    local locale_args=()
    if locale -a 2>/dev/null | grep -qix 'c\.utf-\?8'; then locale_args=(--locale=C.UTF-8); fi
    initdb -D "$PGDATA_DIR" -U "$SUPERUSER" --auth=trust -E UTF8 "${locale_args[@]}" >/dev/null
  fi
  chmod 700 "$PGDATA_DIR"
  if is_running; then
    echo "local-pg: sudah berjalan ($(url))"
    return 0
  fi
  # Hanya TCP 127.0.0.1 (tanpa unix socket). fsync off: data uji bisa dibuang.
  pg_ctl -D "$PGDATA_DIR" -l "$LOG_FILE" -w -t 60 \
    -o "-p $PORT -c listen_addresses=$HOST -c unix_socket_directories= -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=100 -c wal_level=logical" \
    start >/dev/null
  echo "local-pg: berjalan ($(url))"
}

cmd_down() {
  if is_running; then
    pg_ctl -D "$PGDATA_DIR" -m fast -w stop >/dev/null
    echo "local-pg: berhenti"
  else
    echo "local-pg: tidak berjalan"
  fi
}

cmd_status() {
  if is_running; then
    echo "local-pg: berjalan ($(url)); data: $PGDATA_DIR"
  else
    echo "local-pg: tidak berjalan; data: $PGDATA_DIR"
    return 3
  fi
}

list_migrations() {
  # Urut numerik menurut awalan nama file (0001, 0002, ...).
  find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' -printf '%f\n' | sort -t_ -k1,1n -k2
}

cmd_reset() {
  cmd_up
  ensure_stub_extension
  echo "local-pg: reset DB '$DB'"
  # Putus sesi lain lalu drop & buat ulang dari template1.
  psql_base -d template1 -v ON_ERROR_STOP=1 -q \
    -c "drop database if exists \"$DB\" with (force)" \
    -c "create database \"$DB\" owner \"$SUPERUSER\"" >/dev/null
  echo "local-pg: apply shim.sql"
  psql_base -d "$DB" -v ON_ERROR_STOP=1 -q -f "$SCRIPT_DIR/shim.sql" >/dev/null
  local n=0 f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    echo "local-pg: migration $f"
    psql_base -d "$DB" -v ON_ERROR_STOP=1 -q --single-transaction -f "$MIGRATIONS_DIR/$f" >/dev/null
    n=$((n + 1))
  done < <(list_migrations)
  echo "local-pg: reset selesai ($n migration)"
}

cmd_psql() {
  psql_base -d "$DB" "$@"
}

# --- pgTAP -------------------------------------------------------------------
pgtap_available() {
  [ -f "$(sharedir_ext)/pgtap.control" ]
}

cmd_install_pgtap() {
  if pgtap_available; then
    echo "local-pg: pgTAP sudah terpasang ($(sharedir_ext))"
    return 0
  fi
  command -v make >/dev/null 2>&1 || { echo "local-pg: butuh make" >&2; exit 2; }
  local work="$DATA_ROOT/pgtap-src"
  mkdir -p "$work/extract"
  echo "local-pg: unduh pgTAP v$PGTAP_VERSION dari github.com/theory/pgtap"
  curl -fsSL -m 120 -o "$work/pgtap.tar.gz" \
    "https://github.com/theory/pgtap/archive/refs/tags/v${PGTAP_VERSION}.tar.gz"
  tar xzf "$work/pgtap.tar.gz" -C "$work/extract"
  make -C "$work/extract/pgtap-${PGTAP_VERSION}" >/dev/null
  make -C "$work/extract/pgtap-${PGTAP_VERSION}" install >/dev/null
  echo "local-pg: pgTAP v$PGTAP_VERSION terpasang"
}

# Jalankan satu file uji pgTAP lewat psql; hitung baris TAP.
# Hasil: satu baris "file<TAB>status<TAB>ok<TAB>not_ok<TAB>planned" ke stdout,
# output mentah ke $2 (file log).
run_pgtap_file() {
  local file="$1" out="$2" rc=0
  psql_base -d "$DB" -q -t -A -v ON_ERROR_STOP=1 -f "$file" >"$out" 2>&1 || rc=$?
  local ok not_ok planned status
  ok=$(grep -cE '^ok [0-9]+' "$out" || true)
  not_ok=$(grep -cE '^not ok [0-9]+' "$out" || true)
  planned=$(grep -oE '^1\.\.[0-9]+' "$out" | head -1 | sed 's/^1\.\.//' || true)
  status=PASS
  if [ "$rc" -ne 0 ]; then status=ERROR
  elif [ "$not_ok" -gt 0 ]; then status=FAIL
  elif grep -qE '^# Looks like' "$out"; then status=FAIL
  elif [ -z "$planned" ]; then status=ERROR
  fi
  printf '%s\t%s\t%s\t%s\t%s\n' "${file#"$TESTS_DIR"/}" "$status" "$ok" "$not_ok" "${planned:-?}"
}

cmd_pgtap() {
  if ! pgtap_available; then
    echo "local-pg: pgTAP tidak terpasang. Jalankan: local-pg.sh install-pgtap" >&2
    exit 4
  fi
  local files=() f
  if [ "$#" -gt 0 ]; then
    files=("$@")
  else
    while IFS= read -r f; do files+=("$f"); done < <(find "$TESTS_DIR" -type f -name '*.sql' | sort)
  fi
  [ "${#files[@]}" -gt 0 ] || { echo "local-pg: tidak ada file uji" >&2; exit 4; }

  local outdir="${LOCAL_PG_TAP_OUT:-$DATA_ROOT/pgtap-out}"
  mkdir -p "$outdir"
  local total_files=0 bad_files=0 total_ok=0 total_not_ok=0 line status ok nok
  for f in "${files[@]}"; do
    local log="$outdir/$(echo "${f#"$TESTS_DIR"/}" | tr '/' '_').log"
    line=$(run_pgtap_file "$f" "$log")
    echo "$line"
    status=$(echo "$line" | cut -f2); ok=$(echo "$line" | cut -f3); nok=$(echo "$line" | cut -f4)
    total_files=$((total_files + 1))
    total_ok=$((total_ok + ok)); total_not_ok=$((total_not_ok + nok))
    [ "$status" = PASS ] || bad_files=$((bad_files + 1))
  done
  echo "pgtap: file=$total_files gagal=$bad_files asersi_ok=$total_ok asersi_not_ok=$total_not_ok (log: $outdir)"
  [ "$bad_files" -eq 0 ]
}

case "${1:-}" in
  up)            cmd_up ;;
  down)          cmd_down ;;
  reset)         cmd_reset ;;
  psql)          shift; cmd_psql "$@" ;;
  url)           url ;;
  status)        cmd_status ;;
  pgtap)         shift; cmd_pgtap "$@" ;;
  install-pgtap) cmd_install_pgtap ;;
  *)
    sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
    exit 64
    ;;
esac
