/**
 * Uji integrasi transform-load pada Postgres lokal (harness local-pg). DILEWATI bila SUPABASE_STAGING_DB_URL tidak ada.
 * Setiap uji memakai database sendiri (klon template) dan menjalankan skrip sebagai proses anak, --target local.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { TABLES } from "../mapping.ts";
import { ledgerDirection } from "../lib/transform-ledger.ts";
import { ALL_TABLE_IDS } from "../lib/transform-fixture.ts";
import type { TransformReport } from "../lib/transform-run.ts";
import {
  SKIP_PG,
  createTemplateDb,
  dropDb,
  prepare,
  publicTables,
  readRejectFiles,
  runScript,
  tableChecksums,
  withPool,
  type Prepared,
} from "./transform-helpers.ts";

const opts = { skip: SKIP_PG };
let template = "";
before(async () => {
  if (!SKIP_PG) template = await createTemplateDb();
});
after(async () => {
  if (template) await dropDb(template);
});

const LOAD_TABLES = TABLES.filter((t) => !t.skip && t.pg !== "wallets").map((t) => t.pg);
const ALL_CHECK = [...LOAD_TABLES, "wallets", "legacy_user_map", "migration_rejects"];

function load(p: Prepared, extra: string[] = []) {
  return runScript("transform-load.ts", ["--target", "local", "--run-dir", p.runDir, "--batch-size", "50", ...extra], p.dbUrl);
}
function lastReport(p: Prepared): TransformReport {
  const dir = path.join(p.runDir, "reports");
  const files = fs.readdirSync(dir).filter((f) => f.startsWith("transform-load-")).sort();
  return JSON.parse(fs.readFileSync(path.join(dir, files.at(-1)!), "utf8")) as TransformReport;
}
async function q<T = Record<string, unknown>>(p: Prepared, sql: string, params: unknown[] = []): Promise<T[]> {
  return withPool(p.dbUrl, async (pool) => (await pool.query(sql, params)).rows as T[]);
}
const rowCounts = async (p: Prepared): Promise<Record<string, number>> =>
  Object.fromEntries(Object.entries(await tableChecksums(p.dbUrl, LOAD_TABLES.concat("wallets"))).map(([k, v]) => [k, v.n]));

test("fixture bersih termuat 100% (reject 0), saldo wallet = ledger, finance_reconciliation diff = 0", opts, async (t) => {
  const p = await prepare(template, "clean");
  try {
    const r = load(p, ["--require-empty"]);
    assert.equal(r.status, 0, r.stderr.slice(-2000));
    const report = lastReport(p);
    assert.equal(report.exitCode, 0);
    assert.equal(report.path, "pg");
    assert.deepEqual(report.unallowedRejects, {});
    assert.equal(report.reconciliationDiffRows, 0);
    assert.equal(readRejectFiles(p.runDir).length, 0);
    assert.equal((await q(p, "select 1 from public.migration_rejects")).length, 0);

    const counts = await rowCounts(p);
    for (const [table, n] of Object.entries(p.data.expected.loaded)) assert.equal(counts[table], n, `jumlah ${table}`);
    for (const [table, s] of Object.entries(report.tables)) if (table !== "wallets") assert.equal(s.rejected, 0, table);

    // wallet dari ledger (bukan dari kolom Appwrite): per user
    const wallets = await q<{ user_id: string; balance: string; pending_balance: string }>(p, "select user_id::text, balance::text, pending_balance::text from public.wallets");
    const byUser = new Map(wallets.map((w) => [w.user_id, w]));
    for (const [legacy, bal] of Object.entries(p.data.expected.walletBalances)) assert.equal(Number(byUser.get(p.map.get(legacy)!)!.balance), bal, `saldo ${legacy}`);
    assert.ok(wallets.every((w) => Number(w.pending_balance) === 0));
    assert.equal((await q(p, "select 1 from public.finance_reconciliation where diff <> 0")).length, 0);
    assert.ok(Number((await q<{ s: string }>(p, "select sum(balance)::text s from public.wallets"))[0].s) > 0);

    // transformasi
    const camp = await q<{ id: string; status: string; budget: string; remaining_budget: string; spent_amount: string; published_at: string | null }>(p, "select id, status, budget::text, remaining_budget::text, spent_amount::text, published_at::text from public.campaigns where id like 'camp_a1_%' order by id");
    assert.equal(camp.length, 2);
    for (const c of camp) assert.deepEqual([c.status, c.budget, c.remaining_budget, c.spent_amount, c.published_at], ["draft", "50000", "0", "0", null]);
    assert.equal((await q<{ status: string }>(p, "select status from public.campaigns where id = 'camp_1'"))[0].status, "active");
    const roles = await q<{ email: string; role: string; status: string }>(p, "select email, role, status from public.users order by email");
    assert.deepEqual(roles.filter((u) => u.role === "admin").map((u) => u.email), ["admin@example.test"]);
    assert.equal(roles.find((u) => u.email === "fakeadmin@example.test")!.role, "creator"); // admin palsu diturunkan
    assert.ok(roles.every((u) => u.email === u.email.toLowerCase()));
    assert.equal(roles.find((u) => u.email === "creator2@example.test")!.role, "creator");
    // A6: $id lama baris users tersimpan di legacy_user_map
    const lmap = await q<{ n: string }>(p, "select count(*)::text n from public.legacy_user_map where legacy_users_row_id is not null");
    assert.equal(Number(lmap[0].n), p.data.tables.users.length);
    // pass kedua + backfill + file dibagikan
    assert.equal((await q<{ offer_id: string }>(p, "select offer_id from public.conversations where id = 'conv_1'"))[0].offer_id, "offer_1");
    assert.equal((await q<{ offer_id: string | null }>(p, "select offer_id from public.conversations where id = 'conv_3'"))[0].offer_id, null);
    assert.equal((await q<{ s: string }>(p, "select shared_with_order_id s from public.user_files where id = 'ufile_1'"))[0].s, "order_2");
    assert.equal((await q<{ s: string | null }>(p, "select shared_with_order_id s from public.user_files where id = 'ufile_3'"))[0].s, null);
    const usage = await q<{ user_id: string; used_bytes: string; file_count: number }>(p, "select user_id::text, used_bytes::text, file_count from public.user_storage_usage");
    assert.equal(usage.length, p.data.tables.users.length); // satu per user termigrasi (sumber + backfill)
    const c2 = usage.find((u) => u.user_id === p.map.get(p.data.authIds.creator2))!;
    assert.deepEqual([c2.used_bytes, c2.file_count], ["1024", 1]); // backfill dari user_files aktif
    // brief: v2 menang + jsonb
    const brief = await q<{ objective: string; do_and_dont: { do: string[] }; materials: string[] }>(p, "select objective, do_and_dont, materials from public.campaign_briefs where campaign_id = 'camp_1'");
    assert.equal(brief[0].objective, "baru");
    assert.deepEqual(brief[0].do_and_dont.do, ["Sebut nama warung"]);
    assert.deepEqual(brief[0].materials, ["https://example.test/m1"]);
    // deadline: tanpa zona = WIB; dengan zona dihormati
    const dl = await q<{ id: string; d: string }>(p, "select id, to_char(deadline at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI') d from public.offers order by id");
    assert.deepEqual(dl.map((x) => x.d), ["2026-11-30T17:00", "2026-12-15T03:00", "2026-12-10T03:00"]);
    // $createdAt/$updatedAt dipertahankan (insert tidak memicu trigger updated_at)
    const src = p.data.tables.campaigns.find((c) => c.$id === "camp_1")!;
    const dbc = await q<{ c: string; u: string }>(p, "select to_char(created_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') c, to_char(updated_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') u from public.campaigns where id = 'camp_1'");
    assert.deepEqual([dbc[0].c, dbc[0].u], [src.$createdAt, src.$updatedAt]);
    // URL lama dimuat apa adanya (copy-storage yang memetakan)
    const logo = await q<{ logo_url: string }>(p, "select logo_url from public.umkm_profiles where logo_url is not null");
    assert.match(logo[0].logo_url, /\/storage\/buckets\/logos\/files\/file_logo_1\/view\?project=/);
    assert.equal((await q<{ s: string }>(p, "select storage_file_id s from public.user_files where id = 'ufile_1'"))[0].s, "file_deliv_1");
    assert.equal((await q<{ s: string }>(p, "select file_id s from public.deliverables where id = 'deliv_2'"))[0].s, "ufile_1");
    assert.equal((await q<{ s: string }>(p, "select portfolio_url s from public.creator_portfolios"))[0].s, "https://example.test/p/1");
    // otp_rate_limits tidak dimigrasi
    assert.equal((await q(p, "select 1 from public.otp_rate_limits")).length, 0);
    assert.equal(report.tables.otp_rate_limits.notes.tidak_dimigrasi, 1);
    // durasi per tahap tercatat (bukti)
    assert.ok(Object.keys(report.stages).length === 7);
    t.diagnostic(`durasi tahap (ms): ${JSON.stringify(Object.fromEntries(Object.entries(report.stages).map(([k, v]) => [k, v.ms])))} total=${report.totalMs}`);
    // state/checkpoint
    const state = JSON.parse(fs.readFileSync(path.join(p.runDir, "state", "transform-load.json"), "utf8"));
    assert.equal(state.status, "done");
    for (let n = 1; n <= 7; n++) assert.equal(state.counts[`stage.${n}.done`], 1);
  } finally {
    await p.cleanup();
  }
});

test("run kedua identik (jumlah baris + checksum agregat per tabel sama); saldo dan updated_at tidak berubah", opts, async () => {
  const p = await prepare(template, "idem", { anomalies: true });
  try {
    const allow = ["--allow-reject", p.data.expected.allowReject];
    assert.equal(load(p, allow).status, 0);
    const before = await tableChecksums(p.dbUrl, ALL_CHECK);
    const walletsBefore = await q(p, "select * from public.wallets order by id");

    const second = load(p, allow);
    assert.equal(second.status, 0, second.stderr.slice(-1500));
    const afterSums = await tableChecksums(p.dbUrl, ALL_CHECK);
    assert.deepEqual(afterSums, before);
    assert.deepEqual(await q(p, "select * from public.wallets order by id"), walletsBefore);
    const rep = lastReport(p);
    for (const [table, s] of Object.entries(rep.tables)) {
      if (table === "otp_rate_limits") continue;
      assert.equal(s.loaded, 0, `${table}: tidak ada baris baru di run kedua`);
    }
    assert.equal(rep.tables.wallets.existing, p.data.expected.loaded.wallets);
    // reject di run kedua idempoten: sama dengan run pertama
    assert.equal(Number((await q<{ n: string }>(p, "select count(*)::text n from public.migration_rejects"))[0].n), before.migration_rejects.n);
  } finally {
    await p.cleanup();
  }
});

test("tanpa --refresh saldo/kolom TIDAK ditimpa; --refresh menimpa dari sumber dan menjaga updated_at sumber (trigger dimatikan sementara)", opts, async () => {
  const p = await prepare(template, "refresh");
  try {
    assert.equal(load(p).status, 0);
    const uid = p.map.get(p.data.authIds.creator1)!;
    const realBalance = (await q<{ b: string }>(p, "select balance::text b from public.wallets where user_id = $1", [uid]))[0].b;
    await q(p, "update public.wallets set balance = balance + 777 where user_id = $1", [uid]); // tampering
    await q(p, "update public.campaigns set title = 'DIUBAH' where id = 'camp_1'");
    const walletTouched = (await q<{ u: string }>(p, "select updated_at::text u from public.wallets where user_id = $1", [uid]))[0].u;

    assert.equal(load(p).status, 1); // finance_reconciliation sekarang menunjukkan selisih (tampering) → exit 1
    assert.equal((await q<{ b: string }>(p, "select balance::text b from public.wallets where user_id = $1", [uid]))[0].b, String(Number(realBalance) + 777), "default DO NOTHING: saldo tidak ditimpa");
    assert.equal((await q<{ t: string }>(p, "select title t from public.campaigns where id = 'camp_1'"))[0].t, "DIUBAH");
    assert.equal(lastReport(p).reconciliationDiffRows, 1);
    assert.equal((await q<{ u: string }>(p, "select updated_at::text u from public.wallets where user_id = $1", [uid]))[0].u, walletTouched);

    const refreshed = load(p, ["--refresh"]);
    assert.equal(refreshed.status, 0, refreshed.stderr.slice(-1500));
    assert.equal((await q<{ b: string }>(p, "select balance::text b from public.wallets where user_id = $1", [uid]))[0].b, realBalance, "--refresh memulihkan saldo dari ledger");
    assert.equal((await q<{ t: string }>(p, "select title t from public.campaigns where id = 'camp_1'"))[0].t, "Promo bakso");
    // updated_at = nilai sumber, BUKAN now() (trigger set_updated_at dimatikan selama refresh dan dinyalakan lagi)
    const src = p.data.tables.campaigns.find((c) => c.$id === "camp_1")!;
    const u = await q<{ u: string }>(p, "select to_char(updated_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') u from public.campaigns where id = 'camp_1'");
    assert.equal(u[0].u, src.$updatedAt);
    const trg = await q<{ n: string }>(p, "select count(*)::text n from pg_trigger where tgname = 'set_updated_at' and tgenabled = 'D'");
    assert.equal(trg[0].n, "0", "trigger set_updated_at aktif kembali");
    assert.ok(lastReport(p).tables.campaigns.refreshed > 0);
  } finally {
    await p.cleanup();
  }
});

test("--require-empty menolak run kedua dengan exit 5 (pesan hanya nama tabel); run bersih lolos", opts, async () => {
  const p = await prepare(template, "reqempty");
  try {
    assert.equal(load(p, ["--require-empty"]).status, 0);
    const second = load(p, ["--require-empty"]);
    assert.equal(second.status, 5);
    assert.match(second.stderr, /--require-empty: tabel target tidak kosong: users/);
    assert.ok(!second.stderr.includes("@example.test"));
    // tidak ada yang berubah oleh run yang ditolak
    assert.equal(Number((await q<{ n: string }>(p, "select count(*)::text n from public.users"))[0].n), p.data.expected.loaded.users);
  } finally {
    await p.cleanup();
  }
});

test("fixture anomali: reject PERSIS = expected.json (berkas + migration_rejects), exit 1; --allow-reject → exit 0; catatan sesuai", opts, async (t) => {
  const p = await prepare(template, "anom", { anomalies: true });
  try {
    const r = load(p);
    assert.equal(r.status, 1, r.stderr.slice(-1500));
    const want = p.data.expected.rejects.map((x) => ({ table: x.table, id: x.id, reason: x.reason })).sort((a, b) => `${a.table}|${a.id}|${a.reason}`.localeCompare(`${b.table}|${b.id}|${b.reason}`));
    assert.deepEqual(readRejectFiles(p.runDir), want);
    const inDb = await q<{ source_table: string; source_id: string; reason: string; detail: Record<string, unknown> }>(p, "select source_table, source_id, reason, detail from public.migration_rejects");
    assert.deepEqual(
      inDb.map((x) => ({ table: x.source_table, id: x.source_id, reason: x.reason })).sort((a, b) => `${a.table}|${a.id}|${a.reason}`.localeCompare(`${b.table}|${b.id}|${b.reason}`)),
      want,
    );
    // detail tanpa PII
    for (const row of inDb) {
      const s = JSON.stringify(row);
      assert.ok(!s.includes("@") && !s.includes("example.test"), `PII di reject ${row.source_id}`);
    }
    const report = lastReport(p);
    assert.equal(report.exitCode, 1);
    assert.equal(report.reconciliationDiffRows, 0, "wallet dari ledger tetap konsisten walau ada reject");
    t.diagnostic(`reject: ${want.length}; unallowed: ${Object.keys(report.unallowedRejects).length} kelompok`);
    // catatan (notes) sesuai harapan
    for (const [table, notes] of Object.entries(p.data.expected.notes)) {
      for (const [key, n] of Object.entries(notes)) assert.equal(report.tables[table].notes[key], n, `${table}.${key}`);
    }
    // saldo: reward pending tidak dihitung, mature digabung (tidak dobel), wallet bersaldo tanpa ledger = 0 (M-012)
    const bal = async (key: string) => Number((await q<{ b: string }>(p, "select balance::text b from public.wallets where user_id = $1", [p.map.get(p.data.authIds[key])!]))[0].b);
    assert.equal(await bal("umkm3"), 0);
    assert.equal(await bal("googlecreator"), 0);
    assert.equal(await bal("creator2"), 5000 + 3000 - 3000); // + reward lama (mature digabung) − penarikan sukses (admin pemroses tak dikenal tetap termuat); refund/release pending dan withdrawal gagal tanpa reversal tidak terhitung
    assert.equal(await bal("creator1"), 58000); // reward ganda ditolak; saldo legacy 68000 ditandai selisih
    // tabel yang ditolak sebagian tetap termuat sisanya
    const counts = await rowCounts(p);
    for (const [table, n] of Object.entries(p.data.expected.loaded)) assert.equal(counts[table], n, `jumlah ${table}`);

    const ok = load(p, ["--allow-reject", p.data.expected.allowReject]);
    assert.equal(ok.status, 0, ok.stderr.slice(-1500));
    // hanya sebagian diizinkan → tetap exit 1
    const partial = load(p, ["--allow-reject", "wallets:*"]);
    assert.equal(partial.status, 1);
    const rep2 = lastReport(p);
    assert.ok(!Object.keys(rep2.unallowedRejects).some((k) => k.startsWith("wallets:")));
    assert.ok(Object.keys(rep2.unallowedRejects).some((k) => k.startsWith("users:")));
  } finally {
    await p.cleanup();
  }
});

test("--dry-run: tidak menulis apa pun ke DB/state; melaporkan rencana", opts, async () => {
  const p = await prepare(template, "dry", { anomalies: true });
  try {
    const r = load(p, ["--dry-run"]);
    assert.equal(r.status, 1); // reject tingkat-JS (user_tidak_dikenal, ...) tetap terdeteksi
    const rep = lastReport(p);
    assert.equal(rep.dryRun, true);
    assert.equal(rep.tables.users.planned, p.data.tables.users.length - 1); // ghost ditolak di sisi JS; unique email baru ketahuan di DB
    for (const [table, n] of Object.entries(await tableChecksums(p.dbUrl, [...LOAD_TABLES, "wallets", "migration_rejects"]))) assert.equal(n.n, 0, `${table} harus kosong`);
    assert.ok(!fs.existsSync(path.join(p.runDir, "state", "transform-load.json")));
    assert.equal(readRejectFiles(p.runDir).length, 0, "dry-run tidak menulis berkas reject");
  } finally {
    await p.cleanup();
  }
});

test("--only / --limit / argumen salah; legacy_user_map kosong = prasyarat (exit 5); manifest hilang = exit 5", opts, async () => {
  const p = await prepare(template, "only");
  try {
    assert.equal(runScript("transform-load.ts", ["--target", "local", "--run-dir", p.runDir, "--only", "bukan_tabel"], p.dbUrl).status, 2);
    assert.equal(load(p, ["--only", "users,appeals"]).status, 0);
    const c = await rowCounts(p);
    assert.equal(c.users, p.data.tables.users.length);
    assert.equal(c.appeals, 1);
    assert.equal(c.campaigns, 0);
    assert.equal(c.wallets, 0);
    // tahap 7 tanpa ledger termuat: wallet dibangun dari ledger (kosong) → saldo 0, dan wallet legacy bersaldo ditandai (M-012)
    assert.equal(load(p, ["--only", "tahap7"]).status, 1);
    assert.ok("wallets:wallet_tanpa_ledger" in lastReport(p).unallowedRejects);
    assert.equal((await rowCounts(p)).wallets, p.data.tables.users.length);
    assert.equal(Number((await q<{ s: string }>(p, "select coalesce(sum(balance), 0)::text s from public.wallets"))[0].s), 0);

    const lim = await prepare(template, "limit");
    try {
      assert.equal(load(lim, ["--limit", "1"]).status, 1); // FK anak ditolak karena induk dibatasi → ada reject
      assert.equal((await rowCounts(lim)).users, 1);
    } finally {
      await lim.cleanup();
    }
    await q(p, "delete from public.legacy_user_map");
    const empty = load(p, []);
    assert.equal(empty.status, 5);
    assert.match(empty.stderr, /legacy_user_map kosong/);
    fs.rmSync(path.join(p.runDir, "export", "manifest.json"));
    assert.equal(load(p, []).status, 5);
  } finally {
    await p.cleanup();
  }
});

test("satu transaksi per tahap + --resume: kegagalan di tahap 5 memutar balik tahap itu saja; resume melanjutkan tanpa mengulang tahap selesai", opts, async () => {
  const p = await prepare(template, "resume");
  try {
    // paksa error NON-baris (bukan 22/23) saat INSERT revisions (tahap 5) → run berhenti
    await q(p, "create function public.i3_boom() returns trigger language plpgsql as $$ begin raise exception 'boom uji' using errcode = 'P0001'; end $$");
    await q(p, "create trigger i3_boom before insert on public.revisions for each row execute function public.i3_boom()");
    const failed = load(p);
    assert.equal(failed.status, 4);
    const state = JSON.parse(fs.readFileSync(path.join(p.runDir, "state", "transform-load.json"), "utf8"));
    assert.equal(state.status, "failed");
    for (const n of [1, 2, 3, 4]) assert.equal(state.counts[`stage.${n}.done`], 1);
    assert.equal(state.counts["stage.5.done"], undefined);
    const mid = await rowCounts(p);
    assert.equal(mid.orders, p.data.expected.loaded.orders); // tahap 4 utuh
    assert.equal(mid.payments, 0); // tahap 5 digulung balik seluruhnya (payments dimuat sebelum revisions)
    assert.equal(mid.deliverables, 0);
    assert.equal(mid.transactions, 0);

    await q(p, "drop trigger i3_boom on public.revisions");
    const resumed = load(p, ["--resume"]);
    assert.equal(resumed.status, 0, resumed.stderr.slice(-1500));
    const rep = lastReport(p);
    for (const k of ["tahap1", "tahap2", "tahap3", "tahap4"]) assert.equal(rep.stages[k].skipped, true, k);
    const counts = await rowCounts(p);
    for (const [table, n] of Object.entries(p.data.expected.loaded)) assert.equal(counts[table], n, `jumlah ${table}`);
    assert.equal(rep.reconciliationDiffRows, 0);
  } finally {
    await p.cleanup();
  }
});

test("skema: kolom DB tiap tabel termuat tercakup mapping (kecuali yang diturunkan); ledger_direction SQL = ledgerDirection JS", opts, async () => {
  const p = await prepare(template, "schema");
  try {
    const cols = await q<{ table_name: string; column_name: string }>(p, "select table_name, column_name from information_schema.columns where table_schema = 'public'");
    const derived = new Set(["user_files.shared_with_order_id"]);
    for (const t of TABLES) {
      const mapped = new Set(Object.values(t.columns).map((c) => c.pg).concat(["id", "created_at", "updated_at"]));
      for (const c of cols.filter((x) => x.table_name === t.pg)) assert.ok(mapped.has(c.column_name) || derived.has(`${t.pg}.${c.column_name}`), `${t.pg}.${c.column_name} tidak dipetakan`);
      for (const c of mapped) assert.ok(cols.some((x) => x.table_name === t.pg && x.column_name === c), `${t.pg}.${c} tidak ada di DB`);
    }
    assert.equal((await publicTables(p.dbUrl)).length, 35);
    const types = ["release", "refund", "withdrawal_reversal", "mature", "withdrawal", "payment", "fee", "lainnya"];
    for (const ty of types) {
      assert.equal(Number((await q<{ d: number }>(p, "select private.ledger_direction($1) d", [ty]))[0].d), ledgerDirection(ty), ty);
    }
    assert.deepEqual(ALL_TABLE_IDS.length, 32);
  } finally {
    await p.cleanup();
  }
});

test("dataset --synthetic-ledger (gladi D9): termuat penuh, ledger non-nol, finance_reconciliation diff = 0, durasi per tahap tercatat", opts, async (t) => {
  const p = await prepare(template, "d9", { syntheticLedger: true, scale: 2 });
  try {
    const r = load(p, ["--require-empty"]);
    assert.equal(r.status, 0, r.stderr.slice(-1500));
    const report = lastReport(p);
    assert.deepEqual(report.unallowedRejects, {});
    assert.equal(report.reconciliationDiffRows, 0);
    const counts = await rowCounts(p);
    for (const [table, n] of Object.entries(p.data.expected.loaded)) assert.equal(counts[table], n, `jumlah ${table}`);
    assert.ok(counts.transactions > 100 && counts.wallets > 40);
    const wanted = Object.values(p.data.expected.walletBalances).reduce((a, b) => a + b, 0);
    const got = Number((await q<{ s: string }>(p, "select coalesce(sum(balance), 0)::text s from public.wallets"))[0].s);
    assert.equal(got, wanted);
    assert.ok(got > 0);
    assert.equal((await q(p, "select 1 from public.finance_reconciliation where diff <> 0")).length, 0);
    // run kedua: tidak ada perubahan
    const before = await tableChecksums(p.dbUrl, ALL_CHECK);
    assert.equal(load(p).status, 0);
    assert.deepEqual(await tableChecksums(p.dbUrl, ALL_CHECK), before);
    t.diagnostic(`D9 skala: ${counts.users} user, ${counts.transactions} ledger, durasi tahap (ms) ${JSON.stringify(Object.fromEntries(Object.entries(report.stages).map(([k, v]) => [k, v.ms])))} total=${report.totalMs}`);
  } finally {
    await p.cleanup();
  }
});

test("tidak ada PII/rahasia di stdout, stderr, log, laporan, state, dan berkas reject (anomali + run kedua)", opts, async () => {
  const p = await prepare(template, "leak", { anomalies: true });
  try {
    const outputs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = load(p);
      assert.equal(r.status, 1);
      outputs.push(r.stdout, r.stderr);
    }
    for (const sub of ["logs", "reports", "rejects", "state"]) {
      for (const f of fs.readdirSync(path.join(p.runDir, sub))) outputs.push(fs.readFileSync(path.join(p.runDir, sub, f), "utf8"));
    }
    outputs.push(fs.readFileSync(path.join(p.runDir, "run.json"), "utf8"));
    const all = outputs.join("\n");
    assert.ok(all.length > 5000);
    for (const bad of ["@", "example.test", "argon2", "$argon2", "Akun Uji", "Warung Uji", "Kreator Uji", "Rekening Uji", "appwrite.io", "SUPABASE_SERVICE_ROLE_KEY", "local-test-key"]) {
      assert.ok(!all.includes(bad), `bocor: ${bad}`);
    }
    // baris di DB: reject detail kosong dari isi baris
    const details = await q<{ detail: Record<string, unknown> }>(p, "select detail from public.migration_rejects where detail <> '{}'::jsonb");
    for (const d of details) assert.deepEqual(Object.keys(d.detail).sort(), ["field"]);
  } finally {
    await p.cleanup();
  }
});

test("tautan conversations.offer_id yang gagal (offer tidak ada) ditolak per tautan; percakapannya tetap termuat tanpa offer_id", opts, async () => {
  const p = await prepare(template, "link", { anomalies: true });
  try {
    load(p);
    const row = await q<{ offer_id: string | null }>(p, "select offer_id from public.conversations where id = 'conv_bad_offer'");
    assert.equal(row.length, 1);
    assert.equal(row[0].offer_id, null);
    assert.ok(readRejectFiles(p.runDir).some((x) => x.table === "conversations" && x.id === "conv_bad_offer" && x.reason === "fk_violation:conversations_offer_id_fkey"));
    assert.equal((await q<{ offer_id: string }>(p, "select offer_id from public.conversations where id = 'conv_2'"))[0].offer_id, "offer_2");
  } finally {
    await p.cleanup();
  }
});

test("S2: load → UPDATE ala copy-storage → --refresh: URL/path hasil copy-storage bertahan; kolom lain tetap di-refresh", opts, async () => {
  const p = await prepare(template, "s2");
  try {
    assert.equal(load(p).status, 0);
    const NEW_LOGO = "https://x.supabase.co/storage/v1/object/public/logos/u/file_logo_1.png";
    const NEW_PATH = "00000000-0000-4000-8000-000000000001/file_deliv_1.png";
    const NEW_DELIV = "https://app.example.test/api/files/ufile_1/url?redirect=1";
    await q(p, "update public.umkm_profiles set logo_url = $1 where logo_url is not null", [NEW_LOGO]);
    await q(p, "update public.user_files set storage_file_id = $1, bucket_id = 'deliverables' where id = 'ufile_1'", [NEW_PATH]);
    await q(p, "update public.deliverables set file_url = $1 where id = 'deliv_2'", [NEW_DELIV]);
    await q(p, "update public.campaigns set title = 'DIUBAH', thumbnail_url = $1 where id = 'camp_1'", ["https://x.supabase.co/storage/v1/object/public/campaign-assets/u/file_thumb_1.png"]);
    const r = load(p, ["--refresh"]);
    assert.equal(r.status, 0, r.stderr.slice(-1500));
    assert.equal((await q<{ v: string }>(p, "select logo_url v from public.umkm_profiles where logo_url is not null"))[0].v, NEW_LOGO);
    const uf = await q<{ s: string; b: string }>(p, "select storage_file_id s, bucket_id b from public.user_files where id = 'ufile_1'");
    assert.deepEqual([uf[0].s, uf[0].b], [NEW_PATH, "deliverables"]);
    assert.equal((await q<{ v: string }>(p, "select file_url v from public.deliverables where id = 'deliv_2'"))[0].v, NEW_DELIV);
    assert.match((await q<{ v: string }>(p, "select thumbnail_url v from public.campaigns where id = 'camp_1'"))[0].v, /supabase\.co/);
    // kolom lain tetap di-refresh dari sumber; user_files lain yang tidak dipetakan kembali ke sumber
    assert.equal((await q<{ t: string }>(p, "select title t from public.campaigns where id = 'camp_1'"))[0].t, "Promo bakso");
    const rep = lastReport(p);
    assert.ok((rep.tables.umkm_profiles.notes.refresh_url_dipertahankan ?? 0) >= 1);
    assert.equal(rep.tables.user_files.notes.refresh_url_dipertahankan, 2);
    assert.ok((rep.tables.deliverables.notes.refresh_url_dipertahankan ?? 0) >= 1);
    // refresh kedua identik
    const sums = await tableChecksums(p.dbUrl, ALL_CHECK);
    assert.equal(load(p, ["--refresh"]).status, 0);
    assert.deepEqual(await tableChecksums(p.dbUrl, ALL_CHECK), sums);
  } finally {
    await p.cleanup();
  }
});

test("review R1: probe ledger lewat DB — refund failed tidak menambah saldo, withdrawal failed tanpa reversal tidak mengurangi, C11 baris sah dimuat, platforms CSV dipecah, wallet_ganda bersaldo", opts, async () => {
  const p = await prepare(template, "probe", { anomalies: true });
  try {
    load(p);
    const bal = async (key: string) => Number((await q<{ b: string }>(p, "select balance::text b from public.wallets where user_id = $1", [p.map.get(p.data.authIds[key])!]))[0]?.b ?? "NaN");
    assert.equal(await bal("umkm2"), 80000, "refund failed 500 tidak menambah saldo");
    assert.equal((await q(p, "select 1 from public.transactions where reference_id in ('escrow_probe_refund','escrow_probe_rel','wd_fail_norev')")).length, 0);
    assert.equal((await q(p, "select 1 from public.withdrawals where id = 'wd_fail_norev'")).length, 1, "baris withdrawals-nya tetap termuat");
    assert.equal((await q<{ u: string }>(p, "select user_id::text u from public.transactions where reference_id = 'order_c11'")).map((x) => x.u).join(), p.map.get(p.data.authIds.umkm1));
    assert.equal(await bal("creator1"), 58000, "mature tanpa referensi tidak mengkredit ganda");
    assert.deepEqual((await q<{ p: string[] }>(p, "select platforms p from public.campaigns where id = 'camp_csv'"))[0].p, ["tiktok", "instagram"]);
    assert.equal((await q<{ x: string | null }>(p, "select processed_by::text x from public.withdrawals where id = 'wd_unk_admin'"))[0].x, null);
    assert.equal((await q<{ s: string }>(p, "select status s from public.withdrawals where id = 'wd_unk_admin'"))[0].s, "succeeded");
    const ganda = await q<{ detail: { field: string } }>(p, "select detail from public.migration_rejects where reason = 'wallet_ganda'");
    assert.deepEqual(ganda.map((g) => g.detail), [{ field: "user_id+balance" }]);
    // created_at pengganti: jatuh ke $createdAt sistem
    const n = await q<{ c: string }>(p, "select to_char(created_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') c from public.notifications where id = 'ntf_badstamp'");
    assert.equal(n[0].c, p.data.tables.notifications.find((x) => x.$id === "ntf_badstamp")!.$createdAt);
  } finally {
    await p.cleanup();
  }
});
