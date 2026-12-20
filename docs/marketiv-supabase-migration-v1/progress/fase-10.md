# Fase 10 — cutover produksi (2026-12-18)

Status: **LIVE** sejak 2026-12-18 ±06:00 UTC. Pemilik mengetik "GO CUTOVER" di chat; eksekusi oleh orkestrator + agen. Pemantauan 2 jam dan T+1..T+7 menyusul.

## Ringkas
- Data prod = backup Appwrite 2026-10-31 (15 auth, 14 users, 9 umkm, 4 creator, 6 campaign draft, 13 file, uang 0), dimuat ke Supabase prod `ysbarznhzltqvyzlduoo` SEBELUM go-live; `reconcile --cutover` GO (12 PASS), 2 reject yang diharapkan (ai_requests tanpa user, wallet tanpa baris users).
- Supabase prod: 36 migration (0001-0007, 0010-0038), paritas skema + grants dengan staging; advisor security 0 lint; plan FREE (keputusan pemilik) dengan backup GitHub age.
- Netlify: deploy produksi `6b24c5dcc79748b4700ca6a1` (user) dan `6b24b998baadd79b95484323` (admin) dipublish; Visitor access = non-production only; Force HTTPS aktif; sertifikat Let's Encrypt terbit untuk marketiv.id, www, admin.
- DNS (hPanel): `www` CNAME → `marketiv-production.netlify.app`; `admin` CNAME → `marketiv-admin.netlify.app`; apex `@` A `75.2.60.5` (TTL 300). Record lain (MX, SPF, DMARC, DKIM Hostinger/Mailtrap, ftp, staging, finance) tidak berubah.
- Midtrans production Notification URL: `https://midtrans-webhook.marketiv.id/` → `https://marketiv.id/api/webhooks/midtrans` (URL lama untuk rollback). Webhook diuji: notifikasi uji bertanda tangan valid = 200, tanda tangan salah = 401.
- Cron prod (5 job) dimatikan selama muat data, diaktifkan setelah go-live.

## Kejadian
- **Apex sempat tanpa jawaban DNS ±10 menit.** Mengedit record ALIAS `@` ke CNAME `apex-loadbalancer.netlify.com` lewat dialog edit hPanel menghapus ALIAS lama tanpa membuat penggantinya. Diperbaiki dengan menambah `A @ 75.2.60.5` (fallback di changeset). Pelajaran: untuk apex, hapus/ubah ALIAS lalu langsung tambah A; verifikasi `dig` segera.
- Sertifikat `marketiv.id`/`www` terbit ±16 menit setelah DNS konsisten di kedua nameserver (Netlify menunggu propagasi); selama itu HTTPS menampilkan sertifikat `*.netlify.app`.

## Rollback (bila perlu sebelum T_buka + 24 jam)
1. hPanel: `www` → CNAME `www.marketiv.id.cdn.hstgr.net`; hapus `A @ 75.2.60.5` lalu tambah ALIAS `@` → `marketiv.id.cdn.hstgr.net`; hapus `CNAME admin`. Snapshot 20 record: `~/.marketiv-env/work/dns-snapshot-20261218.txt`.
2. Netlify: publish ulang deploy lama user `6aeff301b76db6e06302a304` dan admin `6aeff3149ed18c1333bfd3ca`; Visitor access kembali ke semua context.
3. Midtrans Notification URL kembali ke `https://midtrans-webhook.marketiv.id/`.
Data prod tidak hilang pada rollback; setelah 24 jam ada tulis user di Supabase yang tak terlihat situs lama, jadi roll-forward.

## Sisa
- Pemantauan harian T+1..T+7 (`finance_reconciliation`, cron, backup GitHub, project tidak paused). ~~Merge PR #55 ke `staging` agar backup terjadwal aktif.~~ Diperbarui 2026-12-20: PR #55 ditutup, digantikan PR #57 (merge commit `26c231b`, menyinkronkan `staging` dengan `migrasi-supabase`); workflow "Backup Supabase" kini aktif di branch default dan run manual 2026-12-20 sukses (`backup-db`, `backup-storage`). Workflow itu mem-backup Supabase produksi.
- Pemilik: perpanjangan domain manual sebelum 2027-07-31 (auto-renewal OFF, keputusan pemilik).
- Fase 11 (cleanup Appwrite, 7 hari setelah stabil); env Appwrite basi di Netlify Production tidak dihapus.

## Lingkungan staging baru (2026-12-20)
Dicatat setelah cutover; detail dan alasan: [../runbook/netlify-hosting.md §9](../runbook/netlify-hosting.md#9-lingkungan-staging-keadaan-2026-12-20), env: [../env-inventory.md](../env-inventory.md#lingkungan-staging-keadaan-2026-12-20). Ini menjawab **K2 untuk `staging.marketiv.id`** (sebelumnya "tetap di hosting lama").
- **Hosting:** situs Netlify baru `marketiv-staging` (id `8506da7b-11c3-4352-99d4-3e1660ad15dd`), production branch = `staging`, domain `https://staging.marketiv.id` (Let's Encrypt terbit 2026-12-20, auto-renew sebelum 2027-03-20, Force HTTPS), visibilitas **Private** (login tim Netlify; di plan Free hanya Team Owner; webhook publik kena 401). Admin staging tanpa domain kustom: `https://staging--marketiv-admin.netlify.app` (branch deploy `staging`). Cadangan user: `https://staging--marketiv-production.netlify.app`.
- **Mengapa situs terpisah:** di plan Free, domain alias selalu menyajikan deploy produksi, Branch subdomains butuh Netlify DNS, Automatic deploy subdomains butuh plan berbayar. Rencana `staging.admin.marketiv.id` tidak dijalankan. **Jangan** menambah `staging.marketiv.id` sebagai alias di `marketiv-production` (akan menyajikan situs PRODUKSI).
- **DNS (hPanel):** `staging` adalah Subdomain dengan sub-zona sendiri; ALIAS `@` diubah dari `staging.marketiv.id.cdn.hstgr.net` ke `marketiv-staging.netlify.app` (TTL 300), record lain sub-zona tidak berubah. Pakai form Add Record (CNAME `@`) untuk mengganti ALIAS; **jangan** tekan Update di dialog Edit ALIAS (Type kosong, itu yang menghapus apex saat cutover). Rollback: kembalikan target ke nilai lama; situs lama Hostinger tidak dihapus.
- **Repo:** PR #57 (merge commit `26c231b`) menyinkronkan `staging` dengan `migrasi-supabase` (143 komit) dan menambah blok `[context.staging.environment]` di `netlify.toml` dan `admin/netlify.toml`; PR #55 ditutup.
- **Supabase staging:** Site URL `https://staging.marketiv.id`, 5 Redirect URL, SMTP Mailtrap sandbox, Google OAuth dimatikan lewat env di staging. Akun uji sintetis `umkm-uji@example.test` dan `kreator-uji@example.test` (OTP email lewat Mailtrap untuk daftar dan lupa password; login memakai email+password); akun admin staging belum ada.
- **Risiko terbuka (milik pemilik):** (1) di situs lama, `MIDTRANS_SERVER_KEY` / `SUPABASE_SERVICE_ROLE_KEY` konteks branch-deploy secret (tak terbaca API), sehingga kesesuaian staging/sandbox tak bisa diverifikasi lewat API; pemilik menyatakan aman (sandbox). Awalan kunci Midtrans (`Mid-client-` / `Mid-server-` tanpa `SB-`) bukan indikator production (koreksi 2026-12-20); (2) Netlify Free 300 credits/bulan, situs baru menambah beban, matikan Deploy Previews situs baru bila belum; (3) env UI situs baru (secret) diisi pemilik.
