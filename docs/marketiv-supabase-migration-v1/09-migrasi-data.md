# Fase 9 — Tooling migrasi data & gladi resik

**Bobot:** L

## Tujuan
- Skrip migrasi data, user, dan file yang bisa diulang (idempoten).
- Rekonsiliasi otomatis yang menghasilkan go/no-go.
- Bukti dari minimal dua kali gladi resik.

## Skrip (`scripts/migration/`)
1. [x] `export-appwrite.ts`: semua tabel ke `out/<table>.jsonl`, plus manifest berisi jumlah baris. Dari Fase 2, dimatangkan di sini. _(teruji mock + fixture. Dijalankan terhadap Appwrite prod: TIDAK dan tidak akan, akun Appwrite prod hilang; jalur gantinya `import-backup.ts` dari backup 2026-10-31, lihat progress/fase-09.md)_
2. [x] `export-storage.ts`: unduh semua file per bucket beserta metadata (owner dari `$permissions`, mime, size). _(teruji mock; tidak dijalankan terhadap Appwrite, akun hilang; file diambil dari backup lewat `import-backup.ts`)_
3. [x] `import-users.ts`: _(teruji port tiruan, Postgres lokal, dan GoTrue staging asli: login hash kedua varian lulus lewat `login-hash-check.ts`. QA login akun migrasi nyata dengan password asli tetap milik pemilik)_
   - Buat `auth.users` lewat Admin API. Isi: email, `email_confirm` sesuai `emailVerification`, hash password sesuai hasil Spike 1, dan `app_metadata.role`.
   - Isi `legacy_user_map(legacy_id → uuid)`.
   - Idempoten: user yang sudah ada dilewati.
4. [x] `transform-load.ts`: _(teruji fixture + Postgres lokal; aturan wallet-dari-ledger L1..L9 di `lib/transform-ledger.ts`)_
   - Ganti semua kolom user ID lewat `legacy_user_map`. Daftar kolomnya: `userId`, `umkmId`, `creatorId`, `umkm_id`, `creator_id`, `sender_id`, `user_id`, `requestedBy`, `reviewedBy`, `processed_by`, `ownerUserId`.
   - Ubah nama kolom ke snake_case. Parse JSON-string ke `jsonb`. Ubah `deadline` ke `timestamptz`. Salin `$createdAt`/`$updatedAt` ke `created_at`/`updated_at`.
   - Gabung `campaign_briefs` + v2 (v2 menang bila `campaignId` sama).
   - Load sesuai urutan dependensi:

     | Tahap | Tabel |
     |---|---|
     | 0 | `auth.users` + `legacy_user_map` |
     | 1 | `users`, profil, `wallets`, `rate_cards`, `campaigns`, … |
     | 2 | `user_files`, `rate_card_packages`, `briefs`, `assets`, `claims`, `conversations` (`offer_id` = null) |
     | 3 | `offers`, `messages`, lalu backfill `conversations.offer_id` |
     | 4 | `submissions`, `orders` |
     | 5 | `fraud_checks`, `payments`, `escrows`, `deliverables`, `revisions` |
     | 6 | `validations`, `withdrawals`, `transactions` |

   - Pakai `COPY` atau batch insert. Baris yatim masuk tabel `migration_rejects` dan **tidak** dibuang diam-diam.
5. [x] `copy-storage.ts`: _(teruji lokal dan di Supabase staging dengan Storage API asli: 13 file, 13 URL ditulis ulang, gladi 1-3)_
   - Upload ulang ke `{bucket}/{new_user_id}/{legacy_file_id}.{ext}`.
   - Tulis ulang kolom URL yang cocok dengan pola `…/storage/buckets/{b}/files/{id}/view?project=…` ke URL publik Supabase atau ke referensi path untuk file privat. Kolomnya: `logo_url`, `avatar_url`, `banner_url`, `thumbnail_url`, `file_url`, `evidence_url_snapshot`.
   - Pindahkan file privat yang nyasar di `campaign-assets` ke bucket privat.
6. [x] `reconcile.ts` menghasilkan laporan `out/reconcile-<timestamp>.md`: _(laporan di `<run-dir>/reports/`, bukan `out/`; teruji lokal termasuk bukti NO-GO)_
   - Jumlah baris per tabel (sumber vs target − rejects).
   - Total dan per-user `wallets.balance`.
   - Total escrow `held`.
   - Jumlah dan total payment `paid`.
   - Withdrawal `requested`/`processing`.
   - Jumlah file per bucket.
   - Semua URL di DB bisa di-resolve (HEAD 200).
   - **Satu selisih saja = NO-GO.**
7. [x] Backup harian Supabase prod (pengganti backup otomatis yang tidak ada di plan Free): _(workflow + skrip + uji round-trip lokal lulus. Run GitHub manual 50206404778 sukses pada branch `fase-9-backup-fix`; dump + storage terenkripsi age terbukti terdekripsi oleh pemilik. Jadwal cron baru aktif bila workflow ada di branch default `staging` (PR oleh pemilik). Dijalankan terhadap prod setelah data dimuat, `10-cutover.md` langkah 23)_
   - Workflow GitHub Actions terjadwal: `pg_dump` lewat connection string dari secret repo.
   - Dump **wajib dienkripsi** (misalnya `age` dengan public key) sebelum diunggah sebagai artifact, karena repo publik dan artifact bisa diunduh siapa pun.
   - Retensi artifact dibatasi (misalnya 30 hari). Private key dekripsi hanya disimpan pemilik.
   - Uji restore dari backup ke Supabase staging minimal sekali sebelum cutover.

## Gladi resik
- [x] Gladi 1 di Supabase staging dengan data prod terbaru (= backup prod 2026-10-31, sumber final karena akun Appwrite prod hilang). Durasi tiap skrip tercatat. _(2026-12-18, jalur REST: GO; lihat progress/fase-09.md)_
- [x] Perbaiki temuan, lalu gladi 2 dari kondisi kosong (`reset-target` di staging; **bukan** `supabase db reset --linked`). _(GO)_
- [x] Gladi 3 di staging dengan DB URL (jalur pg penuh): **GO**, 12 cek PASS termasuk f (storage), h (yatim), k (health), total ≈ 65 dtk, volume sama (95 baris, 13 file). Hapus anotasi lama "BELUM" soal login hash GoTrue dan Storage API asli: keduanya sudah terbukti di staging.
- [ ] QA penuh login memakai akun hasil migrasi dengan password asli: **milik pemilik**, dilakukan lewat deploy produksi Netlify yang belum dipublish (permalink) setelah data dimuat ke prod (`10-cutover.md` langkah 25-26). Alur reset paksa (rencana B) hanya bila login varian 1 gagal.
- [x] Jendela maintenance: **ditetapkan ulang** di `10-cutover.md` §4. Karena prod dimuat sebelum go-live, jendela utama = propagasi DNS + penerbitan sertifikat Netlify, bukan freeze data. Rumus lama "gladi × 1,5" tidak berlaku (tidak ada freeze).
- [x] Tulis runbook cutover final di `10-cutover.md`, berisi perintah persis dan siapa melakukan apa. _(ditulis ulang 2026-12-18 untuk skenario tanpa Appwrite hidup; semua angka gladi terisi)_

## Catatan keamanan data
- Dump hasil export berisi PII dan hash password. Simpan terenkripsi, jangan di-commit, dan hapus setelah cutover + 30 hari.
- Service role Supabase hanya ada di mesin operator saat migrasi berjalan. Appwrite prod tidak lagi dapat diakses, jadi tidak ada API key Appwrite yang dipakai.
- Sumber data final = backup Appwrite 2026-10-31 (`~/Downloads/backup_marketiv`; izin folder asli sudah 700 dan berkas 600). Arsip terenkripsi final: `~/migration-data/archives/backup_marketiv-20261031.tar.age` (age ke public key pemilik; pemilik sudah menguji dekripsi: 58 berkas cocok manifest). Backup asli tetap dipakai skrip sampai muat data prod selesai; penghapusannya menunggu keputusan pemilik (X3).
