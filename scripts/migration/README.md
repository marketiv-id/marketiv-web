# Tooling migrasi Appwrite → Supabase (Fase 9)

Paket terisolasi (tidak memengaruhi `package.json` root). Node ≥ 24.7 untuk uji penuh (fixture memakai `crypto.argon2Sync`); skrip sendiri jalan di Node ≥ 22.18 (type stripping). Dokumen: `docs/marketiv-supabase-migration-v1/09-migrasi-data.md` (scope), `10-cutover.md` (runbook), `runbook/backup-restore.md`.

```bash
cd scripts/migration && npm ci && npm run typecheck && npm test
```

## Prinsip

- **Semua data hidup DI LUAR repo**: `$MIGRATION_DATA_ROOT/<run-id>/` (default `~/migration-data`, izin 0700/0600). Run-dir di dalam repo ditolak (exit 3). Dump berisi PII dan hash password: jangan di-commit, hapus sesuai prosedur di `10-cutover.md`.
- **Idempoten**: aman diulang. `INSERT … ON CONFLICT DO NOTHING` (saldo wallet dan `updated_at` tidak ditimpa); `--refresh` baru boleh DO UPDATE; `--require-empty` menolak target tidak kosong.
- **Guard tujuan Supabase** (`lib/guard.ts`): ref staging DAN ref prod di-hardcode (staging `zwrzwkesaetzbnajjxqc`, prod `ysbarznhzltqvyzlduoo`); env `SUPABASE_STAGING_REF` / `SUPABASE_PROD_REF` hanya boleh sama persis dengan pin (beda = exit 3, bukan override). `--target prod` aktif dengan pagar berlapis, lihat bagian "Target prod". Appwrite: project id dikunci di `lib/guard.ts` (prod `6a8c45ef0023ae195594`; `6a7c4a5d00027d86524c` adalah project yang diabaikan).
- **Appwrite read-only**: hanya GET/list.
- Log satu JSON per baris (allowlist field); tidak ada email/nama/URL/hash/secret di log, state, laporan.

Layout run-dir: `run.json`, `export/{manifest.json,tables/<id>.jsonl,auth/users.jsonl}`, `storage/{manifest.json,<bucket>/_files.jsonl,<bucket>/blobs/<fileId>,path-map.jsonl}`, `state/<step>.json`, `logs/<step>.jsonl`, `reports/`, `rejects/<tabel>.jsonl`. Run-id: `YYYYMMDDTHHMMSSZ-<kind>-<target>` (`rehearsal1|rehearsal2|synthetic|cutover|test`).

## Flag bersama

`--target local|staging|prod` · `--run-dir` / `--run-id` · `--dry-run` · `--confirm-ref <ref>` · `--only a,b` · `--batch-size N` (200) · `--resume` · `--limit N` · `--require-empty` · flag tak dikenal ditolak.

Exit code: `0` sukses · `1` selesai tapi ada reject/selisih (reconcile 1 = **NO-GO**) · `2` salah pakai · `3` guard menolak · `4` jaringan/auth (boleh diulang) · `5` prasyarat tak terpenuhi · `130` interupsi.

## Skrip (urutan gladi/cutover)

| Urutan | Skrip | Fungsi |
|---|---|---|
| 1 | `export-appwrite.ts --appwrite prod` | Export semua tabel + akun Auth; verifikasi baris == total Appwrite; sha256; `--resume`. |
| 1 | `import-backup.ts --backup-dir <folder>` | Alternatif export: ubah hasil `backup/export-appwrite-backup.mjs` (backup prod) jadi run-dir yang sama; guard project prod + cocokkan jumlah baris. |
| 1 | `export-storage.ts` | Unduh file per bucket + metadata (owner dari `$permissions`, fallback dari baris DB). |
| 2 | `import-users.ts [--no-passwords]` | `auth.users` lewat Admin API dengan hash Argon2id apa adanya; isi `legacy_user_map`; admin hanya allowlist. `--auth-backend pg` hanya `--target local`. |
| 3 | `transform-load.ts [--refresh] [--allow-reject tabel:alasan]` | Tahap 1–6 + pasca-muat (wallet dibangun dari ledger, backfill kuota, `shared_with_order_id`); reject ke `migration_rejects` + `rejects/*.jsonl`. |
| 4 | `copy-storage.ts --phase upload\|rewrite\|all` | Upload ke `{bucket}/{user_uuid}/{legacy_file_id}.{ext}`; tulis ulang kolom URL; peta `user_files.storage_file_id` / `deliverables.file_id`. Butuh env `APP_ORIGIN` untuk URL privat. |
| 5 | `reconcile.ts [--fail-on-warn] [--cutover]` | Laporan `reports/reconcile-<ISO>.{md,json}`; satu selisih = NO-GO. |
| – | `reset-target.ts --yes-wipe` | Kosongkan target gladi (staging/local) tanpa menyentuh skema/bucket/cron. Dilarang untuk non-staging. JANGAN `supabase db reset --linked`. |
| – | `login-hash-check.ts --target staging --confirm-ref <ref>` | Uji login hash Argon2id KEDUA varian prod di GoTrue asli dengan akun sintetis (dibersihkan). |
| – | `make-fixture.ts --out <run-dir> [--anomalies] [--synthetic-ledger --scale N]` | Fixture sintetis berbentuk export (tanpa PII). |
| – | `rehearse-local.sh` | Gladi end-to-end lokal (fixture → import → transform → copy → reconcile) + durasi. |
| – | `local-pg/` | Postgres 17 lokal tanpa Docker (shim Supabase) untuk uji + pgTAP. |
| – | `backup-supabase/`, `backup/` | Backup Supabase terenkripsi age + uji restore; backup Appwrite (7z AES). |

Contoh gladi lokal:

```bash
scripts/migration/local-pg/local-pg.sh up && scripts/migration/local-pg/local-pg.sh reset
cd scripts/migration && REQ_EMPTY=1 ./rehearse-local.sh gladi --reset
# dari backup prod: FROM_BACKUP=~/Downloads/backup_marketiv ALLOW_REJECT='ai_requests:not_null_violation,wallets:wallet_user_tanpa_baris_users' REQ_EMPTY=1 ./rehearse-local.sh bk --reset
# fixture ber-ledger skala (D9): ./rehearse-local.sh d9 --synthetic-ledger --scale 20 --reset
```

## Target prod (`--target prod`)

Prod HANYA lolos bila semua pagar terpenuhi; satu pun gagal = exit 3 sebelum koneksi apa pun dibuat. Pesan penolakan hanya menyebut NAMA env, tidak nilainya.

| Pagar | Aturan |
|---|---|
| Ref terkunci | `ysbarznhzltqvyzlduoo` di `lib/guard.ts`. `SUPABASE_PROD_REF` (bila ada di env) harus sama persis; beda = ditolak. |
| `--confirm-ref` | Wajib untuk skrip yang menyentuh Supabase (`import-users`, `transform-load`, `copy-storage`, `reconcile`); harus sama persis dengan ref terkunci (ref staging ditolak). |
| `--require-empty` | Wajib untuk skrip penulis (`import-users`, `transform-load`, `copy-storage --phase upload\|all`) kecuali `--dry-run`. `copy-storage --phase rewrite` tidak butuh (objek sudah ada). Pengecekan "prod kosong": `import-users` = `auth.users` DAN `legacy_user_map` 0; `transform-load` = SEMUA tabel data 0 (walau `--only` menyempit); `copy-storage` = semua bucket tanpa objek. Di prod, `--resume` hanya melewati pengecekan bila ada state sebelumnya yang cocok (run-dir baru dengan `--resume` tetap dicek). Di target lain flag ini berperilaku seperti semula (`import-users`/`copy-storage` mengabaikannya). |
| URL | `SUPABASE_PROD_URL` = `https://ysbarznhzltqvyzlduoo.supabase.co` persis: https, tanpa userinfo/path/port/query/fragment, tanpa huruf besar, tanpa subdomain lain. |
| DB URL (opsional) | `SUPABASE_PROD_DB_URL`: host `db.<ref prod>.supabase.co`, atau pooler `*.pooler.supabase.com` dengan user `postgres.<ref prod>`; port kosong/5432/6543; parameter `host/hostaddr/user/service/options/port/dbname/password` di query ditolak; multi-host ditolak. |
| Kunci | `SUPABASE_PROD_SERVICE_ROLE_KEY`; bila berformat JWT dan memuat klaim `ref`, harus = ref prod. |
| Env tidak campur | Pada `--target prod` env berikut HARUS kosong: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STAGING_REF`, `SUPABASE_STAGING_DB_URL`, semua `APPWRITE_STAGING_*`; `APPWRITE_PROJECT_ID` (bila ada) harus project prod, `APPWRITE_ENDPOINT` (bila ada) harus Appwrite Cloud. Berlaku untuk SEMUA skrip bertarget prod (termasuk `import-backup`, export). |
| Tanpa silang | `SUPABASE_PROD_*` hanya dibaca saat target prod; target local/staging tidak pernah membacanya (hanya log "tidak dibaca" bila ada) dan prod tidak pernah memakai `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_STAGING_*`. |
| `--allow-reject` | Wildcard (`tabel:*`, `*:alasan`, `*:*`) ditolak di `transform-load` dan `reconcile` pada target prod; `reconcile --cutover` juga menolaknya lewat cek `j-rejects`. Tulis token persis. |
| Tidak boleh prod | `reset-target` dan `login-hash-check` menolak `--target prod` (exit 3). `export-appwrite`/`export-storage` untuk target prod hanya dengan `--appwrite prod`. |

Mapping nama env (berkas env operator `supabase-prod.env` -> yang dibaca skrip): `SUPABASE_PROD_URL`, `SUPABASE_PROD_SERVICE_ROLE_KEY`, `SUPABASE_PROD_DB_URL` dibaca apa adanya; `SUPABASE_PROD_REF` hanya pembanding terhadap pin; `SUPABASE_PROD_ANON_KEY`, `SUPABASE_PROD_SECRET_KEY`, `SUPABASE_PROD_DB_PASSWORD` tidak dipakai skrip ini.

`import-backup --target prod` tidak membuka koneksi apa pun: hanya membaca folder backup (project di manifest wajib prod Appwrite) dan menulis run-dir lokal di luar repo; `--target` hanya menamai run (`<ts>-<kind>-prod`), kind default `cutover` (selain prod: `rehearsal1`).

Contoh (nilai dimuat dari berkas env operator di luar repo; jangan di-`echo`; env staging/Appwrite-staging harus di-unset; `--allow-reject` hanya dua reject data backup yang sudah dijelaskan; `copy-storage --allow-reject` memakai format lain, alasan saja):

```bash
cd scripts/migration
REF=ysbarznhzltqvyzlduoo
RUN="$HOME/migration-data/$(date -u +%Y%m%dT%H%M%SZ)-cutover-prod"
ALLOW='ai_requests:not_null_violation:user_id,wallets:wallet_user_tanpa_baris_users'
node import-backup.ts --target prod --backup-dir ~/Downloads/backup_marketiv --run-dir "$RUN" --kind cutover
node import-users.ts   --target prod --confirm-ref "$REF" --run-dir "$RUN" --dry-run
node import-users.ts   --target prod --confirm-ref "$REF" --run-dir "$RUN" --require-empty
node transform-load.ts --target prod --confirm-ref "$REF" --run-dir "$RUN" --dry-run --allow-reject "$ALLOW"
node transform-load.ts --target prod --confirm-ref "$REF" --run-dir "$RUN" --require-empty --allow-reject "$ALLOW"
node copy-storage.ts   --target prod --confirm-ref "$REF" --run-dir "$RUN" --phase upload --require-empty
APP_ORIGIN=https://marketiv.id node copy-storage.ts --target prod --confirm-ref "$REF" --run-dir "$RUN" --phase rewrite
APP_ORIGIN=https://marketiv.id node reconcile.ts --target prod --confirm-ref "$REF" --run-dir "$RUN" --fail-on-warn --cutover --allow-reject "$ALLOW"
```

Gladi staging (butuh `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STAGING_REF`, opsional `SUPABASE_STAGING_DB_URL`, `APP_ORIGIN`):

```bash
node export-appwrite.ts --target staging --appwrite prod --run-id "$(date -u +%Y%m%dT%H%M%SZ)-rehearsal1-staging"
node export-storage.ts  --target staging --run-dir "$RUN"
node import-users.ts    --target staging --confirm-ref "$SUPABASE_STAGING_REF" --run-dir "$RUN"
node transform-load.ts  --target staging --confirm-ref "$SUPABASE_STAGING_REF" --run-dir "$RUN" --require-empty
node copy-storage.ts    --target staging --confirm-ref "$SUPABASE_STAGING_REF" --run-dir "$RUN"
node reconcile.ts       --target staging --confirm-ref "$SUPABASE_STAGING_REF" --run-dir "$RUN"
```

## Aturan transform yang perlu diketahui

- **Wallet** tidak dimuat dari kolom Appwrite: saldo = Σ ledger berarah (`private.ledger_direction`), dihitung SETELAH `transactions` dimuat. Wallet legacy dibandingkan dan menghasilkan flag reject (`wallet_tanpa_ledger`, `wallet_selisih_ledger`, …). Aturan reward legacy L1..L9: header `lib/transform-ledger.ts`.
- **A1** campaign `active` tanpa payment paid → `draft`, `remaining_budget=0`, `spent_amount=0`, `published_at=null`; `budget` tetap (keputusan D4).
- **Admin**: `app_metadata.role='admin'` (import-users) + `users.role='admin'` + `status='active'` (transform-load) hanya untuk Appwrite userId `6a8cd8c4002ecd2aac61`.
- `otp_rate_limits` tidak dimigrasi; `admin_actions`/`payment_events` tak punya sumber.
- `deadline` tanpa zona dianggap WIB (+07:00) dan dicatat.
- `user_files.storage_file_id` = PATH objek Storage; `deliverables.file_id` = `user_files.id`.

## Uji

`npm test` (tanpa DB; uji yang butuh Postgres skip otomatis). Uji guard prod memakai nilai PALSU dan proses anak dengan env bersih: tidak ada koneksi ke Supabase/Appwrite nyata. Integrasi `--require-empty` prod memakai DB klon di Postgres lokal (label target `prod` diinjeksikan; tidak ada koneksi ke prod). Dengan Postgres lokal: `SUPABASE_STAGING_DB_URL=$(local-pg/local-pg.sh url) npm run test:int`. pgTAP repo: `local-pg/local-pg.sh pgtap`.

`load-staging.ts` hanya shim (dipindah ke `import-users.ts` + `transform-load.ts`). Spike Fase 0 ada di `spikes/`; smoke finance di `smoke-*.ts`.
