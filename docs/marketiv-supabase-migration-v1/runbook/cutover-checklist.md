# Checklist cutover (Fase 10)

Versi centang ringkas dari [10-cutover.md](../10-cutover.md). Nomor `#` = nomor langkah di dokumen itu (perintah persis, verifikasi, dan rollback ada di sana). Satu butir = satu baris + pemilik. Isi jam di kolom catatan `progress/fase-10.md`, bukan di sini.

Pemilik: **PEMILIK** (dashboard, DNS, secret, keputusan), **ENGINEER** (perintah di mesin operator), **OTOMATIS** (berjalan sendiri). Jangan menulis secret, email, atau hash di mana pun.

Aturan dasar: satu NO-GO = rollback A ([10-cutover.md §9.1](../10-cutover.md#91-rollback-a-sebelum-akses-dibuka-sebelum-langkah-44-selesai)). `--target prod` baru ada setelah Fase 10 mengaktifkannya (butir 17). Angka waktu = `TBD-GLADI` (10-cutover.md §4).

## T-7 s.d. T-2: persiapan (di luar jendela)

- [ ] #1 Putuskan plan Supabase prod (Free/Pro) dan pastikan izin komersial plan Free. PEMILIK
- [ ] #2 Buat project Supabase prod `ap-southeast-1`, simpan ref + kunci di password manager. PEMILIK
- [ ] #3 Terapkan semua migration ke prod (`supabase db push`). ENGINEER
- [ ] #4 Verifikasi skema prod: 4 job cron, 8 bucket, Realtime, advisor bersih (Lampiran A.1-A.4). ENGINEER
- [ ] #5 Auth prod: confirm email OFF, password min 8, OTP 6/900, Site URL + Redirect URL, rate limit. PEMILIK
- [ ] #6 SMTP prod + SPF/DKIM/DMARC di DNS + 4 template email; kirim OTP uji. PEMILIK
- [ ] #7 Google OAuth prod (consent screen In production, redirect URI Supabase prod); hapus user uji. PEMILIK
- [ ] #8 `finance_settings` prod + `FEE_RATE` Netlify sama; salin variabel global Appwrite yang berbeda dari default. PEMILIK + ENGINEER
- [ ] #9 Midtrans: putuskan production vs sandbox, sertifikasi, E2E sandbox lulus, catat Notification URL lama. PEMILIK
- [ ] #10 Backup harian terenkripsi aktif + satu run sukses + uji restore ke staging lulus. PEMILIK
- [ ] #11 Netlify: kredit >= 120, env Production kedua site lengkap (env-inventory), domain terpasang. PEMILIK
- [ ] #12 Audit ulang Appwrite prod `--dry-run` vs baseline 2026-10-25; selisih dijelaskan. ENGINEER
- [ ] #13 Catat kondisi lama: Web Platform, Function, metode Auth, semua record DNS + TTL, Notification URL, status plan Appwrite. PEMILIK
- [ ] #14 Gerbang gladi: 2 gladi nol selisih, QA staging lulus, uji sintetis login hash varian 1 + 2 tercatat. ENGINEER
- [ ] #15 Isi §4: `G_max`, `J_gladi`, `J_umumkan`; tetapkan T0. PEMILIK + ENGINEER
- [ ] #16 Kode: maintenance mode + `/api/health` (PR, test lulus, biaya matcher diukur). ENGINEER
- [ ] #17 Kode: guard `--target prod` (PR terpisah, review khusus, uji penolakan). ENGINEER + PEMILIK (review)
- [ ] #18 Stop auto publishing; build D1 (maintenance) + D2 + admin tanpa publish; code freeze. PEMILIK + ENGINEER
- [ ] #19 Pengumuman maintenance >= T-3 (login ulang, jangan bayar saat jendela); verifikasi D1/D2 di permalink. PEMILIK + ENGINEER

## T-2 s.d. T-1: go/no-go

- [ ] #20 Turunkan TTL apex/`www`/`admin` ke 300 detik (>= TTL lama sebelum T0). PEMILIK
- [ ] #21 Audit ulang akhir + nol payment pending, escrow releasing, withdrawal processing. ENGINEER
- [ ] #22 Mesin operator siap (Node >= 22.18, `npm ci`, disk, `age`, env tanpa echo). ENGINEER
- [ ] #23 **GO/NO-GO H-1** atas P1-P15 (10-cutover.md §2.2). PEMILIK
- [ ] #24 Cek hari-H: kredit, Supabase tidak paused, API key valid, jadwal pemilik kosong. PEMILIK + ENGINEER

## T0 s.d. T_buka: jendela maintenance

- [ ] #25 Mulai jendela, catat T0; prod Supabase kosong (A.4); pra-kondisi Appwrite nol. ENGINEER
- [ ] #26 **Freeze Appwrite**: hapus Web Platform, nonaktifkan Function (+ opsional metode Auth). PEMILIK
- [ ] #27 Verifikasi freeze: dry-run dua kali sama; aksi tulis dari app lama gagal. ENGINEER
- [ ] #28 Publish D1 + admin; Netlify visitor access = non-production only; DNS apex + `www` ke Netlify. PEMILIK
- [ ] #29 Propagasi DNS, sertifikat valid, `/` = 503, `/api/health` ok; Force HTTPS. ENGINEER + PEMILIK
- [ ] #30 Nonaktifkan 4 job cron prod (A.5). ENGINEER
- [ ] #31 `export-appwrite` (prod): manifest = total Appwrite. ENGINEER
- [ ] #32 `export-storage` (prod): manifest file = audit. ENGINEER
- [ ] #33 `import-users` (`--dry-run`, lalu `--require-empty`): 15 user, hash 11/2/2 (A.6). ENGINEER
- [ ] #34 `transform-load`: exit 0, `migration_rejects` = 0 (atau terjelaskan). ENGINEER
- [ ] #35 `copy-storage --phase upload`. ENGINEER
- [ ] #36 `copy-storage --phase rewrite` (`APP_ORIGIN`). ENGINEER
- [ ] #37 **`reconcile --fail-on-warn --cutover`**: exit 0 = GO data; exit 1 = NO-GO, rollback A. ENGINEER
- [ ] #38 Verifikasi pasca-load: jumlah user, admin hanya `6a8cd8c4002ecd2aac61`, `email_verified_at`, `finance_reconciliation` kosong (A.6-A.9). ENGINEER
- [ ] #39 Backup manual pasca-load (titik pulih). ENGINEER
- [ ] #40 Aktifkan 4 job cron prod (A.5). ENGINEER
- [ ] #41 Midtrans Notification URL ke `/api/webhooks/midtrans` domain baru. PEMILIK
- [ ] #42 **Smoke S1-S19** (10-cutover.md §7): login UMKM/kreator/admin, hash varian 1 dan 2, Google, reset OTP, saldo/escrow, upload, buka file, chat realtime, cron manual, email. PEMILIK + ENGINEER
- [ ] #43 **GO/NO-GO akhir** (kriteria §8); lewat `T0 + J_gladi` = NO-GO. PEMILIK
- [ ] #44 Lepas maintenance: Publish D2; catat T_buka; `/` = 200. PEMILIK
- [ ] #45 DNS `admin` ke Netlify; login admin di domain final; kirim pengumuman selesai. PEMILIK
- [ ] #46 Pantau 2 jam: log Netlify Functions, log Supabase, Midtrans, `finance_reconciliation`, `cron.job_run_details`. ENGINEER

## T+1 s.d. T+30: pasca-cutover

- [ ] #47 Harian T+1..T+7: `finance_reconciliation` kosong, Supabase tidak paused, backup harian sukses, kredit Netlify, Midtrans, login gagal. ENGINEER
- [ ] #48 T+1: naikkan TTL; code freeze dicabut; rollback B ditutup (roll-forward saja). PEMILIK
- [ ] #49 T_buka + 24 jam: catat batas rollback B terlewati. PEMILIK
- [ ] #50 T+7: matikan Appwrite Sites (tanpa hapus domain `api*`); Start auto publishing; mulai Fase 11. PEMILIK
- [ ] #51 T+7..T+14: salin semua record DNS, bandingkan, pindahkan nameserver keluar dari Appwrite; verifikasi email dan `api*`. PEMILIK
- [ ] #52 T+14: ukur kredit Netlify, tulis di `progress/fase-10.md`. PEMILIK
- [ ] #53 T+28..30: arsip akhir Appwrite terenkripsi (`age`), uji dekripsi, putuskan masa simpan. ENGINEER + PEMILIK
- [ ] #54 T+30: hapus dump migrasi + kosongkan data prod dari staging + bukti tanpa isi (10-cutover.md §11). ENGINEER + PEMILIK
- [ ] #55 T+30: lepas project Appwrite (arsip OK, nameserver pindah, record `api*` dihapus). PEMILIK

## Rollback cepat

- [ ] A (sebelum #44 selesai): maintenance tetap aktif, DNS balik ke catatan #13, unfreeze Appwrite, Notification URL lama, verifikasi app lama, cron prod tetap nonaktif. PEMILIK + ENGINEER
- [ ] B (<= 24 jam sejak T_buka, nol uang bergerak, hanya PEMILIK): Publish D1, snapshot terenkripsi, DNS balik, unfreeze, Notification URL lama; tulis baru di Supabase dibuang, user dikabari. PEMILIK + ENGINEER
- [ ] Plan B hash varian 1 (login gagal 11 user): "Lupa password" via OTP + email pengumuman. PEMILIK
