/** Konteks bersama antar-cek reconcile + pembantu yang dipakai lebih dari satu cek. */
import { selectRows } from "./reconcile-data.ts";
import { normalizeSourceTable, parseAllowReject, scopeRejects, type AllowEntry, type RejectRow } from "./reconcile-core.ts";
import type { SourceReader } from "./reconcile-source.ts";
import type { ReconcileOptions } from "./reconcile-types.ts";

export interface CheckCtx {
  opts: ReconcileOptions;
  src: SourceReader;
  /** Cache bersama antar-cek. */
  shared: { rejects?: Promise<RejectRow[]> };
}

const MAX_ITEMS = 50;

export function cap(ids: readonly string[], n = MAX_ITEMS): string[] {
  return ids.length <= n ? [...ids] : [...ids.slice(0, n), `... +${ids.length - n} lagi`];
}

export async function loadRejects(ctx: CheckCtx): Promise<RejectRow[]> {
  ctx.shared.rejects ??= selectRows(ctx.opts.db, "migration_rejects", ["run_id", "source_table", "source_id", "reason", "created_at"], "id").then(
    (rows) =>
      rows.map((r) => ({
        run_id: String(r.run_id),
        source_table: String(r.source_table),
        source_id: String(r.source_id),
        reason: String(r.reason),
        created_at: (r.created_at as string | Date | null | undefined) ?? null,
      })),
  );
  return ctx.shared.rejects;
}

export interface ScopedRejects {
  rows: RejectRow[];
  desc: string;
  allow: AllowEntry[];
  /** Tabel kanonik -> source_id reject (semua alasan). */
  idsByTable: Map<string, Set<string>>;
}

/** Reject pada lingkup terpilih (default auto = HANYA run ini) + daftar --allow-reject yang sudah di-parse. */
export async function scopedRejects(ctx: CheckCtx): Promise<ScopedRejects> {
  const scope = scopeRejects(await loadRejects(ctx), ctx.opts.rejectsScope, ctx.opts.run.runId);
  const idsByTable = new Map<string, Set<string>>();
  for (const r of scope.rows) {
    const t = normalizeSourceTable(r.source_table) ?? `?${r.source_table}`;
    const s = idsByTable.get(t) ?? new Set<string>();
    s.add(r.source_id);
    idsByTable.set(t, s);
  }
  return { rows: scope.rows, desc: scope.desc, allow: parseAllowReject(ctx.opts.allowReject.join(",")), idsByTable };
}
