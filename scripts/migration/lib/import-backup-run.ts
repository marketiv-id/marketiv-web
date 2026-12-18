/**
 * Ubah hasil `backup/export-appwrite-backup.mjs` (folder `tables/*.json` berisi array, `auth/users.json`,
 * `storage/<bucket>/{files.json,<fileId>/<nama>}`, `manifest.json`) menjadi layout run-dir yang dipahami
 * import-users/transform-load/copy-storage/reconcile — SAMA dengan keluaran export-appwrite + export-storage.
 *
 * Hanya MEMBACA folder backup. Tidak ada jaringan. Backup berisi PII + hash password: folder run ada di luar repo.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { assertAppwriteProject } from "./guard.ts";
import { PrereqError, EXIT, type ExitCode } from "./exit.ts";
import { writeJsonlAtomic } from "./jsonl.ts";
import { createLogger } from "./logger.ts";
import { sha256File, updateStep, writeJsonAtomic } from "./manifest.ts";
import type { RunDir } from "./run-dir.ts";
import {
  buildFileRow,
  indexDbRow,
  resolveOwner,
  dbKey,
  type AppwriteFileMeta,
  type DbOwnerIndex,
} from "./export-storage-logic.ts";
import type { Row, RunKind } from "./types.ts";

export interface ImportBackupOptions {
  backupDir: string;
  run: RunDir;
  kind: RunKind;
  target: string;
}

export interface ImportBackupSummary {
  exitCode: ExitCode;
  tables: number;
  totalRows: number;
  authUsers: number;
  buckets: number;
  files: number;
  mismatches: string[];
  backupCreatedAt: string;
}

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8")) as T;
const sha256Text = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

export async function runImportBackup(opts: ImportBackupOptions): Promise<ImportBackupSummary> {
  const { backupDir, run } = opts;
  const init = { kind: opts.kind, target: opts.target };
  const log = createLogger(run, "export");
  const t0 = Date.now();
  const mfFile = path.join(backupDir, "manifest.json");
  if (!fs.existsSync(mfFile)) throw new PrereqError("manifest.json tidak ada di folder backup");
  const bm = readJson<{ createdAt: string; endpoint: string; projectId: string; databaseId: string; tables: Record<string, number>; buckets?: Record<string, { files: number; bytes: number }> }>(mfFile);
  assertAppwriteProject(bm.projectId, "prod"); // backup harus berasal dari project produksi yang dikenal
  updateStep(run, init, "export", { status: "running", startedAt: new Date().toISOString() });
  log({ event: "import-backup-start", reason: `backup=${bm.createdAt}` });

  const schemaTables = fs.existsSync(path.join(backupDir, "schema", "tables.json"))
    ? readJson<Array<{ $id?: string; name?: string }>>(path.join(backupDir, "schema", "tables.json"))
    : [];
  const nameOf = new Map(schemaTables.filter((t) => t.$id).map((t) => [t.$id as string, t.name ?? (t.$id as string)]));

  const mismatches: string[] = [];
  const tables: Record<string, { name: string; rows: number; sha256: string }> = {};
  const totals: Record<string, number> = {};
  const owners: DbOwnerIndex = new Map();
  let totalRows = 0;

  for (const [id, expected] of Object.entries(bm.tables)) {
    const f = path.join(backupDir, "tables", `${id}.json`);
    if (!fs.existsSync(f)) {
      mismatches.push(`${id}: berkas tabel tidak ada`);
      continue;
    }
    const rows = readJson<Row[]>(f);
    if (!Array.isArray(rows) || rows.length !== expected) {
      mismatches.push(`${id}: manifest=${expected} berkas=${Array.isArray(rows) ? rows.length : "?"}`);
      continue;
    }
    const out = run.p("export", "tables", `${id}.jsonl`);
    await writeJsonlAtomic(out, rows);
    tables[id] = { name: nameOf.get(id) ?? id, rows: rows.length, sha256: await sha256File(out) };
    totals[id] = expected;
    totalRows += rows.length;
    for (const r of rows) indexDbRow(owners, id, r as Record<string, unknown>);
    log({ event: "table", table: id, count: rows.length });
  }

  const authFile = path.join(backupDir, "auth", "users.json");
  const auth = fs.existsSync(authFile) ? readJson<Row[]>(authFile) : [];
  await writeJsonlAtomic(run.p("export", "auth", "users.jsonl"), auth);
  log({ event: "auth", count: auth.length });

  const now = new Date().toISOString();
  const complete = mismatches.length === 0;
  writeJsonAtomic(run.p("export", "manifest.json"), {
    source: { endpointHost: new URL(bm.endpoint).hostname, projectId: bm.projectId, databaseId: bm.databaseId },
    appwrite: "prod",
    startedAt: now,
    finishedAt: now,
    tables,
    appwriteTotals: totals,
    authUsers: auth.length,
    authUsersTotal: auth.length,
    complete,
    fromBackup: { createdAt: bm.createdAt },
  });

  // storage
  const buckets: Record<string, { files: number; bytes: number; sha256ofIndex: string; appwriteTotal: number }> = {};
  let files = 0;
  let failed = 0;
  const sroot = path.join(backupDir, "storage");
  for (const bucket of fs.existsSync(sroot) ? fs.readdirSync(sroot).sort() : []) {
    const bdir = path.join(sroot, bucket);
    if (!fs.statSync(bdir).isDirectory()) continue;
    const metaFile = path.join(bdir, "files.json");
    const metas = fs.existsSync(metaFile) ? readJson<AppwriteFileMeta[]>(metaFile) : [];
    fs.mkdirSync(run.p("storage", bucket, "blobs"), { recursive: true, mode: 0o700 });
    const rows: unknown[] = [];
    let bytes = 0;
    for (const m of metas) {
      const dir = path.join(bdir, m.$id);
      const blobs = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
      if (blobs.length !== 1) {
        failed++;
        mismatches.push(`storage/${bucket}/${m.$id}: blob ${blobs.length === 0 ? "tidak ada" : "ambigu"}`);
        continue;
      }
      const src = path.join(dir, blobs[0]);
      const size = fs.statSync(src).size;
      if (typeof m.sizeOriginal === "number" && m.sizeOriginal !== size) {
        failed++;
        mismatches.push(`storage/${bucket}/${m.$id}: ukuran blob ${size} != metadata ${m.sizeOriginal}`);
        continue;
      }
      const dest = run.p("storage", bucket, "blobs", m.$id);
      fs.copyFileSync(src, dest);
      fs.chmodSync(dest, 0o600);
      const sha = await sha256File(dest);
      rows.push(buildFileRow({ ...m, bucketId: bucket }, bucket, { sizeBytes: size, sha256: sha }, resolveOwner(m.$permissions ?? [], owners.get(dbKey(bucket, m.$id)))));
      bytes += size;
    }
    const index = run.p("storage", bucket, "_files.jsonl");
    await writeJsonlAtomic(index, rows);
    buckets[bucket] = { files: rows.length, bytes, sha256ofIndex: await sha256File(index), appwriteTotal: metas.length };
    files += rows.length;
    const exp = bm.buckets?.[bucket]?.files;
    if (exp !== undefined && exp !== metas.length) mismatches.push(`storage/${bucket}: manifest=${exp} files.json=${metas.length}`);
    log({ event: "bucket", table: bucket, count: rows.length });
  }
  writeJsonAtomic(run.p("storage", "manifest.json"), {
    source: { endpointHost: new URL(bm.endpoint).hostname, projectId: bm.projectId },
    appwrite: "prod",
    startedAt: now,
    finishedAt: now,
    buckets,
    totals: { files, bytes: Object.values(buckets).reduce((n, b) => n + b.bytes, 0), failed },
    complete: failed === 0 && complete,
  });

  const exitCode: ExitCode = mismatches.length > 0 ? EXIT.REJECTS : EXIT.OK;
  for (const m of mismatches) log({ event: "mismatch", level: "error", reason: m.slice(0, 160) });
  updateStep(run, init, "export", {
    status: exitCode === EXIT.OK ? "done" : "failed",
    finishedAt: new Date().toISOString(),
    ms: Date.now() - t0,
    exitCode,
    counts: { tables: Object.keys(tables).length, rows: totalRows, authUsers: auth.length, files },
  });
  return { exitCode, tables: Object.keys(tables).length, totalRows, authUsers: auth.length, buckets: Object.keys(buckets).length, files, mismatches, backupCreatedAt: bm.createdAt };
}
