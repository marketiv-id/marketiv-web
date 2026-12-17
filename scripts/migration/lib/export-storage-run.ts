/**
 * Inti export storage Appwrite -> berkas lokal (dipanggil export-storage.ts, dan uji lewat ctx + fetch tiruan).
 *
 * READ-ONLY terhadap Appwrite: listBuckets / listFiles (SDK) dan unduhan lewat REST GET
 * `/storage/buckets/{b}/files/{id}/download` dengan header X-Appwrite-Key. URL/header tidak pernah di-log.
 *
 * Output di run-dir:
 *   storage/<bucket>/blobs/<fileId>   isi file (ditulis ke .part lalu rename)
 *   storage/<bucket>/_files.jsonl     satu baris per file (lihat FileIndexRow)
 *   storage/manifest.json             {buckets:{<b>:{files,bytes,sha256ofIndex}}, totals}
 *   rejects/export-storage.jsonl      file yang gagal verifikasi (ukuran beda / tak bisa diunduh)
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import { withRetry } from "./appwrite.ts";
import { EXIT, GuardError, UsageError, type ExitCode } from "./exit.ts";
import { describeError, isSafeId, pageAll, writeJsonlAtomicSafe, type AppwriteReadCtx, type RetryOpts } from "./export-common.ts";
import {
  buildFileRow,
  dbKey,
  DB_OWNER_SOURCES,
  indexDbRow,
  resolveOwner,
  type AppwriteFileMeta,
  type DbOwnerIndex,
  type FileIndexRow,
} from "./export-storage-logic.ts";
import { appendJsonl, readJsonl, readJsonlStream } from "./jsonl.ts";
import { createLogger } from "./logger.ts";
import { readJson, sha256File, updateStep, writeJsonAtomic } from "./manifest.ts";
import type { RunDir } from "./run-dir.ts";
import type { RejectRecord, RunKind, StepState } from "./types.ts";

export interface StorageExportOptions {
  run: RunDir;
  kind: RunKind;
  target: string;
  appwriteKind: "prod" | "staging";
  /** ID bucket. */
  only?: string[];
  resume: boolean;
  dryRun: boolean;
  /** Batas file per bucket (uji kecil). Export parsial: verifikasi total dilewati, manifest complete=false. */
  limit?: number;
  concurrency: number;
  pageSize: number;
  retry?: RetryOpts;
  /** Diinjeksi di uji; default fetch global. Hanya dipanggil dengan method GET. */
  fetch?: typeof fetch;
}

export interface BucketEntry {
  files: number;
  bytes: number;
  sha256ofIndex: string;
  /** Jumlah file menurut Appwrite (listFiles total). */
  appwriteTotal: number;
}

export interface StorageManifest {
  source: { endpointHost: string; projectId: string };
  appwrite: "prod" | "staging";
  startedAt: string;
  finishedAt: string;
  buckets: Record<string, BucketEntry>;
  totals: { files: number; bytes: number; failed: number };
  complete: boolean;
}

export interface StorageSummary {
  exitCode: ExitCode;
  dryRun: boolean;
  buckets: number;
  files: number;
  bytes: number;
  failed: number;
  skipped: number;
}

/** Baca owner cadangan dari hasil export-appwrite (bila ada). */
export async function loadDbOwnerIndex(run: RunDir): Promise<{ index: DbOwnerIndex; tablesFound: number }> {
  const index: DbOwnerIndex = new Map();
  let tablesFound = 0;
  for (const spec of DB_OWNER_SOURCES) {
    const file = run.p("export", "tables", `${spec.table}.jsonl`);
    if (!fs.existsSync(file)) continue;
    tablesFound++;
    for await (const row of readJsonlStream<Record<string, unknown>>(file)) indexDbRow(index, spec.table, row);
  }
  return { index, tablesFound };
}

class HttpStatusError extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`HTTP ${code}`);
    this.name = "HttpStatusError";
    this.code = code;
  }
}

/** Unduh ke `<dest>.part` sambil menghitung sha256 + ukuran. `.part` dihapus bila gagal. Rename dilakukan pemanggil. */
async function downloadToPart(
  ctx: AppwriteReadCtx,
  fetchImpl: typeof fetch,
  bucketId: string,
  fileId: string,
  part: string,
  retry?: RetryOpts,
): Promise<{ sizeBytes: number; sha256: string }> {
  const url = `${ctx.endpoint}/storage/buckets/${encodeURIComponent(bucketId)}/files/${encodeURIComponent(fileId)}/download`;
  return withRetry(
    async () => {
      try {
        const res = await fetchImpl(url, { method: "GET", headers: { "X-Appwrite-Project": ctx.projectId, "X-Appwrite-Key": ctx.apiKey } });
        if (!res.ok) throw new HttpStatusError(res.status);
        const hash = createHash("sha256");
        if (!res.body) {
          // Tubuh kosong (file 0 byte): tulis berkas kosong, jangan dianggap error.
          fs.writeFileSync(part, "", { mode: 0o600 });
          return { sizeBytes: 0, sha256: hash.digest("hex") };
        }
        let n = 0;
        const tap = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            n += chunk.length;
            cb(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), tap, fs.createWriteStream(part, { mode: 0o600 }));
        return { sizeBytes: n, sha256: hash.digest("hex") };
      } catch (err) {
        fs.rmSync(part, { force: true });
        throw err;
      }
    },
    retry?.maxAttempts,
    retry?.baseMs,
  );
}

export async function runStorageExport(ctx: AppwriteReadCtx, opts: StorageExportOptions): Promise<StorageSummary> {
  const { run, kind } = opts;
  const init = { kind, target: opts.target };
  const log = createLogger(run, "export-storage");
  const fetchImpl = opts.fetch ?? fetch;
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  log({ event: "start", reason: `appwrite=${opts.appwriteKind} dryRun=${opts.dryRun} resume=${opts.resume}` });

  // 1. Daftar bucket.
  let bucketTotal = -1;
  const allBuckets: Array<{ $id: string; name: string }> = [];
  for await (const b of pageAll(
    (queries) => ctx.storage.listBuckets({ queries }).then((r) => ({ total: r.total, items: r.buckets })),
    { pageSize: opts.pageSize, onTotal: (n) => (bucketTotal = n), retry: opts.retry },
  )) {
    if (!isSafeId(b.$id)) throw new GuardError("ID bucket Appwrite tidak aman dipakai sebagai nama folder");
    allBuckets.push(b);
  }
  log({ event: "buckets-listed", count: allBuckets.length });
  const failures: string[] = [];
  if (allBuckets.length !== bucketTotal) {
    log({ level: "error", event: "bucket-list-mismatch", reason: `listed=${allBuckets.length} total=${bucketTotal}` });
    failures.push("(daftar-bucket)");
  }
  const known = new Set(allBuckets.map((b) => b.$id));
  const unknown = opts.only?.filter((id) => !known.has(id)) ?? [];
  if (unknown.length > 0) throw new UsageError(`--only memuat bucket yang tidak ada di Appwrite: ${unknown.join(", ")}`);
  const selected = opts.only ? allBuckets.filter((b) => opts.only!.includes(b.$id)) : allBuckets;
  const subset = opts.only !== undefined;

  const fetchFiles = (bucketId: string) => (queries: string[]) =>
    ctx.storage.listFiles({ bucketId, queries }).then((r) => ({ total: r.total, items: r.files as unknown as Array<AppwriteFileMeta & { $id: string }> }));

  /** List semua file bucket (hormati --limit). `total` = klaim Appwrite. */
  async function listAll(bucketId: string): Promise<{ metas: Array<AppwriteFileMeta & { $id: string }>; total: number }> {
    let total = -1;
    const metas: Array<AppwriteFileMeta & { $id: string }> = [];
    for await (const f of pageAll(fetchFiles(bucketId), { pageSize: opts.pageSize, onTotal: (n) => (total = n), retry: opts.retry })) {
      metas.push(f);
      if (opts.limit !== undefined && metas.length >= opts.limit) break;
    }
    return { metas, total };
  }

  // 2. Dry-run: list + total saja.
  if (opts.dryRun) {
    let files = 0;
    let bytes = 0;
    for (const b of selected) {
      const { metas, total } = await listAll(b.$id);
      const sum = metas.reduce((s, m) => s + (typeof m.sizeOriginal === "number" ? m.sizeOriginal : 0), 0);
      files += metas.length;
      bytes += sum;
      log({ event: "dry-run-bucket", table: b.$id, count: metas.length });
      if (opts.limit === undefined && metas.length !== total) {
        log({ level: "error", event: "list-total-mismatch", table: b.$id, reason: `listed=${metas.length} total=${total}` });
        failures.push(b.$id);
      }
    }
    log({ event: "dry-run-done", count: files, ms: Date.now() - t0 });
    return { exitCode: failures.length ? EXIT.REJECTS : EXIT.OK, dryRun: true, buckets: selected.length, files, bytes, failed: failures.length, skipped: 0 };
  }

  // 3. Export sungguhan.
  const rejectsFile = run.p("rejects", "export-storage.jsonl");
  fs.rmSync(rejectsFile, { force: true });
  const prevState = opts.resume ? readJson<StepState>(run.p("state", "export-storage.json")) : null;
  const counts: Record<string, number> = opts.resume ? { ...(prevState?.counts ?? {}) } : {};
  const checksums: Record<string, string> = opts.resume ? { ...(prevState?.checksums ?? {}) } : {};
  updateStep(run, init, "export-storage", { status: "running", startedAt, finishedAt: undefined, exitCode: undefined, counts, checksums });

  const { index: dbIndex, tablesFound } = await loadDbOwnerIndex(run);
  log({ event: "db-owner-index", count: dbIndex.size, reason: `tables=${tablesFound}/${DB_OWNER_SOURCES.length}` });

  const reject = (bucket: string, fileId: string, reason: string, detail?: RejectRecord["detail"]): void => {
    const rec: RejectRecord = { sourceTable: `storage/${bucket}`, sourceId: fileId, reason, ...(detail && { detail }) };
    appendJsonl(rejectsFile, rec);
    log({ level: "error", event: "file-rejected", table: bucket, id: fileId, reason });
  };

  const prevManifest = readJson<StorageManifest>(run.p("storage", "manifest.json"));
  const buckets: Record<string, BucketEntry> = {};
  let failedFiles = 0;
  let skippedFiles = 0;

  try {
    for (const b of selected) {
      const bid = b.$id;
      const blobsDir = run.p("storage", bid, "blobs");
      fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
      const indexFile = run.p("storage", bid, "_files.jsonl");
      const progressFile = run.p("storage", bid, "_files.progress.jsonl");

      const { metas, total } = await listAll(bid);
      if (opts.limit === undefined && metas.length !== total) {
        reject(bid, "*", "list-total-mismatch", { listed: metas.length, appwriteTotal: total });
        failedFiles++;
      }

      // Indeks sebelumnya (hanya --resume): _files.jsonl akhir + progres berkas yang belum final.
      const prior = new Map<string, FileIndexRow>();
      if (opts.resume) {
        for (const r of [...(await readJsonl<FileIndexRow>(indexFile)), ...(await readJsonl<FileIndexRow>(progressFile))]) prior.set(r.fileId, r);
      } else {
        fs.rmSync(progressFile, { force: true });
      }

      const results: Array<FileIndexRow | null> = new Array(metas.length).fill(null);

      const processFile = async (meta: AppwriteFileMeta & { $id: string }): Promise<FileIndexRow | null> => {
        const id = meta.$id;
        if (!isSafeId(id)) {
          reject(bid, String(id).slice(0, 40), "unsafe-file-id");
          failedFiles++;
          return null;
        }
        const expected = meta.sizeOriginal;
        if (typeof expected !== "number" || !Number.isFinite(expected) || expected < 0) {
          reject(bid, id, "size-missing");
          failedFiles++;
          return null;
        }
        const owner = resolveOwner(meta.$permissions ?? [], dbIndex.get(dbKey(bid, id)));
        const blob = run.p("storage", bid, "blobs", id);
        const old = prior.get(id);
        if (old && old.sizeBytes === expected && fs.existsSync(blob) && fs.statSync(blob).size === expected && (await sha256File(blob)) === old.sha256) {
          skippedFiles++;
          const row = buildFileRow(meta, bid, { sizeBytes: expected, sha256: old.sha256 }, owner);
          appendJsonl(progressFile, row);
          return row;
        }
        const part = `${blob}.part`;
        let dl: { sizeBytes: number; sha256: string };
        try {
          dl = await downloadToPart(ctx, fetchImpl, bid, id, part, opts.retry);
        } catch (err) {
          const code = (err as { code?: number }).code;
          if (err instanceof HttpStatusError && typeof code === "number" && code >= 400 && code < 500 && code !== 429) {
            reject(bid, id, `download-http-${code}`);
            failedFiles++;
            return null;
          }
          throw err;
        }
        if (dl.sizeBytes !== expected) {
          fs.rmSync(part, { force: true });
          reject(bid, id, "size-mismatch", { expected, actual: dl.sizeBytes });
          failedFiles++;
          return null;
        }
        fs.renameSync(part, blob);
        fs.chmodSync(blob, 0o600);
        const row = buildFileRow(meta, bid, dl, owner);
        appendJsonl(progressFile, row);
        return row;
      };

      // Pool kecil: berhenti mengambil file baru begitu ada error jaringan.
      let next = 0;
      let fatal: unknown;
      const worker = async (): Promise<void> => {
        while (fatal === undefined) {
          const i = next++;
          if (i >= metas.length) return;
          try {
            results[i] = await processFile(metas[i]);
          } catch (err) {
            fatal ??= err;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(opts.concurrency, metas.length) }, worker));
      if (fatal !== undefined) throw fatal;

      const rows = results.filter((r): r is FileIndexRow => r !== null).sort((a, b2) => (a.fileId < b2.fileId ? -1 : a.fileId > b2.fileId ? 1 : 0));
      await writeJsonlAtomicSafe(indexFile, rows);
      fs.rmSync(progressFile, { force: true });
      const sha256ofIndex = await sha256File(indexFile);
      const bytes = rows.reduce((s, r) => s + r.sizeBytes, 0);
      buckets[bid] = { files: rows.length, bytes, sha256ofIndex, appwriteTotal: total };
      counts[`storage/${bid}`] = rows.length;
      checksums[`storage/${bid}/_files.jsonl`] = sha256ofIndex;
      updateStep(run, init, "export-storage", { counts, checksums });
      log({ event: "bucket-done", table: bid, count: rows.length });
    }

    // Bucket di luar --only: bawa entri manifest sebelumnya.
    if (subset && prevManifest) {
      for (const [id, e] of Object.entries(prevManifest.buckets)) if (!buckets[id] && known.has(id)) buckets[id] = e;
    }
    const totals = {
      files: Object.values(buckets).reduce((s, e) => s + e.files, 0),
      bytes: Object.values(buckets).reduce((s, e) => s + e.bytes, 0),
      failed: failedFiles,
    };
    const exitCode: ExitCode = failedFiles > 0 || failures.length > 0 ? EXIT.REJECTS : EXIT.OK;
    const manifest: StorageManifest = {
      source: { endpointHost: new URL(ctx.endpoint).hostname, projectId: ctx.projectId },
      appwrite: opts.appwriteKind,
      startedAt,
      finishedAt: new Date().toISOString(),
      buckets,
      totals,
      complete: exitCode === EXIT.OK && !subset && opts.limit === undefined,
    };
    writeJsonAtomic(run.p("storage", "manifest.json"), manifest);
    updateStep(run, init, "export-storage", {
      status: exitCode === EXIT.OK ? "done" : "failed",
      finishedAt: manifest.finishedAt,
      ms: Date.now() - t0,
      exitCode,
      counts,
      checksums,
    });
    log({ level: exitCode === EXIT.OK ? "info" : "error", event: "done", count: totals.files, ms: Date.now() - t0 });
    return { exitCode, dryRun: false, buckets: selected.length, files: totals.files, bytes: totals.bytes, failed: failedFiles, skipped: skippedFiles };
  } catch (err) {
    log({ level: "error", event: "failed", reason: describeError(err), ms: Date.now() - t0 });
    updateStep(run, init, "export-storage", { status: "failed", finishedAt: new Date().toISOString(), ms: Date.now() - t0, counts, checksums });
    throw err;
  }
}
