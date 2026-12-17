# Backup & restore Supabase (Fase 9)

Skrip untuk backup database Supabase terenkripsi (`age`), uji restore lokal, dan arsip file Storage. Dipakai oleh workflow
[`.github/workflows/backup-supabase.yml`](../../../.github/workflows/backup-supabase.yml). Prosedur lengkap, langkah PEMILIK
(keypair, secret GitHub), uji restore bulanan, retensi: [`runbook/backup-restore.md`](../../../docs/marketiv-supabase-migration-v1/runbook/backup-restore.md).

Dump berisi PII dan hash password. Semua hasil ditulis ke luar repo (default `~/migration-data/backups/`), izin `0600`, dan
skrip menolak path di dalam repo. URL/password koneksi hanya lewat env (`PG*`), tidak pernah di argv.

Butuh: `pg_dump`/`pg_restore`/`psql` **>= 17**, `age`, `node >= 20`. Contoh di mesin ini:

```bash
export PATH=$HOME/.brew/bin:$HOME/.brew/opt/postgresql@17/bin:$PATH
```

| File | Fungsi |
|---|---|
| `backup-local.sh` | `pg_dump -Fc` (schema `public`, `auth`, `storage` metadata, `supabase_migrations` bila ada) -> cek `pg_restore --list` -> `age` -> `<root>/backups/<waktu>-<label>.dump.age` (+ `.sha256`, + `.counts.tsv`). |
| `restore-test.sh` | Dekripsi -> `pg_restore` ke Postgres **lokal** (host dipaksa 127.0.0.1/localhost) -> hitung baris tiap tabel `public` -> bandingkan dengan `SOURCE_COUNTS_FILE`; exit 1 bila beda. |
| `verify-roundtrip.sh` | Uji mandiri: 2 cluster PG17 sementara, data dummy, dump -> age -> decrypt -> restore -> bandingkan + kasus negatif. Tanpa jaringan luar. |
| `backup-storage.mjs` | Unduh semua objek semua bucket lewat Storage REST API (service role) ke satu folder + `manifest.json`. Enkripsi dilakukan pemanggil (workflow: `tar | age`). |
| `backup-storage.test.mjs` | Uji `backup-storage.mjs` terhadap server Storage palsu di loopback. |
| `pg-url-env.mjs`, `lib-common.sh` | Pembantu: URL -> env `PG*` tanpa argv, guard host lokal, validasi recipient age, hitungan baris. |

## Backup manual (mis. staging)

```bash
export BACKUP_DB_URL='postgresql://postgres.<ref>:<password-url-encoded>@aws-0-<region>.pooler.supabase.com:5432/postgres'
export AGE_RECIPIENT='age1...'        # PUBLIC key
scripts/migration/backup-supabase/backup-local.sh staging
```

Pooler **SESSION mode port 5432**. Port 6543 (transaction mode) ditolak karena `pg_dump` tidak cocok. Tulis password di
shell lewat `read -rs` atau password manager, bukan langsung di riwayat perintah.

## Uji restore lokal

Siapkan Postgres lokal kosong (mis. `initdb` sementara; database harus ada dan kosong), lalu:

```bash
export AGE_IDENTITY_FILE=~/migration-data/keys/marketiv-backup.age.key   # private key, di luar repo
export RESTORE_TARGET_URL='postgresql://postgres:<pw>@127.0.0.1:55432/restore_test'
export SOURCE_COUNTS_FILE=~/migration-data/backups/<waktu>-staging.dump.age.counts.tsv   # opsional
scripts/migration/backup-supabase/restore-test.sh ~/migration-data/backups/<waktu>-staging.dump.age
```

`RESTORE_STRICT=1` menggagalkan uji bila `pg_restore` melaporkan error apa pun; `RESTORE_SHOW_ERRORS=1` mencetak baris
error (default disembunyikan karena pesan error bisa memuat potongan data).

## Bukti round-trip

```bash
scripts/migration/backup-supabase/verify-roundtrip.sh
node --test scripts/migration/backup-supabase/backup-storage.test.mjs
```

## Catatan age

`age-keygen` >= 1.3 membuat key hybrid pasca-kuantum (`age1pq1...`, ~1960 karakter) secara default. Runner `ubuntu-24.04`
memasang `age` 1.1.1 dari apt yang **tidak** mengenalinya. Buat key klasik: `age-keygen -pq=false -o <file>`
(age lama tanpa flag itu: `age-keygen -o <file>`). `parse_age_recipients` menerima keduanya, tetapi workflow hanya
berjalan dengan key klasik selama runner memakai age 1.1.1.
