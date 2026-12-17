/**
 * Penyimpanan `public.legacy_user_map` + `public.migration_rejects` untuk import-users.
 * Dua implementasi: lewat Postgres langsung (pg) atau REST service role (supabase-js).
 * Pesan error hanya memuat kode (tidak ada nilai baris).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { safeCode } from "./import-users-logic.ts";
import type { RejectRecord } from "./types.ts";

export interface LegacyMapRow {
  legacyUserId: string;
  userId: string;
  legacyUsersRowId: string | null;
}

export class MapStoreError extends Error {
  readonly code: string;
  constructor(code: unknown) {
    const c = safeCode(code);
    super(`legacy_user_map error (code=${c})`);
    this.name = "MapStoreError";
    this.code = c;
  }
}

export interface LegacyMapStore {
  /** Semua legacy_user_id yang sudah ada di peta. */
  loadMappedIds(): Promise<Set<string>>;
  /** Insert; bila legacy_user_id sudah ada: perbarui user_id, dan legacy_users_row_id hanya bila nilai baru tidak null. */
  upsert(row: LegacyMapRow): Promise<void>;
  /** Jumlah seluruh baris peta. */
  countAll(): Promise<number>;
  /** Berapa dari legacyIds yang ada di peta. */
  countPresent(legacyIds: string[]): Promise<number>;
  /** Catat ke migration_rejects (idempoten: unique run_id,source_table,source_id,reason). */
  recordReject(runId: string, rec: RejectRecord): Promise<void>;
}

const CHUNK = 500;

export class PgMapStore implements LegacyMapStore {
  private readonly pool: pg.Pool;
  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async loadMappedIds(): Promise<Set<string>> {
    const r = await this.pool.query("select legacy_user_id from public.legacy_user_map");
    return new Set(r.rows.map((x: { legacy_user_id: string }) => x.legacy_user_id));
  }

  async upsert(row: LegacyMapRow): Promise<void> {
    try {
      await this.pool.query(
        `insert into public.legacy_user_map (legacy_user_id, user_id, legacy_users_row_id)
         values ($1, $2, $3)
         on conflict (legacy_user_id) do update
           set user_id = excluded.user_id,
               legacy_users_row_id = coalesce(excluded.legacy_users_row_id, public.legacy_user_map.legacy_users_row_id)`,
        [row.legacyUserId, row.userId, row.legacyUsersRowId],
      );
    } catch (err) {
      throw new MapStoreError((err as { code?: unknown }).code);
    }
  }

  async countAll(): Promise<number> {
    const r = await this.pool.query("select count(*)::int as n from public.legacy_user_map");
    return (r.rows[0] as { n: number }).n;
  }

  async countPresent(legacyIds: string[]): Promise<number> {
    if (legacyIds.length === 0) return 0;
    const r = await this.pool.query("select count(*)::int as n from public.legacy_user_map where legacy_user_id = any($1::text[])", [legacyIds]);
    return (r.rows[0] as { n: number }).n;
  }

  async recordReject(runId: string, rec: RejectRecord): Promise<void> {
    try {
      await this.pool.query(
        `insert into public.migration_rejects (run_id, source_table, source_id, reason, detail)
         values ($1, $2, $3, $4, $5::jsonb)
         on conflict on constraint migration_rejects_run_source_reason_key do nothing`,
        [runId, rec.sourceTable, rec.sourceId, rec.reason, JSON.stringify(rec.detail ?? {})],
      );
    } catch (err) {
      throw new MapStoreError((err as { code?: unknown }).code);
    }
  }
}

export class RestMapStore implements LegacyMapStore {
  private readonly admin: SupabaseClient;
  constructor(admin: SupabaseClient) {
    this.admin = admin;
  }

  async loadMappedIds(): Promise<Set<string>> {
    const out = new Set<string>();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.admin.from("legacy_user_map").select("legacy_user_id").order("legacy_user_id").range(from, from + 999);
      if (error) throw new MapStoreError(error.code ?? "rest");
      for (const r of data) out.add(r.legacy_user_id as string);
      if (data.length < 1000) return out;
    }
  }

  async upsert(row: LegacyMapRow): Promise<void> {
    // REST upsert menimpa semua kolom yang dikirim: kirim legacy_users_row_id hanya bila ada nilainya.
    const { error } = await this.admin
      .from("legacy_user_map")
      .upsert(
        { legacy_user_id: row.legacyUserId, user_id: row.userId, ...(row.legacyUsersRowId !== null && { legacy_users_row_id: row.legacyUsersRowId }) },
        { onConflict: "legacy_user_id" },
      );
    if (error) throw new MapStoreError(error.code ?? "rest");
  }

  async countAll(): Promise<number> {
    const { count, error } = await this.admin.from("legacy_user_map").select("legacy_user_id", { count: "exact", head: true });
    if (error) throw new MapStoreError(error.code ?? "rest");
    return count ?? 0;
  }

  async countPresent(legacyIds: string[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < legacyIds.length; i += CHUNK) {
      const { count, error } = await this.admin
        .from("legacy_user_map")
        .select("legacy_user_id", { count: "exact", head: true })
        .in("legacy_user_id", legacyIds.slice(i, i + CHUNK));
      if (error) throw new MapStoreError(error.code ?? "rest");
      n += count ?? 0;
    }
    return n;
  }

  async recordReject(runId: string, rec: RejectRecord): Promise<void> {
    const { error } = await this.admin.from("migration_rejects").upsert(
      { run_id: runId, source_table: rec.sourceTable, source_id: rec.sourceId, reason: rec.reason, detail: rec.detail ?? {} },
      { onConflict: "run_id,source_table,source_id,reason", ignoreDuplicates: true },
    );
    if (error) throw new MapStoreError(error.code ?? "rest");
  }
}
