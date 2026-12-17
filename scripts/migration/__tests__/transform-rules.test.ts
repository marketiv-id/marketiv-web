import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ADMIN_ALLOWLIST,
  applyA1,
  buildFileShares,
  buildUsageRows,
  mergeBriefs,
  paidCampaignIds,
  resolveUserRole,
  usageId,
} from "../lib/transform-rules.ts";

test("A4: allowlist = tepat satu ID yang dikonfirmasi pemilik", () => {
  assert.deepEqual([...ADMIN_ALLOWLIST], ["6a8cd8c4002ecd2aac61"]);
});

test("A4: allowlist → admin+active walau role sumber lain; admin lain diturunkan sesuai profil", () => {
  const base = { hasCreatorProfile: false, hasUmkmProfile: false };
  assert.deepEqual(resolveUserRole({ ...base, legacyUserId: "6a8cd8c4002ecd2aac61", role: "umkm" }), { role: "admin", status: "active", note: "a4_admin_allowlist" });
  assert.deepEqual(resolveUserRole({ ...base, legacyUserId: "6a8cd8c4002ecd2aac61", role: null }).role, "admin");
  // admin palsu: profil kreator saja → creator; UMKM → umkm; keduanya/tanpa profil → umkm
  assert.deepEqual(resolveUserRole({ legacyUserId: "x", role: "admin", hasCreatorProfile: true, hasUmkmProfile: false }), { role: "creator", note: "a4_admin_diturunkan" });
  assert.deepEqual(resolveUserRole({ legacyUserId: "x", role: "admin", hasCreatorProfile: false, hasUmkmProfile: true }), { role: "umkm", note: "a4_admin_diturunkan" });
  assert.equal(resolveUserRole({ legacyUserId: "x", role: "admin", hasCreatorProfile: true, hasUmkmProfile: true }).role, "umkm");
  assert.equal(resolveUserRole({ legacyUserId: "x", role: "admin", ...base }).role, "umkm");
  // admin palsu TIDAK memaksa status aktif (status asal dipertahankan)
  assert.equal(resolveUserRole({ legacyUserId: "x", role: "admin", ...base }).status, undefined);
  // role biasa tidak berubah
  assert.deepEqual(resolveUserRole({ ...base, legacyUserId: "x", role: "creator" }), { role: "creator" });
  assert.deepEqual(resolveUserRole({ ...base, legacyUserId: "x", role: null }), { role: null });
});

test("A1: campaign aktif tanpa payment paid → draft, sisa 0, spent 0, published_at kosong; budget TETAP", () => {
  const row = { status: "active", budget: 50000, remaining_budget: 50000, spent_amount: 0, published_at: "2026-09-25T00:00:00.000Z", title: "x" };
  assert.deepEqual(applyA1(row, false), ["a1_campaign_tanpa_dana_jadi_draft"]);
  assert.deepEqual(row, { status: "draft", budget: 50000, remaining_budget: 0, spent_amount: 0, title: "x" });
  assert.ok(!("published_at" in row));
});

test("A1: yang berdana, bukan active, atau sudah draft tidak disentuh; spent>0 dicatat", () => {
  const funded = { status: "active", budget: 1, remaining_budget: 1, spent_amount: 0, published_at: "t" };
  assert.deepEqual(applyA1(funded, true), []);
  assert.equal(funded.status, "active");
  for (const status of ["draft", "paused", "completed", "cancelled"]) {
    const r = { status, budget: 5, remaining_budget: 5, spent_amount: 3 };
    assert.deepEqual(applyA1(r, false), []);
    assert.equal(r.remaining_budget, 5);
  }
  const spent = { status: "active", budget: 10, remaining_budget: 4, spent_amount: 6 };
  assert.deepEqual(applyA1(spent, false), ["a1_campaign_tanpa_dana_jadi_draft", "a1_spent_amount_dibuang"]);
  assert.equal(spent.spent_amount, 0);
});

test("paidCampaignIds: hanya payment status paid yang punya campaign_id", () => {
  const ids = paidCampaignIds([
    { campaign_id: "c1", status: "paid" },
    { campaign_id: "c2", status: "pending" },
    { campaign_id: "c3", status: "Paid" },
    { order_id: "o1", status: "paid" },
    { campaign_id: "", status: "paid" },
  ]);
  assert.deepEqual([...ids].sort(), ["c1", "c3"]);
});

test("brief: v2 menang bila campaign_id sama; yang tidak bentrok tetap; ID pemenang dipakai utuh", () => {
  const lama = [
    { id: "old1", campaign_id: "c1", objective: "lama" },
    { id: "old2", campaign_id: "c2", objective: "hanya lama" },
  ];
  const v2 = [
    { id: "v2_1", campaign_id: "c1", objective: "baru" },
    { id: "v2_3", campaign_id: "c3", objective: "hanya v2" },
  ];
  const { rows, replaced } = mergeBriefs([lama, v2]);
  assert.equal(replaced, 1);
  assert.equal(rows.length, 3);
  const byCamp = Object.fromEntries(rows.map((r) => [String(r.campaign_id), r]));
  assert.equal(byCamp.c1.id, "v2_1");
  assert.equal(byCamp.c1.objective, "baru");
  assert.equal(byCamp.c2.id, "old2");
  assert.equal(byCamp.c3.id, "v2_3");
});

test("backfill kuota: satu baris per user termigrasi; dihitung dari file aktif, default 0 bila tidak ada", () => {
  const rows = buildUsageRows(["u2", "u1", "u1"], new Map([["u1", { usedBytes: 3072, fileCount: 2 }]]));
  assert.deepEqual(rows, [
    { id: usageId("u1"), user_id: "u1", used_bytes: 3072, file_count: 2 },
    { id: usageId("u2"), user_id: "u2", used_bytes: 0, file_count: 0 },
  ]);
  assert.match(usageId("11111111-1111-4111-8111-111111111111"), /^mig_usage_[0-9a-f]{32}$/);
});

test("shared_with_order_id: deliverable storage → file; terakhir menang; external_url & tanpa fileId diabaikan", () => {
  const shares = buildFileShares([
    { $id: "d1", $createdAt: "2026-09-01T00:00:00Z", source: "storage", fileId: "f1", orderId: "o1" },
    { $id: "d2", $createdAt: "2026-09-02T00:00:00Z", source: "storage", fileId: "f1", orderId: "o2" },
    { $id: "d3", $createdAt: "2026-09-03T00:00:00Z", source: "external_url", fileId: "f2", orderId: "o3" },
    { $id: "d4", $createdAt: "2026-09-03T00:00:00Z", source: "storage", fileId: "", orderId: "o4" },
    { $id: "d5", $createdAt: "2026-09-03T00:00:00Z", source: "storage", fileId: "f5", orderId: "o5" },
  ]);
  assert.deepEqual([...shares].sort(), [["f1", "o2"], ["f5", "o5"]]);
});
