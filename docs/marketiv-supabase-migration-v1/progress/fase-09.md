# Fase 09 — Tooling migrasi data & gladi resik

- Tanggal: 2026-12-17 s.d. 2026-12-18
- PR: (diisi setelah push)
- Status: **sebagian**. Tooling selesai dan terbukti di fixture sintetis DAN di backup produksi 2026-10-31 (`~/Downloads/backup_marketiv`) pada Postgres 17 lokal. **Gladi di Supabase staging BELUM dilakukan** (butuh service role staging, lihat blokir 2). Jendela maintenance belum bisa ditetapkan (durasi lokal tidak mewakili staging/jaringan nyata).


## Gladi lokal dengan backup produksi nyata (2026-10-31)
Pemilik menyediakan `~/Downloads/backup_marketiv` (hasil `backup/export-appwrite-backup.mjs` dari project prod `6a8c45ef0023ae195594`, 31 Okt 2026). `import-backup.ts` mengubahnya menjadi layout run-dir (hanya membaca backup; guard menolak backup dari project selain prod; jumlah baris dicocokkan dengan manifest backup). Alur: `import-backup` → `import-users` → `transform-load --require-empty` → `copy-storage` → `reconcile`, di Postgres lokal (`rehearse-local.sh`, `FROM_BACKUP=<folder>`).

- Isi backup: 15 akun Auth, 14 baris users, 9 umkm_profiles, 4 creator_profiles, 6 campaigns, 6 briefs v2, 2 claims, 16 notifications, 14 wallets (semua saldo 0), 1 ai_request; tabel uang (payments, transactions, escrows, withdrawals, orders…) kosong; file: avatars 1, logos 6, campaign-assets 6 (13 file, 5,4 MB). Hash password: 11× `argon2id m=65536,t=4,p=3`, 2× `m=7168,t=5,p=1`, 2 akun tanpa password (Google) — sesuai audit A7/A8.
- Hasil: **GO** (13 cek PASS), rerun penuh = snapshot DB identik. Terverifikasi di DB: 15 `auth.users`, 14 `users`, tepat 1 admin (allowlist), 6 campaign → `draft` (A1), 13 objek storage, 14 wallet saldo 0, `legacy_user_map` 15.
- Temuan data nyata (keputusan perlu persetujuan pemilik, dicatat sebagai `--allow-reject`): (1) 1 `ai_requests` tanpa `user_id` → reject `not_null_violation:user_id` (log AI tanpa pengguna; tidak dimigrasi); (2) wallet milik akun Auth tanpa baris users (A5, `6aba8a340034686abc0f`, saldo 0) tidak bisa dimuat (FK) → reject `wallet_user_tanpa_baris_users`. Sebelumnya wallet ini hilang diam-diam di transform; kini di-flag + diuji.
- Batas: backup = snapshot 48 hari lalu, bukan keadaan hidup. Audit ulang prod dan export baru tetap wajib sebelum cutover. Hanya `--target local`.

## Blokir akses (hasil sesi ini)

1. **Appwrite produksi `6a8c45ef0023ae195594` tidak terjangkau secara langsung** (gladi lokal memakai backup 2026-10-31, lihat bagian di atas). Chrome yang dipakai agen hanya login ke akun Appwrite yang berisi project `6a7c4a5d00027d86524c` (nama sama "Marketiv Production", DB ID sama; project yang di log Fase 0 ditandai **diabaikan**). Project itu kosong (0 user, 30 tabel 0 baris, 0 file, 2 Functions) — itu BUKAN bukti kehilangan data produksi. Produksi asli ada di akun/org lain. Akibatnya audit ulang vs baseline 2026-10-25 dan export prod langsung tidak dikerjakan.
   - Kesalahan agen: key baca-saja `fase9-readonly-20261217` terlanjur dibuat di project `…524c` (bukan `…8c45ef…`) setelah agen salah menyimpulkan ID di dokumen usang. Key hanya punya 10 scope `*.read`, kedaluwarsa 1 bulan, tidak dipakai untuk apa pun selain GET inventaris. **Hapus key itu di Console.** Berkasnya sudah dipindah ke `.secrets/WRONG-PROJECT-6a7c-appwrite-api-key.unused` dan tidak dimuat pemuat env.
2. **Service role / secret key staging Supabase tidak diambil.** Permintaan membaca nilai kunci dari dashboard ditolak pemeriksa izin sesi; agen berhenti (tidak ada jalan memutar). Hanya publishable key yang disimpan. Skema staging dibaca/ditulis lewat Supabase MCP terbatas ke ref `zwrzwkesaetzbnajjxqc`. Tanpa kunci itu: gladi staging, backup `pg_dump` staging, `reset-target` staging tidak dijalankan.

## Status task
- [x] `export-appwrite.ts` (lib bersama, run-dir di luar repo, total==baris, sha256, `--resume`) — teruji mock; belum terhadap Appwrite.
- [x] `export-storage.ts` (blob, metadata, owner dari `$permissions` + fallback DB) — teruji mock.
- [x] `import-users.ts` (Argon2id PHC apa adanya, Google tanpa hash, A5 tetap diimpor, admin allowlist, idempoten, `AuthAdminPort` REST/pg) — teruji port tiruan + Postgres lokal.
- [x] `transform-load.ts` + `mapping.ts` + `reset-target.ts` + `make-fixture.ts` (tahap 1–7, reject ke `migration_rejects` + jsonl, wallet dari ledger, A1/A4/A6) — teruji.
- [x] `copy-storage.ts` (upload + rewrite URL + peta `user_files`/`deliverables`) — teruji dengan `PgStoragePort`; Storage API asli belum.
- [x] `reconcile.ts` (13 cek termasuk `l-content`; satu selisih = NO-GO) — teruji, termasuk bukti NO-GO.
- [x] Backup Supabase terenkripsi (workflow + skrip + uji round-trip lokal) — secret/keypair = PEMILIK; belum dijalankan di GitHub.
- [x] Runbook final `10-cutover.md` + `runbook/cutover-checklist.md` — kolom durasi `TBD-GLADI`.
- [ ] Gladi di STAGING (data prod/backup), QA login akun migrasi, jendela maintenance — **belum** (butuh service role staging). Gladi lokal dengan backup prod: selesai (GO).

## File dibuat / diubah
- `supabase/migrations/0030_claim_limit_zero.sql`, `0031_admin_refund_escrow.sql` — disalin tanpa ubah dari staging (md5 cocok); versi di `schema_migrations` staging diganti `0030`/`0031`.
- `supabase/migrations/0032_migration_rejects.sql` — tabel reject (RLS + deny restrictive + revoke); diterapkan ke staging (versi `0032`).
- `supabase/tests/{0001_schema_foundation,rls,read_creator}.test.sql` — 35 tabel; `read_creator` diselaraskan dengan arti `claim_limit=0` dari 0030 (tes usang).
- `scripts/migration/**` — lib bersama, `import-backup.ts` (backup prod → run-dir), 6 skrip + `reset-target`, fixture, `rehearse-local.sh`, `local-pg/` (Postgres lokal tanpa Docker + pgTAP), `backup-supabase/`, `backup/` (password 7z tak lagi di argv); `load-staging.ts` jadi shim.
- `.github/workflows/backup-supabase.yml`, `ci.yml` (job `migration-tools`).
- Docs: `09`, `10-cutover`, `env-inventory`, `runbook/backup-restore.md`, `runbook/cutover-checklist.md`, `scripts/migration/README.md`.

## Keputusan & deviasi
- **D1–D11 dari pemilik dipatuhi**, kecuali yang terblokir: D6 (pembersihan/backup staging) **tidak dijalankan** — tanpa service role tak ada gladi, jadi menghapus data uji tim tidak ada gunanya; 4 cron staging tetap aktif dan tak disentuh.
- Rehearsal memakai Postgres 17 lokal (Docker tidak aktif, tanpa sudo): shim `auth`/`storage`/`cron` ada di `local-pg/shim.sql`; GoTrue, Storage API, Realtime, pg_cron asli TIDAK ada. `PgAuthAdmin`/`PgStoragePort` hanya `--target local`.
- Guard diperketat setelah review keamanan: ref staging **dikunci di kode** (`lib/guard.ts`), URL harus `https://<ref>.supabase.co` persis, URL DB ditolak bila memuat `host/hostaddr/user/…`, endpoint Appwrite dikunci ke `*.cloud.appwrite.io`.
- Aturan wallet-dari-ledger (D9): L1..L9 di header `lib/transform-ledger.ts`. Reward legacy `pending/processing` (belum matang) **ditolak** `reward_pending_belum_matang`; keputusan pemilik: mature manual atau `--allow-reject` (prod diperkirakan 0 ledger, tak berdampak).
- `deadline` tanpa zona dianggap WIB. Wallet legacy dibandingkan dengan hasil ledger (flag, bukan saldo).
- Skema Supabase: `user_files.storage_file_id` = PATH objek; `deliverables.file_id` = `user_files.id` (dokumen 09 lama keliru).
- `src/types/supabase.ts` BELUM diregenerasi untuk `migration_rejects` (butuh Supabase lokal asli); skrip migrasi memakai klien tanpa tipe.

## Hasil verifikasi
| Perintah / skenario | Hasil |
|---|---|
| `scripts/migration`: `npm run typecheck` | lulus |
| `scripts/migration`: `npm test` (tanpa DB) | 273 tes: 222 lulus, 51 skip (butuh PG), 0 gagal |
| `scripts/migration`: `npm run test:int` dengan Postgres lokal | 273/273 lulus |
| pgTAP (`local-pg.sh pgtap`, DB di-reset dulu) | 24 berkas, 0 gagal (585 asersi; baru `migration_rejects.test.sql`) |
| Root: `npm run typecheck`, `npm test -- --run` | lulus; 984 tes lulus |
| Root: `npm run lint` | 4 error lama (komponen create-campaign/demo bar; CI non-blocking), 47 warning; tidak ada file `src/` yang saya ubah |
| `admin/`: typecheck + `npm test -- --run` | lulus; 178 tes lulus |
| Backup: `verify-roundtrip.sh`, `backup-storage.test.mjs` (4/4), self-test arsip 7z | lulus |
| Gladi lokal 1 (fixture bersih) → `reconcile` | **GO**, 0 reject |
| Gladi lokal dengan BACKUP PROD 2026-10-31 (14 user, 6 campaign, 13 file) + 2 allow-reject yang dijelaskan | **GO**; rerun identik |
| Rerun penuh pada DB terisi | snapshot DB (hitungan, saldo, updated_at, rejects) identik; GO |
| Gladi lokal 2 (dari kosong via `reset-target`) | **GO** |
| Dataset ber-ledger sintetis `--scale 20` (D9: 200 pasang UMKM/kreator, 913 transaksi) | **GO**, `finance_reconciliation` diff = 0 |
| Saldo satu wallet dirusak (+1) | **NO-GO** (exit 1) — bukti reconcile bekerja |
| Fixture anomali | reject persis `expected.json` (diperiksa otomatis), exit 1 |
| Scan rahasia di diff | hanya placeholder/uji |

Durasi gladi LOKAL (fixture kecil; tidak mewakili data/jaringan nyata): import-users 0,4 dtk · transform-load 0,5 dtk · copy-storage 0,7 dtk · reconcile 0,6 dtk ≈ 2,2 dtk total; skala 20: 0,9 / 1,1 / 0,6 / 0,6 dtk. **Jendela maintenance tidak ditetapkan**; rumus ada di `10-cutover.md` §4.

## Review independen
- R1 (kebenaran/idempotensi): tidak ada bug KRITIS; 1 TINGGI (reconcile bisa false-GO lewat penghitungan reject) dan beberapa SEDANG (drift isi tak terdeteksi, `--refresh` membalik rewrite URL, ledger refund/withdrawal gagal) — **semua sudah diperbaiki + diuji**.
- R2 (keamanan): 2 TINGGI (bypass guard URL DB, ref staging tak dikunci) + SEDANG — **diperbaiki**. Sisa RENDAH: sequence identity `migration_rejects_id_seq` tak di-revoke eksplisit (belum diverifikasi di Supabase asli), pin action ke SHA (ikut konvensi `ci.yml`: tag major), cek `startsWith` tanpa `realpath` di skrip backup `.mjs`.
- R3 (kualitas uji): 47 mutan diuji, 44 mati; yang selamat sudah ditutup uji baru (blob sama-ukuran-isi-beda → `blob_rusak`, invarian `pending_balance=0`, pgTAP `migration_rejects`); `test:int` dua kali berturut-turut hijau (tak flaky). Catatan: pgTAP harus dijalankan pada DB hasil `local-pg.sh reset` (data sisa `test:int` membuat 2 berkas pgTAP lama gagal). Lima mutan guard/parser terakhir tak sempat dijalankan R3, dua di antaranya saya cek manual (guard, allowlist: terbunuh).

## Env / secret baru (nama saja)
Lihat `env-inventory.md` bagian "Tooling migrasi data": `MIGRATION_DATA_ROOT`, `APPWRITE_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STAGING_DB_URL`, `APP_ORIGIN`, `RECONCILE_*`; GitHub: `SUPABASE_DB_URL`, `BACKUP_AGE_RECIPIENT`.

## NEEDS_OWNER_ACTION
1. **Appwrite prod (untuk audit ulang/export baru)**: login ke akun Appwrite pemilik project `6a8c45ef0023ae195594`, buat key baca-saja (scope `databases/collections/tables/rows/documents/buckets/files/users/functions/sites .read`, kedaluwarsa ≤ 30 hari), simpan ke `~/migration-data/.secrets/appwrite-api-key` (izin 0600). Lalu `export-appwrite --appwrite prod --dry-run` untuk audit ulang vs baseline 2026-10-25 (data berumur 50+ hari; org turun ke Free 2026-11-08).
2. **Hapus** key `fase9-readonly-20261217` di project `6a7c4a5d00027d86524c` (salah project; tidak dipakai).
3. **Staging**: salin secret key project `zwrzwkesaetzbnajjxqc` ke `.secrets/supabase-service-role-key` dan connection string pooler session (5432) ke `.secrets/supabase-staging-db-url` (jangan reset password DB). Lalu jalankan runbook gladi di `scripts/migration/README.md`.
4. Backup GitHub: buat keypair age dengan `age-keygen -pq=false`, set `SUPABASE_DB_URL`, `BACKUP_AGE_RECIPIENT`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, jalankan workflow manual pertama, uji restore (`runbook/backup-restore.md`).
5. D8: plan Supabase prod, Midtrans sandbox E2E, Google OAuth + SMTP prod, Site URL/redirect/rate limit prod, SSO Netlify, DNS marketiv.id (detail di `10-cutover.md` P1–P15).
6. Keputusan reward pending legacy (L3) bila prod ternyata punya ledger.
7. Putuskan data staging: migration `0030/0031/0032` sudah di staging; advisor keamanan hanya 1 WARN (leaked password protection: fitur Pro).

## Isu terbuka
- Jalur REST (supabase-js/PostgREST/Storage API asli) hanya diuji dengan klien tiruan; gladi pertama di staging wajib `--dry-run` lalu `--limit` kecil.
- Login password lama varian hash `m=65536,t=4,p=3` (11 user) belum pernah diuji di GoTrue asli — hanya bukti hash tingkat unit; varian `m=7168,t=5,p=1` teruji (Spike 1). Rencana B (reset paksa) ada di `10-cutover.md`.
- Export bukan snapshot point-in-time; reconcile membandingkan dengan export (butuh freeze Appwrite saat cutover).
- `finance_reconciliation` staging punya 2 selisih lama (kartu M-012: wallet creator1/creator2 tanpa ledger); tak disentuh.

## Isu untuk fase lain
- **Fase 10**: `MAINTENANCE_MODE` + `/api/health` belum ada di kode (desain di `10-cutover.md` §5); `--target prod` belum diimplementasikan di tooling (perlu ref prod terpin + konfirmasi ganda); `prompts/fase-10.md` menyebut merge ke branch produksi "belum di-deploy" padahal auto-publish production aktif; Netlify SSO dan dua site prod (user + admin = 30 kredit); Midtrans `NEXT_PUBLIC_MIDTRANS_ENV` prod masih `sandbox`.
- **Fase 11**: regenerasi `src/types/supabase.ts` (`npm run db:types`, butuh Supabase lokal) memuat `migration_rejects`; hapus `scripts/migration/load-staging.ts` shim dan env Appwrite usang.
- Sentry browser tidak aktif: pemantauan pasca-cutover lewat log Netlify/Supabase + `finance_reconciliation`.

## Catatan serah-terima
Mulai dari `scripts/migration/README.md`. Jangan jalankan `supabase db reset --linked`. Dump/export hanya di `$MIGRATION_DATA_ROOT` (di luar repo), hapus sesuai prosedur `10-cutover.md` (cutover + 30 hari). Alat terpasang di mesin dev: `age`, `postgresql@17` (brew user-level) dan pgTAP v1.3.3 (build user-level + stub pg_cron di sharedir brew).
