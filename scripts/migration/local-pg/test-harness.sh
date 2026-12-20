#!/usr/bin/env bash
# =============================================================================
# test-harness.sh — uji harness Postgres lokal: reset lalu smoke check.
#
#   test-harness.sh            reset + smoke (exit 1 bila ada yang gagal)
#   test-harness.sh --pgtap    + jalankan uji pgTAP repo (exit 1 bila ada yang gagal)
#   test-harness.sh --no-reset smoke saja (cluster harus sudah di-reset)
#
# Hanya lokal; tidak menyentuh Appwrite/Supabase.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LPG="$SCRIPT_DIR/local-pg.sh"

DO_RESET=1
DO_PGTAP=0
for arg in "$@"; do
  case "$arg" in
    --pgtap) DO_PGTAP=1 ;;
    --no-reset) DO_RESET=0 ;;
    -h|--help) sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "argumen tidak dikenal: $arg" >&2; exit 64 ;;
  esac
done

FAILED=0
PASSED=0

if [ "$DO_RESET" -eq 1 ]; then
  "$LPG" reset || { echo "FAIL  reset gagal"; exit 1; }
else
  "$LPG" up >/dev/null || { echo "FAIL  cluster tidak bisa dijalankan"; exit 1; }
fi

# q <sql>...: jalankan tiap SQL (satu sesi), cetak keluaran terakhir.
q() {
  local args=() s
  for s in "$@"; do args+=(-c "$s"); done
  "$LPG" psql -X -q -At -v ON_ERROR_STOP=1 "${args[@]}" 2>&1 | tail -n 1
}

# check <nama> <diharapkan> <sql>...
check() {
  local name="$1" want="$2" got
  shift 2
  got="$(q "$@")"
  if [ "$got" = "$want" ]; then
    echo "PASS  $name (= $want)"
    PASSED=$((PASSED + 1))
  else
    echo "FAIL  $name (diharapkan '$want', dapat '$got')"
    FAILED=$((FAILED + 1))
  fi
}

check "35 tabel di schema public" 35 \
  "select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'"
check "view finance_reconciliation ada" t \
  "select exists (select 1 from information_schema.views where table_schema = 'public' and table_name = 'finance_reconciliation')"
check "finance_reconciliation kosong = 0 baris" 0 \
  "select count(*) from public.finance_reconciliation"
check "fungsi private.ledger_direction(text) ada" t \
  "select to_regprocedure('private.ledger_direction(text)') is not null"
check "private.ledger_direction('release') = 1" 1 \
  "select private.ledger_direction('release')"
check "8 bucket storage dari 0012" 8 \
  "select count(*) from storage.buckets"
check "publication supabase_realtime memuat messages+notifications" 2 \
  "select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename in ('messages', 'notifications')"
check "4 job cron (stub) terdaftar" 4 \
  "select count(*) from cron.job"
check "role anon/authenticated/service_role ada" 3 \
  "select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')"
check "auth.uid() mengikuti request.jwt.claims" 11111111-1111-1111-1111-111111111111 \
  "select set_config('request.jwt.claims', '{\"sub\":\"11111111-1111-1111-1111-111111111111\",\"role\":\"authenticated\"}', false)" \
  "select auth.uid()"
check "provision_user hanya untuk service_role (anon ditolak)" f \
  "select has_function_privilege('anon', 'public.provision_user(uuid, text, text, text, text, boolean)', 'execute')"
check "provision_user bisa dieksekusi service_role" t \
  "select has_function_privilege('service_role', 'public.provision_user(uuid, text, text, text, text, boolean)', 'execute')"

# Perjalanan end-to-end kecil (data sintetis, di-rollback): auth.users -> provision_user.
e2e="$("$LPG" psql -X -q -At -v ON_ERROR_STOP=1 <<'SQL' 2>&1
begin;
insert into auth.users (id, email) values ('99999999-9999-9999-9999-999999999999', 'smoke@example.test');
select public.provision_user('99999999-9999-9999-9999-999999999999', 'umkm', 'smoke@example.test', null, null, true) is not null;
select (select role from public.users where id = '99999999-9999-9999-9999-999999999999')
  || ':' || (select count(*) from public.wallets where user_id = '99999999-9999-9999-9999-999999999999')
  || ':' || (select count(*) from public.umkm_profiles where user_id = '99999999-9999-9999-9999-999999999999');
rollback;
SQL
)"
e2e="$(printf '%s\n' "$e2e" | tail -n 1)"
if [ "$e2e" = "umkm:1:1" ]; then
  echo "PASS  provision_user end-to-end (= umkm:1:1)"
  PASSED=$((PASSED + 1))
else
  echo "FAIL  provision_user end-to-end (diharapkan 'umkm:1:1', dapat '$e2e')"
  FAILED=$((FAILED + 1))
fi

if [ "$DO_PGTAP" -eq 1 ]; then
  echo "--- pgTAP ---"
  if "$LPG" pgtap; then
    PASSED=$((PASSED + 1))
  else
    echo "FAIL  uji pgTAP ada yang gagal (lihat ringkasan di atas)"
    FAILED=$((FAILED + 1))
  fi
fi

echo "smoke: lulus=$PASSED gagal=$FAILED"
[ "$FAILED" -eq 0 ]
