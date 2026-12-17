import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildWallets,
  computeLedgerTotals,
  ledgerDirection,
  planLedger,
  REASON_UNIQUE_TX,
  walletId,
  type LegacyWallet,
} from "../lib/transform-ledger.ts";
import type { Row } from "../lib/types.ts";

let n = 0;
const tx = (id: string, o: Partial<Row>): Row => ({
  $id: id,
  $createdAt: `2026-09-01T00:00:${String(n++).padStart(2, "0")}.000Z`,
  userId: "aw_c1",
  amount: 1000,
  type: "release",
  referenceType: "campaign_submission",
  referenceId: `sub_${id}`,
  status: "matured",
  ...o,
});

const decisionOf = (rows: Row[], id: string) => planLedger(rows).decisions.get(id);

test("ledgerDirection = private.ledger_direction (migration 0025)", () => {
  const expected: Record<string, number> = {
    release: 1,
    refund: 1,
    withdrawal_reversal: 1,
    mature: 1,
    withdrawal: -1,
    payment: 0,
    fee: 0,
    tidak_dikenal: 0,
  };
  for (const [type, dir] of Object.entries(expected)) assert.equal(ledgerDirection(type), dir, type);
});

test("L1: reward matured tanpa mature → dimuat apa adanya", () => {
  assert.deepEqual(decisionOf([tx("r1", {})], "r1"), { action: "keep" });
});

test("L2: release + mature completed yang menautnya → release dimuat, mature digabung (tidak dobel hitung)", () => {
  const rows = [tx("r1", { status: "matured" }), tx("m1", { type: "mature", referenceType: "transaction", referenceId: "r1", status: "completed" })];
  const plan = planLedger(rows);
  assert.equal(plan.decisions.get("r1")?.action, "keep");
  assert.deepEqual(plan.decisions.get("m1"), { action: "drop", reason: "mature_digabung_ke_release" });
  // release `completed` yang mature-nya sudah completed (crash sebelum ditandai matured) = efektif matang
  const crash = [tx("r2", { status: "completed" }), tx("m2", { type: "mature", referenceType: "transaction", referenceId: "r2", status: "completed" })];
  const p2 = planLedger(crash);
  assert.equal(p2.decisions.get("r2")?.action, "keep");
  assert.equal(p2.decisions.get("m2")?.reason, "mature_digabung_ke_release");
  assert.equal(p2.pendingRewardByLegacyUser.size, 0);
});

test("L3: reward pending (completed/pending/processing) → tidak dimuat, dijumlah sebagai pending", () => {
  const rows = [tx("p1", { status: "completed", amount: 7000 }), tx("p2", { status: "pending", amount: 500 }), tx("p3", { status: "processing", amount: 100, userId: "aw_c2" })];
  const plan = planLedger(rows);
  for (const id of ["p1", "p2", "p3"]) assert.deepEqual(plan.decisions.get(id), { action: "drop", reason: "reward_pending_belum_matang" });
  assert.equal(plan.pendingRewardByLegacyUser.get("aw_c1"), 7500);
  assert.equal(plan.pendingRewardByLegacyUser.get("aw_c2"), 100);
});

test("L4: reward failed tidak dimuat", () => {
  assert.deepEqual(decisionOf([tx("f1", { status: "failed" })], "f1"), { action: "drop", reason: "reward_gagal_tidak_dimigrasi" });
});

test("L5: mature pending (ambigu) tidak dimuat; release-nya tetap dihitung pending", () => {
  const rows = [tx("r1", { status: "completed" }), tx("m1", { type: "mature", referenceType: "transaction", referenceId: "r1", status: "pending" })];
  const plan = planLedger(rows);
  assert.equal(plan.decisions.get("m1")?.reason, "mature_pending_ambigu");
  assert.equal(plan.decisions.get("r1")?.reason, "reward_pending_belum_matang");
});

test("L6/L6b/L7: mature yatim dimuat; mature dengan release gagal / status aneh tidak", () => {
  const orphan = decisionOf([tx("m1", { type: "mature", referenceType: "transaction", referenceId: "tidak_ada", status: "completed" })], "m1");
  assert.deepEqual(orphan, { action: "keep", note: "mature_tanpa_release_dimuat" });
  const rows = [tx("rf", { status: "failed" }), tx("m2", { type: "mature", referenceType: "transaction", referenceId: "rf", status: "completed" })];
  assert.equal(planLedger(rows).decisions.get("m2")?.reason, "mature_release_tidak_konsisten");
  assert.equal(decisionOf([tx("m3", { type: "mature", status: "failed", referenceType: "transaction", referenceId: "x" })], "m3")?.reason, "mature_status_tidak_dikenal");
});

test("L8: pasangan (reference_type, reference_id, type) ganda → yang terawal menang", () => {
  const first = tx("a", { referenceId: "sub_dup", status: "matured" });
  const second = tx("b", { referenceId: "sub_dup", status: "matured" });
  const plan = planLedger([second, first]); // urutan input dibalik: tetap ditentukan $createdAt
  assert.equal(plan.decisions.get("a")?.action, "keep");
  assert.deepEqual(plan.decisions.get("b"), { action: "drop", reason: REASON_UNIQUE_TX });
});

test("L9: type lain dimuat apa adanya (semua status), referensi NULL tidak dianggap ganda", () => {
  const rows = [
    tx("w1", { type: "withdrawal", referenceType: "withdrawal", referenceId: "wd1", status: "failed" }),
    tx("e1", { type: "release", referenceType: "escrow", referenceId: "esc1", status: "completed" }),
    tx("n1", { type: "payment", referenceType: null, referenceId: null, status: "completed" }),
    tx("n2", { type: "payment", referenceType: null, referenceId: null, status: "completed" }),
  ];
  const plan = planLedger(rows);
  for (const id of ["w1", "e1", "n1", "n2"]) assert.equal(plan.decisions.get(id)?.action, "keep", id);
});

test("computeLedgerTotals: Σ berarah, semua status, sama dengan view finance_reconciliation", () => {
  const t = computeLedgerTotals([
    { userId: "u1", type: "release", amount: 10000 },
    { userId: "u1", type: "fee", amount: 2000 },
    { userId: "u1", type: "withdrawal", amount: 4000 },
    { userId: "u1", type: "withdrawal_reversal", amount: 1000 },
    { userId: "u1", type: "payment", amount: 999999 },
    { userId: "u2", type: "refund", amount: 5 },
  ]);
  assert.deepEqual(t.get("u1"), { balance: 7000, count: 5 });
  assert.deepEqual(t.get("u2"), { balance: 5, count: 1 });
});

const W = (id: string, userId: string | null, balance: number, pending = 0, createdAt = "2026-09-01T00:00:00Z"): LegacyWallet => ({ id, legacyUserId: `aw_${id}`, userId, balance, pending, createdAt });

test("wallet dibangun dari ledger, bukan dari kolom Appwrite; pending_balance selalu 0", () => {
  const ledger = computeLedgerTotals([{ userId: "u1", type: "release", amount: 9000 }]);
  const plan = buildWallets({ userIds: ["u1", "u2"], legacyWallets: [W("w1", "u1", 9000)], ledger, pendingRewardByUser: new Map() });
  assert.deepEqual(plan.rows, [
    { id: "w1", user_id: "u1", balance: 9000, pending_balance: 0 },
    { id: walletId("u2"), user_id: "u2", balance: 0, pending_balance: 0 }, // user tanpa wallet legacy → baris 0 (seperti provision_user)
  ]);
  assert.deepEqual(plan.flags, []);
  assert.match(walletId("11111111-1111-4111-8111-111111111111"), /^mig_wallet_[0-9a-f]{32}$/);
});

test("wallet legacy bersaldo TANPA ledger → flag wallet_tanpa_ledger, tidak ada saldo (akar selisih M-012)", () => {
  const plan = buildWallets({ userIds: ["u1", "u2", "u3"], legacyWallets: [W("w1", "u1", 12345), W("w2", "u2", 0, 500), W("w3", "u3", 1, 1)], ledger: new Map(), pendingRewardByUser: new Map() });
  assert.ok(plan.rows.every((r) => r.balance === 0 && r.pending_balance === 0));
  assert.deepEqual(plan.flags, [
    { sourceId: "w1", reason: "wallet_tanpa_ledger", detail: { field: "balance" } },
    { sourceId: "w2", reason: "wallet_tanpa_ledger", detail: { field: "pending" } },
    { sourceId: "w3", reason: "wallet_tanpa_ledger", detail: { field: "balance+pending" } },
  ]);
  // detail tidak memuat angka saldo
  assert.ok(!JSON.stringify(plan.flags).includes("12345"));
});

test("wallet: selisih saldo, pending cocok/tidak cocok dengan reward pending (L3), wallet ganda", () => {
  const ledger = computeLedgerTotals([{ userId: "u1", type: "release", amount: 5000 }]);
  const plan = buildWallets({
    userIds: ["u1", "u2"],
    legacyWallets: [
      W("w1", "u1", 15000, 0), // dobel hitung legacy → selisih
      W("w1b", "u1", 0, 0, "2026-10-01T00:00:00Z"), // ganda
      W("w2", "u2", 0, 7000), // pending legacy = Σ reward pending → tidak ada flag
    ],
    ledger,
    pendingRewardByUser: new Map([["u2", 7000]]),
  });
  assert.deepEqual(plan.flags, [
    { sourceId: "w1b", reason: "wallet_ganda", detail: { field: "user_id" } },
    { sourceId: "w1", reason: "wallet_selisih_ledger", detail: { field: "balance" } },
  ]);
  assert.equal(plan.rows.find((r) => r.user_id === "u1")?.balance, 5000);
  const mismatch = buildWallets({ userIds: ["u2"], legacyWallets: [W("w2", "u2", 0, 9999)], ledger: new Map(), pendingRewardByUser: new Map([["u2", 7000]]) });
  assert.deepEqual(mismatch.flags, [{ sourceId: "w2", reason: "wallet_pending_selisih", detail: { field: "pending_balance" } }]);
});

test("wallet: wallet legacy user tak dikenal dilewati (ditolak oleh pemanggil), userIds unik & terurut", () => {
  const plan = buildWallets({ userIds: ["u2", "u1", "u1"], legacyWallets: [W("wx", null, 10)], ledger: new Map(), pendingRewardByUser: new Map() });
  assert.deepEqual(plan.rows.map((r) => r.user_id), ["u1", "u2"]);
  assert.deepEqual(plan.flags, []);
});
