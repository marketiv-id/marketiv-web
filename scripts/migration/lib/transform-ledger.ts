/**
 * Ledger & wallet (logika MURNI): aturan keputusan untuk ledger legacy dan pembangunan wallet dari ledger.
 *
 * PRINSIP: saldo wallet TIDAK pernah disalin dari kolom Appwrite. Saldo = Σ ledger berarah
 * (`private.ledger_direction(type)` × amount, SEMUA status dijumlahkan), persis seperti view
 * `finance_reconciliation` (migration 0025). Wallet dibuat SETELAH transactions termuat.
 * Wallet legacy yang bersaldo tanpa ledger tidak boleh menciptakan saldo: itu akar selisih M-012.
 *
 * ---------------------------------------------------------------------------
 * TABEL KEPUTUSAN ledger legacy
 * ---------------------------------------------------------------------------
 * Asal-usul reward di Appwrite (00_BACKEND/functions/{calculate-campaign-reward,mature-pending-balance}):
 *   - kode lama   : reward langsung ke `balance`, ledger status `matured`.
 *   - kode terlama: reward ke `pendingBalance`, ledger status `completed`; cron 7 hari memindahkan
 *                   ke `balance`, membuat baris `mature` (reference_type=transaction,
 *                   reference_id = id baris release) dan menandai release `matured`.
 * Di skema baru `release`, `refund`, `withdrawal_reversal`, `mature` berarah +1 dan `withdrawal` -1 pada view,
 * SEMUA status dijumlahkan view, dan tidak ada `pending_balance` yang ditulis siapa pun. Karena itu hanya baris
 * yang SUDAH menggerakkan uang di sistem lama yang boleh dimuat. Prinsip: ledger target harus menghasilkan
 * saldo yang sama dengan uang yang benar-benar sudah bergerak; yang meragukan ditolak (bukan dihitung).
 *
 *  #  | baris legacy                                              | keputusan                                         | alasan reject (migration_rejects)
 *  ---+-----------------------------------------------------------+---------------------------------------------------+------------------------------
 *  L1 | release/campaign_submission `matured`, tanpa baris mature | MUAT apa adanya (+amount ke saldo)                | -
 *  L2 | release (matured, atau completed) + mature `completed`    | MUAT release; baris mature TIDAK dimuat           | mature_digabung_ke_release
 *     |   yang menautnya                                          | (kalau keduanya dimuat saldo terhitung 2x)        |
 *  L3 | release `completed`/`pending`/`processing` tanpa mature   | TIDAK dimuat, TIDAK ada saldo: reward belum        | reward_pending_belum_matang
 *     |   `completed` (reward legacy yang belum matang)           | matang; butuh keputusan pemilik (aturan paling    |
 *     |                                                           | aman: tidak membuat uang lebih awal)              |
 *  L4 | release/campaign_submission `failed`                      | TIDAK dimuat (dana tidak pernah pindah)           | reward_gagal_tidak_dimigrasi
 *  L5 | mature `pending` (sedang berjalan, ambigu)                | TIDAK dimuat                                      | mature_pending_ambigu
 *  L6 | mature `completed` tanpa release di sumber (yatim),       | MUAT (+amount; satu-satunya bukti kredit) + note  | -   (note mature_tanpa_release_dimuat)
 *     |   referensi valid                                         |                                                   |
 *  L6b| mature `completed` yang release-nya ada tapi tidak          | TIDAK dimuat (jangan menebak)                     | mature_release_tidak_konsisten
 *     |   menyerapnya (mis. release `failed`)                      |                                                   |
 *  L6c| mature `completed` TANPA referensi valid (referenceType    | TIDAK dimuat: kemungkinan itu pemindahan dari     | mature_ambigu_tanpa_referensi
 *     |   transaction/campaign_submission + referenceId) padahal  | release yang sama; memuatnya = kredit ganda       |
 *     |   user itu punya release reward yang dimuat               |                                                   |
 *  L7 | mature berstatus lain (failed/matured/tak dikenal)        | TIDAK dimuat                                      | mature_status_tidak_dikenal
 *  L8 | pasangan (reference_type, reference_id, type) ganda        | yang terawal ($createdAt,$id) menang; sisanya      | unique_violation:transactions_reference_type_reference_id_type_key
 *     |   (race calculate-campaign-reward). Dijalankan SESUDAH    | ditolak. Hanya baris yang lolos konversi/validasi |
 *     |   konversi/validasi user (lib/transform-plan.ts), supaya  | yang ikut berebut triple; baris yang akan        |
 *     |   baris sah tidak ikut ter-drop oleh baris yang ditolak.  | ditolak tidak "menang".                           |
 *  L9a| kredit non-reward (release/escrow, refund,                 | TIDAK dimuat: uang belum bergerak (ledger-dulu    | kredit_belum_selesai
 *     |   withdrawal_reversal) berstatus failed/pending/          | di fungsi lama, saldo baru menyusul)              |
 *     |   processing                                              |                                                   |
 *  L9b| withdrawal `failed` DENGAN withdrawal_reversal selesai     | MUAT keduanya (debit + kredit = net 0)            | -
 *     |   (completed/matured) untuk referensi yang sama           |                                                   |
 *  L9c| withdrawal `failed` TANPA reversal selesai                 | TIDAK dimuat: uang tidak pernah keluar, jadi      | withdrawal_gagal_tanpa_reversal
 *     |                                                           | debit tidak boleh mengurangi saldo                |
 *  L9d| semua type lain (payment, fee, kredit/withdrawal berstatus | MUAT apa adanya; semua status ikut dijumlahkan    | -
 *     |   selesai atau pending/processing untuk withdrawal)        | (sama dengan view). Withdrawal pending/processing |
 *     |                                                           | = debit sudah diambil saat permintaan.            |
 *
 * pending_balance: kolom ini hanya dibaca UI (`pendingPayouts`, migration 0016/0030); ledger/RPC baru tidak
 * pernah menulisnya. Aturan: wallet baru SELALU pending_balance = 0. Reward pending legacy (L3) tidak hilang
 * diam-diam: tercatat sebagai reject `reward_pending_belum_matang` sehingga operator harus memutuskan
 * (mis. mature manual lewat RPC) atau mengizinkannya lewat `--allow-reject`.
 *
 * Wallet legacy dibandingkan dengan hasil ledger dan menghasilkan flag (bukan saldo):
 *   wallet_tanpa_ledger  : saldo/pending legacy > 0 tetapi user tidak punya ledger sama sekali
 *   wallet_selisih_ledger: saldo legacy != Σ ledger termuat
 *   wallet_pending_selisih: pending legacy != Σ reward pending (L3)
 *   wallet_user_tanpa_baris_users : wallet legacy milik akun tanpa baris users (A5): tidak dimuat; field bersaldo di detail;
 *   wallet_ganda         : lebih dari satu wallet legacy untuk satu user (yang terawal dipakai sebagai pembanding);
 *                          detail.field = `user_id` (+`balance`/`pending` bila wallet kedua bersaldo)
 */
import type { Row } from "./types.ts";

export type LedgerDirection = 1 | -1 | 0;

/** Sama dengan `private.ledger_direction(text)` (migration 0025). Diuji terhadap fungsi SQL di uji integrasi. */
export function ledgerDirection(type: string): LedgerDirection {
  switch (type) {
    case "release":
    case "refund":
    case "withdrawal_reversal":
    case "mature":
      return 1;
    case "withdrawal":
      return -1;
    default:
      return 0;
  }
}

export interface LedgerDecision {
  action: "keep" | "drop";
  /** Alasan reject (action=drop). */
  reason?: string;
  /** Catatan non-fatal untuk baris yang dimuat. */
  note?: string;
}

export interface LedgerPlan {
  /** $id baris → keputusan. */
  decisions: Map<string, LedgerDecision>;
  /** ID Auth legacy → Σ reward pending (L3). */
  pendingRewardByLegacyUser: Map<string, number>;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v == null ? "" : String(v));
const low = (v: unknown): string => str(v).toLowerCase();
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

/** Urut deterministik: ($createdAt, $id). */
export function byCreatedThenId(a: Row, b: Row): number {
  const ca = str(a.$createdAt);
  const cb = str(b.$createdAt);
  if (ca !== cb) return ca < cb ? -1 : 1;
  const ia = str(a.$id);
  const ib = str(b.$id);
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

export const REASON_UNIQUE_TX = "unique_violation:transactions_reference_type_reference_id_type_key";

/**
 * Kunci L8: (reference_type, reference_id, type) lowercase; null bila ada bagian kosong (NULL tidak bentrok di unique
 * Postgres). Dipakai lib/transform-plan.ts SETELAH baris lolos konversi/validasi.
 */
export function ledgerDedupeKey(r: Row): string | null {
  const refType = low(r.referenceType);
  const refId = str(r.referenceId);
  const type = low(r.type);
  if (!refType || !refId || !type) return null;
  return `${refType}\u0000${refId}\u0000${type}`;
}

/** Terapkan tabel keputusan L1..L7 dan L9 pada seluruh baris `transactions` sumber (L8: lihat ledgerDedupeKey). */
export function planLedger(rows: Row[]): LedgerPlan {
  const sorted = [...rows].sort(byCreatedThenId);
  const decisions = new Map<string, LedgerDecision>();
  const pending = new Map<string, number>();

  // Indeks baris mature menurut release yang ditautnya (referenceType=transaction & referenceId=$id release,
  // atau — toleran — referenceType=campaign_submission & referenceId = id submission yang sama).
  const matureByTxId = new Map<string, Row[]>();
  const matureBySubmission = new Map<string, Row[]>();
  for (const r of sorted) {
    if (low(r.type) !== "mature") continue;
    const refType = low(r.referenceType);
    const refId = str(r.referenceId);
    const idx = refType === "transaction" ? matureByTxId : refType === "campaign_submission" ? matureBySubmission : null;
    if (!idx || !refId) continue;
    const list = idx.get(refId) ?? [];
    list.push(r);
    idx.set(refId, list);
  }
  const linkedMatures = (release: Row): Row[] => [
    ...(matureByTxId.get(str(release.$id)) ?? []),
    ...(matureBySubmission.get(str(release.referenceId)) ?? []),
  ];

  const releaseIds = new Set<string>();
  const absorbedMatures = new Set<string>(); // mature completed yang menempel ke release (L2)
  const rewardRows = sorted.filter((r) => low(r.type) === "release" && low(r.referenceType) === "campaign_submission");
  for (const r of rewardRows) releaseIds.add(str(r.$id));

  for (const r of rewardRows) {
    const id = str(r.$id);
    const status = low(r.status);
    const completedMature = linkedMatures(r).filter((m) => low(m.status) === "completed");
    if (completedMature.length > 0 && (status === "matured" || status === "completed" || status === "pending" || status === "processing")) {
      // L2: reward sudah dipindah ke saldo oleh cron; release dimuat, mature-nya digabung.
      decisions.set(id, { action: "keep" });
      for (const m of completedMature) absorbedMatures.add(str(m.$id));
    } else if (status === "matured") {
      decisions.set(id, { action: "keep" }); // L1
    } else if (status === "completed" || status === "pending" || status === "processing") {
      decisions.set(id, { action: "drop", reason: "reward_pending_belum_matang" }); // L3
      const u = str(r.userId);
      pending.set(u, (pending.get(u) ?? 0) + num(r.amount));
    } else if (status === "failed") {
      decisions.set(id, { action: "drop", reason: "reward_gagal_tidak_dimigrasi" }); // L4
    } else {
      // status tak dikenal: biarkan CHECK DB yang menolak (reason dari DB)
      decisions.set(id, { action: "keep" });
    }
  }

  // User yang punya release reward yang dimuat (L1/L2): bahan L6c.
  const rewardUsers = new Set<string>();
  for (const r of rewardRows) if (decisions.get(str(r.$id))?.action === "keep") rewardUsers.add(str(r.userId));

  for (const r of sorted) {
    if (low(r.type) !== "mature") continue;
    const id = str(r.$id);
    const status = low(r.status);
    if (absorbedMatures.has(id)) {
      decisions.set(id, { action: "drop", reason: "mature_digabung_ke_release" }); // L2
    } else if (status === "pending") {
      decisions.set(id, { action: "drop", reason: "mature_pending_ambigu" }); // L5
    } else if (status === "completed") {
      // L6: tidak ada release di sumber yang menautnya.
      const refType = low(r.referenceType);
      const refId = str(r.referenceId);
      const validRef = (refType === "transaction" || refType === "campaign_submission") && refId !== "";
      const hasRelease =
        (refType === "transaction" && releaseIds.has(refId)) ||
        (refType === "campaign_submission" && rewardRows.some((x) => str(x.referenceId) === refId));
      if (!validRef && rewardUsers.has(str(r.userId))) {
        // L6c: tanpa referensi tidak bisa dipastikan ini bukan pemindahan dari release yang sudah dimuat → kredit ganda.
        decisions.set(id, { action: "drop", reason: "mature_ambigu_tanpa_referensi" });
      } else {
        // Release-nya ada tetapi tidak menyerap mature ini (mis. release `failed`): tidak konsisten, jangan menebak.
        decisions.set(id, hasRelease ? { action: "drop", reason: "mature_release_tidak_konsisten" } : { action: "keep", note: "mature_tanpa_release_dimuat" });
      }
    } else {
      decisions.set(id, { action: "drop", reason: "mature_status_tidak_dikenal" }); // L7
    }
  }

  // L9: kredit non-reward yang belum menggerakkan uang, dan withdrawal gagal tanpa pasangan reversal.
  const doneStatus = (st: string): boolean => st === "completed" || st === "matured";
  const reversalDone = new Set<string>(); // `${refType}\0${refId}` reversal yang SELESAI
  for (const r of sorted) {
    if (low(r.type) === "withdrawal_reversal" && doneStatus(low(r.status))) reversalDone.add(`${low(r.referenceType)}\u0000${str(r.referenceId)}`);
  }
  for (const r of sorted) {
    const id = str(r.$id);
    if (decisions.has(id)) continue;
    const type = low(r.type);
    const status = low(r.status);
    const notMoved = status === "failed" || status === "pending" || status === "processing";
    if ((type === "release" || type === "refund" || type === "withdrawal_reversal") && notMoved) {
      decisions.set(id, { action: "drop", reason: "kredit_belum_selesai" }); // L9a
    } else if (type === "withdrawal" && status === "failed") {
      const paired = reversalDone.has(`${low(r.referenceType)}\u0000${str(r.referenceId)}`);
      decisions.set(id, paired ? { action: "keep" } : { action: "drop", reason: "withdrawal_gagal_tanpa_reversal" }); // L9b / L9c
    } else {
      decisions.set(id, { action: "keep" }); // L9d
    }
  }

  return { decisions, pendingRewardByLegacyUser: pending };
}

// ---------------------------------------------------------------------------
// Wallet dari ledger
// ---------------------------------------------------------------------------
export interface LedgerRowLite {
  /** uuid user. */
  userId: string;
  type: string;
  amount: number;
}

export interface LedgerTotals {
  balance: number;
  count: number;
}

/** Σ ledger berarah per user (SEMUA status), identik dengan view finance_reconciliation. */
export function computeLedgerTotals(rows: Iterable<LedgerRowLite>): Map<string, LedgerTotals> {
  const out = new Map<string, LedgerTotals>();
  for (const r of rows) {
    const cur = out.get(r.userId) ?? { balance: 0, count: 0 };
    cur.balance += ledgerDirection(r.type) * r.amount;
    cur.count += 1;
    out.set(r.userId, cur);
  }
  return out;
}

export interface LegacyWallet {
  /** $id wallet Appwrite. */
  id: string;
  /** ID Auth legacy pemilik. */
  legacyUserId: string;
  /** uuid hasil legacy_user_map (null bila tak dikenal). */
  userId: string | null;
  balance: number;
  pending: number;
  /** Urutan deterministik untuk menentukan wallet ganda. */
  createdAt: string;
}

export interface WalletFlag {
  sourceId: string;
  reason: string;
  /** Hanya NAMA field/kategori; tanpa angka. */
  detail: Record<string, string>;
}

export interface WalletRow {
  id: string;
  user_id: string;
  balance: number;
  pending_balance: number;
}

export interface WalletPlan {
  /** Satu baris per user termigrasi: saldo = ledger, pending_balance = 0. */
  rows: WalletRow[];
  flags: WalletFlag[];
}

export interface BuildWalletsInput {
  /** uuid semua user termigrasi (ada di public.users hasil muat). */
  userIds: string[];
  legacyWallets: LegacyWallet[];
  ledger: Map<string, LedgerTotals>;
  /** uuid user → Σ reward pending (L3). */
  pendingRewardByUser: Map<string, number>;
}

/** ID wallet: pakai $id legacy bila ada (jejak), kalau tidak deterministik dari uuid user. */
export function walletId(userId: string, legacyId?: string): string {
  return legacyId ?? `mig_wallet_${userId.replaceAll("-", "")}`;
}

export function buildWallets(input: BuildWalletsInput): WalletPlan {
  const legacyByUser = new Map<string, LegacyWallet>();
  const flags: WalletFlag[] = [];
  const ordered = [...input.legacyWallets].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
  for (const w of ordered) {
    if (!w.userId) continue; // user tak dikenal ditolak oleh konversi baris, bukan di sini
    if (legacyByUser.has(w.userId)) {
      // Wallet kedua tidak dimuat, tapi saldonya ikut dibandingkan: wallet ganda yang bersaldo = uang yang tidak
      // terbawa. Detail hanya memuat NAMA field (tanpa angka).
      const money = [w.balance !== 0 ? "balance" : "", w.pending !== 0 ? "pending" : ""].filter(Boolean);
      flags.push({ sourceId: w.id, reason: "wallet_ganda", detail: { field: ["user_id", ...money].join("+") } });
      continue;
    }
    legacyByUser.set(w.userId, w);
  }

  // Wallet legacy milik akun yang TIDAK punya baris public.users (mis. A5: akun Auth tanpa baris users): tidak bisa dimuat
  // (FK wallets.user_id -> users). Jangan hilang diam-diam: flag; detail hanya nama field yang bersaldo.
  const loadedUsers = new Set(input.userIds);
  for (const [uid, w] of legacyByUser) {
    if (loadedUsers.has(uid)) continue;
    const money = [w.balance !== 0 ? "balance" : "", w.pending !== 0 ? "pending" : ""].filter(Boolean);
    flags.push({ sourceId: w.id, reason: "wallet_user_tanpa_baris_users", detail: { field: ["user_id", ...money].join("+") } });
  }

  const rows: WalletRow[] = [];
  for (const userId of [...new Set(input.userIds)].sort()) {
    const totals = input.ledger.get(userId) ?? { balance: 0, count: 0 };
    const legacy = legacyByUser.get(userId);
    const pendingRewards = input.pendingRewardByUser.get(userId) ?? 0;
    rows.push({ id: walletId(userId, legacy?.id), user_id: userId, balance: totals.balance, pending_balance: 0 });
    if (!legacy) continue;
    const hasLedger = totals.count > 0 || pendingRewards > 0;
    if (!hasLedger && (legacy.balance !== 0 || legacy.pending !== 0)) {
      const field = legacy.balance !== 0 && legacy.pending !== 0 ? "balance+pending" : legacy.balance !== 0 ? "balance" : "pending";
      flags.push({ sourceId: legacy.id, reason: "wallet_tanpa_ledger", detail: { field } });
      continue;
    }
    if (legacy.balance !== totals.balance) {
      flags.push({ sourceId: legacy.id, reason: "wallet_selisih_ledger", detail: { field: "balance" } });
    }
    if (legacy.pending !== pendingRewards) {
      flags.push({ sourceId: legacy.id, reason: "wallet_pending_selisih", detail: { field: "pending_balance" } });
    }
  }
  return { rows, flags };
}
