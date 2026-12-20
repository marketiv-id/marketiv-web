/**
 * Akses tulis/baca ke target (Supabase local/staging) untuk transform-load & reset-target.
 *
 * Dua implementasi dengan kontrak sama (`TargetDb`):
 *   - PgTarget   : koneksi Postgres langsung (SUPABASE_STAGING_DB_URL). JALUR UTAMA yang diuji di harness
 *                  lokal. Satu transaksi per tahap; SAVEPOINT per batch/baris supaya baris buruk bisa dicatat
 *                  tanpa membatalkan tahap; trigger set_updated_at bisa dimatikan sementara (--refresh, pass
 *                  kedua) sehingga updated_at sumber terjaga.
 *   - RestTarget : supabase-js + service role (PostgREST). Fungsional penuh TANPA koneksi pg, tapi tanpa
 *                  transaksi per tahap (idempoten lewat ON CONFLICT DO NOTHING / ignoreDuplicates) dan
 *                  UPDATE (--refresh, tautan offer_id, shared_with_order_id) menimpa updated_at=now()
 *                  lewat trigger set_updated_at. Keterbatasan ini dicatat di laporan run.
 *
 * Hanya error data (SQLSTATE kelas 22 dan 23) yang dianggap "baris buruk" (reject). Error lain
 * (koneksi, sintaks, deadlock) dilempar ulang dan menghentikan run (exit 4, aman diulang).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { TABLES, tableByPg, type ColumnKind } from "../mapping.ts";
import { PrereqError } from "./exit.ts";
import type { LedgerRowLite } from "./transform-ledger.ts";
import type { FileUsage } from "./transform-rules.ts";
import type { PgRow } from "./transform-convert.ts";
import { reasonFromDbError, toRejectDbRow, type DbErrorLike } from "./transform-reject.ts";
import type { RejectRecord } from "./types.ts";

export interface InsertSpec {
  table: string;
  rows: PgRow[];
  /** Kolom konflik: id (default) atau user_id (wallets, user_storage_usage). */
  conflict: "id" | "user_id";
  /** Izinkan DO UPDATE (--refresh). Default DO NOTHING. */
  refresh: boolean;
  batchSize: number;
}

export interface RowReject {
  id: string;
  reason: string;
}

export interface InsertOutcome {
  inserted: number;
  /** Sudah ada (DO NOTHING; tidak disentuh). */
  existing: number;
  /** Ditimpa (--refresh). */
  refreshed: number;
  rejected: RowReject[];
}

export interface UpdateOutcome {
  changed: number;
  unchanged: number;
  rejected: RowReject[];
}

export interface TargetDb {
  readonly kind: "pg" | "rest";
  /** Keterbatasan yang terjadi saat berjalan (mis. trigger updated_at tidak bisa dimatikan); masuk ke laporan. */
  readonly warnings?: string[];
  readUserMap(): Promise<Map<string, string>>;
  /** Jumlah baris per tabel (untuk --require-empty). */
  countRows(tables: string[]): Promise<Record<string, number>>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  insert(spec: InsertSpec): Promise<InsertOutcome>;
  writeRejects(runId: string, recs: RejectRecord[]): Promise<void>;
  /** legacy_user_map.legacy_users_row_id (A6). pairs = [legacyUserId, rowId]. */
  setLegacyRowIds(pairs: [string, string][]): Promise<UpdateOutcome>;
  /** conversations.offer_id (pass kedua). pairs = [conversationId, offerId]. */
  linkConversationOffers(pairs: [string, string][]): Promise<UpdateOutcome>;
  /** user_files.shared_with_order_id. pairs = [userFileId, orderId]. */
  shareUserFiles(pairs: [string, string][]): Promise<UpdateOutcome>;
  /** Nilai kolom `cols` baris-baris `ids` di target (untuk melindungi kolom hasil copy-storage saat --refresh). */
  readCurrent(table: string, ids: string[], cols: string[]): Promise<Map<string, Record<string, unknown>>>;
  /** Subset `ids` yang ada di tabel (kolom id). */
  existingIds(table: string, ids: string[]): Promise<Set<string>>;
  readLedger(): Promise<LedgerRowLite[]>;
  /** uuid user yang ada di public.users DAN legacy_user_map. */
  readMigratedUserIds(): Promise<string[]>;
  readActiveFileUsage(): Promise<Map<string, FileUsage>>;
  /** Jumlah baris view finance_reconciliation dengan diff <> 0. */
  reconciliationDiffCount(): Promise<number>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Pembantu bersama
// ---------------------------------------------------------------------------
/** Hanya error data (kelas 22/23) = baris buruk. Lainnya dilempar ulang. */
export function isRowLevelError(err: unknown): err is DbErrorLike {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(22|23)[0-9A-Z]{3}$/.test(code);
}

const CAST: Partial<Record<ColumnKind, string>> = {
  ts: "timestamptz",
  ts_lenient: "timestamptz",
  bool: "boolean",
  int: "integer",
  money: "bigint",
  number: "numeric",
  user: "uuid",
  text_array: "text[]",
  json_object: "jsonb",
  json_array: "jsonb",
};

/** Tipe kolom (kind) per tabel+kolom dari mapping.ts; kolom di luar mapping dikenali menurut nama. */
export function columnKind(table: string, col: string): ColumnKind | "plain" {
  const t = tableByPg(table);
  if (t) {
    for (const c of Object.values(t.columns)) if (c.pg === col) return c.kind;
  }
  if (col === "created_at" || col === "updated_at") return "ts";
  if (col === "user_id") return "user";
  return "plain";
}

const q = (ident: string): string => `"${ident.replaceAll('"', '""')}"`;

function unionColumns(rows: PgRow[]): string[] {
  const set = new Set<string>();
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (v !== undefined) set.add(k);
  set.delete("id");
  return ["id", ...[...set].sort()];
}

function serialize(kind: ColumnKind | "plain", v: unknown): unknown {
  if (kind === "json_object" || kind === "json_array") return JSON.stringify(v);
  return v;
}

/** SQL INSERT multi-baris; nilai yang tidak ada pada satu baris memakai DEFAULT kolom. */
export function buildInsertSql(
  table: string,
  rows: PgRow[],
  conflict: "id" | "user_id",
  refresh: boolean,
): { text: string; values: unknown[] } {
  const cols = unionColumns(rows);
  const values: unknown[] = [];
  const tuples = rows.map((r) => {
    const cells = cols.map((c) => {
      const v = r[c];
      if (v === undefined) return "DEFAULT";
      const kind = columnKind(table, c);
      values.push(serialize(kind, v));
      const cast = kind === "plain" ? undefined : CAST[kind];
      return cast ? `$${values.length}::${cast}` : `$${values.length}`;
    });
    return `(${cells.join(", ")})`;
  });
  let onConflict: string;
  if (refresh) {
    const sets = cols.filter((c) => c !== "id" && c !== conflict).map((c) => `${q(c)} = EXCLUDED.${q(c)}`);
    onConflict = sets.length > 0 ? `ON CONFLICT (${q(conflict)}) DO UPDATE SET ${sets.join(", ")}` : `ON CONFLICT (${q(conflict)}) DO NOTHING`;
  } else {
    onConflict = conflict === "id" ? "ON CONFLICT (id) DO NOTHING" : "ON CONFLICT DO NOTHING";
  }
  const ret = refresh ? "RETURNING id, (xmax = 0) AS inserted_new" : "RETURNING id";
  return {
    text: `INSERT INTO public.${q(table)} (${cols.map(q).join(", ")}) VALUES ${tuples.join(", ")} ${onConflict} ${ret}`,
    values,
  };
}

/** Batas parameter Postgres 65535: kecilkan batch bila kolom banyak. */
function effectiveBatch(batchSize: number, colCount: number): number {
  return Math.max(1, Math.min(batchSize, Math.floor(60_000 / Math.max(1, colCount))));
}

const PAGE = 1000;

// ---------------------------------------------------------------------------
// PgTarget
// ---------------------------------------------------------------------------
export class PgTarget implements TargetDb {
  readonly kind = "pg" as const;
  private client: pg.PoolClient | null = null;
  private sp = 0;
  private triggersOff = new Set<string>();
  private muteDenied = new Set<string>();
  readonly warnings: string[] = [];
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  private async query(text: string, values?: unknown[]): Promise<pg.QueryResult> {
    return this.client ? this.client.query(text, values) : this.pool.query(text, values);
  }

  async begin(): Promise<void> {
    if (this.client) throw new Error("transaksi sudah terbuka");
    this.client = await this.pool.connect();
    await this.client.query("BEGIN");
  }

  async commit(): Promise<void> {
    const c = this.client;
    if (!c) return;
    try {
      for (const t of this.triggersOff) await c.query(`ALTER TABLE public.${q(t)} ENABLE TRIGGER set_updated_at`);
      this.triggersOff.clear();
      await c.query("COMMIT");
    } finally {
      c.release();
      this.client = null;
    }
  }

  async rollback(): Promise<void> {
    const c = this.client;
    if (!c) return;
    try {
      await c.query("ROLLBACK");
    } finally {
      this.triggersOff.clear();
      c.release();
      this.client = null;
    }
  }

  /** Matikan trigger updated_at tabel ini sampai commit (transaksional: rollback mengembalikannya). */
  private async muteUpdatedAt(table: string): Promise<void> {
    if (!this.client || this.triggersOff.has(table) || this.muteDenied.has(table)) return;
    // Butuh hak pemilik tabel. Bila ditolak (42501), lanjut dengan updated_at = now() dan catat sebagai keterbatasan.
    await this.client.query("SAVEPOINT mute_trigger");
    try {
      await this.client.query(`ALTER TABLE public.${q(table)} DISABLE TRIGGER set_updated_at`);
      await this.client.query("RELEASE SAVEPOINT mute_trigger");
      this.triggersOff.add(table);
    } catch (err) {
      await this.client.query("ROLLBACK TO SAVEPOINT mute_trigger");
      await this.client.query("RELEASE SAVEPOINT mute_trigger");
      if ((err as { code?: string }).code !== "42501") throw err;
      this.muteDenied.add(table);
      this.warnings.push(`pg: tidak berhak mematikan trigger set_updated_at pada ${table}; updated_at baris yang diubah menjadi now()`);
    }
  }

  /** Jalankan `fn` dalam SAVEPOINT; error data → dikembalikan sebagai alasan, lainnya dilempar. */
  private async guarded<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
    if (!this.client) return { ok: true, value: await fn() };
    const name = `sp_${++this.sp}`;
    await this.client.query(`SAVEPOINT ${name}`);
    try {
      const value = await fn();
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      return { ok: true, value };
    } catch (err) {
      if (!isRowLevelError(err)) throw err;
      await this.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      const e = err as DbErrorLike & { constraint?: string; column?: string };
      return { ok: false, reason: reasonFromDbError({ code: e.code, constraint: e.constraint, column: e.column }) };
    }
  }

  async readUserMap(): Promise<Map<string, string>> {
    const res = await this.query("SELECT legacy_user_id, user_id::text AS user_id FROM public.legacy_user_map");
    return new Map(res.rows.map((r: { legacy_user_id: string; user_id: string }) => [r.legacy_user_id, r.user_id]));
  }

  async countRows(tables: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const t of tables) {
      const res = await this.query(`SELECT count(*)::int AS n FROM public.${q(t)}`);
      out[t] = (res.rows[0] as { n: number }).n;
    }
    return out;
  }

  async insert(spec: InsertSpec): Promise<InsertOutcome> {
    const out: InsertOutcome = { inserted: 0, existing: 0, refreshed: 0, rejected: [] };
    if (spec.rows.length === 0) return out;
    if (spec.refresh) await this.muteUpdatedAt(spec.table);
    const batch = effectiveBatch(spec.batchSize, unionColumns(spec.rows).length);

    const runRows = async (rows: PgRow[]): Promise<{ inserted: number; refreshed: number }> => {
      const { text, values } = buildInsertSql(spec.table, rows, spec.conflict, spec.refresh);
      const res = await this.query(text, values);
      if (spec.refresh) {
        const ins = res.rows.filter((r: { inserted_new: boolean }) => r.inserted_new).length;
        return { inserted: ins, refreshed: res.rowCount! - ins };
      }
      return { inserted: res.rowCount ?? 0, refreshed: 0 };
    };

    for (let i = 0; i < spec.rows.length; i += batch) {
      const rows = spec.rows.slice(i, i + batch);
      const r = await this.guarded(() => runRows(rows));
      if (r.ok) {
        out.inserted += r.value.inserted;
        out.refreshed += r.value.refreshed;
        out.existing += rows.length - r.value.inserted - r.value.refreshed;
        continue;
      }
      // Batch gagal: ulang per baris untuk menemukan (dan mencatat) baris yang buruk.
      for (const row of rows) {
        const one = await this.guarded(() => runRows([row]));
        if (one.ok) {
          out.inserted += one.value.inserted;
          out.refreshed += one.value.refreshed;
          out.existing += 1 - one.value.inserted - one.value.refreshed;
        } else {
          out.rejected.push({ id: String(row.id), reason: one.reason });
        }
      }
    }
    return out;
  }

  async writeRejects(runId: string, recs: RejectRecord[]): Promise<void> {
    if (recs.length === 0) return;
    const rows = recs.map((r) => toRejectDbRow(runId, r));
    await this.query(
      `INSERT INTO public.migration_rejects (run_id, source_table, source_id, reason, detail)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[])
       ON CONFLICT ON CONSTRAINT migration_rejects_run_source_reason_key DO NOTHING`,
      [
        rows.map((r) => r.run_id),
        rows.map((r) => r.source_table),
        rows.map((r) => r.source_id),
        rows.map((r) => r.reason),
        rows.map((r) => JSON.stringify(r.detail)),
      ],
    );
  }

  private async updatePairs(table: string, sql: string, pairs: [string, string][]): Promise<UpdateOutcome> {
    const out: UpdateOutcome = { changed: 0, unchanged: 0, rejected: [] };
    if (pairs.length === 0) return out;
    await this.muteUpdatedAt(table);
    for (const [a, b] of pairs) {
      const r = await this.guarded(() => this.query(sql, [a, b]));
      if (!r.ok) out.rejected.push({ id: a, reason: r.reason });
      else if ((r.value.rowCount ?? 0) > 0) out.changed++;
      else out.unchanged++;
    }
    return out;
  }

  async setLegacyRowIds(pairs: [string, string][]): Promise<UpdateOutcome> {
    // legacy_user_map tidak punya trigger updated_at.
    const out: UpdateOutcome = { changed: 0, unchanged: 0, rejected: [] };
    for (const [legacy, rowId] of pairs) {
      const r = await this.guarded(() =>
        this.query(
          "UPDATE public.legacy_user_map SET legacy_users_row_id = $2 WHERE legacy_user_id = $1 AND legacy_users_row_id IS DISTINCT FROM $2",
          [legacy, rowId],
        ),
      );
      if (!r.ok) out.rejected.push({ id: legacy, reason: r.reason });
      else if ((r.value.rowCount ?? 0) > 0) out.changed++;
      else out.unchanged++;
    }
    return out;
  }

  async linkConversationOffers(pairs: [string, string][]): Promise<UpdateOutcome> {
    if (this.client) await this.client.query("SET CONSTRAINTS public.conversations_offer_id_fkey IMMEDIATE");
    return this.updatePairs(
      "conversations",
      "UPDATE public.conversations SET offer_id = $2 WHERE id = $1 AND offer_id IS DISTINCT FROM $2",
      pairs,
    );
  }

  async shareUserFiles(pairs: [string, string][]): Promise<UpdateOutcome> {
    return this.updatePairs(
      "user_files",
      "UPDATE public.user_files SET shared_with_order_id = $2 WHERE id = $1 AND shared_with_order_id IS DISTINCT FROM $2",
      pairs,
    );
  }

  async readCurrent(table: string, ids: string[], cols: string[]): Promise<Map<string, Record<string, unknown>>> {
    if (ids.length === 0 || cols.length === 0) return new Map();
    const res = await this.query(`SELECT id, ${cols.map(q).join(", ")} FROM public.${q(table)} WHERE id = ANY($1::text[])`, [ids]);
    return new Map(res.rows.map((r: Record<string, unknown>) => [String(r.id), r]));
  }

  async existingIds(table: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const res = await this.query(`SELECT id FROM public.${q(table)} WHERE id = ANY($1::text[])`, [ids]);
    return new Set(res.rows.map((r: { id: string }) => r.id));
  }

  async readLedger(): Promise<LedgerRowLite[]> {
    const res = await this.query("SELECT user_id::text AS user_id, type, amount::text AS amount FROM public.transactions");
    return res.rows.map((r: { user_id: string; type: string; amount: string }) => ({ userId: r.user_id, type: r.type, amount: Number(r.amount) }));
  }

  async readMigratedUserIds(): Promise<string[]> {
    const res = await this.query(
      "SELECT u.id::text AS id FROM public.users u JOIN public.legacy_user_map m ON m.user_id = u.id ORDER BY u.id",
    );
    return res.rows.map((r: { id: string }) => r.id);
  }

  async readActiveFileUsage(): Promise<Map<string, FileUsage>> {
    const res = await this.query(
      "SELECT user_id::text AS user_id, count(*)::int AS n, coalesce(sum(size_bytes), 0)::text AS bytes FROM public.user_files WHERE status = 'active' GROUP BY user_id",
    );
    return new Map(res.rows.map((r: { user_id: string; n: number; bytes: string }) => [r.user_id, { usedBytes: Number(r.bytes), fileCount: r.n }]));
  }

  async reconciliationDiffCount(): Promise<number> {
    const res = await this.query("SELECT count(*)::int AS n FROM public.finance_reconciliation WHERE diff <> 0");
    return (res.rows[0] as { n: number }).n;
  }

  async close(): Promise<void> {
    if (this.client) await this.rollback();
    // pool ditutup oleh pemilik (SupabaseCtx.close)
  }
}

// ---------------------------------------------------------------------------
// RestTarget
// ---------------------------------------------------------------------------
interface RestError {
  code?: string;
  message?: string;
  details?: string;
}

export class RestTarget implements TargetDb {
  readonly kind = "rest" as const;
  private readonly db: SupabaseClient;

  constructor(admin: SupabaseClient) {
    this.db = admin;
  }

  async begin(): Promise<void> {}
  async commit(): Promise<void> {}
  async rollback(): Promise<void> {}

  private fail(what: string, err: RestError): never {
    // Pesan error PostgREST bisa memuat nilai baris: hanya kode yang ikut.
    throw new Error(`REST ${what} gagal (code=${err.code ?? "?"})`);
  }

  private async pageAll<T>(table: string, cols: string, filter?: (b: any) => any): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      let b = this.db.from(table).select(cols);
      if (filter) b = filter(b);
      const { data, error } = await b.order(cols.split(",")[0].trim()).range(from, from + PAGE - 1);
      if (error) this.fail(`baca ${table}`, error);
      out.push(...((data ?? []) as T[]));
      if (!data || data.length < PAGE) return out;
    }
  }

  async readUserMap(): Promise<Map<string, string>> {
    const rows = await this.pageAll<{ legacy_user_id: string; user_id: string }>("legacy_user_map", "legacy_user_id,user_id");
    return new Map(rows.map((r) => [r.legacy_user_id, r.user_id]));
  }

  async countRows(tables: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const t of tables) {
      const { count, error } = await this.db.from(t).select("*", { count: "exact", head: true });
      if (error) this.fail(`hitung ${t}`, error);
      out[t] = count ?? 0;
    }
    return out;
  }

  private async upsert(spec: InsertSpec, rows: PgRow[]): Promise<{ ok: true; ids: number } | { ok: false; reason: string }> {
    const { data, error } = await this.db
      .from(spec.table)
      .upsert(rows as never, { onConflict: spec.conflict, ignoreDuplicates: !spec.refresh, defaultToNull: false })
      .select("id");
    if (error) {
      if (isRowLevelError(error)) return { ok: false, reason: reasonFromDbError({ code: error.code, message: error.message }) };
      this.fail(`insert ${spec.table}`, error);
    }
    return { ok: true, ids: (data ?? []).length };
  }

  async insert(spec: InsertSpec): Promise<InsertOutcome> {
    const out: InsertOutcome = { inserted: 0, existing: 0, refreshed: 0, rejected: [] };
    const batch = effectiveBatch(spec.batchSize, unionColumns(spec.rows).length);
    const apply = (n: number, attempted: number): void => {
      if (spec.refresh) out.refreshed += n; // PostgREST tidak membedakan insert/update pada upsert
      else out.inserted += n;
      if (!spec.refresh) out.existing += attempted - n;
    };
    for (let i = 0; i < spec.rows.length; i += batch) {
      const rows = spec.rows.slice(i, i + batch);
      const r = await this.upsert(spec, rows);
      if (r.ok) {
        apply(r.ids, rows.length);
        continue;
      }
      for (const row of rows) {
        const one = await this.upsert(spec, [row]);
        if (one.ok) apply(one.ids, 1);
        else out.rejected.push({ id: String(row.id), reason: one.reason });
      }
    }
    return out;
  }

  async writeRejects(runId: string, recs: RejectRecord[]): Promise<void> {
    if (recs.length === 0) return;
    const rows = recs.map((r) => toRejectDbRow(runId, r));
    const { error } = await this.db
      .from("migration_rejects")
      .upsert(rows as never, { onConflict: "run_id,source_table,source_id,reason", ignoreDuplicates: true });
    if (error) this.fail("tulis migration_rejects", error);
  }

  private async updateEach(
    table: string,
    pairs: [string, string][],
    build: (a: string, b: string) => { patch: Record<string, string>; idCol: string; nullCol: string },
  ): Promise<UpdateOutcome> {
    const out: UpdateOutcome = { changed: 0, unchanged: 0, rejected: [] };
    for (const [a, b] of pairs) {
      const { patch, idCol, nullCol } = build(a, b);
      const { data, error } = await this.db.from(table).update(patch).eq(idCol, a).is(nullCol, null).select(idCol);
      if (error) {
        if (isRowLevelError(error)) out.rejected.push({ id: a, reason: reasonFromDbError({ code: error.code, message: error.message }) });
        else this.fail(`update ${table}`, error);
      } else if ((data ?? []).length > 0) out.changed++;
      else out.unchanged++;
    }
    return out;
  }

  setLegacyRowIds(pairs: [string, string][]): Promise<UpdateOutcome> {
    return this.updateEach("legacy_user_map", pairs, (a, b) => ({ patch: { legacy_users_row_id: b }, idCol: "legacy_user_id", nullCol: "legacy_users_row_id" }));
  }

  linkConversationOffers(pairs: [string, string][]): Promise<UpdateOutcome> {
    return this.updateEach("conversations", pairs, (a, b) => ({ patch: { offer_id: b }, idCol: "id", nullCol: "offer_id" }));
  }

  shareUserFiles(pairs: [string, string][]): Promise<UpdateOutcome> {
    return this.updateEach("user_files", pairs, (a, b) => ({ patch: { shared_with_order_id: b }, idCol: "id", nullCol: "shared_with_order_id" }));
  }

  async readCurrent(table: string, ids: string[], cols: string[]): Promise<Map<string, Record<string, unknown>>> {
    const out = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < ids.length && cols.length > 0; i += 100) {
      const { data, error } = await this.db.from(table).select(["id", ...cols].join(",")).in("id", ids.slice(i, i + 100));
      if (error) this.fail(`baca ${table}`, error);
      for (const r of (data ?? []) as unknown as Record<string, unknown>[]) out.set(String(r.id), r);
    }
    return out;
  }

  async existingIds(table: string, ids: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await this.db.from(table).select("id").in("id", ids.slice(i, i + 100));
      if (error) this.fail(`baca ${table}`, error);
      for (const r of (data ?? []) as unknown as { id: string }[]) out.add(String(r.id));
    }
    return out;
  }

  async readLedger(): Promise<LedgerRowLite[]> {
    const rows = await this.pageAll<{ id: string; user_id: string; type: string; amount: number | string }>("transactions", "id,user_id,type,amount");
    return rows.map((r) => ({ userId: r.user_id, type: r.type, amount: Number(r.amount) }));
  }

  async readMigratedUserIds(): Promise<string[]> {
    const users = await this.pageAll<{ id: string }>("users", "id");
    const map = await this.readUserMap();
    const mapped = new Set(map.values());
    return users.map((u) => u.id).filter((id) => mapped.has(id)).sort();
  }

  async readActiveFileUsage(): Promise<Map<string, FileUsage>> {
    const rows = await this.pageAll<{ id: string; user_id: string; size_bytes: number | string }>(
      "user_files",
      "id,user_id,size_bytes",
      (b) => b.eq("status", "active"),
    );
    const out = new Map<string, FileUsage>();
    for (const r of rows) {
      const cur = out.get(r.user_id) ?? { usedBytes: 0, fileCount: 0 };
      cur.usedBytes += Number(r.size_bytes);
      cur.fileCount += 1;
      out.set(r.user_id, cur);
    }
    return out;
  }

  async reconciliationDiffCount(): Promise<number> {
    const { count, error } = await this.db.from("finance_reconciliation").select("*", { count: "exact", head: true }).neq("diff", 0);
    if (error) this.fail("baca finance_reconciliation", error);
    return count ?? 0;
  }

  async close(): Promise<void> {}
}

/** Tolak bila skema belum siap (migration 0032 / 35 tabel). Dipanggil sebelum muat. */
export async function assertSchemaReady(target: TargetDb): Promise<void> {
  const need = ["migration_rejects", "legacy_user_map", ...TABLES.filter((t) => !t.skip).map((t) => t.pg)];
  try {
    await target.countRows([...new Set(need)]);
  } catch (err) {
    const text = `${(err as { code?: string }).code ?? ""} ${(err as Error).message ?? ""}`;
    // 42P01 = relasi tidak ada (pg); PGRST205/42P01 lewat REST. Selain itu (jaringan/auth) dilempar apa adanya.
    if (/42P01|PGRST205|PGRST200/.test(text)) {
      throw new PrereqError("Skema target belum siap (tabel migrasi tidak ada). Terapkan semua migration (0001..0032) dulu.");
    }
    throw err;
  }
}
