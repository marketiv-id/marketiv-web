import fs from "node:fs";
import path from "node:path";
/**
 * Cek reconcile (ID tetap): a-rows, b-wallet, c-escrow-held, d-payments-paid, e-withdrawals-open,
 * f-storage-files, g-urls, h-orphans, i-cutover-preflight, j-rejects, k-health.
 *
 * Tiap cek = {id,title,status,expected,actual,detail,items?}. Hanya angka, ID, nama tabel/kolom, kode status
 * yang boleh masuk laporan: DILARANG email/nama/URL/rekening. Error di dalam cek = FAIL (gagal tertutup).
 */
import { TABLES } from "../mapping.ts";
import { OLD_URL_SQL_PATTERN } from "./storage-url.ts";
import { countRows, selectRows } from "./reconcile-data.ts";
import {
  classifyUrl,
  classifyRejects,
  groupRejects,
  ident,
  isRejectAllowed,
  normalizeSourceTable,
  LEDGER_ORPHAN_SQL,
  ledgerDirection,
  mergeLosers,
  NO_SOURCE_TABLES,
  NOT_MIGRATED_TABLES,
  ORPHAN_RELATIONS,
  orphanSql,
  wildcardAllows,
  redact,
  rowCountDiff,
  selected,
  sumBig,
  toBig,
  URL_COLUMNS,
  USER_FILES_STORAGE_ORPHAN_SQL,
} from "./reconcile-core.ts";
import { cap, scopedRejects, type CheckCtx } from "./reconcile-ctx.ts";
import { checkContent } from "./reconcile-content.ts";
import { KNOWN_BUCKETS } from "./reconcile-source.ts";
import { describeHead, headAll, isOk } from "./reconcile-urls.ts";
import { RestUnsupportedError, type Check, type CheckStatus, type ReconcileOptions } from "./reconcile-types.ts";
import type { Row } from "./types.ts";

function skipUnsupported(id: string, title: string, why: string): Check {
  return {
    id,
    title,
    status: "SKIP",
    countsAsWarn: true,
    expected: null,
    actual: null,
    detail: `SKIPPED (backend REST): ${why}. Jalankan dengan SUPABASE_STAGING_DB_URL (pg) untuk cek ini. Dihitung WARN.`,
  };
}

function fail(id: string, title: string, detail: string, extra: Partial<Check> = {}): Check {
  return { id, title, status: "FAIL", expected: null, actual: null, detail, ...extra };
}

// ---------------------------------------------------------------------------------------------
// (a) Baris per tabel
// ---------------------------------------------------------------------------------------------

export async function checkRows(ctx: CheckCtx): Promise<Check> {
  const id = "a-rows";
  const title = "Baris per tabel: sumber = target + rejects (+ gabungan)";
  const { src, opts } = ctx;
  const manifest = src.exportManifest();
  if (!manifest) return fail(id, title, "export/manifest.json tidak ada di run-dir: jumlah baris sumber tak bisa dibuktikan");

  const scope = await scopedRejects(ctx);
  const items: string[] = [];
  const expected: Record<string, number> = {};
  const actual: Record<string, number> = {};
  let bad = 0;
  const flag = (line: string): void => {
    bad++;
    items.push(`SELISIH ${line}`);
  };
  if (!manifest.complete) flag("(manifest) export belum lengkap: complete=false");

  // Pra-hitung baris yang kalah gabung (campaign_briefs) supaya tidak dianggap reject.
  const lostByTable = new Map<string, Set<string>>();
  for (const t of TABLES) {
    if (!t.dedupBy) continue;
    const key = Object.entries(t.columns).find(([, c]) => c.pg === t.dedupBy)?.[0];
    if (!key) continue;
    const lists: Array<Array<{ id: string; key: string | null }>> = [];
    for (const s of t.sources) {
      const list: Array<{ id: string; key: string | null }> = [];
      for await (const r of src.rows(s)) list.push({ id: String(r.$id), key: typeof r[key] === "string" ? (r[key] as string) : null });
      lists.push(list);
    }
    lostByTable.set(t.pg, new Set(mergeLosers(lists)));
  }
  // Reject hanya menjelaskan baris sumber yang HILANG: source_id yang masih ada di target (reject parsial: flag kolom/tahap,
  // mis. conversations.offer_id, user_files shared_with_order, wallet_*) bukan baris hilang.
  const targetIds = new Map<string, Set<string>>();
  for (const tbl of scope.idsByTable.keys()) {
    const set = new Set<string>();
    if (tbl === "auth") {
      for (const m of await selectRows(opts.db, "legacy_user_map", ["legacy_user_id"], "legacy_user_id")) set.add(String(m.legacy_user_id));
    } else if (!tbl.startsWith("?") && (TABLES.some((t) => t.pg === tbl))) {
      for (const r of await selectRows(opts.db, tbl, ["id"], "id")) set.add(String(r.id));
      if (tbl === "users") {
        for (const m of await selectRows(opts.db, "legacy_user_map", ["legacy_users_row_id"], "legacy_user_id")) if (m.legacy_users_row_id) set.add(String(m.legacy_users_row_id));
      }
    }
    targetIds.set(tbl, set);
  }
  const cls = classifyRejects(scope.rows, targetIds, lostByTable);
  const rejectsPer = cls.missing;
  for (const [tbl, ids] of cls.partial) items.push(`INFO ${tbl}: ${ids.size} reject parsial (baris tetap termuat, tidak dihitung sebagai baris hilang)`);
  // Baris target tanpa sumber yang SENGAJA dibuat transform-load (backfill kuota); dibaca dari laporan transform run ini.
  const backfilledBy = new Map<string, number>();
  try {
    const dir = opts.run.p("reports");
    // Run ulang (idempoten) melaporkan backfill 0: ambil nilai TERBESAR di antara semua laporan transform run ini.
    for (const f of fs.readdirSync(dir).filter((x) => /^transform-load-.*\.json$/.test(x))) {
      const rep = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { tables?: Record<string, { notes?: Record<string, number> }> };
      for (const [tbl, v] of Object.entries(rep.tables ?? {})) {
        const n = v.notes?.backfill_dibuat;
        if (typeof n === "number" && n > (backfilledBy.get(tbl) ?? 0)) backfilledBy.set(tbl, n);
      }
    }
  } catch {
    // tanpa laporan transform: tidak ada backfill yang diakui (selisih tetap terlihat)
  }

  for (const t of TABLES) {
    if (t.pg in NOT_MIGRATED_TABLES) {
      items.push(`SKIP ${t.pg}: ${NOT_MIGRATED_TABLES[t.pg]}`);
      continue;
    }
    let source = 0;
    let missing = false;
    for (const s of t.sources) {
      const e = manifest.tables[s];
      if (!e) {
        missing = true;
        flag(`${t.pg}: tabel sumber ${s} tidak ada di manifest`);
        continue;
      }
      source += e.rows;
      const total = manifest.appwriteTotals?.[s];
      if (typeof total === "number" && total !== e.rows) flag(`${t.pg}: manifest rows=${e.rows} != appwriteTotals=${total} (${s})`);
    }
    if (missing) continue;
    const target = await countRows(opts.db, t.pg);
    const rejects = rejectsPer.get(t.pg)?.size ?? 0;
    const merged = lostByTable.get(t.pg)?.size ?? 0;
    let backfilled = backfilledBy.get(t.pg) ?? 0;
    if (t.pg === "wallets") {
      // wallet dibangun dari ledger untuk SEMUA user termigrasi; yang tanpa wallet legacy memakai id `mig_wallet_*` (tanpa sumber).
      backfilled += (await selectRows(opts.db, "wallets", ["id"], "id")).filter((w) => String(w.id).startsWith("mig_wallet_")).length;
    }
    const r = rowCountDiff({ source, target, rejects, merged, backfilled });
    expected[t.pg] = source;
    actual[t.pg] = r.accounted;
    const line = `${t.pg}: sumber=${source} target=${target} rejects=${rejects}${t.dedupBy ? ` gabungan=${merged}` : ""}${backfilled ? ` backfill=${backfilled}` : ""}`;
    if (r.ok) items.push(`OK ${line}`);
    else flag(`${line} selisih=${r.diff}`);
  }

  // Akun Auth: dijelaskan, bukan dilewati.
  {
    const authSource = manifest.authUsers;
    if (authSource === null || authSource === undefined) {
      flag("auth: akun Auth tidak ada di manifest (export --no-auth/--only?)");
    } else {
      const target = await countRows(opts.db, "legacy_user_map");
      const rejSet = rejectsPer.get("auth") ?? new Set<string>();
      const r = rowCountDiff({ source: authSource, target, rejects: rejSet.size, merged: 0 });
      expected.auth = authSource;
      actual.auth = r.accounted;
      const line = `auth (legacy_user_map): sumber=${authSource} target=${target} rejects=${rejSet.size}`;
      if (r.ok) items.push(`OK ${line}`);
      else flag(`${line} selisih=${r.diff}`);

      // Selisih Auth vs users (audit A5): akun Auth tanpa baris users harus sama persis di sumber dan target.
      const authIds = await src.authIds();
      if (!authIds || !src.hasTable("users")) {
        flag("auth: export/auth/users.jsonl atau users.jsonl tidak ada, selisih Auth-users tak bisa dijelaskan");
      } else {
        const profileOwners = new Set<string>();
        for await (const u of src.rows("users")) if (typeof u.userId === "string") profileOwners.add(u.userId);
        const noProfileSource = authIds.filter((a) => !profileOwners.has(a) && !rejSet.has(a)).sort();
        const mapRows = await selectRows(opts.db, "legacy_user_map", ["legacy_user_id", "user_id"], "legacy_user_id");
        const userIds = new Set((await selectRows(opts.db, "users", ["id"], "id")).map((u) => String(u.id)));
        const noProfileTarget = mapRows.filter((m) => !userIds.has(String(m.user_id))).map((m) => String(m.legacy_user_id)).sort();
        const a = new Set(noProfileSource);
        const b = new Set(noProfileTarget);
        const onlySource = noProfileSource.filter((x) => !b.has(x));
        const onlyTarget = noProfileTarget.filter((x) => !a.has(x));
        const head = `auth tanpa baris users: sumber=${noProfileSource.length} target=${noProfileTarget.length}`;
        if (onlySource.length === 0 && onlyTarget.length === 0) {
          items.push(`OK ${head} (selisih Auth - users dijelaskan; ID: ${noProfileSource.join(", ") || "-"})`);
        } else {
          flag(`${head}; hanya-di-sumber: ${onlySource.join(", ") || "-"}; hanya-di-target: ${onlyTarget.join(", ") || "-"}`);
        }
      }
    }
  }

  for (const [t, why] of Object.entries(NO_SOURCE_TABLES)) {
    if (t === "legacy_user_map") {
      items.push(`SKIP ${t}: ${why}`);
      continue;
    }
    items.push(`SKIP ${t}: ${why} (target=${await countRows(opts.db, t)})`);
  }

  const unknown = [...rejectsPer.keys()].filter((k) => k.startsWith("?") || (k !== "auth" && !TABLES.some((t) => t.pg === k)));
  for (const u of unknown) flag(`reject untuk tabel tak dikenal: ${u} (${rejectsPer.get(u)?.size ?? 0} baris)`);

  return {
    id,
    title,
    status: bad === 0 ? "PASS" : "FAIL",
    expected,
    actual,
    detail:
      bad === 0
        ? `Semua tabel cocok: sumber = target + rejects (+ gabungan campaign_briefs). Reject dihitung dari: ${scope.desc}.`
        : `${bad} selisih. Rumus: sumber = target + rejects (+ gabungan campaign_briefs v1+v2). Reject dihitung dari: ${scope.desc}.`,
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// (b) Wallet
// ---------------------------------------------------------------------------------------------

interface WalletLedger {
  wallets: Array<{ id: string; user_id: string; balance: bigint; pending: bigint; ledger: bigint }>;
  ledgerTotalAll: bigint;
  txNoWallet: string[];
  viewDiff: string[];
}

async function loadWalletLedger(ctx: CheckCtx): Promise<WalletLedger> {
  const { db } = ctx.opts;
  if (db.kind === "pg") {
    const w = await db.query<Row>(
      `select w.id::text as id, w.user_id::text as user_id, w.balance::text as balance, w.pending_balance::text as pending, coalesce(l.s, 0)::text as ledger ` +
        `from public.wallets w left join (select t.user_id, sum(private.ledger_direction(t.type) * t.amount) as s from public.transactions t group by t.user_id) l ` +
        `on l.user_id = w.user_id order by w.user_id`,
    );
    const tot = await db.query<Row>(`select coalesce(sum(private.ledger_direction(t.type) * t.amount), 0)::text as s from public.transactions t`);
    const noW = await db.query<Row>(
      `select distinct t.user_id::text as user_id from public.transactions t where not exists (select 1 from public.wallets w where w.user_id = t.user_id) order by 1`,
    );
    const view = await db.query<Row>(`select user_id::text as user_id from public.finance_reconciliation where diff <> 0 order by 1`);
    return {
      wallets: w.map((r) => ({ id: String(r.id), user_id: String(r.user_id), balance: toBig(r.balance), pending: toBig(r.pending), ledger: toBig(r.ledger) })),
      ledgerTotalAll: toBig(tot[0]?.s),
      txNoWallet: noW.map((r) => String(r.user_id)),
      viewDiff: view.map((r) => String(r.user_id)),
    };
  }
  const wallets = await selectRows(db, "wallets", ["id", "user_id", "balance", "pending_balance"], "user_id");
  const tx = await selectRows(db, "transactions", ["user_id", "type", "amount"], "id");
  const perUser = new Map<string, bigint>();
  let total = 0n;
  for (const t of tx) {
    const d = BigInt(ledgerDirection(String(t.type))) * toBig(t.amount);
    perUser.set(String(t.user_id), (perUser.get(String(t.user_id)) ?? 0n) + d);
    total += d;
  }
  const walletIds = new Set(wallets.map((w) => String(w.user_id)));
  const view = await selectRows(db, "finance_reconciliation", ["user_id", "diff"], "user_id");
  return {
    wallets: wallets.map((r) => ({
      id: String(r.id),
      user_id: String(r.user_id),
      balance: toBig(r.balance),
      pending: toBig(r.pending_balance),
      ledger: perUser.get(String(r.user_id)) ?? 0n,
    })),
    ledgerTotalAll: total,
    txNoWallet: [...perUser.keys()].filter((u) => !walletIds.has(u)).sort(),
    viewDiff: view.filter((r) => toBig(r.diff) !== 0n).map((r) => String(r.user_id)).sort(),
  };
}

export async function checkWallet(ctx: CheckCtx): Promise<Check> {
  const id = "b-wallet";
  const title = "Wallet: saldo = Σ ledger berarah (total, per user, view finance_reconciliation)";
  const items: string[] = [];
  let bad = 0;
  const flag = (s: string): void => {
    bad++;
    items.push(s);
  };
  const d = await loadWalletLedger(ctx);
  const balanceTotal = sumBig(d.wallets.map((w) => w.balance));
  const pendingTotal = sumBig(d.wallets.map((w) => w.pending));
  const ledgerWalleted = sumBig(d.wallets.map((w) => w.ledger));

  if (balanceTotal !== d.ledgerTotalAll) flag(`SELISIH total: Σ wallets.balance=${balanceTotal} != Σ ledger berarah=${d.ledgerTotalAll}`);
  const perUser = d.wallets.filter((w) => w.balance !== w.ledger);
  for (const w of perUser) flag(`SELISIH user ${w.user_id}: balance=${w.balance} ledger=${w.ledger} diff=${w.balance - w.ledger}`);
  if (d.viewDiff.length > 0) flag(`SELISIH finance_reconciliation diff<>0: ${d.viewDiff.length} baris (user: ${cap(d.viewDiff, 20).join(", ")})`);
  const perUserIds = perUser.map((w) => w.user_id).sort();
  if (JSON.stringify(perUserIds) !== JSON.stringify([...d.viewDiff].sort())) {
    flag("SELISIH daftar user selisih (hitung sendiri) != finance_reconciliation: view tidak konsisten dengan ledger");
  }
  for (const u of d.txNoWallet) flag(`SELISIH user ${u}: punya transactions tetapi tidak punya wallet`);

  // Sumber (export wallets): total saldo + pending tidak boleh berubah. Wallet yang di-reject tanpa penjelasan = uang hilang = selisih.
  // Pengecualian (keputusan pemilik): wallet legacy yang diberi flag transform (wallet_tanpa_ledger, wallet_selisih_ledger,
  // wallet_ganda, wallet_pending_selisih, ...) dengan alasan yang ada di --allow-reject dikeluarkan dari perbandingan Σ sumber
  // vs target; angkanya ditampilkan sebagai INFO. Konsistensi target (saldo = Σ ledger, view) TIDAK pernah dikecualikan.
  const sc = await scopedRejects(ctx);
  const excluded = new Set<string>();
  for (const r of sc.rows) {
    if (normalizeSourceTable(r.source_table) === "wallets" && isRejectAllowed(sc.allow, "wallets", r.reason)) excluded.add(r.source_id);
  }
  let srcLine = "sumber wallets: tidak ada di export";
  let srcBalance: bigint | null = null;
  if (ctx.src.hasTable("wallets")) {
    let n = 0;
    let b = 0n;
    let p = 0n;
    let xn = 0;
    let xb = 0n;
    let xp = 0n;
    for await (const r of ctx.src.rows("wallets")) {
      if (excluded.has(String(r.$id))) {
        xn++;
        xb += toBig(r.balance);
        xp += toBig(r.pendingBalance);
        continue;
      }
      n++;
      b += toBig(r.balance);
      p += toBig(r.pendingBalance);
    }
    const tw = d.wallets.filter((w) => !excluded.has(w.id));
    const xt = d.wallets.filter((w) => excluded.has(w.id));
    const tb = sumBig(tw.map((w) => w.balance));
    const tp = sumBig(tw.map((w) => w.pending));
    srcBalance = b;
    srcLine = `sumber wallets: n=${n} Σbalance=${b} Σpending=${p}`;
    if (xn > 0) {
      items.push(
        `INFO dikecualikan dari perbandingan (flag wallet diizinkan lewat --allow-reject): ${xn} wallet sumber (Σbalance=${xb} Σpending=${xp}); ` +
          `${xt.length} di target (Σbalance=${sumBig(xt.map((w) => w.balance))})`,
      );
    }
    if (b !== tb) flag(`SELISIH Σ balance sumber=${b} != target=${tb}`);
    if (p !== tp) flag(`SELISIH Σ pending_balance sumber=${p} != target=${tp}`);
    // wallet tanpa sumber (id mig_wallet_*) sengaja dibangun transform untuk user tanpa wallet legacy
    const built = tw.filter((w) => w.id.startsWith("mig_wallet_")).length;
    if (n !== tw.length - built) flag(`SELISIH jumlah wallet sumber=${n} != target=${tw.length - built} (+${built} dibangun tanpa sumber)`);
  } else {
    flag("SELISIH export/tables/wallets.jsonl tidak ada: saldo sumber tak bisa dibandingkan");
  }
  items.unshift(`INFO wallet target=${d.wallets.length} Σbalance=${balanceTotal} Σpending=${pendingTotal} Σledger(wallet)=${ledgerWalleted} Σledger(semua)=${d.ledgerTotalAll}; ${srcLine}`);

  return {
    id,
    title,
    status: bad === 0 ? "PASS" : "FAIL",
    expected: { balanceSumber: srcBalance === null ? "-" : String(srcBalance), ledgerTotal: String(d.ledgerTotalAll), userSelisih: 0, viewDiffBaris: 0, txTanpaWallet: 0 },
    actual: { balanceTarget: String(balanceTotal), ledgerTotal: String(ledgerWalleted), userSelisih: perUser.length, viewDiffBaris: d.viewDiff.length, txTanpaWallet: d.txNoWallet.length },
    detail:
      bad === 0
        ? "Saldo wallet = Σ ledger berarah untuk semua user; view finance_reconciliation kosong; saldo sumber = target."
        : `${bad} selisih saldo (hanya ID user, tanpa data pribadi).`,
    items: cap(items, 120),
  };
}

// ---------------------------------------------------------------------------------------------
// (c)(d)(e) Agregat status sumber vs target
// ---------------------------------------------------------------------------------------------

interface Agg {
  n: number;
  sums: Record<string, bigint>;
}

interface StatusSpec {
  id: string;
  title: string;
  /** Tabel Postgres = ID tabel Appwrite. */
  table: string;
  statuses: string[];
  /** Kolom uang: [nama kolom Appwrite, nama kolom Postgres]. */
  money: Array<[string, string]>;
  /** Alasan bila pg-only? tidak: semua lewat select (REST ok). */
}

async function statusAggregates(ctx: CheckCtx, spec: StatusSpec): Promise<Check> {
  const { id, title } = spec;
  if (!ctx.src.hasTable(spec.table)) return fail(id, title, `export/tables/${spec.table}.jsonl tidak ada: sumber tak bisa dibandingkan`);
  const empty = (): Agg => ({ n: 0, sums: Object.fromEntries(spec.money.map(([, pg]) => [pg, 0n])) });
  const src = new Map<string, Agg>(spec.statuses.map((s) => [s, empty()]));
  for await (const r of ctx.src.rows(spec.table)) {
    const a = src.get(String(r.status));
    if (!a) continue;
    a.n++;
    for (const [aw, pg] of spec.money) a.sums[pg] += toBig(r[aw]);
  }
  const rows = await selectRows(ctx.opts.db, spec.table, ["id", "status", ...spec.money.map(([, pg]) => pg)], "id");
  const tgt = new Map<string, Agg>(spec.statuses.map((s) => [s, empty()]));
  for (const r of rows) {
    const a = tgt.get(String(r.status));
    if (!a) continue;
    a.n++;
    for (const [, pg] of spec.money) a.sums[pg] += toBig(r[pg]);
  }
  const items: string[] = [];
  const expected: Record<string, number | string> = {};
  const actual: Record<string, number | string> = {};
  let bad = 0;
  for (const s of spec.statuses) {
    const a = src.get(s) as Agg;
    const b = tgt.get(s) as Agg;
    expected[`${s}.n`] = a.n;
    actual[`${s}.n`] = b.n;
    let line = `${s}: n sumber=${a.n} target=${b.n}`;
    let ok = a.n === b.n;
    for (const [, pg] of spec.money) {
      expected[`${s}.Σ${pg}`] = String(a.sums[pg]);
      actual[`${s}.Σ${pg}`] = String(b.sums[pg]);
      line += `; Σ${pg} sumber=${a.sums[pg]} target=${b.sums[pg]}`;
      if (a.sums[pg] !== b.sums[pg]) ok = false;
    }
    if (!ok) bad++;
    items.push(`${ok ? "OK" : "SELISIH"} ${line}`);
  }
  return {
    id,
    title,
    status: bad === 0 ? "PASS" : "FAIL",
    expected,
    actual,
    detail: bad === 0 ? "Jumlah dan total sumber = target." : `${bad} status berbeda antara sumber dan target (baris yang di-reject ikut menjadi selisih).`,
    items,
  };
}

export const checkEscrowHeld = (ctx: CheckCtx): Promise<Check> =>
  statusAggregates(ctx, { id: "c-escrow-held", title: "Escrow held: jumlah + total", table: "escrows", statuses: ["held"], money: [["amount", "amount"]] });

export const checkPaymentsPaid = (ctx: CheckCtx): Promise<Check> =>
  statusAggregates(ctx, {
    id: "d-payments-paid",
    title: "Payments paid: jumlah + total",
    table: "payments",
    statuses: ["paid"],
    money: [
      ["amount", "amount"],
      ["total_amount", "total_amount"],
    ],
  });

export const checkWithdrawalsOpen = (ctx: CheckCtx): Promise<Check> =>
  statusAggregates(ctx, {
    id: "e-withdrawals-open",
    title: "Withdrawals requested/processing: jumlah + total",
    table: "withdrawals",
    statuses: ["requested", "processing"],
    money: [["amount", "amount"]],
  });

// ---------------------------------------------------------------------------------------------
// (f) File per bucket
// ---------------------------------------------------------------------------------------------

export async function checkStorageFiles(ctx: CheckCtx): Promise<Check> {
  const id = "f-storage-files";
  const title = "File per bucket: manifest storage = storage.objects + reject";
  if (ctx.opts.db.kind === "rest") return skipUnsupported(id, title, "storage.objects tidak ter-expose lewat PostgREST");
  const sm = ctx.src.storageManifest();
  if (!sm) return fail(id, title, "storage/manifest.json tidak ada di run-dir");
  const objs = await ctx.opts.db.query<Row>(`select bucket_id, count(*)::int as n from storage.objects group by bucket_id order by 1`);
  const target = new Map(objs.map((r) => [String(r.bucket_id), Number(r.n)]));
  const copy = await ctx.src.copyRejected();
  const rejectedPer = new Map<string, number>();
  for (const b of copy.rejected.values()) rejectedPer.set(b, (rejectedPer.get(b) ?? 0) + 1);
  const buckets = new Set<string>([...KNOWN_BUCKETS, ...Object.keys(sm.buckets), ...target.keys()]);
  const items: string[] = [];
  const expected: Record<string, number> = {};
  const actual: Record<string, number> = {};
  let bad = 0;
  if (!sm.complete) {
    bad++;
    items.push("SELISIH storage/manifest.json complete=false: export storage belum lengkap");
  }
  for (const b of [...buckets].sort()) {
    const e = sm.buckets[b];
    const files = e?.files ?? 0;
    const rejected = rejectedPer.get(b) ?? 0;
    const movedOut = copy.moved.filter((m) => m.from === b).length;
    const movedIn = copy.moved.filter((m) => m.to === b).length;
    const exp = files - rejected - movedOut + movedIn;
    const got = target.get(b) ?? 0;
    expected[b] = exp;
    actual[b] = got;
    let line = `${b}: manifest=${files} reject=${rejected} pindah-keluar=${movedOut} pindah-masuk=${movedIn} diharapkan=${exp} storage.objects=${got}`;
    let ok = exp === got;
    if (e && e.appwriteTotal !== e.files) {
      ok = false;
      line += ` (export tidak lengkap: appwriteTotal=${e.appwriteTotal} files=${e.files})`;
    }
    if (!ok) bad++;
    items.push(`${ok ? "OK" : "SELISIH"} ${line}`);
  }
  const src = copy.sources.length > 0 ? copy.sources.join(", ") : "tidak ada berkas reject/path-map";
  return {
    id,
    title,
    status: bad === 0 ? "PASS" : "FAIL",
    expected,
    actual,
    detail: bad === 0 ? `Jumlah file per bucket cocok. Reject dibaca dari: ${src}.` : `${bad} bucket berbeda. Reject dibaca dari: ${src}.`,
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// (g) URL
// ---------------------------------------------------------------------------------------------

interface UrlCell {
  table: string;
  col: string;
  rowId: string;
  value: string;
  freeText: boolean;
}

export async function checkUrls(ctx: CheckCtx): Promise<Check> {
  const id = "g-urls";
  const title = "URL: semua kolom URL resolve HEAD 200 dan tanpa sisa pola Appwrite lama";
  const { opts } = ctx;
  const log = opts.log ?? ((): void => undefined);
  const items: string[] = [];
  const cells: UrlCell[] = [];
  const oldFlags: string[] = [];
  for (const c of URL_COLUMNS) {
    const rows = await selectRows(opts.db, c.table, ["id", c.col], "id");
    for (const r of rows) {
      const v = r[c.col];
      if (typeof v === "string" && v.trim() !== "") cells.push({ table: c.table, col: c.col, rowId: String(r.id), value: v, freeText: Boolean(c.freeText) });
    }
    if (opts.db.kind === "pg") {
      // Sisa pola lama lewat SQL (OLD_URL_SQL_PATTERN); hasilnya digabung dengan regex JS di bawah.
      const hits = await opts.db.query<Row>(`select id::text as id from public.${ident(c.table)} where ${ident(c.col)} ~ $1 order by 1`, [OLD_URL_SQL_PATTERN]);
      for (const h of hits) oldFlags.push(`${c.table}.${c.col} ${String(h.id)}`);
    }
  }

  const stats = { checked: 0, ok: 0, external: 0, text: 0, privateTotal: 0, privateOk: 0, old: 0 };
  const failures: string[] = [];
  let headFail = 0;
  let privateMissing = 0;
  const oldSet = new Set(oldFlags);
  const publicCells: Array<{ cell: UrlCell; url: string }> = [];
  const privateCells: Array<{ cell: UrlCell; userFileId: string }> = [];
  for (const cell of cells) {
    const cls = classifyUrl(cell.value, { allowedHosts: opts.allowedHosts, freeText: cell.freeText });
    if (cls.kind === "old") oldSet.add(`${cell.table}.${cell.col} ${cell.rowId}`);
    else if (cls.kind === "public") publicCells.push({ cell, url: cls.url });
    else if (cls.kind === "private") privateCells.push({ cell, userFileId: cls.userFileId });
    else if (cls.kind === "external") stats.external++;
    else stats.text++;
  }
  stats.old = oldSet.size;
  for (const o of [...oldSet].sort()) failures.push(`SELISIH ${o}: sisa pola URL Appwrite lama`);

  // Publik: HEAD langsung.
  const headOpts = { fetch: opts.fetch, concurrency: opts.headConcurrency ?? 4, timeoutMs: opts.headTimeoutMs ?? 10_000, retries: opts.headRetries ?? 1 };
  const res = await headAll(publicCells.map((p) => p.url), headOpts);
  for (const p of publicCells) {
    stats.checked++;
    const r = res.get(p.url);
    log({ event: "url-head", table: `${p.cell.table}.${p.cell.col}`, id: p.cell.rowId, count: r?.status ?? 0 });
    if (isOk(r)) stats.ok++;
    else {
      headFail++;
      failures.push(`SELISIH ${p.cell.table}.${p.cell.col} ${p.cell.rowId}: HEAD ${describeHead(r)}`);
    }
  }

  // Privat: keberadaan baris user_files; HEAD via signed URL service role hanya bila RECONCILE_SIGNED_CHECK=1.
  let privateNote = "";
  if (privateCells.length > 0) {
    const files = await selectRows(opts.db, "user_files", ["id", "user_id", "bucket_id", "storage_file_id"], "id");
    const byId = new Map(files.map((f) => [String(f.id), f]));
    const signedTargets: Array<{ cell: UrlCell; url: string }> = [];
    for (const p of privateCells) {
      stats.privateTotal++;
      const f = byId.get(p.userFileId);
      if (!f) {
        privateMissing++;
        failures.push(`SELISIH ${p.cell.table}.${p.cell.col} ${p.cell.rowId}: baris user_files ${p.userFileId} tidak ada`);
        continue;
      }
      if (!opts.signedCheck) {
        stats.privateOk++;
        continue;
      }
      if (!opts.signUrl) throw new Error("RECONCILE_SIGNED_CHECK=1 butuh signUrl (klien service role)");
      const signed = await opts.signUrl(String(f.bucket_id), String(f.user_id), String(f.storage_file_id));
      if (!signed) {
        privateMissing++;
        failures.push(`SELISIH ${p.cell.table}.${p.cell.col} ${p.cell.rowId}: objek privat tidak ditemukan di Storage`);
      } else signedTargets.push({ cell: p.cell, url: signed });
    }
    if (opts.signedCheck) {
      const sres = await headAll(signedTargets.map((s) => s.url), headOpts);
      for (const s of signedTargets) {
        const r = sres.get(s.url);
        log({ event: "url-head-private", table: `${s.cell.table}.${s.cell.col}`, id: s.cell.rowId, count: r?.status ?? 0 });
        if (isOk(r)) stats.privateOk++;
        else {
          headFail++;
          failures.push(`SELISIH ${s.cell.table}.${s.cell.col} ${s.cell.rowId}: HEAD signed ${describeHead(r)}`);
        }
      }
      privateNote = `privat: ${stats.privateOk}/${stats.privateTotal} lolos HEAD lewat signed URL service role`;
    } else {
      privateNote = `privat: ${stats.privateOk}/${stats.privateTotal} hanya diverifikasi keberadaan baris user_files (HEAD signed tidak dijalankan; set RECONCILE_SIGNED_CHECK=1)`;
    }
  }

  items.push(...cap(failures, 100));
  items.push(
    `INFO kolom URL terisi=${cells.length} publik di-HEAD=${stats.checked} lolos=${stats.ok} eksternal dilewati=${stats.external} teks-bukan-URL=${stats.text} pola-lama=${stats.old}`,
  );
  const status: CheckStatus = failures.length === 0 ? "PASS" : "FAIL";
  return {
    id,
    title,
    status,
    expected: { headGagal: 0, polaLama: 0, privatTanpaBaris: 0 },
    actual: {
      headGagal: headFail,
      polaLama: stats.old,
      privatTanpaBaris: privateMissing,
    },
    detail: `${stats.ok}/${stats.checked} URL publik lolos HEAD 2xx; ${stats.external} URL eksternal dilewati (dihitung); ${privateNote || "tidak ada URL privat"}.`,
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// (h) Relasi yatim
// ---------------------------------------------------------------------------------------------

export async function checkOrphans(ctx: CheckCtx): Promise<Check> {
  const id = "h-orphans";
  const title = "Relasi yatim: 50 relasi audit + ledger polimorfik + user_files->storage = 0";
  if (ctx.opts.db.kind === "rest") return skipUnsupported(id, title, "anti-join antar tabel butuh SQL");
  const items: string[] = [];
  let total = 0;
  let bad = 0;
  let relations = 0;
  const run = async (label: string, sql: string): Promise<void> => {
    relations++;
    const r = (await ctx.opts.db.query<Row>(sql))[0] ?? {};
    const n = Number(r.n ?? 0);
    if (n > 0) {
      bad++;
      total += n;
      items.push(`SELISIH ${label}: ${n} yatim (ID: ${cap(((r.ids as string[] | null) ?? []).map(String), 10).join(", ")})`);
    }
  };
  for (const r of ORPHAN_RELATIONS) await run(`${r.id} ${r.table}.${r.col} -> ${r.refSchema === "auth" ? "auth.users" : r.ref}`, orphanSql(r));
  await run("transactions.reference_id -> tabel menurut reference_type", LEDGER_ORPHAN_SQL);
  await run("user_files -> storage.objects", USER_FILES_STORAGE_ORPHAN_SQL);
  return {
    id,
    title,
    status: bad === 0 ? "PASS" : "FAIL",
    expected: { yatim: 0, relasi: ORPHAN_RELATIONS.length + 2 },
    actual: { yatim: total, relasi: relations },
    detail: bad === 0 ? `${relations} relasi diperiksa (${ORPHAN_RELATIONS.length} REL audit + 2), 0 yatim.` : `${bad} relasi punya yatim (total ${total}).`,
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// (i) Pra-flight cutover
// ---------------------------------------------------------------------------------------------

export async function checkCutoverPreflight(ctx: CheckCtx): Promise<Check> {
  const id = "i-cutover-preflight";
  const title = ctx.opts.cutover ? "Pra-flight cutover: tanpa item transisi (mode --cutover)" : "Pra-flight cutover: item transisi (peringatan; FAIL di mode --cutover)";
  const probes: Array<{ table: string; status: string; label: string }> = [
    { table: "withdrawals", status: "processing", label: "withdrawal processing" },
    { table: "escrows", status: "releasing", label: "escrow releasing (status transisi)" },
    { table: "payments", status: "pending", label: "payment pending" },
    { table: "transactions", status: "processing", label: "ledger processing" },
  ];
  const items: string[] = [];
  const actual: Record<string, number> = {};
  const expected: Record<string, number> = {};
  let total = 0;
  for (const p of probes) {
    const rows = await selectRows(ctx.opts.db, p.table, ["id", "status"], "id");
    const ids = rows.filter((r) => r.status === p.status).map((r) => String(r.id));
    actual[`${p.table}.${p.status}`] = ids.length;
    expected[`${p.table}.${p.status}`] = 0;
    total += ids.length;
    if (ids.length > 0) items.push(`${ctx.opts.cutover ? "SELISIH" : "PERINGATAN"} ${p.label}: ${ids.length} (ID: ${cap(ids, 20).join(", ")})`);
  }
  const status: CheckStatus = total === 0 ? "PASS" : ctx.opts.cutover ? "FAIL" : "WARN";
  return {
    id,
    title,
    status,
    expected,
    actual,
    detail:
      total === 0
        ? "Tidak ada withdrawal processing, escrow releasing, payment pending, atau ledger processing."
        : `${total} item transisi. ${ctx.opts.cutover ? "Selesaikan dulu sebelum cutover." : "Hanya peringatan (bukan mode --cutover)."}`,
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// (j) migration_rejects
// ---------------------------------------------------------------------------------------------

export async function checkRejects(ctx: CheckCtx): Promise<Check> {
  const id = "j-rejects";
  const title = "migration_rejects: semua reject dijelaskan lewat --allow-reject";
  const scope = await scopedRejects(ctx);
  const allow = scope.allow;
  const groups = groupRejects(scope.rows);
  const items: string[] = [];
  let unexplained = 0;
  // Mode cutover: tidak boleh ada wildcard (`tabel:*` / `*`) di --allow-reject; tiap alasan wajib disebut eksplisit.
  const wild = ctx.opts.cutover ? wildcardAllows(allow) : [];
  for (const w of wild) items.push(`TAK-TERJELASKAN wildcard --allow-reject ${w.table}:${w.reason} ditolak di mode --cutover`);
  let total = 0;
  for (const g of groups) {
    total += g.count;
    const ok = isRejectAllowed(allow, g.table, g.reason);
    if (!ok) unexplained += g.count;
    items.push(`${ok ? "DIIZINKAN" : "TAK-TERJELASKAN"} ${g.table} | ${redact(g.reason)} | n=${g.count} | ID: ${cap(g.ids, 10).join(", ")}`);
  }
  return {
    id,
    title,
    status: unexplained === 0 && wild.length === 0 ? "PASS" : "FAIL",
    expected: { takTerjelaskan: 0, wildcardCutover: 0 },
    actual: { takTerjelaskan: unexplained, totalReject: total, wildcardCutover: wild.length },
    detail:
      wild.length > 0
        ? `FAIL: --allow-reject berisi wildcard (${wild.map((w) => `${w.table}:${w.reason}`).join(", ")}) di mode --cutover. Sebutkan tiap tabel:alasan secara eksplisit.`
        : total === 0
        ? `Tidak ada reject (${scope.desc}).`
        : `${total} reject (${scope.desc}); ${unexplained} tak terjelaskan. Izinkan lewat --allow-reject tabel:alasan bila memang wajar.`,
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// (k) Kesehatan
// ---------------------------------------------------------------------------------------------

export async function checkHealth(ctx: CheckCtx): Promise<Check> {
  const id = "k-health";
  const title = "Kesehatan skema: 35 tabel public, 8 bucket";
  const { db } = ctx.opts;
  const items: string[] = [];
  let bad = 0;
  let unsupported = 0;
  const actual: Record<string, number> = {};
  const expected: Record<string, number> = { tabelPublic: 35, bucket: 8 };
  if (db.kind === "pg") {
    const t = await db.query<Row>(`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`);
    actual.tabelPublic = Number(t[0]?.n ?? 0);
    const b = await db.query<Row>(`select id from storage.buckets order by id`);
    const ids = b.map((r) => String(r.id));
    actual.bucket = ids.length;
    const missing = KNOWN_BUCKETS.filter((k) => !ids.includes(k));
    if (missing.length > 0) {
      bad++;
      items.push(`SELISIH bucket hilang: ${missing.join(", ")}`);
    }
  } else {
    unsupported++;
    items.push("SKIPPED jumlah tabel public (butuh information_schema; tidak ada lewat REST)");
    if (db.rest?.listBuckets) {
      const ids = await db.rest.listBuckets();
      actual.bucket = ids.length;
      const missing = KNOWN_BUCKETS.filter((k) => !ids.includes(k));
      if (missing.length > 0) {
        bad++;
        items.push(`SELISIH bucket hilang: ${missing.join(", ")}`);
      }
    } else {
      unsupported++;
      items.push("SKIPPED jumlah bucket (listBuckets tidak tersedia)");
    }
  }
  if (actual.tabelPublic !== undefined && actual.tabelPublic !== 35) {
    bad++;
    items.push(`SELISIH tabel public=${actual.tabelPublic}, diharapkan 35`);
  }
  if (actual.bucket !== undefined && actual.bucket !== 8) {
    bad++;
    items.push(`SELISIH bucket=${actual.bucket}, diharapkan 8`);
  }
  const status: CheckStatus = bad > 0 ? "FAIL" : unsupported > 0 ? "SKIP" : "PASS";
  return {
    id,
    title,
    status,
    countsAsWarn: status === "SKIP",
    expected,
    actual,
    detail: bad > 0 ? `${bad} penyimpangan skema.` : unsupported > 0 ? "Sebagian cek tak bisa lewat REST (dihitung WARN)." : "35 tabel public dan 8 bucket sesuai.",
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------------------------

type CheckFn = (ctx: CheckCtx) => Promise<Check>;

export const CHECKS: ReadonlyArray<{ id: string; title: string; run: CheckFn }> = [
  { id: "a-rows", title: "Baris per tabel", run: checkRows },
  { id: "b-wallet", title: "Wallet", run: checkWallet },
  { id: "c-escrow-held", title: "Escrow held", run: checkEscrowHeld },
  { id: "d-payments-paid", title: "Payments paid", run: checkPaymentsPaid },
  { id: "e-withdrawals-open", title: "Withdrawals open", run: checkWithdrawalsOpen },
  { id: "f-storage-files", title: "File per bucket", run: checkStorageFiles },
  { id: "g-urls", title: "URL", run: checkUrls },
  { id: "h-orphans", title: "Relasi yatim", run: checkOrphans },
  { id: "i-cutover-preflight", title: "Pra-flight cutover", run: checkCutoverPreflight },
  { id: "j-rejects", title: "migration_rejects", run: checkRejects },
  { id: "k-health", title: "Kesehatan", run: checkHealth },
  { id: "l-content", title: "Konten kolom kunci + A1/A4", run: checkContent },
];

/** Jalankan cek terpilih berurutan. Error di dalam cek = FAIL (gagal tertutup); pesan diredaksi. */
export async function runChecks(ctx: CheckCtx): Promise<Check[]> {
  const out: Check[] = [];
  const log = ctx.opts.log ?? ((): void => undefined);
  for (const c of CHECKS) {
    if (!selected(ctx.opts.only, c.id)) continue;
    const t0 = Date.now();
    let res: Check;
    try {
      res = await c.run(ctx);
    } catch (err) {
      const unsupported = err instanceof RestUnsupportedError;
      const msg = redact(((err as Error).message ?? String(err)).slice(0, 300));
      res = unsupported
        ? skipUnsupported(c.id, c.title, msg)
        : fail(c.id, c.title, `Error saat menjalankan cek (gagal tertutup): ${(err as Error).name}: ${msg}`);
    }
    res.ms = Date.now() - t0;
    log({ event: `check-${res.status.toLowerCase()}`, reason: c.id, ms: res.ms });
    out.push(res);
  }
  return out;
}

