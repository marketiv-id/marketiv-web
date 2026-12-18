#!/usr/bin/env bash
# Backup database Supabase (atau Postgres mana pun) -> pg_dump -Fc -> age -> file terenkripsi di luar repo.
#
# Env WAJIB:
#   BACKUP_DB_URL   postgresql://USER:PASS@HOST:5432/DB   (Supabase: pooler SESSION mode port 5432; port 6543 ditolak)
#   AGE_RECIPIENT   public key age (age1...); boleh beberapa, dipisah spasi/koma
# Env opsional:
#   MIGRATION_DATA_ROOT   default $HOME/migration-data  (hasil: $ROOT/backups/<waktu>-<label>.dump.age)
#   BACKUP_LABEL          label (default `staging`; argumen pertama menimpa)
#   BACKUP_WRITE_COUNTS   1 (default) = tulis <hasil>.counts.tsv (jumlah baris tiap tabel public) untuk dibandingkan oleh
#                         restore-test.sh. Set 0 bila file tidak boleh ada (workflow CI memakai 0: artifact repo publik).
#
# Jaminan: URL/password hanya lewat env (PG*), tidak pernah di argv; dump mentah hanya ada di folder sementara 0700 dan
# dihapus saat keluar (termasuk saat gagal); hasil 0600; output di dalam repo ditolak.
#
# Isi dump: schema public, auth, private, storage (metadata saja, BUKAN file objek), dan supabase_migrations bila ada.
# --no-owner --no-privileges: tanpa ALTER OWNER/GRANT, supaya bisa dipulihkan ke project/role lain.
set -euo pipefail
umask 077
# shellcheck source=lib-common.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib-common.sh"

LABEL="${1:-${BACKUP_LABEL:-staging}}"
[[ "$LABEL" =~ ^[a-z0-9][a-z0-9._-]{0,31}$ ]] || die "label harus huruf kecil/angka/titik/strip/underscore (maks 32 karakter)."
[[ -n "${BACKUP_DB_URL:-}" ]] || die "env BACKUP_DB_URL belum diset."
[[ -n "${AGE_RECIPIENT:-}" ]] || die "env AGE_RECIPIENT belum diset (public key age1...)."

need_pg17
need_cmd age "Pasang age (https://github.com/FiloSottile/age)."
need_cmd node "Dipakai untuk mem-parse BACKUP_DB_URL tanpa menaruhnya di argv."
parse_age_recipients "$AGE_RECIPIENT"

ROOT="${MIGRATION_DATA_ROOT:-$HOME/migration-data}"
assert_outside_repo "MIGRATION_DATA_ROOT" "$ROOT"
OUT_DIR="$ROOT/backups"
mkdir -p -m 700 "$ROOT" "$OUT_DIR"
assert_outside_repo "folder hasil (setelah resolve symlink)" "$(realpath "$OUT_DIR")"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$OUT_DIR/$STAMP-$LABEL.dump.age"
[[ ! -e "$OUT" ]] || die "file sudah ada: $OUT"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/marketiv-backup.XXXXXX")"
assert_outside_repo "folder sementara" "$WORK"
cleanup() { rm -rf -- "$WORK" "$OUT.partial"; }
trap cleanup EXIT

# URL -> env PG* (tanpa argv). Dipisah dari eval supaya kegagalan parser menghentikan skrip.
PG_ENV="$(node "$SCRIPT_DIR/pg-url-env.mjs" BACKUP_DB_URL --forbid-transaction-pooler)" || exit 1
eval "$PG_ENV"
unset PG_ENV BACKUP_DB_URL

psql -X -qAt -v ON_ERROR_STOP=1 -c 'select 1' >/dev/null || die "tidak bisa konek ke database sumber (cek URL, pooler SESSION port 5432, IPv4)."

SCHEMA_ARGS=(--schema=public --schema=auth --schema=storage)
HAS_MIG="$(psql -X -qAt -c "select 1 from pg_namespace where nspname = 'supabase_migrations'")"
if [[ "$HAS_MIG" == "1" ]]; then SCHEMA_ARGS+=(--schema=supabase_migrations); fi
# schema `private` memuat fungsi dipakai view/policy/cron (mis. private.ledger_direction); tanpa ini restore kehilangan objek.
HAS_PRIV="$(psql -X -qAt -c "select 1 from pg_namespace where nspname = 'private'")"
if [[ "$HAS_PRIV" == "1" ]]; then SCHEMA_ARGS+=(--schema=private); fi

echo "pg_dump -Fc (schema: ${SCHEMA_ARGS[*]#--schema=}) ..." >&2
pg_dump -Fc --no-owner --no-privileges "${SCHEMA_ARGS[@]}" -f "$WORK/dump.pgdump"

# Verifikasi dump SEBELUM enkripsi: TOC terbaca, tidak kosong, dan memuat data tabel public.
pg_restore --list "$WORK/dump.pgdump" > "$WORK/toc.txt" || die "pg_restore --list gagal; dump rusak."
ENTRIES="$(grep -vc '^;' "$WORK/toc.txt" || true)"
DATA_PUBLIC="$(grep -c ' TABLE DATA public ' "$WORK/toc.txt" || true)"
((ENTRIES > 0)) || die "dump kosong (0 entri TOC). Backup DIBATALKAN."
((DATA_PUBLIC > 0)) || die "dump tidak memuat data tabel schema public. Backup DIBATALKAN."

# Counts (opsional) diambil segera setelah dump; bila ada tulis ke DB di antaranya, hitungan bisa berbeda tipis.
if [[ "${BACKUP_WRITE_COUNTS:-1}" != "0" ]]; then
  table_counts > "$OUT.counts.tsv.partial"
  chmod 600 "$OUT.counts.tsv.partial"
  mv -- "$OUT.counts.tsv.partial" "$OUT.counts.tsv"
fi

age "${RECIP_ARGS[@]}" -o "$OUT.partial" "$WORK/dump.pgdump"
assert_age_file "$OUT.partial"
chmod 600 "$OUT.partial"
mv -- "$OUT.partial" "$OUT"
(cd "$OUT_DIR" && sha256sum -- "$(basename "$OUT")" > "$(basename "$OUT").sha256")
chmod 600 "$OUT.sha256"

rm -rf -- "$WORK" # plaintext hilang sebelum ringkasan
SIZE="$(stat -c %s -- "$OUT")"
echo "OK backup terenkripsi: $OUT" >&2
if [ -z "${CI:-}" ]; then echo "   ukuran=${SIZE}B entri_toc=$ENTRIES tabel_data_public=$DATA_PUBLIC label=$LABEL" >&2; else echo "   backup terenkripsi dibuat (label=$LABEL); metrik tidak dicetak di CI (log publik)" >&2; fi
echo "$OUT"
