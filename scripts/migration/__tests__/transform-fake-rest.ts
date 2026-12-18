/**
 * Klien supabase-js TIRUAN (in-memory) secukupnya untuk menguji RestTarget tanpa PostgREST.
 * Hanya meniru rantai panggilan yang dipakai lib/transform-target.ts & lib/transform-reset.ts:
 *   from(t).upsert(rows, {onConflict, ignoreDuplicates, defaultToNull}).select("id")
 *   from(t).select(cols, {count, head}).[eq|neq|is|order|range]
 *   from(t).update(patch).eq(col, v).is(col, null).select(col)
 *   from(t).delete().not(col, "is", null)
 * Tidak menegakkan FK/CHECK; pengujinya menyuntik kegagalan lewat `failWhen`.
 */
import { ledgerDirection } from "../lib/transform-ledger.ts";

type Row = Record<string, unknown>;

export interface FakeError {
  code: string;
  message: string;
}

export class FakeSupabase {
  readonly tables = new Map<string, Row[]>();
  readonly calls: { table: string; op: string; opts?: Record<string, unknown>; n?: number }[] = [];
  /** Suntik error: kembalikan FakeError untuk baris/permintaan tertentu. */
  failWhen: (table: string, op: string, rows: Row[]) => FakeError | null = () => null;
  /** Kunci unik per tabel untuk onConflict (selain id). */
  readonly storage = new Map<string, Map<string, string[]>>(); // bucket → folder → file names

  rows(table: string): Row[] {
    let r = this.tables.get(table);
    if (!r) {
      r = [];
      this.tables.set(table, r);
    }
    return r;
  }

  from(table: string): Builder {
    return new Builder(this, table);
  }

  readonly auth = {
    admin: {
      listUsers: async () => ({ data: { users: [] as { id: string }[] }, error: null }),
      deleteUser: async () => ({ error: null }),
    },
  };
}

class Builder implements PromiseLike<{ data: Row[] | null; error: FakeError | null; count: number | null }> {
  private op = "select";
  private payload: Row[] = [];
  private opts: Record<string, unknown> = {};
  private filters: ((r: Row) => boolean)[] = [];
  private head = false;
  private countMode = false;
  private rangeFrom = 0;
  private rangeTo = Infinity;
  private orderBy: string | null = null;
  private patch: Row = {};
  private wantRows = false;

  private readonly db: FakeSupabase;
  private readonly table: string;
  constructor(db: FakeSupabase, table: string) {
    this.db = db;
    this.table = table;
  }

  select(_cols?: string, opts?: { count?: string; head?: boolean }): this {
    if (this.op === "select") {
      this.head = opts?.head === true;
      this.countMode = opts?.count === "exact";
    } else {
      this.wantRows = true;
    }
    return this;
  }
  upsert(rows: Row | Row[], opts: Record<string, unknown>): this {
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.opts = opts;
    return this;
  }
  update(patch: Row): this {
    this.op = "update";
    this.patch = patch;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  eq(col: string, v: unknown): this {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  neq(col: string, v: unknown): this {
    this.filters.push((r) => r[col] !== v);
    return this;
  }
  is(col: string, v: null): this {
    this.filters.push((r) => (r[col] ?? null) === v);
    return this;
  }
  in(col: string, vals: unknown[]): this {
    this.filters.push((r) => vals.includes(r[col]));
    return this;
  }
  not(col: string, _is: string, v: null): this {
    this.filters.push((r) => (r[col] ?? null) !== v);
    return this;
  }
  order(col: string): this {
    this.orderBy = col;
    return this;
  }
  range(a: number, b: number): this {
    this.rangeFrom = a;
    this.rangeTo = b;
    return this;
  }

  private visibleRows(): Row[] {
    if (this.table === "finance_reconciliation") {
      const sums = new Map<string, number>();
      for (const t of this.db.rows("transactions")) {
        sums.set(String(t.user_id), (sums.get(String(t.user_id)) ?? 0) + ledgerDirection(String(t.type)) * Number(t.amount));
      }
      return this.db.rows("wallets").map((w) => ({ user_id: w.user_id, diff: Number(w.balance) - (sums.get(String(w.user_id)) ?? 0) }));
    }
    return this.db.rows(this.table);
  }

  private exec(): { data: Row[] | null; error: FakeError | null; count: number | null } {
    const err = this.db.failWhen(this.table, this.op, this.payload);
    this.db.calls.push({ table: this.table, op: this.op, opts: this.opts, n: this.payload.length });
    if (err) return { data: null, error: err, count: null };
    if (this.op === "upsert") {
      const store = this.db.rows(this.table);
      const key = String(this.opts.onConflict ?? "id");
      const ignore = this.opts.ignoreDuplicates === true;
      const cols = key.split(",");
      const touched: Row[] = [];
      for (const row of this.payload) {
        const hit = store.find((r) => cols.every((c) => r[c] === row[c]));
        if (!hit) {
          const fresh = { ...row };
          // updated_at default seperti DB (tidak ada di payload → now); dipakai uji --refresh
          if (!("updated_at" in fresh)) fresh.updated_at = "now()";
          store.push(fresh);
          touched.push(fresh);
        } else if (!ignore) {
          Object.assign(hit, row);
          hit.updated_at = "now()"; // trigger set_updated_at di REST
          touched.push(hit);
        }
      }
      return { data: touched, error: null, count: null };
    }
    const matched = this.visibleRows().filter((r) => this.filters.every((f) => f(r)));
    if (this.op === "update") {
      for (const r of matched) {
        Object.assign(r, this.patch);
        r.updated_at = "now()";
      }
      return { data: this.wantRows ? matched : [], error: null, count: null };
    }
    if (this.op === "delete") {
      const store = this.db.rows(this.table);
      for (const r of matched) store.splice(store.indexOf(r), 1);
      return { data: [], error: null, count: null };
    }
    let data = matched;
    if (this.orderBy) {
      const k = this.orderBy;
      data = [...data].sort((a, b) => String(a[k]).localeCompare(String(b[k])));
    }
    const count = this.countMode ? data.length : null;
    if (this.head) return { data: null, error: null, count };
    return { data: data.slice(this.rangeFrom, this.rangeTo + 1), error: null, count };
  }

  then<T1 = { data: Row[] | null; error: FakeError | null; count: number | null }, T2 = never>(
    onfulfilled?: ((value: { data: Row[] | null; error: FakeError | null; count: number | null }) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
  ): PromiseLike<T1 | T2> {
    return Promise.resolve(this.exec()).then(onfulfilled, onrejected);
  }
}
