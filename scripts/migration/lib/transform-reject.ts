/**
 * Reject (logika MURNI): bentuk record tanpa PII, alasan dari error DB, dan daftar `--allow-reject`.
 *
 * Record reject hanya boleh memuat ID baris sumber, alasan, dan `detail` kecil berisi NAMA
 * constraint/kolom/tahap. Nilai kolom tidak pernah ikut. `sanitizeDetail` menjadi pagar terakhir:
 * nilai string selain token aman (huruf/angka/_.:+-) dibuang, sehingga email/nama/URL tidak bisa lolos.
 */
import type { RejectRecord } from "./types.ts";

export type RejectDetail = Record<string, string | number | boolean | null>;

const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;
const SAFE_TOKEN_RE = /^[A-Za-z0-9_.:+\-]{0,100}$/;

export function sanitizeDetail(detail: Record<string, unknown> | undefined): RejectDetail {
  const out: RejectDetail = {};
  if (!detail) return out;
  for (const [k, v] of Object.entries(detail)) {
    if (!KEY_RE.test(k)) continue;
    if (v === null || typeof v === "boolean") out[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "string" && SAFE_TOKEN_RE.test(v)) out[k] = v;
  }
  return out;
}

/** Bentuk record reject. `sourceTable` = nama tabel Postgres tujuan; `sourceId` = `$id` Appwrite. */
export function makeReject(sourceTable: string, sourceId: string, reason: string, detail?: Record<string, unknown>): RejectRecord {
  return {
    sourceTable,
    sourceId: String(sourceId).slice(0, 255),
    reason: reason.slice(0, 200),
    detail: sanitizeDetail(detail),
  };
}

/** Baris untuk `public.migration_rejects` (migration 0032). */
export function toRejectDbRow(runId: string, r: RejectRecord): Record<string, unknown> {
  return { run_id: runId, source_table: r.sourceTable, source_id: r.sourceId, reason: r.reason, detail: r.detail ?? {} };
}

export interface DbErrorLike {
  code?: string | null;
  /** Nama constraint (pg: `constraint`; PostgREST: diambil dari pesan). */
  constraint?: string | null;
  column?: string | null;
  message?: string | null;
}

const SQLSTATE_LABELS: Record<string, string> = {
  "23503": "fk_violation",
  "23505": "unique_violation",
  "23514": "check_violation",
  "23502": "not_null_violation",
  "22P02": "invalid_text_representation",
  "22007": "invalid_datetime",
  "22008": "invalid_datetime",
  "22003": "numeric_out_of_range",
  "22001": "value_too_long",
  "22021": "invalid_encoding",
};

/**
 * Kode SQLSTATE + nama constraint (atau kolom untuk NOT NULL) → alasan. TIDAK memakai pesan/detail error
 * selain mengambil nama constraint, karena pesan Postgres bisa memuat nilai baris (mis. "Key (email)=(...)").
 */
export function reasonFromDbError(err: DbErrorLike): string {
  const code = err.code ?? "?";
  const label = SQLSTATE_LABELS[code] ?? `pg_${code}`;
  let name = err.constraint ?? undefined;
  if (!name && code === "23502") name = err.column ?? /column "([^"]+)"/.exec(err.message ?? "")?.[1];
  if (!name) name = /constraint "([^"]+)"/.exec(err.message ?? "")?.[1];
  if (name && /^[A-Za-z0-9_]{1,100}$/.test(name)) return `${label}:${name}`;
  return label;
}

// ---------------------------------------------------------------------------
// --allow-reject <tabel:alasan,...>
// ---------------------------------------------------------------------------
export interface AllowRule {
  table: string;
  /** Alasan persis, atau awalan sebelum ":" (mis. `unique_violation` mengizinkan semua `unique_violation:*`), atau `*`. */
  reason: string;
}

/** Format: `tabel:alasan[,tabel:alasan...]`. `tabel:*` = semua alasan untuk tabel itu. */
export function parseAllowReject(spec: string | undefined): AllowRule[] {
  if (!spec) return [];
  const rules: AllowRule[] = [];
  for (const raw of spec.split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const i = item.indexOf(":");
    if (i <= 0 || i === item.length - 1) throw new Error(`--allow-reject: format harus tabel:alasan (dapat "${item.slice(0, 60)}")`);
    rules.push({ table: item.slice(0, i), reason: item.slice(i + 1) });
  }
  return rules;
}

export function isRejectAllowed(rules: AllowRule[], r: Pick<RejectRecord, "sourceTable" | "reason">): boolean {
  return rules.some((rule) => {
    if (rule.table !== r.sourceTable) return false;
    if (rule.reason === "*" || rule.reason === r.reason) return true;
    return r.reason.startsWith(`${rule.reason}:`);
  });
}

/** Hitung reject di luar daftar izin: kunci `tabel:alasan` → jumlah. */
export function unallowedRejects(rules: AllowRule[], rejects: Iterable<RejectRecord>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rejects) {
    if (isRejectAllowed(rules, r)) continue;
    const key = `${r.sourceTable}:${r.reason}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}
