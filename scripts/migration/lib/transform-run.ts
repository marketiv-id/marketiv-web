/**
 * Orkestrasi transform-load (dipanggil transform-load.ts; uji memanggil langsung dengan TargetDb tiruan).
 *
 * Tahap (lihat mapping.ts): 1..6 memuat tabel sumber; 7 = pasca-muat (wallet dari ledger, backfill kuota,
 * file dibagikan ke order, A6). Satu transaksi per tahap bila target = pg. Checkpoint per tahap di
 * state/transform-load.json (`counts["stage.N.done"]`), dipakai `--resume`.
 *
 * Idempoten: INSERT ... ON CONFLICT DO NOTHING (default). `--refresh` mengizinkan DO UPDATE.
 * Reject: public.migration_rejects + <run-dir>/rejects/<tabel>.jsonl (tanpa isi baris/PII).
 * Exit 1 bila ada reject/selisih di luar --allow-reject.
 */
import fs from "node:fs";

import { TABLES, tableByPg, type TableMap } from "../mapping.ts";
import { EXIT, PrereqError, UsageError, type ExitCode } from "./exit.ts";
import { describeError, isSafeId } from "./export-common.ts";
import { readJsonl, writeJsonlAtomic } from "./jsonl.ts";
import { createLogger } from "./logger.ts";
import { readJson, sha256File, updateStep, writeJsonAtomic } from "./manifest.ts";
import type { RunDir } from "./run-dir.ts";
import { byCreatedThenId, buildWallets, computeLedgerTotals, planLedger, type LegacyWallet } from "./transform-ledger.ts";
import { planTable, type PlanCtx, type TablePlan } from "./transform-plan.ts";
import { makeReject, unallowedRejects, type AllowRule } from "./transform-reject.ts";
import { buildFileShares, buildUsageRows, protectRefreshRow, refreshProtectedColumns } from "./transform-rules.ts";
import { assertSchemaReady, isRowLevelError, type TargetDb } from "./transform-target.ts";
import type { RejectRecord, Row, RunKind, StepState } from "./types.ts";

export interface TransformOptions {
  run: RunDir;
  kind: RunKind;
  /** local | staging | prod (run.json/laporan; "prod" juga memperketat --require-empty). */
  target: string;
  db: TargetDb;
  dryRun: boolean;
  only?: string[];
  batchSize: number;
  resume: boolean;
  limit?: number;
  requireEmpty: boolean;
  refresh: boolean;
  allowReject: AllowRule[];
  /** true = log tidak diecho ke stderr (uji); berkas log tetap ditulis. */
  quiet?: boolean;
}

export interface TableSummary {
  read: number;
  loaded: number;
  /** Sudah ada di target (DO NOTHING, tidak disentuh). */
  existing: number;
  /** Ditimpa (--refresh). */
  refreshed: number;
  rejected: number;
  /** Baris sumber yang digabung (mis. brief lama kalah dari v2); tidak dimuat dan bukan reject. */
  merged: number;
  /** Dry-run: jumlah baris yang AKAN dimuat. */
  planned?: number;
  notes: Record<string, number>;
}

export interface TransformReport {
  runId: string;
  target: string;
  /** Jalur tulis: pg (transaksi per tahap) atau rest. */
  path: "pg" | "rest";
  dryRun: boolean;
  refresh: boolean;
  startedAt: string;
  finishedAt: string;
  totalMs: number;
  stages: Record<string, { ms: number; skipped?: boolean }>;
  tables: Record<string, TableSummary>;
  rejectsByReason: Record<string, number>;
  unallowedRejects: Record<string, number>;
  reconciliationDiffRows: number | null;
  limitations: string[];
  exitCode: number;
}

export interface TransformResult {
  exitCode: ExitCode;
  report: TransformReport;
  reportFile: string;
}

// ---------------------------------------------------------------------------
// --only
// ---------------------------------------------------------------------------
interface Selection {
  tables: Set<string>;
  stages: Set<number>;
  all: boolean;
}

export function parseOnly(only: string[] | undefined): Selection {
  if (!only || only.length === 0) return { tables: new Set(), stages: new Set(), all: true };
  const sel: Selection = { tables: new Set(), stages: new Set(), all: false };
  for (const tok of only) {
    const m = /^(?:tahap)?([1-7])$/.exec(tok);
    if (m) sel.stages.add(Number(m[1]));
    else if (tableByPg(tok)) sel.tables.add(tok);
    else throw new UsageError(`--only: "${tok.slice(0, 60)}" bukan nama tabel Postgres atau tahap (tahap1..tahap7)`);
  }
  return sel;
}

function stageOf(t: TableMap): number {
  return t.stage;
}

/** Tabel sumber yang dimuat pada tahap n (wallets = tahap 7, ditangani terpisah). */
function tablesOfStage(n: number, sel: Selection): TableMap[] {
  return TABLES.filter((t) => stageOf(t) === n && t.pg !== "wallets" && (sel.all || sel.stages.has(n) || sel.tables.has(t.pg)));
}

function stageSelected(n: number, sel: Selection): boolean {
  if (n === 7) return sel.all || sel.stages.has(7) || sel.tables.has("wallets");
  return tablesOfStage(n, sel).length > 0;
}

// ---------------------------------------------------------------------------
// Manifest export
// ---------------------------------------------------------------------------
interface ManifestLite {
  complete?: boolean;
  tables?: Record<string, { rows: number; sha256?: string }>;
}

async function verifyExport(run: RunDir, tolerateIncomplete: boolean): Promise<ManifestLite> {
  const manifest = readJson<ManifestLite>(run.p("export", "manifest.json"));
  if (!manifest) throw new PrereqError("export/manifest.json tidak ada di run-dir: jalankan export-appwrite dulu");
  if (manifest.complete === false && !tolerateIncomplete) {
    throw new PrereqError("manifest export TIDAK lengkap (complete=false): ulangi export atau pakai --only/--limit");
  }
  for (const [id, entry] of Object.entries(manifest.tables ?? {})) {
    if (!isSafeId(id)) throw new PrereqError("manifest memuat ID tabel yang tidak aman");
    const file = run.p("export", "tables", `${id}.jsonl`);
    if (!fs.existsSync(file)) throw new PrereqError(`berkas export tabel ${id} hilang`);
    if (entry.sha256 && (await sha256File(file)) !== entry.sha256) {
      throw new PrereqError(`sha256 berkas export tabel ${id} tidak cocok dengan manifest (berkas berubah?)`);
    }
  }
  return manifest;
}

// ---------------------------------------------------------------------------
// Penyimpan reject
// ---------------------------------------------------------------------------
class RejectStore {
  private readonly byTable = new Map<string, Map<string, RejectRecord>>();
  private readonly run: RunDir;
  private readonly persist: boolean;
  constructor(run: RunDir, persist: boolean) {
    this.run = run;
    this.persist = persist;
  }

  private file(table: string): string {
    return this.run.p("rejects", `${table}.jsonl`);
  }

  /** resume: baca berkas yang ada. Bukan resume: hapus berkas tabel dalam cakupan (hanya <tabel>.jsonl milik kita). */
  async init(resume: boolean, scope: string[]): Promise<void> {
    if (!this.persist) return;
    for (const table of scope) {
      const f = this.file(table);
      if (!fs.existsSync(f)) continue;
      if (resume) {
        for (const r of await readJsonl<RejectRecord>(f)) this.set(table, r);
      } else {
        fs.rmSync(f, { force: true });
      }
    }
  }

  private set(table: string, r: RejectRecord): void {
    const m = this.byTable.get(table) ?? new Map<string, RejectRecord>();
    m.set(`${r.sourceId}\u0000${r.reason}`, r);
    this.byTable.set(table, m);
  }

  async add(table: string, recs: RejectRecord[]): Promise<void> {
    if (recs.length === 0) return;
    for (const r of recs) this.set(table, r);
    if (this.persist) await writeJsonlAtomic(this.file(table), this.byTable.get(table)!.values());
  }

  all(): RejectRecord[] {
    return [...this.byTable.values()].flatMap((m) => [...m.values()]);
  }

  count(table: string): number {
    return this.byTable.get(table)?.size ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
/**
 * Error data (SQLSTATE 22/23) yang lolos dari penjaga baris membawa pesan Postgres yang bisa memuat nilai baris
 * ("Key (email)=(...)"): jangan diteruskan apa adanya ke log/stderr. Error lain (koneksi, hak akses, sintaks) aman.
 */
function safeError(err: unknown): Error {
  if (isRowLevelError(err)) return new Error(`kesalahan data tidak tertangani (${describeError(err)})`);
  return err instanceof Error ? err : new Error(String(err));
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

export async function runTransformLoad(o: TransformOptions): Promise<TransformResult> {
  const { run, db } = o;
  const init = { kind: o.kind, target: o.target };
  const log = createLogger(run, "transform-load", !o.quiet);
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const sel = parseOnly(o.only);
  const limitations: string[] = [];
  if (db.kind === "rest") {
    limitations.push("rest: tanpa transaksi per tahap; UPDATE (offer_id, shared_with_order_id, --refresh) menimpa updated_at=now() lewat trigger set_updated_at");
  }
  log({ event: "start", reason: `path=${db.kind} dryRun=${o.dryRun} resume=${o.resume} refresh=${o.refresh}` });

  await verifyExport(run, o.only !== undefined || o.limit !== undefined || o.dryRun);
  await assertSchemaReady(db);

  // --- sumber --- (tabel kecil: dimuat sekali ke memori, terurut ($createdAt,$id))
  const cache = new Map<string, Row[]>();
  for (const t of TABLES) {
    for (const source of t.sources) {
      const f = run.p("export", "tables", `${source}.jsonl`);
      cache.set(source, isSafeId(source) && fs.existsSync(f) ? (await readJsonl<Row>(f)).sort(byCreatedThenId) : []);
    }
  }
  const read = (tableId: string): Row[] => cache.get(tableId) ?? [];

  const userMap = await db.readUserMap();
  if (!o.dryRun && read("users").length > 0 && userMap.size === 0) {
    throw new PrereqError("legacy_user_map kosong: jalankan import-users dulu (semua baris users akan ditolak)");
  }

  const scopeTables = TABLES.filter((t) => !t.skip && t.pg !== "wallets" && (sel.all || sel.stages.has(t.stage) || sel.tables.has(t.pg))).map((t) => t.pg);
  // --require-empty. Pada target prod pengecekannya diperketat: (1) mencakup SEMUA tabel data (bukan hanya yang dipilih
  // --only/tahap), (2) --resume tanpa state sebelumnya (run-dir baru) TIDAK melewati pengecekan.
  const isProd = o.target === "prod";
  const hasPriorState = o.resume && readJson<StepState>(run.p("state", "transform-load.json")) !== null;
  if (o.requireEmpty && !o.dryRun && (!o.resume || (isProd && !hasPriorState))) {
    const check = isProd
      ? [...new Set([...TABLES.filter((t) => !t.skip).map((t) => t.pg), "wallets"])]
      : [...scopeTables, ...(stageSelected(7, sel) ? ["wallets"] : [])];
    const counts = await db.countRows(check);
    const nonEmpty = Object.entries(counts).filter(([, n]) => n > 0).map(([t]) => t);
    if (nonEmpty.length > 0) {
      throw new PrereqError(`--require-empty: tabel target tidak kosong: ${nonEmpty.join(", ")}`);
    }
  }

  const store = new RejectStore(run, !o.dryRun);
  await store.init(o.resume, [...new Set([...scopeTables, "wallets"])]);

  const prev = o.resume ? readJson<StepState>(run.p("state", "transform-load.json")) : null;
  const counts: Record<string, number> = { ...(prev?.counts ?? {}) };
  const checksums: Record<string, string> = { ...(prev?.checksums ?? {}) };
  if (!o.dryRun) {
    updateStep(run, init, "transform-load", { status: "running", startedAt, finishedAt: undefined, exitCode: undefined, counts, checksums });
  }

  const summaries: Record<string, TableSummary> = {};
  const stageInfo: TransformReport["stages"] = {};
  const planCtx: PlanCtx = { userMap, read, limit: o.limit };
  const plans = new Map<string, TablePlan>();
  const planOf = (t: TableMap): TablePlan => {
    let p = plans.get(t.pg);
    if (!p) {
      p = planTable(t, planCtx);
      plans.set(t.pg, p);
    }
    return p;
  };
  const summaryOf = (t: string): TableSummary => (summaries[t] ??= { read: 0, loaded: 0, existing: 0, refreshed: 0, rejected: 0, merged: 0, notes: {} });
  const bump = (s: TableSummary, k: string, n = 1): void => void (s.notes[k] = (s.notes[k] ?? 0) + n);

  // Semua reject satu tahap dikumpulkan: ditulis ke DB (dalam transaksi tahap) lalu ke berkas.
  let stageRejects: { table: string; recs: RejectRecord[] }[] = [];
  const addRejects = (table: string, recs: RejectRecord[]): void => void (recs.length > 0 && stageRejects.push({ table, recs }));

  async function processTable(t: TableMap): Promise<void> {
    const plan = planOf(t);
    const s = summaryOf(t.pg);
    s.read = plan.read;
    s.merged = plan.merged;
    for (const [k, n] of Object.entries(plan.notes)) bump(s, k, n);
    if (t.skip) {
      s.read = read(t.sources[0]).length;
      bump(s, t.skip, s.read);
      return;
    }
    const tt = Date.now();
    addRejects(t.pg, plan.rejects);
    if (o.dryRun) {
      s.planned = plan.rows.length;
    } else {
      if (o.refresh) {
        // Setelah copy-storage kolom URL/path sudah ditulis ulang: jangan dibalik ke nilai lama dari sumber.
        const cols = refreshProtectedColumns(t.pg);
        if (cols.length > 0) {
          let kept = 0;
          for (let i = 0; i < plan.rows.length; i += o.batchSize) {
            const chunk = plan.rows.slice(i, i + o.batchSize);
            const current = await db.readCurrent(t.pg, chunk.map((r) => String(r.id)), cols);
            let known = new Set<string>();
            if (t.pg === "deliverables") {
              const ids = chunk.flatMap((r) => [r.file_id, current.get(String(r.id))?.file_id]).filter((x): x is string => typeof x === "string");
              known = await db.existingIds("user_files", [...new Set(ids)]);
            }
            for (const r of chunk) kept += protectRefreshRow(t.pg, r, current.get(String(r.id)), known);
          }
          if (kept > 0) bump(s, "refresh_url_dipertahankan", kept);
        }
      }
      const out = await db.insert({ table: t.pg, rows: plan.rows, conflict: "id", refresh: o.refresh, batchSize: o.batchSize });
      s.loaded = out.inserted;
      s.existing = out.existing;
      s.refreshed = out.refreshed;
      addRejects(t.pg, out.rejected.map((r) => makeReject(t.pg, plan.idToSource.get(r.id) ?? r.id, r.reason)));
    }
    log({ event: "table", table: t.pg, count: plan.rows.length, ms: Date.now() - tt });
  }

  // ---- tahap 1..6 ----
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const tables = tablesOfStage(n, sel);
    if (tables.length === 0) continue;
    if (o.resume && counts[`stage.${n}.done`] === 1 && !o.dryRun) {
      stageInfo[`tahap${n}`] = { ms: 0, skipped: true };
      log({ event: "stage-skipped-resume", count: n });
      continue;
    }
    const ts = Date.now();
    stageRejects = [];
    if (!o.dryRun) await db.begin();
    try {
      for (const t of tables) await processTable(t);

      if (n === 1 && tables.some((t) => t.pg === "users")) {
        const pairs = planOf(tableByPg("users")!).legacyRowIds ?? [];
        const s = summaryOf("users");
        const a5 = [...userMap.keys()].filter((legacy) => !pairs.some(([l]) => l === legacy)).length;
        if (a5 > 0) bump(s, "a5_auth_tanpa_baris_users", a5);
        if (!o.dryRun) {
          const out = await db.setLegacyRowIds(pairs);
          bump(s, "a6_legacy_users_row_id_diisi", out.changed);
          addRejects("users", out.rejected.map((r) => makeReject("users", r.id, `legacy_row_id:${r.reason}`)));
        }
      }
      if (n === 3 && tables.some((t) => t.pg === "offers")) {
        const pairs = planOf(tableByPg("conversations")!).conversationOffers ?? [];
        const s = summaryOf("conversations");
        if (!o.dryRun) {
          const out = await db.linkConversationOffers(pairs);
          bump(s, "offer_id_ditautkan", out.changed);
          bump(s, "offer_id_sudah_tertaut", out.unchanged);
          addRejects("conversations", out.rejected.map((r) => makeReject("conversations", r.id, r.reason)));
        } else {
          bump(s, "offer_id_akan_ditautkan", pairs.length);
        }
      }

      if (!o.dryRun) {
        const all = stageRejects.flatMap((x) => x.recs);
        await db.writeRejects(run.runId, all);
        await db.commit();
      }
    } catch (err) {
      if (!o.dryRun) await db.rollback();
      const safe = safeError(err);
      log({ level: "error", event: "stage-failed", count: n, reason: safe.message });
      if (!o.dryRun) updateStep(run, init, "transform-load", { status: "failed", finishedAt: new Date().toISOString(), ms: Date.now() - t0, counts, checksums });
      throw safe;
    }
    for (const x of stageRejects) await store.add(x.table, x.recs);
    for (const t of tables) summaryOf(t.pg).rejected = store.count(t.pg);
    if (tables.some((t) => t.pg === "conversations")) summaryOf("conversations").rejected = store.count("conversations");
    const ms = Date.now() - ts;
    stageInfo[`tahap${n}`] = { ms };
    counts[`stage.${n}.ms`] = ms;
    counts[`stage.${n}.done`] = 1;
    for (const t of tables) {
      counts[`${t.pg}.read`] = summaryOf(t.pg).read;
      counts[`${t.pg}.loaded`] = summaryOf(t.pg).loaded + summaryOf(t.pg).existing;
      counts[`${t.pg}.rejected`] = summaryOf(t.pg).rejected;
    }
    if (!o.dryRun) updateStep(run, init, "transform-load", { counts, checksums });
    log({ event: "stage-done", count: n, ms });
  }

  // ---- tahap 7: wallet dari ledger + backfill ----
  let reconDiff: number | null = null;
  if (stageSelected(7, sel) && !(o.resume && counts["stage.7.done"] === 1 && !o.dryRun)) {
    const ts = Date.now();
    stageRejects = [];
    if (!o.dryRun) await db.begin();
    try {
      // Ledger & user termigrasi: dari target (sesudah muat); dry-run: dari rencana.
      const usersPlan = planOf(tableByPg("users")!);
      const userIds = o.dryRun ? usersPlan.rows.map((r) => String(r.id)) : await db.readMigratedUserIds();
      const ledgerRows = o.dryRun
        ? planOf(tableByPg("transactions")!).rows.map((r) => ({ userId: String(r.user_id), type: String(r.type), amount: num(r.amount) }))
        : await db.readLedger();
      const totals = computeLedgerTotals(ledgerRows);

      const pendingByUser = new Map<string, number>();
      for (const [legacy, amount] of planLedger(read("transactions")).pendingRewardByLegacyUser) {
        const u = userMap.get(legacy);
        if (u) pendingByUser.set(u, (pendingByUser.get(u) ?? 0) + amount);
      }
      const legacyWallets: LegacyWallet[] = read("wallets")
        .slice(0, o.limit ?? undefined)
        .map((w) => ({
          id: String(w.$id),
          legacyUserId: String(w.userId ?? ""),
          userId: userMap.get(String(w.userId ?? "").trim()) ?? null,
          balance: num(w.balance),
          pending: num(w.pendingBalance),
          createdAt: String(w.$createdAt ?? ""),
        }));
      const wallets = buildWallets({ userIds, legacyWallets, ledger: totals, pendingRewardByUser: pendingByUser });
      const ws = summaryOf("wallets");
      ws.read = legacyWallets.length;
      bump(ws, "dibangun_dari_ledger", wallets.rows.length);
      // wallet legacy yang user-nya tidak dikenal ditolak seperti tabel lain
      const walletRejects: RejectRecord[] = legacyWallets
        .filter((w) => !w.userId)
        .map((w) => makeReject("wallets", w.id, "user_tidak_dikenal:user_id"));
      walletRejects.push(...wallets.flags.map((f) => makeReject("wallets", f.sourceId, f.reason, f.detail)));
      addRejects("wallets", walletRejects);

      if (o.dryRun) {
        ws.planned = wallets.rows.length;
      } else {
        const out = await db.insert({ table: "wallets", rows: wallets.rows.map((w) => ({ ...w })), conflict: "user_id", refresh: o.refresh, batchSize: o.batchSize });
        ws.loaded = out.inserted;
        ws.existing = out.existing;
        ws.refreshed = out.refreshed;
        addRejects("wallets", out.rejected.map((r) => makeReject("wallets", r.id, r.reason)));
      }

      // backfill user_storage_usage untuk user tanpa baris kuota (dihitung dari user_files AKTIF di target)
      const us = summaryOf("user_storage_usage");
      const usage = o.dryRun ? new Map() : await db.readActiveFileUsage();
      const usageRows = buildUsageRows(userIds, usage);
      if (o.dryRun) {
        bump(us, "backfill_direncanakan", usageRows.length);
      } else {
        const out = await db.insert({ table: "user_storage_usage", rows: usageRows, conflict: "user_id", refresh: false, batchSize: o.batchSize });
        bump(us, "backfill_dibuat", out.inserted);
        addRejects("user_storage_usage", out.rejected.map((r) => makeReject("user_storage_usage", r.id, r.reason)));
      }

      // user_files.shared_with_order_id dari deliverables (source=storage)
      const shares = [...buildFileShares(read("deliverables"))];
      const fs_ = summaryOf("user_files");
      if (o.dryRun) {
        bump(fs_, "shared_with_order_akan_diisi", shares.length);
      } else {
        const out = await db.shareUserFiles(shares);
        bump(fs_, "shared_with_order_diisi", out.changed);
        addRejects("user_files", out.rejected.map((r) => makeReject("user_files", r.id, `shared_with_order:${r.reason}`)));
      }

      if (!o.dryRun) {
        reconDiff = await db.reconciliationDiffCount();
        await db.writeRejects(run.runId, stageRejects.flatMap((x) => x.recs));
        await db.commit();
      }
    } catch (err) {
      if (!o.dryRun) await db.rollback();
      const safe = safeError(err);
      log({ level: "error", event: "stage-failed", count: 7, reason: safe.message });
      if (!o.dryRun) updateStep(run, init, "transform-load", { status: "failed", finishedAt: new Date().toISOString(), ms: Date.now() - t0, counts, checksums });
      throw safe;
    }
    for (const x of stageRejects) await store.add(x.table, x.recs);
    for (const tname of ["wallets", "user_storage_usage", "user_files"]) {
      if (summaries[tname]) summaries[tname].rejected = store.count(tname);
    }
    const ms = Date.now() - ts;
    stageInfo.tahap7 = { ms };
    counts["stage.7.ms"] = ms;
    counts["stage.7.done"] = 1;
    if (!o.dryRun) updateStep(run, init, "transform-load", { counts, checksums });
    log({ event: "stage-done", count: 7, ms });
  } else if (stageSelected(7, sel)) {
    stageInfo.tahap7 = { ms: 0, skipped: true };
  }

  // ---- hasil akhir ----
  const rejectsAll = store.all();
  const unallowed = unallowedRejects(o.allowReject, rejectsAll);
  const rejectsByReason: Record<string, number> = {};
  for (const r of rejectsAll) rejectsByReason[`${r.sourceTable}:${r.reason}`] = (rejectsByReason[`${r.sourceTable}:${r.reason}`] ?? 0) + 1;
  const failed = Object.keys(unallowed).length > 0 || (reconDiff ?? 0) > 0;
  const exitCode: ExitCode = failed ? EXIT.REJECTS : EXIT.OK;

  const finishedAt = new Date().toISOString();
  limitations.push(...(db.warnings ?? []));
  const report: TransformReport = {
    runId: run.runId,
    target: o.target,
    path: db.kind,
    dryRun: o.dryRun,
    refresh: o.refresh,
    startedAt,
    finishedAt,
    totalMs: Date.now() - t0,
    stages: stageInfo,
    tables: summaries,
    rejectsByReason,
    unallowedRejects: unallowed,
    reconciliationDiffRows: reconDiff,
    limitations,
    exitCode,
  };
  const reportFile = run.p("reports", `transform-load-${finishedAt.replace(/[:.]/g, "-")}.json`);
  writeJsonAtomic(reportFile, report);
  if (!o.dryRun) {
    checksums[`reports/${reportFile.split("/").pop()}`] = await sha256File(reportFile);
    updateStep(run, init, "transform-load", {
      status: exitCode === EXIT.OK ? "done" : "failed",
      finishedAt,
      ms: report.totalMs,
      exitCode,
      counts,
      checksums,
    });
  }
  log({ level: failed ? "warn" : "info", event: "done", count: rejectsAll.length, ms: report.totalMs });
  return { exitCode, report, reportFile };
}
