#!/usr/bin/env bash
# Fungsi bersama untuk backup-local.sh, restore-test.sh, verify-roundtrip.sh. Dipakai lewat `source`, bukan dijalankan.
# Tidak pernah mencetak nilai URL/password/key.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(realpath "$SCRIPT_DIR/../../..")"
AGE_MAGIC='age-encryption.org/v1'

die() {
  echo "ERROR: $*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "perintah '$1' tidak ada di PATH. ${2:-}"
}

# Tolak path yang berada di dalam repo (dump/identity/plaintext tidak boleh dekat repo yang akan di-commit).
assert_outside_repo() {
  local label="$1" p
  p="$(realpath -m -- "$2")"
  case "$p/" in
    "$REPO_ROOT"/*) die "$label ($p) berada di dalam repo ($REPO_ROOT). Pindahkan ke luar repo." ;;
  esac
}

# Klien Postgres harus >= 17 (sama dengan workflow GitHub Actions).
need_pg17() {
  need_cmd pg_dump "Pasang klien Postgres 17 (mis. PATH=\$HOME/.brew/opt/postgresql@17/bin:\$PATH)."
  need_cmd pg_restore
  need_cmd psql
  local major
  major="$(pg_dump --version | sed -E 's/^pg_dump \(PostgreSQL\) ([0-9]+).*/\1/')"
  [[ "$major" =~ ^[0-9]+$ ]] || die "tidak bisa membaca versi pg_dump"
  ((major >= 17)) || die "pg_dump versi $major terlalu lama; butuh >= 17."
}

# Validasi recipient age: hanya public key `age1...`; tolak private key yang salah tempel. Mengisi array RECIP_ARGS.
parse_age_recipients() {
  local raw="$1" r
  RECIP_ARGS=()
  if [[ "$raw" == *AGE-SECRET-KEY-* ]]; then
    die "nilai recipient berisi PRIVATE key age. Hentikan: jangan simpan private key di secret/variabel/env. Pakai PUBLIC key (age1...)."
  fi
  # boleh lebih dari satu recipient, dipisah spasi/koma/baris baru (mis. pemilik + cadangan)
  for r in ${raw//,/ }; do
    # klasik X25519: age1 + 58 karakter bech32 (62 total). Hybrid pasca-kuantum (age >= 1.3): age1pq1 + ~1950 karakter.
    [[ "$r" =~ ^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$ || "$r" =~ ^age1pq1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{1000,}$ ]] ||
      die "recipient age tidak valid (harus public key age1..., 62 karakter untuk key klasik)."
    RECIP_ARGS+=(-r "$r")
  done
  ((${#RECIP_ARGS[@]} > 0)) || die "recipient age kosong."
}

# Pastikan file benar-benar berformat age (bukan plaintext) dan tidak kosong.
assert_age_file() {
  local f="$1" magic
  [[ -s "$f" ]] || die "file hasil enkripsi kosong: $f"
  magic="$(head -c ${#AGE_MAGIC} -- "$f")"
  [[ "$magic" == "$AGE_MAGIC" ]] || die "file bukan format age (header salah): $f"
}

# Jumlah baris tiap tabel schema public (nama TAB jumlah), urut deterministik. Memakai env PG*.
table_counts() {
  psql -X -qAt -v ON_ERROR_STOP=1 -F $'\t' -c "
    select c.relname,
           (xpath('/row/c/text()',
                  query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
    order by c.relname collate \"C\""
}
