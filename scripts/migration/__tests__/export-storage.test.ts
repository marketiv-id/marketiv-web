import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { EXIT, UsageError } from "../lib/exit.ts";
import { runStorageExport, type StorageExportOptions, type StorageManifest } from "../lib/export-storage-run.ts";
import type { FileIndexRow } from "../lib/export-storage-logic.ts";
import { readJsonl } from "../lib/jsonl.ts";
import { readJson } from "../lib/manifest.ts";
import type { StepState } from "../lib/types.ts";
import { makeMockCtx, makeMockFetch, TEST_API_KEY, tmpRun, type Row } from "./export-mock.ts";

const sha = (b: Buffer | string): string => crypto.createHash("sha256").update(b).digest("hex");
const blobOf = (s: string): Buffer => Buffer.from(s);

function meta(id: string, content: Buffer, perms: string[] = [], extra: Record<string, unknown> = {}): Row {
  return { $id: id, name: `${id}.png`, mimeType: "image/png", sizeOriginal: content.length, $createdAt: "2026-02-03T04:05:06.000+00:00", $permissions: perms, ...extra };
}

/** Fixture: 2 bucket, 5 + 1 file. */
function fixture() {
  const blobs: Record<string, Buffer> = {
    "logos/l1": blobOf("logo-satu-isi"),
    "logos/l2": blobOf("logo-dua"),
    "logos/l3": blobOf("logo-tiga-tanpa-pemilik"),
    "logos/l4": blobOf("logo-empat"),
    "logos/l5": blobOf("logo-lima-ukuran-lebih-panjang"),
    "campaign-assets/c1": blobOf("thumb-campaign"),
  };
  const buckets: Record<string, Row[]> = {
    logos: [
      meta("l1", blobs["logos/l1"], ['read("any")', 'read("user:uA")', 'read("user:teman")', 'update("user:uA")', 'delete("user:uA")']),
      meta("l2", blobs["logos/l2"], []), // owner dari DB (umkm_profiles.logoUrl)
      meta("l3", blobs["logos/l3"], ['read("any")']), // unknown
      meta("l4", blobs["logos/l4"], ['update("user:uC")']), // fallback update
      meta("l5", blobs["logos/l5"], ['delete("user:uD")']),
    ],
    "campaign-assets": [meta("c1", blobs["campaign-assets/c1"], [])],
  };
  return { blobs, buckets };
}

function opts(run: ReturnType<typeof tmpRun>["run"], mf: ReturnType<typeof makeMockFetch>, extra: Partial<StorageExportOptions> = {}): StorageExportOptions {
  return {
    run,
    kind: "test",
    target: "local",
    appwriteKind: "staging",
    resume: false,
    dryRun: false,
    concurrency: 2,
    pageSize: 2,
    retry: { maxAttempts: 2, baseMs: 1 },
    fetch: mf.fetch,
    ...extra,
  };
}

/** Tulis export DB tiruan (sumber owner cadangan). */
function writeDbExport(run: ReturnType<typeof tmpRun>["run"]): void {
  const url = (b: string, f: string) => `https://appwrite.contoh.test/v1/storage/buckets/${b}/files/${f}/view?project=proj-uji`;
  const w = (t: string, rows: unknown[]) => fs.writeFileSync(run.p("export", "tables", `${t}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  w("umkm_profiles", [{ $id: "p1", userId: "uB", logoUrl: url("logos", "l2") }]);
  w("campaigns", [{ $id: "k1", umkmId: "uE", thumbnailUrl: url("campaign-assets", "c1") }]);
}

test("storage: paginasi file lintas halaman, blob + sha256, _files.jsonl, owner, manifest", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    writeDbExport(t.run);
    const { ctx } = makeMockCtx({ buckets });
    const mf = makeMockFetch(blobs);
    const res = await runStorageExport(ctx, opts(t.run, mf));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(res.files, 6);
    assert.equal(res.failed, 0);

    // semua blob terunduh, isi persis sama, izin 0600, tanpa .part
    for (const [key, buf] of Object.entries(blobs)) {
      const [b, id] = key.split("/");
      const p = t.run.p("storage", b, "blobs", id);
      assert.deepEqual(fs.readFileSync(p), buf);
      assert.equal(fs.statSync(p).mode & 0o777, 0o600);
    }
    assert.deepEqual(fs.readdirSync(t.run.p("storage", "logos", "blobs")).filter((f) => f.endsWith(".part")), []);

    const idx = await readJsonl<FileIndexRow>(t.run.p("storage", "logos", "_files.jsonl"));
    assert.deepEqual(idx.map((r) => r.fileId), ["l1", "l2", "l3", "l4", "l5"]);
    const byId = Object.fromEntries(idx.map((r) => [r.fileId, r]));
    // sha256 + ukuran dihitung dari blob terunduh
    assert.equal(byId.l1.sha256, sha(blobs["logos/l1"]));
    assert.equal(byId.l1.sizeBytes, blobs["logos/l1"].length);
    assert.equal(byId.l1.bucket, "logos");
    assert.equal(byId.l1.name, "l1.png");
    assert.equal(byId.l1.mimeType, "image/png");
    assert.equal(byId.l1.createdAt, "2026-02-03T04:05:06.000+00:00");
    assert.deepEqual(byId.l1.permissions, ['read("any")', 'read("user:uA")', 'read("user:teman")', 'update("user:uA")', 'delete("user:uA")']);
    // owner
    assert.deepEqual([byId.l1.ownerLegacyUserId, byId.l1.ownerSource, byId.l1.sharedWithLegacyUserIds], ["uA", "permissions", ["teman"]]);
    assert.deepEqual([byId.l2.ownerLegacyUserId, byId.l2.ownerSource], ["uB", "db"]);
    assert.deepEqual([byId.l3.ownerLegacyUserId, byId.l3.ownerSource], [null, "unknown"]);
    assert.deepEqual([byId.l4.ownerLegacyUserId, byId.l4.ownerSource], ["uC", "permissions"]);
    const ca = await readJsonl<FileIndexRow>(t.run.p("storage", "campaign-assets", "_files.jsonl"));
    assert.deepEqual([ca[0].ownerLegacyUserId, ca[0].ownerSource], ["uE", "db"]);

    const m = readJson<StorageManifest>(t.run.p("storage", "manifest.json"))!;
    assert.equal(m.complete, true);
    assert.equal(m.buckets.logos.files, 5);
    assert.equal(m.buckets.logos.bytes, ["l1", "l2", "l3", "l4", "l5"].reduce((s, i) => s + blobs[`logos/${i}`].length, 0));
    assert.equal(m.buckets.logos.sha256ofIndex, sha(fs.readFileSync(t.run.p("storage", "logos", "_files.jsonl"))));
    assert.equal(m.buckets.logos.appwriteTotal, 5);
    assert.deepEqual(m.totals, { files: 6, bytes: Object.values(blobs).reduce((s, b) => s + b.length, 0), failed: 0 });
    assert.equal(readJson<StepState>(t.run.p("state", "export-storage.json"))!.status, "done");
    assert.ok(!fs.existsSync(t.run.p("rejects", "export-storage.jsonl")));
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "_files.progress.jsonl")));
    // header kunci terkirim, tapi tidak bocor ke log/state/manifest/index
    assert.ok(mf.headers.every((h) => h["X-Appwrite-Key"] === TEST_API_KEY));
    for (const f of [t.run.p("logs", "export-storage.jsonl"), t.run.p("state", "export-storage.json"), t.run.p("run.json"), t.run.p("storage", "manifest.json"), t.run.p("storage", "logos", "_files.jsonl")]) {
      const s = fs.readFileSync(f, "utf8");
      assert.ok(!s.includes(TEST_API_KEY), `kunci bocor di ${path.basename(f)}`);
      assert.ok(!s.includes("/download"), `URL unduhan bocor di ${path.basename(f)}`);
    }
  } finally {
    t.cleanup();
  }
});

test("storage: ukuran terunduh != metadata => reject + exit 1, tanpa blob/.part, file lain tetap", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const served = { ...blobs, "logos/l2": blobOf("logo-dua-terpotong!!!!") }; // server memberi isi lain ukuran
    const { ctx } = makeMockCtx({ buckets });
    const res = await runStorageExport(ctx, opts(t.run, makeMockFetch(served)));
    assert.equal(res.exitCode, EXIT.REJECTS);
    assert.equal(res.failed, 1);
    const rej = await readJsonl<{ sourceTable: string; sourceId: string; reason: string; detail: Record<string, number> }>(t.run.p("rejects", "export-storage.jsonl"));
    assert.equal(rej.length, 1);
    assert.deepEqual([rej[0].sourceTable, rej[0].sourceId, rej[0].reason], ["storage/logos", "l2", "size-mismatch"]);
    assert.deepEqual(rej[0].detail, { expected: blobs["logos/l2"].length, actual: served["logos/l2"].length });
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "blobs", "l2")));
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "blobs", "l2.part")));
    const idx = await readJsonl<FileIndexRow>(t.run.p("storage", "logos", "_files.jsonl"));
    assert.deepEqual(idx.map((r) => r.fileId), ["l1", "l3", "l4", "l5"]);
    const m = readJson<StorageManifest>(t.run.p("storage", "manifest.json"))!;
    assert.equal(m.complete, false);
    assert.equal(m.totals.failed, 1);
    assert.equal(m.buckets.logos.appwriteTotal, 5);
    assert.equal(readJson<StepState>(t.run.p("state", "export-storage.json"))!.status, "failed");
    const logs = await readJsonl<{ level: string; event: string; id?: string }>(t.run.p("logs", "export-storage.jsonl"));
    assert.ok(logs.some((l) => l.level === "error" && l.event === "file-rejected" && l.id === "l2"));
  } finally {
    t.cleanup();
  }
});

test("storage: HTTP 404 pada unduhan = reject (tidak diulang), file lain tetap", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const served = { ...blobs };
    delete served["logos/l3"];
    const mf = makeMockFetch(served);
    const res = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf));
    assert.equal(res.exitCode, EXIT.REJECTS);
    const rej = await readJsonl<{ sourceId: string; reason: string }>(t.run.p("rejects", "export-storage.jsonl"));
    assert.deepEqual(rej.map((r) => [r.sourceId, r.reason]), [["l3", "download-http-404"]]);
    assert.equal(mf.requests.filter((k) => k === "logos/l3").length, 1);
  } finally {
    t.cleanup();
  }
});

test("storage: --resume melewati file dengan ukuran + sha256 cocok; blob rusak diunduh ulang", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, makeMockFetch(blobs)));

    const mf2 = makeMockFetch(blobs);
    const res = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf2, { resume: true }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(res.skipped, 6);
    assert.equal(mf2.requests.length, 0, "tidak ada unduhan saat semua cocok");
    assert.equal(readJson<StorageManifest>(t.run.p("storage", "manifest.json"))!.totals.files, 6);

    // rusak isi (ukuran sama, sha beda) -> hanya file itu diunduh ulang
    fs.writeFileSync(t.run.p("storage", "logos", "blobs", "l4"), "X".repeat(blobs["logos/l4"].length));
    // rusak ukuran -> diunduh ulang
    fs.appendFileSync(t.run.p("storage", "campaign-assets", "blobs", "c1"), "tambahan");
    const mf3 = makeMockFetch(blobs);
    const res3 = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf3, { resume: true }));
    assert.equal(res3.exitCode, EXIT.OK);
    assert.deepEqual([...mf3.requests].sort(), ["campaign-assets/c1", "logos/l4"]);
    assert.deepEqual(fs.readFileSync(t.run.p("storage", "logos", "blobs", "l4")), blobs["logos/l4"]);

    // tanpa --resume: semuanya diunduh ulang
    const mf4 = makeMockFetch(blobs);
    await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf4));
    assert.equal(mf4.requests.length, 6);
  } finally {
    t.cleanup();
  }
});

test("storage: atomik. aliran putus di tengah => tak ada blob/.part; resume hanya mengunduh yang belum", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const putus = (key: string): Response | undefined => {
      if (key !== "logos/l3") return undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("separuh-"));
        },
        pull(c) {
          c.error(new Error("koneksi putus"));
        },
      });
      return new Response(body, { status: 200 });
    };
    const mf = makeMockFetch(blobs, putus);
    await assert.rejects(() => runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf, { concurrency: 1 })), /koneksi putus/);
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "blobs", "l3")));
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "blobs", "l3.part")));
    assert.equal(mf.requests.filter((k) => k === "logos/l3").length, 2, "diulang sesuai maxAttempts lalu menyerah");
    assert.equal(readJson<StepState>(t.run.p("state", "export-storage.json"))!.status, "failed");
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "_files.jsonl")), "indeks final belum ada");
    // progres berkas selesai tersimpan
    const prog = await readJsonl<FileIndexRow>(t.run.p("storage", "logos", "_files.progress.jsonl"));
    assert.deepEqual(prog.map((r) => r.fileId), ["l1", "l2"]);

    const mf2 = makeMockFetch(blobs);
    const res = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf2, { resume: true, concurrency: 1 }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.deepEqual([...mf2.requests].sort(), ["logos/l3", "logos/l4", "logos/l5"]); // bucket diurut menurut $id: campaign-assets sudah selesai
    assert.equal(res.skipped, 3);
    assert.ok(!fs.existsSync(t.run.p("storage", "logos", "_files.progress.jsonl")));
    assert.equal((await readJsonl(t.run.p("storage", "logos", "_files.jsonl"))).length, 5);
  } finally {
    t.cleanup();
  }
});

test("storage: error jaringan sementara (tanpa kode) diulang lalu berhasil", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const mf = makeMockFetch(blobs, (key, attempt) => (key === "logos/l1" && attempt === 1 ? new TypeError("fetch failed") : undefined));
    const res = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(mf.requests.filter((k) => k === "logos/l1").length, 2);
  } finally {
    t.cleanup();
  }
});

test("storage: total Appwrite != jumlah file terdaftar => reject + exit 1", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const { ctx } = makeMockCtx({ buckets, totalOverride: { "bucket:logos": 9 } });
    const res = await runStorageExport(ctx, opts(t.run, makeMockFetch(blobs)));
    assert.equal(res.exitCode, EXIT.REJECTS);
    const rej = await readJsonl<{ sourceTable: string; sourceId: string; reason: string }>(t.run.p("rejects", "export-storage.jsonl"));
    assert.deepEqual([rej[0].sourceTable, rej[0].sourceId, rej[0].reason], ["storage/logos", "*", "list-total-mismatch"]);
  } finally {
    t.cleanup();
  }
});

test("storage: --dry-run hanya list + total (tanpa unduhan, tanpa tulis)", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const mf = makeMockFetch(blobs);
    const { ctx, calls } = makeMockCtx({ buckets });
    const res = await runStorageExport(ctx, opts(t.run, mf, { dryRun: true }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(res.dryRun, true);
    assert.equal(res.files, 6);
    assert.equal(res.bytes, Object.values(blobs).reduce((s, b) => s + b.length, 0));
    assert.equal(mf.requests.length, 0);
    assert.deepEqual(fs.readdirSync(t.run.p("storage")), []);
    assert.ok(!fs.existsSync(t.run.p("state", "export-storage.json")));
    assert.ok(calls.every((c) => c.startsWith("storage.list")));
  } finally {
    t.cleanup();
  }
});

test("storage: --only (bucket), --limit (parsial), bucket tak dikenal = UsageError", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    await assert.rejects(() => runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, makeMockFetch(blobs), { only: ["nope"] })), UsageError);

    const mf = makeMockFetch(blobs);
    const res = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf, { only: ["logos"], limit: 3 }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(res.files, 3);
    assert.equal(mf.requests.length, 3);
    assert.ok(!fs.existsSync(t.run.p("storage", "campaign-assets", "_files.jsonl")));
    const m = readJson<StorageManifest>(t.run.p("storage", "manifest.json"))!;
    assert.equal(m.complete, false);
    assert.equal(m.buckets.logos.appwriteTotal, 5);

    // subset kedua menggabung manifest lama
    await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, makeMockFetch(blobs), { only: ["campaign-assets"] }));
    const m2 = readJson<StorageManifest>(t.run.p("storage", "manifest.json"))!;
    assert.deepEqual(Object.keys(m2.buckets).sort(), ["campaign-assets", "logos"]);
    assert.equal(m2.totals.files, 4);
  } finally {
    t.cleanup();
  }
});

test("storage: hanya list + GET (Proxy melempar bila ada tulis; fetch menolak non-GET)", async () => {
  const t = tmpRun();
  try {
    const { blobs, buckets } = fixture();
    const mf = makeMockFetch(blobs);
    const { ctx, calls } = makeMockCtx({ buckets });
    await runStorageExport(ctx, opts(t.run, mf));
    for (const c of calls) assert.ok(c === "storage.listBuckets" || c === "storage.listFiles", `panggilan tak diizinkan: ${c}`);
    await assert.rejects(() => mf.fetch("https://x.test/storage/buckets/a/files/b/download", { method: "DELETE" }), /NON-GET/);
    assert.throws(() => (ctx.storage as unknown as { deleteFile: () => void }).deleteFile(), /NON-BACA/);
  } finally {
    t.cleanup();
  }
});

test("storage: ID file tidak aman (path traversal) ditolak, tidak pernah diunduh", async () => {
  const t = tmpRun();
  try {
    const buckets: Record<string, Row[]> = { logos: [meta("../../escape", blobOf("x"))] };
    const mf = makeMockFetch({});
    const res = await runStorageExport(makeMockCtx({ buckets }).ctx, opts(t.run, mf));
    assert.equal(res.exitCode, EXIT.REJECTS);
    assert.equal(mf.requests.length, 0);
    const rej = await readJsonl<{ reason: string }>(t.run.p("rejects", "export-storage.jsonl"));
    assert.equal(rej[0].reason, "unsafe-file-id");
  } finally {
    t.cleanup();
  }
});
