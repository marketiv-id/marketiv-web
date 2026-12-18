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
- Pemantauan harian T+1..T+7 (`finance_reconciliation`, cron, backup GitHub, project tidak paused). Merge PR #55 ke `staging` agar backup terjadwal aktif.
- Pemilik: perpanjangan domain manual sebelum 2027-07-31 (auto-renewal OFF, keputusan pemilik).
- Fase 11 (cleanup Appwrite, 7 hari setelah stabil); env Appwrite basi di Netlify Production tidak dihapus.
