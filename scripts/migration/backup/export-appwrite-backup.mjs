/**
 * Backup lengkap Appwrite produksi ke satu arsip .7z terenkripsi (AES-256, nama file ikut dienkripsi).
 *
 * READ-ONLY terhadap Appwrite: hanya GET. Tidak menulis apa pun ke Appwrite.
 *
 * Isi arsip:
 *   manifest.json            jumlah baris/file/user, waktu backup, project & database
 *   schema/tables.json       metadata tabel (kolom, index, permission)
 *   schema/buckets.json      metadata bucket
 *   schema/functions.json    konfigurasi Function (tanpa nilai variabel/secret)
 *   tables/<tableId>.json    semua baris tiap tabel, apa adanya ($id, $permissions, $createdAt, ...)
 *   auth/users.json          semua akun Auth, termasuk hash password (PII, rahasia)
 *   storage/<bucket>/files.json        metadata file
 *   storage/<bucket>/<fileId>/<nama>   isi file
 *
 * Env:
 *   APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY, APPWRITE_DATABASE_ID   (produksi, key read-only)
 *   BACKUP_PASSWORD   kata sandi arsip, min. 12 karakter, tanpa baris baru (wajib, kecuali --no-encrypt)
 *   SEVENZIP_BIN      (opsional) path biner 7za; default biner dari paket 7zip-bin
 *
 * Kata sandi TIDAK PERNAH masuk argv 7za (argv terlihat di daftar proses, `ps`/`/proc/<pid>/cmdline`, oleh user lain di
 * mesin yang sama). Caranya: 7za dipanggil dengan `-p` TANPA nilai, sehingga ia menanyakan kata sandi lewat stdin;
 * skrip mengirimnya lewat pipa stdin (spawnSync input). Satu nilai di env proses induk hanya terbaca pemilik proses.
 * Uji buka/tes memakai prompt yang sama (`t`/`x` tanpa -p; 7za bertanya sendiri untuk arsip terenkripsi).
 * Setelah dibuat, arsip DIVERIFIKASI: terbuka dengan kata sandi benar, ditolak dengan kata sandi salah, dan ditolak
 * tanpa kata sandi (nama file ikut terenkripsi). Pemeriksaan terakhir wajib: 7za 16.02 (bawaan 7zip-bin) membuat arsip
 * TANPA enkripsi secara diam-diam bila stdin kosong (EOF), jadi tanpa verifikasi itu backup bisa tak terenkripsi.
 *
 * Opsi:
 *   --endpoint <url>   timpa APPWRITE_ENDPOINT (mis. https://sgp.cloud.appwrite.io/v1 bila custom domain diblok)
 *   --out-dir <dir>    folder hasil, WAJIB di luar repo (default: ./backup-out dari folder saat ini; ditolak bila di dalam repo)
 *   --no-encrypt       hanya untuk uji: tulis folder mentah tanpa membuat arsip
 *   --self-test-archive  uji pembuatan+verifikasi arsip terenkripsi dengan DATA DUMMY; tidak menyentuh Appwrite/jaringan,
 *                        tidak butuh env Appwrite (butuh BACKUP_PASSWORD)
 *
 * Jalankan (di sesi cloud butuh proxy):
 *   cd scripts/migration/backup && npm ci
 *   NODE_USE_ENV_PROXY=1 node export-appwrite-backup.mjs --out-dir /path/di/luar/repo
 *
 * Buka arsip: `7z x marketiv-appwrite-backup-<waktu>.7z` lalu masukkan kata sandi di prompt, atau klik dua kali di file manager.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const NO_ENCRYPT = process.argv.includes("--no-encrypt");

// ---- Arsip terenkripsi: kata sandi hanya lewat stdin 7za, tidak pernah argv ----
function sevenZipPath() {
  const p = process.env.SEVENZIP_BIN || require("7zip-bin").path7za;
  try {
    fs.chmodSync(p, 0o755);
  } catch {
    /* biner sistem milik root: abaikan */
  }
  return p;
}
function assertPassword(pw) {
  if (!pw || pw.length < 12) throw new Error("BACKUP_PASSWORD minimal 12 karakter.");
  if (/[\r\n\0]/.test(pw)) throw new Error("BACKUP_PASSWORD tidak boleh berisi baris baru/NUL (dibaca per baris dari stdin).");
}
/** Jalankan 7za; `stdin` dikirim lewat pipa. Mengembalikan exit code (tanpa pernah menaruh kata sandi di argv). */
function sz(args, stdin) {
  const r = spawnSync(sevenZipPath(), args, { input: stdin ?? "", stdio: ["pipe", "ignore", "ignore"] });
  if (r.error) throw r.error;
  return r.status;
}
function createEncryptedArchive(sourceGlob, archive, password) {
  assertPassword(password);
  // `-p` tanpa nilai => 7za bertanya kata sandi + konfirmasi (2 baris) dari stdin.
  const rc = sz(["a", "-t7z", "-mhe=on", "-p", archive, sourceGlob], `${password}\n${password}\n`);
  if (rc !== 0) throw new Error(`7za a gagal (exit ${rc})`);
  verifyEncryptedArchive(archive, password);
}
function verifyEncryptedArchive(archive, password) {
  // `t` tanpa -p: untuk arsip terenkripsi 7za bertanya kata sandi dari stdin.
  if (sz(["t", archive], `${password}\n`) !== 0) throw new Error("Verifikasi arsip gagal: tidak terbuka dengan kata sandi yang benar.");
  if (sz(["t", archive], "kata-sandi-salah-xyz\n") === 0) throw new Error("Verifikasi arsip gagal: terbuka dengan kata sandi SALAH.");
  if (sz(["l", archive], "") === 0) throw new Error("Verifikasi arsip gagal: arsip terbuka TANPA kata sandi (tidak terenkripsi / nama file terbuka). Dibatalkan.");
}

if (process.argv.includes("--self-test-archive")) {
  const pw = process.env.BACKUP_PASSWORD;
  assertPassword(pw);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "appwrite-backup-selftest-"));
  try {
    const src = path.join(tmp, "src", "tables");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "dummy.json"), JSON.stringify([{ $id: "dummy-1", email: "dummy@example.invalid" }]));
    fs.writeFileSync(path.join(tmp, "src", "manifest.json"), "{}");
    const archive = path.join(tmp, "dummy.7z");
    createEncryptedArchive(`${path.join(tmp, "src")}/*`, archive, pw);
    const out = path.join(tmp, "out");
    fs.mkdirSync(out);
    if (sz(["x", `-o${out}`, archive], `${pw}\n`) !== 0) throw new Error("ekstrak gagal");
    const got = fs.readFileSync(path.join(out, "tables", "dummy.json"), "utf8");
    if (!got.includes("dummy-1")) throw new Error("isi hasil ekstrak tidak cocok");
    console.log("self-test arsip: LULUS (buat, verifikasi terenkripsi, ekstrak; kata sandi hanya lewat stdin)");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(0);
}

const need = ["APPWRITE_PROJECT_ID", "APPWRITE_API_KEY", "APPWRITE_DATABASE_ID"];
if (!NO_ENCRYPT) need.push("BACKUP_PASSWORD");
const missing = need.filter((n) => !process.env[n]);
if (missing.length) throw new Error(`Env wajib belum diset: ${missing.join(", ")}`);

const ENDPOINT = (arg("--endpoint") || process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/+$/, "");
const PROJECT = process.env.APPWRITE_PROJECT_ID;
if (!/^https:\/\/([a-z0-9-]+\.)*cloud\.appwrite\.io(\/|$)/.test(ENDPOINT)) { console.error("APPWRITE_ENDPOINT harus https://<region>.cloud.appwrite.io"); process.exit(3); }
if (PROJECT !== "6a8c45ef0023ae195594") { console.error("APPWRITE_PROJECT_ID bukan project produksi yang diizinkan (6a8c45ef0023ae195594)"); process.exit(3); }
const KEY = process.env.APPWRITE_API_KEY;
const DB = process.env.APPWRITE_DATABASE_ID;

const repoRoot = path.resolve(new URL("../../..", import.meta.url).pathname);
const outRoot = path.resolve(arg("--out-dir") || path.join(process.cwd(), "backup-out"));
if (outRoot === repoRoot || outRoot.startsWith(repoRoot + path.sep)) {
  throw new Error("--out-dir harus di luar repo: backup berisi PII dan hash password.");
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const name = `marketiv-appwrite-backup-${stamp}`;
const work = path.join(outRoot, name);
fs.mkdirSync(work, { recursive: true, mode: 0o700 });

const headers = { "X-Appwrite-Project": PROJECT, "X-Appwrite-Key": KEY };
async function get(pathname, queries = [], { raw = false } = {}) {
  let url = ENDPOINT + pathname;
  if (queries.length) url += "?" + queries.map((q) => "queries[]=" + encodeURIComponent(JSON.stringify(q))).join("&");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers });
    if (res.ok) return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
    const text = await res.text();
    if (attempt >= 3 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`${res.status} GET ${pathname} :: ${text.slice(0, 200)}`);
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}
async function listAll(pathname, key) {
  const out = [];
  let cursor = null;
  for (;;) {
    const q = [{ method: "limit", values: [100] }];
    if (cursor) q.push({ method: "cursorAfter", values: [cursor] });
    const items = (await get(pathname, q))[key] || [];
    out.push(...items);
    if (items.length < 100) return out;
    cursor = items[items.length - 1].$id;
  }
}
const write = (rel, data) => {
  const p = path.join(work, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2), { mode: 0o600 });
};
const safe = (s) => String(s).replace(/[^\w.\-]+/g, "_").slice(0, 120) || "file";

const manifest = { createdAt: new Date().toISOString(), endpoint: ENDPOINT, projectId: PROJECT, databaseId: DB, tables: {}, buckets: {}, authUsers: 0 };

// Skema + baris
const tables = await listAll(`/tablesdb/${DB}/tables`, "tables");
write("schema/tables.json", tables);
for (const t of tables) {
  const rows = await listAll(`/tablesdb/${DB}/tables/${t.$id}/rows`, "rows");
  write(`tables/${t.$id}.json`, rows);
  manifest.tables[t.$id] = rows.length;
}
console.error(`tabel: ${tables.length}, baris: ${Object.values(manifest.tables).reduce((a, n) => a + n, 0)}`);

// Auth
const users = await listAll("/users", "users");
write("auth/users.json", users);
manifest.authUsers = users.length;
console.error(`user Auth: ${users.length}`);

// Function (konfigurasi saja; nilai variabel tidak diambil)
try {
  const fns = await listAll("/functions", "functions");
  write("schema/functions.json", fns);
  manifest.functions = fns.length;
} catch (e) {
  manifest.functions = `gagal dibaca: ${String(e.message).slice(0, 80)}`;
}

// Storage
const buckets = await listAll("/storage/buckets", "buckets");
write("schema/buckets.json", buckets);
for (const b of buckets) {
  const files = await listAll(`/storage/buckets/${b.$id}/files`, "files");
  write(`storage/${b.$id}/files.json`, files);
  let bytes = 0;
  for (const f of files) {
    const data = await get(`/storage/buckets/${b.$id}/files/${f.$id}/download`, [], { raw: true });
    if (f.sizeOriginal && data.length !== f.sizeOriginal) {
      throw new Error(`Ukuran file ${b.$id}/${f.$id} tidak cocok: ${data.length} ≠ ${f.sizeOriginal}`);
    }
    write(`storage/${b.$id}/${f.$id}/${safe(f.name)}`, data);
    bytes += data.length;
  }
  manifest.buckets[b.$id] = { files: files.length, bytes };
}
console.error(`bucket: ${buckets.length}, file: ${Object.values(manifest.buckets).reduce((a, b) => a + b.files, 0)}`);
write("manifest.json", manifest);

if (NO_ENCRYPT) {
  console.log(JSON.stringify({ folder: work, manifest }, null, 2));
  process.exit(0);
}

// Arsip terenkripsi (kata sandi via stdin; diverifikasi di createEncryptedArchive)
const archive = path.join(outRoot, `${name}.7z`);
createEncryptedArchive(`${work}/*`, archive, process.env.BACKUP_PASSWORD);
fs.rmSync(work, { recursive: true, force: true }); // hapus folder mentah; yang tersisa hanya arsip terenkripsi
console.log(JSON.stringify({ archive, sizeBytes: fs.statSync(archive).size, manifest }, null, 2));
