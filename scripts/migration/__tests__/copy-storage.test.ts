import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { loadPathMap } from "../lib/copy-storage-common.ts";
import { runCopyStorage, type CopyStorageOptions, type CopyStorageResult } from "../lib/copy-storage-run.ts";
import { EXIT, PrereqError } from "../lib/exit.ts";
import { readJsonl } from "../lib/jsonl.ts";
import { readJson } from "../lib/manifest.ts";
import type { PathMapEntry } from "../lib/copy-storage-common.ts";
import type { StepState } from "../lib/types.ts";
import { APP, MemDb, MemStorage, oldUrl, SUPA, tmpRun, writeExport, type FixtureFile } from "./copy-storage-mock.ts";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

function setup(buckets: Record<string, FixtureFile[]>) {
  const t = tmpRun();
  writeExport(t.run, buckets);
  const db = new MemDb();
  db.userMap.set("legacyA", U1);
  db.userMap.set("legacyB", U2);
  const storage = new MemStorage();
  const go = (over: Partial<CopyStorageOptions> = {}): Promise<CopyStorageResult> =>
    runCopyStorage(
      { db, storage },
      {
        run: t.run,
        kind: "test",
        target: "local",
        phase: "all",
        dryRun: false,
        resume: false,
        concurrency: 4,
        allowReject: [],
        supabaseUrl: SUPA,
        appOrigin: APP,
        retry: { attempts: 2, baseMs: 1 },
        echo: false,
        ...over,
      },
    );
  return { t, db, storage, go };
}

const pdf = Buffer.from("%PDF-1.4 isi-kontrak");

/** Fixture lengkap: file baik di tiga bucket + user_files + deliverables + URL lama. */
function goodScenario() {
  const s = setup({
    logos: [{ id: "l1", name: "Logo Rahasia.png" }],
    "campaign-assets": [
      { id: "c1", name: "thumb-rahasia.png" },
      { id: "c2", name: "kontrak-rahasia.pdf", mime: "application/pdf", content: pdf, owner: "legacyB" },
    ],
    deliverables: [{ id: "d1", name: "hasil.mp4", mime: "video/mp4", owner: "legacyB" }],
  });
  const { db } = s;
  db.userFiles.push(
    { id: "ufc2", user_id: U2, storage_file_id: "c2", bucket_id: "campaign-assets", status: "active" },
    { id: "ufd1", user_id: U2, storage_file_id: "d1", bucket_id: "deliverables", status: "active" },
  );
  db.setCell("umkm_profiles", "logo_url", "p1", oldUrl("logos", "l1"));
  db.setCell("campaigns", "thumbnail_url", "k1", oldUrl("campaign-assets", "c1", "view"));
  db.setCell("campaigns", "thumbnail_url", "k2", oldUrl("campaign-assets", "c2", "preview"));
  db.setCell("campaign_assets", "file_url", "x1", "https://drive.google.com/file/d/abc/view");
  db.setCell("deliverables", "file_url", "dl1", oldUrl("deliverables", "d1", "download"));
  db.deliverables.push({ id: "dl1", file_id: "d1" });
  return s;
}

const readPathMap = (run: ReturnType<typeof tmpRun>["run"]): Promise<PathMapEntry[]> => readJsonl<PathMapEntry>(run.p("storage", "path-map.jsonl"));

test("alur lengkap: upload + rewrite, path-map tanpa nama file, user_files/deliverables terpetakan, sisa pola lama 0", async () => {
  const { t, db, storage, go } = goodScenario();
  try {
    const r = await go();
    assert.equal(r.exitCode, EXIT.OK);
    assert.equal(r.upload?.uploaded, 4);
    assert.equal(r.upload?.rejected, 0);
    assert.equal(r.upload?.movedToPrivate, 1);

    // Path: SATU folder user, 2 segmen. c2 (privat nyasar) pindah ke user-files.
    assert.deepEqual([...storage.objects.keys()].sort(), [
      `campaign-assets/${U1}/c1.png`,
      `deliverables/${U2}/d1.mp4`,
      `logos/${U1}/l1.png`,
      `user-files/${U2}/c2.pdf`,
    ]);

    const pm = await readPathMap(t.run);
    assert.equal(pm.length, 4);
    for (const e of pm) {
      assert.deepEqual(Object.keys(e).sort(), ["bucket", "legacyFileId", "newBucket", "newPath", "newUserId", "sha256", "sizeBytes", "status"]);
    }
    assert.ok(!fs.readFileSync(t.run.p("storage", "path-map.jsonl"), "utf8").toLowerCase().includes("rahasia"));
    const c2 = pm.find((e) => e.legacyFileId === "c2");
    assert.equal(c2?.bucket, "campaign-assets");
    assert.equal(c2?.newBucket, "user-files");

    // Rewrite: publik -> URL Supabase; privat -> referensi aplikasi; eksternal tak berubah.
    assert.equal(db.cell("umkm_profiles", "logo_url", "p1"), `${SUPA}/storage/v1/object/public/logos/${U1}/l1.png`);
    assert.equal(db.cell("campaigns", "thumbnail_url", "k1"), `${SUPA}/storage/v1/object/public/campaign-assets/${U1}/c1.png`);
    assert.equal(db.cell("campaigns", "thumbnail_url", "k2"), `${APP}/api/files/ufc2/url?redirect=1`);
    assert.equal(db.cell("deliverables", "file_url", "dl1"), `${APP}/api/files/ufd1/url?redirect=1`);
    assert.equal(db.cell("campaign_assets", "file_url", "x1"), "https://drive.google.com/file/d/abc/view");

    // user_files: storage_file_id = path baru, bucket ikut; deliverables.file_id tetap = user_files.id.
    assert.deepEqual(
      db.userFiles.map((u) => [u.id, u.storage_file_id, u.bucket_id]),
      [
        ["ufc2", `${U2}/c2.pdf`, "user-files"],
        ["ufd1", `${U2}/d1.mp4`, "deliverables"],
      ],
    );
    assert.equal(db.deliverables[0].file_id, "ufd1");

    assert.equal(r.rewrite?.residualTotal, 0);
    assert.equal(r.rewrite?.residualUnexplained, 0);
    assert.equal(r.rewrite?.urlsRewritten, 4);
    assert.equal(r.rewrite?.userFilesRemapped, 2);
    assert.equal(r.rejectsTotal, 0);

    const st = readJson<StepState>(t.run.p("state", "copy-storage.json"));
    assert.equal(st?.status, "done");
    assert.equal(st?.exitCode, 0);
    assert.equal(st?.counts?.uploaded, 4);
    assert.ok(st?.checksums?.["storage/path-map.jsonl"]);
    assert.equal(fs.readFileSync(t.run.p("rejects", "copy-storage.jsonl"), "utf8"), "");
  } finally {
    t.cleanup();
  }
});

test("idempoten: run kedua tidak mengunggah/menulis apa pun (skipped, 0 perubahan)", async () => {
  const { t, db, storage, go } = goodScenario();
  try {
    await go();
    const snapshot = JSON.stringify({ cols: [...db.cols], uf: db.userFiles, dl: db.deliverables });
    const uploadsBefore = storage.uploads.length;
    const writesBefore = db.writes;
    const r2 = await go();
    assert.equal(r2.exitCode, EXIT.OK);
    assert.equal(r2.upload?.uploaded, 0);
    assert.equal(r2.upload?.skipped, 4);
    assert.equal(r2.rewrite?.urlsRewritten, 0);
    assert.equal(r2.rewrite?.userFilesRemapped, 0);
    assert.equal(r2.rewrite?.deliverableFileIdsRemapped, 0);
    assert.equal(r2.rewrite?.residualTotal, 0);
    assert.equal(storage.uploads.length, uploadsBefore);
    assert.equal(db.writes, writesBefore);
    assert.equal(JSON.stringify({ cols: [...db.cols], uf: db.userFiles, dl: db.deliverables }), snapshot);
    // Privat nyasar tetap ke user-files pada run kedua (user_files sudah di-remap; kunci legacy tetap cocok).
    assert.ok(!storage.objects.has(`campaign-assets/${U2}/c2.pdf`));
  } finally {
    t.cleanup();
  }
});

test("reject upload: owner unknown, MIME, ukuran, blob hilang, size_mismatch; tidak crash; exit 1", async () => {
  const big = Buffer.alloc(5_000_001, 1);
  const { t, db, storage, go } = setup({
    logos: [
      { id: "ok1" },
      { id: "noown", owner: null },
      { id: "gone", noBlob: true },
      { id: "badmap", owner: "legacyTakTerpetakan" },
      { id: "mism" },
    ],
    avatars: [
      { id: "pdfava", mime: "application/pdf", content: pdf },
      { id: "huge", content: big },
    ],
  });
  try {
    storage.objects.set(`logos/${U1}/mism.png`, 3); // objek tujuan sudah ada dengan ukuran beda
    const r = await go({ phase: "upload" });
    assert.equal(r.exitCode, EXIT.REJECTS);
    assert.equal(r.upload?.uploaded, 1);
    assert.deepEqual(r.upload?.rejectsByReason, {
      owner_tidak_diketahui: 2,
      blob_tidak_ada: 1,
      size_mismatch: 1,
      mime_tidak_diizinkan: 1,
      ukuran_melebihi_batas: 1,
    });
    // file yang ditolak tidak pernah diupload
    assert.deepEqual(storage.uploads, [`logos/${U1}/ok1.png`]);
    const rej = await readJsonl<{ sourceTable: string; sourceId: string; reason: string; detail?: Record<string, unknown> }>(t.run.p("rejects", "copy-storage.jsonl"));
    assert.equal(rej.length, 6);
    assert.ok(rej.every((x) => x.sourceTable.startsWith("storage/")));
    const mm = rej.find((x) => x.reason === "size_mismatch");
    assert.deepEqual(mm?.detail, { expected: Buffer.from("isi-logos-mism").length, actual: 3 });
    // migration_rejects menerima semua, run_id = run
    assert.equal(db.rejects.length, 6);
    assert.ok(db.rejects.every((x) => x.runId === t.run.runId));
    // path-map memuat status rejected + alasan, tanpa newPath
    const pm = await readPathMap(t.run);
    const noown = pm.find((e) => e.legacyFileId === "noown");
    assert.equal(noown?.status, "rejected");
    assert.equal(noown?.reason, "owner_tidak_diketahui");
    assert.equal(noown?.newPath, null);
    // --allow-reject membuat exit 0 hanya bila SEMUA alasan diizinkan
    const partial = await go({ phase: "upload", allowReject: ["owner_tidak_diketahui"] });
    assert.equal(partial.exitCode, EXIT.REJECTS);
    const all = await go({
      phase: "upload",
      allowReject: ["owner_tidak_diketahui", "blob_tidak_ada", "size_mismatch", "mime_tidak_diizinkan", "ukuran_melebihi_batas"],
    });
    assert.equal(all.exitCode, EXIT.OK);
  } finally {
    t.cleanup();
  }
});

test("blob rusak (sha256/ukuran tak cocok indeks) ditolak blob_rusak", async () => {
  const { t, go } = setup({ logos: [{ id: "l1" }] });
  try {
    fs.writeFileSync(t.run.p("storage", "logos", "blobs", "l1"), "isi-berbeda-sekali");
    const r = await go({ phase: "upload" });
    assert.equal(r.upload?.rejectsByReason.blob_rusak, 1);
    assert.equal(r.exitCode, EXIT.REJECTS);
  } finally {
    t.cleanup();
  }
});

test("blob SAMA ukuran tapi isi beda (korupsi diam-diam) ditolak blob_rusak lewat sha256", async () => {
  const { t, go } = setup({ logos: [{ id: "l1" }] });
  try {
    const f = t.run.p("storage", "logos", "blobs", "l1");
    const size = fs.statSync(f).size;
    fs.writeFileSync(f, Buffer.alloc(size, 0x41)); // ukuran persis sama, isi lain
    const r = await go({ phase: "upload" });
    assert.equal(r.upload?.rejectsByReason.blob_rusak, 1);
    assert.equal(r.exitCode, EXIT.REJECTS);
  } finally {
    t.cleanup();
  }
});

test("rewrite: URL ke file yang ditolak/tak ada => reject, URL lama dibiarkan, exit 1; --allow-reject menjelaskan sisa", async () => {
  const { t, db, go } = setup({ logos: [{ id: "ok1" }, { id: "noown", owner: null }] });
  try {
    db.setCell("umkm_profiles", "logo_url", "p1", oldUrl("logos", "ok1"));
    db.setCell("umkm_profiles", "logo_url", "p2", oldUrl("logos", "noown"));
    db.setCell("umkm_profiles", "logo_url", "p3", oldUrl("logos", "tidak-pernah-diexport"));
    db.setCell("umkm_profiles", "logo_url", "p4", oldUrl("logos", "ok1", "view", "proyek-lain"));
    const r = await go();
    assert.equal(r.exitCode, EXIT.REJECTS);
    assert.equal(db.cell("umkm_profiles", "logo_url", "p1"), `${SUPA}/storage/v1/object/public/logos/${U1}/ok1.png`);
    assert.equal(db.cell("umkm_profiles", "logo_url", "p2"), oldUrl("logos", "noown"));
    assert.deepEqual(
      Object.fromEntries(Object.entries(r.rewrite?.rejectsByReason ?? {})),
      { url_file_ditolak_upload: 1, url_file_tidak_ada_di_pathmap: 1, url_project_asing: 1 },
    );
    // sisa pola lama = 3 sel yang di-reject; semuanya "dijelaskan" (bukan bug)
    assert.equal(r.rewrite?.residualTotal, 3);
    assert.equal(r.rewrite?.residualUnexplained, 0);
    // detail reject tanpa URL
    const dump = JSON.stringify(db.rejects);
    assert.ok(!dump.includes("http"));
    assert.ok(db.rejects.every((x) => x.sourceTable.startsWith("copy-storage/") || x.sourceTable.startsWith("storage/")));
    const ok = await go({
      allowReject: ["owner_tidak_diketahui", "url_file_ditolak_upload", "url_file_tidak_ada_di_pathmap", "url_project_asing"],
    });
    assert.equal(ok.exitCode, EXIT.OK);
  } finally {
    t.cleanup();
  }
});

test("privat tanpa baris user_files => reject file_privat_tanpa_user_files (URL tidak diubah)", async () => {
  const { t, db, go } = setup({ deliverables: [{ id: "d1", mime: "video/mp4" }] });
  try {
    db.setCell("deliverables", "file_url", "dl1", oldUrl("deliverables", "d1"));
    const r = await go();
    assert.equal(r.exitCode, EXIT.REJECTS);
    assert.equal(r.rewrite?.rejectsByReason.file_privat_tanpa_user_files, 1);
    assert.equal(db.cell("deliverables", "file_url", "dl1"), oldUrl("deliverables", "d1"));
  } finally {
    t.cleanup();
  }
});

test("APP_ORIGIN tak diset: exit 5 hanya bila ada URL privat yang harus ditulis, dan tak ada yang ditulis", async () => {
  const { t, db, storage, go } = goodScenario();
  try {
    await assert.rejects(
      () => go({ appOrigin: undefined }),
      (e: unknown) => e instanceof PrereqError && /APP_ORIGIN/.test((e as Error).message) && (e as PrereqError).exitCode === EXIT.PREREQ,
    );
    // gagal cepat: tidak ada upload, tidak ada UPDATE
    assert.equal(storage.uploads.length, 0);
    assert.equal(db.writes, 0);
    assert.equal(db.cell("umkm_profiles", "logo_url", "p1"), oldUrl("logos", "l1"));
    assert.equal(readJson<StepState>(t.run.p("state", "copy-storage.json"))?.status, "failed");
  } finally {
    t.cleanup();
  }
  // Hanya URL publik: APP_ORIGIN tak dibutuhkan.
  const s = setup({ logos: [{ id: "l1" }] });
  try {
    s.db.setCell("umkm_profiles", "logo_url", "p1", oldUrl("logos", "l1"));
    const r = await s.go({ appOrigin: undefined });
    assert.equal(r.exitCode, EXIT.OK);
  } finally {
    s.t.cleanup();
  }
});

test("dry-run: hitung saja, tanpa upload, tanpa UPDATE, tanpa path-map/reject/migration_rejects", async () => {
  const { t, db, storage, go } = goodScenario();
  try {
    storage.objects.set(`logos/${U1}/l1.png`, Buffer.from("isi-logos-l1").length); // sudah ada -> skipped
    const r = await go({ dryRun: true });
    assert.equal(r.exitCode, EXIT.OK);
    assert.equal(r.upload?.wouldUpload, 3);
    assert.equal(r.upload?.skipped, 1);
    assert.equal(storage.uploads.length, 0);
    assert.equal(db.writes, 0);
    assert.equal(db.cell("umkm_profiles", "logo_url", "p1"), oldUrl("logos", "l1"));
    assert.equal(db.rejects.length, 0);
    assert.ok(!fs.existsSync(t.run.p("storage", "path-map.jsonl")));
    assert.ok(!fs.existsSync(t.run.p("rejects", "copy-storage.jsonl")));
    assert.ok(!fs.existsSync(t.run.p("state", "copy-storage.json")));
    // rencana rewrite tetap dihitung dari hasil upload dry-run
    assert.equal(r.rewrite?.urlsRewritten, 4);
  } finally {
    t.cleanup();
  }
});

test("resume: error jaringan di tengah upload menyimpan progres; --resume melanjutkan tanpa HEAD/upload ulang", async () => {
  const { t, storage, go } = setup({ logos: [{ id: "a1" }, { id: "b2" }, { id: "c3" }] });
  try {
    storage.failUploadFor = "b2";
    await assert.rejects(() => go({ phase: "upload", concurrency: 1 }), /status=500/);
    assert.equal(readJson<StepState>(t.run.p("state", "copy-storage.json"))?.status, "failed");
    assert.ok(fs.existsSync(t.run.p("storage", "path-map.progress.jsonl")));
    assert.ok(!fs.existsSync(t.run.p("storage", "path-map.jsonl")));
    assert.deepEqual(storage.uploads, [`logos/${U1}/a1.png`]);

    storage.failUploadFor = null;
    storage.heads = 0;
    const r = await go({ phase: "upload", resume: true, concurrency: 1 });
    assert.equal(r.exitCode, EXIT.OK);
    assert.equal(r.upload?.resumed, 1);
    assert.equal(r.upload?.uploaded, 3);
    assert.equal(storage.heads, 2); // a1 tak di-HEAD ulang
    assert.deepEqual([...storage.uploads].sort(), [`logos/${U1}/a1.png`, `logos/${U1}/b2.png`, `logos/${U1}/c3.png`]);
    assert.ok(!fs.existsSync(t.run.p("storage", "path-map.progress.jsonl")));
    assert.equal((await readPathMap(t.run)).length, 3);
    assert.equal(readJson<StepState>(t.run.p("state", "copy-storage.json"))?.status, "done");
  } finally {
    t.cleanup();
  }
});

test("konkurensi dibatasi 4", async () => {
  const files = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}` }));
  const { t, storage, go } = setup({ logos: files });
  try {
    await go({ phase: "upload", concurrency: 4 });
    assert.ok(storage.maxInflight <= 4, `maxInflight=${storage.maxInflight}`);
    assert.ok(storage.maxInflight >= 2);
    assert.equal(storage.uploads.length, 12);
  } finally {
    t.cleanup();
  }
});

test("--only dan --limit: run parsial menggabungkan path-map lama", async () => {
  const { t, go } = setup({ logos: [{ id: "l1" }, { id: "l2" }], avatars: [{ id: "a1" }] });
  try {
    await go({ phase: "upload", only: ["logos"] });
    assert.equal((await readPathMap(t.run)).length, 2);
    await go({ phase: "upload", only: ["avatars"] });
    const pm = await readPathMap(t.run);
    assert.deepEqual(pm.map((e) => `${e.bucket}/${e.legacyFileId}`), ["avatars/a1", "logos/l1", "logos/l2"]);
    await assert.rejects(() => go({ phase: "upload", only: ["bucket-asing"] }), PrereqError);
  } finally {
    t.cleanup();
  }
});

test("--phase rewrite tanpa path-map => exit 5; rewrite memakai path-map hasil upload sebelumnya", async () => {
  const { t, db, go } = setup({ logos: [{ id: "l1" }] });
  try {
    db.setCell("umkm_profiles", "logo_url", "p1", oldUrl("logos", "l1"));
    await assert.rejects(() => go({ phase: "rewrite" }), (e: unknown) => e instanceof PrereqError);
    await go({ phase: "upload" });
    assert.equal(db.cell("umkm_profiles", "logo_url", "p1"), oldUrl("logos", "l1"));
    const r = await go({ phase: "rewrite" });
    assert.equal(r.exitCode, EXIT.OK);
    assert.equal(db.cell("umkm_profiles", "logo_url", "p1"), `${SUPA}/storage/v1/object/public/logos/${U1}/l1.png`);
    assert.equal(r.upload, undefined);
  } finally {
    t.cleanup();
  }
});

test("manifest export tidak ada => exit 5", async () => {
  const t = tmpRun();
  try {
    const db = new MemDb();
    await assert.rejects(
      () => runCopyStorage({ db, storage: new MemStorage() }, { run: t.run, kind: "test", target: "local", phase: "upload", dryRun: false, resume: false, concurrency: 4, allowReject: [], echo: false }),
      (e: unknown) => e instanceof PrereqError,
    );
  } finally {
    t.cleanup();
  }
});

test("kolom yang tak ada di skema diabaikan dan dicatat", async () => {
  const { t, db, go } = setup({ logos: [{ id: "l1" }] });
  try {
    db.missing.add("appeals.evidence");
    db.setCell("umkm_profiles", "logo_url", "p1", oldUrl("logos", "l1"));
    const r = await go();
    assert.equal(r.exitCode, EXIT.OK);
    assert.deepEqual(r.rewrite?.missingColumns, ["appeals.evidence"]);
  } finally {
    t.cleanup();
  }
});

test("deliverables.file_id: ID storage lama dipetakan ke user_files.id; yatim di-reject", async () => {
  const { t, db, go } = setup({ deliverables: [{ id: "d1", mime: "video/mp4", owner: "legacyB" }] });
  try {
    db.userFiles.push({ id: "ufd1", user_id: U2, storage_file_id: "d1", bucket_id: "deliverables", status: "active" });
    db.deliverables.push({ id: "dlA", file_id: "d1" }, { id: "dlB", file_id: "ufd1" }, { id: "dlC", file_id: "tak-ada" });
    const r = await go();
    assert.equal(r.rewrite?.deliverableFileIdsRemapped, 1);
    assert.equal(r.rewrite?.deliverableFileIdsOk, 1);
    assert.deepEqual(db.deliverables.map((d) => d.file_id), ["ufd1", "ufd1", "tak-ada"]);
    assert.equal(r.rewrite?.rejectsByReason.deliverable_file_id_tanpa_user_files, 1);
    assert.equal(r.exitCode, EXIT.REJECTS);
    // idempoten
    const r2 = await go();
    assert.equal(r2.rewrite?.deliverableFileIdsRemapped, 0);
  } finally {
    t.cleanup();
  }
});

test("user_files: baris aktif tanpa file terupload => reject; baris deleted dilewati", async () => {
  const { t, db, go } = setup({ "user-files": [{ id: "u1", mime: "application/pdf", content: pdf }] });
  try {
    db.userFiles.push(
      { id: "ok", user_id: U1, storage_file_id: "u1", bucket_id: "user-files", status: "active" },
      { id: "yatim", user_id: U1, storage_file_id: "tak-ada", bucket_id: "user-files", status: "active" },
      { id: "dihapus", user_id: U1, storage_file_id: "sudah-dihapus", bucket_id: "user-files", status: "deleted" },
    );
    const r = await go();
    assert.equal(r.rewrite?.userFilesRemapped, 1);
    assert.equal(r.rewrite?.userFilesDeletedSkipped, 1);
    assert.equal(r.rewrite?.rejectsByReason.user_files_tanpa_file_terupload, 1);
    assert.equal(db.userFiles.find((x) => x.id === "dihapus")?.storage_file_id, "sudah-dihapus");
  } finally {
    t.cleanup();
  }
});

test("log tidak memuat URL, nama file, atau email", async () => {
  const { t, db, go } = goodScenario();
  try {
    db.setCell("umkm_profiles", "logo_url", "p9", oldUrl("logos", "hilang"));
    await go();
    const logs = fs.readFileSync(t.run.p("logs", "copy-storage.jsonl"), "utf8");
    assert.ok(logs.length > 0);
    for (const bad of ["http", "appwrite", ".png", ".pdf", ".mp4", "rahasia", "@", "?project", "storage/buckets"]) {
      assert.ok(!logs.toLowerCase().includes(bad), `log memuat "${bad}"`);
    }
    // semua baris log hanya memakai field allowlist
    const allowed = new Set(["ts", "level", "run", "step", "event", "table", "count", "ms", "reason", "id"]);
    for (const line of logs.trim().split("\n")) for (const k of Object.keys(JSON.parse(line))) assert.ok(allowed.has(k), k);
    // berkas reject/path-map/state juga bersih dari URL dan nama file
    for (const f of [t.run.p("rejects", "copy-storage.jsonl"), t.run.p("storage", "path-map.jsonl"), t.run.p("state", "copy-storage.json")]) {
      const s = fs.readFileSync(f, "utf8").toLowerCase();
      assert.ok(!s.includes("http") && !s.includes("rahasia"), f);
    }
  } finally {
    t.cleanup();
  }
});

test("loadPathMap membaca entri akhir per kunci", async () => {
  const { t, go } = setup({ logos: [{ id: "l1" }] });
  try {
    await go({ phase: "upload" });
    const m = await loadPathMap(t.run);
    assert.equal(m.get("logos/l1")?.status, "uploaded");
  } finally {
    t.cleanup();
  }
});
