/**
 * Inti export tabel Appwrite + akun Auth ke JSONL (dipanggil export-appwrite.ts, dan uji lewat ctx tiruan).
 *
 * READ-ONLY terhadap Appwrite: hanya listTables / listRows / users.list (GET).
 * Output (di dalam run-dir, di luar repo):
 *   export/tables/<tableId>.jsonl  satu baris JSON per row, apa adanya ($id, $createdAt, $updatedAt, $permissions, kolom)
 *   export/auth/users.jsonl        akun Auth (PII + hash password), kecuali noAuth
 *   export/manifest.json           sumber, waktu, jumlah baris + sha256 per berkas, total versi Appwrite
 * Verifikasi: baris tertulis harus sama dengan `total` yang dilaporkan Appwrite; selisih = reject + exit 1.
 */
import fs from "node:fs";

import { EXIT, GuardError, UsageError, type ExitCode } from "./exit.ts";
import { appendJsonl } from "./jsonl.ts";
import { createLogger } from "./logger.ts";
import { readJson, sha256File, updateStep, writeJsonAtomic } from "./manifest.ts";
import type { RunDir } from "./run-dir.ts";
import type { RejectRecord, RunKind, StepState } from "./types.ts";
import { describeError, fetchTotal, isSafeId, pageAll, writeJsonlAtomicSafe, type AppwriteReadCtx, type RetryOpts } from "./export-common.ts";

export interface ExportOptions {
  run: RunDir;
  kind: RunKind;
  /** Nama tujuan run (local|staging); hanya untuk run.json. Sumber ditentukan appwriteKind. */
  target: string;
  appwriteKind: "prod" | "staging";
  only?: string[];
  resume: boolean;
  dryRun: boolean;
  noAuth: boolean;
  pageSize: number;
  retry?: RetryOpts;
}

export interface TableEntry {
  name: string;
  rows: number;
  sha256: string;
}

export interface ExportManifest {
  source: { endpointHost: string; projectId: string; databaseId: string };
  appwrite: "prod" | "staging";
  startedAt: string;
  finishedAt: string;
  tables: Record<string, TableEntry>;
  appwriteTotals: Record<string, number>;
  authUsers: number | null;
  authUsersTotal: number | null;
  /** false bila ada tabel selisih atau subset (--only) belum lengkap. */
  complete: boolean;
}

export interface ExportSummary {
  exitCode: ExitCode;
  dryRun: boolean;
  tables: number;
  totalRows: number;
  authUsers: number | null;
  mismatched: string[];
  skipped: string[];
}

const AUTH_KEY = "auth/users";

export async function runExport(ctx: AppwriteReadCtx, opts: ExportOptions): Promise<ExportSummary> {
  const { run, kind } = opts;
  const init = { kind, target: opts.target };
  const log = createLogger(run, "export");
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  log({ event: "start", reason: `appwrite=${opts.appwriteKind} dryRun=${opts.dryRun} resume=${opts.resume}` });

  // 1. Daftar tabel (dengan verifikasi total daftar itu sendiri).
  let listTotal = -1;
  const allTables: Array<{ $id: string; name: string }> = [];
  for await (const t of pageAll(
    (queries) => ctx.tablesDb.listTables({ databaseId: ctx.databaseId, queries }).then((r) => ({ total: r.total, items: r.tables })),
    { pageSize: opts.pageSize, onTotal: (n) => (listTotal = n), retry: opts.retry },
  )) {
    if (!isSafeId(t.$id)) throw new GuardError("ID tabel Appwrite tidak aman dipakai sebagai nama berkas");
    allTables.push({ $id: t.$id, name: t.name });
  }
  log({ event: "tables-listed", count: allTables.length });
  const listMismatch = allTables.length !== listTotal;
  if (listMismatch) log({ level: "error", event: "table-list-mismatch", reason: `listed=${allTables.length} total=${listTotal}` });

  const knownIds = new Set(allTables.map((t) => t.$id));
  const wantAuth = !opts.noAuth && (!opts.only || opts.only.includes("auth"));
  const onlyTables = opts.only?.filter((id) => id !== "auth");
  const unknown = onlyTables?.filter((id) => !knownIds.has(id)) ?? [];
  if (unknown.length > 0) throw new UsageError(`--only memuat tabel yang tidak ada di Appwrite: ${unknown.join(", ")}`);
  const selected = onlyTables ? allTables.filter((t) => onlyTables.includes(t.$id)) : allTables;
  const subset = opts.only !== undefined;

  const fetchRows = (tableId: string) => (queries: string[]) =>
    ctx.tablesDb.listRows({ databaseId: ctx.databaseId, tableId, queries }).then((r) => ({ total: r.total, items: r.rows }));
  const fetchUsers = (queries: string[]) => ctx.users.list({ queries }).then((r) => ({ total: r.total, items: r.users }));

  // 2. Dry-run: hanya total, tidak menulis data/state/manifest.
  if (opts.dryRun) {
    let totalRows = 0;
    for (const t of selected) {
      const total = await fetchTotal(
        (queries) => ctx.tablesDb.listRows({ databaseId: ctx.databaseId, tableId: t.$id, queries }),
        opts.retry,
      );
      totalRows += total;
      log({ event: "dry-run-table", table: t.$id, count: total });
    }
    let authTotal: number | null = null;
    if (wantAuth) {
      authTotal = await fetchTotal((queries) => ctx.users.list({ queries }), opts.retry);
      log({ event: "dry-run-auth", count: authTotal });
    }
    log({ event: "dry-run-done", count: totalRows, ms: Date.now() - t0 });
    return { exitCode: listMismatch ? EXIT.REJECTS : EXIT.OK, dryRun: true, tables: selected.length, totalRows, authUsers: authTotal, mismatched: [], skipped: [] };
  }

  // 3. Export sungguhan.
  const statePath = run.p("state", "export.json");
  const prev = opts.resume ? readJson<StepState>(statePath) : null;
  const counts: Record<string, number> = { ...(prev?.counts ?? {}) };
  const checksums: Record<string, string> = { ...(prev?.checksums ?? {}) };
  if (!opts.resume) {
    for (const k of Object.keys(counts)) delete counts[k];
    for (const k of Object.keys(checksums)) delete checksums[k];
  }
  const rejectsFile = run.p("rejects", "export-appwrite.jsonl");
  fs.rmSync(rejectsFile, { force: true });
  updateStep(run, init, "export", { status: "running", startedAt, finishedAt: undefined, exitCode: undefined, counts, checksums });

  const prevManifest = readJson<ExportManifest>(run.p("export", "manifest.json"));
  const tables: Record<string, TableEntry> = {};
  const appwriteTotals: Record<string, number> = {};
  const mismatched: string[] = [];
  const skipped: string[] = [];
  if (listMismatch) mismatched.push("(daftar-tabel)");

  /** Tulis satu berkas JSONL, verifikasi jumlah vs total Appwrite, catat state. Mengembalikan entri atau null bila selisih. */
  async function exportOne(
    key: string,
    rel: string,
    label: string,
    fetchPage: (queries: string[]) => Promise<{ total: number; items: Array<{ $id: string }> }>,
  ): Promise<{ rows: number; total: number; sha256: string; skipped: boolean } | null> {
    const file = run.p(...rel.split("/"));
    const prevSha = checksums[rel];
    if (opts.resume && counts[key] !== undefined && prevSha && fs.existsSync(file) && (await sha256File(file)) === prevSha) {
      log({ event: "skipped-resume", table: label, count: counts[key] });
      return { rows: counts[key], total: counts[key], sha256: prevSha, skipped: true };
    }
    delete counts[key];
    delete checksums[rel];
    let total = -1;
    const rows = await writeJsonlAtomicSafe(file, pageAll(fetchPage, { pageSize: opts.pageSize, onTotal: (n) => (total = n), retry: opts.retry }));
    if (rows !== total) {
      fs.rmSync(file, { force: true });
      const rec: RejectRecord = { sourceTable: label, sourceId: "*", reason: "count-mismatch", detail: { written: rows, appwriteTotal: total } };
      appendJsonl(rejectsFile, rec);
      log({ level: "error", event: "count-mismatch", table: label, count: rows, reason: `written=${rows} total=${total}` });
      return null;
    }
    const sha256 = await sha256File(file);
    counts[key] = rows;
    checksums[rel] = sha256;
    updateStep(run, init, "export", { counts, checksums });
    log({ event: "table-done", table: label, count: rows });
    return { rows, total, sha256, skipped: false };
  }

  try {
    for (const t of selected) {
      const r = await exportOne(t.$id, `export/tables/${t.$id}.jsonl`, t.$id, fetchRows(t.$id));
      if (!r) {
        mismatched.push(t.$id);
        continue;
      }
      tables[t.$id] = { name: t.name, rows: r.rows, sha256: r.sha256 };
      appwriteTotals[t.$id] = r.total;
      if (r.skipped) skipped.push(t.$id);
    }
    // Tabel di luar --only: bawa entri manifest sebelumnya (bila ada) supaya subset tidak menghapus hasil lama.
    if (subset && prevManifest) {
      for (const t of allTables) {
        if (tables[t.$id] || selected.includes(t)) continue;
        const old = prevManifest.tables[t.$id];
        if (old) {
          tables[t.$id] = old;
          appwriteTotals[t.$id] = prevManifest.appwriteTotals[t.$id] ?? old.rows;
        }
      }
    }

    let authUsers: number | null = prevManifest?.authUsers ?? null;
    let authUsersTotal: number | null = prevManifest?.authUsersTotal ?? null;
    if (!subset) {
      authUsers = null;
      authUsersTotal = null;
    }
    if (wantAuth) {
      const r = await exportOne(AUTH_KEY, "export/auth/users.jsonl", "auth", fetchUsers);
      if (r) {
        authUsers = r.rows;
        authUsersTotal = r.total;
        if (r.skipped) skipped.push("auth");
      } else {
        mismatched.push("auth");
        authUsers = null;
        authUsersTotal = null;
      }
    }

    const complete = mismatched.length === 0 && !subset;
    const manifest: ExportManifest = {
      source: { endpointHost: new URL(ctx.endpoint).hostname, projectId: ctx.projectId, databaseId: ctx.databaseId },
      appwrite: opts.appwriteKind,
      startedAt,
      finishedAt: new Date().toISOString(),
      tables,
      appwriteTotals,
      authUsers,
      authUsersTotal,
      complete,
    };
    writeJsonAtomic(run.p("export", "manifest.json"), manifest);

    const exitCode: ExitCode = mismatched.length > 0 ? EXIT.REJECTS : EXIT.OK;
    updateStep(run, init, "export", {
      status: exitCode === EXIT.OK ? "done" : "failed",
      finishedAt: manifest.finishedAt,
      ms: Date.now() - t0,
      exitCode,
      counts,
      checksums,
    });
    const totalRows = Object.values(tables).reduce((s, t) => s + t.rows, 0);
    log({ level: exitCode === EXIT.OK ? "info" : "error", event: "done", count: totalRows, ms: Date.now() - t0 });
    return { exitCode, dryRun: false, tables: Object.keys(tables).length, totalRows, authUsers, mismatched, skipped };
  } catch (err) {
    log({ level: "error", event: "failed", reason: describeError(err), ms: Date.now() - t0 });
    updateStep(run, init, "export", { status: "failed", finishedAt: new Date().toISOString(), ms: Date.now() - t0, counts, checksums });
    throw err;
  }
}
