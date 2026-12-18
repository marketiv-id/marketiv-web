/**
 * Inti import-users: akun Auth Appwrite (export/auth/users.jsonl) -> akun Auth Supabase + public.legacy_user_map.
 * Dipanggil import-users.ts; uji memakai port + store tiruan (tanpa jaringan/DB).
 *
 * Idempoten: akun yang sudah ada di legacy_user_map dilewati (tidak ada createUser, hash tidak berubah).
 * Bila createUser membalas "already registered", akun dicocokkan lewat app_metadata.legacy_user_id
 * (port.findByLegacyId; peta dibaca sekali oleh port), selain itu direject `email_dipakai_akun_lain`.
 *
 * Log/state/rejects HANYA berisi ID lama, jumlah, dan kode alasan; tidak pernah email/nama/hash.
 */
import crypto from "node:crypto";
import fs from "node:fs";

import type { AuthAdminPort } from "./auth-port.ts";
import { EXIT, PrereqError, type ExitCode } from "./exit.ts";
import {
  buildRowIdMap,
  emptyCounts,
  planAccount,
  safeCode,
  type AccountPlan,
  type ImportCounts,
} from "./import-users-logic.ts";
import { MapStoreError, type LegacyMapStore } from "./import-users-store.ts";
import { appendJsonl, readJsonl } from "./jsonl.ts";
import { createLogger } from "./logger.ts";
import { readJson, sha256File, updateStep } from "./manifest.ts";
import type { RunDir } from "./run-dir.ts";
import type { RejectRecord, Row, RunKind, StepState } from "./types.ts";

export const REJECT_SOURCE_TABLE = "auth_users";
const AUTH_REL = "export/auth/users.jsonl";
const STATE_EVERY = 25;

export interface ImportUsersDeps {
  port: AuthAdminPort;
  store: LegacyMapStore;
  /** Jumlah akun di auth.users (wajib bila `requireEmpty`). */
  countAuthUsers?: () => Promise<number>;
}

export interface ImportUsersOptions {
  run: RunDir;
  kind: RunKind;
  target: string;
  noPasswords: boolean;
  dryRun: boolean;
  resume: boolean;
  /** ID Auth lama yang diproses (filter). */
  only?: string[];
  limit?: number;
  /**
   * Tolak (PrereqError, exit 5) bila target tidak kosong: auth.users DAN legacy_user_map harus 0. Dilewati oleh
   * --dry-run dan --resume. Pada target "prod", --resume hanya melewati pengecekan bila ada state resume yang cocok
   * (run-dir baru dengan --resume tetap dicek). Pemanggil CLI hanya mengaktifkannya untuk prod; target lain mengabaikan flag.
   */
  requireEmpty?: boolean;
  /** Log ke stderr (matikan di uji). */
  echo?: boolean;
}

export interface ImportUsersSummary extends ImportCounts {
  exitCode: ExitCode;
  dryRun: boolean;
  /** Hanya dry-run: akun yang akan dibuat (created tetap 0). */
  would_create: number;
  /** Jumlah baris legacy_user_map setelah run (null pada dry-run). */
  map_total: number | null;
  /** legacy_user_map memuat semua akun terimpor (null pada dry-run). */
  verified: boolean | null;
  ms: number;
}

export async function runImportUsers(deps: ImportUsersDeps, opts: ImportUsersOptions): Promise<ImportUsersSummary> {
  const { run } = opts;
  const t0 = Date.now();
  const init = { kind: opts.kind, target: opts.target };
  const log = createLogger(run, "import-users", opts.echo ?? true);

  const authFile = run.p(...AUTH_REL.split("/"));
  if (!fs.existsSync(authFile)) {
    throw new PrereqError("export/auth/users.jsonl tidak ada di run-dir: jalankan export-appwrite (tanpa --no-auth) dulu");
  }

  // 1. Baca input + seleksi (--only, --limit).
  let rows: Row[] = await readJsonl(authFile);
  if (opts.only && opts.only.length > 0) {
    const want = new Set(opts.only);
    rows = rows.filter((r) => typeof r.$id === "string" && want.has(r.$id));
  }
  if (opts.limit !== undefined) rows = rows.slice(0, opts.limit);

  const usersTable = run.p("export", "tables", "users.jsonl");
  const rowIdMap = fs.existsSync(usersTable) ? buildRowIdMap(await readJsonl(usersTable)) : new Map<string, string>();
  if (!fs.existsSync(usersTable)) log({ level: "warn", event: "tabel-users-tidak-ada", reason: "legacy_users_row_id dikosongkan" });

  // 2. State resume: cursor valid hanya bila berkas input + seleksi identik.
  const statePath = run.p("state", "import-users.json");
  const selectionKey = crypto
    .createHash("sha256")
    .update(`${await sha256File(authFile)}|${(opts.only ?? []).join(",")}|${opts.limit ?? ""}`)
    .digest("hex");
  const prev = opts.resume && !opts.dryRun ? readJson<StepState>(statePath) : null;
  const resumable = prev?.checksums?.selection === selectionKey && prev.counts !== undefined;
  const counts: ImportCounts = emptyCounts();
  let cursor = 0;
  if (resumable && prev?.counts) {
    for (const k of Object.keys(counts) as Array<keyof ImportCounts>) counts[k] = prev.counts[k] ?? 0;
    cursor = prev.counts.cursor ?? 0;
  }
  const rejectsFile = run.p("rejects", "import-users.jsonl");
  if (!opts.dryRun && !resumable) fs.rmSync(rejectsFile, { force: true });

  if (opts.requireEmpty && !opts.dryRun && (!opts.resume || (opts.target === "prod" && !resumable))) {
    if (!deps.countAuthUsers) throw new PrereqError("--require-empty butuh pengecekan auth.users (countAuthUsers tidak tersedia)");
    const authUsers = await deps.countAuthUsers();
    const mapRows = await deps.store.countAll();
    if (authUsers > 0 || mapRows > 0) {
      throw new PrereqError(`--require-empty: target tidak kosong (auth.users=${authUsers}, legacy_user_map=${mapRows})`);
    }
  }

  const startedAt = new Date().toISOString();
  const saveState = (patch: Partial<StepState>): void => {
    if (opts.dryRun) return;
    updateStep(run, init, "import-users", {
      counts: { ...counts, cursor },
      checksums: { selection: selectionKey },
      ...patch,
    });
  };
  saveState({ status: "running", startedAt, finishedAt: undefined, exitCode: undefined, ms: undefined });
  log({ event: opts.dryRun ? "dry-run-start" : "start", count: rows.length });

  const mapped = await deps.store.loadMappedIds();
  const seenEmails = new Map<string, string>(); // hanya dry-run: tiru bentrok email dalam satu export
  let wouldCreate = 0;

  const reject = async (sourceId: string, reason: string, detail?: RejectRecord["detail"]): Promise<void> => {
    counts.rejected++;
    const rec: RejectRecord = { sourceTable: REJECT_SOURCE_TABLE, sourceId: sourceId.slice(0, 100), reason, ...(detail && { detail }) };
    log({ level: "error", event: opts.dryRun ? "dry-run-reject" : "reject", table: REJECT_SOURCE_TABLE, id: rec.sourceId, reason });
    if (opts.dryRun) return;
    appendJsonl(rejectsFile, rec);
    try {
      await deps.store.recordReject(run.runId, rec);
    } catch (err) {
      // Berkas rejects tetap ada; kegagalan tulis ke DB dicatat saja.
      log({ level: "error", event: "reject-db-gagal", id: rec.sourceId, reason: err instanceof MapStoreError ? err.code : "unknown" });
    }
  };

  const countAccountTraits = (plan: AccountPlan): void => {
    if (plan.passwordHash === undefined) counts.no_password++;
    if (plan.isAdmin) counts.admin_marked++;
  };

  const mapAccount = async (plan: AccountPlan, userId: string): Promise<boolean> => {
    try {
      await deps.store.upsert({ legacyUserId: plan.legacyId, userId, legacyUsersRowId: rowIdMap.get(plan.legacyId) ?? null });
      mapped.add(plan.legacyId);
      return true;
    } catch (err) {
      await reject(plan.legacyId, `legacy_user_map:${err instanceof MapStoreError ? err.code : "unknown"}`);
      return false;
    }
  };

  try {
    for (let i = cursor; i < rows.length; i++) {
      const row = rows[i];
      const planned = planAccount(row, { noPasswords: opts.noPasswords });
      if (!planned.ok) {
        await reject(planned.reason === "auth_tanpa_id" ? `baris-${i + 1}` : String(row.$id), planned.reason);
      } else {
        const plan = planned.plan;
        if (mapped.has(plan.legacyId)) {
          counts.skipped_existing++;
        } else if (opts.dryRun) {
          const owner = seenEmails.get(plan.email);
          if (owner !== undefined && owner !== plan.legacyId) {
            await reject(plan.legacyId, "email_dipakai_akun_lain");
          } else {
            seenEmails.set(plan.email, plan.legacyId);
            wouldCreate++;
            countAccountTraits(plan);
          }
        } else {
          const res = await deps.port.createUser({
            email: plan.email,
            emailConfirm: plan.emailConfirm,
            ...(plan.passwordHash !== undefined && { passwordHash: plan.passwordHash }),
            appMetadata: plan.appMetadata,
          });
          if ("id" in res) {
            if (await mapAccount(plan, res.id)) {
              counts.created++;
              countAccountTraits(plan);
            }
          } else if (res.error === "already_registered") {
            const existing = await deps.port.findByLegacyId(plan.legacyId);
            if (existing) {
              if (await mapAccount(plan, existing.id)) {
                counts.adopted++;
                countAccountTraits(plan);
              }
            } else {
              await reject(plan.legacyId, "email_dipakai_akun_lain");
            }
          } else {
            await reject(plan.legacyId, `auth_error:${safeCode(res.code)}`);
          }
        }
      }
      // read/cursor naik hanya setelah baris selesai, supaya resume setelah putus tidak menghitung dobel.
      counts.read++;
      cursor = i + 1;
      if (cursor % STATE_EVERY === 0) {
        saveState({});
        log({ event: "progress", count: cursor });
      }
    }
  } catch (err) {
    saveState({ status: "failed", finishedAt: new Date().toISOString(), ms: Date.now() - t0, exitCode: EXIT.NETWORK });
    log({ level: "error", event: "gagal", reason: (err as Error).name });
    throw err;
  }

  // 3. Verifikasi akhir: setiap akun terimpor (valid, tidak direject) harus ada di legacy_user_map.
  let mapTotal: number | null = null;
  let verified: boolean | null = null;
  if (!opts.dryRun) {
    const rejectedIds = new Set((await readJsonl<RejectRecord>(rejectsFile)).map((r) => r.sourceId));
    const expected: string[] = [];
    for (const r of rows) {
      const p = planAccount(r, { noPasswords: opts.noPasswords });
      if (p.ok && !rejectedIds.has(p.plan.legacyId)) expected.push(p.plan.legacyId);
    }
    const present = await deps.store.countPresent(expected);
    mapTotal = await deps.store.countAll();
    verified = present === expected.length;
    if (!verified) log({ level: "error", event: "verifikasi-gagal", count: expected.length - present, reason: "akun terimpor belum ada di legacy_user_map" });
  }

  const exitCode: ExitCode = counts.rejected > 0 || verified === false ? EXIT.REJECTS : EXIT.OK;
  const ms = Date.now() - t0;
  saveState({ status: exitCode === EXIT.OK ? "done" : "failed", finishedAt: new Date().toISOString(), ms, exitCode });
  log({ event: opts.dryRun ? "dry-run-done" : "done", count: counts.read, ms });

  return { ...counts, exitCode, dryRun: opts.dryRun, would_create: wouldCreate, map_total: mapTotal, verified, ms };
}
