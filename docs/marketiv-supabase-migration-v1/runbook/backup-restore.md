# Runbook — Backup & restore Supabase (Fase 9, butir 7)

Plan Free Supabase **tidak punya backup otomatis**. Pengganti: workflow GitHub Actions
[`backup-supabase.yml`](../../../.github/workflows/backup-supabase.yml) yang membuat dump produksi terenkripsi `age`, lalu mengunggahnya sebagai
artifact. Skrip dan bukti uji ada di [`scripts/migration/backup-supabase/`](../../../scripts/migration/backup-supabase/README.md).

Langkah bertanda **PEMILIK** hanya boleh dilakukan pemilik repo/project: menyangkut private key, secret GitHub, dan akses
dashboard Supabase.

---

## 1. Gambaran

| Apa | Seberapa sering | Isi | Cara |
|---|---|---|---|
| Job `backup-db` | Harian 19:17 UTC (02:17 WIB) + manual | `pg_dump -Fc` schema `public`, `auth`, `private`, `storage` (metadata saja), `supabase_migrations` bila ada; `--no-owner --no-privileges` | `pg_dump` -> cek `pg_restore --list` -> `age` -> artifact `supabase-db-<run_id>` |
| Job `backup-storage` | Mingguan (Senin 02:47 WIB) + manual (`include_storage`, default true) | File semua bucket + `manifest.json` | Storage REST API -> `tar` -> `age` -> artifact `supabase-storage-<run_id>` |

- Retensi artifact **30 hari** (`retention-days: 30`). **RPO database 24 jam, Storage 7 hari.**
- Repo **publik**: siapa pun yang login GitHub bisa mengunduh artifact. Artifact hanya aman karena **terenkripsi** dengan public
  key `age`; plaintext dump hanya ada di `$RUNNER_TEMP` selama job dan dihapus. Tanpa private key, isinya tidak terbaca.
- Hitungan baris sengaja tidak diunggah (membocorkan metrik bisnis). Pembanding dihitung sendiri saat uji restore (§6).

## 2. Siapkan keypair age — **PEMILIK**

Dilakukan di laptop pemilik, **bukan** di repo, GitHub, atau chat.

```bash
mkdir -p ~/migration-data/keys && chmod 700 ~/migration-data/keys
age-keygen -pq=false -o ~/migration-data/keys/marketiv-backup.age.key
chmod 600 ~/migration-data/keys/marketiv-backup.age.key
age-keygen -y ~/migration-data/keys/marketiv-backup.age.key      # cetak PUBLIC key (age1..., 62 karakter)
```

- `-pq=false` **wajib** untuk `age-keygen` >= 1.3: defaultnya key hybrid pasca-kuantum (`age1pq1...`, ~1960 karakter) yang
  tidak dikenali `age` 1.1.1 di runner `ubuntu-24.04`. Bila `age-keygen` lama menolak flag itu, pakai `age-keygen -o <file>`.
- Isi file key (baris `AGE-SECRET-KEY-...`) = **private key**. Simpan di password manager **dan** satu salinan offline
  terpisah. **Kehilangan key = semua backup tidak bisa dibuka.** Jangan masukkan ke GitHub secret, variabel, repo, tiket, chat.
- Hanya **public key** (`age1...`) yang masuk GitHub. Skrip menolak nilai yang berisi `AGE-SECRET-KEY-` bila tertempel salah.
- Disarankan dua recipient (key utama + key cadangan di tempat lain): pisahkan dengan spasi di nilai `BACKUP_AGE_RECIPIENT`;
  salah satu private key cukup untuk membuka.

## 3. Siapkan secret dan variabel GitHub — **PEMILIK**

### 3.1 Connection string database

Supabase Dashboard (project **produksi**) -> **Connect** -> tab **Session pooler**. Ambil string berbentuk:

```
postgresql://postgres.<ref>:<PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

- **Session pooler, port 5432.** Jangan *Direct connection* (IPv6 di plan Free; runner GitHub IPv4) dan jangan
  *Transaction pooler* port 6543 (tidak cocok untuk `pg_dump`; skrip menolaknya).
- User berbentuk `postgres.<ref>`. Karakter spesial di password harus di-URL-encode (`@` -> `%40`, `:` -> `%3A`, `/` -> `%2F`,
  `#` -> `%23`, `%` -> `%25`). Password database dapat di-reset di Dashboard -> Project Settings -> Database.
- Opsional (hardening, **belum diuji**): role khusus baca-saja untuk backup, supaya secret bocor tidak bisa menulis.

### 3.2 Tambah ke repo `marketiv-id/marketiv-web`

GitHub -> repo -> **Settings** -> **Secrets and variables** -> **Actions**.

| Nama | Tab | Nilai |
|---|---|---|
| `SUPABASE_DB_URL` | **Secrets** -> *New repository secret* | connection string §3.1 |
| `BACKUP_AGE_RECIPIENT` | **Secrets** (saat ini) atau **Variables** (keduanya diterima workflow) | public key `age1...` dari §2 |
| `SUPABASE_URL` | **Variables** (atau Secrets) | `https://<ref>.supabase.co` (hanya job `backup-storage`) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secrets** | service role key produksi (hanya job `backup-storage`; rahasia tertinggi, jangan dibagikan) |

Alternatif CLI (nilai ditanyakan lewat prompt, tidak masuk riwayat shell):

```bash
gh secret set SUPABASE_DB_URL --repo marketiv-id/marketiv-web
gh secret set SUPABASE_SERVICE_ROLE_KEY --repo marketiv-id/marketiv-web
gh variable set BACKUP_AGE_RECIPIENT --repo marketiv-id/marketiv-web --body 'age1...'
gh variable set SUPABASE_URL --repo marketiv-id/marketiv-web --body 'https://<ref>.supabase.co'
```

Cek **Settings -> Actions -> General -> Workflow permissions** = *Read repository contents* (workflow juga meminta
`contents: read` sendiri).

### 3.3 Jalankan pertama kali — **PEMILIK**

Actions -> **Backup Supabase** -> **Run workflow** (branch default, `include_storage` = true). Periksa:

1. Kedua job hijau; log tidak memuat URL/password/key (tidak ada `set -x`; nilai secret disamarkan).
2. Artifact `supabase-db-<id>` berisi `*.dump.age` + `.sha256`; `supabase-storage-<id>` berisi `*.tar.gz.age` + `.sha256`.
3. Unduh dan jalankan uji restore (§5, §6) **sebelum** mengandalkan backup ini.

Bila langkah `pg_dump` gagal karena izin pada schema `auth`/`storage`, catat pesannya (tanpa menempel URL) dan minta
orkestrator menyesuaikan daftar schema di `backup-local.sh`.

## 4. Operasi harian

- Workflow berjalan sendiri; tidak ada langkah manual. Pantau tab **Actions**.
- Notifikasi kegagalan workflow terjadwal dikirim GitHub ke akun yang terakhir mengubah baris `cron` di file workflow.
  Pastikan akun itu mengaktifkan notifikasi Actions, dan **cek tab Actions minimal mingguan**.
- GitHub **menonaktifkan workflow terjadwal di repo publik setelah 60 hari tanpa aktivitas repo**. Ada merge/commit rutin
  menjaga jadwal tetap hidup; bila repo diam, aktifkan ulang manual atau jalankan *Run workflow*.
- Project Supabase Free yang ter-*pause* membuat pooler tidak bisa dihubungi: job gagal. Cek status project bila gagal beruntun.
- Jadwal memakai UTC, menit ganjil agar tidak bertabrakan dengan antrean jam bulat; GitHub dapat menunda jalan terjadwal.

## 5. Dekripsi dan restore

Semua langkah di mesin pemilik, **di luar repo**. Private key hanya dipakai di sini.

```bash
export PATH=$HOME/.brew/bin:$HOME/.brew/opt/postgresql@17/bin:$PATH     # pg_dump/pg_restore/psql 17 + age
mkdir -p ~/migration-data/backups/dl && cd ~/migration-data/backups/dl
gh run list --repo marketiv-id/marketiv-web --workflow backup-supabase.yml --limit 5
gh run download <run_id> --repo marketiv-id/marketiv-web -n supabase-db-<run_id>
sha256sum -c *.dump.age.sha256
```

### 5.0 Uji dekripsi cepat — **PEMILIK**

Pastikan artifact bisa dibuka dengan private key pemilik sebelum mengandalkannya. Ganti `<PATH_KUNCI_PRIVAT_PEMILIK>`
dengan lokasi file key `age` pemilik (jangan dibagikan ke siapa pun, termasuk agen/chat).

```bash
# DB: dekripsi lalu daftar isi dump (harus mencetak banyak entri, bukan error)
age -d -i <PATH_KUNCI_PRIVAT_PEMILIK> -o /tmp/dump.pgdump ./<waktu>-prod.dump.age && pg_restore -l /tmp/dump.pgdump | head; rm -f /tmp/dump.pgdump
# Storage: dekripsi langsung ke daftar isi tar (tanpa menulis arsip plaintext)
age -d -i <PATH_KUNCI_PRIVAT_PEMILIK> ./<waktu>.tar.gz.age | tar tzf - | head
```

Lulus = `pg_restore -l` / `tar tzf` mencantumkan entri. `age: error: no identity matched any of the recipients` berarti key
tidak cocok dengan `BACKUP_AGE_RECIPIENT` saat enkripsi.

### 5.1 Restore ke Postgres lokal (uji, tanpa menyentuh Supabase)

Database target lokal harus ada dan kosong; host dipaksa `127.0.0.1/localhost`.

```bash
export AGE_IDENTITY_FILE=~/migration-data/keys/marketiv-backup.age.key
export RESTORE_TARGET_URL='postgresql://postgres:<pw>@127.0.0.1:55432/restore_test'
RESTORE_STRICT=1 /path/ke/repo/scripts/migration/backup-supabase/restore-test.sh ./<waktu>-prod.dump.age
```

Skrip membuat role stub (`anon`, `authenticated`, `service_role`, ...) dan schema `extensions` di cluster lokal supaya RLS
policy dan default dapat dipulihkan. Output: jumlah baris tiap tabel `public`.

### 5.2 Restore ke Supabase **staging** — **PEMILIK** (belum diuji terhadap Supabase asli)

Prosedur tertulis; dijalankan pertama kali di **staging**, bukan produksi. Periksa ulang `ref` project sebelum setiap
perintah. Catat hasilnya di `progress/fase-09.md`.

1. Pastikan staging punya skema dari `supabase/migrations/` dan datanya boleh ditimpa: kosongkan data dengan `node scripts/migration/reset-target.ts --target staging --confirm-ref <ref-STAGING> --yes-wipe`. **Jangan** `supabase db reset --linked` (merusak migration dan Auth).
2. Dekripsi ke folder sementara 0700 di luar repo, lalu buat daftar isi terbatas. `storage.objects` **tidak** dipulihkan
   (barisnya merujuk file yang tidak ada di Storage staging; file dipulihkan terpisah, §8):
   ```bash
   W=$(mktemp -d); chmod 700 "$W"
   age -d -i "$AGE_IDENTITY_FILE" -o "$W/dump.pgdump" ./<waktu>-prod.dump.age
   pg_restore --list "$W/dump.pgdump" | grep -E 'TABLE DATA (public) |TABLE DATA auth (users|identities) ' > "$W/use.toc"
   ```
3. Restore data saja dengan trigger dinonaktifkan untuk sesi itu (trigger `auth.users` -> profil akan bentrok dengan baris yang dipulihkan):
   ```bash
   export STAGING_DB_URL='postgresql://postgres.<ref-STAGING>:<pw>@aws-0-<region>.pooler.supabase.com:5432/postgres'
   eval "$(node scripts/migration/backup-supabase/pg-url-env.mjs STAGING_DB_URL --forbid-transaction-pooler)"
   PGOPTIONS='-c session_replication_role=replica' pg_restore --data-only --no-owner --no-privileges -L "$W/use.toc" -d "$PGDATABASE" "$W/dump.pgdump"
   rm -rf "$W"
   ```
   Jika `session_replication_role` ditolak untuk role `postgres` di staging, hentikan dan laporkan ke orkestrator (jangan ganti
   ke cara yang mematikan RLS/izin tanpa persetujuan).
4. Bandingkan jumlah baris tiap tabel `public` staging dengan hasil §5.1 (sumber yang sama). Satu selisih = uji gagal.

### 5.3 Uji dekripsi: arsip backup Appwrite 2026-10-31 dan artifact GitHub (fish) — **PEMILIK**

Sumber data final migrasi dicadangkan di `~/migration-data/archives/backup_marketiv-20261031.tar.age` (age ke public key pemilik; pemilik sudah menguji dekripsi: 58 berkas cocok manifest `backup_marketiv-20261031.manifest.sha256`). Folder asli `~/Downloads/backup_marketiv` berizin 700/600 dan baru dihapus setelah muat data prod selesai atas keputusan pemilik (X3).
Path berkas kunci privat pemilik disimpan di berkas `~/migration-data/.secrets/age-identity-path` (dokumen ini hanya menyebut nama berkas itu; jangan mencetak isi kunci ke layar, chat, atau log). Versi fish:

```fish
set D (mktemp -d); chmod 700 $D
age -d -i (cat ~/migration-data/.secrets/age-identity-path) ~/migration-data/archives/backup_marketiv-20261031.tar.age | tar -xz -C $D
find $D -type f | wc -l                                # harapan: 58 berkas
# bandingkan daftar berkas dengan backup_marketiv-20261031.manifest.sha256 (README-DEKRIPSI.txt di folder arsip menjelaskan caranya)
rm -rf $D
```

Untuk artifact GitHub (DB: `*.dump.age`; storage: `*.tar.gz.age`) pola yang sama:

```fish
age -d -i (cat ~/migration-data/.secrets/age-identity-path) ./<waktu>-prod.dump.age | pg_restore -l | head
age -d -i (cat ~/migration-data/.secrets/age-identity-path) ./<waktu>.tar.gz.age | tar tzf - | head
```

Lulus = daftar isi terbaca. `age: error: no identity matched any of the recipients` = key tidak cocok dengan `BACKUP_AGE_RECIPIENT` saat enkripsi. Bash: ganti `(cat ...)` dengan `"$(cat ...)"` dan `set D (mktemp -d)` dengan `D=$(mktemp -d)`. Bagian "5.0 Uji dekripsi cepat" (bila sudah ada dari perubahan lain) tidak diganti oleh bagian ini.

## 6. Uji restore bulanan (dan sekali sebelum cutover) — **PEMILIK**

Awal tiap bulan, dan **wajib sekali sebelum cutover** (`10-cutover.md` prasyarat):

1. Unduh artifact DB terbaru (§5). Cek `sha256sum -c`.
2. Jalankan `restore-test.sh` (§5.1) dengan `RESTORE_STRICT=1`. Lulus = exit 0 dan `RESTORE-TEST LULUS`.
3. Bandingkan dengan sumber: untuk perbandingan eksak, buat backup baru dengan hitungan di mesin sendiri
   (`BACKUP_DB_URL=<prod> AGE_RECIPIENT=<pub> scripts/migration/backup-supabase/backup-local.sh prod` menghasilkan
   `<file>.counts.tsv`) lalu pakai `SOURCE_COUNTS_FILE`. Membandingkan dengan counts produksi yang berjalan terus akan
   menunjukkan selisih wajar akibat pertumbuhan data sejak backup; itu bukan kegagalan, tetapi catat angkanya.
4. Buka satu file dari backup Storage (`age -d ... | tar -xzf -`), cocokkan `manifest.json` dengan jumlah file per bucket.
5. Catat tanggal, run id, hasil (lulus/gagal), durasi di `progress/fase-09.md`. Hapus hasil dekripsi dan database uji setelahnya.

## 7. Retensi dan penghapusan

- Artifact otomatis dihapus GitHub setelah **30 hari**. Mau menyimpan lebih lama (mis. satu per bulan): unduh ke penyimpanan
  pribadi pemilik. Filenya sudah terenkripsi, tetapi tetap **jangan di-commit**.
- Dump migrasi (export Appwrite, backup Appwrite `.7z`, hasil dekripsi, `~/migration-data/**`) berisi PII dan hash password:
  **hapus pada cutover + 30 hari** (selaras `09-migrasi-data.md` "Catatan keamanan data").
- Hapus artifact lebih awal bila perlu (mis. kebocoran key): UI Actions -> run -> Artifacts -> hapus, atau
  ```bash
  gh api repos/marketiv-id/marketiv-web/actions/artifacts --paginate -q '.artifacts[] | "\(.id) \(.name) \(.created_at)"'
  gh api -X DELETE repos/marketiv-id/marketiv-web/actions/artifacts/<artifact_id>
  ```
- Bila private key diduga bocor: anggap **semua** artifact yang masih ada terbuka. Buat keypair baru (§2), ganti
  `BACKUP_AGE_RECIPIENT`, hapus semua artifact lama (perintah di atas), dan rotasi data sensitif yang relevan. Untuk rotasi
  terencana, pertahankan private key lama selama backup lama masih dibutuhkan.

## 8. Batasan

- **Storage tidak ikut `pg_dump`.** Dump hanya memuat metadata `storage.objects`/`storage.buckets`. File dicadangkan job
  `backup-storage` (mingguan). Batas: RPO Storage 7 hari; file yang diunggah lalu dihapus di antara dua backup tidak tertangkap.
  Skrip pemulihan file belum ada: `manifest.json` memuat bucket, nama objek, ukuran, mimetype, dan lokasi file di arsip;
  unggah ulang dapat memakai pola `copy-storage.ts` Fase 9.
- **RPO database 24 jam.** Tidak ada point-in-time recovery. Perubahan sesudah dump terakhir hilang bila database rusak.
- **Yang tidak dicakup:** role dan ekstensi, pengaturan project, secret Edge Function, template email/SMTP Auth, publication
  Realtime. Semua dibangun ulang dari `supabase/migrations/` dan konfigurasi di repo/`env-inventory.md`.
- **Keamanan artifact publik bergantung sepenuhnya pada age.** Bila private key bocor, semua artifact yang masih ada terbuka.
  Key klasik X25519 juga rentan terhadap model "simpan sekarang, dekripsi nanti" (komputer kuantum masa depan); artifact hanya
  hidup 30 hari, tetapi siapa pun dapat menyalinnya lebih awal. Peningkatan opsional: key hybrid pasca-kuantum (`age1pq1...`)
  setelah runner memakai `age` >= 1.3.
- **Mengembalikan akun Auth ke project Supabase lain** memerlukan `auth.users` + `auth.identities`; skema Auth di project target
  harus versi yang sama atau lebih baru (cek `auth.schema_migrations`).
- Restore ke Postgres non-Supabase (§5.1) memakai role/extension stub: cukup untuk membuktikan dump terbaca dan data utuh,
  bukan salinan fungsional layanan Auth/Storage.

## 9. Pemecahan masalah

| Gejala | Penyebab umum | Tindakan |
|---|---|---|
| `Secret SUPABASE_DB_URL belum diset` | Secret belum dibuat / salah nama | §3.2 |
| `port 6543 = pooler mode transaction` | Salah string koneksi | Pakai *Session pooler* port 5432 |
| `Tenant or user not found` | User tanpa `.<ref>` atau region salah | Salin ulang dari Dashboard -> Connect |
| `password authentication failed` | Password salah / belum di-URL-encode | Reset password DB, encode karakter spesial |
| `connection ... timed out` / `Network is unreachable` | Memakai *Direct connection* (IPv6) | Pakai Session pooler (IPv4) |
| `aborting because of server version mismatch` | Klien lebih lama dari server | Langkah PGDG memasang klien 17; naikkan versi bila server >= 18 |
| `permission denied for schema auth/storage` | Role koneksi tanpa hak baca | Laporkan; jangan longgarkan izin tanpa persetujuan |
| `dump kosong` / `tidak memuat data tabel schema public` | Database salah atau kosong | Periksa project/URL; backup dibatalkan otomatis |
| Artifact tidak muncul | `if-no-files-found: error` gagal | Lihat log langkah dump/enkripsi |
| `dekripsi gagal` | Private key tidak cocok dengan recipient saat enkripsi | Pakai key yang sesuai `BACKUP_AGE_RECIPIENT` saat itu |
