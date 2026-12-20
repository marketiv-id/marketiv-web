/**
 * Export file Appwrite Storage (semua bucket) ke run-dir beserta metadata + owner (tahap "export-storage" Fase 9).
 *
 * READ-ONLY terhadap Appwrite: list bucket/file + unduh blob lewat GET. Logika ada di lib/export-storage-run.ts
 * (I/O) dan lib/export-storage-logic.ts (murni: owner dari $permissions, cadangan dari baris DB).
 *
 * Jalankan SETELAH export-appwrite.ts di run-dir yang sama (owner cadangan dibaca dari export/tables/*.jsonl).
 *   --appwrite prod|staging   sumber Appwrite (default prod; env sama dengan export-appwrite.ts)
 *   --target local|staging|prod   TUJUAN run (nama run-id), bukan sumber (prod: hanya --appwrite prod, env bersih; lihat export-appwrite.ts)
 *   --run-dir | --run-id | --out-dir (alias --run-dir) | --kind    sama dengan export-appwrite.ts
 *   --only a,b      bucket tertentu
 *   --resume        lewati file yang ukuran + sha256-nya cocok dengan indeks
 *   --dry-run       hanya list + total, tidak mengunduh/menulis
 *   --limit <n>     maksimal n file per bucket (uji kecil; export dianggap parsial)
 *   --concurrency <n>  unduhan paralel (default 4, maks 16)
 *   --page-size <n>    ukuran halaman list (default 100)
 *
 * Keluaran: <run>/storage/<bucket>/blobs/<fileId>, <run>/storage/<bucket>/_files.jsonl, <run>/storage/manifest.json,
 *           <run>/rejects/export-storage.jsonl. Exit 1 bila ada ukuran terunduh != metadata Appwrite.
 */
import { createAppwrite } from "./lib/appwrite.ts";
import { parseCli } from "./lib/cli.ts";
import { runMain } from "./lib/exit.ts";
import { openExportRun, parseAppwriteKind, parsePositiveInt } from "./lib/export-common.ts";
import { runStorageExport } from "./lib/export-storage-run.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    appwrite: { type: "string", default: "prod" },
    kind: { type: "string" },
    "out-dir": { type: "string" },
    concurrency: { type: "string", default: "4" },
    "page-size": { type: "string", default: "100" },
  });
  const appwriteKind = parseAppwriteKind(raw, common.target);
  const concurrency = parsePositiveInt(raw.concurrency, "--concurrency", 16);
  const pageSize = parsePositiveInt(raw["page-size"], "--page-size", 5000);
  const { run, kind } = openExportRun(common, raw);

  const ctx = createAppwrite(appwriteKind);
  const summary = await runStorageExport(ctx, {
    run,
    kind,
    target: common.target,
    appwriteKind,
    only: common.only,
    resume: common.resume,
    dryRun: common.dryRun,
    limit: common.limit,
    concurrency,
    pageSize,
  });
  console.log(JSON.stringify({ runId: run.runId, ...summary }, null, 2));
  return summary.exitCode;
});
