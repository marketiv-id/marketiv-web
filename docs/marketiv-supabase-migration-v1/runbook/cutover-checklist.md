# Checklist cutover (Fase 10, tanpa Appwrite hidup)

Versi centang ringkas dari [10-cutover.md](../10-cutover.md). Nomor `#` = nomor langkah di dokumen itu (perintah persis, verifikasi, dan rollback ada di sana). Satu butir = satu baris + peran. Isi jam di `progress/fase-10.md`, bukan di sini.

Peran: **PEM** (pemilik: dashboard, DNS hPanel Hostinger, secret, keputusan), **ORK** (orkestrator), **SUB** (sub agen: perintah di mesin operator), **SEH** (Sehan, wajib hadir saat go-live, kartu M-004). Jangan menulis secret, email, atau hash di mana pun.

Aturan dasar: alur = muat data ke prod **sebelum** go-live (A-C), baru go-live (D). Tidak ada mode maintenance. **Go-live (#28 dst.) hanya setelah pemilik mengetik "GO CUTOVER" dan Sehan hadir.** Rollback = kembalikan DNS ke snapshot zona Hostinger + batalkan publish ([10-cutover.md §9](../10-cutover.md#9-rollback)). `--target prod` baru ada setelah guard-nya digabung (#10).

## A. Persiapan (tanpa dampak publik)

- [ ] #1 Putuskan plan Supabase prod (FREE/Pro, K1) dan verifikasi izin komersial FREE (K3). PEM
- [ ] #2 Verifikasi project prod `ysbarznhzltqvyzlduoo` (`ap-southeast-1`, FREE, kosong). SUB + PEM
- [ ] #3 Terapkan migration 0001-0007, 0010-0038 ke prod lewat `psql`/MCP (CLI tidak terpasang). SUB
- [ ] #4 Verifikasi skema: 5 cron, 8 bucket, Realtime, advisor 0 lint kritis (Lampiran A.1-A.4). SUB
- [ ] #5 Auth prod: confirm email OFF, password min 8, OTP 6/900, Site URL + Redirect URL final, rate limit. PEM
- [ ] #6 SMTP prod (K4) + SPF/DKIM/DMARC di hPanel (satu SPF) + 4 template; kirim OTP uji. PEM
- [ ] #7 Google OAuth prod (consent In production, redirect URI Supabase prod). PEM
- [ ] #8 `finance_settings` prod = `FEE_RATE` Netlify; variabel bisnis default atau nilai pemilik (K6). PEM + SUB
- [ ] #9 Midtrans: **rotasi kunci production lama yang bocor**, kunci baru, catat Notification URL lama, E2E sandbox (K5). PEM
- [ ] #10 Guard `--target prod` digabung + direview pemilik; `npm test` migrasi hijau; mesin operator siap. SUB + PEM
- [ ] #11 Netlify: tambah domain kustom kedua site (tanpa ubah DNS); ganti env Production ke Supabase prod + Midtrans production; kredit >= 60. PEM
- [ ] #12 **Stop auto publishing** kedua site (sebelum #25). PEM
- [ ] #13 Snapshot zona Hostinger (20 record) tersimpan dan cocok dengan §6; TTL apex/`www` = 300. PEM + SUB
- [ ] #14 Backup GitHub: workflow di branch default `staging` (PR pemilik), secret mengarah ke prod. PEM. _Update 2026-12-20: PR #55 ditutup, digantikan PR #57; workflow aktif di branch default, run manual sukses._

## B. Muat data ke prod (prod belum melayani trafik)

- [ ] #15 Pra-kondisi: prod kosong (A.4); backup asli + arsip `.tar.age` ada. SUB
- [ ] #16 Nonaktifkan 5 cron prod (A.5). SUB
- [ ] #17 `import-backup` (kind cutover): 95 baris, 15 akun, 13 file. SUB
- [ ] #18 `import-users` (`--dry-run`, lalu `--require-empty`): 15 akun, hash 11/2/2 (A.6). SUB
- [ ] #19 `transform-load` (`--require-empty`, `--allow-reject` dua reject yang disetujui): tepat 2 reject. SUB
- [ ] #20 `copy-storage --phase all`: 13 objek (1/6/6). SUB
- [ ] #21 **`reconcile --fail-on-warn --cutover`**: exit 0 = GO data; exit 1 = berhenti (satu selisih = NO-GO). SUB
- [ ] #22 Verifikasi SQL: 15/14, admin hanya `6a8cd8c4002ecd2aac61`, `finance_reconciliation` kosong (A.6-A.9). SUB
- [ ] #23 Dump manual age + run workflow backup GitHub terhadap prod + uji dekripsi (satu-satunya titik pulih di FREE). SUB + PEM
- [ ] #24 Aktifkan 5 cron prod (A.5). SUB

## C. Build produksi tanpa publish dan QA

- [ ] #25 Merge ke `production` (auto publish mati) = deploy Ready, **belum Published**; catat ID + permalink. PEM + ORK
- [ ] #26 QA di permalink (Redirect URL sementara): login akun migrasi dengan password asli, hash varian 1 dan 2, Google, reset OTP, upload, chat, admin, cron. PEM + SUB
- [ ] #27 **GO/NO-GO H-1** atas P1-P13 (10-cutover.md §2); risiko snapshot 2026-10-31 diterima tertulis (K9); jadwal T0 + Sehan hadir (K8). PEM + ORK + SEH

## D. Go-live

- [ ] #28 **Pemilik mengetik "GO CUTOVER"**; dump <= 24 jam; Sehan hadir; catat T0. PEM + ORK + SEH
- [ ] #29 Publish kedua site; Visitor access = non-production only (publik) (X1). PEM
- [ ] #30 hPanel DNS: ubah `ALIAS @`, `CNAME www`, tambah `CNAME admin` per changeset DNS (nilai TBD-S-H); sisa 18 record tidak berubah; catat T_dns. PEM + SEH
- [ ] #31 `dig` apex/`www`/`admin` benar; Verify DNS Netlify; sertifikat valid; **Force HTTPS**. SUB + PEM
- [ ] #32 Midtrans Notification URL production = `https://marketiv.id/api/webhooks/midtrans` (setelah sertifikat valid). PEM
- [ ] #33 **Smoke S1-S19** di domain nyata (10-cutover.md §7), termasuk email lama utuh (S17) dan pembayaran (S14). PEM + SUB + SEH
- [ ] #34 **GO/NO-GO akhir** (§8); catat T_buka; sertifikat tidak valid pada `T_dns + 60 menit` = NO-GO. PEM
- [ ] #35 Pantau 2 jam: log Netlify Functions, log Supabase, Midtrans, `finance_reconciliation`, `cron.job_run_details`. SUB + SEH

## E. Pasca-cutover

- [ ] #36 Harian T+1..T+7: `finance_reconciliation` kosong, **Supabase tidak paused**, backup harian sukses, kredit Netlify, Midtrans, login gagal. SUB
- [ ] #37 T+1: hapus Redirect URL permalink sementara; code freeze dicabut. PEM
- [ ] #38 `T_buka + 24 jam`: catat batas rollback DNS terlewati (roll-forward). PEM
- [ ] #39 Putuskan kapan Start auto publishing (K10). PEM
- [ ] #40 T+14: ukur kredit Netlify. PEM
- [ ] #41 Putuskan nasib hosting lama `staging`/`finance`/`ftp` (K2). PEM. _Update 2026-12-20: `staging` sudah dialihkan ke Netlify `marketiv-staging` ([netlify-hosting.md §9](./netlify-hosting.md#9-lingkungan-staging-keadaan-2026-12-20)); sisa `finance`/`ftp`._
- [ ] #42 T+30: hapus dump migrasi + folder backup asli (X3) sesuai §11; arsip `.tar.age` dipertahankan; mulai Fase 11. SUB + PEM

## Rollback cepat

- [ ] R-A (sebelum #29): berhenti, situs lama tidak tersentuh; perbaiki dan ulang. Data prod idempoten. PEM + SUB
- [ ] R-B (setelah #29, belum ada pengguna nyata menulis): hPanel kembalikan `ALIAS @` dan `CNAME www` ke nilai snapshot §6, hapus `CNAME admin`; Visitor access kembali login tim (batalkan publish); Notification URL Midtrans lama; verifikasi `dig` + MX/TXT; Supabase dibiarkan. PEM + SEH + SUB
- [ ] R-C (sudah ada tulis pengguna): default roll-forward; rollback hanya oleh pemilik untuk masalah fatal, setelah snapshot. PEM
- [ ] Plan B hash varian 1 (login gagal 11 user): "Lupa password" via OTP + email pengumuman (§10). PEM
