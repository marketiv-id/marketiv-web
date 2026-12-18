#!/usr/bin/env node
/**
 * Unduh SEMUA objek Supabase Storage (semua bucket) lewat Storage REST API ke satu folder, plus manifest.json.
 * Tanpa dependensi npm (hanya fetch bawaan Node >= 20). READ-ONLY terhadap Supabase: hanya GET + POST list.
 *
 * Folder hasil berisi PII/dokumen pengguna: workflow memasukkannya ke tar -> age (enkripsi) tanpa menulis tar plaintext.
 * Skrip ini TIDAK mengenkripsi; jangan taruh --out di dalam repo (ditolak).
 *
 * Env WAJIB:
 *   SUPABASE_URL                  https://<ref>.supabase.co   (http hanya untuk 127.0.0.1/localhost, untuk uji)
 *   SUPABASE_SERVICE_ROLE_KEY     service role key (tidak pernah dicetak)
 * Opsi:
 *   --out <dir>                   folder hasil (WAJIB, harus belum ada / kosong, di luar repo)
 *   --page-size <n>               ukuran halaman list (default 1000; maks server 1500)
 *   --concurrency <n>             unduhan paralel (default 4)
 *
 * Struktur hasil:
 *   manifest.json                 bucket (config) + tiap objek: nama asli, ukuran, mimetype, updated_at, stored_as
 *   objects/<bucket>/<nama objek> isi file; nama tak aman (.., kosong) atau bentrok file/folder -> _unsafe/<sha256>
 *
 * Exit 1 bila: tidak ada bucket, request gagal setelah retry, ukuran unduhan tidak cocok dengan metadata.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const die = (msg) => {
  console.error(`backup-storage: ${msg}`);
  process.exit(1);
};

const BASE_URL_RAW = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!BASE_URL_RAW) die("env SUPABASE_URL belum diset");
if (!KEY) die("env SUPABASE_SERVICE_ROLE_KEY belum diset");
let base;
try {
  base = new URL(BASE_URL_RAW);
} catch {
  die("SUPABASE_URL bukan URL valid");
}
const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
if (base.protocol !== "https:" && !(base.protocol === "http:" && isLoopback)) {
  die("SUPABASE_URL harus https:// (key tidak boleh lewat http selain loopback uji)");
}
const API = base.origin + "/storage/v1";

const outArg = arg("--out");
if (!outArg) die("--out <dir> wajib");
const outDir = path.resolve(outArg);
const repoRoot = path.resolve(new URL("../../..", import.meta.url).pathname);
if (outDir === repoRoot || outDir.startsWith(repoRoot + path.sep)) die("--out harus di luar repo (isi berupa file pengguna)");
if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) die("--out sudah ada dan tidak kosong");
const PAGE = Math.min(Math.max(parseInt(arg("--page-size") || "1000", 10) || 1000, 1), 1500);
const CONC = Math.min(Math.max(parseInt(arg("--concurrency") || "4", 10) || 4, 1), 16);

const headers = { Authorization: `Bearer ${KEY}`, apikey: KEY };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch + retry (429/5xx/jaringan). Pesan galat tidak memuat header/key.
async function request(method, urlPath, { body, stream = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(API + urlPath, {
        method,
        headers: body ? { ...headers, "Content-Type": "application/json" } : headers,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (attempt >= 3) throw new Error(`${method} ${urlPath.split("?")[0]} gagal jaringan: ${e.cause?.code || e.name}`);
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (res.ok) return stream ? res : res.json();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 3) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`${method} ${urlPath.split("?")[0]} -> HTTP ${res.status}`);
    }
    await res.body?.cancel().catch(() => {});
    await sleep(1000 * 2 ** attempt);
  }
}

const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

// Daftar rekursif satu bucket (folder = entri dengan id null).
async function listBucket(bucket) {
  const objects = [];
  const pending = [""];
  while (pending.length) {
    const prefix = pending.pop();
    for (let offset = 0; ; offset += PAGE) {
      const items = await request("POST", `/object/list/${encodeURIComponent(bucket)}`, {
        body: { prefix, limit: PAGE, offset, sortBy: { column: "name", order: "asc" } },
      });
      for (const it of items) {
        const full = prefix + it.name;
        if (it.id === null || it.id === undefined) pending.push(full + "/");
        else objects.push({ name: full, size: Number(it.metadata?.size ?? it.metadata?.contentLength ?? NaN), mimetype: it.metadata?.mimetype ?? null, updated_at: it.updated_at ?? null });
      }
      if (items.length < PAGE) break;
    }
  }
  objects.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return objects;
}

// Penentuan lokasi file: nama asli bila aman dan tidak bentrok; selain itu _unsafe/<sha256>.
const usedFiles = new Set();
const usedDirs = new Set();
function placeFor(bucketDirName, objectName) {
  const segs = objectName.split("/");
  const unsafe = segs.some((s) => s === "" || s === "." || s === ".." || s.includes("\0") || s.includes("\\"));
  const rel = ["objects", bucketDirName, ...segs];
  const parents = [];
  for (let i = 1; i < rel.length; i++) parents.push(rel.slice(0, i).join("/"));
  const relPath = rel.join("/");
  const clash = parents.some((p) => usedFiles.has(p)) || usedDirs.has(relPath) || usedFiles.has(relPath);
  if (unsafe || clash) {
    return `_unsafe/${crypto.createHash("sha256").update(`${bucketDirName}\0${objectName}`).digest("hex")}`;
  }
  usedFiles.add(relPath);
  for (const p of parents) usedDirs.add(p);
  return relPath;
}

async function download(bucket, obj, storedAs) {
  const dest = path.join(outDir, storedAs);
  const resolved = path.resolve(dest);
  if (!resolved.startsWith(outDir + path.sep)) throw new Error("path keluar dari folder hasil (dibatalkan)");
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
  const res = await request("GET", `/object/authenticated/${encodeURIComponent(bucket)}/${encPath(obj.name)}`, { stream: true });
  const ws = fs.createWriteStream(resolved, { mode: 0o600 });
  await pipeline(Readable.fromWeb(res.body), ws);
  const bytes = fs.statSync(resolved).size;
  if (Number.isFinite(obj.size) && bytes !== obj.size) {
    throw new Error(`ukuran ${bucket}/<objek> tidak cocok: unduh ${bytes} != metadata ${obj.size}`);
  }
  return bytes;
}

async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

const buckets = await request("GET", "/bucket");
if (!Array.isArray(buckets) || buckets.length === 0) die("tidak ada bucket terbaca (URL/key salah?). Backup Storage DIBATALKAN.");

const manifest = { createdAt: new Date().toISOString(), buckets: {}, objects: [] };
let totalObjects = 0;
let totalBytes = 0;
for (const b of buckets) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(b.name) || b.name === "..") die("nama bucket tidak aman sebagai nama folder; dibatalkan");
  const objs = await listBucket(b.name);
  const bucketDir = b.name; // id bucket Supabase sudah slug aman; dijaga lagi di placeFor/download
  let bytes = 0;
  const entries = objs.map((o) => ({ ...o, bucket: b.name, stored_as: placeFor(bucketDir, o.name) }));
  await pool(entries, CONC, async (e) => {
    const n = await download(b.name, e, e.stored_as); // jangan `bytes += await ...` (nilai lama terbaca sebelum await)
    bytes += n;
  });
  manifest.buckets[b.name] = {
    public: !!b.public,
    file_size_limit: b.file_size_limit ?? null,
    allowed_mime_types: b.allowed_mime_types ?? null,
    objects: entries.length,
    bytes,
  };
  manifest.objects.push(...entries.map(({ bucket, name, size, mimetype, updated_at, stored_as }) => ({ bucket, name, size: Number.isFinite(size) ? size : null, mimetype, updated_at, stored_as })));
  totalObjects += entries.length;
  totalBytes += bytes;
  console.error(`bucket ${b.name}: ${entries.length} objek, ${bytes} byte`);
}
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
console.error(`SELESAI: ${buckets.length} bucket, ${totalObjects} objek, ${totalBytes} byte`);
if (totalObjects === 0) console.error("PERINGATAN: 0 objek di semua bucket (wajar hanya bila Storage memang kosong).");
