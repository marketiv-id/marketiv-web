# Inventaris environment variable

Daftar semua env yang dibaca kode app user (`/`) dan app admin (`admin/`) setelah migrasi Supabase, tempat menyimpannya, dan status per context Netlify. Dokumen ini **tidak** berisi nilai rahasia — hanya nama, tempat, dan aturan.

Diperbarui: 2026-11-26 (setelah Fase 8); bagian tooling migrasi dan checklist cutover diselaraskan 2026-12-18 (Fase 9, akun Appwrite prod hilang). Bagian staging diperbarui 2026-12-20 (situs `marketiv-staging`, lihat [Lingkungan staging](#lingkungan-staging-keadaan-2026-12-20)). Perbarui setiap kali ada env baru/dihapus.

## Cara membaca

**Tiga tempat penyimpanan:**

| Tempat | Untuk apa | Bisa dibaca ulang? |
|---|---|---|
| `netlify.toml` (app user) / `admin/netlify.toml` (app admin) — blok `[context.<nama>.environment]` | Nilai **publik** non-produksi (aman masuk git) | Ya, di repo |
| Netlify UI: site → **Site configuration → Environment variables** | Semua nilai **rahasia**, dan semua nilai **Production** | Nama: ya. Nilai bertanda *Contains secret values*: **tidak** (hanya bisa ditimpa) — simpan salinannya di password manager |
| Lokal: `.env.local` / `admin/.env.local` (lihat `.env.example`, `admin/.env.example`) | Development di laptop | Ya (jangan di-commit) |

**Aturan penting:**
- **Prioritas build:** bila nama yang sama ada di `netlify.toml` dan di UI untuk context yang sama, **`netlify.toml` yang menang**. Jangan isi env publik non-produksi di UI — akan tertimpa diam-diam.
- **Context spesifik branch mengalahkan context umum:** `[context.migrasi-supabase.environment]` > `[context.branch-deploy.environment]`. Karena itu blok branch menulis ulang seluruh nilai.
- **`NEXT_PUBLIC_*` = build-time:** nilainya ditanam ke bundle browser saat build. Mengubahnya butuh **redeploy**. Jangan pernah menaruh rahasia di `NEXT_PUBLIC_*`.
- **Env rahasia server** (tanpa `NEXT_PUBLIC_`) dibaca Route Handler saat runtime → scope Netlify minimal **Functions/Runtime** (paling aman: *All scopes*).
- **Production tidak diatur di `netlify.toml`** (disengaja, supaya file ini tidak bisa menimpa produksi). Semua env Production diisi di UI, context **Production**.

Kolom **Status** di tabel: **Wajib** = app gagal/fitur mati tanpa ini; **Opsional** = ada default; **Usang** = sisa Appwrite, dihapus di Fase 11.

## App user (`marketiv-production`)

### Supabase
| Env | Rahasia | Status | Default | Disimpan di | Dipakai untuk |
|---|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | – | Wajib | – | `netlify.toml` (preview/branch/`migrasi-supabase`); UI Production saat cutover | Semua akses Supabase (`src/lib/supabase/*`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | – (publishable, dibatasi RLS) | Wajib | – | sama dengan di atas | Client browser & server (sesi user) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Ya** | Wajib (server) | – | **UI Netlify**, context Deploy Previews + Branch deploys (staging). Production: kunci project Supabase **produksi** saat cutover | Semua Route Handler tulis/RPC (`src/lib/supabase/admin.ts`). **Jangan pernah** `NEXT_PUBLIC_` |

### Pembayaran (Midtrans)
| Env | Rahasia | Status | Default | Disimpan di | Dipakai untuk |
|---|---|---|---|---|---|
| `MIDTRANS_SERVER_KEY` | **Ya** | Wajib untuk bayar | – (tanpa ini route bayar/webhook 503) | **UI Netlify**. Non-prod: key **Sandbox** (ambil dari dashboard Midtrans dengan environment Sandbox, Settings > Access Keys; jangan menilai dari awalan, kunci pemilik berawalan `Mid-server-` tanpa `SB-`). Production: key production, hanya saat cutover | Snap, cancel, verifikasi tanda tangan webhook (`src/server/payments/*`) |
| `MIDTRANS_IS_PRODUCTION` | – | Opsional | `false` (sandbox) | UI Production saat cutover = `true` | Base URL API Midtrans |
| `MIDTRANS_ENV` | – | Usang (fallback) | – | – | Fallback lama untuk `MIDTRANS_IS_PRODUCTION` |
| `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` | – (publik) | Wajib untuk bayar | – | **UI Netlify** (Sandbox: ambil dari dashboard Midtrans environment Sandbox, Settings > Access Keys, awalan bukan indikator; atau production) | Snap.js di browser (`src/lib/midtrans/snap.ts`) |
| `NEXT_PUBLIC_MIDTRANS_ENV` | – | Opsional | – | `netlify.toml` = `sandbox`; UI Production = `production` | Pilih script Snap sandbox/production |
| `FEE_RATE` | – | Opsional | `0.02` | UI | **Tidak lagi dipakai jalur `create_payment`** (M-005, migration 0035): fee top-up campaign dan escrow sama-sama dari `private.finance_settings.fee_rate` (= `public.get_fee_rate()`) — lihat *Di luar env*. Sisa pemakai: tampilan komisi kreator di `src/server/creator/negotiations.ts` (display saja, tidak memindah uang) |

### Penarikan saldo (default = Function `request-withdrawal` lama)
| Env | Status | Default | Dipakai untuk |
|---|---|---|---|
| `MINIMUM_WITHDRAW` | Opsional | `50000` | Nominal minimum |
| `WITHDRAWAL_ADVANCED_GUARDS_ENABLED` | Opsional | `false` | Aktifkan guard lanjutan di bawah |
| `KYC_THRESHOLD` | Opsional | `5000000` | Wajib KYC di atas nominal ini (guard lanjutan) |
| `WITHDRAW_PER_DAY_LIMIT` | Opsional | `3` | Maks penarikan per hari (guard lanjutan) |
| `WITHDRAW_COOLING_DAYS` | Opsional | `3` | Masa tunggu rekening baru (guard lanjutan) |

Semua tidak rahasia, disimpan di UI bila ingin mengubah default. Dipakai di `src/server/withdrawals/request-withdrawal.ts`.

### AI (brief campaign + fraud precheck)
Urutan penyedia: Vertex AI → Gemini API key → OpenRouter. Tanpa satu pun: AI brief menjawab 503, analisis caption pada fraud precheck dilewati (review tidak terblokir).

| Env | Rahasia | Status | Default | Dipakai untuk |
|---|---|---|---|---|
| `VERTEX_AI_PROJECT_ID` | – | Opsional | – | Vertex AI (service account) |
| `VERTEX_AI_CLIENT_EMAIL` | – | Opsional | – | Vertex AI |
| `VERTEX_AI_PRIVATE_KEY` | **Ya** | Opsional | – | Vertex AI (private key service account; tulis `\n` apa adanya) |
| `VERTEX_AI_LOCATION` | – | Opsional | (default kode) | Vertex AI |
| `VERTEX_AI_MODEL` | – | Opsional | (default kode) | Vertex AI |
| `GEMINI_API_KEY` | **Ya** | Opsional | – | Gemini API |
| `GEMINI_MODEL` | – | Opsional | (default kode) | Gemini API |
| `OPENROUTER_API_KEY` | **Ya** | Opsional | – | Fallback OpenRouter |
| `OPENROUTER_MODEL` | – | Opsional | (default kode) | Fallback OpenRouter |

Disimpan di **UI Netlify** (yang rahasia ditandai secret). Kode: `src/server/ai/providers.ts`.

### Alur bisnis & fitur
| Env | Status | Default | Disimpan di | Dipakai untuk |
|---|---|---|---|---|
| `VIEW_VALIDATION_DELAY_HOURS` | Opsional | `72` | UI | Periode observasi views sebelum approve submission (route app user) |
| `NEXT_PUBLIC_CURRENT_TOS_VERSION` | Opsional | `v3.1` | UI bila versi ToS berubah | Versi ToS berjalan (status, accept, syarat accept offer & penarikan) |
| `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH` | Opsional | `false` | `netlify.toml` = `false`; aktifkan setelah Google OAuth dikonfigurasi di Supabase prod | Tombol login Google |
| `NEXT_PUBLIC_UMKM_ONBOARDING_TOUR_ENABLED` | Opsional | mati | UI | Tur onboarding UMKM |
| `NEXT_PUBLIC_USE_MOCK_DATA` | Opsional | `false` | `netlify.toml` = `false` | Mode data mock (dev/demo) — **harus `false`** di staging/produksi |
| `NEXT_PUBLIC_MOCK_ROLE` | Opsional | – | hanya lokal | Role mock saat `USE_MOCK_DATA=true` |
| `NEXT_PUBLIC_APP_ENV` | Opsional | – | `netlify.toml` = `staging`; UI Production = `production` | Label lingkungan, Sentry |
| `NEXT_PUBLIC_ADMIN_APP_URL` | Wajib | – | `netlify.toml` per context; UI Production | Tautan ke app admin |

### Observabilitas & build
| Env | Rahasia | Status | Disimpan di | Dipakai untuk |
|---|---|---|---|---|
| `NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN` | – (DSN publik) | Opsional | UI | Sentry (`sentry.*.config.ts`) |
| `SENTRY_ENVIRONMENT` | – | Opsional | UI | Label env Sentry |
| `NODE_VERSION` | – | Wajib build | `netlify.toml` = `22` | Node di build Netlify |
| `NEXT_TELEMETRY_DISABLED` | – | Opsional | `netlify.toml` = `1` | Matikan telemetri Next |
| `NETLIFY_FORCE_BUILD` | – | Opsional | UI | Paksa build walau `ignore` bilang lewati |

### Usang — Appwrite (hapus di Fase 11)
`NEXT_PUBLIC_APPWRITE_ENDPOINT`, `NEXT_PUBLIC_APPWRITE_PROJECT_ID`, `NEXT_PUBLIC_APPWRITE_DATABASE_ID`, `NEXT_PUBLIC_APPWRITE_STORAGE_BUCKET_ID`, `NEXT_PUBLIC_APPWRITE_BUCKET_*` (AVATARS, LOGOS, PORTFOLIOS, CAMPAIGN_ASSETS, CREATOR_BANNERS, DELIVERABLES, FRAUD_EVIDENCE). Hanya dibaca `src/lib/appwrite/*` yang sudah tidak dipanggil kode app sejak Fase 8. Masih ada di `netlify.toml` agar build branch lama (`staging`) tetap jalan.

`CRON_SECRET` (ada di `.env.example`): **belum dipakai** — semua job terjadwal berjalan murni di `pg_cron` tanpa route `/api/cron/*`.

## App admin (`marketiv-admin`)

| Env | Rahasia | Status | Disimpan di | Dipakai untuk |
|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | – | Wajib | `admin/netlify.toml`; UI Production | Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | – | Wajib | `admin/netlify.toml`; UI Production | Sesi admin (browser) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Ya** | Wajib (server) | **UI Netlify** site admin (terpisah dari site user — isi di kedua site) | Route `/api/admin/*` |
| `NEXT_PUBLIC_USER_APP_URL` | – | Wajib | `admin/netlify.toml`; UI Production | Tautan ke app user |
| `NEXT_PUBLIC_APP_ENV` | – | Opsional | `admin/netlify.toml`; UI Production | Label lingkungan di header |
| `NEXT_PUBLIC_VIEW_VALIDATION_DELAY_HOURS` | – | Opsional (default 72) | UI | Tampilan "bisa divalidasi pada…" di antrean submission. **Lihat isu #1** |
| `NODE_VERSION`, `NEXT_TELEMETRY_DISABLED`, `NETLIFY_FORCE_BUILD` | – | – | sama dengan app user | Build |
| `NEXT_PUBLIC_APPWRITE_ENDPOINT`, `_PROJECT_ID`, `_DATABASE_ID` | – | Usang | `admin/netlify.toml` | `admin/src/lib/admin/appwrite.ts` (tidak dipanggil lagi; hapus Fase 11) |

## Tooling migrasi data (Fase 9, bukan env aplikasi)

Hanya di mesin operator (`scripts/migration/`) dan secret GitHub untuk backup. Nilai TIDAK boleh masuk repo/log. Pemuat env: berkas `0600` di `$MIGRATION_DATA_ROOT/.secrets/` (di luar repo).

| Env | Rahasia | Dipakai untuk |
|---|---|---|
| `MIGRATION_DATA_ROOT` | – | Akar dump/export/run-dir (di luar repo, izin 0700) |
| `APPWRITE_ENDPOINT`, `APPWRITE_PROJECT_ID`, `APPWRITE_DATABASE_ID`, `APPWRITE_API_KEY` | – / **Ya** | **Tidak dipakai lagi**: akun Appwrite prod hilang, sumber data = backup 2026-10-31 lewat `import-backup.ts` (`--backup-dir`, tanpa jaringan). Hanya relevan untuk skrip export Appwrite yang tidak akan dijalankan |
| `SUPABASE_URL` | – | Tujuan (`--target staging|local`; saat cutover = `https://ysbarznhzltqvyzlduoo.supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Ya** | Admin Auth, Storage, REST (staging: kunci "secret" project staging) |
| `SUPABASE_STAGING_REF` | – | Ref staging TERPIN untuk guard (`zwrzwkesaetzbnajjxqc`); `--confirm-ref` harus sama |
| `SUPABASE_STAGING_DB_URL` | **Ya** | Opsional: koneksi Postgres langsung (pooler session 5432) untuk jalur cepat/transaksional |
| `APP_ORIGIN` | – | Rewrite/cek URL file privat (`<APP_ORIGIN>/api/files/<id>/url?redirect=1`) |
| `RECONCILE_URL_HOSTS`, `RECONCILE_SIGNED_CHECK` | – | Opsi cek URL di `reconcile.ts` |
| `SUPABASE_PROD_REF`, `SUPABASE_PROD_DB_URL` | – / **Ya** (`SUPABASE_PROD_DB_URL`) | Tujuan muat data prod saat cutover (`--target prod`): ref terpin `ysbarznhzltqvyzlduoo`; DB URL = pooler session 5432. **Tidak dipakai Fase 9** (guard menolak; `--target prod` baru aktif setelah guard-nya digabung, `10-cutover.md` langkah 10). `SUPABASE_PROD_DB_URL` dan secret lain sedang disamakan namanya oleh sub agen lain; samakan dokumen ini setelah itu digabung |
| GitHub **secret** `SUPABASE_DB_URL` (pooler session 5432), `SUPABASE_SERVICE_ROLE_KEY`; **secret atau variable** `BACKUP_AGE_RECIPIENT` (public key age; saat ini secret); **variable** `SUPABASE_URL` (secret juga diterima workflow). Repo `marketiv-id/marketiv-web` | DB URL/service key **Ya** | Workflow `backup-supabase.yml` (lihat `runbook/backup-restore.md`). Saat cutover diarahkan ke project prod. Jadwal cron baru aktif bila workflow ada di branch default `staging` |

## Di luar env (konfigurasi yang juga perlu dicatat)

| Di mana | Apa | Catatan |
|---|---|---|
| Supabase → Authentication → URL Configuration | Site URL + Redirect URLs | Staging (sejak 2026-12-20): Site URL `https://staging.marketiv.id` + 5 Redirect URL (daftar di [Lingkungan staging](#lingkungan-staging-keadaan-2026-12-20)); sebelumnya Site URL `https://migrasi-supabase--marketiv-production.netlify.app`. Produksi: domain final (`https://marketiv.id`) |
| Supabase → Authentication → Emails / SMTP | SMTP (staging: Mailtrap sandbox), 4 template email (`supabase/templates/*`), OTP 6 digit / 900 dtk | Password SMTP rahasia — simpan di password manager |
| Supabase → Authentication → Providers → Google | Client ID/Secret Google OAuth | Belum dikonfigurasi (wajib untuk Supabase produksi) |
| hPanel Hostinger → Domains → DNS | Zona DNS `marketiv.id` (nameserver Hostinger `pixel`/`byte.dns-parking.com`) | Semua perubahan DNS lewat hPanel, bukan Appwrite Console. Snapshot 20 record + rollback: `10-cutover.md` §6 |
| Supabase DB: `private.finance_settings` | `fee_rate` (0.02), `fee_flip_threshold` (1000) | Ubah lewat SQL; dipakai escrow, fee top-up campaign (`create_payment`) & job `fee-rate-flip` |
| Supabase DB: `cron.job` | `auto-approve-orders`, `expire-stale-claims`, `expire-unattached-payments`, `fee-rate-flip`, `reconcile-release-escrow` | Dibuat oleh migration; tidak butuh env |
| Midtrans dashboard → Settings → Configuration | Payment Notification URL | Staging (sebelumnya): `https://migrasi-supabase--marketiv-production.netlify.app/api/webhooks/midtrans`; staging baru `https://staging.marketiv.id/api/webhooks/midtrans` hanya bisa dipakai bila visibilitas situs `marketiv-staging` dilonggarkan (Private = 401). Produksi: `https://marketiv.id/api/webhooks/midtrans` (aktif sejak cutover 2026-12-18) |
| Netlify → Site configuration → Access & security → Visitor access | Proteksi login tim Netlify | Produksi: **non-production only** sejak cutover 2026-12-18 (X1), jadi produksi publik. Non-produksi tetap Private: situs `marketiv-staging` (Private, "Production and previews"), branch deploy dan Deploy Preview situs lain. Webhook publik ke URL yang Private tertolak 401 |
| Netlify → Deploys → Auto publishing | Publikasi otomatis deploy produksi | Saat ini AKTIF. **Stop auto publishing sebelum merge ke `production`** (langkah 12); tetap mati sampai pemilik memutuskan (K10) |

## Lingkungan staging (keadaan 2026-12-20)

Peta situs, DNS, dan akun uji: [runbook/netlify-hosting.md §9](./runbook/netlify-hosting.md#9-lingkungan-staging-keadaan-2026-12-20). Di sini hanya env. Tidak ada nilai rahasia; kunci publishable boleh disebut dimask (`sb_publishable_****` dst. di `netlify.toml`).

**Situs staging user = `marketiv-staging`** (production branch `staging`, jadi build berkonteks `production`). Prioritas build: konteks branch `[context.staging.environment]` mengalahkan `production` dan `branch-deploy`, jadi blok itu menyuplai semua `NEXT_PUBLIC_*` + Supabase staging. Env UI Netlify untuk `NEXT_PUBLIC_*` hanya ada di konteks Production situs **lama** (`marketiv-production`), sehingga konteks non-produksi bergantung pada `netlify.toml`. **Jangan** menganggap "env non-produksi sudah terisi": di situs baru, hanya yang tertulis di tabel di bawah.

| Env | Sumber di `marketiv-staging` | Rahasia | Catatan |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `netlify.toml` `[context.staging.environment]` | – (publishable) | Supabase staging ref `zwrzwkesaetzbnajjxqc` |
| `NEXT_PUBLIC_APP_ENV` (`staging`), `NEXT_PUBLIC_USE_MOCK_DATA` (`false`), `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH` (`false`), `NEXT_PUBLIC_MIDTRANS_ENV` (`sandbox`), `NEXT_PUBLIC_ADMIN_APP_URL` (`https://staging--marketiv-admin.netlify.app`), `NODE_VERSION`, `NEXT_TELEMETRY_DISABLED` | `netlify.toml` `[context.staging.environment]` | – | Blok yang sama juga masih memuat env Appwrite usang (dihapus Fase 11) |
| `SUPABASE_SERVICE_ROLE_KEY` | UI Netlify situs baru | **Ya** | Diisi pemilik; harus kunci project **staging** |
| `MIDTRANS_SERVER_KEY` | UI Netlify situs baru | **Ya** | Diisi pemilik; harus kunci **sandbox** (ambil dari dashboard Midtrans environment Sandbox, Settings > Access Keys; awalan `Mid-server-` tanpa `SB-` bukan indikator production) |
| `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` | UI Netlify situs baru | – (publik) | Diisi pemilik; harus kunci **sandbox** (ambil dari dashboard Midtrans environment Sandbox, Settings > Access Keys; awalan `Mid-client-` tanpa `SB-` bukan indikator production) |
| `OPENROUTER_API_KEY`, `VERTEX_AI_PRIVATE_KEY` | UI Netlify situs baru | **Ya** | Diisi pemilik |
| `OPENROUTER_MODEL`, `VERTEX_AI_CLIENT_EMAIL`, `VERTEX_AI_LOCATION`, `VERTEX_AI_MODEL`, `VERTEX_AI_PROJECT_ID` | UI Netlify situs baru | – | Sudah disalin |

**App admin staging** = branch deploy `staging` di situs `marketiv-admin` (tanpa domain kustom, `https://staging--marketiv-admin.netlify.app`, Private). Env publiknya dari `admin/netlify.toml`: `[context.staging.environment]` (`NEXT_PUBLIC_USER_APP_URL=https://staging.marketiv.id`) memenangkan `[context.branch-deploy.environment]` (yang masih menunjuk `staging--marketiv-production.netlify.app`). `SUPABASE_SERVICE_ROLE_KEY` di situs admin tetap diisi terpisah di UI (secret).

> **Catatan (situs lama `marketiv-production`, konteks branch-deploy).** `MIDTRANS_SERVER_KEY` dan `SUPABASE_SERVICE_ROLE_KEY` di konteks branch-deploy situs lama bersifat secret (tidak terbaca API), jadi kesesuaian staging/sandbox tidak bisa diverifikasi lewat API. Pemilik menyatakan aman (sandbox). Awalan kunci Midtrans bukan indikator production atau sandbox: pemilik mengonfirmasi (2026-12-20, dari dashboard Midtrans) kunci mereka berawalan `Mid-client-` / `Mid-server-` tanpa `SB-`. Pastikan kunci sandbox diambil dari dashboard Midtrans dengan environment Sandbox (Settings > Access Keys).

**Supabase staging (Authentication):**
- Site URL = `https://staging.marketiv.id`.
- Redirect URLs: `migrasi-supabase--marketiv-production.netlify.app/**`, `deploy-preview-*--marketiv-production.netlify.app/**`, `http://localhost:3000/**`, `https://staging.marketiv.id/**`, `https://staging--marketiv-admin.netlify.app/**`.
- Provider Email (OTP 6 digit, Confirm email OFF) dan Google aktif, tetapi `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH=false` di staging.
- SMTP = Mailtrap sandbox (sender `no-reply@marketiv.id`): semua email staging masuk inbox Mailtrap.
- Google OAuth client "Marketiv Web Authentication" dipakai bersama prod dan staging; redirect URI Supabase staging sudah terdaftar, JS origin hanya `https://marketiv.id`.

**Catatan lain:** workflow GitHub "Backup Supabase" mem-backup Supabase **produksi**, bukan staging. Akun admin staging belum ada (lihat [runbook §9.6](./runbook/netlify-hosting.md#96-akun-uji-staging-sintetis)). Netlify Free 300 credits/bulan: situs staging baru menambah beban; matikan Deploy Previews situs itu bila belum.

## Checklist cutover (Fase 10) — context **Production**

Isi di UI Netlify, context **Production** saja, untuk masing-masing site. **Saat ini env Production masih berisi nilai Appwrite lama dan harus DIGANTI** ke Supabase prod + Midtrans production sebelum build produksi (`NEXT_PUBLIC_*` ditanam saat build). **Kunci Midtrans production lama bocor di screenshot: rotasi dulu**, jangan isi ulang kunci lama:

**`marketiv-production` (app user)**
- [ ] `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` — project Supabase **produksi**
- [ ] `SUPABASE_SERVICE_ROLE_KEY` (secret) — project produksi
- [ ] `MIDTRANS_SERVER_KEY` (secret), `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` — key **production hasil rotasi** (bukan kunci lama yang bocor)
- [ ] `MIDTRANS_IS_PRODUCTION=true`, `NEXT_PUBLIC_MIDTRANS_ENV=production`
- [ ] `NEXT_PUBLIC_APP_ENV=production`, `NEXT_PUBLIC_ADMIN_APP_URL`, `NEXT_PUBLIC_USE_MOCK_DATA=false`
- [ ] Kredensial AI (minimal satu penyedia)
- [ ] Variabel global Appwrite produksi **tidak bisa dibaca lagi** (akun hilang): pakai default di tabel di atas kecuali pemilik menyebut nilai lain (K6): `FEE_RATE`, `CURRENT_TOS_VERSION` (→ `NEXT_PUBLIC_CURRENT_TOS_VERSION`), `VIEW_VALIDATION_DELAY_HOURS`, `MINIMUM_WITHDRAW`, `WITHDRAWAL_ADVANCED_GUARDS_ENABLED`, `KYC_THRESHOLD`, `WITHDRAW_PER_DAY_LIMIT`, `WITHDRAW_COOLING_DAYS`
- [ ] `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH=true` hanya setelah Google OAuth aktif di Supabase produksi
- [ ] Sentry DSN/env bila dipakai

**`marketiv-admin`**
- [ ] `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (secret) — produksi
- [ ] `NEXT_PUBLIC_USER_APP_URL`, `NEXT_PUBLIC_APP_ENV=production`
- [ ] `NEXT_PUBLIC_VIEW_VALIDATION_DELAY_HOURS` = sama dengan `VIEW_VALIDATION_DELAY_HOURS` app user

Lalu (saat go-live): Midtrans production Notification URL → `https://marketiv.id/api/webhooks/midtrans`; Supabase produksi Site/Redirect URL → domain final; hapus env Appwrite usang di Fase 11. Urutan lengkap: [10-cutover.md](./10-cutover.md).

## Isu yang diketahui
1. **Periode observasi views di admin tidak membaca env.** Route admin `review-submission` memanggil RPC dengan default 72 jam; `NEXT_PUBLIC_VIEW_VALIDATION_DELAY_HOURS` hanya mengubah tampilan. Selama nilainya tetap 72 tidak berdampak. Bila diubah, perbaiki route admin agar meneruskan `p_observation_hours`.
2. **Fee rate (M-005, selesai untuk jalur uang):** `create_payment` kini membaca `private.finance_settings.fee_rate` (sumber yang sama dengan escrow dan `public.get_fee_rate()`); env `FEE_RATE` tidak lagi dipakai jalur itu. Mengubah fee cukup lewat SQL (`update private.finance_settings …`). Sisa: `src/server/creator/negotiations.ts` masih memakai env `FEE_RATE` hanya untuk tampilan komisi kreator — samakan nilainya dengan DB atau pindahkan ke `get_fee_rate()` (di luar scope M-005).
3. Env Appwrite usang masih di `netlify.toml` — hapus di Fase 11 bersama `src/lib/appwrite/**`.
