# Checklist Pemilik — Menyelesaikan Migrasi Marketiv ke Supabase

Versi 2026-12-01 · berlaku setelah Fase 8 selesai (PR #43). Sumber: `env-inventory.md`, `09-migrasi-data.md`, `10-cutover.md`, `11-cleanup.md`, `runbook/netlify-hosting.md`, `progress/fase-0*.md`, kartu Trello "🧰 Persiapan Owner".

Dokumen ini berisi **semua** aksi yang hanya bisa dikerjakan pemilik (dashboard, akun, kunci, keputusan) dari sekarang sampai migrasi selesai. Pekerjaan kode dan database dikerjakan Claude dan **tidak** perlu Anda lakukan (lihat Lampiran C).

## 0. Cara memakai dokumen ini

**Tanda:**

- <span class="r">RAHASIA</span> = nilai rahasia. Simpan di password manager, isi langsung ke dashboard. **Jangan** ditempel di chat, Trello, atau file di repo.
- <span class="p">PUBLIK</span> = boleh terlihat (masuk bundle browser atau `netlify.toml`), tetapi tetap catat di password manager supaya lengkap.
- 🧑 = Anda. 🤖 = Claude. ☐ = centang bila selesai.

**Aturan emas (berlaku untuk semua tahap):**

1. Satu password manager (Bitwarden/1Password/dll.) dengan folder "Marketiv Migrasi". Semua kunci di dokumen ini masuk ke sana **sebelum** diisi ke dashboard. Nilai rahasia Netlify tidak bisa dibaca ulang setelah disimpan.
2. Netlify context **Production** baru diisi pada **H-1** (Tahap E). Sebelum itu, isi hanya **Deploy Previews** + **Branch deploys**.
3. Jangan klik **Trigger deploy** atau **Publish deploy** di Netlify. Untuk build ulang branch, pakai **Deploys → pilih deploy terbaru → Options → Retry deploy**. Deploy produksi hanya di hari H (langkah F6).
4. Appwrite produksi **tidak boleh diubah** sebelum hari H. Sampai hari H, cukup membaca (melihat variabel, membuat API key read-only).
5. Setiap kali selesai satu tahap, kabari Claude dengan kalimat singkat, misalnya "Tahap A selesai". Nilai kunci tidak perlu (dan tidak boleh) dikirim.

## 1. Peta urutan kerja

| Tahap | Isi | Kapan | Bisa paralel dengan |
|---|---|---|---|
| A | Uji pembayaran Midtrans **sandbox** di staging + kunci AI | Sekarang | B, C |
| B | Siapkan produksi: project Supabase prod, Auth, SMTP, Google OAuth, Midtrans production | Sekarang | A, C |
| C | Bahan migrasi data: akses data Appwrite, kunci prod untuk sesi Claude, backup terenkripsi | Setelah B1 | A |
| D | Gladi resik (Claude menjalankan, Anda QA) | Setelah A, B, C | – |
| E | H-7 s.d. H-1: pengumuman, DNS, env Production, go/no-go | Setelah D lulus | – |
| F | Hari H: cutover (Anda + Claude, dalam jendela maintenance) | Tanggal yang Anda tetapkan | – |
| G | H+1 s.d. H+7: pemantauan | Setelah F | – |
| H | Bersih-bersih: H+7 dan H+30 | Setelah G | – |

Lampiran A berisi **daftar semua kunci/secret** dalam satu tabel. Lampiran B berisi daftar lengkap env Netlify per context.

---

## Tahap A — Uji Midtrans sandbox di staging (sekarang)

Tujuan: memastikan alur bayar → webhook → saldo berjalan di staging sebelum produksi. Ini prasyarat go/no-go cutover.

### A1. Ambil kunci Midtrans Sandbox

- ☐ Buka `https://dashboard.sandbox.midtrans.com` (pastikan **Environment: Sandbox** di kiri atas).
- ☐ **Settings → Access Keys**. Salin ke password manager:
  - **Server Key** (`SB-Mid-server-…`) <span class="r">RAHASIA</span>
  - **Client Key** (`SB-Mid-client-…`) <span class="p">PUBLIK</span>

### A2. Pilih dan buat satu kunci AI

Dipakai untuk AI brief campaign dan analisis caption fraud. Cukup **satu** penyedia. Rekomendasi: **Gemini** (paling sederhana).

| Pilihan | Cara mendapatkan | Env yang diisi |
|---|---|---|
| Gemini (disarankan) | `https://aistudio.google.com` → **Get API key** → Create API key | `GEMINI_API_KEY` <span class="r">RAHASIA</span> |
| OpenRouter | `https://openrouter.ai/keys` → Create key (isi saldo kredit) | `OPENROUTER_API_KEY` <span class="r">RAHASIA</span> |
| Vertex AI | Google Cloud → IAM → Service account dengan role *Vertex AI User* → Keys → JSON | `VERTEX_AI_PROJECT_ID`, `VERTEX_AI_CLIENT_EMAIL`, `VERTEX_AI_PRIVATE_KEY` <span class="r">RAHASIA</span> |

- ☐ Kunci AI tersimpan di password manager.

### A3. Isi env Netlify (non-produksi saja)

Netlify → situs → **Site configuration → Environment variables**. Untuk setiap variabel: **Add a variable** (atau **Edit** bila sudah ada) → pilih **Different value for each deploy context** → isi nilai **hanya** di **Deploy Previews** dan **Branch deploys**. Kolom **Production** dibiarkan seperti sekarang. Centang **Contains secret values** untuk yang bertanda rahasia. Scope: **All scopes**.

Situs **`marketiv-production`** (app user):

- ☐ `MIDTRANS_SERVER_KEY` = Server Key sandbox <span class="r">RAHASIA</span>
- ☐ `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` = Client Key sandbox <span class="p">PUBLIK</span>
- ☐ Kunci AI dari A2 (`GEMINI_API_KEY` atau yang dipilih) <span class="r">RAHASIA</span>
- ☐ Cek `SUPABASE_SERVICE_ROLE_KEY` **sudah ada** untuk Deploy Previews + Branch deploys (diisi 2026-11-18; kunci Supabase **staging**). Bila belum: Supabase staging → Project Settings → API Keys → `service_role`/secret key. <span class="r">RAHASIA</span>
- ☐ Opsional: `NEXT_PUBLIC_SENTRY_DSN` (Sentry → Project → Client Keys/DSN) dan `SENTRY_ENVIRONMENT=staging`.

Situs **`marketiv-admin`**:

- ☐ `SUPABASE_SERVICE_ROLE_KEY` = kunci Supabase **staging** yang sama, context Deploy Previews + Branch deploys <span class="r">RAHASIA</span>. Wajib sejak Fase 5: route `/api/admin/*` memakainya.

Env publik lain (URL Supabase, `NEXT_PUBLIC_MIDTRANS_ENV=sandbox`, dll.) **sudah diatur di `netlify.toml`**. Jangan diisi di UI karena akan tertimpa.

### A4. Arahkan notifikasi Midtrans sandbox ke staging

- ☐ Midtrans Sandbox → **Settings → Configuration**:
  - **Payment Notification URL**: `https://migrasi-supabase--marketiv-production.netlify.app/api/webhooks/midtrans`
  - **Finish / Unfinish / Error Redirect URL**: `https://migrasi-supabase--marketiv-production.netlify.app` (cadangan; app sudah mengirim URL per transaksi)
- ☐ Simpan.

### A5. Buka akses branch deploy selama uji

Branch deploy saat ini dilindungi *Netlify team login* (pengunjung tanpa login mendapat 401), sehingga notifikasi Midtrans tertolak.

- ☐ Netlify → `marketiv-production` → **Site configuration → Access & security → Visitor access** → matikan *Netlify team login* **sementara** selama uji (±1 jam).
- ☐ Setelah uji selesai, nyalakan lagi (pilihan akhir diatur di E4).

### A6. Build ulang dan uji

- ☐ Kedua situs: **Deploys** → deploy terbaru branch `migrasi-supabase` → **Options → Retry deploy**. Tunggu status *Published*.
- ☐ Kabari Claude: "A3–A6 siap". Claude memeriksa log dan data lewat MCP.
- ☐ Uji di browser (Claude tidak bisa membuka domain Netlify dari sesi cloud):
  1. Login sebagai UMKM uji staging → buat campaign → bayar top-up.
  2. Di Snap pilih **Virtual Account BCA** → salin nomor VA → bayar di `https://simulator.sandbox.midtrans.com` (menu BCA VA).
  3. Kembali ke app: status pembayaran **paid**, campaign aktif.
  4. Uji batal: buat pembayaran baru lalu batalkan sebelum dibayar → status **cancelled**.
  5. Tanyakan Claude hasil rekonsiliasi (`finance_reconciliation` harus 0 selisih).
- ☐ Kembalikan Visitor access (A5).

---

## Tahap B — Siapkan produksi (sekarang, paralel dengan A)

### B1. Buat project Supabase produksi

- ☐ `https://supabase.com/dashboard` → **New project**, di **organisasi yang sama dengan staging** (supaya konektor Supabase milik Claude bisa menjangkaunya).
  - Name: `marketiv-prod`
  - Region: **Southeast Asia (Singapore)** = `ap-southeast-1`
  - Database password: buat yang kuat → password manager <span class="r">RAHASIA</span>
  - Plan: lihat keputusan B1a.
- ☐ Setelah jadi, catat di password manager:
  - **Project ref** (contoh `abcd…`, ada di URL dashboard) <span class="p">PUBLIK</span>
  - **Project URL** `https://<ref>.supabase.co` <span class="p">PUBLIK</span>
  - **Publishable / anon key** (Project Settings → API Keys) <span class="p">PUBLIK</span>
  - **Secret / service_role key** <span class="r">RAHASIA</span>
  - **Connection string — Session pooler** (tombol **Connect** → Session pooler, port 5432; ganti `[YOUR-PASSWORD]`) <span class="r">RAHASIA</span>
- ☐ Kirim **project ref** (bukan kunci) ke Claude. 🤖 Claude menerapkan semua migration (0001 dst.), bucket, policy, dan job `pg_cron`, lalu menjalankan `get_advisors`.

**B1a. Keputusan plan (Anda):**

- ☐ **Free**: tanpa backup otomatis (diganti backup GitHub Actions di C3), project di-pause bila tidak aktif 7 hari, maksimal 2 project aktif. Periksa juga ketentuan Free untuk pemakaian komersial.
- ☐ **Pro** (berbayar per bulan): backup harian otomatis, opsi PITR, tidak di-pause. `11-cleanup.md` meminta "backup harian dan PITR aktif di prod"; itu hanya mungkin di Pro.

### B2. Pengaturan Auth Supabase produksi

Mengulang pengaturan staging (`progress/fase-04.md`, Aksi pemilik A).

- ☐ **Authentication → Sign In / Providers → Email**:
  - Confirm email **OFF**
  - Secure email change **ON**
  - Minimum password length **8**
  - Email OTP expiration **900** detik
  - Email OTP length **6**
- ☐ **Authentication → URL Configuration**:
  - Site URL: `https://marketiv.id`
  - Redirect URLs:
    - `https://marketiv.id/**`
    - `https://www.marketiv.id/**`
    - `https://admin.marketiv.id/**`
    - `https://marketiv-production.netlify.app/**` (untuk uji sebelum DNS pindah; hapus di Tahap H)
- ☐ **Authentication → Emails → Templates**: tempel isi file repo (mode source/HTML):

  | Template | Subject | File |
  |---|---|---|
  | Confirm signup | Kode konfirmasi email Marketiv | `supabase/templates/confirmation.html` |
  | Magic Link | Kode verifikasi Marketiv | `supabase/templates/magic_link.html` |
  | Reset Password | Kode reset password Marketiv | `supabase/templates/recovery.html` |
  | Change Email Address | Konfirmasi perubahan email Marketiv | `supabase/templates/email_change.html` |

- ☐ **Authentication → Rate Limits**: "Sign-ups and sign-ins" dan "Token verifications" = **100 per 5 menit**. Semua permintaan datang dari IP server Netlify yang sama.

### B3. SMTP produksi (email OTP, reset password)

SMTP bawaan Supabase hanya mengirim ke anggota tim, 2 email/jam. Wajib memakai penyedia sendiri.

- ☐ Pilih penyedia dengan kuota gratis (mis. **Resend**, **Brevo**, atau **Amazon SES**) dan buat akun.
- ☐ Tambahkan domain `marketiv.id` di penyedia. Penyedia memberi record DNS: SPF (TXT), DKIM (TXT/CNAME), kadang return-path.
- ☐ Tambahkan record itu di **Appwrite Console → Domains → marketiv.id** (DNS `marketiv.id` saat ini dikelola Appwrite).
  - **SPF harus satu record TXT saja.** Bila sudah ada `v=spf1 …`, gabungkan `include:` penyedia ke record yang sama, jangan membuat record kedua.
  - Bila belum ada DMARC: tambah TXT `_dmarc` = `v=DMARC1; p=none; rua=mailto:<email-anda>`.
  - Jangan mengubah MX yang sudah ada.
- ☐ Tunggu status domain *verified* di penyedia.
- ☐ Supabase prod → **Authentication → Emails → SMTP Settings** → Enable custom SMTP:
  - Host, Port (465/587), Username dari penyedia
  - Password / API key SMTP <span class="r">RAHASIA</span>
  - Sender email `no-reply@marketiv.id`, Sender name `Marketiv`
- ☐ Uji: buat user uji di prod (Authentication → Users → Add user, centang auto-confirm) lalu kirim reset password dari dashboard. Email harus masuk inbox (bukan spam). Hapus user uji setelahnya.

### B4. Google OAuth (WAJIB: 2 user produksi login dengan Google)

- ☐ `https://console.cloud.google.com` → buat/pilih project "Marketiv".
- ☐ **APIs & Services → OAuth consent screen**:
  - User type: External
  - App name: Marketiv; support email; logo opsional
  - Authorized domain: `marketiv.id`
  - Scopes: `openid`, `email`, `profile`
  - **Publish app** ke status *In production* (bila masih *Testing*, hanya akun test yang bisa login)
- ☐ **Credentials → Create credentials → OAuth client ID → Web application**:
  - Authorized JavaScript origins: `https://marketiv.id`
  - Authorized redirect URIs:
    - `https://<ref-prod>.supabase.co/auth/v1/callback`
    - `https://zwrzwkesaetzbnajjxqc.supabase.co/auth/v1/callback` (staging, supaya bisa diuji sebelum cutover)
- ☐ Simpan **Client ID** <span class="p">PUBLIK</span> dan **Client Secret** <span class="r">RAHASIA</span>.
- ☐ Supabase **prod** → Authentication → Sign In / Providers → **Google** → Enable → isi Client ID + Secret → Save.
- ☐ Supabase **staging** → lakukan hal yang sama. Kabari Claude → 🤖 Claude menyalakan `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH=true` di `netlify.toml` context `migrasi-supabase` agar tombol Google bisa diuji di staging.

### B5. Midtrans production

- ☐ `https://dashboard.midtrans.com` → **Environment: Production** (akun merchant harus sudah aktif/disetujui Midtrans).
- ☐ **Settings → Access Keys** → simpan:
  - **Server Key** (`Mid-server-…`) <span class="r">RAHASIA</span>
  - **Client Key** (`Mid-client-…`) <span class="p">PUBLIK</span>
- ☐ **Settings → Configuration** → **catat nilai Payment Notification URL saat ini** (mengarah ke Appwrite) ke password manager. Ini bahan rollback. **Jangan diubah** sampai hari H (F8).
- ☐ Jangan masukkan kunci production ke Netlify sebelum H-1.

### B6. Catat konfigurasi bisnis dari Appwrite produksi (hanya membaca)

- ☐ Appwrite Console → project produksi → **Functions → Settings → Global variables** (atau Variables per function). Catat nilai berikut bila ada:
  - `FEE_RATE`
  - `CURRENT_TOS_VERSION`
  - `VIEW_VALIDATION_DELAY_HOURS`
  - `MINIMUM_WITHDRAW`
  - `WITHDRAWAL_ADVANCED_GUARDS_ENABLED`
  - `KYC_THRESHOLD`
  - `WITHDRAW_PER_DAY_LIMIT`
  - `WITHDRAW_COOLING_DAYS`
- ☐ Nilai-nilai ini **tidak rahasia**: kirim ke Claude. 🤖 Claude menyamakan `private.finance_settings` di DB dan menyiapkan daftar env Production (E5).
- ☐ Jangan menyalin kunci Midtrans/API key dari sana. Kunci baru diambil dari dashboard masing-masing (B5).

---

## Tahap C — Bahan migrasi data & backup (setelah B1)

### C1. Kunci Appwrite produksi (read-only) di environment sesi Claude

Environment cloud Claude ("Kasa") sudah berisi `APPWRITE_API_KEY`, `APPWRITE_ENDPOINT`, `APPWRITE_PROJECT_ID`, `APPWRITE_DATABASE_ID`.

- ☐ Pastikan `APPWRITE_API_KEY` adalah kunci project **produksi** dengan scope **baca saja**:
  - `users.read`
  - `databases.read`
  - `tables.read` / `collections.read`
  - `rows.read` / `documents.read`
  - `buckets.read`
  - `files.read`

  Tanpa scope `*.write`.
- ☐ Bila belum sesuai: Appwrite Console → project produksi → **Overview → Integrations → API keys → Create API key** → pilih scope di atas, expiry ±60 hari → simpan nilainya <span class="r">RAHASIA</span> → ganti nilai `APPWRITE_API_KEY` di pengaturan environment (claude.ai → Code → pilih environment "Kasa" → Environment variables).

### C2. Kunci Supabase prod untuk sesi Claude

Tambahkan di environment "Kasa" (tempat yang sama dengan C1):

| Nama | Nilai | Jenis |
|---|---|---|
| `SUPABASE_PROD_URL` | `https://<ref-prod>.supabase.co` | <span class="p">PUBLIK</span> |
| `SUPABASE_PROD_SERVICE_ROLE_KEY` | secret key prod (B1) | <span class="r">RAHASIA</span> |
| `SUPABASE_PROD_DB_URL` | connection string Session pooler prod (B1) | <span class="r">RAHASIA</span> |
| `SUPABASE_STAGING_DB_URL` | connection string Session pooler **staging** (Supabase staging → Connect) | <span class="r">RAHASIA</span> |

- ☐ Keempat variabel ditambahkan. Nama sengaja memakai `PROD`/`STAGING` supaya skrip tidak pernah menulis ke prod tanpa disengaja. `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` yang sudah ada tetap milik **staging**.
- ☐ Mulai sesi Claude **baru** setelah menambah variabel (variabel baru terbaca saat sesi dimulai).
- Semua kunci ini dihapus kembali di Tahap H (H2).

### C3. Backup harian terenkripsi (pengganti backup otomatis Supabase Free)

Repo `marketiv-id/marketiv-web` publik, jadi dump **wajib** dienkripsi sebelum diunggah sebagai artifact.

- ☐ Pasang `age` di laptop Anda:
  - macOS: `brew install age`
  - Ubuntu/Debian: `sudo apt install age`
  - Windows: `winget install FiloSottile.age`
- ☐ Buat pasangan kunci: `age-keygen -o marketiv-backup-key.txt`. Terminal menampilkan `Public key: age1…`.
  - File `marketiv-backup-key.txt` = **private key** <span class="r">RAHASIA</span>. Simpan di password manager + satu salinan offline (USB). **Hilang = semua backup tidak bisa dibuka.** Jangan upload ke GitHub/chat.
  - `age1…` = public key <span class="p">PUBLIK</span>.
- ☐ GitHub → repo `marketiv-id/marketiv-web` → **Settings → Secrets and variables → Actions → New repository secret**:
  - `SUPABASE_PROD_DB_URL` = connection string Session pooler prod <span class="r">RAHASIA</span>
  - `BACKUP_AGE_RECIPIENT` = public key `age1…`
- ☐ Kabari Claude. 🤖 Claude membuat workflow terjadwal: `pg_dump` → `age` → artifact, retensi 30 hari.
- ☐ Uji buka backup (sekali, sebelum cutover): GitHub → **Actions** → run backup terakhir → unduh artifact →
  ```bash
  age -d -i marketiv-backup-key.txt -o backup.sql.gz backup.sql.gz.age
  gunzip -t backup.sql.gz && echo OK
  ```
  Kabari Claude bila "OK". Hapus file hasil dekripsi setelahnya (berisi data user).

### C4. Keputusan yang perlu Anda berikan ke Claude

- ☐ Plan Supabase prod (B1a).
- ☐ Tanggal dan jam jendela maintenance (usulan: malam hari kerja, mis. 22.00–02.00 WIB). Durasi final = durasi gladi × 1,5 (dihitung setelah Tahap D).
- ☐ Siapa yang hadir di hari H selain Anda (opsional) dan kanal komunikasi darurat.
- ☐ Kanal pengumuman ke user: email, WhatsApp, Instagram, dan/atau banner di app.

---

## Tahap D — Gladi resik (setelah A, B, C)

🤖 Claude membuat skrip migrasi (export Appwrite, import user dengan password lama, transform-load, copy file, rekonsiliasi) dan menjalankan **gladi 1** dan **gladi 2** ke Supabase **staging** memakai salinan data produksi terbaru.

Selama gladi, staging berisi **data user asli**:

- ☐ Pastikan Visitor access (team login) **aktif** di branch deploy.
- ☐ Jangan membagikan URL staging ke luar tim.

Setelah Claude melaporkan "rekonsiliasi 0 selisih", lakukan QA di `https://migrasi-supabase--marketiv-production.netlify.app` dan `https://migrasi-supabase--marketiv-admin.netlify.app`:

- ☐ Login akun UMKM asli Anda dengan **password lama** (yang dipakai di Appwrite).
- ☐ Login akun kreator asli dengan password lama.
- ☐ Login admin dengan akun admin asli.
- ☐ Login dengan **Google** memakai salah satu akun Google lama (setelah B4).
- ☐ Saldo wallet beberapa kreator sama dengan di Appwrite.
- ☐ Gambar profil, logo, thumbnail campaign, dan file deliverable tampil.
- ☐ Riwayat chat dan notifikasi tampil; kirim pesan baru → muncul realtime di akun lawan.
- ☐ Antrean admin (submission, deliverable, withdrawal) berisi data.
- ☐ Lupa password → email OTP masuk (dari SMTP staging).
- ☐ Setujui durasi jendela maintenance yang diusulkan Claude.
- ☐ Setelah QA, kabari Claude. 🤖 Claude mengosongkan data user asli dari staging (atau mengembalikannya ke data uji).

---

## Tahap E — H-7 sampai H-1

### E1. Pengumuman maintenance (paling lambat H-3)

- ☐ Kirim ke semua user lewat kanal C4. Isi minimal:
  - Tanggal, jam mulai–selesai (WIB), perkiraan durasi.
  - Selama maintenance app tidak bisa diakses (login, pembayaran, penarikan, chat).
  - Selesaikan pembayaran yang tertunda dan ajukan penarikan **sebelum** H-1.
  - **Password tetap sama**, tetapi semua user harus **login ulang** setelah maintenance.
  - Kontak bantuan.
- ☐ (Opsional) Banner di app lama mulai H-3.

### E2. Bekukan operasi keuangan (H-2 s.d. H-1)

- ☐ Di admin lama: proses tuntas semua withdrawal `requested`/`processing`. Mulai H-1, jangan menyetujui withdrawal baru.
- ☐ Pastikan tidak ada escrow berstatus `releasing`. Claude bisa memeriksa lewat API key read-only.

### E3. Catat DNS lama (H-1)

- ☐ Appwrite Console → **Domains → marketiv.id** → screenshot/salin **semua** record ke password manager: apex `@`, `www`, `admin`, `api`, `api-admin`, `api-staging`, `staging`, MX, TXT (SPF, verifikasi), DKIM, `_dmarc`, CAA.
- ☐ Turunkan TTL record `@`, `www`, `admin` ke **300** detik (bila Appwrite DNS mengizinkan).

### E4. Netlify: domain dan Visitor access (H-1)

- ☐ `marketiv-production` → **Domain management → Add a domain** → `marketiv.id` → jadikan primary (tambahkan juga `www.marketiv.id`). Status *Awaiting External DNS* = normal.
- ☐ `marketiv-admin` → Add a domain → `admin.marketiv.id` → primary.
- ☐ Kedua situs → **Visitor access** → *Netlify team login* berlaku untuk **non-production deploys only**. Produksi harus bisa dibuka publik; preview/branch tetap terlindungi.

### E5. Isi env Netlify **Production** (H-1)

Netlify → situs → Environment variables → Edit/Add → isi kolom **Production** saja. Daftar lengkap ada di Lampiran B.

- ☐ Situs `marketiv-production`: semua baris Lampiran B bagian B1.
- ☐ Situs `marketiv-admin`: semua baris Lampiran B bagian B2.
- ☐ Mengisi env tidak mengubah situs yang sedang live. Situs live masih Appwrite Sites, dan env baru berlaku saat deploy produksi di F6.

### E6. Go/no-go H-1 (Anda memutuskan, Claude menyiapkan bukti)

- ☐ Dua gladi resik dengan rekonsiliasi **0 selisih**.
- ☐ Uji Midtrans sandbox (Tahap A) lulus.
- ☐ Supabase prod: migration lengkap, `get_advisors` bersih, SMTP + template + redirect URL + Google OAuth terpasang.
- ☐ Backup harian berjalan dan uji buka backup (C3) **OK**.
- ☐ Env Production kedua situs terisi (E5).
- ☐ Pengumuman terkirim ≥ H-3.
- ☐ Tidak ada withdrawal `processing` / escrow `releasing`.
- ☐ Nilai Payment Notification URL lama Midtrans production dan record DNS lama sudah dicatat (rollback).
- ☐ Keputusan: **GO** / **TUNDA**.

---

## Tahap F — Hari H (cutover)

Siapkan: laptop, password manager terbuka, sesi Claude aktif, akses ke Appwrite Console, Netlify, Supabase, Midtrans, GitHub, dan registrar/DNS. Claude akan memberi aba-aba per langkah. Runbook final dengan perintah persis ada di `10-cutover.md` (diperbarui Claude di Fase 9).

| # | Langkah | Siapa |
|---|---|---|
| F1 | Aktifkan mode maintenance di app lama (cara pastinya disiapkan Claude di runbook final) | 🧑 |
| F2 | **Freeze tulis**: Appwrite Console prod → Functions → setiap function (termasuk yang terjadwal) → Settings → **nonaktifkan**. Catat daftar function yang dimatikan. Cek tab Executions: tidak ada yang berjalan | 🧑 |
| F3 | Export data + file Appwrite produksi | 🤖 |
| F4 | Import user → transform-load → copy file ke Supabase prod | 🤖 |
| F5 | Rekonsiliasi → laporan. **Anda memutuskan GO / NO-GO.** Satu selisih saja = NO-GO → rollback A | 🤖 → 🧑 |
| F6 | Deploy produksi: merge PR rilis ke branch `production` (disiapkan Claude) → Netlify membangun dan mem-publish kedua situs (±2 × 15 kredit). Tunggu *Published* | 🧑 |
| F7 | DNS di Appwrite Console → Domains → marketiv.id: ganti `@` → A `75.2.60.5`; `www` → CNAME `marketiv-production.netlify.app`; `admin` → CNAME `marketiv-admin.netlify.app`. Hapus record lama dengan nama yang sama. **Jangan sentuh** `api*`, MX, TXT/SPF, DKIM, DMARC. Bila ada CAA, izinkan `letsencrypt.org`. Tunggu sertifikat HTTPS Netlify aktif → nyalakan **Force HTTPS** | 🧑 |
| F8 | Midtrans **production** → Settings → Configuration → Payment Notification URL = `https://marketiv.id/api/webhooks/midtrans`; Finish/Unfinish/Error Redirect URL = `https://marketiv.id` | 🧑 |
| F9 | Smoke test (daftar di bawah) | 🧑 + 🤖 |
| F10 | Matikan maintenance / umumkan selesai. Pantau 2 jam: Sentry, Netlify → Logs → Functions, Supabase → Logs | 🧑 + 🤖 |

**Smoke test F9:**

- ☐ Login UMKM, kreator, admin (password lama) dan login Google.
- ☐ Dashboard tiap role tampil dengan data benar.
- ☐ Chat realtime dua arah.
- ☐ Upload file (avatar/brief).
- ☐ **Transaksi nyata kecil** (mis. top-up Rp10.000 dengan e-wallet/VA) → status *paid* → batalkan campaign/refund → saldo dan ledger cocok (Claude cek `finance_reconciliation`).
- ☐ Lupa password → email masuk.
- ☐ Claude menjalankan job terjadwal sekali secara manual dan mengecek hasilnya.

**Rollback:**

- **A — sebelum F10** (belum ada data baru di Supabase):
  1. Kembalikan record DNS dari catatan E3.
  2. Nyalakan lagi Appwrite Functions dari daftar F2.
  3. Kembalikan Midtrans Notification URL dari catatan B5.
  4. Matikan maintenance.

  Tidak ada data hilang.
- **B — setelah dibuka** (sudah ada data baru): hanya untuk masalah fatal dalam 24 jam pertama. Butuh sinkron ulang manual dari Supabase ke Appwrite. Putuskan bersama Claude.

Project Appwrite tetap ada dalam kondisi **read-only 30 hari**.

---

## Tahap G — H+1 sampai H+7

- ☐ Setiap hari minta Claude menjalankan `finance_reconciliation` (harus 0 selisih). Bisa dijadwalkan otomatis bila Anda minta.
- ☐ Pantau keluhan login. Gagal login massal biasanya berarti masalah impor hash password: segera kabari Claude.
- ☐ Midtrans production → Transactions: setiap transaksi *settlement* juga *paid* di app. Cek juga **Settings → Notification history**: tidak ada notifikasi gagal.
- ☐ GitHub → Actions: workflow backup harian hijau setiap hari.
- ☐ Netlify → Team → **Usage**: catat pemakaian kredit 7 hari pertama dan kirim angkanya ke Claude.
- ☐ Sentry: tidak ada error baru yang berulang.

---

## Tahap H — Bersih-bersih

### H1. Setelah stabil 7 hari (H+7)

- ☐ Appwrite Console → **Sites**: hapus/stop situs lama (user + admin, staging + prod). **Jangan** hapus project atau domain API dulu.
- ☐ Hostinger hPanel → Websites: hapus situs Node.js lama (`marketiv.id`, `staging.marketiv.id`, `finance.marketiv.id`) bila memang tidak dipakai.
- ☐ Review dan merge PR bersih-bersih kode dari Claude (hapus Appwrite dari kode, `netlify.toml`, dokumentasi, agent).
- ☐ Setelah PR itu ter-deploy: Netlify kedua situs → hapus env usang `NEXT_PUBLIC_APPWRITE_*` (semua context) dan `CRON_SECRET` bila ada.
- ☐ Supabase prod → Authentication → URL Configuration: hapus redirect `https://marketiv-production.netlify.app/**`.

### H2. Pindahkan nameserver `marketiv.id` keluar dari Appwrite (WAJIB sebelum Appwrite dihapus)

DNS `marketiv.id` saat ini dikelola Appwrite (`ns1/ns2.appwrite.zone`). Bila project/org Appwrite dihapus sebelum nameserver pindah, **website dan email ikut mati**. Bisa dikerjakan kapan saja setelah cutover stabil.

- ☐ Pilih tujuan DNS. Disarankan **Netlify DNS**: Netlify → Domains → Add domain → `marketiv.id` → *Set up Netlify DNS*.
- ☐ Buat ulang **semua** record non-Netlify dari catatan E3 di zona baru: MX, SPF, DKIM, `_dmarc`, TXT verifikasi (Google, penyedia SMTP, dll.), CAA, dan subdomain lain yang masih dipakai. Record `@`, `www`, `admin` diatur otomatis oleh Netlify.
- ☐ Hostinger hPanel → **Domains → marketiv.id → DNS / Nameservers** → ganti ke 4 nameserver Netlify.
- ☐ Tunggu propagasi 24–48 jam. Uji: website, admin, kirim/terima email, email OTP Supabase.
- ☐ Kabari Claude untuk verifikasi.

### H3. Setelah 30 hari read-only (H+30)

- ☐ Minta Claude mengambil **export arsip terakhir** Appwrite. Hasilnya dienkripsi dengan public key `age` Anda, lalu Anda simpan di penyimpanan pribadi.
- ☐ Appwrite Console → project **produksi** dan **staging** → Settings → **Delete project**. Lalu revoke API key yang tersisa dan turunkan/akhiri langganan org Appwrite.
- ☐ Hapus dump migrasi yang berisi PII di mana pun berada (laptop, unduhan). Simpan hanya arsip terenkripsi bila perlu.
- ☐ Environment cloud Claude "Kasa": hapus `APPWRITE_*`, `SUPABASE_PROD_SERVICE_ROLE_KEY`, `SUPABASE_PROD_DB_URL`, `SUPABASE_STAGING_DB_URL`, `SPIKE_TEST_EMAIL`, `SPIKE_TEST_PASSWORD`, `AUTOMATION_TOKEN*`.
- ☐ **Rotasi** secret key Supabase prod (Project Settings → API Keys → roll / buat secret key baru) karena pernah berada di environment sesi. Perbarui `SUPABASE_SERVICE_ROLE_KEY` Production di **kedua** situs Netlify → Retry deploy.
- ☐ Bila memilih plan Pro: pastikan backup harian aktif (dan PITR bila diambil).
- ☐ Tandai kartu Trello selesai dan arsipkan board.

---

## Lampiran A — Daftar semua kunci & kredensial

| # | Kunci | Jenis | Ambil dari | Simpan/isi ke | Tahap |
|---|---|---|---|---|---|
| 1 | Midtrans Sandbox Server Key `SB-Mid-server-…` | <span class="r">RAHASIA</span> | dashboard.sandbox.midtrans.com → Settings → Access Keys | Netlify user: `MIDTRANS_SERVER_KEY` (Previews + Branch) | A |
| 2 | Midtrans Sandbox Client Key `SB-Mid-client-…` | <span class="p">PUBLIK</span> | sama | Netlify user: `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` (Previews + Branch) | A |
| 3 | Kunci AI (Gemini/OpenRouter/Vertex) | <span class="r">RAHASIA</span> | aistudio.google.com / openrouter.ai / GCP | Netlify user: `GEMINI_API_KEY` dll. (non-prod di A, Production di E5) | A, E |
| 4 | Supabase **staging** secret/service_role key | <span class="r">RAHASIA</span> | Supabase staging → API Keys | Netlify user + admin: `SUPABASE_SERVICE_ROLE_KEY` (Previews + Branch) | A |
| 5 | Supabase prod DB password | <span class="r">RAHASIA</span> | dibuat saat B1 | password manager saja | B |
| 6 | Supabase prod URL + publishable/anon key | <span class="p">PUBLIK</span> | Supabase prod → API Keys | Netlify Production kedua situs; env Kasa `SUPABASE_PROD_URL` | B, C, E |
| 7 | Supabase prod secret/service_role key | <span class="r">RAHASIA</span> | sama | Netlify Production kedua situs; env Kasa `SUPABASE_PROD_SERVICE_ROLE_KEY` | C, E |
| 8 | Supabase prod Session pooler connection string | <span class="r">RAHASIA</span> | Supabase prod → Connect | env Kasa `SUPABASE_PROD_DB_URL`; GitHub secret `SUPABASE_PROD_DB_URL` | C |
| 9 | Supabase staging Session pooler connection string | <span class="r">RAHASIA</span> | Supabase staging → Connect | env Kasa `SUPABASE_STAGING_DB_URL` | C |
| 10 | SMTP produksi (host, user, password/API key) | <span class="r">RAHASIA</span> (password) | penyedia SMTP | Supabase prod → SMTP Settings | B |
| 11 | Record DNS SPF/DKIM/DMARC penyedia SMTP | <span class="p">PUBLIK</span> | penyedia SMTP | Appwrite Console → Domains (nanti zona DNS baru) | B, H |
| 12 | Google OAuth Client ID | <span class="p">PUBLIK</span> | Google Cloud → Credentials | Supabase prod + staging → Providers → Google | B |
| 13 | Google OAuth Client Secret | <span class="r">RAHASIA</span> | sama | Supabase prod + staging → Providers → Google | B |
| 14 | Midtrans **production** Server Key `Mid-server-…` | <span class="r">RAHASIA</span> | dashboard.midtrans.com (Production) | Netlify user Production: `MIDTRANS_SERVER_KEY` | B → E |
| 15 | Midtrans **production** Client Key `Mid-client-…` | <span class="p">PUBLIK</span> | sama | Netlify user Production: `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` | B → E |
| 16 | Appwrite prod API key (read-only) | <span class="r">RAHASIA</span> | Appwrite Console prod → API keys | env Kasa `APPWRITE_API_KEY` | C |
| 17 | Kunci privat `age` (backup) | <span class="r">RAHASIA</span> | `age-keygen` di laptop | password manager + salinan offline **saja** | C |
| 18 | Kunci publik `age1…` | <span class="p">PUBLIK</span> | output `age-keygen` | GitHub secret `BACKUP_AGE_RECIPIENT` | C |
| 19 | Sentry DSN (opsional) | <span class="p">PUBLIK</span> | Sentry → Client Keys | Netlify `NEXT_PUBLIC_SENTRY_DSN` | A, E |

**Catatan rekaman (bukan kunci, tetapi wajib dicatat):**

- Nilai lama Payment Notification URL Midtrans production (B5).
- Semua record DNS lama (E3).
- Daftar Appwrite Function yang dimatikan (F2).
- Nilai variabel bisnis Appwrite (B6).

**Tidak diperlukan lagi** (abaikan instruksi lama yang menyebutnya):

- `CRON_SECRET`: semua job terjadwal sudah berjalan di `pg_cron`.
- Web Platform Appwrite untuk host Netlify.
- Custom domain API Appwrite staging (`api-staging.*`).
- Domain `staging.marketiv.id` (opsional; branch deploy `migrasi-supabase--*.netlify.app` sudah cukup untuk staging).

## Lampiran B — Env Netlify context **Production** (diisi H-1, E5)

### B1. Situs `marketiv-production` (app user)

| Env | Nilai | Jenis |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<ref-prod>.supabase.co` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | publishable/anon key prod | <span class="p">PUBLIK</span> |
| `SUPABASE_SERVICE_ROLE_KEY` | secret key prod | <span class="r">RAHASIA</span> |
| `MIDTRANS_SERVER_KEY` | `Mid-server-…` production | <span class="r">RAHASIA</span> |
| `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` | `Mid-client-…` production | <span class="p">PUBLIK</span> |
| `MIDTRANS_IS_PRODUCTION` | `true` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_MIDTRANS_ENV` | `production` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_APP_ENV` | `production` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_USE_MOCK_DATA` | `false` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_ADMIN_APP_URL` | `https://admin.marketiv.id` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH` | `true` (setelah B4 selesai) | <span class="p">PUBLIK</span> |
| `GEMINI_API_KEY` (atau `OPENROUTER_API_KEY` / trio `VERTEX_AI_*`) | kunci AI | <span class="r">RAHASIA</span> |
| `FEE_RATE` | nilai dari B6 (default `0.02`) | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_CURRENT_TOS_VERSION` | nilai `CURRENT_TOS_VERSION` dari B6 (default `v3.1`) | <span class="p">PUBLIK</span> |
| `VIEW_VALIDATION_DELAY_HOURS` | dari B6 (default `72`) | <span class="p">PUBLIK</span> |
| `MINIMUM_WITHDRAW` | dari B6 (default `50000`) | <span class="p">PUBLIK</span> |
| `WITHDRAWAL_ADVANCED_GUARDS_ENABLED` | dari B6 (default `false`) | <span class="p">PUBLIK</span> |
| `KYC_THRESHOLD`, `WITHDRAW_PER_DAY_LIMIT`, `WITHDRAW_COOLING_DAYS` | dari B6 (default `5000000`, `3`, `3`) | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ENVIRONMENT` | opsional; `production` | <span class="p">PUBLIK</span> |

Variabel B6 yang nilainya sama dengan default boleh tidak diisi.

### B2. Situs `marketiv-admin`

| Env | Nilai | Jenis |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<ref-prod>.supabase.co` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | publishable/anon key prod | <span class="p">PUBLIK</span> |
| `SUPABASE_SERVICE_ROLE_KEY` | secret key prod | <span class="r">RAHASIA</span> |
| `NEXT_PUBLIC_USER_APP_URL` | `https://marketiv.id` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_APP_ENV` | `production` | <span class="p">PUBLIK</span> |
| `NEXT_PUBLIC_VIEW_VALIDATION_DELAY_HOURS` | sama dengan `VIEW_VALIDATION_DELAY_HOURS` situs user | <span class="p">PUBLIK</span> |

### B3. Non-produksi (sudah/akan diisi di Tahap A)

| Situs | Env (Deploy Previews + Branch deploys) |
|---|---|
| `marketiv-production` | `SUPABASE_SERVICE_ROLE_KEY` (staging), `MIDTRANS_SERVER_KEY` (sandbox), `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` (sandbox), kunci AI, opsional Sentry |
| `marketiv-admin` | `SUPABASE_SERVICE_ROLE_KEY` (staging) |

Semua env publik non-produksi lainnya ada di `netlify.toml` / `admin/netlify.toml` dan dikelola Claude.

## Lampiran C — Yang dikerjakan Claude (tidak perlu Anda lakukan)

- Menerapkan migration database, bucket, policy, dan job `pg_cron` ke Supabase prod; `get_advisors` sebelum dan sesudah cutover.
- Menyamakan `private.finance_settings` dengan nilai bisnis dari B6.
- Membuat dan menguji skrip Fase 9 (export, import user, transform-load, copy file, rekonsiliasi) dan menjalankan dua gladi resik.
- Membuat workflow backup harian terenkripsi di GitHub Actions.
- Memperbarui `netlify.toml`, runbook final `10-cutover.md`, dan menyiapkan PR rilis ke `production`.
- Menjalankan export/import/rekonsiliasi di hari H dan memantau log.
- Rekonsiliasi harian H+1..H+7.
- PR bersih-bersih Fase 11 (hapus kode/dokumen/agent Appwrite).
- Memperbarui Trello setiap tahap.

**Isu terbuka yang sudah tercatat** (tidak memblokir, diputuskan bersama nanti):

- Periode observasi views di admin belum membaca env.
- Dua sumber fee rate (`FEE_RATE` env vs DB).
- Belum ada UI admin untuk suspend/KYC/banding.
- Pembayaran *pending* tanpa kedaluwarsa.
- Push notification FCM belum dimigrasi.
