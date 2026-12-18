# Fase 09 — Tooling migrasi data & gladi resik

- Tanggal: 2026-12-17 s.d. 2026-12-18
- PR: [#45](https://github.com/marketiv-id/marketiv-web/pull/45) (draft, base `migrasi-supabase`; branch `fase-9-migrasi-data`)
- Status: **hampir selesai**. Tooling terbukti di fixture, di backup produksi 2026-10-31 (`~/Downloads/backup_marketiv`, ditetapkan pemilik sebagai sumber data final karena akun Appwrite prod hilang) pada Postgres lokal, dan **dua gladi nyata di Supabase staging (2026-12-18) berakhir GO**. **Gladi 3 dengan DB URL staging (jalur pg penuh) juga GO** (12 cek PASS, total ≈ 65 dtk; cek f/h/k yang SKIP di jalur REST kini PASS). Jendela maintenance ditetapkan ulang di `10-cutover.md` §4 (propagasi DNS + sertifikat; tidak ada freeze data karena prod dimuat sebelum go-live). Yang belum: QA login akun migrasi nyata dengan password asli (pemilik, lewat deploy produksi Netlify yang belum dipublish), muat data ke Supabase prod, dan langkah manusia/DNS go-live.


## Gladi lokal dengan backup produksi nyata (2026-10-31)
Pemilik menyediakan `~/Downloads/backup_marketiv` (hasil `backup/export-appwrite-backup.mjs` dari project prod `6a8c45ef0023ae195594`, 31 Okt 2026). `import-backup.ts` mengubahnya menjadi layout run-dir (hanya membaca backup; guard menolak backup dari project selain prod; jumlah baris dicocokkan dengan manifest backup). Alur: `import-backup` → `import-users` → `transform-load --require-empty` → `copy-storage` → `reconcile`, di Postgres lokal (`rehearse-local.sh`, `FROM_BACKUP=<folder>`).

- Isi backup: 15 akun Auth, 14 baris users, 9 umkm_profiles, 4 creator_profiles, 6 campaigns, 6 briefs v2, 2 claims, 16 notifications, 14 wallets (semua saldo 0), 1 ai_request; tabel uang (payments, transactions, escrows, withdrawals, orders…) kosong; file: avatars 1, logos 6, campaign-assets 6 (13 file, 5,4 MB). Hash password: 11× `argon2id m=65536,t=4,p=3`, 2× `m=7168,t=5,p=1`, 2 akun tanpa password (Google) — sesuai audit A7/A8.
- Hasil: **GO** (13 cek PASS), rerun penuh = snapshot DB identik. Terverifikasi di DB: 15 `auth.users`, 14 `users`, tepat 1 admin (allowlist), 6 campaign → `draft` (A1), 13 objek storage, 14 wallet saldo 0, `legacy_user_map` 15.
- Temuan data nyata (keputusan perlu persetujuan pemilik, dicatat sebagai `--allow-reject`): (1) 1 `ai_requests` tanpa `user_id` → reject `not_null_violation:user_id` (log AI tanpa pengguna; tidak dimigrasi); (2) wallet milik akun Auth tanpa baris users (A5, `6aba8a340034686abc0f`, saldo 0) tidak bisa dimuat (FK) → reject `wallet_user_tanpa_baris_users`. Sebelumnya wallet ini hilang diam-diam di transform; kini di-flag + diuji.
- Batas: backup = snapshot 31 Okt 2026, bukan keadaan hidup. Audit ulang/export baru Appwrite **tidak dikerjakan** (akun hilang; lihat "Keputusan pemilik"); backup ini adalah sumber final. Gladi ini hanya `--target local`.

## Gladi di STAGING (2026-12-18, service role dari pemilik, jalur REST)
Sumber: backup prod 2026-10-31 (`import-backup`). Tanpa `SUPABASE_STAGING_DB_URL` (pemilik belum menyalin), jadi semua skrip memakai jalur REST/Admin API/Storage API ASLI (ini juga membuktikan jalur REST yang sebelumnya hanya diuji dengan klien tiruan).

Persiapan (D6): backup staging terenkripsi age (ekspor REST semua tabel public + Auth: `~/migration-data/backups/20261218T005206Z-staging-pre-gladi-rest.tar.age`, identity di `.secrets/age-identity`; bukan `pg_dump` karena tak ada DB URL) → 4 cron dijeda (`cron.alter_job`) → `reset-target` (REST) → verifikasi.
- Temuan: 2 baris `auth.users` hasil INSERT SQL (akun uji `dddd0000-…`, example.test) tak terlihat oleh Admin API `listUsers` sehingga `reset-target` melaporkan `authAfter: 0` padahal masih ada; dihapus manual lewat SQL. Catatan: verifikasi akhir `reset-target` via REST tidak bisa melihat baris Auth non-GoTrue; periksa `select count(*) from auth.users` setelah reset.

| Langkah | Gladi 1 | Gladi 2 (dari kosong) |
|---|---|---|
| `reset-target` | 30,2 dtk | 33,4 dtk |
| `import-backup` | 0,3 dtk | 0,3 dtk |
| `import-users` (15 akun, hash apa adanya) | 4,3 dtk | 4,7 dtk |
| `transform-load --require-empty` | 18,7 dtk | 17,4 dtk |
| `copy-storage` (13 file upload + 13 URL rewrite) | 16,2 dtk | 16,6 dtk |
| `reconcile` | 14,3 dtk, **GO** | 13,0 dtk, **GO** |

- Verifikasi tambahan via SQL (karena cek f/h/k = SKIP di REST): objek storage avatars 1 / logos 6 / campaign-assets 6 (= manifest), 0 `user_files` yatim, 0 sisa pola URL lama, 35 tabel, 8 bucket, `finance_reconciliation` diff 0, 15 `auth.users` dengan hash Argon2: **11× `m=65536,t=4,p=3` dan 2× `m=7168,t=5,p=1` tersimpan utuh**, tepat 1 admin (`app_metadata.role` dan `users.role`+`active`), 6 campaign `draft` (A1), 2 `migration_rejects` (yang dijelaskan).
- **Idempotensi di staging**: rerun penuh (`import-users` 15 dilewati, `transform-load`, `copy-storage`, `reconcile`) → md5 jumlah baris semua tabel, saldo wallet, `auth.users` (termasuk hash), jumlah objek, dan `users.updated_at` IDENTIK sebelum/sesudah.
- **Login hash (D1) di GoTrue asli**: `login-hash-check.ts` membuat akun sintetis untuk KEDUA varian lewat `createUser({password_hash})`; login password benar sukses, password salah ditolak, akun dibersihkan. Varian `m=65536,t=4,p=3` yang sebelumnya berisiko tinggi **lulus** (rencana B reset paksa tidak diperlukan untuk varian ini). Login akun migrasi nyata dengan password asli tetap QA pemilik.
- **D9 di staging (uang)**: fixture ber-ledger skala 3 (148 transaksi, 69 wallet, saldo total 1.531.520, 16 escrow held) → alur penuh → **GO**, `finance_reconciliation` diff 0. Satu saldo wallet diubah +1 lewat SQL → `reconcile` **NO-GO** (exit 1, `b-wallet` FAIL).
- Penutupan (I): `reset-target` terakhir (data pengguna + sintetis dihapus), verifikasi SQL: 35 tabel, 0 baris/`auth.users`/objek, 8 bucket, 30 migration; 4 cron DIAKTIFKAN lagi; advisor keamanan: 0 lint kritis (tersisa 1 WARN leaked password protection, fitur Pro, diterima). Export/blob berisi PII di run-dir gladi dihapus; Postgres lokal di-reset; `local-storage` dihapus.
- Jendela maintenance: subtotal skrip ≈ 52–54 dtk + reset. Tidak ada export/freeze Appwrite lagi; jendela utama = propagasi DNS + sertifikat Netlify (estimasi, bukan ukuran gladi), lihat `10-cutover.md` §4.

## Keputusan pemilik 2026-12-18 (sesi lokal lanjutan)
- Akun Appwrite prod `6a8c45ef0023ae195594` **hilang aksesnya** (pemilik tidak tahu akun/org-nya). **`~/Downloads/backup_marketiv` (2026-10-31) ditetapkan sebagai sumber data final**; menurut pemilik data live sama dengan backup itu. Audit ulang vs baseline dan export live tidak akan dikerjakan; gladi di bawah (memakai backup) dianggap gladi data nyata.
- Key `fase9-readonly-20261217` di project salah `6a7c4a5d00027d86524c` sudah **dihapus** (Console, 2026-12-18); dua key lain di project itu (`setup migrasi`, `kasa-migrasi-readonly`) tidak disentuh.
- Pemilik mengizinkan agen login/mengetik password sendiri; aturan agen tetap melarang memasukkan password, jadi connection string DB staging tetap harus ditaruh pemilik.
- Risiko diterima: jika data live ternyata berbeda dari backup, hasil gladi tidak mewakili; `reconcile` membandingkan dengan export/backup, bukan Appwrite hidup.

## Gladi 3 di STAGING dengan DB URL (2026-12-18, jalur pg penuh)
Sumber: backup prod 2026-10-31. Backup staging pra-gladi = `pg_dump -Fc` + age (`~/migration-data/backups/20261218T013319Z-staging-pre-gladi3.dump.age`). 4 cron dijeda saat gladi, diaktifkan lagi sesudahnya.
- Durasi: reset-target 10,1 dtk · import-backup 0,3 · import-users 4,5 · transform-load 11,5 · copy-storage 27,9 · reconcile 10,5 (total ≈ 65 dtk). Hasil **GO**; **12 cek PASS termasuk f (storage), h (yatim), k (health) yang sebelumnya SKIP lewat REST**; 0 reject tak diizinkan.
- Idempotensi: rerun `import-users` → `reconcile`; md5 hitungan semua tabel public, saldo wallet, `auth.users` (termasuk hash), `users.updated_at`, jumlah objek storage IDENTIK; GO lagi.
- Uji restore: `pg_dump` staging terisi → age → decrypt → `pg_restore` ke Postgres lokal; 35 tabel, semua jumlah baris sama dengan sumber.
- **Temuan + perbaikan**: dump awal tidak memuat schema `private` (20 fungsi, mis. `private.ledger_direction`, dan view `finance_reconciliation`) → 26 error restore. `backup-supabase/backup-local.sh` kini menyertakan `--schema=private` bila ada; restore 0 error, `verify-roundtrip.sh` lulus. (Workflow GitHub memakai skrip yang sama.)
- Penutupan: `reset-target` (0 `auth.users`/`users`/`wallets`/objek, 8 bucket, 30 migration), 4 cron aktif, advisor keamanan 0 lint kritis; export/blob/dump berisi data asli dihapus dari `~/migration-data` (tersisa laporan tanpa PII dan dump staging kosong).

## Blokir akses (hasil sesi sebelumnya)

1. **Appwrite produksi `6a8c45ef0023ae195594` tidak terjangkau secara langsung** (gladi lokal memakai backup 2026-10-31, lihat bagian di atas). Chrome yang dipakai agen hanya login ke akun Appwrite yang berisi project `6a7c4a5d00027d86524c` (nama sama "Marketiv Production", DB ID sama; project yang di log Fase 0 ditandai **diabaikan**). Project itu kosong (0 user, 30 tabel 0 baris, 0 file, 2 Functions) — itu BUKAN bukti kehilangan data produksi. Produksi asli ada di akun/org lain. Akibatnya audit ulang vs baseline 2026-10-25 dan export prod langsung tidak dikerjakan.
   - Kesalahan agen: key baca-saja `fase9-readonly-20261217` terlanjur dibuat di project `…524c` (bukan `…8c45ef…`) setelah agen salah menyimpulkan ID di dokumen usang. Key hanya punya 10 scope `*.read`, kedaluwarsa 1 bulan, tidak dipakai untuk apa pun selain GET inventaris. **Key itu sudah dihapus di Console (2026-12-18).** Berkasnya sudah dipindah ke `.secrets/WRONG-PROJECT-6a7c-appwrite-api-key.unused` dan tidak dimuat pemuat env.
2. **Service role staging**: agen tidak boleh membaca nilainya (ditolak pemeriksa izin dua kali); PEMILIK menaruhnya sendiri di `.secrets/supabase-service-role-key` → gladi staging berjalan (bagian di atas). Connection string Postgres staging kemudian ditaruh pemilik (lihat Gladi 3).

## Status task
- [x] `export-appwrite.ts` (lib bersama, run-dir di luar repo, total==baris, sha256, `--resume`) — teruji mock; tidak dijalankan terhadap Appwrite (akun hilang; sumber = `import-backup.ts`).
- [x] `export-storage.ts` (blob, metadata, owner dari `$permissions` + fallback DB) — teruji mock; tidak dijalankan terhadap Appwrite (file dari backup).
- [x] `import-users.ts` (Argon2id PHC apa adanya, Google tanpa hash, A5 tetap diimpor, admin allowlist, idempoten, `AuthAdminPort` REST/pg) — teruji port tiruan + Postgres lokal.
- [x] `transform-load.ts` + `mapping.ts` + `reset-target.ts` + `make-fixture.ts` (tahap 1–7, reject ke `migration_rejects` + jsonl, wallet dari ledger, A1/A4/A6) — teruji.
- [x] `copy-storage.ts` (upload + rewrite URL + peta `user_files`/`deliverables`) — teruji dengan `PgStoragePort` dan Storage API asli di staging (gladi 1-3).
- [x] `reconcile.ts` (13 cek termasuk `l-content`; satu selisih = NO-GO) — teruji, termasuk bukti NO-GO.
- [x] Backup Supabase terenkripsi (workflow + skrip + uji round-trip lokal) — run GitHub manual 50206404778 sukses di branch `fase-9-backup-fix` (dump + storage terenkripsi terdekripsi oleh pemilik); jadwal cron aktif setelah workflow ada di branch default `staging` (PR pemilik).
- [x] Runbook final `10-cutover.md` + `runbook/cutover-checklist.md` — ditulis ulang 2026-12-18 untuk skenario tanpa Appwrite hidup; durasi terisi dari gladi 1-3.
- [x] Gladi 1 dan 2 di STAGING (data = backup prod 2026-10-31), reconcile GO, idempotensi terbukti, login hash kedua varian terbukti. Gladi lokal: selesai (GO).
- [ ] QA login akun migrasi nyata dengan password asli (PEMILIK, di deploy produksi Netlify yang belum dipublish setelah data dimuat ke prod). Jendela maintenance sudah ditetapkan (`10-cutover.md` §4); angka propagasi DNS + sertifikat diukur saat go-live.

## File dibuat / diubah
- `supabase/migrations/0030_claim_limit_zero.sql`, `0031_admin_refund_escrow.sql` — disalin tanpa ubah dari staging (md5 cocok); versi di `schema_migrations` staging diganti `0030`/`0031`.
- `supabase/migrations/0032_migration_rejects.sql` — tabel reject (RLS + deny restrictive + revoke); diterapkan ke staging (versi `0032`).
- `supabase/tests/{0001_schema_foundation,rls,read_creator}.test.sql` — 35 tabel; `read_creator` diselaraskan dengan arti `claim_limit=0` dari 0030 (tes usang).
- `scripts/migration/**` — lib bersama, `import-backup.ts` (backup prod → run-dir), 6 skrip + `reset-target`, fixture, `rehearse-local.sh`, `local-pg/` (Postgres lokal tanpa Docker + pgTAP), `backup-supabase/`, `backup/` (password 7z tak lagi di argv); `load-staging.ts` jadi shim.
- `.github/workflows/backup-supabase.yml`, `ci.yml` (job `migration-tools`).
- Docs: `09`, `10-cutover`, `env-inventory`, `runbook/backup-restore.md`, `runbook/cutover-checklist.md`, `scripts/migration/README.md`.

## Keputusan & deviasi
- **D1–D11 dari pemilik dipatuhi.** D6 (backup + pembersihan staging) dijalankan setelah service role tersedia; backup lewat REST (bukan `pg_dump`, tak ada DB URL); 4 cron dijeda saat gladi lalu diaktifkan lagi.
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
| `scripts/migration`: `npm test` (tanpa DB) | 277 tes: 226 lulus, 51 skip (butuh PG), 0 gagal |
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

Durasi gladi LOKAL (fixture kecil; tidak mewakili data/jaringan nyata): import-users 0,4 dtk · transform-load 0,5 dtk · copy-storage 0,7 dtk · reconcile 0,6 dtk ≈ 2,2 dtk total; skala 20: 0,9 / 1,1 / 0,6 / 0,6 dtk. Jendela maintenance ditetapkan di `10-cutover.md` §4 (DNS + sertifikat; tanpa freeze).

## Review independen
- R1 (kebenaran/idempotensi): tidak ada bug KRITIS; 1 TINGGI (reconcile bisa false-GO lewat penghitungan reject) dan beberapa SEDANG (drift isi tak terdeteksi, `--refresh` membalik rewrite URL, ledger refund/withdrawal gagal) — **semua sudah diperbaiki + diuji**.
- R2 (keamanan): 2 TINGGI (bypass guard URL DB, ref staging tak dikunci) + SEDANG — **diperbaiki**. Sisa RENDAH: sequence identity `migration_rejects_id_seq` tak di-revoke eksplisit (belum diverifikasi di Supabase asli), pin action ke SHA (ikut konvensi `ci.yml`: tag major), cek `startsWith` tanpa `realpath` di skrip backup `.mjs`.
- R3 (kualitas uji): 47 mutan diuji, 44 mati; yang selamat sudah ditutup uji baru (blob sama-ukuran-isi-beda → `blob_rusak`, invarian `pending_balance=0`, pgTAP `migration_rejects`); `test:int` dua kali berturut-turut hijau (tak flaky). Catatan: pgTAP harus dijalankan pada DB hasil `local-pg.sh reset` (data sisa `test:int` membuat 2 berkas pgTAP lama gagal). Lima mutan guard/parser terakhir tak sempat dijalankan R3, dua di antaranya saya cek manual (guard, allowlist: terbunuh).

## Env / secret baru (nama saja)
Lihat `env-inventory.md` bagian "Tooling migrasi data": `MIGRATION_DATA_ROOT`, `APPWRITE_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STAGING_DB_URL`, `APP_ORIGIN`, `RECONCILE_*`; GitHub (nama benar): secret `SUPABASE_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `BACKUP_AGE_RECIPIENT`; variable `SUPABASE_URL`.

## NEEDS_OWNER_ACTION
1. ~~Appwrite prod audit/export baru~~ — GUGUR: akun hilang; backup 2026-10-31 jadi sumber final (lihat "Keputusan pemilik"). ~~Arsipkan backup terenkripsi~~ — SELESAI: `~/migration-data/archives/backup_marketiv-20261031.tar.age` (age ke public key pemilik; pemilik menguji dekripsi: 58 berkas cocok manifest; izin folder asli 700/600). Backup asli tetap dipakai skrip sampai muat data prod selesai; penghapusan menunggu pemilik (X3).
2. ~~Hapus key `fase9-readonly-20261217`~~ — SELESAI 2026-12-18.
3. ~~Connection string staging~~ — SELESAI (ditaruh pemilik 2026-12-18; dipakai di Gladi 3).
4. Backup GitHub: keypair, secret, dan run manual pertama SELESAI (run 50206404778 di `fase-9-backup-fix`; dekripsi dibuktikan pemilik). Sisa: PR workflow ke branch default `staging` agar jadwal cron aktif (pemilik); jalankan backup terhadap prod setelah muat data (`10-cutover.md` langkah 23).
5. D8: plan Supabase prod (saat ini FREE; upgrade = keputusan pemilik), Midtrans (rotasi kunci production lama yang bocor, E2E sandbox), Google OAuth + SMTP prod, Site URL/redirect/rate limit prod, Visitor access Netlify, DNS marketiv.id di Hostinger (detail di `10-cutover.md`).
6. Keputusan reward pending legacy (L3) bila prod ternyata punya ledger.
7. Putuskan data staging: migration `0030/0031/0032` sudah di staging; advisor keamanan 0 lint kritis (hanya 1 WARN leaked password protection: fitur Pro, diterima).

## Isu terbuka
- ~~Jalur REST hanya diuji klien tiruan~~ — SELESAI: gladi 1-2 di staging memakai REST/Admin API/Storage API asli; gladi 3 jalur pg (GO).
- ~~Login hash varian `m=65536,t=4,p=3` belum teruji di GoTrue~~ — SELESAI: kedua varian lulus lewat `login-hash-check.ts` (akun sintetis). Yang tersisa: login akun migrasi NYATA dengan password asli = QA pemilik. Rencana B (reset paksa) tetap ada di `10-cutover.md` §9.3.
- Sumber = backup 2026-10-31 (snapshot, bukan point-in-time hidup); reconcile membandingkan dengan backup itu. Tidak ada freeze Appwrite (akun hilang). Risiko diterima: user yang daftar/ubah sejak 2026-10-31 tidak ada di Supabase prod.
- `finance_reconciliation` staging punya 2 selisih lama (kartu M-012: wallet creator1/creator2 tanpa ledger); tak disentuh.

## Isu untuk fase lain
- **Fase 10**: mode maintenance **tidak dibutuhkan lagi** (keputusan `10-cutover.md` §4: prod dimuat sebelum go-live, tanpa freeze); `--target prod` belum diimplementasikan di tooling pada commit ini (perlu ref prod terpin `ysbarznhzltqvyzlduoo` + konfirmasi ganda; dikerjakan terpisah, cek `scripts/migration/README.md`); `prompts/fase-10.md` menyebut merge ke branch produksi "belum di-deploy" padahal Auto publishing Netlify AKTIF (harus Stop auto publishing sebelum merge, `10-cutover.md` langkah 12); Netlify SSO dan dua site prod (user + admin = 30 kredit); Midtrans `NEXT_PUBLIC_MIDTRANS_ENV` prod masih `sandbox`.
- **Fase 11**: regenerasi `src/types/supabase.ts` (`npm run db:types`, butuh Supabase lokal) memuat `migration_rejects`; hapus `scripts/migration/load-staging.ts` shim dan env Appwrite usang.
- Sentry browser tidak aktif: pemantauan pasca-cutover lewat log Netlify/Supabase + `finance_reconciliation`.

## Catatan serah-terima
Mulai dari `scripts/migration/README.md`. Jangan jalankan `supabase db reset --linked`. Dump/export hanya di `$MIGRATION_DATA_ROOT` (di luar repo), hapus sesuai prosedur `10-cutover.md` (cutover + 30 hari). Alat terpasang di mesin dev: `age`, `postgresql@17` (brew user-level) dan pgTAP v1.3.3 (build user-level + stub pg_cron di sharedir brew).

## Temuan uji E2E sandbox (M-002) dan perbaikannya (2026-12-18)

- **Snap lama bisa dibayar setelah payment dibatalkan/kedaluwarsa** (Midtrans tidak punya API untuk membatalkan Snap token yang belum dipakai; cancel = 404). Sebelumnya dana tertahan (`late_settlement` + refund manual). Migration `0036_late_settlement_revive`: `apply_payment_paid` menerima payment `cancelled`/`expired` bila order masih `pending_payment` / campaign ada, lalu menerapkannya seperti biasa (escrow/top-up + ledger, atomik, idempoten). Webhook: action `late_settlement_applied`; bila target tak lagi bisa dibayar (order dibatalkan, dst.) atau payment `failed` → `late_settlement` + alert admin seperti semula. Tes: vitest webhook (3 kasus), pgTAP `apply_payment_paid` (22 asersi) dan `expire_unattached_payments` (disesuaikan).
- **Ledger bisa dihapus lewat `service_role`.** Migration `0037_ledger_append_only`: `service_role` hanya SELECT pada `transactions`, `payment_events`, `admin_actions` (penulisan sah lewat fungsi SECURITY DEFINER); trigger menolak perubahan kolom inti `transactions` (hanya `status`). Tes pgTAP `ledger_append_only` (9 asersi). Operator/migrasi data memakai koneksi Postgres owner dan tidak terpengaruh.
- pgTAP: 27 berkas, 640 asersi, 0 gagal.

## Refund escrow oleh Admin (M-007, opsi A, 2026-12-18)

- **Keputusan pemilik: opsi A.** Aturan migration `0031` dipertahankan: refund hanya bila escrow `held` DAN validasi Admin atas deliverable TERBARU = `invalid`; refund penuh ke wallet UMKM; alasan wajib; notifikasi + audit `admin_actions` sudah di RPC. Tidak ada migration baru.
- **Route admin** (`admin/`): `GET /api/admin/stuck-escrow-queue` (RPC `admin_stuck_escrow_queue`) dan `POST /api/admin/orders/[orderId]/refund` body `{ reason }` (RPC `admin_refund_escrow`, `requireAdmin`; `p_admin_id` dari sesi, bukan body). 400 alasan kosong/>500 atau orderId tidak valid; 403 bukan admin aktif; 404 order/escrow tidak ada; 409 escrow bukan `held` atau terbaru bukan `invalid` (respons membawa `reason`: `escrow_not_held` | `latest_not_invalid`, diambil dari `hint` RPC). Panggilan ulang pada escrow `refunded` idempoten (200, `already_refunded`).
- **UI**: halaman `/escrow` (sidebar "Refund Escrow"): antrean escrow macet dengan state memuat/kosong/error + modal konfirmasi (alasan wajib, centang konfirmasi, peringatan tidak bisa dibatalkan). Konflik 409 menyegarkan antrean.
- **Tipe**: `admin_refund_escrow` dan `admin_stuck_escrow_queue` ditambahkan ke `src/types/supabase.ts` dan salinannya di `admin/src/types/supabase.ts` (manual, urutan alfabet seperti hasil `db:types`).
- **Tes**: vitest admin (route sukses/non-admin/alasan kosong/error RPC/antrean + service + util), pgTAP baru `supabase/tests/finance/admin_refund_escrow.test.sql` (29 asersi: validasi input, akses, tiga penolakan aturan, antrean, jalur sukses + notifikasi + audit, idempoten, rollback atomik, grants hanya `service_role`, rekonsiliasi).
- **Asumsi**: semua admin aktif boleh (tanpa persetujuan dua admin/batas nominal), refund penuh tanpa pembagian ke kreator, tanpa tenggat tunggu setelah `invalid` (sesuai 0031). Refund tidak bisa dibatalkan (tidak ada RPC kebalikannya). Kreator belum punya jalur banding khusus untuk pembatalan ini.
## Keputusan pemilik M-010 dan M-011 (2026-12-18)

- **M-010 (opsi A):** UMKM tetap tidak boleh me-review submission (admin yang memvalidasi). Kode mati dibersihkan: route user-app `/api/submissions/[submissionId]/review`, `src/server/campaign-flow/review.ts`, `reviewSubmission`/`reviewSubmissionInAppwrite` di service UMKM, entri registry route/function, dan tesnya. Route admin `/api/admin/submissions/[id]/review` tidak berubah.
- **M-011 (opsi A + poles):** `claim_limit = 0` = campaign tidak menerima klaim (0030). Migration `0038_job_pool_matches_claim_rules`: `availableJobsCount` memakai syarat yang sama dengan `claim_campaign` (dana > 0; klaim lama `expired` boleh klaim ulang). UI: kuota 0 tidak lagi menghasilkan NaN%. pgTAP `job_pool_availability` (5 asersi); suite 28 berkas / 645 asersi.
