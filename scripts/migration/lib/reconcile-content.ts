/**
 * Cek l-content: KONTEN kolom kunci tabel uang (bukan hanya hitungan baris).
 *
 * Per id, nilai sumber (dikonversi dengan fungsi yang SAMA dengan transform-load: convertValue di
 * transform-convert.ts, kolom dari mapping.ts) dibandingkan dengan target:
 *   orders(amount,status) escrows(amount,status) payments(amount,status) withdrawals(amount,status)
 *   transactions(type,amount,status) campaigns(budget,status) offers(deadline)
 * Pengecualian sah: A1 (campaign aktif tanpa payment paid -> draft; applyA1 yang sama dengan transform), baris sumber
 * yang ditolak (ada di migration_rejects dan tak ada di target). Plus cek eksplisit A4 (admin = allowlist saja) dan A1.
 * Hanya angka/ID/nama kolom yang dicetak.
 */
import { TABLES, type ColumnMap } from "../mapping.ts";
import { convertValue, RowRejected, type PgRow } from "./transform-convert.ts";
import { applyA1, ADMIN_ALLOWLIST, paidCampaignIds } from "./transform-rules.ts";
import { cap, scopedRejects, type CheckCtx } from "./reconcile-ctx.ts";
import { selectRows } from "./reconcile-data.ts";
import { toBig } from "./reconcile-core.ts";
import type { Check } from "./reconcile-types.ts";
import type { Row } from "./types.ts";

interface Spec {
  pg: string;
  cols: string[];
}

const SPECS: readonly Spec[] = [
  { pg: "orders", cols: ["amount", "status"] },
  { pg: "escrows", cols: ["amount", "status"] },
  { pg: "payments", cols: ["amount", "status"] },
  { pg: "withdrawals", cols: ["amount", "status"] },
  { pg: "transactions", cols: ["type", "amount", "status"] },
  { pg: "campaigns", cols: ["budget", "status"] },
  { pg: "offers", cols: ["deadline"] },
];

const epoch = (v: unknown): number => (v instanceof Date ? v.getTime() : new Date(String(v)).getTime());

function same(col: ColumnMap, a: unknown, b: unknown): boolean {
  switch (col.kind) {
    case "money":
    case "int":
      return toBig(a) === toBig(b);
    case "ts":
    case "ts_lenient":
      return (a == null && b == null) || epoch(a) === epoch(b);
    default:
      return String(a ?? "") === String(b ?? "");
  }
}

const show = (col: ColumnMap, v: unknown): string => (col.kind === "ts" || col.kind === "ts_lenient" ? (Number.isFinite(epoch(v)) ? new Date(epoch(v)).toISOString() : "?") : String(v ?? "null"));

export async function checkContent(ctx: CheckCtx): Promise<Check> {
  const id = "l-content";
  const title = "Konten: kolom kunci tabel uang sumber = target (+ A1 campaign, A4 admin)";
  const { src, opts } = ctx;
  const items: string[] = [];
  let bad = 0;
  let warn = 0;
  const flag = (line: string): void => {
    bad++;
    items.push(`SELISIH ${line}`);
  };
  const cctx = { userMap: new Map<string, string>(), note: (): void => undefined };
  const scope = await scopedRejects(ctx);
  const perTable: Record<string, number> = {};
  const mismatchByTable: Record<string, number> = {};

  // Konteks A1: campaign yang punya payment paid (sumber).
  const paymentsSrc: Row[] = [];
  if (src.hasTable("payments")) for await (const r of src.rows("payments")) paymentsSrc.push(r);
  const funded = paidCampaignIds(paymentsSrc);
  const a1: string[] = [];

  for (const spec of SPECS) {
    const t = TABLES.find((x) => x.pg === spec.pg);
    if (!t) continue;
    const srcId = t.sources[0];
    if (!src.hasTable(srcId)) {
      flag(`${spec.pg}: export/tables/${srcId}.jsonl tidak ada, konten tak bisa dibandingkan`);
      continue;
    }
    const cols = spec.cols.map((pg) => {
      const e = Object.entries(t.columns).find(([, c]) => c.pg === pg);
      if (!e) throw new Error(`kolom ${spec.pg}.${pg} tidak ada di mapping.ts`);
      return { aw: e[0], col: e[1] };
    });
    const extra = spec.pg === "campaigns" ? ["remaining_budget", "spent_amount"] : [];
    const targetRows = new Map((await selectRows(opts.db, spec.pg, ["id", ...spec.cols, ...extra], "id")).map((r) => [String(r.id), r]));
    const rejected = scope.idsByTable.get(spec.pg) ?? new Set<string>();
    let compared = 0;
    let skipped = 0;
    let bads = 0;
    for await (const row of src.rows(srcId)) {
      const rid = String(row.$id ?? "");
      const tgt = targetRows.get(rid);
      if (!tgt) {
        if (rejected.has(rid)) {
          skipped++; // ditolak (dijelaskan di migration_rejects, dinilai oleh a-rows/j-rejects)
        } else {
          bads++;
          flag(`${spec.pg} ${rid}: baris sumber tidak ada di target dan tidak di-reject`);
        }
        continue;
      }
      let conv: PgRow;
      try {
        conv = Object.fromEntries(cols.map((c) => [c.col.pg, convertValue(c.col, row[c.aw], cctx)]));
        if (spec.pg === "campaigns") {
          // A1 memakai fungsi transform yang sama: status, remaining_budget, spent_amount hasil konversi.
          const probe: PgRow = {
            status: conv.status,
            spent_amount: convertValue(t.columns.spentAmount, row.spentAmount, cctx),
            remaining_budget: convertValue(t.columns.remainingBudget, row.remainingBudget, cctx),
          };
          if (applyA1(probe, funded.has(rid)).length > 0) {
            conv.status = probe.status;
            a1.push(rid);
          }
        }
      } catch (err) {
        if (err instanceof RowRejected) {
          skipped++; // tak bisa dikonversi = ditolak loader
          continue;
        }
        throw err;
      }
      compared++;
      for (const c of cols) {
        if (!same(c.col, conv[c.col.pg], tgt[c.col.pg])) {
          bads++;
          flag(`${spec.pg} ${rid}: ${c.col.pg} sumber=${show(c.col, conv[c.col.pg])} target=${show(c.col, tgt[c.col.pg])}`);
        }
      }
    }
    perTable[spec.pg] = compared;
    mismatchByTable[spec.pg] = bads;
    items.push(`INFO ${spec.pg}: dibandingkan=${compared} dikecualikan(ditolak/tak terkonversi)=${skipped} selisih=${bads} kolom=${spec.cols.join("+")}`);
  }

  // A1: tiap campaign A1 harus draft, remaining_budget 0, spent_amount 0.
  {
    const rows = new Map((await selectRows(opts.db, "campaigns", ["id", "status", "remaining_budget", "spent_amount"], "id")).map((r) => [String(r.id), r]));
    let ok = 0;
    for (const cid of a1) {
      const r = rows.get(cid);
      if (!r) continue; // ditolak/tak termuat: dinilai a-rows
      if (r.status === "draft" && toBig(r.remaining_budget) === 0n && toBig(r.spent_amount) === 0n) ok++;
      else flag(`A1 campaign ${cid}: harus draft + remaining_budget 0 + spent_amount 0 (target status=${String(r.status)} remaining_budget=${toBig(r.remaining_budget)} spent_amount=${toBig(r.spent_amount)})`);
    }
    items.push(`INFO A1: ${a1.length} campaign aktif tanpa payment paid di sumber; ${ok} sudah draft dengan sisa budget 0`);
  }

  // A4: admin di target = allowlist (via legacy_user_map) ∩ users sumber. Admin lain tidak boleh ada.
  {
    const sourceUsers = new Set<string>();
    if (src.hasTable("users")) for await (const r of src.rows("users")) if (typeof r.userId === "string") sourceUsers.add(r.userId);
    const expectedAdmins = ADMIN_ALLOWLIST.filter((a) => sourceUsers.has(a)).sort();
    const users = await selectRows(opts.db, "users", ["id", "role"], "id");
    const map = await selectRows(opts.db, "legacy_user_map", ["legacy_user_id", "user_id"], "legacy_user_id");
    const legacyOf = new Map(map.map((m) => [String(m.user_id), String(m.legacy_user_id)]));
    const admins = users.filter((u) => u.role === "admin").map((u) => legacyOf.get(String(u.id)) ?? `?${String(u.id)}`).sort();
    const missing = expectedAdmins.filter((a) => !admins.includes(a));
    const extraAdmins = admins.filter((a) => !expectedAdmins.includes(a));
    for (const a of missing) flag(`A4: admin allowlist ${a} tidak menjadi role admin di target`);
    for (const a of extraAdmins) flag(`A4: admin di luar allowlist: ${a} (role admin tidak boleh disalin dari data lama)`);
    items.push(`INFO A4: admin target=${admins.length} diharapkan=${expectedAdmins.length} (allowlist ∩ sumber)`);
    if (expectedAdmins.length === 0 && admins.length === 0) {
      warn++;
      items.push(
        `${opts.cutover ? "SELISIH" : "PERINGATAN"} A4: akun admin allowlist tidak ada di sumber, target tidak punya admin sama sekali`,
      );
      if (opts.cutover) bad++;
    }
  }

  const total = Object.values(mismatchByTable).reduce((s, n) => s + n, 0);
  return {
    id,
    title,
    status: bad > 0 ? "FAIL" : warn > 0 ? "WARN" : "PASS",
    expected: { selisihKonten: 0 },
    actual: { selisihKonten: total, tabelDibandingkan: Object.keys(perTable).length, barisDibandingkan: Object.values(perTable).reduce((s, n) => s + n, 0) },
    detail:
      bad > 0
        ? `${bad} selisih konten/aturan (A1/A4). Nilai sumber dikonversi dengan fungsi transform yang sama.`
        : warn > 0
          ? "Konten cocok, tetapi tidak ada akun admin di target (allowlist tidak ada di sumber)."
          : "Kolom kunci tabel uang cocok per id; A1 dan A4 sesuai keputusan.",
    items: cap(items, 150),
  };
}
