/**
 * Orkestrasi reconcile: jalankan cek, bentuk laporan, tulis `<run-dir>/reports/reconcile-<ISO>.{md,json}`,
 * catat state langkah `reconcile`. Exit 0 = GO, 1 = NO-GO (satu selisih apa pun).
 */
import { runChecks } from "./reconcile-checks.ts";
import type { CheckCtx } from "./reconcile-ctx.ts";
import { parseAllowReject } from "./reconcile-core.ts";
import { buildMarkdown, buildReport, writeFileAtomic, type ReportJson } from "./reconcile-report.ts";
import { openSource } from "./reconcile-source.ts";
import type { ReconcileOptions } from "./reconcile-types.ts";
import { updateStep } from "./manifest.ts";
import type { RunKind } from "./types.ts";

export interface ReconcileResult {
  exitCode: 0 | 1;
  report: ReportJson;
  mdPath: string | null;
  jsonPath: string | null;
}

export interface RunReconcileOptions extends ReconcileOptions {
  kind: RunKind;
  targetName: string;
  /** --dry-run: jalankan cek, tetapi jangan menulis berkas laporan/state. */
  dryRun?: boolean;
}

/** `20261217T101112Z` dari Date (aman untuk nama berkas). */
export function isoStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export async function runReconcile(o: RunReconcileOptions): Promise<ReconcileResult> {
  const now = o.now ?? ((): Date => new Date());
  const t0 = now();
  const init = { kind: o.kind, target: o.targetName };
  parseAllowReject(o.allowReject.join(",")); // validasi format lebih awal (UsageError di pemanggil)
  if (!o.dryRun) updateStep(o.run, init, "reconcile", { status: "running", startedAt: t0.toISOString(), finishedAt: undefined, exitCode: undefined });
  o.log?.({ event: "start", reason: `backend=${o.db.kind} cutover=${o.cutover} failOnWarn=${o.failOnWarn}` });

  const ctx: CheckCtx = { opts: o, src: openSource(o.run), shared: {} };
  const checks = await runChecks(ctx);
  const t1 = now();
  const report = buildReport(
    {
      runId: o.run.runId,
      target: o.targetName,
      backend: o.db.kind,
      startedAt: t0.toISOString(),
      finishedAt: t1.toISOString(),
      durationMs: t1.getTime() - t0.getTime(),
      cutover: o.cutover,
      failOnWarn: o.failOnWarn,
      allowReject: o.allowReject,
      rejectsScope: o.rejectsScope,
      only: o.only && o.only.length > 0 ? o.only : undefined,
    },
    checks,
  );

  let mdPath: string | null = null;
  let jsonPath: string | null = null;
  if (!o.dryRun) {
    const stamp = isoStamp(t0);
    mdPath = o.run.p("reports", `reconcile-${stamp}.md`);
    jsonPath = o.run.p("reports", `reconcile-${stamp}.json`);
    writeFileAtomic(mdPath, buildMarkdown(report));
    writeFileAtomic(jsonPath, JSON.stringify(report, null, 2) + "\n");
    updateStep(o.run, init, "reconcile", {
      status: report.exitCode === 0 ? "done" : "failed",
      finishedAt: report.finishedAt,
      ms: report.durationMs,
      exitCode: report.exitCode,
      counts: { PASS: report.counts.PASS, FAIL: report.counts.FAIL, WARN: report.counts.WARN, SKIP: report.counts.SKIP },
    });
  }
  o.log?.({ level: report.exitCode === 0 ? "info" : "error", event: report.verdict === "GO" ? "go" : "no-go", count: report.counts.FAIL, ms: report.durationMs });
  return { exitCode: report.exitCode, report, mdPath, jsonPath };
}
