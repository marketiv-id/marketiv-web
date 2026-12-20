# Runbook — Hosting Netlify (Fase 1)

Runbook ini dipakai untuk memindahkan hosting app user dan admin dari Appwrite Sites ke Netlify Free, **tanpa** mengubah backend (tetap Appwrite sampai Fase 10). Isinya: peta situs, aturan rilis hemat kredit, daftar env, langkah pindah domain (staging dulu, lalu prod), daftar Web Platform Appwrite, verifikasi `after()`, dan smoke test.

> **Status 2026-12-18.** Runbook ini adalah riwayat Fase 1 (Appwrite masih backend) dengan bagian DNS/domain yang sudah dikoreksi. Kenyataan sekarang: nameserver `marketiv.id` = **Hostinger** (`pixel.dns-parking.com`, `byte.dns-parking.com`); record diedit di **hPanel Hostinger > Domains > DNS**, **bukan** Appwrite Console. Akun Appwrite prod hilang, jadi semua langkah Appwrite (Web Platform, custom domain API, Appwrite Sites) tidak berlaku. Situs LAMA Next.js masih live di `marketiv.id`/`www` (Hostinger hcdn, sertifikat kedaluwarsa 2026-10-28); `staging.marketiv.id` dan `finance.marketiv.id` juga masih di hosting lama dan tetap ke sana kecuali pemilik memutuskan lain. Kedua site Netlify belum punya domain kustom. Urutan go-live yang berlaku: [../10-cutover.md](../10-cutover.md) (snapshot zona 20 record di §6 dokumen itu).

> **Pembaruan 2026-12-20 (staging).** Bagian staging di atas dan di bawah sudah usang: `staging.marketiv.id` kini dilayani situs Netlify **baru** `marketiv-staging` (bukan hosting lama Hostinger), dan rencana `staging.admin.marketiv.id` (branch subdomain) **tidak dijalankan**. Admin staging memakai URL Netlify tanpa domain kustom. Keadaan terkini dan alasannya: [§9](#9-lingkungan-staging-keadaan-2026-12-20). Setelah cutover 2026-12-18, domain kustom produksi (`marketiv.id`, `www`, `admin`) sudah terpasang di kedua situs produksi ([../progress/fase-10.md](../progress/fase-10.md)); kalimat "kedua site belum punya domain kustom" di atas adalah kondisi sebelum cutover.

Keputusan pemilik 2026-11-08 (**digantikan 2026-12-20**, lihat [§9](#9-lingkungan-staging-keadaan-2026-12-20)): domain staging memakai **branch subdomain Netlify** di bawah `marketiv.id` (`staging.marketiv.id` dan `staging.admin.marketiv.id`), bukan `marketiv-dev.my.id`. Alasan awalnya ada di [§4](#4-kenapa-staging-pindah-ke-stagingmarketivid); rencana itu tidak bisa dijalankan di plan Free dan diganti situs terpisah `marketiv-staging`.

---

## 1. Peta situs

| | Situs user | Situs admin |
|---|---|---|
| Nama project Netlify | `marketiv-production` (nama `marketiv-web` sudah dipakai orang lain) | `marketiv-admin` |
| Site ID | `95d13aa2-e50b-4455-8331-1daf57602f2c` | `80afc8f2-8792-48f8-b941-c1786bea00d9` |
| Tim | `marketiv-marketiv` (plan Free) | sama |
| Base directory | `/` | `admin` |
| Config | [`netlify.toml`](../../../netlify.toml) | [`admin/netlify.toml`](../../../admin/netlify.toml) |
| Production branch | `production` | `production` |
| Branch deploy | `staging`, `migrasi-supabase` | `staging`, `migrasi-supabase` |
| URL Netlify | `marketiv-production.netlify.app` | `marketiv-admin.netlify.app` |
| URL branch | `staging--marketiv-production.netlify.app`, `migrasi-supabase--marketiv-production.netlify.app` | `staging--marketiv-admin.netlify.app`, `migrasi-supabase--marketiv-admin.netlify.app` |
| Domain prod (target) | `marketiv.id` (+ `www`) | `admin.marketiv.id` |
| Domain staging (target lama, **tidak dijalankan**) | `staging.marketiv.id` | `staging.admin.marketiv.id` |
| Staging **aktual** (2026-12-20) | `https://staging.marketiv.id` = situs terpisah `marketiv-staging` (§9); cadangan: `staging--marketiv-production.netlify.app` | `https://staging--marketiv-admin.netlify.app` (tanpa domain kustom) |
| Appwrite API prod (usang) | `https://api.marketiv.id/v1` | `https://api-admin.marketiv.id/v1` |
| Appwrite API staging (target; usang, Appwrite hilang) | `https://api-staging.marketiv.id/v1` | `https://api-admin-staging.marketiv.id/v1` |
| Appwrite API staging (sebelumnya; usang) | `https://api.marketiv-dev.my.id/v1` | `https://api-admin.marketiv-dev.my.id/v1` |

Project Appwrite: produksi `6a8c45ef0023ae195594`, staging `69f9d45b00315cb0ec2f`. Database ID keduanya `6a4c8598001da3b0d7f0`.

**DNS `marketiv.id` dikelola Hostinger** (registrar dan nameserver: `pixel.dns-parking.com` / `byte.dns-parking.com`; dikoreksi 2026-12-18, sebelumnya tertulis `ns1/ns2.appwrite.zone`). Semua record DNS di runbook ini diubah di **hPanel Hostinger → Domains → `marketiv.id` → DNS**. Jangan memakai Appwrite Console untuk DNS.

---

## 2. Aturan rilis hemat kredit

Netlify Free memberi **300 kredit per bulan tanpa overage**. Kalau habis, **semua situs tim di-pause** sampai akhir bulan.

| Aksi | Biaya |
|---|---|
| Deploy produksi (per situs) | 15 kredit |
| Deploy Preview (PR) | gratis |
| Branch deploy (`staging`, `migrasi-supabase`) | gratis |
| Bandwidth, request, compute Function | memakai kredit (lihat Team → Usage) |

Aturan:
1. **Kerja harian hanya di Deploy Preview dan branch deploy.** Merge ke `staging` atau `migrasi-supabase` tidak memakan kredit deploy.
2. **Deploy produksi hanya lewat merge sengaja `staging` → `production`.** Production branch kedua situs = `production`, jadi push ke branch lain tidak pernah deploy produksi.
3. **Kumpulkan rilis.** Target maksimal **satu rilis produksi per minggu**. Satu rilis yang menyentuh kedua app = 30 kredit; empat rilis = 120 kredit, menyisakan ±180 kredit untuk bandwidth dan Function.
4. **Build otomatis dilewati bila app tidak berubah.** Perintah `ignore` di `netlify.toml`:
   - Situs user dilewati bila commit hanya menyentuh `admin/`, `docs/`, `00_BACKEND/`, `prompts/`, `.github/`, atau `scripts/migration/`.
   - Situs admin dilewati bila commit tidak menyentuh `admin/`.
   - Build pertama sebuah branch, build tanpa cache, dan `git diff` yang gagal tetap build (fail-open).
   - Build yang dilewati tidak dipublish, jadi tidak memakan kredit deploy produksi.
5. **Perlu rebuild tanpa perubahan kode** (misalnya setelah mengubah env): set env UI `NETLIFY_FORCE_BUILD=true` di konteks yang dituju, Trigger deploy, lalu hapus lagi env tersebut.
6. **Hotfix produksi** boleh di luar jadwal, tetapi catat di log fase atau catatan rilis supaya pemakaian kredit bisa dilacak.
7. Opsional, untuk pengaman tambahan: di **Deploys → Stop auto publishing**, deploy produksi baru tetap di-build tetapi tidak dipublish sampai tombol *Publish deploy* ditekan.
8. Cek **Team → Usage** setiap minggu. Bila pemakaian melewati 200 kredit sebelum tanggal 20, bekukan rilis produksi sampai bulan berikutnya kecuali hotfix.

---

## 3. Daftar env per situs

> **Daftar terkini (setelah Fase 8, termasuk Supabase/Midtrans/AI/withdrawal dan checklist cutover): [../env-inventory.md](../env-inventory.md).** Tabel di bawah adalah kondisi Fase 1 (masih Appwrite) dan dipertahankan sebagai riwayat.

Prinsip:
- `NEXT_PUBLIC_*` diinline ke bundle saat **build**. Nilai non-produksi yang publik disimpan di `netlify.toml` (konteks `deploy-preview` dan `branch-deploy`), supaya bisa direview di PR.
- Nilai **produksi** dan semua **secret** hanya di UI Netlify. `netlify.toml` sengaja tidak punya blok produksi, jadi tidak bisa menimpa nilai produksi.
- Variabel yang dibaca Route Handler saat runtime (secret, `SENTRY_ENVIRONMENT`) **wajib di UI** dengan scope *Functions* dan *Builds*. Function tidak bisa membaca `netlify.toml`.
- Mengubah env apa pun butuh redeploy.

> **Env staging terkini (2026-12-20):** tabel di bawah adalah foto 2026-11-08 dan masih menandai env non-produksi sebagai belum terisi (❌). Untuk situs staging baru `marketiv-staging`, `NEXT_PUBLIC_*` + Supabase staging dibaca dari blok `[context.staging.environment]` di `netlify.toml`/`admin/netlify.toml`, dan env UI yang dibutuhkan didaftar di [§9.4](#94-env-situs-marketiv-staging) dan [../env-inventory.md](../env-inventory.md#lingkungan-staging-keadaan-2026-12-20). Jangan menganggap env non-produksi sudah terisi: cek per situs dan per konteks.

Status per 2026-11-08 (diperiksa lewat Netlify MCP; hanya nama yang dicatat):

### Situs user (`marketiv-production`)

| Env | Produksi (UI) | Preview + branch | Catatan |
|---|---|---|---|
| `NEXT_PUBLIC_APPWRITE_ENDPOINT` | ✅ | ✅ toml | wajib saat build |
| `NEXT_PUBLIC_APPWRITE_PROJECT_ID` | ✅ | ✅ toml | |
| `NEXT_PUBLIC_APPWRITE_DATABASE_ID` | ✅ | ✅ toml | |
| `NEXT_PUBLIC_APPWRITE_STORAGE_BUCKET_ID` | ✅ | default kode | |
| `NEXT_PUBLIC_APPWRITE_BUCKET_AVATARS` / `_LOGOS` / `_PORTFOLIOS` / `_CAMPAIGN_ASSETS` / `_DELIVERABLES` / `_FRAUD_EVIDENCE` | ✅ | default kode | default di `src/lib/appwrite/config.ts` sama dengan nilai produksi |
| `NEXT_PUBLIC_APPWRITE_BUCKET_CREATOR_BANNERS` | — | default kode | opsional (default `creator-banners`) |
| `NEXT_PUBLIC_ADMIN_APP_URL` | ✅ | ✅ toml | wajib saat build |
| `NEXT_PUBLIC_APP_ENV` | ✅ | ✅ toml | juga dipakai Sentry sebagai fallback environment |
| `NEXT_PUBLIC_USE_MOCK_DATA` | ✅ | ✅ toml | harus `false`; kosong = mock ON |
| `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH` | ✅ | ✅ toml (`false`) | |
| `NEXT_PUBLIC_MIDTRANS_ENV` | ✅ | ✅ toml (`sandbox`) | ⚠️ produksi saat ini bernilai `sandbox`, pastikan disengaja |
| `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` | ✅ | ❌ **isi di UI** | client key sandbox untuk konteks Deploy Preview + Branch deploy |
| `NEXT_PUBLIC_SENTRY_DSN` | ❌ **isi di UI** | ❌ **isi di UI** | tanpa ini Sentry tidak mengirim apa pun |
| `SENTRY_ENVIRONMENT` | ✅ | ❌ **isi di UI** (`staging`) | dibaca runtime server |
| `SENTRY_AUTH_TOKEN` | opsional (secret, scope Builds) | — | hanya untuk upload source map |
| `VERTEX_AI_PROJECT_ID`, `VERTEX_AI_CLIENT_EMAIL`, `VERTEX_AI_PRIVATE_KEY`, `VERTEX_AI_LOCATION`, `VERTEX_AI_MODEL` | ✅ | ❌ **isi di UI** | dipakai `/api/chat` saat runtime. Pakai "same value for all deploy contexts" atau isi konteks Deploy Preview + Branch deploy |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | ✅ | ❌ **isi di UI** | fallback `/api/chat` |
| `NEXT_PUBLIC_UMKM_ONBOARDING_TOUR_ENABLED` | — | — | opsional, default mati |
| `NETLIFY_FORCE_BUILD` | — | — | sementara saja, lihat §2 butir 5 |

### Situs admin (`marketiv-admin`)

| Env | Produksi (UI) | Preview + branch | Catatan |
|---|---|---|---|
| `NEXT_PUBLIC_APPWRITE_ENDPOINT` | ✅ (`api-admin.marketiv.id`) | ✅ toml | wajib saat build, hostname terpisah dari app user |
| `NEXT_PUBLIC_APPWRITE_PROJECT_ID` | ✅ | ✅ toml | |
| `NEXT_PUBLIC_APPWRITE_DATABASE_ID` | ✅ | ✅ toml | |
| `NEXT_PUBLIC_USER_APP_URL` | ✅ | ✅ toml | |
| `NEXT_PUBLIC_APP_ENV` | ✅ | ✅ toml | |
| `NEXT_PUBLIC_VIEW_VALIDATION_DELAY_HOURS` | ✅ (`72`) | default kode | staging boleh `0` bila perlu uji cepat |

**Variabel global project Appwrite** (Midtrans server key, secret Function, dan sebagainya) **tidak dipindah di Fase 1.** Backend tetap Appwrite dan tidak ada Route Handler yang memakainya. Variabel itu dipindah ke env Netlify saat Route Handler pengganti Function dibuat (Fase 6–8).

---

## 4. Kenapa staging pindah ke `staging.marketiv.id`

> **Dikoreksi 2026-12-20.** Alasan di bawah (branch subdomain) tidak bisa dipakai di plan Free; staging akhirnya memakai situs Netlify terpisah, lihat [§9.1](#91-mengapa-situs-terpisah). Bagian ini dipertahankan sebagai riwayat keputusan 2026-11-08. Bagian Appwrite di dalamnya (cookie sesi, `api-staging.marketiv.id`) usang: backend sekarang Supabase.

- Netlify Free hanya bisa memberi domain custom ke **branch deploy** lewat *branch subdomain*: `<nama-branch>.<domain utama situs>`, dengan CNAME ke `<branch>--<situs>.netlify.app`.
- Nama lain (misalnya `marketiv-dev.my.id`) hanya bisa lewat situs Netlify terpisah, yang setiap deploy staging-nya adalah deploy produksi (15 kredit per situs). Itu tidak sesuai kuota.
- Cookie sesi Appwrite harus first-party, jadi API harus satu domain induk dengan app. App staging di `*.marketiv.id` → API staging juga di `*.marketiv.id`: `api-staging.marketiv.id` dan `api-admin-staging.marketiv.id`. Keduanya sudah dipakai dan diuji di spec isolasi sesi.
- Akibatnya:
  - Host staging admin berubah dari `admin-staging.marketiv.id` menjadi `staging.admin.marketiv.id`.
  - Branch subdomain hanya bisa dibuat setelah domain utama (`marketiv.id`, `admin.marketiv.id`) **ditambahkan** ke situs Netlify. Menambahkan domain di Netlify tidak mengubah DNS, jadi produksi tetap dilayani Appwrite sampai langkah C.

---

## 5. Langkah pemilik

Tanda 🧑 = dikerjakan pemilik di dashboard. Tanda 🤖 = bisa dikerjakan sesi berikutnya lewat PR atau MCP.

### A. Pengaturan situs Netlify (sekali)

1. 🧑 **Situs admin: build settings.** Buka `marketiv-admin` → Project configuration → Build & deploy → Build settings:
   - **Base directory = `admin`** (sudah benar sejak awal).
   - **Package directory:** biarkan hanya berisi prefix `admin/`. Prefix itu tampilan base directory dan tidak bisa dihapus; artinya kolom kosong.
   - **Build command:** kosong. Nilainya dibaca dari `admin/netlify.toml` (`npm run build`).
   - **Publish directory:** biarkan prefix `admin/` saja, atau ketik `.next` setelah prefix. `admin/netlify.toml` (`publish = ".next"`) menimpa isian UI.
   > Deploy produksi admin pertama (`6aeff3149ed18c1333bfd3ca`) selesai dalam 5 detik tanpa build dan tanpa plugin Next.js, lalu `/` mengembalikan **404**. Penyebabnya: build command kosong dan publish directory = `admin/`, sehingga Netlify mempublikasikan kode sumber mentah. `admin/netlify.toml` sekarang mengisi keduanya.
   - **Runtime = Next.js** (dropdown *Runtime* di atas Build settings). Tanpa ini build tetap jalan, tetapi plugin Next.js tidak dipasang dan `/` tetap 404. ✅ dipilih pemilik 2026-11-08.
2. 🧑 **Situs user:** base directory `/` (atau kosong). Runtime = Next.js (sudah terpasang sejak situs dibuat). Build command dan publish kosong (dibaca dari `netlify.toml`).
3. 🧑 **Branch deploys** di kedua situs → *Let me add individual branches*: `staging`, `migrasi-supabase`. Production branch tetap `production`; jangan diganti ke `staging`, karena setiap push ke `staging` akan menjadi deploy produksi (15 kredit). ✅ diatur pemilik 2026-11-08.
4. 🧑 **Deploy Previews** di kedua situs: *Any pull request against your production branch / branch deploy branches* aktif.
5. 🧑 **Env yang masih kosong** (kondisi 2026-11-08; untuk staging 2026-12-20 lihat [§9.4](#94-env-situs-marketiv-staging)) (§3, baris bertanda ❌): `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ENVIRONMENT=staging` (non-prod), `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` sandbox (non-prod), `VERTEX_AI_*` dan `OPENROUTER_*` (non-prod). Simpan secret dengan opsi *Contains secret values*.
6. 🧑 **Visitor access.** Saat ini kedua situs memakai *Netlify team login* untuk **semua** deploy, termasuk produksi (pengunjung melihat 401). Biarkan dulu sampai langkah C.3.
7. 🧑 Setelah langkah 1–5, Trigger deploy branch `migrasi-supabase` di kedua situs (gratis, branch deploy) dan cek build log. Branch ini sudah berisi `netlify.toml` dan fix build admin. `staging` baru bisa di-build dengan benar setelah `migrasi-supabase` di-merge ke `staging`.

### B. Domain staging (riwayat; **tidak dijalankan**, digantikan [§9](#9-lingkungan-staging-keadaan-2026-12-20))

Prasyarat: langkah A selesai dan branch deploy `staging` hijau di kedua situs.

1. 🧑 **Appwrite staging → custom domain API.** Di project staging `69f9d45b00315cb0ec2f`, tambahkan custom domain `api-staging.marketiv.id` dan `api-admin-staging.marketiv.id` (bila belum ada). Karena DNS dikelola Appwrite, record-nya biasanya dibuat otomatis; tunggu status *verified*.
   > Org Appwrite turun ke plan Free (2026-11-08). Bila plan Free menolak custom domain kedua, **berhenti dan catat**. Fallback sementara: tetap pakai `api.marketiv-dev.my.id`. Itu berarti cookie lintas situs; SDK Appwrite masih bisa jalan lewat fallback localStorage, tetapi kurang aman dan Safari bisa menolak.
2. 🧑 **Netlify → tambah domain utama tanpa mengubah DNS.**
   - `marketiv-production` → Domain management → Add a domain → `marketiv.id`, jadikan primary. Netlify akan menampilkan *Awaiting External DNS*; itu normal.
   - `marketiv-admin` → Add a domain → `admin.marketiv.id`, jadikan primary.
3. 🧑 **Netlify → branch subdomain.** Di kedua situs: Domain management → Branch subdomains → New subdomain → branch `staging`.
4. 🧑 **hPanel Hostinger → DNS → tambah record** (rencana lama, tidak dijalankan; `staging` masih di hosting lama, keputusan pemilik):

   | Nama | Tipe | Nilai |
   |---|---|---|
   | `staging` | CNAME | `staging--marketiv-production.netlify.app` |
   | `staging.admin` | CNAME | `staging--marketiv-admin.netlify.app` |

   > `staging.marketiv.id` sekarang mungkin masih punya record lama (A/AAAA ke server lain atau ke Appwrite Sites staging). Catat record lama sebelum menghapusnya, supaya bisa dikembalikan.
5. 🧑 Tunggu Netlify memasang sertifikat HTTPS untuk `staging.marketiv.id` dan `staging.admin.marketiv.id` (Domain management → HTTPS).
   > Risiko: Netlify bisa menunda sertifikat karena `marketiv.id` sendiri belum mengarah ke Netlify. Bila belum terbit dalam ±1 jam, klik *Verify DNS configuration*/*Renew certificate*. Bila tetap gagal, smoke test staging memakai URL `staging--*.netlify.app` dan lanjut ke langkah C; sertifikat akan lengkap setelah domain prod pindah.
6. 🧑 **Appwrite staging → Web Platform** (lihat §6): tambahkan `staging.marketiv.id`, `staging.admin.marketiv.id`, `*.netlify.app`.
7. 🤖 **PR ke `staging`/`migrasi-supabase`:** ganti nilai non-prod di `netlify.toml` dan `admin/netlify.toml`:
   - user: `NEXT_PUBLIC_APPWRITE_ENDPOINT=https://api-staging.marketiv.id/v1`, `NEXT_PUBLIC_ADMIN_APP_URL=https://staging.admin.marketiv.id`
   - admin: `NEXT_PUBLIC_APPWRITE_ENDPOINT=https://api-admin-staging.marketiv.id/v1`, `NEXT_PUBLIC_USER_APP_URL=https://staging.marketiv.id`
8. 🧑 Smoke test staging (§8) di `https://staging.marketiv.id` dan `https://staging.admin.marketiv.id`.
9. 🧑 Opsional (Fase 4): branch subdomain `migrasi-supabase` → `migrasi-supabase.marketiv.id` dan `migrasi-supabase.admin.marketiv.id`, dengan record CNAME yang sama polanya.

### C. Domain produksi

Prasyarat: smoke test staging lulus.

1. 🧑 **H-1:** catat semua record DNS `marketiv.id` di hPanel Hostinger sebagai bahan rollback (snapshot 20 record: [../10-cutover.md §6](../10-cutover.md#6-dns-snapshot-zona-hostinger-dan-changeset-go-live)). TTL apex (`ALIAS`) dan `www` sudah 300 detik.
2. ~~Appwrite produksi → Web Platform~~ **Tidak berlaku** (Appwrite hilang). Gantinya: tambahkan domain kustom ke kedua site Netlify (tanpa ubah DNS) dan, untuk QA di permalink, Redirect URL sementara di Supabase Auth prod (`../10-cutover.md` langkah 11 dan 26).
3. 🧑/🤖 **Netlify visitor access (X1):** saat ini *Netlify team login* aktif pada **semua** context (publik 401). Ubah menjadi **non-production deploys only** di kedua situs **pada langkah go-live** (`../10-cutover.md` langkah 29), supaya produksi bisa dibuka publik. Preview dan staging tetap terlindungi. Bisa lewat Netlify MCP (`update-visitor-access-controls`, `appliesTo: non-production-projects`).
4. 🧑 **Deploy produksi** commit `production` terbaru di kedua situs (2 × 15 kredit). **Stop auto publishing dulu** (Auto publishing saat ini AKTIF), env Production harus sudah diganti ke Supabase prod + Midtrans production. Uji lewat permalink deploy (belum dipublish).
   > Setelah domain utama di-set (langkah B.2), Netlify bisa mengalihkan URL `*.netlify.app` produksi ke domain utama. Bila begitu, uji lewat permalink deploy (`https://<deploy-id>--marketiv-production.netlify.app`).
5. 🧑 **Ganti record DNS** di hPanel Hostinger → DNS `marketiv.id`. **Jangan sentuh** MX, SPF, DKIM (Hostinger Mail dan Mailtrap), DMARC, `autodiscover`, `autoconfig`, `ftp`, `staging`, `finance`. Nilai target Netlify per record: changeset DNS go-live (disusun terpisah; `TBD-S-H` di `../10-cutover.md` §6). Bagan di bawah = rencana Fase 1, **dipertahankan hanya sebagai riwayat**:

   | Nama | Tipe | Nilai baru |
   |---|---|---|
   | `@` (apex) | A | `75.2.60.5` (load balancer Netlify), atau ALIAS/ANAME ke `apex-loadbalancer.netlify.com` bila didukung |
   | `www` | CNAME | `marketiv-production.netlify.app` |
   | `admin` | CNAME | `marketiv-admin.netlify.app` |

   Ganti record lama untuk nama yang sama (apex `ALIAS` ke `marketiv.id.cdn.hstgr.net`, `www` CNAME ke `www.marketiv.id.cdn.hstgr.net`). `admin` belum ada (NXDOMAIN): dibuat baru. Bila ada record **CAA**, pastikan `letsencrypt.org` diizinkan.
6. 🧑 Tunggu sertifikat HTTPS Netlify aktif untuk `marketiv.id`, `www.marketiv.id`, `admin.marketiv.id`. Aktifkan *Force HTTPS*.
7. 🧑 Smoke test produksi (§8; daftar lengkap di `../10-cutover.md` §7). Backend = Supabase (host API `*.supabase.co`), bukan `api.marketiv.id`.
8. **Rollback:** kembalikan record DNS ke snapshot zona (`../10-cutover.md` §6 dan §9) dan batalkan publish (Visitor access kembali ke login tim). Tidak ada Appwrite Sites untuk dihidupkan lagi.

### D. Tertunda

- 🧑/🤖 **Ukur kredit** di Team → Usage pada **2026-11-15** atau 7 hari setelah domain prod pindah. Tulis pemakaian dan perkiraan bulanan di `progress/fase-01.md`.
- ~~Matikan Appwrite Sites~~ **Tidak berlaku** (akun Appwrite hilang).
- 🧑 Situs Node.js LAMA di Hostinger (`marketiv.id`, `www`, `staging.marketiv.id`, `finance.marketiv.id`) **masih live** dan melayani trafik karena nameserver = Hostinger (koreksi dari catatan lama yang menyebut tidak menerima trafik). `marketiv.id`/`www` beralih ke Netlify saat go-live (2026-12-18). `staging.marketiv.id` dialihkan ke situs Netlify `marketiv-staging` pada 2026-12-20 (K2 untuk `staging` terjawab, [§9](#9-lingkungan-staging-keadaan-2026-12-20)); `finance` masih keputusan pemilik. Situs lama Hostinger untuk `staging` tidak dihapus, hanya DNS-nya yang dialihkan.
- Pemindahan nameserver **tidak perlu**: DNS sudah di Hostinger. Tidak ada langkah "salin zona ke DNS baru".

---

## 6. Web Platform / allowed origin Appwrite (usang: tidak berlaku, akun Appwrite hilang; dipertahankan sebagai riwayat Fase 1)

Appwrite Console → project → Overview → Platforms → Add platform → Web.

| Project | Hostname yang harus ada |
|---|---|
| Produksi `6a8c45ef0023ae195594` | `marketiv.id`, `www.marketiv.id`, `admin.marketiv.id`, `marketiv-production.netlify.app`, `marketiv-admin.netlify.app` |
| Staging `69f9d45b00315cb0ec2f` | `staging.marketiv.id`, `staging.admin.marketiv.id`, `*.netlify.app` (branch deploy dan Deploy Preview, misalnya `deploy-preview-12--marketiv-production.netlify.app`) |

`*.netlify.app` hanya untuk staging. Untuk produksi cukup hostname persis. Host lama (`admin-staging.marketiv.id`, host Appwrite Sites) dihapus setelah langkah D.

---

## 7. Verifikasi `after()` (dipakai Fase 7)

Route probe: [`src/app/api/health/after/route.ts`](../../../src/app/api/health/after/route.ts). Route ini tidak membaca data dan hanya menulis satu baris log tanpa PII.

1. Buka `https://<deploy>/api/health/after` (Deploy Preview, branch `staging`, atau produksi). Login tim Netlify dulu bila diminta. Respons berisi `probeId`.
2. Tunggu ±5 detik, lalu buka Netlify → situs → Logs → Functions → *Next.js Server Handler*. Cari `after-probe` dengan `probeId` tadi.
   - Baris yang ditulis callback `after()` (setelah respons terkirim) **tidak** muncul di log request yang dibaca Netlify MCP (`get-request-logs`), jadi harus dicek di UI. MCP tetap berguna untuk memastikan request-nya 200 dan dilayani Function. Log Netlify Free hanya disimpan sekitar 24 jam.
3. Hasil:
   - Baris muncul dengan `msAfterResponse` ≈ 1500: **`after()` jalan**. Catat di log fase.
   - Baris tidak muncul: `after()` tidak jalan. Catat di log fase, supaya Fase 7 memakai alternatif (antrean di Postgres + `pg_cron`, atau mengerjakan sebelum respons).

---

## 8. Smoke test

Isi untuk staging lalu produksi. Simpan hasil di `progress/fase-01.md`.

| # | Skenario | Staging | Produksi |
|---|---|---|---|
| 1 | Login UMKM | | |
| 2 | Login kreator | | |
| 3 | Dashboard UMKM dan kreator tampil dengan data asli (bukan mock) | | |
| 4 | Chat realtime: pesan muncul di dua browser tanpa refresh | | |
| 5 | Upload avatar | | |
| 6 | Buat campaign draft | | |
| 7 | Login admin dan antrean admin (submissions, withdrawals, rate card validations) | | |
| 8 | Login admin **tidak** mengeluarkan sesi app user di browser yang sama | | |
| 9 | Chatbot `/api/chat` menjawab | | |
| 10 | `/api/health/after` + baris `after-probe` di log | ✅ branch `migrasi-supabase`, 1521 ms | |
| 11 | Sertifikat HTTPS valid, `www` → apex | — | |

> Catatan: org Appwrite turun ke plan Free pada 2026-11-08 dan, menurut catatan pemilik, hanya tersisa 1 bucket (`campaign-assets`) dan 2 Function (`create-user-profile`, `create-user-wallet`) per project. Bila skenario 5 (avatar) atau fitur yang bergantung pada Function lain gagal, cek dulu apakah penyebabnya batas plan Appwrite, bukan hosting Netlify.

---

## 9. Lingkungan staging (keadaan 2026-12-20)

Diverifikasi 2026-12-20. Menggantikan rencana staging di §1 (baris target), §4, dan §5.B. Tidak ada rahasia di bagian ini; nilai kunci hanya disebut sebagai nama.

### 9.1 Mengapa situs terpisah

Staging memakai situs Netlify **baru** `marketiv-staging`, bukan branch subdomain di `marketiv-production`. Di plan Netlify Free:
- *Domain alias* selalu menyajikan deploy **produksi** situs itu.
- *Branch subdomains* butuh Netlify DNS (DNS `marketiv.id` ada di Hostinger).
- *Automatic deploy subdomains* butuh plan berbayar.

> **Jangan** menambah `staging.marketiv.id` sebagai domain alias di `marketiv-production`: domain itu akan menyajikan situs **PRODUKSI**.

### 9.2 Peta situs staging

| | App user staging | App admin staging | Cadangan (app user) |
|---|---|---|---|
| Situs Netlify | `marketiv-staging` (id `8506da7b-11c3-4352-99d4-3e1660ad15dd`) | `marketiv-admin` (branch deploy `staging`) | `marketiv-production` (branch deploy `staging`) |
| URL | `https://staging.marketiv.id` | `https://staging--marketiv-admin.netlify.app` | `https://staging--marketiv-production.netlify.app` |
| Domain kustom | `staging.marketiv.id` (sertifikat Let's Encrypt terbit 2026-12-20, auto-renew sebelum 2027-03-20, Force HTTPS) | tidak ada | tidak ada |
| Repo / branch | `marketiv-id/marketiv-web`, production branch = `staging` | `staging` sebagai branch deploy | `staging` sebagai branch deploy |
| Build | base dir `/`, `npm run build`, publish `.next` | base dir `admin` | sama dengan situs produksi |
| Branch deploys | hanya `staging` | sesuai §1 | sesuai §1 |
| Visibilitas | **Private**, berlaku untuk "Production and previews" | Private (non-produksi) | Private (non-produksi) |

Dampak visibilitas Private:
- Pengunjung harus login tim Netlify. Di plan Free hanya Team Owner yang bisa membuka.
- **Webhook publik (mis. Midtrans sandbox) ke URL staging kena 401** selama Private. Uji alur bayar penuh butuh visibilitas dilonggarkan atau uji terpisah.
- URL cadangan `staging--marketiv-production.netlify.app` sama-sama 401.

Konfigurasi di repo: `netlify.toml` dan `admin/netlify.toml` punya blok `[context.staging.environment]` (konteks branch mengalahkan `production` dan `branch-deploy`; perlu karena `staging` di situs `marketiv-staging` berkonteks `production`) berisi `NEXT_PUBLIC_*` staging dan Supabase staging (ref `zwrzwkesaetzbnajjxqc`). Blok ini ditambah PR #57 (merge commit `26c231b`), yang juga menyinkronkan `staging` dengan `migrasi-supabase` (143 komit). PR #55 ditutup (digantikan #57).

### 9.3 DNS (Hostinger hPanel)

Nameserver `byte.dns-parking.com` / `pixel.dns-parking.com`.

- `staging.marketiv.id` terdaftar di hPanel sebagai **Subdomain** (tab DNS / Nameservers > Subdomains) dengan **sub-zona sendiri** yang menimpa record A/AAAA `staging` di zona utama.
- Setelah perubahan 2026-12-20, sub-zona `staging` berisi:
  - ALIAS `@` → `marketiv-staging.netlify.app` (TTL 300). Nilai lama: ALIAS `@` → `staging.marketiv.id.cdn.hstgr.net` (TTL 300).
  - Tidak berubah: MX `mx1`/`mx2.hostinger.co.id`, TXT SPF, CNAME `www`, `autodiscover`, `autoconfig`, `ftp`.
- Record A/AAAA `staging` di zona utama (`153.92.11.103`, `2a02:4780:6:1512:0:967:ff7e:4`) dibiarkan; tertimpa sub-zona.

**Jebakan hPanel (jangan diulang):**
- Dialog **Edit** pada record ALIAS menampilkan Type **kosong** ("Selected value is not valid"). Jangan tekan *Update*: itu yang menghapus ALIAS apex saat cutover 2026-12-18 ([../progress/fase-10.md](../progress/fase-10.md), Kejadian).
- Cara aman mengganti target ALIAS: form **Add Record**, tipe **CNAME**, nama `@`, target baru. hPanel menyimpannya sebagai ALIAS dan **menimpa** ALIAS lama di tempat.
- Setelah tiap perubahan: baca ulang semua zona dan bandingkan dengan snapshot.
- Jangan klik *Reset DNS records* atau *Restore* di DNS history.

**Rollback staging:** kembalikan target ALIAS `@` sub-zona `staging` ke `staging.marketiv.id.cdn.hstgr.net` (TTL 300), lewat cara aman di atas. Situs lama Hostinger untuk staging masih ada tetapi sertifikatnya kedaluwarsa; hanya DNS yang dialihkan, situs lamanya tidak dihapus. Snapshot sebelum perubahan: `~/.marketiv-env/work/dns-snapshot-staging-prechange-20261220.txt` (di mesin pemilik, di luar repo).

### 9.4 Env situs `marketiv-staging`

Dua sumber (lihat [../env-inventory.md](../env-inventory.md#lingkungan-staging-keadaan-2026-12-20)):
- **`netlify.toml`** `[context.staging.environment]`: `NEXT_PUBLIC_*` staging dan Supabase staging (publik). Env di UI Netlify untuk `NEXT_PUBLIC_*` hanya ada di konteks Production situs **lama**, jadi konteks non-produksi bergantung pada toml.
- **UI Netlify situs baru** (nilai staging/sandbox):
  - Secret, diisi pemilik: `SUPABASE_SERVICE_ROLE_KEY`, `MIDTRANS_SERVER_KEY`, `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY`, `OPENROUTER_API_KEY`, `VERTEX_AI_PRIVATE_KEY`.
  - Non-secret, sudah disalin: `OPENROUTER_MODEL`, `VERTEX_AI_CLIENT_EMAIL`, `VERTEX_AI_LOCATION`, `VERTEX_AI_MODEL`, `VERTEX_AI_PROJECT_ID`.

> **Catatan (situs lama `marketiv-production`, konteks branch-deploy).** `MIDTRANS_SERVER_KEY` dan `SUPABASE_SERVICE_ROLE_KEY` di konteks branch-deploy situs lama bersifat secret (tidak terbaca API), jadi kesesuaian staging/sandbox tidak bisa diverifikasi lewat API. Pemilik menyatakan aman (sandbox).
>
> **Midtrans: awalan kunci bukan indikator.** Pemilik mengonfirmasi (2026-12-20, dari dashboard Midtrans) bahwa kunci mereka berawalan `Mid-client-` / `Mid-server-` tanpa `SB-`. Jangan menilai production atau sandbox dari awalan; pastikan kunci sandbox diambil dari dashboard Midtrans dengan environment Sandbox (Settings > Access Keys).

### 9.5 Supabase staging (ref `zwrzwkesaetzbnajjxqc`)

- Site URL = `https://staging.marketiv.id`.
- Redirect URLs: `migrasi-supabase--marketiv-production.netlify.app/**`, `deploy-preview-*--marketiv-production.netlify.app/**`, `http://localhost:3000/**`, `https://staging.marketiv.id/**`, `https://staging--marketiv-admin.netlify.app/**`.
- Provider Email (OTP 6 digit, Confirm email OFF) dan Google aktif di Supabase, tetapi `NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH=false` di staging (tombol Google tidak tampil).
- SMTP = Mailtrap sandbox (sender `no-reply@marketiv.id`): semua email staging masuk inbox Mailtrap, tidak ke pengguna nyata.
- Google OAuth client "Marketiv Web Authentication" **dipakai bersama** produksi dan staging. Redirect URI Supabase staging sudah terdaftar; JS origin hanya `https://marketiv.id` (tidak perlu ditambah, alur lewat callback Supabase).

### 9.6 Akun uji staging (sintetis)

| Akun | Role |
|---|---|
| `umkm-uji@example.test` | umkm |
| `kreator-uji@example.test` | creator |

Dibuat auto-confirm, password acak yang tidak diketahui siapa pun; masuk lewat alur lupa-password dengan OTP email (inbox Mailtrap) untuk menetapkan password, lalu login memakai email+password (OTP hanya untuk daftar dan lupa password; lihat §9.9). **Akun admin staging belum ada.** Login admin hanya password; pemilik membuatnya sendiri: set `app_metadata.role=admin` di `auth.users` dan tambah baris `public.users` dengan role `admin` dan status `active`.

### 9.7 Catatan kredit dan operasi

- Netlify Free: 1 seat, 300 credits/bulan. Habis = **semua situs pause, termasuk produksi**. Situs `marketiv-staging` menambah beban credits. Karena `staging` adalah production branch situs ini, tiap deploy kemungkinan dihitung sebagai deploy produksi (15 kredit menurut §2; belum diukur), berbeda dengan branch deploy gratis di situs lain.
- **Deploy Previews situs baru sebaiknya dimatikan** di UI bila belum.
- Workflow "Backup Supabase" aktif di branch default; run manual 2026-12-20 sukses (`backup-db` dan `backup-storage`). Catatan: workflow itu mem-backup Supabase **PRODUKSI**, bukan staging.

### 9.8 Jebakan plugin Next.js pada situs yang dibuat lewat CLI/API

Situs Netlify yang dibuat lewat CLI/API (`netlify sites:create` lalu menghubungkan repo lewat API) **tidak otomatis punya plugin `@netlify/plugin-nextjs`**. Situs lama punya plugin itu lewat UI (`pinned_version` 5).

- **Gejala:** deploy berstatus "ready" tetapi **semua path 404** (header `server` Netlify); deploy summary menulis "No functions deployed" / "No edge functions"; `deploy_source` = `api`.
- **Perbaikan (dipakai 2026-12-20):** pasang plugin lewat API Netlify `POST /api/v1/sites/{site_id}/plugins` dengan body `{"package":"@netlify/plugin-nextjs","pinned_version":"5"}` (atau lewat UI Plugins), lalu deploy ulang (`createSiteBuild` dengan `clear_cache`).
- **Efek samping yang perlu diketahui:**
  - Menghubungkan repo lewat API otomatis memicu build pertama.
  - Deploy Previews situs baru aktif secara bawaan (boros credits); matikan di UI bila tidak perlu.
  - Deploy `staging` berikutnya yang hanya mengubah docs dibatalkan oleh `ignore` ("Canceled build due to no content change"). Itu **bukan kegagalan**.

### 9.9 Hasil QA staging (2026-12-20)

Diuji di `staging.marketiv.id` memakai Chrome (login Netlify sebagai Owner).

**Lulus**
- Halaman muka 200; `/login` termuat. Tombol Google tidak tampil karena `ENABLE_GOOGLE_OAUTH=false`.
- Login memakai **email+password** (bukan OTP). OTP hanya untuk daftar dan lupa password.
- Akun sintetis `umkm-uji` dan `kreator-uji` lulus: reset password via OTP (email Mailtrap "Kode reset password Marketiv", tanpa tautan), login, redirect sesuai role (`/onboarding`, lalu `/dashboard/umkm` atau `/dashboard/kreator` lewat "Lewati dulu"), modal T&C v3.1 disetujui untuk akun sintetis, logout lewat dialog di sidebar.
- Host selalu `staging.marketiv.id`. Seluruh sumber daya hanya ke `staging.marketiv.id` dan `zwrzwkesaetzbnajjxqc.supabase.co` (0 permintaan ke Supabase produksi, Appwrite, atau `api.marketiv.id`).
- Admin staging: halaman `/login` termuat. Belum ada akun admin; login admin hanya password dan belum diuji.

**Efek samping**
- Password kedua akun uji kini acak dan tidak diketahui; login lanjutan lewat alur lupa-password OTP.
- Persetujuan T&C v3.1 tercatat di DB staging.
- Inbox Mailtrap sandbox mendekati kapasitas 10 pesan.

**Temuan UX (bukan blocker)**
- Modal T&C v3.1 tidak punya tombol Keluar, sehingga shell dashboard (sidebar dan logout) tidak terender sampai disetujui.
- "Lewati dulu" pada onboarding tidak diingat antar kunjungan.

**Tidak diuji:** pembayaran Midtrans, login Google, login admin, webhook (staging Private, 401 untuk publik).
