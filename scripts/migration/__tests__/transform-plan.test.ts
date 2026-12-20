import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CAMPAIGN_BRIEFS_V2_ID, TABLES, tableByPg, userColumns } from "../mapping.ts";
import { planTable, type PlanCtx } from "../lib/transform-plan.ts";
import type { Row } from "../lib/types.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.resolve(HERE, "..", "..", "..", "supabase", "migrations");

// ---------------------------------------------------------------------------
// Pemetaan vs skema (migration)
// ---------------------------------------------------------------------------
function parseSchema(): { tables: Map<string, { cols: Set<string>; fks: { col: string; parent: string }[] }> } {
  const tables = new Map<string, { cols: Set<string>; fks: { col: string; parent: string }[] }>();
  const files = fs.readdirSync(MIGRATIONS).filter((f) => /^000[1-7]_/.test(f)).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), "utf8");
    for (const m of sql.matchAll(/create table public\.(\w+) \(\n([\s\S]*?)\n\);/g)) {
      const cols = new Set<string>();
      const fks: { col: string; parent: string }[] = [];
      for (const line of m[2].split("\n")) {
        const c = /^  (\w+) (?:uuid|text|bigint|integer|boolean|timestamptz|jsonb|numeric)/.exec(line);
        if (!c) continue;
        cols.add(c[1]);
        const fk = /references public\.(\w+) \(/.exec(line);
        if (fk) fks.push({ col: c[1], parent: fk[1] });
      }
      tables.set(m[1], { cols, fks });
    }
  }
  return { tables };
}

test("kolom user (ID Auth lama → uuid) = tepat daftar yang diminta (27 kolom di 23 tabel)", () => {
  const got = userColumns().map((c) => `${c.table}.${c.pg}`).sort();
  const want = [
    "appeals.user_id", "notifications.user_id", "ai_requests.user_id", "umkm_profiles.user_id", "creator_profiles.user_id",
    "creator_social_accounts.creator_id", "creator_portfolios.creator_id", "user_storage_usage.user_id", "user_files.user_id",
    "campaigns.umkm_id", "campaign_claims.creator_id", "campaign_submissions.creator_id", "rate_cards.creator_id",
    "conversations.umkm_id", "conversations.creator_id", "offers.umkm_id", "offers.creator_id", "messages.sender_id",
    "orders.creator_id", "orders.umkm_id", "revisions.requested_by", "ratecard_deliverable_validations.reviewed_by",
    "wallets.user_id", "payments.user_id", "transactions.user_id", "withdrawals.user_id", "withdrawals.processed_by",
  ].sort();
  assert.deepEqual(got, want);
});

test("setiap kolom di migration yang merujuk public.users muncul sebagai kolom 'user' di mapping (kecuali tanpa sumber)", () => {
  const { tables } = parseSchema();
  const noSource = new Set(["users.id", "legacy_user_map.user_id", "admin_actions.admin_id"]);
  const mapped = new Set(userColumns().map((c) => `${c.table}.${c.pg}`));
  const fromSchema: string[] = [];
  for (const [table, t] of tables) for (const fk of t.fks) if (fk.parent === "users") fromSchema.push(`${table}.${fk.col}`);
  for (const key of fromSchema) if (!noSource.has(key)) assert.ok(mapped.has(key), `${key} merujuk users tapi tidak dipetakan sebagai kolom user`);
  for (const key of mapped) assert.ok(fromSchema.includes(key), `${key} dipetakan sebagai user tapi tidak merujuk users di skema`);
});

test("setiap kolom Postgres di mapping ada di skema, dan kolom skema tanpa sumber hanya yang disengaja", () => {
  const { tables } = parseSchema();
  const infra = new Set(["id", "created_at", "updated_at"]);
  // Kolom yang sengaja tidak berasal dari baris sumber: ditambah migration lain / diturunkan.
  const derived: Record<string, string[]> = { user_files: ["shared_with_order_id"] };
  for (const t of TABLES) {
    const schema = tables.get(t.pg);
    assert.ok(schema, `tabel ${t.pg} tidak ada di migration 0001..0007`);
    const mappedCols = new Set(Object.values(t.columns).map((c) => c.pg));
    for (const c of mappedCols) assert.ok(schema.cols.has(c), `${t.pg}.${c} ada di mapping tapi tidak di skema`);
    const missing = [...schema.cols].filter((c) => !mappedCols.has(c) && !infra.has(c) && !(derived[t.pg] ?? []).includes(c));
    // users: id dari legacy_user_map; wallets: dibangun dari ledger (kolom diisi dari ledger, bukan sumber)
    assert.deepEqual(missing, [], `kolom skema tanpa pemetaan di ${t.pg}`);
  }
  // portfolio_url (kolom yang sebelumnya terlewat) ada
  assert.ok(Object.values(tableByPg("creator_portfolios")!.columns).some((c) => c.pg === "portfolio_url"));
});

test("urutan tahap: induk FK dimuat lebih dulu (kecuali siklus conversations↔offers dan shared_with_order_id)", () => {
  const { tables } = parseSchema();
  const index = new Map(TABLES.map((t, i) => [t.pg, i]));
  const stage = new Map(TABLES.map((t) => [t.pg, t.stage]));
  const allowed = new Set(["conversations->offers"]); // FK DEFERRABLE, ditautkan pass kedua
  for (const t of TABLES) {
    if (t.pg === "wallets") continue; // dibangun di tahap 7 dari ledger
    const schema = tables.get(t.pg)!;
    for (const fk of schema.fks) {
      if (fk.parent === t.pg || !index.has(fk.parent) || fk.parent === "users" && t.pg === "users") continue;
      if (allowed.has(`${t.pg}->${fk.parent}`)) continue;
      assert.ok(stage.get(fk.parent)! <= stage.get(t.pg)!, `${t.pg} (tahap ${t.stage}) dimuat sebelum induk ${fk.parent}`);
      assert.ok(index.get(fk.parent)! < index.get(t.pg)!, `urutan ${t.pg} harus setelah ${fk.parent}`);
    }
  }
  // tahap sesuai keputusan
  const st = (n: string) => tableByPg(n)!.stage;
  for (const n of ["appeals", "notifications", "ai_requests", "creator_social_accounts", "creator_portfolios", "user_storage_usage"]) assert.equal(st(n), 1, n);
  assert.equal(st("campaign_claims"), 2);
  assert.equal(st("campaign_submissions"), 4);
  assert.equal(st("offers"), 3);
  assert.equal(tableByPg("otp_rate_limits")!.skip, "tidak_dimigrasi");
  assert.equal(TABLES.filter((t) => !t.skip && t.pg !== "wallets").length, 29);
  assert.deepEqual(tableByPg("campaign_briefs")!.sources, ["campaign_briefs", CAMPAIGN_BRIEFS_V2_ID]);
});

// ---------------------------------------------------------------------------
// planTable
// ---------------------------------------------------------------------------
const UMAP = new Map([
  ["6a8cd8c4002ecd2aac61", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
  ["aw_u1", "11111111-1111-4111-8111-111111111111"],
  ["aw_u2", "22222222-2222-4222-8222-222222222222"],
  ["aw_c1", "33333333-3333-4333-8333-333333333333"],
]);
const sys = (id: string, extra: Row = {}): Row => ({ $id: id, $createdAt: "2026-09-01T00:00:00.000Z", $updatedAt: "2026-09-01T00:00:00.000Z", ...extra });
function ctxOf(tables: Record<string, Row[]>, limit?: number): PlanCtx {
  return { userMap: UMAP, read: (id) => tables[id] ?? [], limit };
}

test("users: PK = uuid dari legacy_user_map(userId), email lowercase, A4 allowlist, A6 $id lama", () => {
  const plan = planTable(
    tableByPg("users")!,
    ctxOf({
      users: [
        sys("row_admin", { userId: "6a8cd8c4002ecd2aac61", role: "umkm", status: "suspended", email: "Admin@Example.Test" }),
        sys("row_u1", { userId: "aw_u1", role: "Admin", email: " U1@Example.Test ", status: "active" }),
        sys("row_c1", { userId: "aw_c1", role: "creator", email: "c1@example.test" }),
        sys("row_ghost", { userId: "aw_tidak_ada", role: "creator", email: "g@example.test" }),
        sys("row_noemail", { userId: "aw_u2", role: "umkm", email: null }),
        sys("row_dup", { userId: "aw_c1", role: "creator", email: "c1b@example.test" }),
      ],
      creator_profiles: [sys("cp", { userId: "aw_u1" })],
    }),
  );
  const byId = Object.fromEntries(plan.rows.map((r) => [String(r.id), r]));
  const admin = byId["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"];
  assert.equal(admin.role, "admin");
  assert.equal(admin.status, "active"); // allowlist: dipaksa aktif walau sumber suspended
  assert.equal(admin.email, "admin@example.test");
  const u1 = byId["11111111-1111-4111-8111-111111111111"];
  assert.equal(u1.role, "creator"); // role admin lama diturunkan (punya profil kreator)
  assert.equal(u1.email, "u1@example.test");
  assert.equal(plan.rows.length, 3);
  assert.deepEqual(plan.rejects.map((r) => [r.sourceId, r.reason]).sort(), [
    ["row_dup", "duplikat_user_id"],
    ["row_ghost", "user_tidak_dikenal"],
    ["row_noemail", "email_kosong"],
  ]);
  assert.deepEqual(plan.legacyRowIds?.sort(), [
    ["6a8cd8c4002ecd2aac61", "row_admin"],
    ["aw_c1", "row_c1"],
    ["aw_u1", "row_u1"],
  ]);
  assert.equal(plan.idToSource.get("33333333-3333-4333-8333-333333333333"), "row_c1");
  assert.equal(plan.notes.a4_admin_allowlist, 1);
  assert.equal(plan.notes.a4_admin_diturunkan, 1);
  assert.equal(plan.notes.a6_users_id_beda_auth, 3);
});

test("campaigns: A1 memakai payment paid dari sumber; budget tetap", () => {
  const plan = planTable(
    tableByPg("campaigns")!,
    ctxOf({
      campaigns: [
        sys("c_funded", { umkmId: "aw_u1", title: "a", category: "k", type: "ugc", platforms: ["tiktok"], budget: 50000, status: "active", remainingBudget: 40000, spentAmount: 10000, publishedAt: "2026-09-25T00:00:00.000Z" }),
        sys("c_unfunded", { umkmId: "aw_u1", title: "b", category: "k", type: "ugc", platforms: ["tiktok"], budget: 50000, status: "active", remainingBudget: 50000, spentAmount: 0, publishedAt: "2026-09-25T00:00:00.000Z" }),
      ],
      payments: [{ $id: "p1", campaign_id: "c_funded", status: "paid" }, { $id: "p2", campaign_id: "c_unfunded", status: "pending" }],
    }),
  );
  const [funded, unfunded] = plan.rows;
  assert.equal(funded.status, "active");
  assert.equal(funded.remaining_budget, 40000);
  assert.equal(unfunded.status, "draft");
  assert.equal(unfunded.remaining_budget, 0);
  assert.equal(unfunded.spent_amount, 0);
  assert.equal(unfunded.budget, 50000);
  assert.ok(!("published_at" in unfunded));
  assert.equal(plan.notes.a1_campaign_tanpa_dana_jadi_draft, 1);
});

test("campaign_briefs: gabung dua sumber, v2 menang; JSON rusak → catatan", () => {
  const plan = planTable(
    tableByPg("campaign_briefs")!,
    ctxOf({
      campaign_briefs: [sys("old", { campaignId: "c1", objective: "lama" })],
      [CAMPAIGN_BRIEFS_V2_ID]: [sys("new", { campaignId: "c1", objective: "baru", doAndDont: "{rusak", materialsJson: '["a"]' }), sys("only", { campaignId: "c2" })],
    }),
  );
  assert.equal(plan.read, 3);
  assert.equal(plan.merged, 1);
  assert.equal(plan.rows.length, 2);
  const c1 = plan.rows.find((r) => r.campaign_id === "c1")!;
  assert.equal(c1.id, "new");
  assert.equal(c1.objective, "baru");
  assert.ok(!("do_and_dont" in c1));
  assert.deepEqual(c1.materials, ["a"]);
  assert.equal(plan.notes["json_tidak_valid_dibuang:do_and_dont"], 1);
});

test("conversations: offer_id ditunda (pass kedua)", () => {
  const plan = planTable(
    tableByPg("conversations")!,
    ctxOf({ conversations: [sys("cv1", { umkm_id: "aw_u1", creator_id: "aw_c1", offer_id: "of1" }), sys("cv2", { umkm_id: "aw_u1", creator_id: "aw_u2" })] }),
  );
  assert.ok(plan.rows.every((r) => !("offer_id" in r)));
  assert.deepEqual(plan.conversationOffers, [["cv1", "of1"]]);
});

test("transactions: keputusan ledger dipakai; reject tanpa PII; --limit membatasi baris tabel ini saja", () => {
  const rows: Row[] = [
    sys("t1", { userId: "aw_c1", amount: 10, type: "release", referenceType: "campaign_submission", referenceId: "s1", status: "matured" }),
    sys("t2", { userId: "aw_c1", amount: 10, type: "release", referenceType: "campaign_submission", referenceId: "s1", status: "matured", $createdAt: "2026-09-02T00:00:00.000Z" }),
    sys("t3", { userId: "aw_tidak_ada", amount: 5, type: "payment", referenceType: "order", referenceId: "o1", status: "completed" }),
  ];
  const plan = planTable(tableByPg("transactions")!, ctxOf({ transactions: rows }));
  assert.equal(plan.rows.length, 1);
  assert.deepEqual(plan.rejects.map((r) => `${r.sourceId}:${r.reason}`).sort(), [
    "t2:unique_violation:transactions_reference_type_reference_id_type_key",
    "t3:user_tidak_dikenal:user_id",
  ]);
  assert.ok(!JSON.stringify(plan.rejects).includes("aw_tidak_ada"));
  const limited = planTable(tableByPg("transactions")!, ctxOf({ transactions: rows }, 1));
  assert.equal(limited.read, 1);
});

test("tabel tanpa file sumber → 0 baris tanpa error; baris tanpa $id ditolak", () => {
  const empty = planTable(tableByPg("appeals")!, ctxOf({}));
  assert.equal(empty.read, 0);
  const bad = planTable(tableByPg("appeals")!, ctxOf({ appeals: [{ userId: "aw_u1", $createdAt: "2026-09-01T00:00:00.000Z", $updatedAt: "2026-09-01T00:00:00.000Z" }] }));
  assert.deepEqual(bad.rejects.map((r) => r.reason), ["id_kosong"]);
});

test("L8/R2 (C11): dedupe triple dijalankan SETELAH validasi user: baris sah milik user lain tetap dimuat; duplikat sah → yang terawal menang", () => {
  const tx = (id: string, user: string, at: string, extra: Row = {}): Row => ({
    ...sys(id, { $createdAt: at }),
    userId: user,
    amount: 10,
    type: "payment",
    referenceType: "order",
    referenceId: "o_c11",
    status: "completed",
    ...extra,
  });
  const plan = planTable(
    tableByPg("transactions")!,
    ctxOf({
      transactions: [
        tx("t_ghost", "aw_tidak_ada", "2026-09-01T00:00:00.000Z"), // terawal tapi user tak dikenal → ditolak
        tx("t_valid", "aw_u1", "2026-09-02T00:00:00.000Z"), // harus tetap dimuat
        tx("t_dup", "aw_u2", "2026-09-03T00:00:00.000Z"), // duplikat sah → kalah dari t_valid
      ],
    }),
  );
  assert.deepEqual(plan.rows.map((r) => r.id), ["t_valid"]);
  assert.deepEqual(plan.rejects.map((r) => `${r.sourceId}:${r.reason}`).sort(), [
    "t_dup:unique_violation:transactions_reference_type_reference_id_type_key",
    "t_ghost:user_tidak_dikenal:user_id",
  ]);
});

test("S3 pada plan: refund failed 500 dan withdrawal failed tanpa reversal tidak dimuat", () => {
  const plan = planTable(
    tableByPg("transactions")!,
    ctxOf({
      transactions: [
        sys("rf", { userId: "aw_u1", amount: 500, type: "refund", referenceType: "escrow", referenceId: "e1", status: "failed" }),
        sys("wf", { userId: "aw_u1", amount: 4000, type: "withdrawal", referenceType: "withdrawal", referenceId: "w1", status: "failed", $createdAt: "2026-09-02T00:00:00.000Z" }),
        sys("ok", { userId: "aw_u1", amount: 1, type: "payment", referenceType: "order", referenceId: "o1", status: "completed", $createdAt: "2026-09-03T00:00:00.000Z" }),
      ],
    }),
  );
  assert.deepEqual(plan.rows.map((r) => r.id), ["ok"]);
  assert.deepEqual(plan.rejects.map((r) => r.reason).sort(), ["kredit_belum_selesai", "withdrawal_gagal_tanpa_reversal"]);
});

test("R4b: kolom user NULLABLE (withdrawals.processed_by) tak dikenal → null + catatan, baris uang tidak ditolak; NOT NULL tetap ditolak", () => {
  const plan = planTable(
    tableByPg("withdrawals")!,
    ctxOf({ withdrawals: [sys("w1", { userId: "aw_u1", amount: 5, payoutMethod: "bank", providerName: "B", accountNumber: "1", accountName: "A", status: "succeeded", processed_by: "aw_tidak_ada" })] }),
  );
  assert.equal(plan.rejects.length, 0);
  assert.ok(!("processed_by" in plan.rows[0]));
  assert.equal(plan.notes.user_nullable_tak_dikenal, 1);
  const val = planTable(
    tableByPg("ratecard_deliverable_validations")!,
    ctxOf({ ratecard_deliverable_validations: [sys("v1", { deliverableId: "d", orderId: "o", deliverableVersion: 1, sourceSnapshot: "storage", evidenceUrlSnapshot: "x", status: "valid", reviewedBy: "aw_tidak_ada" })] }),
  );
  assert.deepEqual(val.rejects.map((r) => r.reason), ["user_tidak_dikenal:reviewed_by"]); // reviewed_by NOT NULL di skema (0006)
});

test("R4a: createdAt/updatedAt app tidak valid → pakai $createdAt/$updatedAt + catatan; $-nya rusak baru ditolak", () => {
  const t = tableByPg("notifications")!;
  const ok = planTable(t, ctxOf({ notifications: [sys("n1", { userId: "aw_u1", title: "a", message: "b", type: "system", createdAt: "kemarin" }), sys("n2", { userId: "aw_u1", title: "a", message: "b", type: "system", createdAt: 1788000000 })] }));
  assert.equal(ok.rejects.length, 0);
  assert.equal(ok.notes.createdat_app_tidak_valid_pakai_system, 2);
  assert.ok(ok.rows.every((r) => r.created_at === "2026-09-01T00:00:00.000Z"));
  const bad = planTable(t, ctxOf({ notifications: [{ $id: "n3", $createdAt: "rusak", $updatedAt: "2026-09-01T00:00:00.000Z", userId: "aw_u1", title: "a", message: "b", type: "system", createdAt: "kemarin" }] }));
  assert.deepEqual(bad.rejects.map((r) => r.reason), ["datetime_tidak_valid:created_at"]);
});
