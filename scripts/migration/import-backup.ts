/**
 * Muat hasil `backup/export-appwrite-backup.mjs` (mis. ~/Downloads/backup_marketiv) ke layout run-dir export,
 * sebagai pengganti export-appwrite + export-storage saat Appwrite prod tidak terjangkau.
 *
 *   node import-backup.ts --backup-dir <folder-backup> [--run-id ...|--run-dir ...] [--kind rehearsal1] --target local|staging
 *
 * Hanya membaca folder backup (tanpa jaringan). Project di manifest backup harus project produksi yang dikenal (guard).
 * Run-dir di luar repo. Setelah ini jalankan import-users, transform-load, copy-storage, reconcile seperti biasa.
 * Catatan: data = snapshot backup (bukan keadaan hidup); cutover nyata tetap wajib export baru setelah freeze.
 */
import { parseArgs } from "node:util";

import { EXIT, runMain, UsageError } from "./lib/exit.ts";
import { openRunDir } from "./lib/run-dir.ts";
import { RUN_KINDS, type RunKind } from "./lib/types.ts";
import { runImportBackup } from "./lib/import-backup-run.ts";

await runMain(async () => {
  let values;
  try {
    ({ values } = parseArgs({
      strict: true,
      options: { "backup-dir": { type: "string" }, target: { type: "string" }, "run-dir": { type: "string" }, "run-id": { type: "string" }, kind: { type: "string", default: "rehearsal1" } },
    }));
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  if (!values["backup-dir"]) throw new UsageError("--backup-dir <folder-backup> wajib");
  if (values.target !== "local" && values.target !== "staging") throw new UsageError("--target local|staging wajib");
  const kind = values.kind as RunKind;
  if (!RUN_KINDS.includes(kind)) throw new UsageError(`--kind tidak dikenal: ${values.kind}`);
  const run = openRunDir({ runDir: values["run-dir"], runId: values["run-id"], kind, target: values.target });
  const s = await runImportBackup({ backupDir: values["backup-dir"], run, kind, target: values.target });
  console.log(JSON.stringify({ runDir: run.root, ...s, mismatches: s.mismatches.length }));
  for (const m of s.mismatches) console.error(`[mismatch] ${m}`);
  return s.exitCode === EXIT.OK ? EXIT.OK : EXIT.REJECTS;
});
