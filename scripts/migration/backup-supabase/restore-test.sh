#!/usr/bin/env bash
# Uji restore: dekripsi backup age -> pg_restore ke Postgres LOKAL -> hitung baris tiap tabel public -> bandingkan.
#
# Pakai:  restore-test.sh <file.dump.age>      (atau env DUMP_FILE)
#
# Env WAJIB:
#   AGE_IDENTITY_FILE   file private key age (hanya ada di mesin pemilik; di luar repo)
#   RESTORE_TARGET_URL  postgresql://USER:PASS@127.0.0.1:PORT/DB   host WAJIB 127.0.0.1/localhost/::1 (guard)
#                       Database target harus ada dan kosong (schema public tanpa tabel).
# Env opsional:
#   SOURCE_COUNTS_FILE      TSV "tabel<TAB>jumlah" (mis. <dump>.counts.tsv dari backup-local.sh). Bila diberikan dan
#                           ada selisih -> exit 1.
#   RESTORE_PREPARE_ROLES   1 (default) = buat role stub Supabase (anon, authenticated, service_role, ...) dan schema
#                           `extensions` di cluster lokal agar RLS policy/default bisa dipulihkan.
#   RESTORE_STRICT          1 = exit 1 bila pg_restore melaporkan error apa pun (default: toleran, error dihitung).
#   RESTORE_ALLOW_NONEMPTY  1 = izinkan target yang sudah berisi tabel public (hati-hati).
#   RESTORE_SHOW_ERRORS     1 = cetak baris `pg_restore: error:` (dipotong). Default tidak, karena pesan error bisa
#                           memuat potongan data (PII).
#
# Tidak pernah menyentuh host selain lokal. Plaintext dump hanya di folder sementara 0700, dihapus saat keluar.
set -euo pipefail
umask 077
# shellcheck source=lib-common.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib-common.sh"

DUMP="${1:-${DUMP_FILE:-}}"
[[ -n "$DUMP" ]] || die "pakai: restore-test.sh <file.dump.age>"
[[ -f "$DUMP" ]] || die "file tidak ditemukan: $DUMP"
[[ -n "${AGE_IDENTITY_FILE:-}" ]] || die "env AGE_IDENTITY_FILE belum diset."
[[ -f "$AGE_IDENTITY_FILE" ]] || die "AGE_IDENTITY_FILE bukan file yang ada."
[[ -n "${RESTORE_TARGET_URL:-}" ]] || die "env RESTORE_TARGET_URL belum diset."
assert_outside_repo "AGE_IDENTITY_FILE" "$AGE_IDENTITY_FILE"
PERM="$(stat -c %a -- "$AGE_IDENTITY_FILE")"
[[ "$PERM" =~ ^[0-7]00$ ]] || echo "PERINGATAN: izin AGE_IDENTITY_FILE $PERM; sebaiknya chmod 600." >&2

need_pg17
need_cmd age
need_cmd node

# Guard host lokal SEBELUM ada koneksi apa pun.
PG_ENV="$(node "$SCRIPT_DIR/pg-url-env.mjs" RESTORE_TARGET_URL --require-local)" || exit 1
eval "$PG_ENV"
unset PG_ENV RESTORE_TARGET_URL
case "$PGHOST" in 127.0.0.1 | localhost | ::1) ;; *) die "host target bukan lokal." ;; esac # sabuk pengaman kedua

psql -X -qAt -v ON_ERROR_STOP=1 -c 'select 1' >/dev/null || die "tidak bisa konek ke Postgres lokal target."
EXISTING="$(psql -X -qAt -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p')")"
if [[ "$EXISTING" != "0" && "${RESTORE_ALLOW_NONEMPTY:-0}" != "1" ]]; then
  die "database target sudah punya $EXISTING tabel di schema public. Pakai database kosong (atau RESTORE_ALLOW_NONEMPTY=1)."
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/marketiv-restore.XXXXXX")"
assert_outside_repo "folder sementara" "$WORK"
trap 'rm -rf -- "$WORK"' EXIT

assert_age_file "$DUMP"
age -d -i "$AGE_IDENTITY_FILE" -o "$WORK/dump.pgdump" "$DUMP" || die "dekripsi gagal (identity salah?)."
pg_restore --list "$WORK/dump.pgdump" > "$WORK/toc.txt" || die "hasil dekripsi bukan dump pg_restore yang valid."
ENTRIES="$(grep -vc '^;' "$WORK/toc.txt" || true)"
((ENTRIES > 0)) || die "dump kosong (0 entri TOC)."
echo "dekripsi OK, entri TOC: $ENTRIES" >&2

if [[ "${RESTORE_PREPARE_ROLES:-1}" == "1" ]]; then
  # Role stub (cluster lokal saja; sudah dijamin host lokal). Gagal tidak fatal: kekurangan hak akan terlihat di error restore.
  psql -X -q -v ON_ERROR_STOP=0 >/dev/null 2>&1 <<'SQL' || true
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role','authenticator','supabase_auth_admin',
                           'supabase_storage_admin','supabase_admin','dashboard_user','supabase_realtime_admin']
  loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end $$;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
SQL
fi

set +e
pg_restore --no-owner --no-privileges -d "$PGDATABASE" "$WORK/dump.pgdump" 2> "$WORK/restore.err"
RESTORE_RC=$?
set -e
# Error "schema public already exists" itu wajar (database target baru sudah punya schema public) -> tidak dihitung.
grep '^pg_restore: error:' "$WORK/restore.err" | grep -v 'schema "public" already exists' > "$WORK/real-errors.txt" || true
ERR_COUNT="$(wc -l < "$WORK/real-errors.txt")"
echo "pg_restore selesai: exit=$RESTORE_RC, error=$ERR_COUNT" >&2
if [[ "${RESTORE_SHOW_ERRORS:-0}" == "1" && "$ERR_COUNT" != "0" ]]; then
  cut -c1-200 "$WORK/real-errors.txt" | head -20 >&2
fi
if [[ "${RESTORE_STRICT:-0}" == "1" && "$ERR_COUNT" != "0" ]]; then
  die "RESTORE_STRICT=1 dan pg_restore melaporkan $ERR_COUNT error."
fi

table_counts > "$WORK/restored.tsv"
TABLES="$(wc -l < "$WORK/restored.tsv")"
((TABLES > 0)) || die "tidak ada tabel di schema public setelah restore."

echo "--- baris per tabel (public) hasil restore ---"
awk -F'\t' '{ printf "%-40s %s\n", $1, $2 }' "$WORK/restored.tsv"
echo "total tabel: $TABLES"

if [[ -n "${SOURCE_COUNTS_FILE:-}" ]]; then
  [[ -f "$SOURCE_COUNTS_FILE" ]] || die "SOURCE_COUNTS_FILE tidak ditemukan."
  LC_ALL=C sort "$SOURCE_COUNTS_FILE" > "$WORK/source.sorted.tsv"
  LC_ALL=C sort "$WORK/restored.tsv" > "$WORK/restored.sorted.tsv"
  if diff -u "$WORK/source.sorted.tsv" "$WORK/restored.sorted.tsv" > "$WORK/counts.diff"; then
    echo "PERBANDINGAN: $TABLES tabel, semua jumlah baris SAMA dengan sumber."
  else
    echo "PERBANDINGAN GAGAL: selisih (sumber = '-', restore = '+'):" >&2
    grep -E '^[+-][^+-]' "$WORK/counts.diff" >&2 || true
    exit 1
  fi
else
  echo "Catatan: SOURCE_COUNTS_FILE tidak diberikan; hanya hitungan restore yang dicetak (tidak ada pembanding)."
fi
if [[ "$ERR_COUNT" != "0" ]]; then
  echo "PERINGATAN: pg_restore melaporkan $ERR_COUNT error (mode toleran). Jalankan ulang dengan RESTORE_SHOW_ERRORS=1 untuk melihat." >&2
fi
echo "RESTORE-TEST LULUS"
