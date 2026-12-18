# Postgres lokal tanpa Docker (pengganti `supabase start`)

Menjalankan semua `supabase/migrations/*.sql` dan uji pgTAP `supabase/tests/**/*.sql` di Postgres 17 biasa dengan shim Supabase minimal. Tujuan: skrip migrasi (`transform-load`, `reconcile`, dst.) bisa diuji end-to-end tanpa Supabase asli. Hanya lokal; tidak menyentuh jaringan Appwrite/Supabase.

## Prasyarat

- PostgreSQL 17 (`pg_ctl`, `initdb`, `psql`, `pg_config`). Bila lewat brew user-level: `export PATH=$HOME/.brew/opt/postgresql@17/bin:$PATH` (skrip juga mencoba path itu sendiri; override dengan `PG_BIN`).
- Node 24 dan `cd scripts/migration && npm ci` untuk skrip TypeScript.
- Opsional untuk uji SQL: pgTAP (lihat di bawah).

## Pemakaian

```bash
cd scripts/migration/local-pg
./local-pg.sh up        # init (sekali) + start cluster
./local-pg.sh reset     # drop & buat ulang DB, apply shim.sql + semua migration berurutan
./local-pg.sh url       # postgresql://postgres@127.0.0.1:54329/postgres
./local-pg.sh psql      # shell psql (atau: psql -c "select 1")
./local-pg.sh status
./local-pg.sh down
./test-harness.sh            # reset + smoke check (exit non-zero bila gagal)
./test-harness.sh --pgtap    # + uji pgTAP repo
```

Skrip migrasi yang konek langsung via `pg` cukup diberi hasil `./local-pg.sh url` sebagai connection string.

| Hal | Nilai |
|---|---|
| Data cluster | `$MIGRATION_DATA_ROOT/pgdata-local` (default `~/migration-data`), di luar repo |
| Log | `$MIGRATION_DATA_ROOT/pgdata-local.log` |
| Port / listen | 54329, `127.0.0.1` saja, tanpa unix socket |
| Auth | trust (siapa pun di mesin ini bisa konek sebagai superuser `postgres`) |
| DB | `postgres` |
| Durabilitas | `fsync=off`; data uji, bisa hilang bila crash |

`reset` menerapkan tiap migration dengan `--single-transaction`, berhenti di error pertama (exit non-zero). Urutan: numerik menurut awalan nama file. Tabel versi migration (`supabase_migrations`) tidak dibuat.

## Isi shim (`shim.sql`)

Hanya untuk lokal; berisi header peringatan. Meniru:

- role `anon`, `authenticated`, `service_role` (bypassrls), `authenticator`, `supabase_auth_admin`, `supabase_storage_admin`; default privileges schema `public` seperti Supabase (migration 0011 mencabut sebagian);
- schema `extensions` (pgcrypto, uuid-ossp) dan `search_path` database `"$user", public, extensions`;
- schema `auth`: `users` (kolom GoTrue), `identities`, `uid()`, `role()`, `email()`, `jwt()` (baca `request.jwt.claims`);
- schema `storage`: `buckets`, `objects` (RLS aktif), `foldername/filename/extension`;
- schema `cron`: lewat ekstensi stub `ext/pg_cron.control` + `ext/pg_cron--1.6.sql` (`cron.schedule` upsert per nama, `unschedule`, `alter_job`, tabel `cron.job`). `local-pg.sh` menyalinnya ke direktori extension PostgreSQL user-level (dilewati bila pg_cron asli terdeteksi). Perlu karena migration memanggil `create extension if not exists pg_cron` apa adanya;
- publication `supabase_realtime` (kosong; migration 0013 mengisi).

## pgTAP

Uji memanggil `create extension pgtap with schema extensions`, jadi pgTAP harus terpasang di instalasi Postgres. brew tidak punya formula pgTAP; pasang dari source (butuh `make`, `curl`, akses ke github.com):

```bash
./local-pg.sh install-pgtap     # unduh v1.3.3, build, install user-level (di luar repo)
./local-pg.sh pgtap             # semua file; atau: ./local-pg.sh pgtap ../../../supabase/tests/rls.test.sql
```

Keluaran per file: `file  status  ok  not_ok  rencana`. Log mentah di `$MIGRATION_DATA_ROOT/pgtap-out/`. `pg_prove` tidak dipakai; TAP dihitung dari keluaran psql (`ok N`, `not ok N`, `1..N`, baris `# Looks like`).

## Batasan

Tidak ada: GoTrue (signup/login/admin API/JWT), Storage API (hanya tabel; upload/signed URL tidak jalan), PostgREST, Realtime (publication ada, server tidak), pg_cron asli (job hanya tercatat, tidak pernah jalan), Vault, pg_graphql, pg_net. Skrip yang memakai `@supabase/supabase-js` ke `127.0.0.1:54321` tidak bisa dipakai di sini; yang konek langsung via `pg` bisa. Role `postgres` lokal adalah superuser asli (di Supabase bukan); perilaku RLS tetap sama karena uji memakai `set role authenticated|anon`.
