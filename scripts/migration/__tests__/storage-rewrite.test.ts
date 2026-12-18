import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  BUCKET_MAP,
  BUCKET_RULES,
  buildObjectPath,
  countOldUrls,
  extensionFor,
  isPrivateBucket,
  isPublicBucket,
  isTwoSegmentPath,
  legacyKeyOfStorageId,
  mapBucket,
  planObject,
  REASON,
  rewriteOldUrls,
  type FileRowLike,
  type Resolution,
  type UserFileRow,
} from "../lib/storage-rewrite.ts";
import { REPO_ROOT } from "../lib/run-dir.ts";
import { privateFileUrl, publicObjectUrl } from "../lib/storage-url.ts";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const userMap = new Map([["legacyA", U1], ["legacyB", U2]]);

const row = (over: Partial<FileRowLike> = {}): FileRowLike => ({
  fileId: "f1",
  bucket: "logos",
  name: "Logo Saya.PNG",
  mimeType: "image/png",
  sizeBytes: 100,
  sha256: "x",
  ownerLegacyUserId: "legacyA",
  ownerSource: "permissions",
  ...over,
});

// --- peta bucket -------------------------------------------------------------------------------

test("peta bucket: 8 bucket 1:1, bucket asing = null", () => {
  assert.equal(Object.keys(BUCKET_MAP).length, 8);
  for (const b of Object.keys(BUCKET_MAP)) assert.equal(mapBucket(b), b);
  assert.equal(mapBucket("bucket-lama-entah"), null);
  assert.equal(mapBucket("__proto__"), null);
  assert.equal(mapBucket("constructor"), null);
});

test("publik/privat: 5 publik, 3 privat", () => {
  for (const b of ["avatars", "creator-banners", "logos", "portfolios", "campaign-assets"]) {
    assert.equal(isPublicBucket(b), true, b);
    assert.equal(isPrivateBucket(b), false, b);
  }
  for (const b of ["deliverables", "fraud-evidence", "user-files"]) {
    assert.equal(isPublicBucket(b), false, b);
    assert.equal(isPrivateBucket(b), true, b);
  }
  assert.equal(isPublicBucket("tak-ada"), false);
  assert.equal(isPrivateBucket("tak-ada"), false);
});

test("anti-drift: BUCKET_RULES sama dengan 0012_storage.sql (publik, ukuran, MIME)", () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, "supabase", "migrations", "0012_storage.sql"), "utf8");
  const block = sql.slice(sql.indexOf("insert into storage.buckets"), sql.indexOf("on conflict (id)"));
  const re = /\(\s*'([^']+)',\s*'[^']+',\s*(true|false),\s*(\d+),\s*(null|array\[([^\]]*)\])\s*\)/g;
  const found: Record<string, { pub: boolean; max: number; mimes: string[] | null }> = {};
  for (const m of block.matchAll(re)) {
    found[m[1]] = { pub: m[2] === "true", max: Number(m[3]), mimes: m[4] === "null" ? null : [...m[5].matchAll(/'([^']+)'/g)].map((x) => x[1]) };
  }
  assert.deepEqual(Object.keys(found).sort(), Object.keys(BUCKET_RULES).sort());
  for (const [id, f] of Object.entries(found)) {
    const r = BUCKET_RULES[id];
    assert.equal(r.public, f.pub, `${id} public`);
    assert.equal(r.maxBytes, f.max, `${id} maxBytes`);
    assert.deepEqual(r.mimes === null ? null : [...r.mimes].sort(), f.mimes === null ? null : [...f.mimes].sort(), `${id} mimes`);
  }
});

// --- path ---------------------------------------------------------------------------------------

test("pembuat path: {uuid}/{fileId}.{ext}, tepat 2 segmen", () => {
  const p = buildObjectPath(U1, "6a8c45ef0023ae", "png");
  assert.equal(p, `${U1}/6a8c45ef0023ae.png`);
  assert.equal(isTwoSegmentPath(p), true);
  assert.equal(isTwoSegmentPath("a/b/c.png"), false);
  assert.equal(isTwoSegmentPath("a.png"), false);
  assert.equal(isTwoSegmentPath("a/../x"), false);
});

test("pembuat path menolak input berbahaya", () => {
  assert.throws(() => buildObjectPath("bukan-uuid", "f1", "png"));
  assert.throws(() => buildObjectPath(U1, "../x", "png"));
  assert.throws(() => buildObjectPath(U1, "a/b", "png"));
  assert.throws(() => buildObjectPath(U1, "f1", "p/ng"));
  assert.throws(() => buildObjectPath(U1, "f1", ""));
});

test("ekstensi: dari nama (huruf kecil), cadangan MIME, terakhir bin", () => {
  assert.equal(extensionFor("Foto.JPG", "image/jpeg"), "jpg");
  assert.equal(extensionFor("tanpa-ekstensi", "image/webp"), "webp");
  assert.equal(extensionFor("a.", "application/pdf"), "pdf");
  assert.equal(extensionFor("a.ekstensi-aneh-sangat-panjang", "image/png"), "png");
  assert.equal(extensionFor("a.b/c", "image/png"), "png");
  assert.equal(extensionFor(undefined, "tak/dikenal"), "bin");
  assert.equal(extensionFor("x.svg", "image/svg+xml; charset=utf-8"), "svg");
});

test("legacyKey: bentuk lama dan path baru menunjuk kunci yang sama", () => {
  assert.equal(legacyKeyOfStorageId("abc123"), "abc123");
  assert.equal(legacyKeyOfStorageId(`${U1}/abc123.png`), "abc123");
  assert.equal(legacyKeyOfStorageId(`${U1}/a.b.c.png`), "a.b.c");
});

// --- rencana upload (owner, bucket, MIME, ukuran) ----------------------------------------------

test("planObject: owner dari permissions dipetakan ke uuid, path memakai nama bersih (tanpa nama asli)", () => {
  const r = planObject(row(), userMap);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.plan.newBucket, "logos");
  assert.equal(r.plan.newUserId, U1);
  assert.equal(r.plan.newPath, `${U1}/f1.png`);
  assert.ok(!r.plan.newPath.includes("Logo"));
});

test("planObject: owner dari DB (ownerSource=db) juga diterima", () => {
  const r = planObject(row({ ownerSource: "db", ownerLegacyUserId: "legacyB" }), userMap);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.plan.newUserId, U2);
});

test("planObject: owner unknown / null / tak terpetakan => owner_tidak_diketahui (tidak menebak)", () => {
  for (const over of [
    { ownerSource: "unknown" as const, ownerLegacyUserId: null },
    { ownerSource: "unknown" as const, ownerLegacyUserId: "legacyA" },
    { ownerSource: "permissions" as const, ownerLegacyUserId: null },
    { ownerSource: "permissions" as const, ownerLegacyUserId: "legacyTakAda" },
  ]) {
    const r = planObject(row(over), userMap);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, REASON.OWNER_TIDAK_DIKETAHUI);
  }
});

test("planObject: bucket asing dan id file tak aman ditolak, bukan crash", () => {
  const a = planObject(row({ bucket: "bucket-asing" }), userMap);
  assert.ok(!a.ok && a.reason === REASON.BUCKET_TIDAK_DIKENAL);
  const b = planObject(row({ fileId: "../etc" }), userMap);
  assert.ok(!b.ok && b.reason === REASON.FILE_ID_TIDAK_AMAN);
});

test("planObject: MIME di luar bucket => mime_tidak_diizinkan; ukuran > batas => ukuran_melebihi_batas", () => {
  const m = planObject(row({ bucket: "avatars", mimeType: "application/pdf" }), userMap);
  assert.ok(!m.ok && m.reason === REASON.MIME);
  const s = planObject(row({ bucket: "avatars", sizeBytes: 5_000_001 }), userMap);
  assert.ok(!s.ok && s.reason === REASON.UKURAN);
  const edge = planObject(row({ bucket: "avatars", sizeBytes: 5_000_000 }), userMap);
  assert.ok(edge.ok);
  // user-files: 20 MiB, bukan 20 MB desimal.
  assert.ok(planObject(row({ bucket: "user-files", mimeType: "application/pdf", sizeBytes: 20 * 1024 * 1024 }), userMap).ok);
  const big = planObject(row({ bucket: "user-files", mimeType: "application/pdf", sizeBytes: 20 * 1024 * 1024 + 1 }), userMap);
  assert.ok(!big.ok && big.reason === REASON.UKURAN);
  // campaign-assets: semua MIME.
  assert.ok(planObject(row({ bucket: "campaign-assets", mimeType: "text/plain" }), userMap).ok);
  // MIME dinormalisasi (parameter + kapital).
  assert.ok(planObject(row({ mimeType: "IMAGE/PNG; charset=binary" }), userMap).ok);
});

test("planObject: file privat nyasar di bucket publik dipindah ke bucket privat", () => {
  const reg = (over: Partial<UserFileRow> = {}): UserFileRow => ({ id: "uf1", user_id: U1, storage_file_id: "f1", bucket_id: "campaign-assets", status: "active", ...over });
  // user_files menyebut bucket publik -> default user-files.
  const a = planObject(row({ bucket: "campaign-assets", mimeType: "application/pdf", name: "kontrak.pdf" }), userMap, reg());
  assert.ok(a.ok);
  if (a.ok) {
    assert.equal(a.plan.newBucket, "user-files");
    assert.equal(a.plan.movedToPrivate, true);
    assert.equal(a.plan.newPath, `${U1}/f1.pdf`);
  }
  // user_files menyebut bucket privat lain -> pakai itu.
  const b = planObject(row({ bucket: "campaign-assets", mimeType: "application/pdf" }), userMap, reg({ bucket_id: "deliverables" }));
  assert.ok(b.ok);
  if (b.ok) assert.equal(b.plan.newBucket, "deliverables");
  // Tidak terdaftar: tetap publik.
  const c = planObject(row({ bucket: "campaign-assets" }), userMap);
  assert.ok(c.ok);
  if (c.ok) assert.equal(c.plan.movedToPrivate, false);
  // File di bucket privat tidak dipindah.
  const d = planObject(row({ bucket: "deliverables", mimeType: "video/mp4" }), userMap, reg({ bucket_id: "deliverables" }));
  assert.ok(d.ok);
  if (d.ok) assert.equal(d.plan.movedToPrivate, false);
  // MIME divalidasi terhadap bucket TUJUAN: text/plain tak boleh masuk user-files.
  const e = planObject(row({ bucket: "campaign-assets", mimeType: "text/plain" }), userMap, reg());
  assert.ok(!e.ok && e.reason === REASON.MIME);
  // Pemilik di user_files beda => ditolak, tidak menebak.
  const f = planObject(row({ bucket: "campaign-assets" }), userMap, reg({ user_id: U2 }));
  assert.ok(!f.ok && f.reason === REASON.OWNER_TIDAK_COCOK);
});

// --- penulisan ulang string URL ------------------------------------------------------------------

const old = (b: string, id: string, kind = "view", q = "?project=proj-uji", host = "https://sgp.cloud.appwrite.io/v1"): string =>
  `${host}/storage/buckets/${b}/files/${id}/${kind}${q}`;

const resolver = (ref: { bucketId: string; fileId: string }): Resolution =>
  ref.bucketId === "deliverables"
    ? { ok: true, url: privateFileUrl("https://app.uji.test", `uf-${ref.fileId}`) }
    : ref.fileId === "hilang"
      ? { ok: false, reason: "url_file_tidak_ada_di_pathmap" }
      : { ok: true, url: publicObjectUrl("https://uji.supabase.test", ref.bucketId, `${U1}/${ref.fileId}.png`) };

test("rewrite: view/download/preview, dengan dan tanpa ?project=, host penuh atau relatif", () => {
  for (const kind of ["view", "download", "preview"]) {
    for (const q of ["?project=proj-uji", ""]) {
      const r = rewriteOldUrls(old("logos", "f1", kind, q), resolver);
      assert.equal(r.changed, true, `${kind}${q}`);
      assert.equal(r.value, `https://uji.supabase.test/storage/v1/object/public/logos/${U1}/f1.png`);
    }
  }
  const rel = rewriteOldUrls("/storage/buckets/logos/files/f1/view?project=proj-uji", resolver);
  assert.equal(rel.value, `https://uji.supabase.test/storage/v1/object/public/logos/${U1}/f1.png`);
  // Query tambahan (mode=admin) pada URL asli ikut terbuang bersama ?project= hanya bila berada di pola; sisanya dibiarkan.
  const extra = rewriteOldUrls(old("logos", "f1", "view", "?project=proj-uji&mode=admin"), resolver);
  assert.ok(extra.value.endsWith("/f1.png&mode=admin"));
});

test("rewrite: bucket privat -> referensi privat /api/files/{id}/url?redirect=1", () => {
  const r = rewriteOldUrls(old("deliverables", "d9"), resolver);
  assert.equal(r.value, "https://app.uji.test/api/files/uf-d9/url?redirect=1");
});

test("rewrite: URL eksternal dan teks biasa tidak berubah", () => {
  for (const v of ["https://drive.google.com/file/d/abc/view", "https://example.com/storage/files/x/view", "catatan biasa", ""]) {
    const r = rewriteOldUrls(v, resolver);
    assert.equal(r.changed, false);
    assert.equal(r.value, v);
    assert.equal(r.matches, 0);
    assert.deepEqual(r.failures, []);
  }
});

test("rewrite: teks di sekitar URL dipertahankan; beberapa URL dalam satu nilai", () => {
  const v = `bukti: ${old("logos", "a")} dan ${old("campaign-assets", "b", "download")}, selesai`;
  const r = rewriteOldUrls(v, resolver);
  assert.equal(r.matches, 2);
  assert.equal(
    r.value,
    `bukti: https://uji.supabase.test/storage/v1/object/public/logos/${U1}/a.png dan https://uji.supabase.test/storage/v1/object/public/campaign-assets/${U1}/b.png, selesai`,
  );
});

test("rewrite: atomik per sel; satu URL gagal => nilai tak berubah + alasan, tanpa URL di detail", () => {
  const v = `${old("logos", "a")} ${old("logos", "hilang")}`;
  const r = rewriteOldUrls(v, resolver);
  assert.equal(r.changed, false);
  assert.equal(r.value, v);
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].reason, "url_file_tidak_ada_di_pathmap");
  assert.ok(!JSON.stringify(r.failures).includes("http"));
});

test("rewrite: ?project= milik project lain ditolak bila expectedProject diset", () => {
  const r = rewriteOldUrls(old("logos", "a", "view", "?project=lain"), resolver, { expectedProject: "proj-uji" });
  assert.equal(r.changed, false);
  assert.equal(r.failures[0].reason, "url_project_asing");
  // tanpa ?project= tetap diterima; project sama diterima.
  assert.equal(rewriteOldUrls(old("logos", "a", "view", ""), resolver, { expectedProject: "proj-uji" }).changed, true);
  assert.equal(rewriteOldUrls(old("logos", "a"), resolver, { expectedProject: "proj-uji" }).changed, true);
});

test("rewrite: URL baru melebihi maxLength ditolak", () => {
  const r = rewriteOldUrls(old("logos", "a"), resolver, { maxLength: 20 });
  assert.equal(r.changed, false);
  assert.equal(r.failures[0].reason, "url_baru_terlalu_panjang");
});

test("rewrite: idempoten (hasil rewrite tidak lagi cocok pola lama)", () => {
  const once = rewriteOldUrls(old("logos", "a"), resolver);
  assert.equal(countOldUrls(once.value), 0);
  const twice = rewriteOldUrls(once.value, resolver);
  assert.equal(twice.changed, false);
  assert.equal(twice.value, once.value);
  assert.equal(countOldUrls(old("logos", "a")), 1);
});
