import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isRejectAllowed,
  makeReject,
  parseAllowReject,
  reasonFromDbError,
  sanitizeDetail,
  toRejectDbRow,
  unallowedRejects,
} from "../lib/transform-reject.ts";

test("record reject: hanya ID, alasan, dan detail kecil; PII dibuang oleh sanitizeDetail", () => {
  const rec = makeReject("users", "urow_1", "unique_violation:users_email_key", {
    constraint: "users_email_key",
    field: "email",
    email: "orang@example.test", // nilai berisi '@' → dibuang
    nama: "Budi Santoso", // spasi → dibuang
    url: "https://example.test/x?token=abc", // ':' '/' '?' '=' → dibuang
    "kunci buruk": "x", // kunci tidak valid → dibuang
    angka: 3,
    ok: true,
    kosong: null,
  });
  assert.deepEqual(rec, {
    sourceTable: "users",
    sourceId: "urow_1",
    reason: "unique_violation:users_email_key",
    detail: { constraint: "users_email_key", field: "email", angka: 3, ok: true, kosong: null },
  });
  const json = JSON.stringify(rec);
  for (const bad of ["orang@", "Budi", "token", "https"]) assert.ok(!json.includes(bad), bad);
  assert.deepEqual(sanitizeDetail(undefined), {});
});

test("record reject dipotong: sourceId 255, reason 200; bentuk baris migration_rejects (0032)", () => {
  const rec = makeReject("t", "x".repeat(400), "r".repeat(400));
  assert.equal(rec.sourceId.length, 255);
  assert.equal(rec.reason.length, 200);
  assert.deepEqual(toRejectDbRow("run1", makeReject("users", "u", "user_tidak_dikenal")), {
    run_id: "run1",
    source_table: "users",
    source_id: "u",
    reason: "user_tidak_dikenal",
    detail: {},
  });
});

test("reasonFromDbError: kode + nama constraint saja; pesan (bisa berisi PII) tidak ikut", () => {
  assert.equal(reasonFromDbError({ code: "23505", constraint: "users_email_key", message: 'Key (email)=(orang@example.test) already exists' }), "unique_violation:users_email_key");
  assert.equal(reasonFromDbError({ code: "23503", message: 'insert or update violates foreign key constraint "campaign_assets_campaign_id_fkey"' }), "fk_violation:campaign_assets_campaign_id_fkey");
  assert.equal(reasonFromDbError({ code: "23514", constraint: "campaigns_status_check" }), "check_violation:campaigns_status_check");
  assert.equal(reasonFromDbError({ code: "23502", column: "title" }), "not_null_violation:title");
  assert.equal(reasonFromDbError({ code: "22P02", message: 'invalid input syntax for type uuid: "rahasia@x"' }), "invalid_text_representation");
  assert.equal(reasonFromDbError({ code: "22001" }), "value_too_long");
  assert.equal(reasonFromDbError({ code: "99999" }), "pg_99999");
  assert.equal(reasonFromDbError({}), "pg_?");
  // nama constraint tidak aman dibuang
  assert.equal(reasonFromDbError({ code: "23505", constraint: 'a"b; drop' }), "unique_violation");
});

test("--allow-reject: parsing, kecocokan persis / awalan / wildcard, dan reject di luar daftar", () => {
  assert.deepEqual(parseAllowReject(undefined), []);
  assert.deepEqual(parseAllowReject("wallets:wallet_tanpa_ledger, users:unique_violation"), [
    { table: "wallets", reason: "wallet_tanpa_ledger" },
    { table: "users", reason: "unique_violation" },
  ]);
  assert.throws(() => parseAllowReject("tanpa-titik-dua"), /format harus tabel:alasan/);
  assert.throws(() => parseAllowReject("users:"), /format harus/);

  const rules = parseAllowReject("wallets:wallet_tanpa_ledger,users:unique_violation,offers:*");
  const rec = (sourceTable: string, reason: string) => ({ sourceTable, reason });
  assert.equal(isRejectAllowed(rules, rec("wallets", "wallet_tanpa_ledger")), true);
  assert.equal(isRejectAllowed(rules, rec("wallets", "wallet_selisih_ledger")), false);
  assert.equal(isRejectAllowed(rules, rec("users", "unique_violation:users_email_key")), true); // awalan sebelum ':'
  assert.equal(isRejectAllowed(rules, rec("users", "unique_violationx")), false);
  assert.equal(isRejectAllowed(rules, rec("campaigns", "unique_violation:x")), false);
  assert.equal(isRejectAllowed(rules, rec("offers", "apa_saja")), true);

  const out = unallowedRejects(rules, [
    { sourceTable: "wallets", sourceId: "w1", reason: "wallet_tanpa_ledger" },
    { sourceTable: "wallets", sourceId: "w2", reason: "wallet_selisih_ledger" },
    { sourceTable: "wallets", sourceId: "w3", reason: "wallet_selisih_ledger" },
    { sourceTable: "campaigns", sourceId: "c1", reason: "check_violation:campaigns_status_check" },
  ]);
  assert.deepEqual(out, { "wallets:wallet_selisih_ledger": 2, "campaigns:check_violation:campaigns_status_check": 1 });
});
