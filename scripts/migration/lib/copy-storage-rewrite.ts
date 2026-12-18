/**
 * Fase rewrite copy-storage: tulis ulang kolom URL lama di DB + petakan user_files / deliverables.file_id.
 *
 * Dua langkah: (1) RENCANA tanpa menulis apa pun (di sini PrereqError APP_ORIGIN/SUPABASE_URL dilempar bila
 * dibutuhkan), (2) terapkan UPDATE idempoten (`WHERE pk AND kolom = nilai-lama AND kolom ~ pola-lama`).
 * Run kedua tidak menemukan pola lama lagi sehingga tidak mengubah apa pun.
 *
 * Makna kolom di Supabase (0003/0021): `user_files.storage_file_id` = PATH objek (`<uid>/<legacyId>.<ext>`),
 * `deliverables.file_id` = `user_files.id`. Reject tidak mengubah baris; dicatat ke migration_rejects
 * dengan source_table `copy-storage/<tabel>.<kolom>` (terpisah dari tabel sumber supaya reconcile tidak salah hitung).
 */
import { PrereqError } from "./exit.ts";
import {
  pathMapKey,
  type Logger,
  type PathMapEntry,
} from "./copy-storage-common.ts";
import { URL_COLUMNS, type DbPort, type UrlColumnSpec } from "./copy-storage-ports.ts";
import {
  isNewStyleStorageId,
  isPrivateBucket,
  isPublicBucket,
  legacyKeyOfStorageId,
  newOldUrlRegExp,
  rewriteOldUrls,
  type Detail,
  type Resolution,
  type UserFileRow,
} from "./storage-rewrite.ts";
import { parseOldUrl, privateFileUrl, publicObjectUrl } from "./storage-url.ts";
import type { RejectRecord } from "./types.ts";

export const REASON_REWRITE = {
  TANPA_PATHMAP: "url_file_tidak_ada_di_pathmap",
  UPLOAD_DITOLAK: "url_file_ditolak_upload",
  PRIVAT_TANPA_USER_FILES: "file_privat_tanpa_user_files",
  USER_FILES_TANPA_FILE: "user_files_tanpa_file_terupload",
  DELIVERABLE_TANPA_USER_FILES: "deliverable_file_id_tanpa_user_files",
} as const;

const MAX_URL_LENGTH = 2048;

export interface RewriteOptions {
  db: DbPort;
  log: Logger;
  dryRun: boolean;
  /** Path-map (kunci `<bucket>/<legacyFileId>`). */
  pathMap: ReadonlyMap<string, PathMapEntry>;
  /** Basis URL publik Supabase. Wajib hanya bila ada URL publik yang ditulis. */
  supabaseUrl?: string;
  /** Origin aplikasi untuk referensi privat. Wajib hanya bila ada URL privat yang ditulis (exit 5). */
  appOrigin?: string;
  /** Project Appwrite sumber (dari manifest export); URL ber-`?project=` lain ditolak. */
  expectedProject?: string | null;
}

export interface RewriteSummary {
  cellsScanned: number;
  urlsRewritten: number;
  urlsRaced: number;
  userFilesRemapped: number;
  userFilesAlready: number;
  userFilesDeletedSkipped: number;
  deliverableFileIdsRemapped: number;
  deliverableFileIdsOk: number;
  rejects: RejectRecord[];
  rejectsByReason: Record<string, number>;
  /** Kolom di daftar yang tak ada di skema (diabaikan). */
  missingColumns: string[];
  /** Sisa pola lama per `<tabel>.<kolom>` dan total. */
  residual: Record<string, number>;
  residualTotal: number;
  /** Sisa yang BUKAN akibat reject URL (harus 0). */
  residualUnexplained: number;
  unlistedColumns: Array<{ table: string; column: string; count: number }> | null;
}

interface UrlPlan {
  spec: UrlColumnSpec;
  pk: string;
  oldValue: string;
  newValue: string;
}

const colName = (s: UrlColumnSpec): string => `${s.table}.${s.column}`;

/**
 * Prasyarat env SEBELUM upload (gagal cepat, exit 5): APP_ORIGIN bila ada URL ke bucket privat / file terdaftar di
 * user_files, SUPABASE_URL bila ada URL ke bucket publik. Perkiraan konservatif; pemeriksaan tepat tetap ada saat rencana.
 */
export async function preflightRewriteEnv(db: DbPort, env: { supabaseUrl?: string; appOrigin?: string }): Promise<void> {
  if (env.supabaseUrl && env.appOrigin) return;
  const registered = new Set((await db.loadUserFiles()).map((r) => legacyKeyOfStorageId(r.storage_file_id)));
  let needsPublic = false;
  let needsPrivate = false;
  for (const spec of URL_COLUMNS) {
    if (!(await db.hasColumn(spec))) continue;
    for (const cell of await db.scanOldUrls(spec)) {
      for (const m of cell.value.matchAll(newOldUrlRegExp())) {
        const ref = parseOldUrl(m[0]);
        if (!ref) continue;
        if (registered.has(ref.fileId) || isPrivateBucket(ref.bucketId)) needsPrivate = true;
        else needsPublic = true;
      }
    }
  }
  if (needsPrivate && !env.appOrigin) throw new PrereqError("Env APP_ORIGIN belum diset (dibutuhkan untuk menulis referensi file privat)");
  if (needsPublic && !env.supabaseUrl) throw new PrereqError("Env URL Supabase target belum diset (SUPABASE_URL; prod: SUPABASE_PROD_URL), dibutuhkan untuk menulis URL publik");
}

export async function runRewritePhase(opts: RewriteOptions): Promise<RewriteSummary> {
  const { db, log } = opts;
  const t0 = Date.now();
  const rejects: RejectRecord[] = [];
  const reject = (sourceTable: string, sourceId: string, reason: string, detail?: Detail): void => {
    rejects.push({ sourceTable, sourceId, reason, ...(detail && { detail }) });
  };

  const userFiles = await db.loadUserFiles();
  const ufByLegacyKey = new Map<string, UserFileRow>();
  for (const r of userFiles) {
    const k = legacyKeyOfStorageId(r.storage_file_id);
    if (!ufByLegacyKey.has(k)) ufByLegacyKey.set(k, r);
  }
  const pathByFileId = new Map<string, PathMapEntry[]>();
  for (const e of opts.pathMap.values()) pathByFileId.set(e.legacyFileId, [...(pathByFileId.get(e.legacyFileId) ?? []), e]);

  // --- 1. Rencana URL --------------------------------------------------------------------------
  const resolve = (ref: { bucketId: string; fileId: string }): Resolution => {
    const entry = opts.pathMap.get(pathMapKey(ref.bucketId, ref.fileId));
    if (!entry) return { ok: false, reason: REASON_REWRITE.TANPA_PATHMAP };
    if (entry.status === "rejected" || !entry.newBucket || !entry.newPath) {
      return { ok: false, reason: REASON_REWRITE.UPLOAD_DITOLAK, detail: { uploadReason: entry.reason ?? null } };
    }
    if (isPublicBucket(entry.newBucket)) {
      if (!opts.supabaseUrl) throw new PrereqError("Env URL Supabase target belum diset (SUPABASE_URL; prod: SUPABASE_PROD_URL), dibutuhkan untuk menulis URL publik");
      return { ok: true, url: publicObjectUrl(opts.supabaseUrl, entry.newBucket, entry.newPath) };
    }
    // Privat: butuh baris user_files (storage_file_id lama atau path baru) di bucket lama/baru.
    const uf = ufByLegacyKey.get(legacyKeyOfStorageId(ref.fileId));
    if (!uf || (uf.bucket_id !== ref.bucketId && uf.bucket_id !== entry.newBucket)) {
      return { ok: false, reason: REASON_REWRITE.PRIVAT_TANPA_USER_FILES };
    }
    if (!opts.appOrigin) throw new PrereqError("Env APP_ORIGIN belum diset (dibutuhkan untuk menulis referensi file privat)");
    return { ok: true, url: privateFileUrl(opts.appOrigin, uf.id) };
  };

  const plans: UrlPlan[] = [];
  const missingColumns: string[] = [];
  const presentSpecs: UrlColumnSpec[] = [];
  let cellsScanned = 0;
  for (const spec of URL_COLUMNS) {
    if (!(await db.hasColumn(spec))) {
      missingColumns.push(colName(spec));
      log({ level: "warn", event: "column-missing", table: spec.table, reason: spec.column });
      continue;
    }
    presentSpecs.push(spec);
    for (const cell of await db.scanOldUrls(spec)) {
      cellsScanned++;
      const r = rewriteOldUrls(cell.value, resolve, { expectedProject: opts.expectedProject, maxLength: MAX_URL_LENGTH });
      if (r.failures.length > 0) {
        for (const f of r.failures) reject(`copy-storage/${colName(spec)}`, cell.pk, f.reason, f.detail);
      } else if (r.changed) {
        plans.push({ spec, pk: cell.pk, oldValue: cell.value, newValue: r.value });
      }
    }
  }

  // --- 2. Rencana user_files (storage_file_id lama -> path baru) --------------------------------
  const userFilePlans: Array<{ id: string; oldId: string; newPath: string; newBucket: string }> = [];
  let userFilesAlready = 0;
  let userFilesDeletedSkipped = 0;
  for (const r of userFiles) {
    if (isNewStyleStorageId(r.storage_file_id)) {
      userFilesAlready++;
      continue;
    }
    if (r.status === "deleted") {
      userFilesDeletedSkipped++;
      continue;
    }
    const cands = pathByFileId.get(r.storage_file_id) ?? [];
    const entry = cands.find((e) => e.bucket === r.bucket_id || e.newBucket === r.bucket_id) ?? (cands.length === 1 ? cands[0] : undefined);
    const table = "copy-storage/user_files.storage_file_id";
    if (!entry) {
      reject(table, r.id, REASON_REWRITE.USER_FILES_TANPA_FILE, { pathmap: "absent" });
    } else if (entry.status === "rejected" || !entry.newPath || !entry.newBucket) {
      reject(table, r.id, REASON_REWRITE.USER_FILES_TANPA_FILE, { pathmap: "rejected", uploadReason: entry.reason ?? null });
    } else {
      userFilePlans.push({ id: r.id, oldId: r.storage_file_id, newPath: entry.newPath, newBucket: entry.newBucket });
    }
  }

  // --- 3. Rencana deliverables.file_id (-> user_files.id) ----------------------------------------
  const ufIds = new Set(userFiles.map((r) => r.id));
  const deliverablePlans: Array<{ id: string; oldFileId: string; newFileId: string }> = [];
  let deliverableFileIdsOk = 0;
  for (const d of await db.loadDeliverableFileIds()) {
    if (ufIds.has(d.file_id)) {
      deliverableFileIdsOk++;
      continue;
    }
    const uf = ufByLegacyKey.get(d.file_id);
    if (uf) deliverablePlans.push({ id: d.id, oldFileId: d.file_id, newFileId: uf.id });
    else reject("copy-storage/deliverables.file_id", d.id, REASON_REWRITE.DELIVERABLE_TANPA_USER_FILES);
  }

  // --- 4. Terapkan -----------------------------------------------------------------------------
  let urlsRewritten = 0;
  let urlsRaced = 0;
  let userFilesRemapped = 0;
  let deliverableFileIdsRemapped = 0;
  if (!opts.dryRun) {
    for (const p of userFilePlans) if (await db.remapUserFile(p.id, p.oldId, p.newPath, p.newBucket)) userFilesRemapped++;
    for (const p of deliverablePlans) if (await db.updateDeliverableFileId(p.id, p.oldFileId, p.newFileId)) deliverableFileIdsRemapped++;
    for (const p of plans) {
      if (await db.updateUrl(p.spec, p.pk, p.oldValue, p.newValue)) urlsRewritten++;
      else urlsRaced++;
    }
  } else {
    userFilesRemapped = userFilePlans.length;
    deliverableFileIdsRemapped = deliverablePlans.length;
    urlsRewritten = plans.length;
  }

  // --- 5. Sisa pola lama (harus 0) ---------------------------------------------------------------
  const residual: Record<string, number> = {};
  let residualTotal = 0;
  for (const spec of presentSpecs) {
    const n = await db.countOldUrls(spec);
    residual[colName(spec)] = n;
    residualTotal += n;
  }
  // Sisa yang dijelaskan reject URL (sel yang sengaja dibiarkan). Sisanya = bug/ketidakkonsistenan.
  const rejectedCells = new Set(
    rejects.filter((r) => r.sourceTable.startsWith("copy-storage/") && !r.sourceTable.includes("user_files") && !r.sourceTable.endsWith("deliverables.file_id")).map((r) => `${r.sourceTable}|${r.sourceId}`),
  );
  const residualUnexplained = opts.dryRun ? 0 : Math.max(0, residualTotal - rejectedCells.size);

  const rejectsByReason: Record<string, number> = {};
  for (const r of rejects) rejectsByReason[r.reason] = (rejectsByReason[r.reason] ?? 0) + 1;
  const unlistedColumns = await db.scanUnlistedColumns();

  log({ event: "rewrite-done", count: cellsScanned, ms: Date.now() - t0 });
  log({
    event: "rewrite-counts",
    reason: `urls=${urlsRewritten} raced=${urlsRaced} userFiles=${userFilesRemapped} deliverables=${deliverableFileIdsRemapped} rejects=${rejects.length} residual=${residualTotal}`,
  });
  return {
    cellsScanned,
    urlsRewritten,
    urlsRaced,
    userFilesRemapped,
    userFilesAlready,
    userFilesDeletedSkipped,
    deliverableFileIdsRemapped,
    deliverableFileIdsOk,
    rejects,
    rejectsByReason,
    missingColumns,
    residual,
    residualTotal,
    residualUnexplained,
    unlistedColumns,
  };
}
