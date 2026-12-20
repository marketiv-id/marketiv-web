/**
 * Bagian bersama export-appwrite.ts dan export-storage.ts: tipe klien Appwrite minimal (agar bisa
 * diganti mock di uji), paginasi yang membawa `total`, resolusi run-dir/kind dari flag CLI.
 *
 * Semua panggilan ke Appwrite di sini hanya list/GET.
 */
import fs from "node:fs";
import path from "node:path";

import type { CommonFlags, Target } from "./cli.ts";
import { Query, withRetry } from "./appwrite.ts";
import { UsageError } from "./exit.ts";
import { assertAppwriteKindForTarget } from "./guard.ts";
import { openRunDir, type RunDir } from "./run-dir.ts";
import { RUN_KINDS, type RunKind } from "./types.ts";

type AnyRow = { $id: string; [k: string]: unknown };

/**
 * Subset klien Appwrite yang dipakai export. `AppwriteCtx` asli memenuhi bentuk ini, sehingga uji
 * cukup membuat objek berbentuk sama. HANYA metode baca yang ada di sini (tidak ada create/update/delete).
 */
export interface AppwriteReadCtx {
  endpoint: string;
  projectId: string;
  databaseId: string;
  /** Kunci API untuk unduhan blob; jangan dicetak/di-log. */
  apiKey: string;
  tablesDb: {
    listTables(p: { databaseId: string; queries?: string[] }): Promise<{ total: number; tables: Array<{ $id: string; name: string }> }>;
    listRows(p: { databaseId: string; tableId: string; queries?: string[] }): Promise<{ total: number; rows: AnyRow[] }>;
  };
  users: {
    list(p: { queries?: string[] }): Promise<{ total: number; users: AnyRow[] }>;
  };
  storage: {
    listBuckets(p: { queries?: string[] }): Promise<{ total: number; buckets: Array<{ $id: string; name: string }> }>;
    listFiles(p: { bucketId: string; queries?: string[] }): Promise<{ total: number; files: AnyRow[] }>;
  };
}

export interface RetryOpts {
  maxAttempts?: number;
  baseMs?: number;
}

/**
 * Paginasi cursor yang melaporkan `total` dari halaman pertama lewat `onTotal`.
 * Berhenti saat halaman < pageSize. Cursor yang tidak maju = error (hindari loop tak berujung).
 */
export async function* pageAll<T extends { $id: string }>(
  fetchPage: (queries: string[]) => Promise<{ total: number; items: T[] }>,
  o: { pageSize: number; onTotal?: (total: number) => void; retry?: RetryOpts },
): AsyncGenerator<T> {
  let cursor: string | null = null;
  let first = true;
  for (;;) {
    const queries = [Query.limit(o.pageSize), Query.orderAsc("$id")];
    if (cursor) queries.push(Query.cursorAfter(cursor));
    const page = await withRetry(() => fetchPage(queries), o.retry?.maxAttempts, o.retry?.baseMs);
    if (first) {
      o.onTotal?.(page.total);
      first = false;
    }
    for (const item of page.items) yield item;
    if (page.items.length < o.pageSize) return;
    const last = page.items[page.items.length - 1].$id;
    if (last === cursor) throw new Error("cursor paginasi tidak maju");
    cursor = last;
  }
}

/** Hanya `total` (satu panggilan limit 1), untuk --dry-run. */
export async function fetchTotal(
  fetchPage: (queries: string[]) => Promise<{ total: number }>,
  retry?: RetryOpts,
): Promise<number> {
  const page = await withRetry(() => fetchPage([Query.limit(1)]), retry?.maxAttempts, retry?.baseMs);
  return page.total;
}

/** Ringkas error Appwrite tanpa pesan bebas (bisa memuat URL/ID): hanya kode + tipe. */
export function describeError(err: unknown): string {
  const e = err as { code?: unknown; type?: unknown; name?: unknown };
  const parts = [`name=${typeof e?.name === "string" ? e.name : "Error"}`];
  if (typeof e?.code === "number" || typeof e?.code === "string") parts.push(`code=${String(e.code)}`);
  if (typeof e?.type === "string") parts.push(`type=${e.type}`);
  return parts.join(" ");
}

/** ID Appwrite dipakai sebagai nama berkas: tolak yang bisa keluar folder. */
export const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export function isSafeId(id: unknown): id is string {
  return typeof id === "string" && SAFE_ID_RE.test(id) && !id.includes("..");
}

const RUN_ID_KIND_RE = /^\d{8}T\d{6}Z-(rehearsal1|rehearsal2|synthetic|cutover|test)-[a-z0-9-]+$/;

/** Kind run: dari run-id / nama folder run bila berformat baku, kalau tidak dari --kind, default rehearsal1. */
export function resolveKind(o: { runDir?: string; runId?: string; kind?: string }): RunKind {
  let explicit: RunKind | undefined;
  if (o.kind !== undefined) {
    if (!(RUN_KINDS as readonly string[]).includes(o.kind)) throw new UsageError(`--kind tidak dikenal: ${o.kind}`);
    explicit = o.kind as RunKind;
  }
  const name = o.runId ?? (o.runDir ? path.basename(o.runDir) : undefined);
  const m = name ? RUN_ID_KIND_RE.exec(name) : null;
  const fromName = m ? (m[1] as RunKind) : undefined;
  if (explicit && fromName && explicit !== fromName) throw new UsageError("--kind bertentangan dengan kind di --run-id/--run-dir");
  return explicit ?? fromName ?? "rehearsal1";
}

/**
 * Buka run-dir dari flag bersama. `--out-dir` = alias `--run-dir` (kompatibel flag lama);
 * assertOutsideRepo dijalankan di dalam openRunDir.
 */
export function openExportRun(
  common: CommonFlags,
  raw: Record<string, string | boolean | undefined>,
): { run: RunDir; kind: RunKind } {
  const outDir = typeof raw["out-dir"] === "string" ? raw["out-dir"] : undefined;
  if (outDir && common.runDir) throw new UsageError("--out-dir dan --run-dir tidak boleh dipakai bersamaan");
  const runDir = common.runDir ?? outDir;
  const kind = resolveKind({ runDir, runId: common.runId, kind: typeof raw.kind === "string" ? raw.kind : undefined });
  const run = openRunDir({ runDir, runId: common.runId, kind, target: common.target });
  return { run, kind };
}

export function parseAppwriteKind(raw: Record<string, string | boolean | undefined>, target?: Target): "prod" | "staging" {
  const v = raw.appwrite ?? "prod";
  if (v !== "prod" && v !== "staging") throw new UsageError("--appwrite harus prod atau staging");
  if (target !== undefined) assertAppwriteKindForTarget(target, v);
  return v;
}

export function parsePositiveInt(raw: string | boolean | undefined, name: string, max: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new UsageError(`${name} harus bilangan bulat 1..${max}`);
  return n;
}

/**
 * Seperti writeJsonlAtomic (lib/jsonl.ts: `.part` lalu rename, 0600, format sama), tapi bila sumber data
 * melempar error di tengah jalan, stream ditutup dan `.part` dihapus. Versi lib membiarkan stream menggantung
 * (bisa memicu uncaughtException/ENOENT belakangan dan menimpa exit code). Lib dibekukan, maka varian ini di sini.
 */
export async function writeJsonlAtomicSafe<T>(file: string, items: AsyncIterable<T> | Iterable<T>): Promise<number> {
  const part = `${file}.part`;
  const stream = fs.createWriteStream(part, { mode: 0o600 });
  let streamErr: Error | null = null;
  stream.on("error", (e) => (streamErr = e));
  let count = 0;
  try {
    for await (const item of items as AsyncIterable<T>) {
      if (streamErr) throw streamErr;
      if (!stream.write(JSON.stringify(item) + "\n")) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = (): void => {
            stream.off("error", onErr);
            resolve();
          };
          const onErr = (e: Error): void => {
            stream.off("drain", onDrain);
            reject(e);
          };
          stream.once("drain", onDrain);
          stream.once("error", onErr);
        });
      }
      count++;
    }
    if (streamErr) throw streamErr;
    await new Promise<void>((resolve, reject) => stream.end((err?: Error | null) => (err ? reject(err) : resolve())));
    fs.renameSync(part, file);
    fs.chmodSync(file, 0o600);
    return count;
  } catch (err) {
    stream.destroy();
    if (!stream.closed) await new Promise<void>((r) => stream.once("close", () => r()));
    fs.rmSync(part, { force: true });
    throw err;
  }
}
