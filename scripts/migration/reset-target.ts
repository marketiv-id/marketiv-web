/**
 * reset-target — kosongkan DATA target Supabase (local/staging) untuk gladi 2 (tahap "reset-target").
 *
 * Yang dihapus: semua baris tabel public (urutan aman FK; lib/transform-reset.ts), semua auth.users (cascade ke
 * public.users), dan objek storage (HANYA lewat Storage API; target local + pg: DELETE storage.objects diizinkan
 * karena shim harness). TIDAK menyentuh skema, migration, bucket, policy, cron, publication, fungsi, view.
 * JANGAN PERNAH dipakai bersama `supabase db reset --linked`.
 *
 * Syarat: --yes-wipe (tanpa itu exit 2), --target local|staging (prod DITOLAK oleh denyProd, exit 3), staging wajib --confirm-ref
 * sama dengan SUPABASE_STAGING_REF terpin (lib/guard.ts; salah → exit 3).
 *
 * Flag: --target, --confirm-ref, --yes-wipe, --dry-run (hanya hitung), --run-dir|--run-id, --kind.
 * Jalur: SUPABASE_STAGING_DB_URL ada → Postgres (satu transaksi); tidak ada → REST + Admin API (tabel demi tabel).
 * Keluaran: <run-dir>/reports/reset-target-<ISO>.json (hitungan sebelum/sesudah), state/reset-target.json.
 * Exit: 0 kosong, 1 masih ada sisa, 2 salah pakai (termasuk tanpa --yes-wipe), 3 guard, 4 jaringan/DB.
 */
import { parseCli } from "./lib/cli.ts";
import { denyProd } from "./lib/guard.ts";
import { EXIT, runMain, UsageError } from "./lib/exit.ts";
import { openExportRun } from "./lib/export-common.ts";
import { createLogger } from "./lib/logger.ts";
import { updateStep, writeJsonAtomic } from "./lib/manifest.ts";
import { createSupabase } from "./lib/supabase.ts";
import { runReset, storageApiFromClient } from "./lib/transform-reset.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    kind: { type: "string" },
    "yes-wipe": { type: "boolean", default: false },
  });
  denyProd(common.target, "reset-target"); // penghapus data: tidak pernah boleh menyentuh prod
  if (!raw["yes-wipe"]) throw new UsageError("reset-target menghapus SEMUA data target: tambahkan --yes-wipe untuk melanjutkan");
  const { run, kind } = openExportRun(common, raw);
  const init = { kind, target: common.target };
  const log = createLogger(run, "reset-target");

  const supa = createSupabase({ target: common.target, confirmRef: common.confirmRef });
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  try {
    log({ event: "start", reason: `target=${common.target} path=${supa.pool ? "pg" : "rest"} dryRun=${common.dryRun}` });
    if (!common.dryRun) updateStep(run, init, "reset-target", { status: "running", startedAt });
    const res = await runReset({ target: common.target, pool: supa.pool, admin: supa.admin, storage: storageApiFromClient(supa.admin), dryRun: common.dryRun });
    const finishedAt = new Date().toISOString();
    const report = { runId: run.runId, target: common.target, dryRun: common.dryRun, startedAt, finishedAt, totalMs: Date.now() - t0, ...res };
    const file = run.p("reports", `reset-target-${finishedAt.replace(/[:.]/g, "-")}.json`);
    writeJsonAtomic(file, report);
    const exitCode = res.ok ? EXIT.OK : EXIT.REJECTS;
    if (!common.dryRun) {
      updateStep(run, init, "reset-target", {
        status: res.ok ? "done" : "failed",
        finishedAt,
        ms: report.totalMs,
        exitCode,
        counts: { "tables.before": Object.values(res.before.tables).reduce((a, b) => a + b, 0), "tables.after": Object.values(res.after.tables).reduce((a, b) => a + b, 0), "auth.before": res.before.authUsers, "auth.after": res.after.authUsers, "storage.removed": res.storageRemoved },
      });
    }
    log({ level: res.ok ? "info" : "error", event: "done", ms: report.totalMs, count: res.storageRemoved });
    console.log(
      JSON.stringify(
        {
          runId: run.runId,
          path: res.path,
          dryRun: common.dryRun,
          ok: res.ok,
          tablesBefore: Object.values(res.before.tables).reduce((a, b) => a + b, 0),
          tablesAfter: Object.values(res.after.tables).reduce((a, b) => a + b, 0),
          authBefore: res.before.authUsers,
          authAfter: res.after.authUsers,
          storageRemoved: res.storageRemoved,
          reportFile: file,
        },
        null,
        2,
      ),
    );
    return exitCode;
  } finally {
    await supa.close();
  }
});
