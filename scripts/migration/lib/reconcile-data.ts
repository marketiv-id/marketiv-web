/**
 * Akses data reconcile: dua backend di balik antarmuka `Db`.
 *   - pg   : SQL langsung (SUPABASE_STAGING_DB_URL). Semua cek.
 *   - rest : PostgREST lewat service role (supabase-js). Hanya cek yang bisa lewat count/select.
 * Tidak ada tulis ke DB di sini.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ident } from "./reconcile-core.ts";
import { RestUnsupportedError, type Db, type RestApi } from "./reconcile-types.ts";
import type { Row } from "./types.ts";

export interface PgLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>;
}

export function pgDb(pool: PgLike): Db {
  return {
    kind: "pg",
    async query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> {
      return (await pool.query(sql, params)).rows as T[];
    },
  };
}

export function restDb(rest: RestApi): Db {
  return {
    kind: "rest",
    rest,
    async query(): Promise<never> {
      throw new RestUnsupportedError("SQL langsung");
    },
  };
}

/** Adaptor supabase-js (service role). Dipaginasi 1000 baris, urut stabil menurut `orderBy`. */
export function supabaseRest(admin: SupabaseClient): RestApi {
  return {
    async count(table) {
      const { count, error } = await admin.from(ident(table)).select("*", { count: "exact", head: true });
      if (error) throw new Error(`REST count ${table}: ${error.code ?? "error"}`);
      return count ?? 0;
    },
    async select(table, columns, orderBy) {
      const out: Row[] = [];
      const page = 1000;
      for (let from = 0; ; from += page) {
        const { data, error } = await admin
          .from(ident(table))
          .select(columns.map(ident).join(","))
          .order(ident(orderBy), { ascending: true })
          .range(from, from + page - 1);
        if (error) throw new Error(`REST select ${table}: ${error.code ?? "error"}`);
        const rows = (data ?? []) as unknown as Row[];
        out.push(...rows);
        if (rows.length < page) return out;
      }
    },
    async listBuckets() {
      const { data, error } = await admin.storage.listBuckets();
      if (error) throw new Error("REST listBuckets gagal");
      return (data ?? []).map((b) => b.id);
    },
  };
}

/** Jumlah baris tabel public. */
export async function countRows(db: Db, table: string): Promise<number> {
  if (db.kind === "rest") return db.rest!.count(table);
  const rows = await db.query<{ n: string | number }>(`select count(*)::bigint as n from public.${ident(table)}`);
  return Number(rows[0]?.n ?? 0);
}

/** Semua baris tabel public (kolom terpilih), urut menurut `orderBy`. Filter dilakukan pemanggil (data kecil). */
export async function selectRows(db: Db, table: string, columns: string[], orderBy = "id"): Promise<Row[]> {
  if (db.kind === "rest") return db.rest!.select(table, columns, orderBy);
  const cols = columns.map((c) => (c === "*" ? "*" : `${ident(c)}`)).join(", ");
  return db.query(`select ${cols} from public.${ident(table)} order by ${ident(orderBy)}`);
}
