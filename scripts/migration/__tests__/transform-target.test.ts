import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";

import { openRunDir } from "../lib/run-dir.ts";
import { buildFixture, writeFixture } from "../lib/transform-fixture.ts";
import { buildInsertSql, isRowLevelError, RestTarget } from "../lib/transform-target.ts";
import { runTransformLoad } from "../lib/transform-run.ts";
import { FakeSupabase } from "./transform-fake-rest.ts";

const asClient = (f: FakeSupabase): SupabaseClient => f as unknown as SupabaseClient;

test("buildInsertSql: DO NOTHING default, DEFAULT untuk kolom yang tidak ada, cast tipe, JSON di-stringify", () => {
  const { text, values } = buildInsertSql(
    "campaign_briefs",
    [
      { id: "b1", campaign_id: "c1", materials: ["a"], do_and_dont: { do: [] }, created_at: "2026-09-01T00:00:00.000Z", generated_by_ai: true },
      { id: "b2", campaign_id: "c2" },
    ],
    "id",
    false,
  );
  assert.match(text, /^INSERT INTO public\."campaign_briefs" \("id", "campaign_id", "created_at", "do_and_dont", "generated_by_ai", "materials"\) VALUES /);
  assert.match(text, /ON CONFLICT \(id\) DO NOTHING RETURNING id$/);
  assert.ok(text.includes("DEFAULT"));
  assert.ok(text.includes("::jsonb") && text.includes("::timestamptz") && text.includes("::boolean"));
  assert.ok(values.includes('["a"]') && values.includes('{"do":[]}')); // jsonb dikirim sebagai string JSON, bukan array PG
  assert.ok(!text.includes("DO UPDATE"));
});

test("buildInsertSql: --refresh = DO UPDATE tanpa menyentuh id/kolom konflik; wallets/kuota konflik di user_id", () => {
  const { text } = buildInsertSql("wallets", [{ id: "w1", user_id: "u1", balance: 5, pending_balance: 0 }], "user_id", true);
  assert.match(text, /ON CONFLICT \("user_id"\) DO UPDATE SET "balance" = EXCLUDED\."balance", "pending_balance" = EXCLUDED\."pending_balance" RETURNING id, \(xmax = 0\) AS inserted_new$/);
  const noRefresh = buildInsertSql("wallets", [{ id: "w1", user_id: "u1", balance: 5 }], "user_id", false).text;
  assert.match(noRefresh, /ON CONFLICT DO NOTHING RETURNING id$/);
});

test("isRowLevelError: hanya SQLSTATE kelas 22/23; error jaringan/sintaks/deadlock bukan baris buruk", () => {
  for (const code of ["23505", "23503", "23514", "23502", "22P02", "22001"]) assert.equal(isRowLevelError({ code }), true, code);
  for (const code of ["42P01", "40P01", "08006", "57014", "ECONNRESET", undefined]) assert.equal(isRowLevelError({ code }), false, String(code));
  assert.equal(isRowLevelError(null), false);
});

test("RestTarget.insert: DO NOTHING (ignoreDuplicates) tidak menimpa; --refresh menimpa", async () => {
  const f = new FakeSupabase();
  const t = new RestTarget(asClient(f));
  const rows = [{ id: "a", v: 1 }, { id: "b", v: 2 }];
  assert.deepEqual(await t.insert({ table: "x", rows, conflict: "id", refresh: false, batchSize: 10 }), { inserted: 2, existing: 0, refreshed: 0, rejected: [] });
  const again = await t.insert({ table: "x", rows: [{ id: "a", v: 99 }, { id: "c", v: 3 }], conflict: "id", refresh: false, batchSize: 10 });
  assert.deepEqual(again, { inserted: 1, existing: 1, refreshed: 0, rejected: [] });
  assert.equal(f.rows("x").find((r) => r.id === "a")!.v, 1); // tidak ditimpa
  const call = f.calls.at(-1)!;
  assert.equal(call.opts?.ignoreDuplicates, true);
  assert.equal(call.opts?.defaultToNull, false);
  const refreshed = await t.insert({ table: "x", rows: [{ id: "a", v: 99 }], conflict: "id", refresh: true, batchSize: 10 });
  assert.deepEqual(refreshed, { inserted: 0, existing: 0, refreshed: 1, rejected: [] });
  assert.equal(f.rows("x").find((r) => r.id === "a")!.v, 99);
  assert.equal(f.calls.at(-1)!.opts?.ignoreDuplicates, false);
});

test("RestTarget.insert: baris buruk diisolasi dengan alasan dari kode+constraint; batch jalan terus; error lain dilempar tanpa pesan", async () => {
  const f = new FakeSupabase();
  f.failWhen = (_t, op, rows) =>
    op === "upsert" && rows.some((r) => r.id === "buruk")
      ? { code: "23514", message: 'new row for relation "x" violates check constraint "x_v_check" DETAIL: Failing row contains (orang@example.test)' }
      : null;
  const t = new RestTarget(asClient(f));
  const out = await t.insert({ table: "x", rows: [{ id: "a" }, { id: "buruk" }, { id: "c" }], conflict: "id", refresh: false, batchSize: 10 });
  assert.equal(out.inserted, 2);
  assert.deepEqual(out.rejected, [{ id: "buruk", reason: "check_violation:x_v_check" }]);
  assert.ok(!JSON.stringify(out).includes("orang@"));

  f.failWhen = () => ({ code: "PGRST301", message: "JWT dengan token rahasia-xyz kedaluwarsa" });
  await assert.rejects(
    () => t.insert({ table: "x", rows: [{ id: "z" }], conflict: "id", refresh: false, batchSize: 10 }),
    (err: Error) => /code=PGRST301/.test(err.message) && !err.message.includes("rahasia"),
  );
});

test("RestTarget: baca berhalaman (>1000 baris), UPDATE idempoten (IS NULL), tulis reject dengan kunci unik", async () => {
  const f = new FakeSupabase();
  for (let i = 0; i < 1500; i++) f.rows("legacy_user_map").push({ legacy_user_id: `l${String(i).padStart(4, "0")}`, user_id: `u${i}`, legacy_users_row_id: null });
  const t = new RestTarget(asClient(f));
  assert.equal((await t.readUserMap()).size, 1500);
  assert.deepEqual(await t.setLegacyRowIds([["l0001", "row1"], ["tidak_ada", "rowX"]]), { changed: 1, unchanged: 1, rejected: [] });
  assert.deepEqual(await t.setLegacyRowIds([["l0001", "row1"]]), { changed: 0, unchanged: 1, rejected: [] }); // run ulang = no-op

  f.rows("conversations").push({ id: "cv1", offer_id: null });
  assert.deepEqual(await t.linkConversationOffers([["cv1", "of1"]]), { changed: 1, unchanged: 0, rejected: [] });
  assert.deepEqual(await t.linkConversationOffers([["cv1", "of1"]]), { changed: 0, unchanged: 1, rejected: [] });

  await t.writeRejects("run1", [{ sourceTable: "users", sourceId: "u", reason: "r", detail: {} }]);
  const call = f.calls.at(-1)!;
  assert.equal(call.table, "migration_rejects");
  assert.equal(call.opts?.onConflict, "run_id,source_table,source_id,reason");
  assert.equal(call.opts?.ignoreDuplicates, true);
});

// ---------------------------------------------------------------------------
// Jalur REST penuh (end-to-end lewat klien tiruan)
// ---------------------------------------------------------------------------
test("transform-load lewat REST (klien tiruan): fixture bersih termuat penuh, idempoten, saldo tidak ditimpa tanpa --refresh", async () => {
  const data = buildFixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-rest-"));
  try {
    const run = openRunDir({ runDir: root, kind: "test", target: "local" });
    writeFixture(run.root, data);
    const f = new FakeSupabase();
    for (const a of data.authUsers) f.rows("legacy_user_map").push({ legacy_user_id: a.$id, user_id: `00000000-0000-4000-8000-${String(f.rows("legacy_user_map").length).padStart(12, "0")}`, legacy_users_row_id: null });
    const opts = { run, kind: "test" as const, target: "local", db: new RestTarget(asClient(f)), dryRun: false, batchSize: 5, resume: false, requireEmpty: true, refresh: false, allowReject: [], quiet: true };

    const first = await runTransformLoad(opts);
    assert.equal(first.exitCode, 0);
    assert.equal(first.report.path, "rest");
    assert.ok(first.report.limitations.some((l) => l.startsWith("rest:")));
    for (const [table, n] of Object.entries(data.expected.loaded)) assert.equal(f.rows(table).length, n, `jumlah ${table}`);
    assert.equal(first.report.reconciliationDiffRows, 0);
    // tautan conversations.offer_id dan shared_with_order_id terisi lewat UPDATE
    assert.equal(f.rows("conversations").find((r) => r.id === "conv_1")!.offer_id, "offer_1");
    assert.equal(f.rows("user_files").find((r) => r.id === "ufile_1")!.shared_with_order_id, "order_2");

    // run kedua dengan run-dir yang sama: --require-empty menolak (exit 5)
    await assert.rejects(() => runTransformLoad(opts), (e: Error) => (e as { exitCode?: number }).exitCode === 5);

    // saldo diubah di target; run ulang tanpa --refresh TIDAK menimpa
    const w = f.rows("wallets").find((r) => Number(r.balance) > 0)!;
    const real = w.balance;
    w.balance = 1;
    const snapshot = JSON.stringify(f.rows("wallets"));
    const second = await runTransformLoad({ ...opts, requireEmpty: false });
    assert.equal(JSON.stringify(f.rows("wallets")), snapshot);
    assert.equal(w.balance, 1);
    assert.equal(second.report.tables.wallets.existing, f.rows("wallets").length);
    // --refresh memperbaiki saldo dari ledger
    const third = await runTransformLoad({ ...opts, requireEmpty: false, refresh: true });
    assert.equal(w.balance, real);
    assert.equal(third.exitCode, 0);
    assert.ok(third.report.tables.wallets.refreshed > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transform-load lewat REST: fixture anomali → reject JS-level terdeteksi, exit 1, diizinkan lewat --allow-reject", async () => {
  const data = buildFixture({ anomalies: true });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-rest-anom-"));
  try {
    const run = openRunDir({ runDir: root, kind: "test", target: "local" });
    writeFixture(run.root, data);
    const f = new FakeSupabase();
    for (const a of data.authUsers) f.rows("legacy_user_map").push({ legacy_user_id: a.$id, user_id: `00000000-0000-4000-8000-${String(f.rows("legacy_user_map").length).padStart(12, "0")}`, legacy_users_row_id: null });
    const db = new RestTarget(asClient(f));
    const base = { run, kind: "test" as const, target: "local", db, dryRun: false, batchSize: 50, resume: false, requireEmpty: false, refresh: false, quiet: true };
    const res = await runTransformLoad({ ...base, allowReject: [] });
    assert.equal(res.exitCode, 1);
    // alasan yang ditentukan di sisi JS (bukan DB) ada di laporan; yang butuh DB (unique/check/fk) tidak terdeteksi oleh klien tiruan
    for (const key of ["users:user_tidak_dikenal", "wallets:wallet_tanpa_ledger", "wallets:wallet_selisih_ledger", "transactions:reward_pending_belum_matang", "transactions:mature_digabung_ke_release", "offers:tanggal_tidak_valid:deadline"]) {
      assert.ok(res.report.unallowedRejects[key] >= 1, key);
    }
    const allow = Object.keys(res.report.unallowedRejects).map((k) => k.replace(/^([a-z_]+):/, "$1:")).join(",");
    const ok = await runTransformLoad({ ...base, allowReject: allow.split(",").map((s) => ({ table: s.slice(0, s.indexOf(":")), reason: s.slice(s.indexOf(":") + 1) })) });
    assert.equal(ok.exitCode, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// PgTarget dengan pool tiruan: hak akses terbatas
// ---------------------------------------------------------------------------
test("PgTarget: bila tidak berhak mematikan trigger updated_at (42501) tetap jalan dan mencatat keterbatasan", async () => {
  const { PgTarget } = await import("../lib/transform-target.ts");
  const queries: string[] = [];
  const client = {
    async query(text: string) {
      queries.push(text.trim().split("\n")[0].slice(0, 60));
      if (/DISABLE TRIGGER/.test(text)) throw Object.assign(new Error("must be owner"), { code: "42501" });
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const target = new PgTarget({ connect: async () => client, query: client.query } as never);
  await target.begin();
  const out = await target.linkConversationOffers([["cv1", "of1"]]);
  await target.shareUserFiles([["f1", "o1"]]);
  await target.commit();
  assert.deepEqual(out, { changed: 1, unchanged: 0, rejected: [] });
  assert.equal(target.warnings.length, 2, "peringatan dicatat sekali per tabel (conversations, user_files), bukan per baris");
  assert.match(target.warnings[0], /set_updated_at pada conversations/);
  assert.match(target.warnings[1], /set_updated_at pada user_files/);
  assert.ok(queries.some((x) => x.startsWith("UPDATE public.conversations")));
  assert.ok(!queries.some((x) => /ENABLE TRIGGER/.test(x)), "tidak ada yang perlu dinyalakan kembali");
  // error non-hak-akses saat mematikan trigger tetap dilempar
  const broken = {
    async query(text: string) {
      if (/DISABLE TRIGGER/.test(text)) throw Object.assign(new Error("x"), { code: "40P01" });
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const t2 = new PgTarget({ connect: async () => broken, query: broken.query } as never);
  await t2.begin();
  await assert.rejects(() => t2.linkConversationOffers([["cv1", "of1"]]), (e: Error) => (e as { code?: string }).code === "40P01");
});

test("error data (SQLSTATE 23xxx) yang lolos dari penjaga baris tidak membocorkan nilai baris ke pesan/log", async () => {
  const data = buildFixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-safe-"));
  try {
    const run = openRunDir({ runDir: root, kind: "test", target: "local" });
    writeFixture(run.root, data);
    const leaky = Object.assign(new Error('duplicate key value violates unique constraint "x" DETAIL: Key (email)=(orang@example.test) already exists.'), { code: "23505" });
    const stub = {
      kind: "pg" as const,
      readUserMap: async () => new Map(data.authUsers.map((a, i) => [String(a.$id), `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`])),
      countRows: async (tables: string[]) => Object.fromEntries(tables.map((t) => [t, 0])),
      begin: async () => {},
      commit: async () => {},
      rollback: async () => {},
      insert: async (spec: { rows: unknown[] }) => ({ inserted: spec.rows.length, existing: 0, refreshed: 0, rejected: [] }),
      writeRejects: async () => {
        throw leaky;
      },
      setLegacyRowIds: async () => ({ changed: 0, unchanged: 0, rejected: [] }),
      linkConversationOffers: async () => ({ changed: 0, unchanged: 0, rejected: [] }),
      shareUserFiles: async () => ({ changed: 0, unchanged: 0, rejected: [] }),
      readLedger: async () => [],
      readMigratedUserIds: async () => [],
      readActiveFileUsage: async () => new Map(),
      reconciliationDiffCount: async () => 0,
      close: async () => {},
    };
    await assert.rejects(
      () => runTransformLoad({ run, kind: "test", target: "local", db: stub as never, dryRun: false, batchSize: 10, resume: false, requireEmpty: false, refresh: false, allowReject: [], quiet: true }),
      (err: Error) => /kesalahan data tidak tertangani \(name=Error code=23505\)/.test(err.message) && !err.message.includes("orang@"),
    );
    const log = fs.readFileSync(path.join(root, "logs", "transform-load.jsonl"), "utf8");
    assert.ok(!log.includes("orang@") && !log.includes("example.test"));
    const state = JSON.parse(fs.readFileSync(path.join(root, "state", "transform-load.json"), "utf8"));
    assert.equal(state.status, "failed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
