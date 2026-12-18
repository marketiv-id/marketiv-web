/**
 * Orkestrasi copy-storage (dipanggil copy-storage.ts; uji memakai port tiruan/pg lokal).
 * Menyusun fase upload + rewrite, checkpoint di state/copy-storage.json, reject ke
 * rejects/copy-storage.jsonl + public.migration_rejects, dan exit code (1 bila ada reject di luar --allow-reject).
 */
import fs from "node:fs";

import { EXIT, MigrationError, PrereqError, UsageError, type ExitCode } from "./exit.ts";
import {
  composeRejects,
  disallowedRejects,
  loadPathMap,
  pathMapFile,
  pathMapKey,
  writeRejectParts,
  type PathMapEntry,
} from "./copy-storage-common.ts";
import type { DbPort, StoragePort } from "./copy-storage-ports.ts";
import { preflightRewriteEnv, runRewritePhase, type RewriteSummary } from "./copy-storage-rewrite.ts";
import { runUploadPhase, type UploadSummary } from "./copy-storage-upload.ts";
import { createLogger } from "./logger.ts";
import { readJson, sha256File, updateStep } from "./manifest.ts";
import type { Target } from "./cli.ts";
import type { RunDir } from "./run-dir.ts";
import type { RejectRecord, RunKind } from "./types.ts";

export type Phase = "upload" | "rewrite" | "all";

export interface CopyStorageOptions {
  run: RunDir;
  kind: RunKind;
  target: Target;
  phase: Phase;
  dryRun: boolean;
  resume: boolean;
  only?: string[];
  limit?: number;
  concurrency: number;
  /**
   * Tolak (PrereqError, exit 5) bila storage tujuan tidak kosong; hanya relevan bila fase upload jalan. Dilewati oleh
   * --dry-run dan --resume. Pada target "prod", --resume hanya melewatinya bila ada state copy-storage sebelumnya.
   */
  requireEmpty?: boolean;
  /** Alasan reject yang diterima (tidak menyebabkan exit 1). */
  allowReject: string[];
  supabaseUrl?: string;
  appOrigin?: string;
  retry?: { attempts: number; baseMs: number };
  /** Cetak log ke stderr (default true). */
  echo?: boolean;
}

export interface CopyStorageResult {
  exitCode: ExitCode;
  phase: Phase;
  dryRun: boolean;
  ms: number;
  upload?: Omit<UploadSummary, "entries" | "rejects">;
  rewrite?: Omit<RewriteSummary, "rejects">;
  rejectsTotal: number;
  rejectsDisallowed: number;
}

export function parsePhase(v: unknown): Phase {
  if (v === undefined || v === "all") return "all";
  if (v === "upload" || v === "rewrite") return v;
  throw new UsageError("--phase harus upload|rewrite|all");
}

export function parseAllowReject(v: unknown): string[] {
  return typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export async function runCopyStorage(deps: { db: DbPort; storage: StoragePort }, opts: CopyStorageOptions): Promise<CopyStorageResult> {
  const { run } = opts;
  const init = { kind: opts.kind, target: opts.target };
  const log = createLogger(run, "copy-storage", opts.echo ?? true);
  const t0 = Date.now();
  const doUpload = opts.phase === "upload" || opts.phase === "all";
  const doRewrite = opts.phase === "rewrite" || opts.phase === "all";
  log({ event: "start", reason: `phase=${opts.phase} dryRun=${opts.dryRun} resume=${opts.resume} target=${opts.target}` });
  // Pengecekan kosong HARUS sebelum updateStep (yang menulis state): tanpa itu "ada state" selalu benar.
  if (opts.requireEmpty && doUpload && !opts.dryRun) {
    const hasPriorState = opts.resume && readJson<unknown>(run.p("state", "copy-storage.json")) !== null;
    if (!opts.resume || (opts.target === "prod" && !hasPriorState)) {
      if (!deps.storage.countObjects) throw new PrereqError("--require-empty: port storage tidak punya pengecekan kosong");
      const n = await deps.storage.countObjects();
      if (n > 0) throw new PrereqError("--require-empty: storage tujuan tidak kosong (ada objek di bucket)");
    }
  }
  if (!opts.dryRun) updateStep(run, init, "copy-storage", { status: "running", startedAt: new Date().toISOString(), finishedAt: undefined, exitCode: undefined });

  try {
    let upload: UploadSummary | undefined;
    let rewrite: RewriteSummary | undefined;
    let entries: PathMapEntry[] | undefined;

    // Gagal cepat (exit 5) sebelum upload bila env untuk menulis URL belum lengkap.
    if (doRewrite) await preflightRewriteEnv(deps.db, { supabaseUrl: opts.supabaseUrl, appOrigin: opts.appOrigin });

    if (doUpload) {
      upload = await runUploadPhase({
        run,
        db: deps.db,
        storage: deps.storage,
        log,
        only: opts.only,
        limit: opts.limit,
        concurrency: opts.concurrency,
        dryRun: opts.dryRun,
        resume: opts.resume,
        retry: opts.retry,
      });
      entries = upload.entries;
      // Reject upload = reject run ini (dengan detail) + entri rejected lama dari run parsial (tanpa detail).
      const rejects: RejectRecord[] = [...upload.rejects];
      const have = new Set(rejects.map((r) => `${r.sourceTable}|${r.sourceId}|${r.reason}`));
      for (const e of upload.entries) {
        if (e.status !== "rejected") continue;
        const rec: RejectRecord = { sourceTable: `storage/${e.bucket}`, sourceId: e.legacyFileId, reason: e.reason ?? "tidak_diketahui" };
        if (!have.has(`${rec.sourceTable}|${rec.sourceId}|${rec.reason}`)) rejects.push(rec);
      }
      upload.rejects = rejects;
      if (!opts.dryRun) {
        writeRejectParts(run, "upload", rejects);
        await deps.db.insertRejects(run.runId, rejects.map((r) => ({ sourceTable: r.sourceTable, sourceId: r.sourceId, reason: r.reason, detail: r.detail ?? {} })));
      }
    }

    if (doRewrite) {
      if (!entries) {
        if (!fs.existsSync(pathMapFile(run))) throw new PrereqError("storage/path-map.jsonl tidak ada: jalankan --phase upload dulu");
        entries = [...(await loadPathMap(run)).values()];
      }
      const pathMap = new Map(entries.map((e) => [pathMapKey(e.bucket, e.legacyFileId), e]));
      const manifest = readJson<{ source?: { projectId?: string } }>(run.p("storage", "manifest.json"));
      rewrite = await runRewritePhase({
        db: deps.db,
        log,
        dryRun: opts.dryRun,
        pathMap,
        supabaseUrl: opts.supabaseUrl,
        appOrigin: opts.appOrigin,
        expectedProject: manifest?.source?.projectId ?? null,
      });
      if (!opts.dryRun) {
        writeRejectParts(run, "rewrite", rewrite.rejects);
        await deps.db.insertRejects(run.runId, rewrite.rejects.map((r) => ({ sourceTable: r.sourceTable, sourceId: r.sourceId, reason: r.reason, detail: r.detail ?? {} })));
      }
    }

    const all: RejectRecord[] = opts.dryRun ? [...(upload?.rejects ?? []), ...(rewrite?.rejects ?? [])] : composeRejects(run);
    const bad = disallowedRejects(all, opts.allowReject);
    const unexplained = rewrite?.residualUnexplained ?? 0;
    if (unexplained > 0) log({ level: "error", event: "residual-unexplained", count: unexplained });
    if (bad.length > 0) log({ level: "error", event: "rejects-disallowed", count: bad.length });
    const exitCode: ExitCode = bad.length > 0 || unexplained > 0 ? EXIT.REJECTS : EXIT.OK;
    const ms = Date.now() - t0;

    if (!opts.dryRun) {
      const counts: Record<string, number> = {};
      if (upload) Object.assign(counts, { files: upload.files, uploaded: upload.uploaded, skipped: upload.skipped, rejectedUpload: upload.rejected, movedToPrivate: upload.movedToPrivate });
      if (rewrite) Object.assign(counts, { urlsRewritten: rewrite.urlsRewritten, userFilesRemapped: rewrite.userFilesRemapped, deliverableFileIdsRemapped: rewrite.deliverableFileIdsRemapped, residualOldUrls: rewrite.residualTotal });
      counts.rejects = all.length;
      const checksums = fs.existsSync(pathMapFile(run)) ? { "storage/path-map.jsonl": await sha256File(pathMapFile(run)) } : undefined;
      updateStep(run, init, "copy-storage", {
        status: exitCode === EXIT.OK ? "done" : "failed",
        finishedAt: new Date().toISOString(),
        ms,
        exitCode,
        counts,
        ...(checksums && { checksums }),
      });
    }
    log({ event: "done", count: all.length, ms });

    const { entries: _e, rejects: _r, ...uploadOut } = upload ?? ({} as UploadSummary);
    const { rejects: _rr, ...rewriteOut } = rewrite ?? ({} as RewriteSummary);
    return {
      exitCode,
      phase: opts.phase,
      dryRun: opts.dryRun,
      ms,
      ...(upload && { upload: uploadOut }),
      ...(rewrite && { rewrite: rewriteOut }),
      rejectsTotal: all.length,
      rejectsDisallowed: bad.length,
    };
  } catch (err) {
    if (!opts.dryRun) {
      const code = err instanceof MigrationError ? err.exitCode : EXIT.NETWORK;
      updateStep(run, init, "copy-storage", { status: "failed", finishedAt: new Date().toISOString(), exitCode: code });
    }
    throw err;
  }
}
