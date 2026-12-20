/**
 * Fase upload copy-storage: blob hasil export-storage -> Supabase Storage lewat StoragePort.
 *
 * Per file: rencana (owner/bucket/MIME/ukuran, lihat planObject) -> verifikasi blob lokal (ukuran + sha256)
 * -> HEAD tujuan (ukuran sama = skip, beda = reject size_mismatch) -> upload upsert:false.
 * Penolakan tidak pernah membuat proses crash; hanya error jaringan (setelah retry) yang melempar.
 * Keluaran: storage/path-map.jsonl (tanpa nama file), daftar reject. Log hanya lewat logger allowlist.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";

import { PrereqError } from "./exit.ts";
import { readJson } from "./manifest.ts";
import { readJsonl, writeJsonlAtomic, appendJsonl } from "./jsonl.ts";
import {
  loadPathMap,
  pathMapFile,
  pathMapKey,
  pathMapProgressFile,
  retrying,
  type Logger,
  type PathMapEntry,
} from "./copy-storage-common.ts";
import type { DbPort, StoragePort } from "./copy-storage-ports.ts";
import type { FileIndexRow } from "./export-storage-logic.ts";
import type { RunDir } from "./run-dir.ts";
import { isSafeId } from "./export-common.ts";
import { legacyKeyOfStorageId, planObject, REASON, type UserFileRow } from "./storage-rewrite.ts";
import type { RejectRecord } from "./types.ts";

export interface UploadOptions {
  run: RunDir;
  db: DbPort;
  storage: StoragePort;
  log: Logger;
  /** ID bucket Appwrite. */
  only?: string[];
  /** Batas file per bucket (uji kecil). */
  limit?: number;
  concurrency: number;
  dryRun: boolean;
  resume: boolean;
  retry?: { attempts: number; baseMs: number };
}

export interface UploadSummary {
  files: number;
  uploaded: number;
  skipped: number;
  rejected: number;
  /** Diambil dari path-map sebelumnya (--resume), tanpa HEAD/upload ulang. */
  resumed: number;
  /** Dry-run: file yang AKAN diupload. */
  wouldUpload: number;
  movedToPrivate: number;
  bytesUploaded: number;
  rejectsByReason: Record<string, number>;
  rejects: RejectRecord[];
  /** Path-map hasil run ini (digabung dengan entri lama pada run parsial). Dipakai fase rewrite, termasuk saat dry-run. */
  entries: PathMapEntry[];
  pathMapSha256?: string;
}

/** Bucket Appwrite hasil export-storage: dari manifest, cadangan dari folder yang punya _files.jsonl. */
export function listExportedBuckets(run: RunDir): string[] {
  const manifest = readJson<{ buckets?: Record<string, unknown> }>(run.p("storage", "manifest.json"));
  if (!manifest?.buckets) throw new PrereqError("storage/manifest.json tidak ada di run-dir: jalankan export-storage dulu");
  return Object.keys(manifest.buckets).sort();
}

/** Indeks user_files menurut kunci legacy (bentuk lama dan baru memetakan ke kunci yang sama). */
export function indexUserFilesByLegacyKey(rows: readonly UserFileRow[]): Map<string, UserFileRow> {
  const m = new Map<string, UserFileRow>();
  for (const r of rows) {
    const k = legacyKeyOfStorageId(r.storage_file_id);
    if (!m.has(k)) m.set(k, r);
  }
  return m;
}

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

export async function runUploadPhase(opts: UploadOptions): Promise<UploadSummary> {
  const { run, db, storage, log } = opts;
  const t0 = Date.now();
  const retry = opts.retry ?? { attempts: 4, baseMs: 500 };
  const allBuckets = listExportedBuckets(run);
  const unknown = opts.only?.filter((b) => !allBuckets.includes(b)) ?? [];
  if (unknown.length > 0) throw new PrereqError(`--only memuat bucket yang tidak ada di export: ${unknown.join(", ")}`);
  const buckets = opts.only ? allBuckets.filter((b) => opts.only!.includes(b)) : allBuckets;

  const userMap = await db.loadUserMap();
  const registered = indexUserFilesByLegacyKey(await db.loadUserFiles());
  log({ event: "upload-start", count: buckets.length, reason: `dryRun=${opts.dryRun} resume=${opts.resume} users=${userMap.size}` });

  // Hasil sebelumnya (hanya --resume). Tanpa resume progres lama dibuang.
  const progress = pathMapProgressFile(run);
  const prior = opts.resume && !opts.dryRun ? await loadPathMap(run, { includeProgress: true }) : new Map<string, PathMapEntry>();
  if (!opts.resume) fs.rmSync(progress, { force: true });

  const rows: FileIndexRow[] = [];
  for (const b of buckets) {
    if (!isSafeId(b)) throw new PrereqError("ID bucket export tidak aman");
    const file = run.p("storage", b, "_files.jsonl");
    const all = (await readJsonl<FileIndexRow>(file)).sort((x, y) => (x.fileId < y.fileId ? -1 : x.fileId > y.fileId ? 1 : 0));
    rows.push(...(opts.limit !== undefined ? all.slice(0, opts.limit) : all));
  }

  const summary: UploadSummary = {
    files: rows.length,
    uploaded: 0,
    skipped: 0,
    rejected: 0,
    resumed: 0,
    wouldUpload: 0,
    movedToPrivate: 0,
    bytesUploaded: 0,
    rejectsByReason: {},
    rejects: [],
    entries: [],
  };
  const results: Array<PathMapEntry | null> = new Array(rows.length).fill(null);

  const record = (i: number, entry: PathMapEntry, detail?: RejectRecord["detail"]): void => {
    results[i] = entry;
    if (entry.status === "rejected") {
      summary.rejected++;
      const reason = entry.reason ?? "tidak_diketahui";
      summary.rejectsByReason[reason] = (summary.rejectsByReason[reason] ?? 0) + 1;
      summary.rejects.push({ sourceTable: `storage/${entry.bucket}`, sourceId: entry.legacyFileId, reason, ...(detail && { detail }) });
      log({ level: "warn", event: "file-rejected", table: entry.bucket, id: entry.legacyFileId, reason });
    } else if (entry.status === "uploaded") {
      summary.uploaded++;
    } else {
      summary.skipped++;
    }
    if (!opts.dryRun) appendJsonl(progress, entry);
  };

  const processFile = async (i: number): Promise<void> => {
    const row = rows[i];
    const base = { bucket: row.bucket, legacyFileId: row.fileId, sizeBytes: row.sizeBytes, sha256: row.sha256 };
    const rejectEntry = (reason: string, newBucket: string | null, detail?: RejectRecord["detail"]): void =>
      record(i, { ...base, newBucket, newPath: null, newUserId: null, status: "rejected", reason }, detail);

    const reg = registered.get(legacyKeyOfStorageId(row.fileId));
    const planned = planObject(row, userMap, reg);
    if (!planned.ok) return rejectEntry(planned.reason, null, planned.detail);
    const plan = planned.plan;
    if (plan.movedToPrivate) summary.movedToPrivate++;
    const ok = (status: "uploaded" | "skipped"): PathMapEntry => ({
      ...base,
      newBucket: plan.newBucket,
      newPath: plan.newPath,
      newUserId: plan.newUserId,
      status,
    });

    // Lanjutkan: hasil lama yang masih valid dipakai ulang.
    const old = prior.get(pathMapKey(row.bucket, row.fileId));
    if (old && old.status !== "rejected" && old.newPath === plan.newPath && old.newBucket === plan.newBucket) {
      summary.resumed++;
      results[i] = old;
      if (old.status === "uploaded") summary.uploaded++;
      else summary.skipped++;
      return;
    }

    // Blob lokal: harus ada, ukuran + sha256 sama dengan indeks export.
    const blob = run.p("storage", row.bucket, "blobs", row.fileId);
    if (!fs.existsSync(blob)) return rejectEntry(REASON.BLOB_TIDAK_ADA, plan.newBucket);
    const bytes = fs.readFileSync(blob);
    if (bytes.length !== row.sizeBytes || sha256(bytes) !== row.sha256) {
      return rejectEntry(REASON.BLOB_RUSAK, plan.newBucket, { expected: row.sizeBytes, actual: bytes.length });
    }

    const head = await retrying(() => storage.head(plan.newBucket, plan.newPath), retry);
    if (head) {
      if (head.size === bytes.length) return record(i, ok("skipped"));
      return rejectEntry(REASON.SIZE_MISMATCH, plan.newBucket, { expected: bytes.length, actual: head.size });
    }
    if (opts.dryRun) {
      summary.wouldUpload++;
      summary.bytesUploaded += bytes.length;
      return record(i, ok("uploaded"));
    }
    const res = await retrying(() => storage.upload(plan.newBucket, plan.newPath, bytes, plan.mime), retry);
    if (res === "exists") {
      // Balapan / run paralel: objek muncul antara HEAD dan upload. Putuskan dari ukurannya.
      const again = await retrying(() => storage.head(plan.newBucket, plan.newPath), retry);
      if (again && again.size === bytes.length) return record(i, ok("skipped"));
      return rejectEntry(REASON.SIZE_MISMATCH, plan.newBucket, { expected: bytes.length, actual: again?.size ?? -1 });
    }
    summary.bytesUploaded += bytes.length;
    record(i, ok("uploaded"));
  };

  // Pool kecil: berhenti mengambil file baru begitu ada error jaringan (progres tetap tersimpan untuk --resume).
  let next = 0;
  let fatal: unknown;
  const worker = async (): Promise<void> => {
    while (fatal === undefined) {
      const i = next++;
      if (i >= rows.length) return;
      try {
        await processFile(i);
      } catch (err) {
        fatal ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, rows.length)) }, worker));
  if (fatal !== undefined) throw fatal;

  const final = results.filter((r): r is PathMapEntry => r !== null);
  if (opts.only !== undefined || opts.limit !== undefined) {
    // Run parsial (--only/--limit): pertahankan entri hasil run sebelumnya yang tidak diproses sekarang.
    const mine = new Set(final.map((e) => pathMapKey(e.bucket, e.legacyFileId)));
    for (const [k, e] of await loadPathMap(run)) if (!mine.has(k)) final.push(e);
    final.sort((a, b) => (pathMapKey(a.bucket, a.legacyFileId) < pathMapKey(b.bucket, b.legacyFileId) ? -1 : 1));
  }
  summary.entries = final;
  if (!opts.dryRun) {
    await writeJsonlAtomic(pathMapFile(run), final);
    fs.rmSync(progress, { force: true });
    summary.pathMapSha256 = createHash("sha256").update(fs.readFileSync(pathMapFile(run))).digest("hex");
  }
  log({ event: "upload-done", count: summary.files, ms: Date.now() - t0 });
  log({ event: "upload-counts", reason: `uploaded=${summary.uploaded} skipped=${summary.skipped} rejected=${summary.rejected} resumed=${summary.resumed} wouldUpload=${summary.wouldUpload} moved=${summary.movedToPrivate}` });
  return summary;
}
