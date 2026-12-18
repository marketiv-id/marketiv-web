# Fase 10 — Cutover produksi

**Bobot:** L. Dijalankan **satu kali**, dalam jendela maintenance.

> Dokumen ini final dari sesi Fase 9 (2026-12-17). Angka waktu (durasi tiap skrip, total gladi, jendela maintenance) sengaja `TBD-GLADI` dan diisi dari [progress/fase-09.md](./progress/fase-09.md) setelah dua gladi lulus. Versi centang ringkas: [runbook/cutover-checklist.md](./runbook/cutover-checklist.md) (mengacu ke nomor langkah di sini).

## 0. Cara memakai

| Istilah | Arti |
|---|---|
| **PEMILIK** | Aksi yang hanya bisa dilakukan pemilik: dashboard Supabase / Netlify / Midtrans / Google Cloud / Appwrite, DNS (Appwrite Console dan registrar Hostinger), secret GitHub, dan semua keputusan bisnis (plan, jadwal, GO/NO-GO, rollback). Sesi AI atau engineer tidak boleh mengerjakannya atas nama pemilik. |
| **ENGINEER** | Menjalankan perintah di mesin operator (env rahasia dimuat dari file di luar repo) dan menulis ke `progress/fase-10.md`. Boleh pemilik sendiri, atau sesi Fase 10 sebagai pendamping. Tidak ada aksi produksi tanpa "ya" eksplisit pemilik per langkah. |
| **OTOMATIS** | Berjalan sendiri tanpa tindakan manusia: `pg_cron`, build Netlify, workflow backup GitHub Actions. |
| **T** | Hari cutover. **T0** = jam mulai jendela maintenance. **T_buka** = jam akses dibuka (maintenance dilepas). T-7 = tujuh hari sebelum T. |
| **TBD-GLADI** | Angka yang diisi orkestrator/engineer dari `progress/fase-09.md` setelah gladi. Jangan ditebak. |
| **TBD-JADWAL** | Tanggal dan jam T0, diputuskan PEMILIK (usulan: malam hari WIB, trafik terendah). |

Kontrak skrip (`scripts/migration/`): flag bersama `--target local|staging`, `--run-dir` / `--run-id`, `--dry-run`, `--confirm-ref <ref>`, `--only`, `--batch-size`, `--resume`, `--limit`, `--require-empty`. Exit code: 0 ok, 1 reject/selisih (reconcile 1 = **NO-GO**), 2 salah pakai, 3 guard menolak, 4 jaringan/auth (aman diulang), 5 prasyarat, 130 interupsi.

> **Status skrip.** `export-appwrite.ts` dan `export-storage.ts` sudah ada di repo. `import-users.ts`, `transform-load.ts`, `copy-storage.ts`, `reconcile.ts`, `reset-target.ts`, serta tooling backup (`scripts/migration/backup/` + workflow GitHub Actions + `runbook/backup-restore.md`) **disediakan Fase 9**. Perintah di bawah dirancang dari kontrak; cocokkan dengan README skrip final sebelum T-1.
>
> **`--target prod` BELUM diimplementasikan** (`scripts/migration/lib/cli.ts` menolaknya dengan exit 2; guard di `lib/guard.ts` hanya mengenal ref staging terpin). Mengaktifkannya adalah **tugas Fase 10, dengan review khusus**: guard prod membaca ref terpin dari env `SUPABASE_PROD_REF` dan butuh **dua konfirmasi independen** (`--confirm-ref` **dan** satu mekanisme kedua, usulan: prompt interaktif mengetik ulang ref). Semua perintah `--target prod` di dokumen ini baru berlaku setelah itu. PEMILIK yang membuka guard dan mereview perubahannya; jangan dikerjakan sambil jalan di malam cutover.

## 1. Fakta dan koreksi terhadap versi lama dokumen ini

Hal yang berbeda dari rencana awal, diverifikasi terhadap repo pada 2026-12-17.

| # | Versi lama / anggapan | Kenyataan | Akibat di runbook |
|---|---|---|---|
| 1 | Env Netlify prod berisi `CRON_SECRET` | **Tidak dipakai.** Semua job terjadwal berjalan murni di `pg_cron` (SQL `private.*`); tidak ada route `/api/cron/*` (lihat `env-inventory.md`). | `CRON_SECRET` dihapus dari prasyarat. Cron manual = SQL (tabel di bawah). |
| 2 | Maintenance lewat env `MAINTENANCE_MODE=1` di deployment Appwrite lama | `grep -rn MAINTENANCE_MODE` (tanpa `node_modules`, `.next`, `.git`) hanya menemukan dokumen ini. **Kode belum ada**, dan app lama (Appwrite Sites) tidak bisa diubah tanpa membangun ulang codebase lama. | Maintenance disajikan oleh deploy Netlify baru. Implementasi = tugas Fase 10 (§5). Karena itu DNS pindah di **awal** jendela (§6). |
| 3 | `/api/health` sebagai pengecualian maintenance | Hanya `/api/health/after` (probe `after()`) yang ada. | Route `/api/health` dibuat di Fase 10 (§5). |
| 4 | Project Appwrite prod | **`6a8c45ef0023ae195594`** (dikunci di `lib/guard.ts`). Project `6a7c4a5d00027d86524c` **diabaikan** (tidak pernah dipakai). Default `00_BACKEND/appwrite.config.json` dan `00_BACKEND/appwrite/ops/client.mjs` menunjuk **staging** `69f9d45b00315cb0ec2f`. | Selalu set `APPWRITE_PROJECT_ID` eksplisit, termasuk saat menjalankan `audit-legacy-money-state.mjs`. |
| 5 | Audit baseline Fase 0 masih berlaku | Baseline [audit/2026-10-25-appwrite-prod.md](./audit/2026-10-25-appwrite-prod.md) berumur **> 50 hari** (95 baris, 13 file, 15 user Auth). Org Appwrite turun ke plan Free 2026-11-08. | **Wajib audit ulang** (`export-appwrite --dry-run`, langkah 12) sebelum gladi nyata dan lagi di T-1. |
| 6 | Appwrite "read-only 30 hari" sebagai fallback | Org Appwrite Free: bucket dan Function mungkin sudah hilang (catatan pemilik: tersisa 1 bucket, 2 Function). Project Free yang tidak aktif bisa di-pause. Rollback B tidak boleh bergantung pada Appwrite yang sehat. | Arsip dini (gladi 1) + arsip akhir (langkah 53). Batas rollback B 24 jam (§10). |
| 7 | Prasyarat "Midtrans sandbox lulus E2E (Fase 8)" dianggap beres | Log Fase 8: E2E sandbox **belum** dijalankan (kunci sandbox, Notification URL, dan SSO branch deploy). `NEXT_PUBLIC_MIDTRANS_ENV` produksi saat ini `sandbox`. | Jadi prasyarat keras (langkah 9). |
| 8 | Spike 1: "rencana B tidak diperlukan" | Hanya varian hash `m=7168,t=5,p=1` (2 user) yang pernah diuji login di Supabase. Varian `m=65536,t=4,p=3` (11 user) **belum**. | Uji sintetis di gladi (langkah 14) + smoke S5 + Plan B (§9). |
| 9 | `09-migrasi-data.md` menulis laporan di `out/` | Kontrak baru: `$MIGRATION_DATA_ROOT/<run-id>/{export,storage,state,logs,reports,rejects}`. | Dokumen ini memakai layout run-dir. |
| 10 | Merge `migrasi-supabase` ke `production` "belum di-deploy" (prompt Fase 10) | Production branch = `production`, auto-publish **tidak** dimatikan (runbook Fase 1): merge = publish. | Aktifkan **Stop auto publishing** dulu (langkah 18). |
| 11 | Sentry memantau 2 jam pasca-buka | `sentry.client.config.ts` hanya di-import halaman contoh; Sentry browser tidak aktif (log Fase 1). | Pemantauan memakai log Netlify Functions + Supabase logs + `finance_reconciliation` (langkah 46-48). |

**Job `pg_cron` (cron manual = SQL, dijalankan di SQL Editor Supabase prod; nama diverifikasi dari migration 0022, 0023, 0026, 0034):**

| Job (`cron.job.jobname`) | Jadwal | Fungsi | Cron manual |
|---|---|---|---|
| `expire-stale-claims` | `0 */6 * * *` | `private.expire_stale_claims()` (integer) | `select private.expire_stale_claims();` |
| `auto-approve-orders` | `0 * * * *` | `private.auto_approve_orders()` (jsonb; **memindahkan uang** untuk order jatuh tempo) | `select private.auto_approve_orders();` |
| `reconcile-release-escrow` | `*/15 * * * *` | `private.reconcile_release_escrow()` (jsonb) | `select private.reconcile_release_escrow();` |
| `fee-rate-flip` | `0 0 * * *` | `private.fee_rate_flip_check()` (jsonb; hanya notifikasi admin) | `select private.fee_rate_flip_check();` |
| `expire-unattached-payments` | `*/10 * * * *` | `private.expire_unattached_payments()` (jsonb; payment Midtrans pending tanpa snap_token/redirect_url > 15 menit → `expired`; tidak menyentuh saldo/escrow; M-006) | `select private.expire_unattached_payments();` |

Total harus **5 job aktif** setelah semua migration diterapkan (migration 0034 menambah `expire-unattached-payments`; 0027-0033 tidak menambah job).

## 2. Prasyarat (go/no-go H-1, langkah 23)

Semua wajib terpenuhi. Bukti dicatat di `progress/fase-10.md`.

### 2.1 Plan Supabase prod: Free vs Pro

Keputusan pemilik 2026-10-31: **semua layanan plan gratis**. Upgrade ke Pro adalah keputusan PEMILIK (berbayar) dan tidak diambil oleh dokumen ini. Dampak pilihan:

| Aspek | Free (default) | Pro | Akibat untuk cutover |
|---|---|---|---|
| Backup otomatis | **Tidak ada** | Ada (retensi terbatas; PITR add-on) | Free: backup harian terenkripsi GitHub Actions **wajib aktif dan uji restore lulus** sebelum T0 (langkah 10). Titik pulih pasca-load dibuat manual (langkah 39). |
| Jeda otomatis (pause) | Project tidak aktif ±1 minggu di-pause | Tidak | Prod harus aktif harian. Setelah T, cek status project tiap hari (langkah 47). Pause = outage; restore dari dashboard (PEMILIK). |
| Batas ukuran file | 50 MB global (500 MB `deliverables` tidak bisa) | Dapat dinaikkan | Tidak menghalangi migrasi (file terbesar 0,91 MB pada baseline). |
| Leaked password protection | Tidak tersedia (WARN advisor diterima, Fase 3) | Tersedia | Diterima sebagai risiko yang diketahui. |
| Email Auth | SMTP bawaan hanya untuk anggota tim, 2 email/jam | Sama | **SMTP custom wajib** (langkah 6). |
| Rate limit Auth per IP | Ada; semua request dari server Netlify (Ohio) terlihat satu IP | Dapat disetel | Naikkan batas (langkah 5). |
| SLA | Tidak ada | Ada | Diterima (README). |
| Izin komersial plan Free | **Belum diverifikasi** dari ketentuan resmi (isu terbuka Fase 0) | Ya | PEMILIK memastikan sebelum T (langkah 1). Bila tidak mengizinkan, cutover ditunda atau plan diubah (keputusan PEMILIK). |
| Kuota lain (ukuran DB, storage, egress, MAU) | Mengikuti halaman harga Supabase saat ini | Lebih besar | PEMILIK mencocokkan dengan data nyata (baseline 95 baris, 13 file, 15 user) di langkah 1. Tidak ada angka kuota yang dianggap benar di dokumen ini. |

Kuota project aktif Free = 2 (staging + prod). Jangan membuat project ketiga.

### 2.2 Daftar prasyarat

| # | Prasyarat | Langkah |
|---|---|---|
| P1 | Project Supabase prod ada (`ap-southeast-1`), ref dicatat sebagai `SUPABASE_PROD_REF`, plan diputuskan, izin komersial terverifikasi | 1, 2 |
| P2 | Semua migration (0001...0034) diterapkan; 5 job cron; 8 bucket; publikasi Realtime berisi `messages` dan `notifications`; advisor security + performance bersih (kecuali WARN leaked password yang diterima) | 3, 4 |
| P3 | Auth prod: **confirm email OFF**, panjang password minimum 8, OTP 6 digit / 900 detik, Site URL + Redirect URL final, **SMTP prod** (SPF/DKIM/DMARC) + 4 template, rate limit dinaikkan, Google OAuth prod aktif | 5, 6, 7 |
| P4 | `private.finance_settings` prod sesuai (fee_rate, fee_flip_threshold) dan `FEE_RATE` Netlify = nilai yang sama; variabel global Appwrite lama disalin bila berbeda dari default | 8 |
| P5 | Midtrans: keputusan production vs sandbox; bila production, akun **disertifikasi/aktif**, kunci production siap; E2E sandbox (bayar order, top-up campaign, expire, cancel) lulus di staging; Notification URL lama dicatat | 9 |
| P6 | Backup harian terenkripsi aktif, satu run sukses, **uji restore ke staging lulus** ([runbook/backup-restore.md](./runbook/backup-restore.md), disediakan Fase 9) | 10 |
| P7 | Netlify: sisa kredit cukup (>= 120 sebelum T-2; rincian §6), env Production kedua site lengkap sesuai [env-inventory.md](./env-inventory.md) (checklist cutover), kredensial AI terisi, domain `marketiv.id` + `admin.marketiv.id` terpasang di site | 11 |
| P8 | Audit ulang Appwrite prod selesai; selisih terhadap baseline 2026-10-25 dijelaskan dan diputuskan PEMILIK tertulis | 12 |
| P9 | Kondisi Appwrite dicatat untuk rollback (Web Platform, Function, metode Auth, variabel global), record DNS lama + TTL, Notification URL Midtrans lama | 13 |
| P10 | Dua gladi (staging, `kind` `rehearsal1` dan `rehearsal2`) dengan reconcile **nol selisih**, QA penuh di preview staging lulus, uji login hash varian 1 (sintetis) tercatat | 14 |
| P11 | Jendela maintenance ditetapkan dari rumus §4 | 15 |
| P12 | Kode Fase 10 siap: maintenance mode, `/api/health`, guard `--target prod` (review khusus) | 16, 17 |
| P13 | Pengumuman maintenance terkirim >= T-3 | 19 |
| P14 | Prod Supabase **kosong** (nol user Auth, nol baris tabel app) dan nol baris uji tersisa; tidak ada payment `pending`, tidak ada escrow `releasing`, tidak ada withdrawal `processing` di Appwrite (selesaikan dulu bila ada) | 25 |
| P15 | Mesin operator siap: disk cukup (dump + file storage), Node >= 22.18, `npm ci` di `scripts/migration`, kunci `age` publik tersedia, env rahasia dimuat tanpa echo | 22 |

## 3. Jadwal ringkas

| Fase | Waktu | Langkah |
|---|---|---|
| A. Persiapan | T-7 s.d. T-2 | 1-19 |
| B. Go/no-go | T-2 s.d. T-1 | 20-24 |
| C. Jendela maintenance | T0 s.d. T_buka | 25-46 |
| D. Pasca-cutover | T+1 s.d. T+30 | 47-55 |

## 4. Status gladi (diisi dari progress/fase-09.md)

Sel skrip diisi dari gladi STAGING nyata 2026-12-18 (sumber: backup prod 2026-10-31 via `import-backup`; gladi 1 = DB staging dikosongkan lalu alur penuh; gladi 2 = kosongkan ulang dan alur penuh; kedua-duanya reconcile GO). Subtotal skrip (tanpa export Appwrite, freeze, DNS, smoke, waktu manusia): gladi 1 ≈ 53,5 dtk, gladi 2 ≈ 51,7 dtk; `reset-target` ≈ 30–36 dtk (hanya gladi). Sel `TBD-GLADI` yang tersisa = langkah yang butuh Appwrite prod/DNS/manusia dan HARUS diukur pada gladi berikutnya. Data backup kecil (14 user, 13 file); data prod hidup bisa lebih besar, jadi ukur ulang dengan export baru. Kolom "Cutover aktual" diisi ENGINEER pada T0 di `progress/fase-10.md`.

| Langkah | Aktivitas | Gladi 1 (menit) | Gladi 2 (menit) | Cutover aktual (menit) |
|---|---|---|---|---|
| 26-27 | Freeze Appwrite + verifikasi | TBD-GLADI | TBD-GLADI | |
| 28-29 | DNS + sertifikat + verifikasi maintenance | TBD-GLADI | TBD-GLADI | |
| 30 | Matikan cron | TBD-GLADI | TBD-GLADI | |
| 31 | `export-appwrite` | TBD-GLADI (gladi memakai `import-backup`, 0,3 dtk; BUKAN export Appwrite asli) | TBD-GLADI (idem, 0,3 dtk) | |
| 32 | `export-storage` | TBD-GLADI | TBD-GLADI | |
| 33 | `import-users` | 4,3 dtk | 4,7 dtk | |
| 34 | `transform-load` | 18,7 dtk | 17,4 dtk | |
| 35 | `copy-storage --phase upload` | (digabung dengan 36) | (digabung dengan 36) | |
| 36 | `copy-storage --phase rewrite` | 16,2 dtk (upload+rewrite, `--phase all`) | 16,6 dtk | |
| 37 | `reconcile` + keputusan | 14,3 dtk (skrip; keputusan = waktu manusia TBD) | 13,0 dtk | |
| 38-41 | Verifikasi pasca-load, backup, cron, Midtrans | TBD-GLADI | TBD-GLADI | |
| 42-43 | Smoke test + keputusan | TBD-GLADI | TBD-GLADI | |
| 44-45 | Lepas maintenance + DNS admin | TBD-GLADI | TBD-GLADI | |
| **G_k** | **Total jam-dinding gladi ke-k** (dari langkah 26 sampai keputusan GO langkah 43, termasuk waktu manusia) | TBD-GLADI | TBD-GLADI | |
| Rollback A | Waktu balik (DNS + unfreeze + verifikasi), dari uji atau perhitungan TTL | TBD-GLADI | | |
| Tanggal / run-id | | 2026-12-18 `20261218T005251Z-rehearsal1-staging` | 2026-12-18 `20261218T005804Z-rehearsal2-staging` | |

**Rumus jendela maintenance:**

```
G_max       = max(G_1, G_2, ..., G_n)           # semua gladi lulus nol selisih, termasuk gladi ulangan
J_gladi     = ceil_15menit( 1,5 x G_max )       # aturan Fase 9: durasi gladi terpanjang x 1,5
J_umumkan   = J_gladi + P_dns_cert + P_lepas    # yang diumumkan ke user
```

- `P_dns_cert` = propagasi DNS (TTL 300 detik) + penerbitan sertifikat Netlify; `P_lepas` = waktu "Publish deploy" non-maintenance. Keduanya tidak terukur di gladi staging, jadi ditambahkan terpisah: **P_dns_cert = TBD-GLADI**, **P_lepas = TBD-GLADI**.
- Isi: `G_max = TBD-GLADI`, `J_gladi = TBD-GLADI`, `J_umumkan = TBD-GLADI`.
- **Batas batal (abort deadline):** bila pada `T0 + J_gladi` keputusan GO langkah 43 belum diambil, status otomatis **NO-GO** dan rollback A dijalankan. Pemeriksaan antara: reconcile (langkah 37) harus selesai sebelum `T0 + 0,6 x J_gladi`; bila belum, PEMILIK memutuskan lanjut atau batal.

## 5. Tugas kode Fase 10 (belum ada di repo)

### 5.1 Maintenance mode (satu mekanisme)

**Usulan tunggal:** env `MAINTENANCE_MODE=1` dibaca `proxy.ts` app user (Next 16), yang menjawab **503 halaman HTML statis** (inline, tanpa file lain) untuk semua request kecuali pengecualian di bawah.

- `src/proxy.ts`: periksa `process.env.MAINTENANCE_MODE === "1"` **sebelum** logika sesi. Respons: `new NextResponse(html, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "retry-after": "1800", "cache-control": "no-store" } })`.
- `config.matcher` dilebarkan ke semua jalur kecuali aset statis (pola yang sama dengan `admin/src/proxy.ts`: `_next/static`, `_next/image`, ikon, gambar).
- **Pengecualian:** `/api/health` (route baru: `{ ok: true, maintenance: boolean }`, tanpa akses data), dan jalur bypass operator di bawah. `/api/webhooks/midtrans` **tidak** dikecualikan: selama jendela tidak boleh ada pembayaran, dan 503 membuat Midtrans mencoba lagi.
- **Bypass operator** (agar smoke test jalan di domain nyata saat publik masih 503): route `POST /api/maintenance/bypass` mencocokkan body dengan env `MAINTENANCE_BYPASS_TOKEN` (secret Netlify, perbandingan constant-time) lalu menyetel cookie `HttpOnly; Secure; SameSite=Lax; Max-Age` pendek. Proxy meloloskan request ber-cookie valid. Token tidak pernah di URL.
- **Admin tidak diberi maintenance mode:** pemakainya hanya pemilik dan DNS admin dipindah setelah buka (langkah 45).
- Test vitest: tanpa env = lolos; env=1 = 503; `/api/health` lolos; cookie bypass lolos; token salah ditolak.
- Alasan memilih ini dibanding "redirect-all di `netlify.toml`": bisa diuji unit, bypass operator mudah, dan tidak perlu commit sementara ke `production`.
- **Risiko biaya:** matcher lebar membuat halaman statis ikut memicu function Netlify (kredit). Fase 10 mengukur di branch deploy `migrasi-supabase` (gratis) dan mencatat hasilnya; bila tidak layak, ganti ke aturan redirect-all sementara sebagai satu-satunya cadangan.
- **Pemakaian:** env hanya dibaca saat deploy (Netlify butuh deploy ulang untuk env baru). Karena itu dibuat dua deploy yang sudah jadi sebelum T (langkah 18): **D1** (`MAINTENANCE_MODE=1`) dan **D2** (tanpa env itu). Menyalakan maintenance = publish D1; melepas = publish D2 (tanpa build di jalur kritis).
- Cadangan bila "Publish deploy" tidak berperilaku seperti dugaan: hapus env, trigger deploy dengan `NETLIFY_FORCE_BUILD=true` (runbook Netlify §2 butir 5); waktunya masuk `P_lepas`.

### 5.2 Tugas lain

| Tugas | Catatan |
|---|---|
| Route `GET /api/health` (app user; boleh juga admin) | Tanpa PII dan tanpa query DB. |
| Guard `--target prod` di `lib/cli.ts` + `lib/guard.ts` | Ref terpin `SUPABASE_PROD_REF`; `SUPABASE_URL` harus berref sama; dua konfirmasi independen; **review khusus** oleh PEMILIK sebelum dipakai. `SUPABASE_STAGING_*` tidak boleh lolos sebagai prod dan sebaliknya. |
| (Opsional) `reset-target --target prod` | Hanya bila PEMILIK menginginkan; default **tidak** (muat ulang idempoten sudah cukup, §9 rollback A). |
| Env Production kedua site | Checklist di `env-inventory.md`. Termasuk `MAINTENANCE_MODE=1` dan `MAINTENANCE_BYPASS_TOKEN` (hanya untuk build D1). |
| Rencana pemindahan DNS jangka panjang | Langkah 51; keputusan PEMILIK (Netlify DNS atau DNS Hostinger). |

## 6. Runbook

Urutan: persiapan, go/no-go, jendela, pasca. Perintah dijalankan dari `scripts/migration` kecuali dinyatakan lain. Kolom **Durasi**: di dalam jendela `= durasi gladi (§4, baris sesuai nomor langkah); tabel diisi dari progress/fase-09.md`; di luar jendela dicatat "di luar jendela".

**Persiapan shell operator** (sekali per sesi; hanya NAMA variabel, nilai dimuat dari file rahasia operator di luar repo, jangan di-`echo` dan jangan di-commit):

```bash
cd scripts/migration && npm ci
# Appwrite (SUMBER, read-only; project PROD dikunci guard)
#   APPWRITE_ENDPOINT   APPWRITE_PROJECT_ID (=6a8c45ef0023ae195594)   APPWRITE_DATABASE_ID   APPWRITE_API_KEY
# Supabase (TUJUAN; saat cutover = project PROD)
#   SUPABASE_URL   SUPABASE_SERVICE_ROLE_KEY   SUPABASE_PROD_REF
# Lainnya
#   MIGRATION_DATA_ROOT (di luar repo)   APP_ORIGIN (=https://marketiv.id, untuk rewrite URL file privat)
#   AGE_RECIPIENT atau BACKUP_PASSWORD (sesuai runbook/backup-restore.md)
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-cutover-prod"
RUN_DIR="$MIGRATION_DATA_ROOT/$RUN_ID"
```

### Fase A. Persiapan (T-7 s.d. T-2)

| No | Langkah | Perintah / aksi persis | Pemilik | Durasi | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|---|
| 1 | Putuskan plan Supabase prod dan pastikan izin komersial | Baca ketentuan resmi plan Free untuk pemakaian komersial dan tabel §2.1; putuskan Free (default) atau Pro. Catat keputusan + tanggal di `progress/fase-10.md`. | PEMILIK | di luar jendela | Keputusan tertulis. Bila izin komersial Free tidak jelas: tunda cutover. | n/a |
| 2 | Buat project Supabase prod | Dashboard Supabase: project `marketiv-prod`, region `ap-southeast-1` (Singapore). Simpan ref (jadi `SUPABASE_PROD_REF`), DB password, `service_role` key ke password manager. Jangan buat project ke-3. | PEMILIK | di luar jendela | Project `ACTIVE_HEALTHY`; kuota 2 project aktif tidak terlampaui. | Pause/hapus project bila batal (belum ada data). |
| 3 | Terapkan semua migration ke prod | Dari root repo: `supabase link --project-ref "$SUPABASE_PROD_REF"` lalu `supabase db push`. DB password dari PEMILIK. Bila CLI menolak, tempel SQL migration berurutan di SQL Editor. | ENGINEER | di luar jendela | `supabase migration list` menunjukkan 0001-0007, 0010-0032 terapan. | Migration tidak di-rollback; project masih kosong, boleh dihapus dan dibuat ulang. |
| 4 | Verifikasi skema prod | SQL Editor prod, jalankan Lampiran A.1-A.4 (cron 5 job, 8 bucket, publikasi Realtime, tabel kosong). Dashboard Advisors: security + performance. | ENGINEER | di luar jendela | 4 job `active`; 8 bucket sesuai migration 0012; Realtime berisi `messages`, `notifications`; advisor tanpa temuan baru selain WARN leaked password (diterima). | Perbaiki lewat migration baru (PR), terapkan lagi. |
| 5 | Auth prod: pengaturan dasar | Dashboard Supabase prod > Authentication: **Confirm email OFF**; secure email change ON; panjang password minimum 8; Email OTP expiration 900; Email OTP length 6; Site URL `https://marketiv.id`; Redirect URLs `https://marketiv.id/**`, `https://www.marketiv.id/**`, `https://admin.marketiv.id/**`; Rate Limits: naikkan "Sign-ups and sign-ins" dan "Token verifications" (mis. 100 per 5 menit). Mengulang Fase 4 aksi A. | PEMILIK | di luar jendela | Screenshot/centang tiap butir di `progress/fase-10.md`. | Ubah balik di dashboard. |
| 6 | SMTP prod + DNS email + template | Pilih penyedia SMTP dengan kuota gratis; domain pengirim `marketiv.id`. Tambah SPF, DKIM, DMARC **di DNS Appwrite Console (Domains > marketiv.id)** tanpa menyentuh record lain. Supabase > Authentication > Emails > SMTP Settings. Tempel 4 template dari `supabase/templates/` (`confirmation.html`, `magic_link.html`, `recovery.html`, `email_change.html`) dengan subject sesuai Fase 4. Password SMTP hanya di password manager. | PEMILIK | di luar jendela | Kirim OTP ke inbox nyata (akun uji; hapus user uji sebelum T0, langkah 7 dan 25): tiba di inbox utama; header menunjukkan SPF dan DKIM pass. | Kembalikan SMTP ke pengaturan sebelumnya; record DNS email boleh tetap. |
| 7 | Google OAuth prod | Google Cloud Console: OAuth client dengan redirect URI `https://<SUPABASE_PROD_REF>.supabase.co/auth/v1/callback`; consent screen status **In production** (bukan Testing); domain terotorisasi `marketiv.id`. Supabase > Authentication > Providers > Google: isi Client ID/Secret. Netlify env `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH=true` (diisi di langkah 11, berlaku di build D1/D2). | PEMILIK | di luar jendela | Login Google akun pemilik berhasil di domain preview. **Hapus user uji** dari Authentication > Users sebelum T0 (prod wajib kosong, langkah 25). | Matikan provider; env kembali `false`. |
| 8 | Fee dan variabel global lama | (a) PEMILIK: Appwrite Console project prod > Settings > Global variables: catat nilai `FEE_RATE`, `CURRENT_TOS_VERSION`, `VIEW_VALIDATION_DELAY_HOURS`, `MINIMUM_WITHDRAW`, `WITHDRAWAL_ADVANCED_GUARDS_ENABLED`, `KYC_THRESHOLD`, `WITHDRAW_PER_DAY_LIMIT`, `WITHDRAW_COOLING_DAYS` (API key audit tidak punya scope `project.read`, jadi tidak bisa dibaca skrip). (b) ENGINEER: `select key, value from private.finance_settings;` di prod (default `fee_rate` 0.02, `fee_flip_threshold` 1000). Bila `FEE_RATE` lama berbeda: `update private.finance_settings set value = '<angka>'::jsonb where key = 'fee_rate';` **dan** env Netlify `FEE_RATE` sama (dua sumber, isu env-inventory #2). Nilai lain yang berbeda dari default masuk env Netlify Production (checklist env-inventory). | PEMILIK + ENGINEER | di luar jendela | `fee_rate` DB = `FEE_RATE` env = nilai lama Appwrite; ToS version dan delay admin/user sama. | Kembalikan `finance_settings` ke 0.02 / 1000. |
| 9 | Midtrans: keputusan, sertifikasi, kunci, E2E | PEMILIK memutuskan: **production** (akun Midtrans aktif/disertifikasi, kunci production siap) atau **tetap sandbox** (pembayaran riil ditunda; smoke S14 memakai sandbox). Catat **Payment Notification URL lama** (rollback). Selesaikan E2E sandbox di staging (Fase 8 isu terbuka): kunci sandbox di env Deploy Preview + Branch deploy, Notification URL ke branch deploy, SSO Netlify dibuka untuk path webhook; uji bayar order, top-up campaign, expire, cancel. | PEMILIK | di luar jendela | Keputusan tertulis; E2E sandbox lulus (bukti di `progress/fase-10.md`). Production: `MIDTRANS_IS_PRODUCTION=true`, `NEXT_PUBLIC_MIDTRANS_ENV=production`, kunci production hanya di context Production. Sandbox: `false`/`sandbox`. | Kembali ke sandbox (env) dan Notification URL lama. |
| 10 | Backup harian aktif + uji restore | Ikuti [runbook/backup-restore.md](./runbook/backup-restore.md) (disediakan Fase 9): PEMILIK mengisi secret repo GitHub (koneksi DB prod dan kunci enkripsi sesuai runbook; nilai hanya di password manager); ENGINEER memicu workflow backup manual (`gh workflow run` sesuai nama di runbook) dan restore hasilnya ke staging. | PEMILIK | di luar jendela | Satu artifact terenkripsi tiap hari (OTOMATIS); restore ke staging berhasil; jumlah baris sama dengan sumber. Retensi artifact <= 30 hari. | Matikan workflow bila bermasalah (cutover **tidak boleh jalan tanpa backup**). |
| 11 | Netlify: kredit, env Production, domain | Team > Usage: sisa kredit >= 120 (rincian: 45 kredit deploy D1+D2 user dan D1 admin, + cadangan ulang 30, + bandwidth). Isi env **Production** kedua site persis checklist cutover di [env-inventory.md](./env-inventory.md) (Supabase prod URL/anon/service role, Midtrans sesuai langkah 9, AI minimal satu penyedia, `NEXT_PUBLIC_APP_ENV=production`, `NEXT_PUBLIC_USE_MOCK_DATA=false`, `NEXT_PUBLIC_ADMIN_APP_URL`, `NEXT_PUBLIC_USER_APP_URL`, `FEE_RATE` sesuai langkah 8). Pastikan `marketiv.id` dan `admin.marketiv.id` sudah ditambahkan sebagai domain site (runbook Netlify B.2). | PEMILIK | di luar jendela | Nama env lengkap (hanya nama yang dicek); Usage sesuai. Jangan lewati akhir bulan bila kredit mepet. | Env bisa diubah; build ulang memakan kredit. |
| 12 | Audit ulang Appwrite prod (read-only) | `node export-appwrite.ts --appwrite prod --target local --kind test --dry-run`<br>`node export-storage.ts --appwrite prod --target local --kind test --dry-run`<br>(`--dry-run` hanya menghitung total; tidak menulis data.) Bandingkan dengan baseline 2026-10-25: 32 tabel, 95 baris, 8 bucket, 13 file, 15 user Auth (11 hash `m=65536,t=4,p=3`, 2 hash `m=7168,t=5,p=1`, 2 tanpa password), tabel uang 0. Jalankan juga `node ../../00_BACKEND/appwrite/ops/audit-legacy-money-state.mjs` dengan `APPWRITE_PROJECT_ID` **prod eksplisit** (default skrip = staging). | ENGINEER | di luar jendela | Tabel selisih yang dijelaskan satu per satu. Bila bucket/file hilang (plan Free), catat apa yang hilang. Bila tabel uang > 0 atau struktur kolom berubah: tambah gladi ulang dan keputusan PEMILIK sebelum lanjut. | n/a (read-only) |
| 13 | Catat kondisi lama untuk rollback | PEMILIK menyimpan (password manager / catatan privat, bukan repo): (a) Appwrite Console project prod > Overview > Platforms: daftar hostname Web; (b) Functions yang masih aktif; (c) metode Auth yang aktif; (d) daftar **seluruh record DNS** `marketiv.id` dan TTL-nya (apex, `www`, `admin`, `api`, `api-admin`, `api-staging`, `api-admin-staging`, MX, SPF, DKIM, DMARC, record staging); (e) Payment Notification URL Midtrans lama; (f) screenshot status plan Appwrite. | PEMILIK | di luar jendela | Catatan lengkap dan dapat dibaca saat darurat. | n/a |
| 14 | Gerbang gladi | ENGINEER memeriksa `progress/fase-09.md`: gladi 1 dan 2 reconcile nol selisih; QA penuh di preview staging lulus. **Uji sintetis login hash varian 1**: di staging buat user dengan hash Argon2id `m=65536,t=4,p=3` untuk password uji yang diketahui (hash dibangkitkan sendiri, bukan hash user nyata), impor lewat jalur yang sama dengan `import-users`, lalu `signInWithPassword`. Ulangi untuk varian 2 sebagai kontrol. Tulis hasil di `progress/fase-10.md`. | ENGINEER | di luar jendela | Kedua varian login berhasil, atau varian 1 gagal dan Plan B (§9.3) dinyatakan berlaku. Dua gladi tanpa selisih. | Gladi diulang sampai lulus. |
| 15 | Tetapkan jendela maintenance | Isi §4 dari `progress/fase-09.md`: `G_max`, `J_gladi`, `P_dns_cert`, `P_lepas`, `J_umumkan`. Tetapkan T0 (TBD-JADWAL) sehingga `T0 + J_umumkan` jatuh di luar jam sibuk. | PEMILIK + ENGINEER | di luar jendela | Angka tercatat di §4 dan di pengumuman. | n/a |
| 16 | Kode: maintenance mode + `/api/health` | Implementasi §5.1 di PR ke `migrasi-supabase`; `npm run lint`, `npm run typecheck`, `npm test` di root dan `admin/`; ukur biaya matcher di branch deploy `migrasi-supabase`. | ENGINEER | di luar jendela | Test lulus; di branch deploy: `MAINTENANCE_MODE=1` memberi 503 (kecuali `/api/health` dan bypass). | Revert PR. |
| 17 | Kode: guard `--target prod` | Implementasi §5.2 di PR terpisah; review khusus PEMILIK. Uji penolakan: ref bukan prod terpin = exit 3; tanpa konfirmasi kedua = exit 3; `--target prod` + `--dry-run` terhadap prod hanya membaca. | ENGINEER | di luar jendela | `npm test` di `scripts/migration` hijau; PEMILIK menyetujui diff. | Revert PR. |
| 18 | Build D1/D2 di production (tanpa publish) | (a) PEMILIK: kedua site Netlify > Deploys > **Stop auto publishing** (deploy produksi di-build tetapi tidak dipublish). (b) Set env Production `MAINTENANCE_MODE=1` + `MAINTENANCE_BYPASS_TOKEN` (secret) di site user. (c) Merge `migrasi-supabase` ke `production` (PR) = build **D1** (user) + build admin. (d) Setelah D1 selesai: **hapus** `MAINTENANCE_MODE` dari env, lalu Trigger deploy (`NETLIFY_FORCE_BUILD=true` bila build dilewati) = **D2** (user). Catat ID deploy D1, D2, admin. Setelah itu **code freeze** `production` sampai T+1. | PEMILIK + ENGINEER | di luar jendela | Tiga deploy berstatus *Ready* tetapi bukan *Published* (publik masih lama). Usage naik sekitar 45 kredit. | Hapus/abaikan deploy; tidak memengaruhi produksi lama. Perubahan kode = ulangi 18 (kredit). |
| 19 | Pengumuman + verifikasi D1 | (a) PEMILIK mengirim pengumuman maintenance (>= T-3): jadwal `TBD-JADWAL`, durasi `J_umumkan`, semua user perlu **login ulang** (sesi baru), pembayaran jangan dilakukan selama jendela, dan (bila Plan B bisa berlaku) kemungkinan perlu "Lupa password". Kirim manual ke 15 akun (saluran di luar sistem). (b) ENGINEER membuka permalink deploy D1 (login tim Netlify): halaman 503 tampil; `/api/health` = ok dan `maintenance: true`; D2: halaman normal. Uji akun dibuat lewat dashboard dan **dihapus** setelah dipakai. | PEMILIK + ENGINEER | di luar jendela | Pengumuman terkirim >= T-3; D1 dan D2 berperilaku sesuai. | n/a |

### Fase B. Go/no-go (T-2 s.d. T-1)

| No | Langkah | Perintah / aksi persis | Pemilik | Durasi | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|---|
| 20 | Turunkan TTL DNS | Appwrite Console > Domains > marketiv.id: TTL record apex, `www`, `admin` = 300 detik, **paling lambat H-1 dan paling tidak sama dengan TTL lama sebelum T0** (TTL lama dari langkah 13; bila > 24 jam, majukan). Jangan sentuh `api`, `api-admin`, `api-staging`, `api-admin-staging`, MX, SPF, DKIM, DMARC. | PEMILIK | di luar jendela | `dig +short <nama> @1.1.1.1` memberi nilai lama dan TTL turun. Bila Appwrite DNS tidak mengizinkan TTL 300: catat TTL terendah dan perpanjang `P_dns_cert`. | Naikkan TTL kembali. |
| 21 | Audit ulang akhir (T-1) | Ulangi langkah 12 (dry-run + `audit-legacy-money-state.mjs`). | ENGINEER | di luar jendela | Total sama dengan audit langkah 12 (atau selisih dijelaskan). Nol payment `pending`, nol escrow `releasing`, nol withdrawal `processing`. | n/a |
| 22 | Kesiapan mesin operator | `node --version` (>= 22.18); `cd scripts/migration && npm ci && npm run typecheck && npm test`; `df -h "$MIGRATION_DATA_ROOT"` (ruang >= 3x ukuran export gladi); `age --version`; env rahasia dimuat tanpa `echo`. Uji `--dry-run` export terhadap prod. | ENGINEER | di luar jendela | Semua hijau; `MIGRATION_DATA_ROOT` di luar repo (guard menolak di dalam repo). | n/a |
| 23 | **GO/NO-GO H-1** | Periksa P1-P15 (§2.2) satu per satu dan nyatakan GO/NO-GO dengan alasan. Wajib hadir: PEMILIK + ENGINEER. | PEMILIK | di luar jendela | Keputusan tertulis di `progress/fase-10.md`. Satu prasyarat gagal = NO-GO, jadwal ulang. | Jadwal ulang. |
| 24 | Cek akhir hari-H | Kredit Netlify, status Supabase prod (bukan paused), API key Appwrite masih valid (dry-run), kontak darurat siap, pemilik mengosongkan jadwal sampai `T0 + J_umumkan + 2 jam`. | PEMILIK + ENGINEER | di luar jendela | Semua siap. | Tunda. |

### Fase C. Jendela maintenance (T0 s.d. T_buka)

| No | Langkah | Perintah / aksi persis | Pemilik | Durasi | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|---|
| 25 | Mulai jendela + pra-kondisi | Catat jam T0. Prod Supabase wajib kosong: Lampiran A.4 (semua hitungan nol, `auth.users` = 0, `migration_rejects` = 0). Appwrite: nol payment `pending`, nol escrow `releasing`, nol withdrawal `processing` (hasil langkah 21 masih berlaku). | ENGINEER | = durasi gladi (§4); tabel diisi dari progress/fase-09.md | Semua nol. Bila prod tidak kosong: **berhenti**, bersihkan lewat PEMILIK (hapus user uji) atau NO-GO. | Batalkan jendela (belum ada perubahan). |
| 26 | **Freeze Appwrite (write dihentikan)** | PEMILIK di Appwrite Console project **prod** `6a8c45ef0023ae195594`: (a) Overview > Platforms: hapus semua platform Web (daftar sudah dicatat di langkah 13; browser lama tidak bisa menulis, sedangkan API key server tetap jalan); (b) Functions: nonaktifkan semua yang tersisa (termasuk cron/event); (c) opsional: matikan metode Auth Email/Password dan OAuth. | PEMILIK | = durasi gladi (§4 baris 26-27); tabel diisi dari progress/fase-09.md | Console: tidak ada eksekusi berjalan dalam 5 menit terakhir. | Rollback A langkah A4 (pulihkan dari catatan langkah 13). |
| 27 | Verifikasi freeze | ENGINEER: `node export-appwrite.ts --appwrite prod --target local --kind test --dry-run` dua kali berselang >= 5 menit. Buka app lama (cache DNS) dan coba aksi tulis: harus gagal. Verifikasi mekanisme freeze ini **belum pernah diuji pada project prod**: catat hasil dan, bila bisa, ujikan lebih dulu di Appwrite staging pada gladi. | ENGINEER | = durasi gladi (§4 baris 26-27) | Total tiap tabel sama di kedua hitungan dan sama dengan langkah 21. Bila bertambah: ada tulis lolos, **NO-GO**, rollback A. | Rollback A. |
| 28 | DNS pindah + akses publik Netlify | (a) PEMILIK: site user dan admin Netlify > **Publish deploy**: user = **D1** (`MAINTENANCE_MODE=1`), admin = deploy admin. (b) Visitor access kedua site > *Netlify team login* = **non-production deploys only** (runbook Netlify C.3). (c) Appwrite Console > Domains > marketiv.id: apex A `75.2.60.5`, `www` CNAME `marketiv-production.netlify.app` (hapus record lama nama yang sama; **jangan** sentuh `api`, `api-admin`, MX, SPF, DKIM, DMARC; bila ada CAA, izinkan `letsencrypt.org`). Record `admin` **belum** diubah (langkah 45). Netlify > Domain management > Verify DNS configuration. | PEMILIK | = durasi gladi (§4 baris 28-29); tabel diisi dari progress/fase-09.md | `dig +short marketiv.id @1.1.1.1` dan `@8.8.8.8` = `75.2.60.5`; `www` = target Netlify. | Rollback A langkah A3. |
| 29 | Verifikasi propagasi, sertifikat, maintenance | ENGINEER: `dig +short marketiv.id @1.1.1.1`, `@8.8.8.8`; `curl -sS -o /dev/null -w "%{http_code}\n" https://marketiv.id/` = **503**; `curl -sS https://marketiv.id/api/health` = ok + `maintenance: true`. PEMILIK: Netlify > HTTPS: sertifikat `marketiv.id`/`www` aktif, aktifkan Force HTTPS. | ENGINEER | = durasi gladi (§4 baris 28-29) | 503 + sertifikat valid + health ok. Pekerjaan data (31-37) **tidak** menunggu sertifikat, tetapi langkah 42+ butuh. Bila sertifikat belum terbit dalam batas `P_dns_cert`: klik Verify DNS / Renew certificate; bila tetap gagal sampai `T0 + 0,6 x J_gladi`, PEMILIK memutuskan batal. | Rollback A langkah A3. |
| 30 | Matikan cron prod | Lampiran A.5 (SQL Editor prod): nonaktifkan 5 job `pg_cron` selama load (mencegah `expire_stale_claims` / `auto_approve_orders` mengubah baris yang baru dimuat dan menggeser hitungan reconcile). | ENGINEER | = durasi gladi (§4 baris 30) | `select jobname, active from cron.job` = 4 baris `active = false`. | Lampiran A.5 (aktifkan kembali). |
| 31 | Export data Appwrite | `node export-appwrite.ts --appwrite prod --target prod --kind cutover --run-id "$RUN_ID"` | ENGINEER | = durasi gladi (§4 baris 31) | Exit 0. `$RUN_DIR/export/manifest.json`: jumlah baris per tabel = total Appwrite = hasil langkah 27; `export/auth/users.jsonl` = 15 akun. Exit 1 = ada tabel selisih: **NO-GO**. Exit 4: ulang dengan `--resume`. | Hapus `$RUN_DIR` (PII). Appwrite tidak berubah. |
| 32 | Export storage | `node export-storage.ts --appwrite prod --target prod --kind cutover --run-dir "$RUN_DIR"` | ENGINEER | = durasi gladi (§4 baris 32) | Exit 0; manifest file per bucket = hasil langkah 12/21; `rejects/export-storage.jsonl` kosong atau dijelaskan. Exit 4: `--resume`. | Hapus `$RUN_DIR`. |
| 33 | Impor user (Auth) | Dahulu: `node import-users.ts --target prod --confirm-ref "$SUPABASE_PROD_REF" --run-dir "$RUN_DIR" --dry-run`<br>Lalu: `node import-users.ts --target prod --confirm-ref "$SUPABASE_PROD_REF" --run-dir "$RUN_DIR" --require-empty`<br>(`--require-empty` hanya pada eksekusi pertama; ulang setelah interupsi dengan `--resume`. `--no-passwords` **tidak** dipakai kecuali Plan B §9.3.) | ENGINEER | = durasi gladi (§4 baris 33) | Exit 0; 15 `auth.users`; `legacy_user_map` terisi; kolom password: Lampiran A.6 = 11 / 2 / 2 (varian 1 / varian 2 / tanpa password). | Hapus user Auth lewat dashboard bila batal; project tetap kosong untuk ulang. |
| 34 | Transform dan load | Dahulu `--dry-run`, lalu: `node transform-load.ts --target prod --confirm-ref "$SUPABASE_PROD_REF" --run-dir "$RUN_DIR"`<br>(`--refresh` dan `--allow-reject` hanya untuk gladi/ulang; **jangan** dipakai di cutover tanpa membaca README skrip dan keputusan PEMILIK.) | ENGINEER | = durasi gladi (§4 baris 34) | Exit 0 dan `migration_rejects` = 0. Transform A1 (6 campaign `active` menjadi `draft`, `remaining_budget` 0, `published_at` null) bila audit langkah 12 masih menunjukkannya. Exit 1 = ada reject: lihat Lampiran A.7; reject tak terjelaskan = **NO-GO**. | Idempoten: ulang tanpa reset. Hapus `$RUN_DIR` bila batal total. |
| 35 | Salin file ke Supabase Storage (upload) | `node copy-storage.ts --target prod --confirm-ref "$SUPABASE_PROD_REF" --run-dir "$RUN_DIR" --phase upload` | ENGINEER | = durasi gladi (§4 baris 35) | Exit 0; jumlah objek per bucket Supabase = jumlah file export; file privat yang nyasar di `campaign-assets` dipindah ke bucket privat. | Idempoten; objek boleh ditimpa saat ulang. |
| 36 | Tulis ulang URL (rewrite) | `APP_ORIGIN="https://marketiv.id" node copy-storage.ts --target prod --confirm-ref "$SUPABASE_PROD_REF" --run-dir "$RUN_DIR" --phase rewrite` | ENGINEER | = durasi gladi (§4 baris 36) | Exit 0; kolom `logo_url`, `avatar_url`, `banner_url`, `thumbnail_url`, `file_url`, `evidence_url_snapshot` tidak lagi berisi pola `/storage/buckets/.../files/.../view?project=`. | Idempoten; ulang `--phase rewrite`. |
| 37 | **Reconcile = GO/NO-GO data** | `APP_ORIGIN="https://marketiv.id" node reconcile.ts --target prod --confirm-ref "$SUPABASE_PROD_REF" --run-dir "$RUN_DIR" --fail-on-warn --cutover`<br>Laporan: `$RUN_DIR/reports/reconcile-*.md`. | ENGINEER | = durasi gladi (§4 baris 37) | **Exit 0 = GO data. Exit 1 = NO-GO: berhenti dan jalankan rollback A (§9.1).** Satu selisih (baris per tabel sumber vs target - rejects, saldo per user dan total, escrow `held`, payment `paid`, withdrawal `requested`/`processing`, jumlah file per bucket, HEAD URL non-200) = NO-GO. Exit 4: ulang. | Rollback A. |
| 38 | Verifikasi pasca-load (SQL) | Lampiran A.6-A.8: jumlah `auth.users` = 15 dan `public.users` sesuai export; **admin hanya `6a8cd8c4002ecd2aac61`** (`app_metadata.role = 'admin'` **dan** `public.users.role = 'admin'`, status `active`); `email_verified_at` terisi sesuai `emailVerification` Appwrite; `finance_reconciliation` tanpa `diff <> 0`; `migration_rejects` = 0. | ENGINEER | = durasi gladi (§4 baris 38-41) | Semua sesuai. Selisih tak terjelaskan = NO-GO. | Rollback A. |
| 39 | Backup manual pasca-load (titik pulih) | Picu workflow backup manual (nama di runbook/backup-restore.md); tunggu artifact terenkripsi. | ENGINEER | = durasi gladi (§4 baris 38-41) | Artifact baru ada dan terenkripsi (cek ukuran > 0 dan ekstensi enkripsi). | Backup lama tetap ada. |
| 40 | Aktifkan cron prod | Lampiran A.5 (aktifkan kembali 5 job). Cron manual untuk uji ada di langkah 42 (S15). | ENGINEER | = durasi gladi (§4 baris 38-41) | `select jobname, active from cron.job` = 4 baris `active = true`. | Nonaktifkan lagi (A.5). |
| 41 | Midtrans Notification URL ke app baru | Midtrans Dashboard (environment sesuai keputusan langkah 9) > Settings > Configuration: Payment Notification URL = `https://marketiv.id/api/webhooks/midtrans`. Catatan: URL lama sudah dicatat (langkah 13). | PEMILIK | = durasi gladi (§4 baris 38-41) | URL tersimpan. | Kembalikan ke URL lama (catatan langkah 13). |
| 42 | **Smoke test** (domain nyata, lewat bypass maintenance) | Jalankan tabel S1-S19 (§7). ENGINEER memberi cookie bypass (`POST /api/maintenance/bypass`, token dari password manager); kredensial akun uji internal hanya di password manager PEMILIK. Catat hasil tiap baris. | PEMILIK + ENGINEER | = durasi gladi (§4 baris 42-43) | Semua S-baris lulus, kecuali pengecualian GO-B (§8, hanya S5). | Rollback A. |
| 43 | **GO/NO-GO akhir** | Terapkan kriteria §8. Keputusan oleh PEMILIK. Bila sudah melewati `T0 + J_gladi`: otomatis NO-GO. | PEMILIK | = durasi gladi (§4 baris 42-43) | Keputusan + jam tercatat. NO-GO = rollback A. | Rollback A. |
| 44 | Lepas maintenance | PEMILIK: site user Netlify > Deploys > **Publish deploy D2**. Verifikasi: `curl -sS -o /dev/null -w "%{http_code}\n" https://marketiv.id/` = 200; `/api/health` = `maintenance: false`. (Cadangan bila publish gagal: §5.1 butir cadangan.) | PEMILIK | = durasi gladi (§4 baris 44-45; `P_lepas`) | Halaman publik 200; login uji pasca-buka berhasil. **T_buka dicatat** (awal batas 24 jam rollback B). | Publish D1 lagi (maintenance kembali, instan); lanjut rollback B atau A sesuai kondisi. |
| 45 | DNS admin + tutup | (a) PEMILIK: Appwrite Console > Domains: `admin` CNAME `marketiv-admin.netlify.app`; Netlify admin > HTTPS aktif, Force HTTPS. (b) Cek login admin di `https://admin.marketiv.id`. (c) PEMILIK mengirim pengumuman "selesai". | PEMILIK | = durasi gladi (§4 baris 44-45) | `dig +short admin.marketiv.id`; admin login berhasil dan admin tunggal terkonfirmasi. | Kembalikan record `admin` dari catatan langkah 13. |
| 46 | Pemantauan 2 jam pasca-buka | ENGINEER/PEMILIK: Netlify > Logs > Functions (5xx), Supabase Logs (Auth, API, Postgres), dashboard Midtrans (notifikasi gagal), `select * from public.finance_reconciliation where diff <> 0;` tiap 30 menit, `select jobid, status, return_message from cron.job_run_details order by start_time desc limit 20;`. | ENGINEER | 2 jam (di luar rumus jendela) | Tidak ada 5xx beruntun, tidak ada login gagal massal, tidak ada notifikasi Midtrans gagal, `diff` nol. Login gagal massal biasanya masalah hash: aktifkan Plan B (§9.3). | Rollback B (§10), bila memenuhi syarat. |

### Fase D. Pasca-cutover (T+1 s.d. T+30)

| No | Langkah | Perintah / aksi persis | Pemilik | Durasi | Verifikasi / keluaran | Rollback |
|---|---|---|---|---|---|---|
| 47 | Pemantauan harian T+1 s.d. T+7 | Tiap hari: `select * from public.finance_reconciliation where diff <> 0;` (harus kosong); status project Supabase prod (bukan paused); run backup harian OTOMATIS sukses dan artifact terenkripsi ada; `cron.job_run_details` tanpa error; Netlify Usage (kredit); Midtrans notifikasi; error login di log Supabase Auth. Catat di `progress/fase-10.md`. | ENGINEER | di luar jendela | Semua hijau selama 7 hari. | Rollback B hanya dalam 24 jam pertama (§10); setelahnya roll-forward. |
| 48 | Naikkan TTL, rapikan Netlify | T+1 (stabil 24 jam): TTL apex/`www`/`admin` kembali ke nilai catatan langkah 13. Tetapkan keputusan **roll-forward saja** (rollback B tertutup). Setelah T+1 code freeze dicabut. | PEMILIK | di luar jendela | `dig` menunjukkan TTL baru. | Turunkan TTL lagi bila perlu rollback. |
| 49 | Batas rollback B terlewati | Pada `T_buka + 24 jam` PEMILIK mencatat bahwa rollback B tidak lagi tersedia; masalah ditangani maju (perbaiki di Supabase, hotfix). | PEMILIK | di luar jendela | Catatan di `progress/fase-10.md`. | n/a |
| 50 | Stabil 7 hari: matikan Appwrite Sites, aktifkan kembali auto-publish | T+7: bila langkah 47 hijau, PEMILIK mematikan Appwrite Sites (user dan admin; runbook Netlify D) **tanpa** menghapus custom domain API `api.*` (belum, lihat langkah 55); kedua site Netlify > **Start auto publishing**. Mulai Fase 11 ([11-cleanup.md](./11-cleanup.md)). | PEMILIK | di luar jendela | Appwrite Sites off; deploy produksi berikutnya otomatis. | Hidupkan lagi Sites (selama project belum dihapus). |
| 51 | Pindahkan DNS keluar dari Appwrite | T+7 s.d. T+14 (bukan di malam cutover). PEMILIK memilih DNS host jangka panjang (**Netlify DNS** atau **DNS Hostinger**; verifikasi ketersediaan di plan Free). Salin **semua** record dari catatan langkah 13 dan record hasil cutover ke zona baru; bandingkan satu per satu; baru ganti nameserver di registrar Hostinger dari `ns1.appwrite.zone`/`ns2.appwrite.zone`. Sampai propagasi NS selesai, **dua zona harus identik**. Jangan ubah record `api*` sebelum langkah 55 selesai. | PEMILIK | di luar jendela | `dig NS marketiv.id` menunjuk nameserver baru; apex, `www`, `admin`, MX, SPF, DKIM, DMARC, `api*` tetap menjawab; email uji masuk/keluar. | Ganti NS kembali ke Appwrite (selama project masih ada). |
| 52 | Ukur kredit Netlify | T+14: Team > Usage, tulis pemakaian dan perkiraan bulanan di `progress/fase-10.md` (menutup butir "ukur kredit" Fase 1). | PEMILIK | di luar jendela | Angka tercatat. | n/a |
| 53 | Arsip akhir Appwrite | T+28 s.d. T+30, sebelum project dilepas. ENGINEER: `node export-appwrite.ts --appwrite prod --target local --kind cutover --run-id "$(date -u +%Y%m%dT%H%M%SZ)-cutover-archive"`, lalu `node export-storage.ts --appwrite prod --target local --kind cutover --run-dir "$MIGRATION_DATA_ROOT/<run-id>"` (isi hanya yang masih ada di Appwrite Free; tulis apa yang hilang). Enkripsi: `tar -C "$MIGRATION_DATA_ROOT" -cf - <run-id> \| age -r "$AGE_RECIPIENT" -o <run-id>.tar.age`, lalu uji dekripsi oleh PEMILIK (kunci privat hanya milik PEMILIK) dan hapus plaintext (langkah 54). | ENGINEER + PEMILIK | di luar jendela | Arsip `.tar.age` terbaca dan manifest cocok; lokasi dan masa simpan arsip (usulan: 90 hari lalu hapus, kecuali ada kewajiban lain) diputuskan PEMILIK. | Ulangi. |
| 54 | **Hapus dump migrasi** (T+30) | Lihat prosedur §11. | ENGINEER + PEMILIK | di luar jendela | Bukti tercatat di `progress/fase-10.md`. | Tidak dapat dibatalkan: pastikan arsip terenkripsi (langkah 53) terverifikasi dulu. |
| 55 | Lepas project Appwrite | T+30, hanya bila semua benar: (1) arsip akhir terverifikasi, (2) nameserver sudah pindah dan stabil (langkah 51), (3) tidak ada record DNS lagi yang bergantung pada Appwrite (`api`, `api-admin`, `api-staging`, `api-admin-staging` dihapus), (4) Fase 11 menghapus env/kode Appwrite, (5) tidak ada rollback tertunda. PEMILIK menghapus project prod `6a8c45ef0023ae195594` dan project staging `69f9d45b00315cb0ec2f` di Appwrite Console. | PEMILIK | di luar jendela | Console tanpa project; domain tetap hidup (cek `dig` dan akses `https://marketiv.id`). | **Tidak dapat dibatalkan.** |

## 7. Smoke test terperinci (langkah 42)

Dilakukan di domain nyata (`https://marketiv.id`, `https://admin.marketiv.id`) dengan bypass maintenance. Kredensial akun uji internal hanya di password manager PEMILIK; **tidak pernah ditulis di dokumen, chat, atau log**. ENGINEER menyediakan daftar ID Auth lama per varian hash dari export (hitungan dan ID lama saja, tanpa email dan tanpa hash) supaya PEMILIK tahu akun internal mana memakai varian yang mana.

| ID | Skenario | Cara | Hasil yang diharapkan | Jika gagal |
|---|---|---|---|---|
| S1 | Maintenance + health | `curl` ke `/` tanpa bypass; ke `/api/health` | 503 untuk publik; health ok (`maintenance: true`) | Periksa deploy D1 yang dipublish |
| S2 | Login UMKM (password lama) | Akun UMKM internal | Masuk ke dashboard UMKM; data asli (bukan mock) tampil; campaign hasil transform A1 berstatus `draft` | NO-GO |
| S3 | Login kreator (password lama) | Akun kreator internal | Dashboard kreator; profil dan klaim tampil | NO-GO |
| S4 | Login admin | Akun admin `6a8cd8c4002ecd2aac61` di app admin (lewat deploy admin yang dipublish) | Dashboard admin; antrean submission, withdrawal, rate card validation terbuka tanpa error. **Admin hanya satu** (Lampiran A.8). Akun non-admin ditolak di admin | NO-GO |
| S5 | Login hash varian 1: `m=65536,t=4,p=3` (**11 user**; belum pernah diuji login nyata di Supabase; **risiko tinggi**) | Login dengan akun internal berhash varian 1 (dari daftar ENGINEER). Bila tidak ada akun internal berhash varian 1: andalkan uji sintetis langkah 14 dan catat | Login berhasil. **Gagal = GO-B (§8)** hanya bila S8 (reset OTP) lulus dan PEMILIK memilih Plan B §9.3; selain itu NO-GO | Plan B §9.3 |
| S6 | Login hash varian 2: `m=7168,t=5,p=1` (**2 user**; terbukti login nyata di Spike 1) | Akun internal berhash varian 2, atau uji sintetis | Login berhasil | NO-GO |
| S7 | Login Google (**2 user Google tanpa password**) | PEMILIK login Google dengan akun yang cocok; sebelum dan sesudah: Lampiran A.6 (hitungan `auth.users`) | Masuk ke akun yang **sama** (tidak membuat user baru; `auth.users` tetap 15); identitas Google tertaut berdasarkan email | NO-GO bila membuat akun ganda; bila kurang konfigurasi Google (langkah 7), perbaiki dan ulang |
| S8 | Reset password via OTP (jalur Plan B) | "Lupa password" untuk satu akun internal: OTP tiba di inbox (SMTP prod), set password baru, login | Berhasil; sesi lama dicabut | NO-GO (jalur pemulihan wajib hidup) |
| S9 | Saldo dan escrow | Lihat halaman saldo/wallet UMKM dan kreator; admin: ringkasan keuangan | Angka sama dengan laporan reconcile (baseline: saldo semua 0, tabel uang kosong); `finance_reconciliation` tanpa `diff <> 0` | NO-GO |
| S10 | Upload file | Upload avatar (bucket publik), lalu satu dokumen privat (`user-files`, signed upload + confirm); lalu hapus keduanya | Berhasil; `user_storage_usage.used_bytes` naik lalu turun | NO-GO |
| S11 | Buka file hasil migrasi | Buka logo UMKM, thumbnail campaign, avatar (publik); satu file privat bila ada (signed URL lewat route) | Semua 200; tidak ada URL pola Appwrite tersisa | NO-GO |
| S12 | Chat realtime | Dua browser, dua akun (UMKM dan kreator internal), satu percakapan; kirim pesan | Pesan muncul di sisi lain **tanpa refresh**; notifikasi realtime masuk | NO-GO (Realtime/publikasi) |
| S13 | Admin: antrean dan aksi baca | Buka antrean submission, withdrawal, rate card validation, banding | Terbuka tanpa error 5xx | NO-GO |
| S14 | Pembayaran | **Midtrans production** (bila disertifikasi): bayar nominal terkecil, pastikan webhook masuk (payment `paid`, escrow/budget sesuai), lalu refund di dashboard Midtrans dan catat di ledger lewat jalur yang disediakan (`admin_refund_escrow` bila relevan); `finance_reconciliation` nol. **Sandbox**: ulangi dengan kunci sandbox. Bila production belum aktif: ditulis "ditunda" dan tidak membuka pembayaran riil ke user | Payment `paid` dan ledger konsisten; saldo akhir kembali ke nol | NO-GO bila webhook gagal atau diff ≠ 0 |
| S15 | Cron manual | SQL Editor: `select private.expire_stale_claims();` `select private.auto_approve_orders();` `select private.reconcile_release_escrow();` `select private.fee_rate_flip_check();` `select private.expire_unattached_payments();` lalu Lampiran A.5 (5 job aktif) | Tanpa error; tidak ada perubahan uang tak terduga | NO-GO |
| S16 | Email | Register/verifikasi OTP ke inbox nyata | Email tiba, tidak masuk spam, kode berlaku 15 menit | NO-GO (SMTP/DNS) |
| S17 | Halaman publik dan domain | `https://marketiv.id`, `https://www.marketiv.id` (redirect ke apex), sertifikat valid, Force HTTPS | 200/301 benar; tanpa peringatan sertifikat | Tahan buka sampai beres |
| S18 | Chatbot | `/api/chat` menjawab | Respons wajar (kredensial AI terisi) | Perbaiki env; tidak memblokir bila lainnya hijau, putuskan PEMILIK |
| S19 | Sesi terpisah user vs admin | Login admin di browser yang sama dengan sesi user | Sesi user tidak ikut keluar/terambil (domain terpisah) | NO-GO |

## 8. Kriteria GO / NO-GO

**GO** hanya bila **semua** terpenuhi: reconcile exit 0 (`--fail-on-warn --cutover`), semua baris smoke S1-S19 lulus (S14 boleh "ditunda" bila Midtrans production belum aktif, dengan keputusan PEMILIK tertulis), dan keputusan PEMILIK tercatat sebelum `T0 + J_gladi`.

**NO-GO** (rollback A) bila **salah satu**:

| # | Kriteria |
|---|---|
| N1 | Reconcile selisih apa pun (baris per tabel, saldo per user/total, escrow `held`, payment `paid`, withdrawal `requested`/`processing`, jumlah file per bucket). Satu selisih = NO-GO. |
| N2 | `migration_rejects` > 0 yang **tak terjelaskan** (tidak ada di audit langkah 12 dengan keputusan tertulis). |
| N3 | HEAD non-200 pada URL di DB (pemeriksaan URL `reconcile`). |
| N4 | **Sampel login gagal:** akun internal varian 2, Google, atau akun mana pun di luar varian 1 gagal login. |
| N5 | Jumlah `auth.users` atau `public.users` tidak sama dengan export; ada akun admin selain `6a8cd8c4002ecd2aac61`; 5 job cron tidak aktif. |
| N6 | `finance_reconciliation` memiliki `diff <> 0`; atau webhook Midtrans gagal pada S14. |
| N7 | Freeze Appwrite tidak terbukti (total berubah, langkah 27); atau export/storage exit 1. |
| N8 | Sertifikat/maintenance tidak terverifikasi sampai batas `P_dns_cert`, atau error 5xx pada smoke. |
| N9 | Waktu melewati `T0 + J_gladi` tanpa GO. |

**GO-B (GO dengan Plan B):** bila satu-satunya kegagalan adalah login varian 1 (S5), jalur reset OTP (S8) lulus, dan PEMILIK secara eksplisit memilih melanjutkan. Efeknya: 11 user harus memakai "Lupa password" setelah buka (§9.3). Tanpa pilihan eksplisit PEMILIK, kegagalan S5 = NO-GO.

## 9. Rollback

### 9.1 Rollback A: sebelum akses dibuka (sebelum langkah 44 selesai)

Berlaku selama maintenance masih aktif. **Tidak ada tulis user di Supabase prod** (publik 503; Appwrite beku selama jendela), jadi tidak ada data user yang hilang dan Appwrite tetap sumber kebenaran.

> Catatan urutan: DNS apex dan `www` sudah dipindah di awal jendela (langkah 28), jadi rollback A mencakup mengembalikan DNS. Alasannya ada di §1 butir 2: halaman maintenance hanya bisa disajikan oleh deploy Netlify baru, sehingga DNS harus menunjuk Netlify sejak awal jendela. Kalau DNS belum dipindah saat NO-GO (kegagalan sebelum langkah 28), langkah A3 dilewati.

| No | Langkah | Aksi | Pemilik |
|---|---|---|---|
| A1 | Putuskan NO-GO | Catat jam dan alasan di `progress/fase-10.md`. Biarkan maintenance aktif selama langkah balik. | PEMILIK |
| A2 | Hentikan skrip | Hentikan skrip yang berjalan (exit 130 aman). Tidak ada tindakan ke Appwrite. | ENGINEER |
| A3 | Kembalikan DNS | Appwrite Console > Domains > marketiv.id: kembalikan apex, `www`, dan `admin` (bila sudah diubah) ke **nilai lama dari catatan langkah 13**. TTL tetap 300. Verifikasi `dig +short` sama dengan catatan lama di `@1.1.1.1` dan `@8.8.8.8`. | PEMILIK |
| A4 | Unfreeze Appwrite | Console project prod: tambahkan kembali **semua** platform Web sesuai catatan langkah 13; aktifkan kembali Function dan metode Auth yang dimatikan. | PEMILIK |
| A5 | Kembalikan Midtrans | Bila langkah 41 sudah dilakukan: Notification URL = URL lama (catatan langkah 13). | PEMILIK |
| A6 | Verifikasi app lama | Login akun uji di app lama; baca data; satu aksi tulis kecil lalu bersihkan. `node export-appwrite.ts --appwrite prod --target local --kind test --dry-run`: total = total sebelum freeze. | ENGINEER |
| A7 | Supabase prod | **Biarkan.** Data hasil load tidak dipakai. Cron prod tetap **nonaktif** (A.5) supaya `auto_approve_orders` dan lainnya tidak bekerja pada data yang tidak dipakai. Netlify: D1 tetap dipublish (maintenance on) tidak mengganggu, karena DNS tidak menunjuknya. | ENGINEER |
| A8 | Komunikasi | Kabari user bahwa sistem lama berjalan normal dan jadwal ulang akan diumumkan. | PEMILIK |
| A9 | Ulangan | Cutover berikutnya: run baru (`--run-id` baru); load idempoten, jadi **tidak perlu** mengosongkan prod. `--require-empty` **jangan** dipakai karena target tidak kosong. Reset prod bukan bagian dari rollback (merusak migration dan auth); hindari. Kemampuan `reset-target --target prod` hanya bila PEMILIK memutuskan membangunnya (§5.2). | ENGINEER |

Waktu rollback A: `TBD-GLADI` (§4; dominan TTL 300 detik + unfreeze).

### 9.2 Pencegahan

Jangan membuka akses (langkah 44) sebelum smoke S1-S19 dan keputusan GO tercatat. Semua rollback yang murah terjadi sebelum langkah 44.

### 9.3 Plan B: reset password paksa (hash varian 1)

Dipakai bila login hash `m=65536,t=4,p=3` gagal (S5) dan PEMILIK memilih GO-B, atau bila login gagal massal terdeteksi setelah buka (langkah 46).

1. Jalur pemulihan = alur OTP reset Fase 4 (`completePasswordRecovery` / OTP; sesi dicabut setelah reset). Tidak butuh perubahan data: user varian 1 yang tidak bisa login tinggal memakai "Lupa password".
2. Kirim email pengumuman ke 11 akun varian 1 (daftar ID dari ENGINEER, alamat dari export di mesin operator): "Demi keamanan, atur ulang password melalui Lupa password." Siapkan teks sebelum T (langkah 19).
3. Bila ingin menghindari hash yang tidak bisa diverifikasi tersisa di `auth.users`: ulangi `import-users --no-passwords` hanya untuk user yang bersangkutan (perilaku persis per README skrip). Bukan syarat.
4. Tangkap di `progress/fase-10.md`: jumlah user terdampak dan berapa yang sudah reset (log Supabase Auth).

## 10. Rollback B: setelah akses dibuka

**Keputusan (kebijakan):**

- **Siapa:** hanya PEMILIK.
- **Kapan:** hanya untuk masalah fatal yang tidak bisa diperbaiki maju: login massal gagal yang tidak tertolong reset OTP (SMTP/Auth rusak), data korup atau hilang yang terbukti, ketidakcocokan keuangan, kebocoran keamanan (mis. bypass role), atau Netlify/Supabase tidak pulih.
- **Batas waktu: 24 jam sejak `T_buka`.** Setelah itu rollback B **tertutup** (langkah 49): hanya roll-forward.
- **Syarat uang:** hanya boleh bila **tidak ada uang bergerak** sejak `T_buka`: `select count(*) from public.payments where status = 'paid' and created_at >= '<T_buka>';` = 0, dan `public.withdrawals`, `public.escrows` baru juga nol. Bila ada uang bergerak: **dilarang** rollback B (uang sudah pindah di Midtrans dan ledger Supabase); pilih roll-forward.
- **Syarat Appwrite:** project Appwrite masih ada dan tidak di-pause (PEMILIK cek dan unpause bila perlu; waktunya masuk estimasi).

**Nasib data tulis baru di Supabase (keputusan): DIBUANG, tidak diekspor balik ke Appwrite.** Alasan: tidak ada tooling Supabase ke Appwrite, plan Free Appwrite sudah kehilangan Function/bucket, dan jumlah user kecil (15). User yang bertindak sejak `T_buka` (daftar baru, campaign, chat) dihubungi PEMILIK untuk mengulang. Snapshot sebagai bukti dan referensi: backup manual + `COPY` baris dengan `created_at`/`updated_at >= T_buka`, disimpan **terenkripsi** dan dihapus bersama dump di langkah 54.

| No | Langkah | Aksi | Pemilik |
|---|---|---|---|
| B1 | Putuskan dan catat | Jam, alasan, hitungan uang (syarat di atas). | PEMILIK |
| B2 | Maintenance on | Site user: **Publish deploy D1** (instan). | PEMILIK |
| B3 | Snapshot | Picu backup manual (langkah 39 caranya) dan ekspor baris baru sejak `T_buka` (terenkripsi `age`). | ENGINEER |
| B4 | DNS kembali | Seperti A3 (apex, `www`, `admin`). | PEMILIK |
| B5 | Unfreeze Appwrite | Seperti A4. | PEMILIK |
| B6 | Midtrans | Notification URL = URL lama. | PEMILIK |
| B7 | Verifikasi dan komunikasi | Seperti A6 dan A8, ditambah penjelasan bahwa aktivitas sejak `T_buka` hilang. | ENGINEER + PEMILIK |

## 11. Prosedur hapus dump (cutover + 30 hari)

Semua yang berisi PII atau hash password: `$MIGRATION_DATA_ROOT/<run-id>/` untuk run `rehearsal1`, `rehearsal2`, `cutover`, `cutover-archive`; klaster PG lokal (`pgdata-local*`, `pgtap-out`); arsip `.tar.age` yang tidak lagi dipakai; salinan backup manual yang diunduh; ekspor `COPY` rollback B; data prod yang dimuat ke **Supabase staging** saat gladi (berisi email dan hash user nyata).

1. **Prasyarat:** arsip akhir Appwrite terenkripsi terverifikasi (langkah 53) dan keputusan masa simpan arsip (PEMILIK). Selesaikan T+30 setelah `T_buka`, bukan sebelum.
2. **Daftar dulu:** `find "$MIGRATION_DATA_ROOT" -mindepth 1 -maxdepth 1 -printf '%f %TY-%Tm-%Td\n' > <daftar-sebelum.txt>` (nama folder dan tanggal saja, tanpa isi). Simpan di `progress/fase-10.md`.
3. **Hapus berkas:** `find "$MIGRATION_DATA_ROOT" -type f -exec shred -u -n 1 {} +` lalu `rm -rf "$MIGRATION_DATA_ROOT"/*-rehearsal* "$MIGRATION_DATA_ROOT"/*-cutover-*` dan klaster PG lokal. **Catatan:** `shred` tidak andal di SSD, btrfs, ZFS, atau disk ber-snapshot. Andalkan enkripsi disk penuh (LUKS) dan hapus kunci/arsip terenkripsi (crypto-erase); `rm` biasa sudah memenuhi syarat bila disk terenkripsi.
4. **Staging:** kosongkan data prod dari Supabase staging dengan `node reset-target.ts --target staging --confirm-ref "$SUPABASE_STAGING_REF"` (disediakan Fase 9), lalu muat ulang fixture sintetis bila QA masih butuh.
5. **Artifact backup GitHub Actions:** terenkripsi dan kedaluwarsa otomatis (retensi <= 30 hari); catat bahwa tidak ada plaintext di runner.
6. **Bukti** (tanpa isi data) di `progress/fase-10.md`: tanggal, daftar run-id yang dihapus, metode (shred+rm / crypto-erase), `find "$MIGRATION_DATA_ROOT" -type f \| wc -l` = 0, tanda tangan PEMILIK (nama + tanggal).
7. Kunci privat `age` tetap hanya milik PEMILIK; bila arsip dibuang, kunci boleh dihancurkan sesuai keputusan masa simpan.

## Lampiran A. SQL verifikasi (SQL Editor Supabase prod; hanya baca kecuali A.5)

```sql
-- A.1 cron: harus 5 baris (auto-approve-orders, expire-stale-claims, expire-unattached-payments, fee-rate-flip, reconcile-release-escrow)
select jobname, schedule, active from cron.job order by jobname;

-- A.2 bucket: 8 baris (avatars, creator-banners, logos, portfolios, campaign-assets; deliverables, fraud-evidence, user-files)
select id, public, file_size_limit from storage.buckets order by id;

-- A.3 realtime: messages dan notifications
select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;

-- A.4 prod kosong sebelum load (semua nol)
select (select count(*) from auth.users) as auth_users,
       (select count(*) from public.users) as app_users,
       (select count(*) from public.legacy_user_map) as legacy_map,
       (select count(*) from public.migration_rejects) as rejects,
       (select count(*) from storage.objects) as storage_objects;

-- A.5 cron: nonaktifkan / aktifkan kembali (ganti false menjadi true untuk mengaktifkan)
select cron.alter_job(jobid, active := false) from cron.job
 where jobname in ('auto-approve-orders','expire-stale-claims','expire-unattached-payments','fee-rate-flip','reconcile-release-escrow');
select jobname, active from cron.job order by jobname;

-- A.6 hitungan user dan varian hash (HANYA hitungan; jangan menampilkan hash)
select count(*) as auth_users,
       count(*) filter (where encrypted_password like '$argon2id$v=19$m=65536,t=4,p=3$%') as hash_varian_1,
       count(*) filter (where encrypted_password like '$argon2id$v=19$m=7168,t=5,p=1$%')  as hash_varian_2,
       count(*) filter (where coalesce(encrypted_password,'') = '') as tanpa_password
  from auth.users;

-- A.7 reject (ID dan alasan saja)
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

## Lampiran B. Catatan keamanan

- Tidak ada secret, kunci, atau data pribadi di dokumen ini; hanya nama variabel. Nilai hanya di password manager PEMILIK dan env mesin operator.
- Dump export berisi PII dan hash password: di luar repo, tidak di-commit, dihapus sesuai §11.
- API key Appwrite (read-only) dan service role Supabase hanya ada di mesin operator selama jendela; rotasi/cabut setelah T+30 (PEMILIK).
- Tidak ada aksi produksi tanpa "ya" eksplisit PEMILIK di tiap langkah.
