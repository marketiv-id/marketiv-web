#!/usr/bin/env bash
# Uji mandiri round-trip backup: dump -> age -> decrypt -> restore -> bandingkan. 100% lokal, data dummy, tanpa jaringan
# selain loopback 127.0.0.1. Tidak menyentuh Supabase/Appwrite.
#
# Yang dibuktikan:
#   1. Dua cluster PG17 sementara (sumber & target, port bebas, password scram dengan karakter spesial di URL).
#   2. backup-local.sh menghasilkan file age 0600 + sha256 + counts; tidak ada plaintext tersisa.
#   3. URL/password tidak pernah masuk argv pg_dump/psql/pg_restore (diuji lewat shim PATH yang mencatat argv).
#   4. restore-test.sh memulihkan ke cluster target dan jumlah baris SEMUA tabel public sama; ditambah checksum md5
#      isi tiap tabel (public, auth, storage, supabase_migrations) dan nilai sequence identik.
#   5. Kasus negatif: selisih hitungan -> exit 1; host non-lokal ditolak; identity salah; output di dalam repo; pooler
#      transaction 6543; private key salah tempel sebagai recipient; target tidak kosong.
#   6. schema supabase_migrations opsional (dump tetap jalan bila tidak ada).
#
# Butuh di PATH: pg_dump/pg_restore/psql/initdb/pg_ctl versi 17, age, age-keygen, node, python3.
#   export PATH=$HOME/.brew/bin:$HOME/.brew/opt/postgresql@17/bin:$PATH
set -euo pipefail
# shellcheck source=lib-common.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib-common.sh"

need_pg17
for c in initdb pg_ctl age age-keygen node python3 sha256sum; do need_cmd "$c"; done
PGBIN="$(dirname -- "$(command -v pg_dump)")"
[[ -x "$PGBIN/initdb" && -x "$PGBIN/pg_ctl" && -x "$PGBIN/psql" ]] || die "initdb/pg_ctl/psql tidak sejajar dengan pg_dump ($PGBIN)."

TMP="$(mktemp -d "${TMPDIR:-/tmp}/marketiv-roundtrip.XXXXXX")"
assert_outside_repo "folder uji" "$TMP"
chmod 700 "$TMP"
mkdir -p "$TMP/data" "$TMP/tmpdir" "$TMP/shim" "$TMP/keys"

stop_clusters() {
  for n in src dst; do
    if [[ -f "$TMP/$n/postmaster.pid" ]]; then "$PGBIN/pg_ctl" -D "$TMP/$n" -m immediate -w stop >/dev/null 2>&1 || true; fi
  done
}
cleanup() {
  stop_clusters
  rm -rf -- "$TMP"
}
trap cleanup EXIT

FAILS=0
pass() { echo "  PASS  $1"; }
fail() { echo "  FAIL  $1"; FAILS=$((FAILS + 1)); }
check() { # check "<deskripsi>" <perintah...>   (lulus bila exit 0)
  local d="$1"; shift
  if "$@" >/dev/null 2>&1; then pass "$d"; else fail "$d"; fi
}
expect_rc() { # expect_rc "<deskripsi>" <ok|nok> <perintah...>  -> output ke $TMP/last.out
  local d="$1" want="$2"; shift 2
  local rc=0
  "$@" > "$TMP/last.out" 2>&1 || rc=$?
  if [[ "$want" == "ok" && "$rc" == 0 ]] || [[ "$want" == "nok" && "$rc" != 0 ]]; then pass "$d (exit=$rc)"; else fail "$d (exit=$rc)"; sed 's/^/        | /' "$TMP/last.out" | tail -15; fi
}
free_port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
urlenc() { P="$1" node -e 'process.stdout.write(encodeURIComponent(process.env.P))'; }

SRC_PORT="$(free_port)"
DST_PORT="$(free_port)"
while [[ "$DST_PORT" == "$SRC_PORT" ]]; do DST_PORT="$(free_port)"; done
# Password dummy dengan karakter yang merusak URL bila tidak di-encode.
SRC_PW="Sr:c/p@ss%w#rd?1"
DST_PW="Dst:p@ss/w%rd&2"
SRC_URL="postgresql://postgres:$(urlenc "$SRC_PW")@127.0.0.1:$SRC_PORT/appdb"
DST_URL_BASE="postgresql://postgres:$(urlenc "$DST_PW")@127.0.0.1:$DST_PORT"

mkcluster() { # nama port password
  local n="$1" port="$2" pw="$3"
  printf '%s\n' "$pw" > "$TMP/$n.pw"
  mkdir -p "$TMP/sock-$n"
  "$PGBIN/initdb" -D "$TMP/$n" -U postgres --auth=scram-sha-256 --pwfile="$TMP/$n.pw" -E UTF8 --no-locale >/dev/null
  "$PGBIN/pg_ctl" -D "$TMP/$n" -o "-c listen_addresses=127.0.0.1 -c port=$port -c unix_socket_directories=$TMP/sock-$n -c fsync=off" \
    -w -l "$TMP/$n.log" start >/dev/null
}
# psql langsung (biner asli, tanpa shim) ke cluster: pq <src|dst> <db> [args...]
pq() {
  local n="$1" db="$2"; shift 2
  local port pw
  if [[ "$n" == src ]]; then port="$SRC_PORT"; pw="$SRC_PW"; else port="$DST_PORT"; pw="$DST_PW"; fi
  PGPASSWORD="$pw" "$PGBIN/psql" -X -q -h 127.0.0.1 -p "$port" -U postgres -d "$db" -v ON_ERROR_STOP=1 "$@"
}

echo "== 1. Menyiapkan 2 cluster PG17 sementara (sumber :$SRC_PORT, target :$DST_PORT)"
mkcluster src "$SRC_PORT" "$SRC_PW"
mkcluster dst "$DST_PORT" "$DST_PW"
pq src postgres -c 'create database appdb' >/dev/null
pq dst postgres -c 'create database r1' -c 'create database r2' -c 'create database r3' >/dev/null

echo "== 2. Mengisi sumber dengan skema mirip Supabase + data dummy (tanpa PII asli)"
pq src appdb >/dev/null <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create schema storage; create schema supabase_migrations;

create table auth.users (
  id uuid primary key default gen_random_uuid(), email text unique not null,
  encrypted_password text, raw_user_meta_data jsonb not null default '{}', created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint);
create table storage.objects (id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id), name text not null, metadata jsonb, created_at timestamptz not null default now());
create table supabase_migrations.schema_migrations (version text primary key, name text);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null, role text not null check (role in ('umkm','creator','admin')), bio text,
  created_at timestamptz not null default now());
alter table public.profiles enable row level security;
create policy profiles_self on public.profiles for select to authenticated using (id = auth.uid());

create table public.campaigns (
  id bigserial primary key, owner_id uuid references public.profiles(id),
  title text not null, budget numeric(14,2) not null, brief jsonb, tags text[], note text);
create table public.empty_table (id int primary key);
create view public.v_budget as select owner_id, sum(budget) as total from public.campaigns group by owner_id;
create function public.touch_note() returns trigger language plpgsql
  as $$ begin new.note := coalesce(new.note, '(kosong)'); return new; end $$;
create trigger trg_touch before insert on public.campaigns for each row execute function public.touch_note();

insert into auth.users (email, encrypted_password, raw_user_meta_data)
  select 'dummy-' || g || '@example.invalid', '$argon2id$dummy$' || g, jsonb_build_object('n', g) from generate_series(1, 25) g;
insert into public.profiles (id, display_name, role, bio)
  select id, 'Pengguna ' || row_number() over (order by email), (array['umkm','creator','admin'])[1 + (row_number() over (order by email))::int % 3],
         case when (row_number() over (order by email)) % 4 = 0 then null else E'Bio dengan "kutip", tab\tdan baris\nbaru — ünïcode 🚀' end
  from auth.users;
insert into public.campaigns (owner_id, title, budget, brief, tags, note)
  select (select id from public.profiles order by id offset (g % 25) limit 1),
         'Kampanye #' || g || ' “Çøffee”', g * 1234.56, jsonb_build_object('g', g, 'ok', g % 2 = 0), array['a','b' || g],
         case when g % 5 = 0 then null else 'catatan ' || g end
  from generate_series(1, 120) g;
insert into storage.buckets values ('avatars', 'avatars', true, 52428800), ('deliverables', 'deliverables', false, 52428800);
insert into storage.objects (bucket_id, name, metadata)
  select 'avatars', 'u' || g || '/foto.png', jsonb_build_object('size', g * 100, 'mimetype', 'image/png') from generate_series(1, 40) g;
insert into supabase_migrations.schema_migrations values ('0001', 'core_users'), ('0002', 'profiles');
SQL

echo "== 3. Membuat keypair age uji + shim yang mencatat argv"
# age >= 1.3 membuat key hybrid pasca-kuantum (age1pq1...) secara default; runner Ubuntu 24.04 memakai age 1.1.1 yang
# tidak mendukungnya, jadi pakai key klasik X25519 (-pq=false). age lama tidak mengenal flag itu -> fallback tanpa flag.
keygen() { age-keygen -pq=false -o "$1" >/dev/null 2>&1 || age-keygen -o "$1" >/dev/null 2>&1; chmod 600 "$1"; }
keygen "$TMP/keys/id.txt"
RECIPIENT="$(age-keygen -y "$TMP/keys/id.txt")"
keygen "$TMP/keys/other.txt"
ARGV_LOG="$TMP/argv.log"
: > "$ARGV_LOG"
for tool in pg_dump pg_restore psql; do
  real="$(command -v "$tool")"
  {
    printf '%s\n' '#!/usr/bin/env bash'
    printf 'echo "%s $*" >> "%s"\n' "$tool" "$ARGV_LOG"
    printf 'exec "%s" "$@"\n' "$real"
  } > "$TMP/shim/$tool"
  chmod +x "$TMP/shim/$tool"
done
mkdir -p "$TMP/data"

run_backup() { # run_backup <url> <label> [root]
  (
    export PATH="$TMP/shim:$PATH" TMPDIR="$TMP/tmpdir"
    export BACKUP_DB_URL="$1" AGE_RECIPIENT="$RECIPIENT" MIGRATION_DATA_ROOT="${3:-$TMP/data}"
    "$SCRIPT_DIR/backup-local.sh" "$2"
  )
}
run_restore() { # run_restore <dump> <target_url> [identity] [counts]
  (
    export PATH="$TMP/shim:$PATH" TMPDIR="$TMP/tmpdir"
    export AGE_IDENTITY_FILE="${3:-$TMP/keys/id.txt}" RESTORE_TARGET_URL="$2" RESTORE_STRICT=1 # restore HARUS bersih
    if [[ -n "${4:-}" ]]; then export SOURCE_COUNTS_FILE="$4"; fi
    "$SCRIPT_DIR/restore-test.sh" "$1"
  )
}

echo "== 4. backup-local.sh (dengan schema supabase_migrations)"
BK1="$(run_backup "$SRC_URL" verify 2> "$TMP/bk1.err")" || { cat "$TMP/bk1.err"; die "backup-local.sh gagal"; }
cat "$TMP/bk1.err"
check "file hasil ada & berformat age" bash -c "head -c 21 '$BK1' | grep -q '^age-encryption.org/v1'"
[[ "$(stat -c %a "$BK1")" == 600 ]] && pass "izin file 0600" || fail "izin file bukan 0600"
check "sha256 cocok" bash -c "cd '$(dirname "$BK1")' && sha256sum -c '$(basename "$BK1").sha256'"
check "counts.tsv ada" test -s "$BK1.counts.tsv"
check "TMPDIR bersih (tidak ada plaintext tersisa)" bash -c "[ -z \"\$(ls -A '$TMP/tmpdir')\" ]"
check "tidak ada string dummy di file terenkripsi" bash -c "! grep -qa 'dummy-1@example.invalid' '$BK1'"
echo "  isi counts.tsv sumber:"; sed 's/^/        /' "$BK1.counts.tsv"

check "pola TOC runbook §5.2 memilih data public + auth.users" bash -c "
  age -d -i '$TMP/keys/id.txt' '$BK1' > '$TMP/d0.pgdump' &&
  [ \"\$(pg_restore --list '$TMP/d0.pgdump' | grep -cE 'TABLE DATA (public) |TABLE DATA auth (users|identities) ')\" = 4 ]; rc=\$?; rm -f '$TMP/d0.pgdump'; exit \$rc"

echo "== 5. Argv tidak memuat URL/password"
LEAK=0
for frag in 'postgresql://' 'postgres://' 'Sr:c' 'Sr%3Ac' 'p@ss' 'p%40ss' '%23' 'w#rd' "127.0.0.1:$SRC_PORT"; do
  if grep -qF -- "$frag" "$ARGV_LOG"; then echo "        bocor fragmen di argv: $frag"; LEAK=1; fi
done
[[ "$LEAK" == 0 ]] && pass "argv pg_dump/psql bersih ($(wc -l < "$ARGV_LOG") panggilan dicatat)" || fail "argv memuat data koneksi"
echo "  contoh argv pg_dump:"; grep '^pg_dump.*--schema' "$ARGV_LOG" | head -1 | sed 's/^/        /'

echo "== 6. restore-test.sh ke cluster target (r1) + bandingkan hitungan"
RS_OUT="$TMP/restore1.out"
if run_restore "$BK1" "$DST_URL_BASE/r1" "" "$BK1.counts.tsv" > "$RS_OUT" 2>&1; then pass "restore-test lulus (exit 0)"; else fail "restore-test gagal"; fi
sed 's/^/        /' "$RS_OUT"
check "output memuat 'RESTORE-TEST LULUS'" grep -q 'RESTORE-TEST LULUS' "$RS_OUT"
check "argv restore tidak bocor" bash -c "! grep -qF -e 'Dst:p' -e 'Dst%3Ap' -e '$DST_PORT' '$ARGV_LOG'"

echo "== 7. Checksum isi tiap tabel (4 schema) + sequence: sumber vs hasil restore"
CHK_SQL="
select format('%s.%s', n.nspname, c.relname),
       (xpath('/row/c/text()', query_to_xml(format(\$f\$select md5(coalesce(string_agg(t::text, E'\n' order by t::text), '')) as c from %I.%I t\$f\$, n.nspname, c.relname), false, true, '')))[1]::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public','auth','storage','supabase_migrations') and c.relkind = 'r'
order by n.nspname collate \"C\", c.relname collate \"C\";
select 'seq campaigns_id_seq', last_value::text from public.campaigns_id_seq;
select 'policy count', count(*)::text from pg_policies where schemaname = 'public';
select 'trigger count', count(*)::text from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and not t.tgisinternal;
select 'view v_budget', count(*)::text from public.v_budget;"
pq src appdb -qAt -F $'\t' -c "$CHK_SQL" > "$TMP/chk.src"
pq dst r1 -qAt -F $'\t' -c "$CHK_SQL" > "$TMP/chk.dst"
if diff -u "$TMP/chk.src" "$TMP/chk.dst" > "$TMP/chk.diff"; then pass "checksum md5 + sequence + policy + trigger + view identik ($(wc -l < "$TMP/chk.src") baris pembanding)"; else fail "checksum beda"; cat "$TMP/chk.diff"; fi
sed 's/^/        /' "$TMP/chk.src"

echo "== 8. Kasus negatif"
BAD_COUNTS="$TMP/bad.counts.tsv"
awk -F'\t' 'BEGIN{OFS="\t"} NR==1{$2=$2+1} {print}' "$BK1.counts.tsv" > "$BAD_COUNTS"
expect_rc "selisih hitungan -> exit 1" nok run_restore "$BK1" "$DST_URL_BASE/r2" "" "$BAD_COUNTS"
grep -q 'PERBANDINGAN GAGAL' "$TMP/last.out" && pass "pesan selisih tercetak" || fail "pesan selisih tidak tercetak"
expect_rc "host non-lokal ditolak (tanpa koneksi)" nok run_restore "$BK1" "postgresql://u:p@db.example.invalid:5432/x"
grep -q 'host harus' "$TMP/last.out" && pass "guard host: pesan benar" || fail "guard host: pesan salah"
expect_rc "host non-lokal via ?host= ditolak" nok run_restore "$BK1" "postgresql://u:p@127.0.0.1:$DST_PORT/r3?host=db.example.invalid"
expect_rc "identity age salah ditolak" nok run_restore "$BK1" "$DST_URL_BASE/r3" "$TMP/keys/other.txt"
expect_rc "target tidak kosong ditolak" nok run_restore "$BK1" "$DST_URL_BASE/r1"
expect_rc "output di dalam repo ditolak" nok run_backup "$SRC_URL" verify "$REPO_ROOT/.tmp-backup-should-not-exist"
[[ ! -e "$REPO_ROOT/.tmp-backup-should-not-exist" ]] && pass "tidak ada folder dibuat di repo" || { fail "folder terbentuk di repo"; rm -rf "$REPO_ROOT/.tmp-backup-should-not-exist"; }
expect_rc "pooler transaction (6543) ditolak" nok run_backup "postgresql://u:p@db.example.invalid:6543/postgres" verify
expect_rc "private key sebagai recipient ditolak" nok bash -c "
  export BACKUP_DB_URL='$SRC_URL' MIGRATION_DATA_ROOT='$TMP/data' AGE_RECIPIENT=\"\$(grep AGE-SECRET-KEY- '$TMP/keys/id.txt')\"
  '$SCRIPT_DIR/backup-local.sh' verify"
! grep -q 'AGE-SECRET-KEY-1' "$TMP/last.out" && pass "private key tidak dicetak ke output" || fail "private key bocor ke output"
expect_rc "label tidak valid ditolak" nok run_backup "$SRC_URL" 'Bad Label!'

echo "== 9. schema supabase_migrations opsional"
pq src appdb -c 'drop schema supabase_migrations cascade' >/dev/null
sleep 1 # nama file berbeda (label berbeda, tapi jaga urutan waktu)
BK2="$(run_backup "$SRC_URL" nomigr 2> "$TMP/bk2.err")" || { cat "$TMP/bk2.err"; die "backup tanpa supabase_migrations gagal"; }
pass "backup tanpa schema supabase_migrations berhasil"
if run_restore "$BK2" "$DST_URL_BASE/r3" "" "$BK2.counts.tsv" > "$TMP/restore2.out" 2>&1; then pass "restore-test #2 lulus"; else fail "restore-test #2 gagal"; sed 's/^/        /' "$TMP/restore2.out"; fi
check "dump #2 tanpa entri supabase_migrations" bash -c "
  export AGE_IDENTITY_FILE='$TMP/keys/id.txt'; age -d -i \"\$AGE_IDENTITY_FILE\" '$BK2' > '$TMP/d2.pgdump' && ! pg_restore --list '$TMP/d2.pgdump' | grep -q supabase_migrations; rm -f '$TMP/d2.pgdump'"
check "dump #1 memuat supabase_migrations" bash -c "
  age -d -i '$TMP/keys/id.txt' '$BK1' > '$TMP/d1.pgdump' && pg_restore --list '$TMP/d1.pgdump' | grep -q supabase_migrations; rm -f '$TMP/d1.pgdump'"
BK3="$(BACKUP_WRITE_COUNTS=0 run_backup "$SRC_URL" ci 2>/dev/null)" || die "backup mode CI (BACKUP_WRITE_COUNTS=0) gagal"
[[ -s "$BK3" && ! -e "$BK3.counts.tsv" ]] && pass "mode CI: BACKUP_WRITE_COUNTS=0 -> tidak ada counts.tsv (artifact publik tak bocor metrik)" || fail "counts.tsv muncul di mode CI"
check "TMPDIR tetap bersih" bash -c "[ -z \"\$(ls -A '$TMP/tmpdir')\" ]"

echo
if ((FAILS == 0)); then
  echo "VERIFY-ROUNDTRIP: SEMUA LULUS"
else
  echo "VERIFY-ROUNDTRIP: $FAILS PEMERIKSAAN GAGAL"
  exit 1
fi
