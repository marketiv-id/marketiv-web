/**
 * Muat hasil `backup/export-appwrite-backup.mjs` (mis. ~/Downloads/backup_marketiv) ke layout run-dir export,
 * sebagai pengganti export-appwrite + export-storage saat Appwrite prod tidak terjangkau.
 *
 *   node import-backup.ts --backup-dir <folder-backup> [--run-id ...|--run-dir ...] [--kind rehearsal1] --target local|staging|prod
 *
 * Hanya membaca folder backup (tanpa jaringan). Project di manifest backup harus project produksi yang dikenal (guard).
 * `--target` di sini HANYA menamai run (suffix run-id + run.json) dan tidak pernah membuka koneksi ke Supabase/Appwrite;
 * `--target prod` = run data final untuk cutover: kind default `cutover` (selain itu `rehearsal1`), env staging/lokal yang
 * tercampur ditolak (exit 3, lib/guard.ts assertProdEnvClean), tetap wajib di luar repo. Tulis ke prod dilakukan skrip LAIN
 * (import-users, transform-load, copy-storage) yang masing-masing punya guard prod sendiri.
 * Run-dir di luar repo. Setelah ini jalankan import-users, transform-load, copy-storage, reconcile seperti biasa.
 * Catatan: data = snapshot backup (bukan keadaan hidup); cutover nyata tetap wajib export baru setelah freeze.
 */
import { parseArgs } from "node:util";

import { EXIT, runMain, UsageError } from "./lib/exit.ts";
import { assertProdEnvClean } from "./lib/guard.ts";
import { openRunDir } from "./lib/run-dir.ts";
import { RUN_KINDS, type RunKind } from "./lib/types.ts";
import { runImportBackup } from "./lib/import-backup-run.ts";

await runMain(async () => {
  let values;
  try {
    ({ values } = parseArgs({
      strict: true,
      options: { "backup-dir": { type: "string" }, target: { type: "string" }, "run-dir": { type: "string" }, "run-id": { type: "string" }, kind: { type: "string" } },
    }));
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  if (!values["backup-dir"]) throw new UsageError("--backup-dir <folder-backup> wajib");
  if (values.target !== "local" && values.target !== "staging" && values.target !== "prod") throw new UsageError("--target local|staging|prod wajib");
  if (values.target === "prod") assertProdEnvClean();
  const kind = (values.kind ?? (values.target === "prod" ? "cutover" : "rehearsal1")) as RunKind;
  if (!RUN_KINDS.includes(kind)) throw new UsageError(`--kind tidak dikenal: ${values.kind}`);
  const run = openRunDir({ runDir: values["run-dir"], runId: values["run-id"], kind, target: values.target });
  const s = await runImportBackup({ backupDir: values["backup-dir"], run, kind, target: values.target });
  console.log(JSON.stringify({ runDir: run.root, ...s, mismatches: s.mismatches.length }));
  for (const m of s.mismatches) console.error(`[mismatch] ${m}`);
  return s.exitCode === EXIT.OK ? EXIT.OK : EXIT.REJECTS;
});
