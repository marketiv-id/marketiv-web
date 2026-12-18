/**
 * Rencana transform per tabel (logika MURNI, tanpa DB): baris Appwrite → baris Postgres + reject + catatan.
 *
 * Hook per tabel (selain konversi generik di transform-convert.ts):
 *   users        : PK = uuid dari legacy_user_map(userId); email lowercase; A4 (allowlist admin); A6 ($id lama).
 *   campaigns    : A1 (aktif tanpa payment paid → draft, anggaran sisa 0).
 *   campaign_briefs: gabung brief lama + v2 (v2 menang).
 *   conversations: offer_id ditunda (pass kedua setelah offers).
 *   transactions : tabel keputusan ledger legacy (lib/transform-ledger.ts).
 */
import type { TableMap } from "../mapping.ts";
import {
  RowRejected,
  rowId,
  transformColumns,
  type ConvertCtx,
  type PgRow,
} from "./transform-convert.ts";
import { ledgerDedupeKey, planLedger, REASON_UNIQUE_TX } from "./transform-ledger.ts";
import { makeReject } from "./transform-reject.ts";
import { applyA1, mergeBriefs, paidCampaignIds, resolveUserRole } from "./transform-rules.ts";
import type { RejectRecord, Row } from "./types.ts";

export interface PlanCtx {
  /** ID Auth legacy → uuid (legacy_user_map). */
  userMap: ReadonlyMap<string, string>;
  /** Baris sumber per tabel Appwrite (sudah terurut ($createdAt,$id)); tabel tak ada → []. */
  read: (tableId: string) => Row[];
  /** Batas baris per tabel sumber (uji/dry-run). */
  limit?: number;
}

export interface TablePlan {
  /** Jumlah baris sumber yang dibaca (setelah limit). */
  read: number;
  rows: PgRow[];
  rejects: RejectRecord[];
  notes: Record<string, number>;
  /** Baris sumber yang digabung/diganti dan tidak dimuat terpisah (mis. brief lama kalah dari v2). */
  merged: number;
  /** id baris Postgres → `$id` sumber, bila berbeda (users: uuid → $id). */
  idToSource: Map<string, string>;
  /** Pasangan [legacyUserId, $id baris users] (A6). */
  legacyRowIds?: [string, string][];
  /** Pasangan [conversationId, offerId] untuk pass kedua. */
  conversationOffers?: [string, string][];
}

const asStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export function planTable(t: TableMap, ctx: PlanCtx): TablePlan {
  const plan: TablePlan = { read: 0, rows: [], rejects: [], notes: {}, merged: 0, idToSource: new Map() };
  const note = (k: string): void => void (plan.notes[k] = (plan.notes[k] ?? 0) + 1);
  const cctx: ConvertCtx = { userMap: ctx.userMap, note };
  const take = (rows: Row[]): Row[] => (ctx.limit ? rows.slice(0, ctx.limit) : rows);

  // Konteks lintas tabel (dihitung sekali, hanya bila dipakai tabel ini).
  let creatorProfileUsers: Set<string> | undefined;
  let umkmProfileUsers: Set<string> | undefined;
  let fundedCampaigns: Set<string> | undefined;
  if (t.pg === "users") {
    creatorProfileUsers = new Set(ctx.read("creator_profiles").map((r) => asStr(r.userId)));
    umkmProfileUsers = new Set(ctx.read("umkm_profiles").map((r) => asStr(r.userId)));
  }
  if (t.pg === "campaigns") fundedCampaigns = paidCampaignIds(ctx.read("payments"));

  const reject = (row: Row, reason: string, detail?: Record<string, unknown>): void => {
    plan.rejects.push(makeReject(t.pg, asStr(row.$id) || "?", reason, detail));
  };

  // transactions: keputusan ledger menyeluruh lebih dulu (butuh seluruh baris untuk menaut mature ↔ release).
  const ledger = t.pg === "transactions" ? planLedger(ctx.read("transactions")) : null;
  const ledgerSeen = new Set<string>(); // L8: hanya baris yang LOLOS konversi yang berebut triple (terawal menang)

  const perSource: PgRow[][] = [];
  for (const source of t.sources) {
    const srcRows = take(ctx.read(source));
    plan.read += srcRows.length;
    const rowsOut: PgRow[] = [];
    for (const row of srcRows) {
      try {
        if (ledger) {
          const d = ledger.decisions.get(asStr(row.$id));
          if (d?.action === "drop") {
            reject(row, d.reason ?? "ledger_ditolak");
            continue;
          }
          if (d?.note) note(d.note);
        }
        const out = transformColumns(t, row, cctx);
        const id = rowId(row);
        if (ledger) {
          const key = ledgerDedupeKey(row);
          if (key !== null) {
            if (ledgerSeen.has(key)) throw new RowRejected(REASON_UNIQUE_TX);
            ledgerSeen.add(key);
          }
        }

        if (t.pg === "users") {
          const legacyId = asStr(row.userId);
          const uuid = ctx.userMap.get(legacyId);
          if (!uuid) throw new RowRejected("user_tidak_dikenal");
          if (plan.idToSource.has(uuid)) throw new RowRejected("duplikat_user_id"); // dua baris users untuk satu akun Auth
          if (typeof out.email !== "string" || out.email === "") throw new RowRejected("email_kosong");
          const decision = resolveUserRole({
            legacyUserId: legacyId,
            role: typeof out.role === "string" ? out.role : null,
            hasCreatorProfile: creatorProfileUsers!.has(legacyId),
            hasUmkmProfile: umkmProfileUsers!.has(legacyId),
          });
          if (decision.role === null) delete out.role;
          else out.role = decision.role;
          if (decision.status) out.status = decision.status;
          if (decision.note) note(decision.note);
          if (id !== legacyId) note("a6_users_id_beda_auth");
          out.id = uuid;
          plan.idToSource.set(uuid, id);
          (plan.legacyRowIds ??= []).push([legacyId, id]);
        } else {
          out.id = id;
        }

        if (t.pg === "campaigns") {
          for (const n of applyA1(out, fundedCampaigns!.has(id))) note(n);
        }
        if (t.pg === "conversations") {
          const offerId = asStr(row.offer_id);
          if (offerId) (plan.conversationOffers ??= []).push([id, offerId]);
          delete out.offer_id; // pass kedua (FK ke offers)
        }
        rowsOut.push(out);
      } catch (err) {
        if (err instanceof RowRejected) {
          reject(row, err.reason);
          continue;
        }
        throw err;
      }
    }
    perSource.push(rowsOut);
  }

  if (t.pg === "campaign_briefs") {
    // sources = [campaign_briefs (lama), v2]; v2 menang bila campaign_id sama.
    const { rows, replaced } = mergeBriefs(perSource);
    plan.rows = rows;
    plan.merged = replaced;
    if (replaced > 0) plan.notes.brief_lama_diganti_v2 = replaced;
  } else {
    plan.rows = perSource.flat();
  }
  return plan;
}
