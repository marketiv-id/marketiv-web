/**
 * reset-target: uji unit (tanpa DB) + integrasi (Postgres lokal; dilewati tanpa SUPABASE_STAGING_DB_URL).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";

import { RESET_ORDER, wipeBucket, type StorageApi } from "../lib/transform-reset.ts";
import {
  MIGRATION_DIR,
  SKIP_PG,
  createTemplateDb,
  dropDb,
  prepare,
  publicTables,
  runScript,
  withPool,
} from "./transform-helpers.ts";

/** Storage tiruan: bucket → daftar path objek. list() meniru perilaku Supabase (folder = prefix, id null). */
function fakeStorage(buckets: Record<string, string[]>): StorageApi & { objects: Record<string, Set<string>>; removeCalls: number } {
  const objects: Record<string, Set<string>> = Object.fromEntries(Object.entries(buckets).map(([b, paths]) => [b, new Set(paths)]));
  const api = {
    objects,
    removeCalls: 0,
    async listBuckets() {
      return Object.keys(objects);
    },
    async list(bucket: string, prefix: string, limit: number, offset: number) {
      const pre = prefix ? `${prefix}/` : "";
      const names = new Map<string, boolean>(); // nama → isFolder
      for (const p of objects[bucket]) {
        if (!p.startsWith(pre)) continue;
        const rest = p.slice(pre.length);
        const slash = rest.indexOf("/");
        if (slash === -1) names.set(rest, false);
        else if (!names.has(rest.slice(0, slash))) names.set(rest.slice(0, slash), true);
      }
      return [...names.entries()].sort().slice(offset, offset + limit).map(([name, isFolder]) => ({ name, isFolder }));
    },
    async remove(bucket: string, paths: string[]) {
      api.removeCalls++;
      assert.ok(paths.length <= 100, "remove dalam potongan wajar");
      for (const p of paths) objects[bucket].delete(p);
    },
  };
  return api;
}

test("wipeBucket: rekursif per folder, halaman 100, hanya lewat Storage API; objek >100 dan folder bersarang terhapus semua", async () => {
  const many = Array.from({ length: 250 }, (_, i) => `u1/f${String(i).padStart(3, "0")}.png`);
  const api = fakeStorage({
    "user-files": [...many, "u2/a/b/c.pdf", "u2/x.txt", "root.txt"],
    avatars: ["u1/a.jpg"],
    kosong: [],
  });
  const total = (await Promise.all((await api.listBuckets()).map((b) => wipeBucket(api, b)))).reduce((a, b) => a + b, 0);
  assert.equal(total, 250 + 3 + 1);
  for (const set of Object.values(api.objects)) assert.equal(set.size, 0);
  assert.ok(api.removeCalls >= 4);
  assert.deepEqual(await api.listBuckets(), ["user-files", "avatars", "kosong"], "bucket tidak dihapus");
});

test("RESET_ORDER: 35 tabel unik; anak mendahului induk menurut FK RESTRICT/uang", () => {
  assert.equal(RESET_ORDER.length, 35);
  assert.equal(new Set(RESET_ORDER).size, 35);
  const before = (a: string, b: string): void => assert.ok(RESET_ORDER.indexOf(a) < RESET_ORDER.indexOf(b), `${a} harus dihapus sebelum ${b}`);
  for (const child of ["transactions", "payments", "escrows", "withdrawals", "wallets"]) before(child, "orders");
  before("payments", "campaigns");
  before("payment_events", "payments");
  before("orders", "offers");
  before("campaign_submissions", "campaigns");
  before("campaign_submissions", "campaign_claims");
  before("deliverables", "orders");
  before("ratecard_deliverable_validations", "deliverables");
  before("admin_actions", "users");
  for (const t of RESET_ORDER.filter((x) => x !== "users")) before(t, "users");
});

const reset = (args: string[], env: Record<string, string | undefined> = {}) =>
  spawnSync(process.execPath, [path.join(MIGRATION_DIR, "reset-target.ts"), ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "kunci-uji", ...env } as NodeJS.ProcessEnv,
  });

test("reset-target: tanpa --yes-wipe ditolak (exit 2); prod ditolak (exit 3, guard); staging tanpa pin/ref benar ditolak guard (exit 3)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-rst-"));
  try {
    const noYes = reset(["--target", "local", "--run-dir", path.join(root, "a")]);
    assert.equal(noYes.status, 2);
    assert.match(noYes.stderr, /--yes-wipe/);
    // env uji memuat SUPABASE_URL (env campur) dan reset-target tidak pernah boleh prod: keduanya exit 3
    assert.equal(reset(["--target", "prod", "--yes-wipe", "--run-dir", path.join(root, "b")]).status, 3);
    // staging: SUPABASE_STAGING_REF tidak diset → guard
    const noPin = reset(["--target", "staging", "--yes-wipe", "--confirm-ref", "abcdefghijklmnopqrst", "--run-dir", path.join(root, "c")], { SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" });
    assert.equal(noPin.status, 3);
    // staging: ref pin ada tapi --confirm-ref salah / URL menunjuk project lain
    const wrongConfirm = reset(["--target", "staging", "--yes-wipe", "--confirm-ref", "lain", "--run-dir", path.join(root, "d")], { SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", SUPABASE_STAGING_REF: "abcdefghijklmnopqrst" });
    assert.equal(wrongConfirm.status, 3);
    const otherProject = reset(["--target", "staging", "--yes-wipe", "--confirm-ref", "prodprodprodprodprod", "--run-dir", path.join(root, "e")], { SUPABASE_URL: "https://prodprodprodprodprod.supabase.co", SUPABASE_STAGING_REF: "abcdefghijklmnopqrst" });
    assert.equal(otherProject.status, 3);
    // local tapi URL bukan localhost
    const notLocal = reset(["--target", "local", "--yes-wipe", "--run-dir", path.join(root, "f")], { SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" });
    assert.equal(notLocal.status, 3);
    // run-dir di dalam repo ditolak
    assert.equal(reset(["--target", "local", "--yes-wipe", "--run-dir", path.join(MIGRATION_DIR, ".data-reset-test")]).status, 3);
    assert.ok(!fs.existsSync(path.join(MIGRATION_DIR, ".data-reset-test")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Integrasi (Postgres lokal)
// ---------------------------------------------------------------------------
const opts = { skip: SKIP_PG };
let template = "";
before(async () => {
  if (!SKIP_PG) template = await createTemplateDb();
});
after(async () => {
  if (template) await dropDb(template);
});

async function schemaSnapshot(dbUrl: string): Promise<Record<string, number | string>> {
  return withPool(dbUrl, async (pool) => {
    const one = async (sql: string): Promise<number> => Number(((await pool.query(sql)).rows[0] as { n: string }).n);
    return {
      tables: await one("select count(*)::text n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'"),
      views: await one("select count(*)::text n from information_schema.views where table_schema = 'public'"),
      functions: await one("select count(*)::text n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname in ('public', 'private')"),
      policies: await one("select count(*)::text n from pg_policies where schemaname in ('public', 'storage')"),
      triggers: await one("select count(*)::text n from pg_trigger where not tgisinternal"),
      cron: await one("select count(*)::text n from cron.job"),
      publication: await one("select count(*)::text n from pg_publication_tables where pubname = 'supabase_realtime'"),
      buckets: await one("select count(*)::text n from storage.buckets"),
      constraints: await one("select count(*)::text n from pg_constraint c join pg_namespace s on s.oid = c.connamespace where s.nspname = 'public'"),
      migrationRejectsRls: String(((await pool.query("select relrowsecurity r from pg_class where oid = 'public.migration_rejects'::regclass")).rows[0] as { r: boolean }).r),
    };
  });
}

test("reset-target (pg lokal): setelah reset semua tabel public 0 baris, 35 tabel, view+fungsi utuh, bucket tetap 8, auth.users & storage.objects kosong", opts, async (t) => {
  const p = await prepare(template, "reset", { anomalies: true, syntheticLedger: true });
  try {
    const schemaBefore = await schemaSnapshot(p.dbUrl);
    assert.equal(runScript("transform-load.ts", ["--target", "local", "--run-dir", p.runDir, "--allow-reject", p.data.expected.allowReject], p.dbUrl).status, 0);
    // objek storage sintetis (shim lokal: DELETE langsung diizinkan)
    await withPool(p.dbUrl, async (pool) => {
      await pool.query("insert into storage.objects (bucket_id, name) values ('user-files', 'u1/a.png'), ('avatars', 'u2/b.jpg')");
    });
    const loaded = await withPool(p.dbUrl, async (pool) => Number(((await pool.query("select count(*)::int n from public.users")).rows[0] as { n: number }).n));
    assert.ok(loaded > 25);

    // dry-run: hanya menghitung
    const dry = runScript("reset-target.ts", ["--target", "local", "--run-dir", p.runDir, "--yes-wipe", "--dry-run"], p.dbUrl);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).tablesAfter, JSON.parse(dry.stdout).tablesBefore);
    assert.equal(await withPool(p.dbUrl, async (pool) => Number(((await pool.query("select count(*)::int n from public.users")).rows[0] as { n: number }).n)), loaded);

    const r = runScript("reset-target.ts", ["--target", "local", "--run-dir", p.runDir, "--yes-wipe"], p.dbUrl);
    assert.equal(r.status, 0, r.stderr.slice(-2000));
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.tablesAfter, 0);
    assert.equal(out.authAfter, 0);
    assert.equal(out.storageRemoved, 2);
    assert.ok(out.tablesBefore > 250 && out.authBefore > 25);
    t.diagnostic(`reset: tabel ${out.tablesBefore}→0, auth ${out.authBefore}→0, storage ${out.storageRemoved}`);

    // semua tabel public kosong
    const tables = await publicTables(p.dbUrl);
    assert.equal(tables.length, 35);
    await withPool(p.dbUrl, async (pool) => {
      for (const tb of tables) assert.equal(Number(((await pool.query(`select count(*)::int n from public."${tb}"`)).rows[0] as { n: number }).n), 0, tb);
      assert.equal(Number(((await pool.query("select count(*)::int n from auth.users")).rows[0] as { n: number }).n), 0);
      assert.equal(Number(((await pool.query("select count(*)::int n from storage.objects")).rows[0] as { n: number }).n), 0);
      assert.equal(Number(((await pool.query("select count(*)::int n from public.finance_reconciliation")).rows[0] as { n: number }).n), 0); // view masih ada & jalan
    });
    // skema/fungsi/view/policy/cron/publication/bucket tidak tersentuh
    assert.deepEqual(await schemaSnapshot(p.dbUrl), schemaBefore);
    assert.equal(schemaBefore.buckets, 8);
    // state & laporan
    const state = JSON.parse(fs.readFileSync(path.join(p.runDir, "state", "reset-target.json"), "utf8"));
    assert.equal(state.status, "done");
    assert.ok(fs.readdirSync(path.join(p.runDir, "reports")).some((f) => f.startsWith("reset-target-")));

    // reset idempoten (target kosong) dan siap untuk gladi 2: muat ulang fixture dengan --require-empty
    assert.equal(runScript("reset-target.ts", ["--target", "local", "--run-dir", p.runDir, "--yes-wipe"], p.dbUrl).status, 0);
  } finally {
    await p.cleanup();
  }
});

test("gladi 2 dari kondisi kosong: load → reset → import ulang akun → load --require-empty menghasilkan hasil identik", opts, async () => {
  const { seedAccounts, tableChecksums } = await import("./transform-helpers.ts");
  const p = await prepare(template, "gladi2", { syntheticLedger: true });
  try {
    const sumsOf = async () => {
      const s = await tableChecksums(p.dbUrl, ["users", "wallets", "transactions", "campaigns", "payments", "orders"]);
      return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.n]));
    };
    assert.equal(runScript("transform-load.ts", ["--target", "local", "--run-dir", p.runDir, "--require-empty"], p.dbUrl).status, 0);
    const first = await sumsOf();
    assert.equal(runScript("reset-target.ts", ["--target", "local", "--run-dir", p.runDir, "--yes-wipe"], p.dbUrl).status, 0);
    await seedAccounts(p.dbUrl, p.data); // pengganti import-users
    const second = runScript("transform-load.ts", ["--target", "local", "--run-dir", p.runDir, "--require-empty"], p.dbUrl);
    assert.equal(second.status, 0, second.stderr.slice(-1500));
    assert.deepEqual(await sumsOf(), first);
  } finally {
    await p.cleanup();
  }
});

test("reset-target lewat REST (klien tiruan): hapus tabel menurut RESET_ORDER lewat API, storage lewat Storage API", async () => {
  const { FakeSupabase } = await import("./transform-fake-rest.ts");
  const { runReset } = await import("../lib/transform-reset.ts");
  const f = new FakeSupabase();
  for (const t of RESET_ORDER) f.rows(t).push({ id: `${t}-1`, legacy_user_id: "l1" });
  const storage = fakeStorage({ avatars: ["u1/a.jpg", "u1/b.jpg"], logos: ["x.png"] });
  const res = await runReset({ target: "staging", pool: null, admin: f as never, storage, dryRun: false });
  assert.equal(res.path, "rest");
  assert.equal(res.ok, true);
  assert.deepEqual(f.calls.filter((c) => c.op === "delete").map((c) => c.table), [...RESET_ORDER]);
  assert.equal(res.storageRemoved, 3);
  assert.equal(Object.values(storage.objects).reduce((n, s) => n + s.size, 0), 0);
  const dry = await runReset({ target: "staging", pool: null, admin: f as never, storage: fakeStorage({ avatars: ["z"] }), dryRun: true });
  assert.equal(dry.storageRemoved, 0);
});

test("reset-target staging lewat pg: objek storage dihapus HANYA lewat Storage API (tidak ada DELETE langsung di storage.objects)", opts, async () => {
  const { runReset } = await import("../lib/transform-reset.ts");
  const p = await prepare(template, "rststg");
  try {
    await withPool(p.dbUrl, async (pool) => {
      await pool.query("insert into storage.objects (bucket_id, name) values ('user-files', 'u1/a.png')");
      const api = fakeStorage({ "user-files": ["u1/a.png"] });
      const res = await runReset({ target: "staging", pool, admin: {} as never, storage: api, dryRun: false });
      assert.equal(res.storageRemoved, 1);
      assert.equal(api.objects["user-files"].size, 0); // dihapus lewat API tiruan
      // baris di storage.objects TIDAK disentuh jalur staging (di Supabase asli Storage API yang menghapusnya)
      assert.equal(Number(((await pool.query("select count(*)::int n from storage.objects")).rows[0] as { n: number }).n), 1);
      assert.equal(res.ok, false, "sisa storage.objects tanpa Storage API asli = belum kosong");
    });
  } finally {
    await p.cleanup();
  }
});

test("reset-target pg: bila DELETE auth.users ditolak (42501) → pakai Admin API untuk menghapus akun", async () => {
  const { runReset } = await import("../lib/transform-reset.ts");
  const deleted: string[] = [];
  let remaining = [{ id: "a1" }, { id: "a2" }];
  const baseRows: Record<string, unknown[]> = { "information_schema.tables": RESET_ORDER.map((t) => ({ table_name: t })) };
  const q = async (text: string) => {
    if (/information_schema\.tables/.test(text)) return { rows: baseRows["information_schema.tables"] };
    if (/DELETE FROM auth\.users/.test(text)) throw Object.assign(new Error("denied"), { code: "42501" });
    if (/FROM auth\.users/.test(text)) return { rows: [{ n: remaining.length }] };
    if (/FROM storage\.objects/.test(text)) return { rows: [{ n: 0 }] };
    if (/count\(\*\)/.test(text)) return { rows: [{ n: 0 }] };
    return { rows: [], rowCount: 0 };
  };
  const client = { query: q, release() {} };
  const pool = { connect: async () => client, query: q };
  const admin = {
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [...remaining] }, error: null }),
        deleteUser: async (id: string) => {
          deleted.push(id);
          remaining = remaining.filter((u) => u.id !== id);
          return { error: null };
        },
      },
    },
  };
  const res = await runReset({ target: "staging", pool: pool as never, admin: admin as never, storage: fakeStorage({}), dryRun: false });
  assert.deepEqual(deleted, ["a1", "a2"]);
  assert.equal(res.ok, true);
});
