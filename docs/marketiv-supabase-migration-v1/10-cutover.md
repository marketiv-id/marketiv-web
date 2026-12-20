# Fase 10 — Cutover produksi (skenario tanpa Appwrite hidup)

**Bobot:** L. Dijalankan **satu kali**. Ditulis ulang 2026-12-18 setelah akun Appwrite produksi hilang; versi lama (freeze Appwrite, export dari Appwrite, rollback ke Appwrite) sudah dibuang. Versi centang ringkas: [runbook/cutover-checklist.md](./runbook/cutover-checklist.md) (nomor langkah sama).

## 0. Ringkasan alur dan cara memakai

Appwrite produksi tidak bisa diakses. Sumber data final = backup 2026-10-31 (diputuskan pemilik; lihat [progress/fase-09.md](./progress/fase-09.md)). Karena itu urutannya dibalik dibanding rencana awal: data dimuat ke Supabase prod **sebelum** go-live, saat prod belum melayani trafik apa pun.

| Tahap | Isi | Langkah | Dampak ke publik |
|---|---|---|---|
| A. Persiapan | Supabase prod, Auth, SMTP, Midtrans, Netlify, snapshot DNS | 1-14 | Tidak ada (situs lama jalan seperti biasa) |
| B. Muat data | `import-backup` → `import-users` → `transform-load` → `copy-storage` → `reconcile --cutover` (GO), dump manual | 15-24 | Tidak ada (prod belum dipakai siapa pun) |
| C. Build + QA | Merge ke `production` dengan Auto publishing mati; QA lewat deploy produksi Netlify yang **belum dipublish** (permalink) | 25-27 | Tidak ada |
| D. Go-live | Persetujuan "GO CUTOVER", publish kedua situs, Visitor access publik, ubah DNS, sertifikat, Force HTTPS, Midtrans, smoke, pantau 2 jam | 28-35 | Ya (jendela §4) |
| E. Pasca | Pemantauan, cleanup, hapus dump | 36-42 | Normal |

**Persetujuan.** Go-live (langkah 28 dan seterusnya) hanya dimulai setelah **pemilik mengetik "GO CUTOVER"** di chat dan **Sehan hadir** (kartu M-004). Tidak ada aksi produksi tanpa "ya" eksplisit pemilik per langkah yang menyentuh produksi, dan "GO CUTOVER" tidak menggantikan konfirmasi langkah destruktif lain.

### Peran

| Kode | Siapa | Tugas |
|---|---|---|
| **PEM** | Pemilik (Angkasa) | Dashboard Supabase / Netlify / Midtrans / Google Cloud / GitHub, **DNS di hPanel Hostinger**, secret, semua keputusan (plan, jadwal, GO/NO-GO, rollback), mengetik "GO CUTOVER". Tidak ada agen yang boleh melakukannya atas nama pemilik. |
| **ORK** | Orkestrator | Memegang rencana dan urutan, menerima laporan sub agen, meminta persetujuan pemilik, menggabungkan PR, mencatat bukti di `progress/fase-10.md`. Tidak mengetik secret. |
| **SUB** | Sub agen | Menjalankan perintah di mesin operator (env rahasia dimuat dari berkas di luar repo, tanpa echo), verifikasi SQL/`dig`/`curl`, menulis laporan tanpa PII. Hanya bergerak ke prod setelah "ya" pemilik untuk langkah itu. |
| **SEH** | Sehan | **Wajib hadir** saat go-live (langkah 28-35, kartu M-004): ikut memverifikasi smoke test dan perbandingan DNS sebagai pemeriksa kedua. Peran rinci mengikuti kartu M-004. |

Istilah: **T0** = jam pemilik mengetik "GO CUTOVER" (langkah 28). **T_dns** = jam record DNS diubah (langkah 30). **T_buka** = jam sertifikat valid dan smoke produksi lulus (langkah 34). **lihat changeset (~/migration-data/dns-go-live-changeset.md, di luar repo)** = nilai target Netlify yang disusun sub agen S-H di changeset DNS go-live (lihat [§6](#6-dns-snapshot-zona-hostinger-dan-changeset-go-live)); **TBD-JADWAL** = tanggal/jam T0, diputuskan pemilik.

Kontrak skrip (`scripts/migration/`): flag bersama `--target local|staging|prod`, `--run-dir` / `--run-id`, `--dry-run`, `--confirm-ref <ref>`, `--only`, `--batch-size`, `--resume`, `--limit`, `--require-empty`, `--allow-reject tabel:alasan`. Exit code: 0 ok, 1 reject/selisih (reconcile 1 = **NO-GO**), 2 salah pakai, 3 guard menolak, 4 jaringan/auth (aman diulang), 5 prasyarat, 130 interupsi. **`--target prod` belum diimplementasikan pada commit ini** (`lib/cli.ts` menolaknya; guard hanya mengenal ref staging terpin). Pengaktifannya = tugas terpisah dengan review khusus pemilik (langkah 10); semua perintah `--target prod` di bawah baru berlaku setelah itu digabung.

## 1. Fakta lapangan dan keputusan

Diverifikasi 2026-12-18 (sumber: brief orkestrator; DNS publik dicek dengan `dig`).

| # | Fakta | Akibat di runbook |
|---|---|---|
| F1 | Akun Appwrite produksi hilang; sumber data final = backup 2026-10-31 (15 auth, 14 users, 9 umkm, 4 creator, 6 campaign yang menjadi `draft`, 13 file; semua uang 0; `campaigns.budget` 50.000 tetap per keputusan D4; 2 reject yang sudah dijelaskan). Arsip terenkripsi final: `~/migration-data/archives/backup_marketiv-20261031.tar.age` (age ke public key pemilik, dekripsi sudah diuji pemilik: 58 berkas cocok manifest). Folder asli `~/Downloads/backup_marketiv` berizin 700/600 dan tetap dipakai skrip sampai muat data prod selesai; penghapusannya menunggu pemilik (X3). | Tidak ada export/freeze/audit ulang Appwrite. Sumber = `import-backup`. |
| F2 | Situs LAMA Next.js live di `marketiv.id` dan `www.marketiv.id` (Hostinger hcdn) dengan sertifikat TLS **kedaluwarsa 2026-10-28**. `staging.marketiv.id` dan `finance.marketiv.id` juga di hosting lama (catatan: A `153.92.11.103`; lihat catatan di §6). | Situs lama sudah bermasalah sertifikat; peralihan DNS tidak memperburuk keadaan. `staging`/`finance` **tidak diubah** kecuali pemilik memutuskan lain (**K2**). |
| F3 | `admin.marketiv.id` dan `midtrans-webhook.marketiv.id` **tidak ada** di DNS (NXDOMAIN); record `api*` hilang. | `admin` dibuat baru saat go-live. `midtrans-webhook` tidak dibuat: webhook memakai `https://marketiv.id/api/webhooks/midtrans`. Tidak ada record `api*` yang perlu dijaga. |
| F4 | Nameserver domain **sekarang Hostinger** (`pixel.dns-parking.com`, `byte.dns-parking.com`). Zona = 20 record (snapshot di §6). Semua perubahan DNS lewat **hPanel Hostinger > Domains > DNS / Nameservers**. | Tidak ada langkah "pindahkan nameserver". MX/SPF/DKIM Hostinger dan Mailtrap **tidak boleh disentuh**. |
| F5 | Netlify: kedua site (`marketiv-production`, `marketiv-admin`) belum punya domain kustom. **Visitor access** sekarang login tim Netlify untuk semua context (publik mendapat 401). **Auto publishing AKTIF**. Env Production masih berisi nilai Appwrite lama. | Domain kustom ditambahkan lebih dulu (langkah 11); **Stop auto publishing sebelum merge** ke `production` (langkah 12); env Production diganti sebelum build (langkah 11); Visitor access dibuat publik saat go-live (**X1**, langkah 29). |
| F6 | Kunci Midtrans production lama **bocor di screenshot**. | Rotasi dulu (langkah 9) sebelum kunci dipakai di Netlify. Kunci lama tidak dipakai lagi. |
| F7 | Supabase prod (`ysbarznhzltqvyzlduoo`, `ap-southeast-1`) plan **FREE**: tanpa backup harian/PITR, project dijeda otomatis bila tidak aktif. Kosong sebelum muat. | Mitigasi: backup GitHub age harian + dump manual sebelum go-live (langkah 23, 28). Upgrade plan = keputusan pemilik (**K1**). |
| F8 | Supabase CLI **tidak terpasang** di mesin pemilik. | Migration diterapkan lewat `psql` atau Supabase MCP (langkah 3), bukan `supabase db push`. |
| F9 | Tidak ada Appwrite hidup, jadi tidak ada sumber tulis yang harus dibekukan dan tidak ada fallback Appwrite. | Tidak ada mode maintenance (keputusan §4). Rollback = DNS + batalkan publish (§9). |

**Risiko terterima (pemilik, tertulis di `progress/fase-10.md` sebelum langkah 28): data = snapshot 2026-10-31 (48+ hari pada 2026-12-18; makin tua sampai go-live). User yang mendaftar atau mengubah data sejak tanggal itu tidak ada di Supabase prod. Menurut pemilik data live sama dengan backup; `reconcile` hanya membandingkan dengan backup, bukan keadaan hidup.**

### Keputusan pemilik yang masih terbuka

| ID | Keputusan | Default dokumen ini |
|---|---|---|
| K1 | Plan Supabase prod: tetap FREE atau upgrade Pro (berbayar) | FREE, dengan mitigasi backup (F7) |
| K2 | `staging.marketiv.id` dan `finance.marketiv.id`: tetap menunjuk hosting lama, dipindah, atau dimatikan | Tetap di hosting lama. **Update 2026-12-20:** `staging.marketiv.id` dipindah ke situs Netlify `marketiv-staging` (DNS saja; situs lama Hostinger tidak dihapus), lihat [runbook/netlify-hosting.md §9](./runbook/netlify-hosting.md#9-lingkungan-staging-keadaan-2026-12-20). `finance` belum diputuskan |
| K3 | Izin komersial plan FREE Supabase (belum diverifikasi dari ketentuan resmi) | Wajib terverifikasi sebelum langkah 28 |
| K4 | Penyedia SMTP prod (record DKIM/return-path Mailtrap sudah ada di zona; SPF saat ini hanya mencakup Hostinger Mail) | Pemilik memilih; satu record SPF saja |
| K5 | Midtrans saat go-live: production atau tetap sandbox | Production (kunci baru hasil rotasi) |
| K6 | Nilai variabel bisnis (`FEE_RATE`, ToS, batas withdraw, ...): variabel global Appwrite tidak bisa dibaca lagi | Pakai default `env-inventory.md` kecuali pemilik menyebut nilai lain |
| K7 | Penghapusan folder backup asli `~/Downloads/backup_marketiv` setelah muat prod selesai (X3) dan masa simpan arsip `.tar.age` | Hapus asli setelah langkah 22; simpan arsip |
| K8 | Jadwal T0 (TBD-JADWAL) dan konfirmasi Sehan hadir | Diputuskan pemilik |
| K9 | Penerimaan risiko snapshot 2026-10-31 (kotak di atas) | Wajib tertulis |
| K10 | Kapan Auto publishing dinyalakan lagi setelah go-live | Tetap mati sampai pemilik memutuskan (hemat kredit, kontrol rilis) |
| K11 | Plan B (reset paksa 11 akun hash varian 1) bila login varian 1 gagal (GO-B) | Hanya bila pemilik memilih eksplisit |

## 2. Prasyarat go/no-go (langkah 27)

| # | Prasyarat | Langkah |
|---|---|---|
| P1 | Project prod `ysbarznhzltqvyzlduoo` ada, plan diputuskan (K1), izin komersial terverifikasi (K3) | 1, 2 |
| P2 | Migration 0001-0007 dan 0010-0038 terapan; 5 cron job; 8 bucket; Realtime berisi `messages`, `notifications`; advisor 0 lint kritis (WARN leaked password protection diterima: fitur Pro) | 3, 4 |
| P3 | Auth prod: confirm email OFF, password minimum 8, OTP 6 digit/900 dtk, Site URL + Redirect URL final, SMTP prod (SPF/DKIM/DMARC) + 4 template, rate limit dinaikkan, Google OAuth prod aktif | 5, 6, 7 |
| P4 | `private.finance_settings` prod terisi (satu sumber fee untuk escrow dan top-up campaign sejak M-005/migration 0035; `FEE_RATE` Netlify hanya tampilan komisi kreator, samakan nilainya) (K6) | 8 |
| P5 | Midtrans: kunci production lama dirotasi, kunci production baru siap (K5), Notification URL lama dicatat | 9 |
| P6 | Guard `--target prod` digabung, ditinjau pemilik, `npm test` di `scripts/migration` hijau | 10 |
| P7 | Netlify: domain kustom terpasang di kedua site, env Production kedua site memakai Supabase prod + Midtrans production (tanpa Appwrite), Auto publishing mati, kredit cukup | 11, 12 |
| P8 | Snapshot zona Hostinger tersimpan dan sama dengan `dig` | 13 |
| P9 | Backup GitHub: workflow di branch default, secret terisi, run manual terhadap prod sukses, dekripsi terbukti oleh pemilik; dump manual pasca-load ada | 14, 23 |
| P10 | Data prod dimuat: `reconcile --cutover --fail-on-warn` exit 0; verifikasi SQL cocok | 15-22 |
| P11 | QA di deploy produksi Netlify yang belum dipublish lulus (login akun migrasi nyata = QA pemilik); hash varian 1 dan 2 login | 25, 26 |
| P12 | Risiko snapshot diterima tertulis (K9); keputusan K2, K4, K5, K6, K8 tercatat | 28 |
| P13 | Sehan hadir; pemilik siap mengetik "GO CUTOVER" | 28 |

## 3. Jadwal

| Fase | Kapan | Langkah |
|---|---|---|
| A-C | Hari-hari sebelum go-live (T-7 s.d. T-1; tidak ada dampak publik) | 1-27 |
| D | T0 (jam yang dipilih pemilik; usulan malam WIB) | 28-35 |
| E | T+1 s.d. T+30 | 36-42 |

## 4. Durasi gladi dan jendela maintenance

Sumber: [progress/fase-09.md](./progress/fase-09.md). Tiga gladi di Supabase staging memakai data yang sama (backup 2026-10-31: 95 baris, 13 file, 15 akun Auth). Gladi 1 dan 2 lewat jalur REST (tanpa DB URL), gladi 3 lewat jalur pg penuh (dengan DB URL). Ketiganya GO. Pada prod, jalur pg dipakai (`SUPABASE_PROD_DB_URL`), jadi **gladi 3 = acuan**.

| Langkah | Aktivitas | Gladi 1 | Gladi 2 | Gladi 3 (pg) | Cutover aktual |
|---|---|---|---|---|---|
| 17 | `import-backup` | 0,3 dtk | 0,3 dtk | 0,3 dtk | |
| 18 | `import-users` (15 akun) | 4,3 dtk | 4,7 dtk | 4,5 dtk | |
| 19 | `transform-load` | 18,7 dtk | 17,4 dtk | 11,5 dtk | |
| 20 | `copy-storage` (upload 13 file + rewrite 13 URL) | 16,2 dtk | 16,6 dtk | 27,9 dtk | |
| 21 | `reconcile` | 14,3 dtk (GO) | 13,0 dtk (GO) | 10,5 dtk (GO, 12 cek PASS) | |
| | Subtotal skrip muat prod (tanpa `reset-target`) | ≈ 54 dtk | ≈ 52 dtk | ≈ 55 dtk | |
| | `reset-target` (hanya gladi; **tidak dipakai di prod**) | 30,2 dtk | 33,4 dtk | 10,1 dtk | tidak berlaku |
| | Total gladi termasuk reset | ≈ 84 dtk | ≈ 85 dtk | ≈ 65 dtk | |
| 16, 24 | Cron off/on (SQL) | tidak berlaku: gladi mengelola cron manual, tidak diukur | | | |
| 22, 23 | Verifikasi SQL + dump manual | tidak berlaku: bukan bagian skrip gladi; estimasi manusia ≤ 15 menit | | | |
| — | Export Appwrite, `export-storage`, freeze Appwrite | **tidak berlaku**: tidak ada Appwrite hidup (diganti `import-backup`, 0,3 dtk) | | | |
| — | Rollback "balik ke Appwrite" | **tidak berlaku**: rollback = DNS (§9) | | | |
| Tanggal / run-id | | 2026-12-18 `20261218T005251Z-rehearsal1-staging` | 2026-12-18 `20261218T005804Z-rehearsal2-staging` | 2026-12-18 (jalur pg; run-id tidak dicatat di `progress/fase-09.md`) | |

Catatan angka: durasi gladi 3 tidak bisa dijumlahkan langsung dengan 1 dan 2 karena jalur berbeda (`copy-storage` lebih lambat di pg, `transform-load`/`reconcile` lebih cepat). Volume prod sama dengan gladi (95 baris, 13 file), jadi waktu muat prod diperkirakan **±1 menit** skrip; jaringan prod (Singapore) bisa sedikit berbeda dari staging.

### Hitung ulang jendela

Rumus lama (`J = 1,5 × durasi gladi`, dengan freeze data) **dihapus**: tidak ada freeze karena data dimuat sebelum go-live. Jendela yang tersisa:

```
J_publik  = P_dns + P_cert        # dari T_dns sampai sertifikat valid + Force HTTPS
J_umumkan = 60 menit              # anggaran yang diumumkan; abort deadline
```

| Komponen | Estimasi | Asumsi |
|---|---|---|
| `P_dns` (propagasi) | ≤ 5-10 menit | TTL record yang diubah = 300 detik (apex `ALIAS` dan `www` sudah 300) dan sudah berlaku ≥ 1 jam sebelum T_dns; resolver menghormati TTL. ISP yang mengabaikan TTL bisa lebih lama (tidak bisa dikendalikan). |
| `P_cert` (Netlify memverifikasi DNS lalu menerbitkan sertifikat Let's Encrypt) | 5-20 menit tipikal, sampai ±60 menit terburuk (angka ±1 jam mengikuti catatan [runbook/netlify-hosting.md](./runbook/netlify-hosting.md)) | Domain sudah terdaftar di site (langkah 11); tidak ada record CAA yang memblokir; Netlify tidak kena rate limit penerbitan. |
| **Estimasi total** | **15-30 menit tipikal; anggaran 60 menit** | Tidak diukur di gladi (staging tidak memindahkan DNS). **Ukur di go-live** dan isi kolom "aktual" di `progress/fase-10.md`. |

**Abort deadline:** bila pada `T_dns + 60 menit` sertifikat belum valid, atau smoke gagal, pemilik memutuskan rollback DNS (§9). Pemeriksaan antara: bila belum ada respons Netlify yang benar di `T_dns + 20 menit`, klik *Verify DNS configuration* / *Renew certificate*.

### KEPUTUSAN: tidak ada mode maintenance

**Tidak diperlukan mode maintenance** (tidak ada `MAINTENANCE_MODE`, tidak ada deploy D1/D2, `/api/health` bukan syarat). Alasan:

1. Data sudah dimuat dan lolos `reconcile` sebelum DNS berpindah; ketika pengguna mulai sampai di situs baru, data sudah lengkap.
2. Tidak ada sumber tulis yang perlu dibekukan: Appwrite tidak dapat dijangkau, dan situs lama tidak menulis ke Supabase.
3. Selama propagasi, tiap pengguna melihat situs lama (sisi lama, tidak menyentuh Supabase) atau situs baru (data lengkap). Tidak ada keadaan setengah-jadi yang berbahaya.
4. Halaman maintenance pun butuh sertifikat valid yang sama; tidak mempersingkat jendela. Jendela nyata dibatasi DNS + sertifikat, bukan data.
5. Menghemat kredit Netlify dan menghapus tugas kode (mode 503, rute bypass) dari jalur kritis.

Yang tetap dilakukan: pemilik boleh mengumumkan **jadwal go-live** dan bahwa pengguna perlu **login ulang** (sesi baru); selama jendela sebagian pengguna dapat melihat peringatan sertifikat (sudah terjadi sekarang) dan sebaiknya tidak membayar sampai pengumuman selesai. Pengumuman bersifat opsional pemilik, dikirim manual ke 15 akun lewat saluran di luar sistem.

## 5. Runbook

Perintah dijalankan dari `scripts/migration` kecuali dinyatakan lain. **Siapa**: PEM / ORK / SUB / SEH (lihat §0). Kolom **Rollback** merujuk §9.

**Persiapan shell operator** (hanya NAMA variabel; nilai dimuat dari berkas rahasia di luar repo; jangan di-`echo`, jangan di-commit):

```bash
cd scripts/migration && npm ci
# Supabase PROD (tujuan): SUPABASE_URL  SUPABASE_SERVICE_ROLE_KEY  SUPABASE_PROD_REF  SUPABASE_PROD_DB_URL (pooler session 5432)
# Lainnya: MIGRATION_DATA_ROOT (di luar repo)  APP_ORIGIN (=https://marketiv.id)  BACKUP_DIR (=~/Downloads/backup_marketiv)
export RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-cutover-prod"
export RUN_DIR="$MIGRATION_DATA_ROOT/$RUN_ID"
# fish: set -x RUN_ID (date -u +%Y%m%dT%H%M%SZ)-cutover-prod; set -x RUN_DIR $MIGRATION_DATA_ROOT/$RUN_ID
```

### Fase A. Persiapan (tidak ada dampak publik)

| No | Langkah | Aksi persis | Siapa | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|
| 1 | Putuskan plan dan izin komersial (K1, K3) | Baca ketentuan resmi plan FREE untuk pemakaian komersial; putuskan FREE atau Pro. Catat keputusan + tanggal di `progress/fase-10.md`. Dampak FREE: tanpa backup otomatis, jeda otomatis project tidak aktif, SMTP bawaan terbatas (SMTP custom wajib), rate limit Auth per IP (semua request dari server Netlify satu IP), tanpa leaked password protection. Kuota project aktif FREE = 2 (staging + prod): jangan buat project ketiga. | PEM | Keputusan tertulis. Izin komersial tidak jelas = tunda. | n/a |
| 2 | Verifikasi project prod | Dashboard / MCP read-only: ref `ysbarznhzltqvyzlduoo`, region `ap-southeast-1`, plan FREE, status `ACTIVE_HEALTHY`, kosong (Lampiran A.4 semua nol bila migration sudah ada). | SUB (baca) + PEM | Ref, region, plan sesuai. | n/a |
| 3 | Terapkan migration ke prod | CLI Supabase tidak terpasang (F8): terapkan `supabase/migrations/0001...0038` **berurutan** lewat `psql "$SUPABASE_PROD_DB_URL" -v ON_ERROR_STOP=1 -f <berkas>` atau Supabase MCP `apply_migration`. Dengan `psql`, catat versi di `supabase_migrations.schema_migrations` agar sama dengan staging. **Jangan** `supabase db reset --linked`. | SUB (setelah "ya" PEM) | `select count(*) from supabase_migrations.schema_migrations` = jumlah migration staging (30 berkas: 0001-0007, 0010-0032). | Project masih kosong: ulangi dari awal atas keputusan PEM. |
| 4 | Verifikasi skema prod | Lampiran A.1-A.4 (5 job cron, 8 bucket, publikasi Realtime, tabel kosong); Advisors security + performance. | SUB | 5 job `active`; 8 bucket; Realtime `messages` + `notifications`; advisor 0 lint kritis (WARN leaked password protection diterima). | Perbaiki lewat migration baru (PR). |
| 5 | Auth prod: pengaturan dasar | Authentication: **Confirm email OFF**; secure email change ON; password minimum 8; Email OTP expiration 900, length 6; Site URL `https://marketiv.id`; Redirect URLs `https://marketiv.id/**`, `https://www.marketiv.id/**`, `https://admin.marketiv.id/**`; Rate Limits "Sign-ups and sign-ins" dan "Token verifications" dinaikkan (mis. 100 per 5 menit). | PEM | Tiap butir dicentang di `progress/fase-10.md`. | Ubah balik. |
| 6 | SMTP prod + DNS email (K4) | PEM memilih penyedia SMTP; domain pengirim `marketiv.id`. Tambah SPF/DKIM/DMARC di **hPanel Hostinger > DNS** tanpa menyentuh record lain; **hanya satu record SPF** (gabungkan `include:` penyedia ke SPF Hostinger yang ada); DMARC saat ini `p=none` (naikkan hanya atas keputusan PEM). Supabase > Authentication > Emails > SMTP: tempel 4 template dari `supabase/templates/` (`confirmation.html`, `magic_link.html`, `recovery.html`, `email_change.html`). Password SMTP hanya di password manager. | PEM | OTP uji tiba di inbox utama; header SPF dan DKIM pass. Hapus user uji (prod wajib kosong sebelum langkah 15). | Kembalikan SMTP; record DNS tambahan boleh tetap. |
| 7 | Google OAuth prod | Google Cloud Console: OAuth client dengan redirect URI `https://ysbarznhzltqvyzlduoo.supabase.co/auth/v1/callback`; consent screen **In production**; domain terotorisasi `marketiv.id`. Supabase > Providers > Google: isi Client ID/Secret. Netlify env `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH=true` (langkah 11). | PEM | Login Google akun uji berhasil di permalink QA (langkah 26); hapus user uji sebelum langkah 15. | Matikan provider; env `false`. |
| 8 | Fee dan variabel bisnis (K6) | Variabel global Appwrite tidak dapat dibaca lagi. Pakai default di `env-inventory.md` kecuali PEM menyebut nilai lain. `select key, value from private.finance_settings;` di prod (default `fee_rate` 0.02, `fee_flip_threshold` 1000). Bila nilai berbeda dari default: `update private.finance_settings set value = '<angka>'::jsonb where key = 'fee_rate';` **dan** env Netlify `FEE_RATE` sama (dua sumber, isu env-inventory #2). | PEM + SUB | `fee_rate` DB = `FEE_RATE` env. | Kembalikan 0.02 / 1000. |
| 9 | Midtrans: rotasi, kunci, URL lama (K5) | (a) **Rotasi dulu**: kunci production lama bocor di screenshot (F6): regenerate server key + client key di dashboard Midtrans production; kunci lama dianggap tidak berlaku. (b) Catat **Payment Notification URL yang berlaku sekarang** (bahan rollback; hanya URL, bukan kunci). (c) Kunci baru hanya di password manager dan env Netlify context Production. (d) E2E sandbox (bayar order, top-up campaign, expire, cancel) di staging bila belum, atau putuskan menunda (S14). | PEM | URL lama tercatat; kunci lama tidak ada di Netlify/repo/log. Production: `MIDTRANS_IS_PRODUCTION=true`, `NEXT_PUBLIC_MIDTRANS_ENV=production`. Sandbox: `false`/`sandbox`. | Kembali ke sandbox (env) dan URL lama. |
| 10 | Kode dan tooling siap | (a) Guard `--target prod` (`lib/cli.ts` + `lib/guard.ts`): ref terpin `ysbarznhzltqvyzlduoo` dari env `SUPABASE_PROD_REF`, `SUPABASE_URL` berref sama, `--confirm-ref` + satu konfirmasi independen kedua, `SUPABASE_STAGING_*` tidak boleh lolos sebagai prod; PR terpisah, **review khusus PEM**. (b) `node --version` >= 22.18; `npm ci && npm run typecheck && npm test` hijau; `age --version`; `df -h "$MIGRATION_DATA_ROOT"` cukup (backup 5,4 MB + run-dir); env rahasia dimuat tanpa echo. (c) **Mode maintenance tidak dikerjakan** (§4). | SUB + PEM (review) | Uji penolakan: ref salah = exit 3; tanpa konfirmasi kedua = exit 3; `--target prod --dry-run` hanya membaca. PEM menyetujui diff. | Revert PR. |
| 11 | Netlify: domain, env Production, kredit | (a) Tambah domain kustom (tanpa mengubah DNS; status *Awaiting External DNS* normal): site `marketiv-production` = `marketiv.id` (primary) + `www.marketiv.id`; site `marketiv-admin` = `admin.marketiv.id`. (b) **Ganti** env context **Production** di kedua site dari nilai Appwrite lama ke Supabase prod + Midtrans production persis checklist di [env-inventory.md](./env-inventory.md) (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` [secret], `MIDTRANS_SERVER_KEY` [secret], `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY`, `MIDTRANS_IS_PRODUCTION`, `NEXT_PUBLIC_MIDTRANS_ENV`, `NEXT_PUBLIC_APP_ENV=production`, `NEXT_PUBLIC_USE_MOCK_DATA=false`, `NEXT_PUBLIC_ADMIN_APP_URL`, `NEXT_PUBLIC_USER_APP_URL`, `FEE_RATE`, kredensial AI minimal satu penyedia). `NEXT_PUBLIC_*` ditanam saat build: salah nilai = build ulang (kredit). (c) Team > Usage: sisa kredit >= 60 (dua deploy produksi = 30 kredit + cadangan ulang 30); jangan lewati akhir bulan bila mepet. | PEM | Nama env lengkap (hanya nama dicek); tidak ada env `*APPWRITE*` terisi nilai produksi lama yang masih dipakai kode; kredit sesuai. | Env bisa diubah; build ulang makan kredit. |
| 12 | **Stop auto publishing** | Kedua site Netlify > Deploys > **Stop auto publishing**. **Wajib sebelum langkah 25.** Visitor access **tetap** login tim Netlify (diubah di langkah 29, X1). | PEM | Banner "auto publishing stopped" di kedua site. | Start auto publishing. |
| 13 | Snapshot zona Hostinger | hPanel Hostinger > Domains > `marketiv.id` > DNS: bandingkan dengan tabel §6; simpan **tangkapan/ekspor zona** di password manager (bukan repo). Konfirmasi TTL `ALIAS @` dan `CNAME www` = 300 (turunkan ke 300 paling lambat 1 jam sebelum T_dns bila berbeda). `dig NS marketiv.id` = `pixel.dns-parking.com` + `byte.dns-parking.com`. | PEM + SUB (dig) | Tabel §6 cocok dengan hPanel (isi kolom nilai yang kosong di hPanel). Snapshot dipakai rollback. | n/a |
| 14 | Backup GitHub siap untuk prod | Workflow `backup-supabase.yml` harus ada di branch default `staging` agar jadwal cron aktif: PEM membuka dan menggabungkan PR (workflow diperbaiki di branch `fase-9-backup-fix`; run manual 50206404778 sukses, dump + storage terenkripsi age terbukti terdekripsi pemilik). Secret repo `marketiv-id/marketiv-web`: `SUPABASE_DB_URL` (pooler session 5432), `SUPABASE_SERVICE_ROLE_KEY`, `BACKUP_AGE_RECIPIENT` (secret) dan variable `SUPABASE_URL`: **arahkan ke project prod** (nilai hanya di password manager; lihat [runbook/backup-restore.md](./runbook/backup-restore.md)). | PEM | Run manual terhadap prod dilakukan di langkah 23. | Matikan workflow. **Cutover tidak boleh jalan tanpa backup.** |

### Fase B. Muat data ke Supabase prod (prod belum melayani trafik)

Semua perintah `--target prod` butuh persetujuan "ya" PEM per langkah dan guard langkah 10. `--require-empty` hanya pada eksekusi pertama; ulang setelah interupsi dengan `--resume` (atau tanpa `--require-empty` bila sebagian sudah dimuat; skrip idempoten).

| No | Langkah | Aksi persis | Siapa | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|
| 15 | Pra-kondisi muat | Lampiran A.4 di prod: `auth.users` = 0, `users` = 0, `legacy_user_map` = 0, `migration_rejects` = 0, `storage.objects` = 0 (hapus user uji langkah 6-7 bila ada). Backup asli ada dan utuh di `$BACKUP_DIR` (izin 700/600); arsip `~/migration-data/archives/backup_marketiv-20261031.tar.age` ada. | SUB | Semua nol. Prod tidak kosong = **berhenti**, PEM memutuskan. | Batalkan (belum ada perubahan). |
| 16 | Matikan cron prod | Lampiran A.5: nonaktifkan 5 job `pg_cron` selama muat (mencegah `expire_stale_claims`/`auto_approve_orders` mengubah baris yang baru dimuat). | SUB | `select jobname, active from cron.job` = 5 baris `active = false`. | A.5 (aktifkan). |
| 17 | Backup jadi run-dir | `node import-backup.ts --backup-dir "$BACKUP_DIR" --target prod --kind cutover --run-id "$RUN_ID"` (hanya membaca folder backup; guard menolak backup dari project selain produksi; jumlah baris dicocokkan dengan manifest backup). | SUB | Exit 0; `$RUN_DIR/export/manifest.json` = 95 baris, 15 akun Auth, 13 file. | Hapus `$RUN_DIR` (PII). |
| 18 | Impor user (Auth) | `node import-users.ts --target prod --confirm-ref ysbarznhzltqvyzlduoo --run-dir "$RUN_DIR" --dry-run`, lalu `... --require-empty` (tanpa `--dry-run`). `--no-passwords` **tidak** dipakai kecuali Plan B (§10). | SUB | Exit 0; 15 `auth.users`; `legacy_user_map` 15; Lampiran A.6 = 11 / 2 / 2 (hash varian 1 / varian 2 / tanpa password). | Hapus user Auth lewat dashboard bila batal total. |
| 19 | Transform dan load | `node transform-load.ts --target prod --confirm-ref ysbarznhzltqvyzlduoo --run-dir "$RUN_DIR" --dry-run`, lalu tanpa `--dry-run` dengan `--require-empty --allow-reject ai_requests:not_null_violation,wallets:wallet_user_tanpa_baris_users`. Dua reject itu sudah dijelaskan dan disetujui (progress/fase-09.md): 1 `ai_requests` tanpa `user_id`; 1 wallet milik akun Auth tanpa baris users (saldo 0). `--refresh` dan `--allow-reject` selain dua ini **jangan** dipakai. | SUB | Exit 0; `migration_rejects` = **tepat 2** (Lampiran A.7: dua alasan di atas); 14 `users`, 9 umkm, 4 creator, 6 campaign `draft` (A1: `remaining_budget` 0, `published_at` null; `budget` 50.000 tetap per D4), 14 wallet saldo 0. Reject lain = **NO-GO**. | Idempoten: ulang. |
| 20 | Salin file + rewrite URL | `APP_ORIGIN="https://marketiv.id" node copy-storage.ts --target prod --confirm-ref ysbarznhzltqvyzlduoo --run-dir "$RUN_DIR" --phase all --allow-reject ai_requests:not_null_violation,wallets:wallet_user_tanpa_baris_users` | SUB | Exit 0; objek storage avatars 1, logos 6, campaign-assets 6 (13); 0 `user_files` yatim; 0 sisa pola URL lama. | Idempoten; ulang. |
| 21 | **Reconcile = GO/NO-GO data** | `APP_ORIGIN="https://marketiv.id" node reconcile.ts --target prod --confirm-ref ysbarznhzltqvyzlduoo --run-dir "$RUN_DIR" --fail-on-warn --cutover --allow-reject ai_requests:not_null_violation,wallets:wallet_user_tanpa_baris_users`. Laporan `$RUN_DIR/reports/reconcile-*.md` (tanpa PII). | SUB | **Exit 0 (12 cek PASS pada jalur pg) = GO data. Exit 1 = NO-GO**: satu selisih apa pun (baris per tabel, saldo per user/total, escrow `held`, payment `paid`, withdrawal, jumlah file per bucket, URL) = berhenti; jangan lanjut ke langkah 22. Exit 4: ulang. | Perbaiki / muat ulang (idempoten); tidak ada publik terdampak. |
| 22 | Verifikasi pasca-load (SQL) | Lampiran A.6-A.9: 15 `auth.users`, 14 `users`; **admin hanya `6a8cd8c4002ecd2aac61`** (`app_metadata.role = 'admin'` dan `public.users.role = 'admin'`, aktif); `finance_reconciliation` tanpa `diff <> 0`; 8 bucket, 35 tabel; hash Argon2 11/2/2 utuh. Setelah ini PEM memutuskan nasib folder backup asli (K7, X3); jangan hapus sebelum langkah 23 selesai. | SUB | Semua cocok. Selisih tak terjelaskan = NO-GO. | Muat ulang. |
| 23 | Dump manual + backup GitHub (titik pulih) | (a) Dump manual terenkripsi dengan `scripts/migration/backup-supabase/backup-local.sh` (`BACKUP_DB_URL=<prod session pooler> AGE_RECIPIENT=<public key> ... prod`), simpan di `~/migration-data/backups/`. (b) PEM menjalankan workflow **Backup Supabase** manual (`include_storage` true) terhadap secret prod; artifact `supabase-db-<id>` dan `supabase-storage-<id>` ada. (c) PEM menguji dekripsi (runbook/backup-restore.md §5.0 dan §5.3). Free tidak punya backup bawaan: ini satu-satunya titik pulih. | SUB + PEM | Artefak ada, ukuran > 0, ekstensi `.age`; `pg_restore -l` / `tar tzf` terbaca. | Backup lama tetap ada. |
| 24 | Aktifkan cron prod | Lampiran A.5 (aktifkan 5 job). Cron manual untuk uji: S15. | SUB | 5 baris `active = true`. | Nonaktifkan lagi (A.5). |

### Fase C. Build produksi tanpa publish dan QA

| No | Langkah | Aksi persis | Siapa | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|
| 25 | Merge ke `production` (tidak dipublish) | Prasyarat: langkah 11 dan 12 selesai, `npm run lint`, `npm run typecheck`, `npm test` di root dan `admin/` hijau. PEM menggabungkan PR `migrasi-supabase` → `production`. Dengan Auto publishing mati, kedua site membangun **deploy produksi berstatus Ready tetapi bukan Published** (publik masih situs lama). Catat ID deploy dan permalink `https://<deploy-id>--marketiv-production.netlify.app` dan `...--marketiv-admin.netlify.app`. Code freeze `production` sampai T+1. (Merge terjadi di sini, bukan di go-live, karena QA butuh deploy dari branch `production`; efek publik baru terjadi saat *Publish* di langkah 29.) | PEM (merge) + ORK | Dua deploy *Ready*, bukan *Published*; usage naik ≈ 30 kredit. | Abaikan deploy; produksi lama tidak terpengaruh. |
| 26 | QA di permalink (login tim Netlify) | (a) Supabase prod Redirect URLs: tambah **sementara** `https://*--marketiv-production.netlify.app/**` dan `https://*--marketiv-admin.netlify.app/**`. (b) PEM + SUB menjalankan smoke §7 (baris bertanda "permalink"): login akun migrasi **dengan password asli** (QA pemilik), kedua varian hash, Google, reset OTP, data asli tampil, campaign `draft`, upload, chat realtime, admin, cron manual. Webhook Midtrans tidak dapat diuji di permalink (401 login tim). Bersihkan data uji. | PEM + SUB | Semua baris permalink lulus (§7). Login varian 1 gagal = putusan GO-B/NO-GO (§8, K11). | Perbaiki, ulang build (kredit) atau NO-GO. |
| 27 | **GO/NO-GO H-1** | Periksa P1-P13 satu per satu; catat di `progress/fase-10.md`. Jadwalkan T0 (K8); Sehan konfirmasi hadir; pemilik mengosongkan jadwal sampai T0 + 4 jam. Pastikan K1, K2, K3, K4, K5, K6, K9 tertulis. | PEM + ORK + SEH | Keputusan tertulis. Satu prasyarat gagal = NO-GO, jadwal ulang. | Jadwal ulang. |

### Fase D. Go-live (butuh "GO CUTOVER" dan kehadiran Sehan)

| No | Langkah | Aksi persis | Siapa | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|
| 28 | **Persetujuan go-live** | Pra-cek singkat: dump/backup terbaru <= 24 jam (ulang langkah 23 bila lebih), snapshot zona §6 siap di tangan, status Supabase prod bukan paused, kredit Netlify, Sehan hadir. **PEM mengetik "GO CUTOVER" di chat**; ORK mencatat jam T0. Tanpa kalimat itu, langkah 29-35 **tidak dijalankan**. | PEM + ORK + SEH | Jam T0 dan kalimat persetujuan tercatat. | Tunda. |
| 29 | Publish kedua site + Visitor access publik (X1) | Site user dan admin > Deploys > deploy langkah 25 > **Publish deploy**. Lalu di kedua site Visitor access dari login tim ke **non-production deploys only** (publik pada Production; preview/branch tetap terlindungi). Auto publishing tetap mati. | PEM | `https://marketiv-production.netlify.app` (atau permalink) dan `marketiv-admin.netlify.app` terbuka tanpa login tim. | Visitor access kembali login tim (§9). |
| 30 | Ubah DNS di hPanel | hPanel Hostinger > DNS `marketiv.id`: ubah **hanya** `ALIAS @`, `CNAME www`, dan **tambah** `CNAME admin` ke nilai target Netlify di changeset DNS go-live (disusun sub agen S-H; lihat changeset DNS; nilai di sini **lihat changeset (~/migration-data/dns-go-live-changeset.md, di luar repo)**: apex = `ALIAS apex-loadbalancer.netlify.com` (fallback `A 75.2.60.5` bila hPanel menolak ALIAS pada apex), `www` = `CNAME marketiv-production.netlify.app`, `admin` = `CNAME marketiv-admin.netlify.app` (nilai dibaca dari panel Netlify 'Pending External DNS verification', 2026-12-18)). Jangan menyentuh MX, SPF, DKIM, DMARC, Mailtrap, `autodiscover`, `autoconfig`, `ftp`, `staging`, `finance`. TTL 300. Catat jam T_dns. SEH membandingkan tiap record dengan changeset. | PEM + SEH | hPanel menampilkan 3 perubahan; sisa 18 record persis §6. | Kembalikan ke tabel §6 (R-B). |
| 31 | Propagasi, sertifikat, Force HTTPS | SUB: `dig +short marketiv.id @1.1.1.1` dan `@8.8.8.8`, `dig +short www.marketiv.id`, `dig +short admin.marketiv.id` = target changeset. PEM: Netlify (kedua site) > Domain management > **Verify DNS configuration**; tunggu sertifikat `marketiv.id`, `www`, `admin`; aktifkan **Force HTTPS**. Bila perlu *Renew certificate* (batas §4). | SUB + PEM | `curl -sS -o /dev/null -w "%{http_code}\n" https://marketiv.id/` = 200 dengan sertifikat valid (tanpa peringatan); `www` mengarah ke apex; `https://admin.marketiv.id` 200. | R-B bila melewati `T_dns + 60 menit`. |
| 32 | Midtrans Notification URL production | Dashboard Midtrans (**production**, K5) > Settings > Configuration > Payment Notification URL = `https://marketiv.id/api/webhooks/midtrans`. Dilakukan **setelah** sertifikat valid. URL lama tercatat di langkah 9. | PEM | URL tersimpan; tes notifikasi dari dashboard = diterima. | Kembalikan ke URL lama. |
| 33 | **Smoke test produksi** (domain nyata) | Jalankan §7 (semua baris, S14 di sini). Kredensial akun uji internal hanya di password manager PEM. Catat hasil tiap baris; SEH pemeriksa kedua. Bersihkan data uji. | PEM + SUB + SEH | Semua baris lulus (S14 boleh "ditunda" bila Midtrans production belum aktif, keputusan tertulis). | R-B bila NO-GO. |
| 34 | **GO/NO-GO akhir**, catat T_buka | Terapkan §8. NO-GO = rollback (§9). Bila GO: catat T_buka; umumkan "selesai" (opsional, K10). | PEM | Keputusan + jam tercatat. | R-B. |
| 35 | Pemantauan 2 jam | Tiap 30 menit: Netlify > Logs > Functions (5xx), Supabase Logs (Auth, API, Postgres), dashboard Midtrans (notifikasi gagal), `select * from public.finance_reconciliation where diff <> 0;` (kosong), `select jobid, status, return_message from cron.job_run_details order by start_time desc limit 20;`. Sentry browser tidak aktif, jadi log Netlify/Supabase adalah alat utama. | SUB + SEH | Tidak ada 5xx beruntun, tidak ada login gagal massal (biasanya hash: Plan B §10), tidak ada notifikasi Midtrans gagal, `diff` nol. | R-B/R-C sesuai kondisi. |

### Fase E. Pasca-cutover

| No | Langkah | Aksi persis | Siapa | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|
| 36 | Harian T+1 s.d. T+7 | `finance_reconciliation` tanpa `diff <> 0`; project Supabase prod **tidak paused** (FREE menjeda project tidak aktif); run backup harian sukses dan artifact terenkripsi ada (cron aktif hanya bila workflow di branch default); `cron.job_run_details` tanpa error; Netlify Usage; Midtrans; log Auth. Catat di `progress/fase-10.md`. | SUB | Hijau 7 hari. | Roll-forward. |
| 37 | Cabut redirect sementara | T+1: hapus Redirect URL permalink `*--marketiv-*.netlify.app` di Supabase prod (langkah 26a). Code freeze `production` dicabut. | PEM | Redirect URL hanya tiga domain final. | n/a |
| 38 | Batas rollback DNS | Pada `T_buka + 24 jam`: tulis bahwa rollback DNS tidak lagi dianjurkan (ada tulis user di Supabase yang tak terlihat situs lama). Masalah ditangani maju (§9 R-C). | PEM | Catatan di `progress/fase-10.md`. | n/a |
| 39 | Auto publishing (K10) | Putuskan kapan **Start auto publishing** dinyalakan lagi di kedua site. Selama mati, merge ke `production` tidak otomatis live; rilis = *Publish deploy* manual. | PEM | Keputusan tertulis. | n/a |
| 40 | Ukur kredit Netlify | T+14: Team > Usage; tulis pemakaian dan perkiraan bulanan di `progress/fase-10.md`. | PEM | Angka tercatat. | n/a |
| 41 | Keputusan situs lama dan zona | Putuskan nasib hosting lama yang masih melayani `staging.marketiv.id`, `finance.marketiv.id`, `ftp` (K2) dan kontrak Hostinger. Tidak ada pemindahan nameserver (sudah Hostinger). | PEM | Keputusan tertulis. | n/a |
| 42 | **Hapus dump migrasi** (T+30) dan Fase 11 | §11 (termasuk folder backup asli bila belum, X3); lalu [11-cleanup.md](./11-cleanup.md). Tidak ada arsip akhir Appwrite maupun pelepasan project Appwrite (tidak dapat diakses). | SUB + PEM | Bukti di `progress/fase-10.md`. | Tidak dapat dibatalkan: pastikan arsip `.tar.age` terenkripsi utuh. |

## 6. DNS: snapshot zona Hostinger dan changeset go-live

Snapshot zona `marketiv.id` sebelum go-live (20 record; sumber: brief orkestrator 2026-12-18, nilai CNAME/MX/TXT dikonfirmasi dengan `dig` publik). Ini **pembanding rollback**: setelah rollback, zona harus persis sama. Kolom TTL yang kosong dicatat PEM dari hPanel di langkah 13.

| # | Nama | Tipe | Nilai | TTL | Berubah saat go-live |
|---|---|---|---|---|---|
| 1 | `@` | ALIAS | `marketiv.id.cdn.hstgr.net` | 300 | **Ya** (ALIAS `apex-loadbalancer.netlify.com` / CNAME `marketiv-production.netlify.app`; lihat langkah 30) |
| 2 | `www` | CNAME | `www.marketiv.id.cdn.hstgr.net` | 300 | **Ya** (ALIAS `apex-loadbalancer.netlify.com` / CNAME `marketiv-production.netlify.app`; lihat langkah 30) |
| 3 | `@` | MX | prioritas 5 `mx1.hostinger.com` | 14400 | Tidak |
| 4 | `@` | MX | prioritas 10 `mx2.hostinger.com` | 14400 | Tidak |
| 5 | `@` | TXT | `v=spf1 include:_spf.mail.hostinger.com ~all` | 3600 | Tidak (SPF diubah hanya di langkah 6 bila K4 butuh) |
| 6 | `_dmarc` | TXT | `v=DMARC1; p=none` | 3600 | Tidak |
| 7 | `hostingermail-a._domainkey` | CNAME | `hostingermail-a.dkim.mail.hostinger.com` | | Tidak |
| 8 | `hostingermail-b._domainkey` | CNAME | `hostingermail-b.dkim.mail.hostinger.com` | | Tidak |
| 9 | `hostingermail-c._domainkey` | CNAME | `hostingermail-c.dkim.mail.hostinger.com` | | Tidak |
| 10 | `rwmt1._domainkey` | CNAME | `rwmt1.dkim.smtp.mailtrap.live` | | Tidak |
| 11 | `rwmt2._domainkey` | CNAME | `rwmt2.dkim.smtp.mailtrap.live` | | Tidak |
| 12 | `mt-link` | CNAME | `t.mailtrap.live` | | Tidak |
| 13 | `mt31` | CNAME | `smtp.mailtrap.live` | | Tidak |
| 14 | `autodiscover` | CNAME | `autodiscover.mail.hostinger.com` | | Tidak |
| 15 | `autoconfig` | CNAME | `autoconfig.mail.hostinger.com` | | Tidak |
| 16 | `ftp` | A | `153.92.11.103` | 1800 | Tidak |
| 17 | `staging` | A | `153.92.11.103` | 1800 | Tidak (K2) |
| 18 | `staging` | AAAA | `2a02:4780:6:1512:0:967:ff7e:4` | 1800 | Tidak (K2) |
| 19 | `finance` | A | `153.92.11.103` | 1800 | Tidak (K2) |
| 20 | `finance` | AAAA | `2a02:4780:6:1512:0:967:ff7e:4` | 1800 | Tidak (K2) |

Catatan:
- **Selisih yang perlu dicek PEM di langkah 13.** `dig` publik (2026-12-18) untuk `staging`, `finance`, dan apex mengembalikan IP CDN Hostinger yang berputar dengan TTL 60 (bukan `153.92.11.103`); hanya `ftp` yang menjawab `153.92.11.103`. Kemungkinan record zona di-proxy CDN Hostinger. Nilai zona yang benar dibaca dari hPanel dan dipakai sebagai snapshot; jangan mengandalkan `dig` untuk nilai A/AAAA.
- Record baru go-live: `admin` CNAME (target lihat changeset (~/migration-data/dns-go-live-changeset.md, di luar repo)). **Tidak dibuat:** `midtrans-webhook` (NXDOMAIN, tidak dipakai), `api*` (Appwrite; tidak ada).
- Changeset go-live **detail** (nilai target Netlify per record, urutan, verifikasi) disusun sub agen S-H: lihat changeset DNS (tautan ditambahkan ORK saat berkas itu digabung). Dokumen ini **tidak** mengarang nilai Netlify; tempat kosongnya `lihat changeset (~/migration-data/dns-go-live-changeset.md, di luar repo)`.
- MX/SPF/DKIM/DMARC: perubahan apex `ALIAS` tidak boleh menghapus record lain di apex; verifikasi setelah ubah dengan `dig MX marketiv.id` dan `dig TXT marketiv.id` (harus sama dengan tabel).

## 7. Smoke test (langkah 26 di permalink; langkah 33 di domain nyata)

Kredensial akun uji internal hanya di password manager PEM; **tidak pernah ditulis di dokumen, chat, atau log**. SUB menyediakan daftar ID Auth lama per varian hash dari backup (hitungan dan ID lama saja; tanpa email dan hash). Kolom **Di**: P = permalink (langkah 26), D = domain nyata (langkah 33); "P+D" = dua-duanya.

| ID | Di | Skenario | Cara | Hasil yang diharapkan | Jika gagal |
|---|---|---|---|---|---|
| S1 | D | Domain + sertifikat | `https://marketiv.id`, `https://www.marketiv.id` (ke apex), `https://admin.marketiv.id`; `/api/health/after` | 200/301 benar, sertifikat valid, Force HTTPS | Tahan, perbaiki DNS/sertifikat; lewat batas §4 = R-B |
| S2 | P+D | Login UMKM (password lama) | Akun UMKM internal | Dashboard UMKM; data asli (bukan mock); campaign hasil transform A1 berstatus `draft` | NO-GO |
| S3 | P+D | Login kreator (password lama) | Akun kreator internal | Dashboard kreator; profil dan klaim tampil | NO-GO |
| S4 | P+D | Login admin | Akun admin `6a8cd8c4002ecd2aac61` di app admin | Dashboard admin; antrean terbuka tanpa error. **Admin hanya satu** (A.8). Non-admin ditolak di admin | NO-GO |
| S5 | P+D | Hash varian 1 `m=65536,t=4,p=3` (**11 user**) | Login akun internal berhash varian 1. Varian ini lulus di GoTrue staging dengan akun sintetis (`login-hash-check.ts`); ini uji dengan **password asli** | Login berhasil. Gagal = GO-B (§8) hanya bila S8 lulus dan PEM memilih Plan B (K11); selain itu NO-GO | Plan B §10 |
| S6 | P+D | Hash varian 2 `m=7168,t=5,p=1` (**2 user**) | Akun internal varian 2 | Login berhasil | NO-GO |
| S7 | P+D | Login Google (**2 user Google tanpa password**) | PEM login Google; sebelum dan sesudah: A.6 | Masuk ke akun yang **sama**; `auth.users` tetap 15 | NO-GO bila membuat akun ganda; kurang konfigurasi = perbaiki dan ulang |
| S8 | P+D | Reset password via OTP | "Lupa password" satu akun internal | OTP tiba (SMTP prod), set password baru, login; sesi lama dicabut | NO-GO (jalur pemulihan wajib hidup) |
| S9 | P+D | Saldo dan escrow | Halaman wallet UMKM/kreator; admin: ringkasan keuangan | Sama dengan laporan reconcile (saldo semua 0, tabel uang kosong); `finance_reconciliation` tanpa `diff <> 0` | NO-GO |
| S10 | P+D | Upload file | Avatar (publik), satu dokumen privat (`user-files`, signed upload + confirm), lalu hapus | Berhasil; `user_storage_usage.used_bytes` naik lalu turun | NO-GO |
| S11 | P+D | Buka file hasil migrasi | Logo UMKM, thumbnail campaign, avatar (publik 200); file privat via route | Semua 200; tidak ada URL pola Appwrite tersisa. Referensi privat berbentuk `https://marketiv.id/api/files/...` baru resolve penuh di D | NO-GO |
| S12 | P+D | Chat realtime | Dua browser, dua akun, satu percakapan | Pesan dan notifikasi muncul **tanpa refresh** | NO-GO (Realtime) |
| S13 | P+D | Admin: antrean baca | Submission, withdrawal, rate card validation, banding | Terbuka tanpa 5xx | NO-GO |
| S14 | D | Pembayaran | **Production**: bayar nominal terkecil, pastikan webhook masuk (payment `paid`, escrow/budget sesuai), refund di dashboard Midtrans dan catat di ledger lewat jalur yang ada (`admin_refund_escrow` bila relevan); `finance_reconciliation` nol. **Sandbox**: ulangi dengan kunci sandbox. Production belum aktif: "ditunda", pembayaran riil tidak dibuka | `paid` dan ledger konsisten; saldo akhir kembali ke nol | NO-GO bila webhook gagal atau diff ≠ 0 |
| S15 | P+D | Cron manual | `select private.expire_stale_claims();` `select private.auto_approve_orders();` `select private.reconcile_release_escrow();` `select private.expire_unattached_payments();` `select private.fee_rate_flip_check();` lalu A.1 (5 job aktif) | Tanpa error; tidak ada perubahan uang tak terduga | NO-GO |
| S16 | P+D | Email | Register/verifikasi OTP ke inbox nyata | Email tiba di inbox utama, kode berlaku 15 menit | NO-GO (SMTP/DNS) |
| S17 | D | Email lama utuh | Kirim dan terima email uji di alamat `@marketiv.id` (Hostinger Mail); `dig MX`/`TXT` sama dengan §6 | MX/SPF/DKIM tidak berubah, email jalan | R-B segera (record tak sengaja berubah) |
| S18 | P+D | Chatbot | `/api/chat` menjawab | Respons wajar | Perbaiki env; tidak memblokir bila lain hijau (putuskan PEM) |
| S19 | D | Sesi user vs admin terpisah | Login admin di browser yang sama dengan sesi user | Sesi user tidak ikut keluar/terambil | NO-GO |

## 8. Kriteria GO / NO-GO

**GO muat data (langkah 21):** `reconcile` exit 0 dengan `--fail-on-warn --cutover`, `migration_rejects` tepat 2 (dua alasan yang disetujui), verifikasi SQL langkah 22 sesuai.

**GO go-live (langkah 34):** semua baris smoke S1-S19 lulus (S14 boleh "ditunda" bila Midtrans production belum aktif, dengan keputusan PEM tertulis), keputusan PEM tercatat sebelum `T_dns + 60 menit`.

**NO-GO (rollback §9)** bila salah satu:

| # | Kriteria |
|---|---|
| N1 | Reconcile selisih apa pun (satu selisih = NO-GO). Berlaku di langkah 21: **jangan lanjut ke Fase C**. |
| N2 | `migration_rejects` selain dua yang disetujui. |
| N3 | URL di DB tidak resolve (cek URL `reconcile`). |
| N4 | Sampel login gagal: akun varian 2, Google, admin, atau akun mana pun di luar varian 1. |
| N5 | Jumlah `auth.users` atau `public.users` tidak sama dengan backup; ada admin selain `6a8cd8c4002ecd2aac61`; 5 job cron tidak aktif. |
| N6 | `finance_reconciliation` punya `diff <> 0`; atau webhook Midtrans gagal pada S14. |
| N7 | Sertifikat tidak valid sampai `T_dns + 60 menit`, atau 5xx pada smoke. |
| N8 | MX/SPF/DKIM berubah atau email Hostinger terganggu (S17). |
| N9 | "GO CUTOVER" tidak diketik pemilik, atau Sehan tidak hadir (langkah 29-35 tidak dimulai). |

**GO-B (GO dengan Plan B):** satu-satunya kegagalan adalah login varian 1 (S5), reset OTP (S8) lulus, dan PEM memilih lanjut secara eksplisit (K11). Efek: 11 user memakai "Lupa password" (§10).

## 9. Rollback

Rollback tidak mengembalikan ke Appwrite (tidak ada). Rollback = **kembalikan record DNS ke snapshot zona Hostinger (§6) dan batalkan publish**. Data di Supabase prod **tidak dihapus** oleh rollback.

### R-A. Sebelum langkah 29 (belum ada efek publik)

Berhenti. Situs lama tidak tersentuh. Perbaiki lalu ulangi dari langkah yang gagal. Data prod yang sudah dimuat idempoten; muat ulang tanpa `--require-empty` bila perlu. `reset-target --target prod` **tidak ada** dan tidak dibuat; bila data prod rusak, pilihan PEM: pulihkan dari dump manual (langkah 23) atau buat project baru (ref berubah, perbarui dokumen/env). **Jangan** `supabase db reset --linked`.

### R-B. Setelah langkah 29, belum ada pengguna nyata yang menulis (smoke test saja)

| No | Aksi | Siapa |
|---|---|---|
| B1 | Putuskan NO-GO; catat jam dan alasan. | PEM |
| B2 | hPanel > DNS: kembalikan `ALIAS @` ke `marketiv.id.cdn.hstgr.net` (TTL 300), `CNAME www` ke `www.marketiv.id.cdn.hstgr.net` (TTL 300), **hapus** `CNAME admin` (sebelumnya NXDOMAIN). Bandingkan seluruh zona dengan §6; SEH pemeriksa kedua. | PEM + SEH |
| B3 | `dig +short` apex dan `www` pada `@1.1.1.1` dan `@8.8.8.8` = nilai snapshot; MX/TXT tidak berubah. | SUB |
| B4 | **Batalkan publish**: kedua site Netlify, Visitor access kembali ke login tim Netlify (site tidak publik lagi; X1 dibalik). Bila ada deploy produksi sebelumnya, boleh *Publish deploy* yang lama atau *Lock publishing*. Auto publishing tetap mati. | PEM |
| B5 | Midtrans Notification URL kembali ke nilai lama (catatan langkah 9). | PEM |
| B6 | Supabase prod: **dibiarkan**. Bersihkan data uji smoke (akun/berkas uji). Cron boleh tetap aktif (data uang nol). | SUB |
| B7 | Verifikasi situs lama menjawab seperti sebelum go-live (catatan: backend situs lama tidak dijamin berfungsi karena Appwrite hilang; rollback mengembalikan keadaan awal, bukan layanan yang sehat). | SUB |

Waktu balik: ubah record ≈ 5-10 menit manusia + propagasi TTL 300 detik (≈ 5-10 menit) ≈ 10-20 menit (estimasi; resolver yang mengabaikan TTL bisa lebih lama).

### R-C. Setelah ada pengguna nyata menulis

Rollback DNS masih mungkin secara teknis, tetapi tulisan pengguna (daftar, campaign, chat, uang) ada di Supabase dan tidak terlihat oleh situs lama; selain itu kondisi situs lama tidak dijamin. Default = **roll-forward** (perbaiki di Supabase/Netlify, hotfix). Rollback hanya oleh PEM untuk masalah fatal (login massal gagal tak tertolong reset OTP, data korup terbukti, ketidakcocokan keuangan, kebocoran keamanan). Bila dilakukan: B1-B7, **ditambah** snapshot dulu (dump manual terenkripsi) dan jangan hapus apa pun di Supabase; pengguna dikabari bahwa aktivitas sejak T_buka tidak terlihat sementara.

## 10. Plan B: reset password paksa (hash varian 1)

Dipakai bila login hash `m=65536,t=4,p=3` gagal (S5) dan PEM memilih GO-B, atau login gagal massal terdeteksi (langkah 35).

1. Jalur pemulihan = alur OTP reset Fase 4 ("Lupa password"; sesi dicabut setelah reset). Tidak butuh perubahan data.
2. Kirim email ke 11 akun varian 1 (daftar ID dari SUB; alamat dari backup di mesin operator): "Demi keamanan, atur ulang password melalui Lupa password." Siapkan teks sebelum T0.
3. Opsional: ulangi `import-users --no-passwords` hanya untuk user yang bersangkutan (perilaku persis per `scripts/migration/README.md`). Bukan syarat.
4. Catat jumlah terdampak dan yang sudah reset (log Supabase Auth) di `progress/fase-10.md`.

Catatan: pada gladi staging, kedua varian lulus login dengan akun sintetis; Plan B hanya cadangan bila akun nyata gagal.

## 11. Prosedur hapus dump (T+30)

Semua yang berisi PII atau hash password: `$MIGRATION_DATA_ROOT/<run-id>/` (`rehearsal1`, `rehearsal2`, `cutover`), klaster PG lokal (`pgdata-local*`, `pgtap-out`), hasil dekripsi arsip, salinan backup manual yang diunduh, **folder backup asli `~/Downloads/backup_marketiv`** (X3; arsip terenkripsi `~/migration-data/archives/backup_marketiv-20261031.tar.age` dipertahankan sesuai keputusan masa simpan K7), dan data prod yang dimuat ke **Supabase staging** saat gladi (sudah dikosongkan setelah gladi 3; verifikasi ulang).

1. **Prasyarat:** arsip `.tar.age` terverifikasi (dekripsi sudah lulus oleh pemilik: 58 berkas cocok manifest); keputusan masa simpan (K7); T+30 setelah T_buka.
2. **Daftar dulu:** `find "$MIGRATION_DATA_ROOT" -mindepth 1 -maxdepth 1 -printf '%f %TY-%Tm-%Td\n'` (nama dan tanggal saja). Simpan di `progress/fase-10.md`.
3. **Hapus berkas:** `find <target> -type f -exec shred -u -n 1 {} +` lalu `rm -rf`. `shred` tidak andal di SSD/btrfs/ZFS/snapshot: andalkan enkripsi disk penuh dan crypto-erase; `rm` biasa memenuhi syarat bila disk terenkripsi.
4. **Staging:** verifikasi kosong dengan `node reset-target.ts --target staging --confirm-ref "$SUPABASE_STAGING_REF" --yes-wipe` bila perlu.
5. **Artifact backup GitHub:** terenkripsi dan kedaluwarsa otomatis (retensi 30 hari).
6. **Bukti** (tanpa isi data) di `progress/fase-10.md`: tanggal, daftar run-id, metode, `find ... -type f | wc -l` = 0, tanda tangan PEM.
7. Kunci privat `age` tetap hanya milik PEM (lokasi disimpan pemilik; dokumen tidak mencatat path atau isi).

## Lampiran A. SQL verifikasi (SQL Editor Supabase prod; hanya baca kecuali A.5)

```sql
-- A.1 cron: 5 baris (auto-approve-orders, expire-stale-claims, expire-unattached-payments, fee-rate-flip, reconcile-release-escrow)
select jobname, schedule, active from cron.job order by jobname;

-- A.2 bucket: 8 baris (avatars, creator-banners, logos, portfolios, campaign-assets; deliverables, fraud-evidence, user-files)
select id, public, file_size_limit from storage.buckets order by id;

-- A.3 realtime: messages dan notifications
select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;

-- A.4 prod kosong sebelum muat (semua nol)
select (select count(*) from auth.users) as auth_users,
       (select count(*) from public.users) as app_users,
       (select count(*) from public.legacy_user_map) as legacy_map,
       (select count(*) from public.migration_rejects) as rejects,
       (select count(*) from storage.objects) as storage_objects;

-- A.5 cron: nonaktifkan / aktifkan kembali (ganti false menjadi true untuk mengaktifkan)
select cron.alter_job(jobid, active := false) from cron.job
 where jobname in ('auto-approve-orders','expire-stale-claims','fee-rate-flip','reconcile-release-escrow');
select jobname, active from cron.job order by jobname;

-- A.6 hitungan user dan varian hash (HANYA hitungan; jangan menampilkan hash). Harapan: 15 / 11 / 2 / 2
select count(*) as auth_users,
       count(*) filter (where encrypted_password like '$argon2id$v=19$m=65536,t=4,p=3$%') as hash_varian_1,
       count(*) filter (where encrypted_password like '$argon2id$v=19$m=7168,t=5,p=1$%')  as hash_varian_2,
       count(*) filter (where coalesce(encrypted_password,'') = '') as tanpa_password
  from auth.users;

-- A.7 reject (ID dan alasan saja). Harapan: ai_requests not_null_violation:user_id = 1, wallets wallet_user_tanpa_baris_users = 1
select source_table, reason, count(*) from public.migration_rejects group by 1, 2 order by 1, 2;

-- A.8 admin: tepat satu, ID lama = 6a8cd8c4002ecd2aac61
select m.legacy_user_id, u.role, u.status
  from auth.users a
  join public.legacy_user_map m on m.user_id = a.id
  left join public.users u on u.id = a.id
 where a.raw_app_meta_data ->> 'role' = 'admin';
select count(*) as admin_di_public_users from public.users where role = 'admin';

-- A.9 rekonsiliasi keuangan (harus kosong)
select * from public.finance_reconciliation where diff <> 0;
```

## Lampiran B. Catatan keamanan dan sisa kata "Appwrite" yang disengaja

- Tidak ada secret, kunci, connection string, atau data pribadi di dokumen ini; hanya nama variabel dan ID publik. Nilai hanya di password manager PEM dan env mesin operator.
- Dump/export berisi PII dan hash password: di luar repo, tidak di-commit, dihapus sesuai §11.
- Service role Supabase prod hanya di mesin operator selama muat dan di env Netlify/secret GitHub; rotasi atas keputusan PEM setelah T+30.
- Kata "Appwrite" di dokumen ini sengaja hanya muncul sebagai: konteks fakta (akun hilang, backup sumber), kolom "tidak berlaku" di tabel §4, risiko terterima, env lama yang diganti (langkah 11), dan keterangan bahwa tidak ada langkah Appwrite yang tersisa. Tidak ada perintah yang menjalankan atau menyentuh Appwrite.
