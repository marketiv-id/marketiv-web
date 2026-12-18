/**
 * Integrasi jalur --require-empty untuk target "prod" pada Postgres LOKAL (harness local-pg). DILEWATI bila
 * SUPABASE_STAGING_DB_URL tidak ada. "Prod-like" = DB klon lokal + label target "prod" yang diinjeksikan langsung ke
 * runTransformLoad/PgAuthAdmin helpers: TIDAK ADA koneksi ke Supabase nyata dan guard URL/ref tidak dilewati di sini
 * (guard diuji di lib/__tests__/guard-prod.test.ts dan prod-target.test.ts).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { pgCountAuthUsers } from "../lib/auth-port.ts";
import { PgStoragePort } from "../lib/copy-storage-ports.ts";
import { PrereqError } from "../lib/exit.ts";
import { openRunDir } from "../lib/run-dir.ts";
import { runTransformLoad, type TransformOptions } from "../lib/transform-run.ts";
import { PgTarget, type TargetDb } from "../lib/transform-target.ts";
import { TABLES } from "../mapping.ts";
import { SKIP_PG, createTemplateDb, dropDb, prepare, withPool, type Prepared } from "./transform-helpers.ts";

const opts = { skip: SKIP_PG };
let template = "";
before(async () => {
  if (!SKIP_PG) template = await createTemplateDb();
});
after(async () => {
  if (template) await dropDb(template);
});

const ALL_DATA_TABLES = [...new Set([...TABLES.filter((t) => !t.skip).map((t) => t.pg), "wallets"])].sort();

async function load(p: Prepared, over: Partial<TransformOptions>, spyCount?: string[][]) {
  return withPool(p.dbUrl, async (pool) => {
    const inner = new PgTarget(pool);
    const db: TargetDb = spyCount
      ? new Proxy(inner, {
          get(target, prop, recv) {
            if (prop === "countRows") {
              return async (tables: string[]) => {
                spyCount.push([...tables].sort());
                return target.countRows(tables);
              };
            }
            const v = Reflect.get(target, prop, recv) as unknown;
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        })
      : inner;
    const run = openRunDir({ runDir: p.runDir, kind: "test", target: "prod" });
    return runTransformLoad({ run, kind: "test", target: "prod", db, dryRun: false, batchSize: 50, resume: false, requireEmpty: true, refresh: false, allowReject: [], quiet: true, ...over });
  });
}

test("prod --require-empty: target kosong (akun hasil import-users boleh ada) → memuat penuh, exit 0", opts, async () => {
  const p = await prepare(template, "pe-empty");
  try {
    const spy: string[][] = [];
    const r = await load(p, {}, spy);
    assert.equal(r.exitCode, 0);
    // panggilan countRows: (1) assertSchemaReady (cek keberadaan skema; termasuk legacy_user_map), (2) pengecekan --require-empty
    const check = spy.at(-1) as string[];
    assert.equal(spy.length, 2);
    assert.deepEqual(check, ALL_DATA_TABLES);
    assert.equal(check.includes("legacy_user_map"), false); // hasil import-users tidak dianggap "tidak kosong"
    assert.equal(check.includes("migration_rejects"), false);
  } finally {
    await p.cleanup();
  }
});

test("prod --require-empty: pengecekan mencakup SEMUA tabel data walau --only menyempit; target lain tetap menyempit (regresi)", opts, async () => {
  const p = await prepare(template, "pe-only");
  try {
    const prodSpy: string[][] = [];
    const rp = await load(p, { only: ["tahap1"], dryRun: false }, prodSpy);
    assert.equal(rp.exitCode, 0);
    assert.deepEqual(prodSpy.at(-1), ALL_DATA_TABLES);
    // pembanding: target non-prod dengan --only tahap1 hanya mengecek tabel tahap itu (perilaku lama tidak berubah)
    const p2 = await prepare(template, "pe-only2");
    try {
      const localSpy: string[][] = [];
      await withPool(p2.dbUrl, async (pool) => {
        const inner = new PgTarget(pool);
        const db = new Proxy(inner, {
          get(target, prop, recv) {
            if (prop === "countRows") return async (tables: string[]) => (localSpy.push([...tables].sort()), target.countRows(tables));
            const v = Reflect.get(target, prop, recv) as unknown;
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        }) as TargetDb;
        const run = openRunDir({ runDir: p2.runDir, kind: "test", target: "local" });
        await runTransformLoad({ run, kind: "test", target: "local", db, dryRun: false, only: ["tahap1"], batchSize: 50, resume: false, requireEmpty: true, refresh: false, allowReject: [], quiet: true });
      });
      const narrow = localSpy.at(-1) as string[];
      assert.ok(narrow.length < ALL_DATA_TABLES.length, `non-prod menyempit: ${narrow.length} < ${ALL_DATA_TABLES.length}`);
    } finally {
      await p2.cleanup();
    }
  } finally {
    await p.cleanup();
  }
});

test("prod --require-empty: tabel tidak kosong → PrereqError (exit 5) sebelum menulis; --dry-run melewati", opts, async () => {
  const p = await prepare(template, "pe-dirty");
  try {
    assert.equal((await load(p, {})).exitCode, 0); // muat pertama
    await assert.rejects(() => load(p, {}), (e) => e instanceof PrereqError && /tidak kosong/.test((e as Error).message));
    // tahap sempit pun ditolak di prod (cakupan penuh)
    await assert.rejects(() => load(p, { only: ["tahap1"] }), PrereqError);
    // dry-run tidak menulis: tidak dicek
    const dry = await load(p, { dryRun: true });
    assert.equal(dry.exitCode, 0);
  } finally {
    await p.cleanup();
  }
});

test("prod --require-empty: --resume tanpa state sebelumnya tetap dicek; dengan state sebelumnya melewati; non-prod melewati", opts, async () => {
  const p = await prepare(template, "pe-resume");
  try {
    assert.equal((await load(p, {})).exitCode, 0);
    // run-dir BARU (tanpa state) + --resume + target berisi → ditolak (celah ditutup)
    const fresh = await prepare(template, "pe-resume2");
    try {
      assert.equal((await load(fresh, {})).exitCode, 0);
      // salin kondisi: hapus state di run-dir `fresh` lalu resume
      const fs = await import("node:fs");
      const path = await import("node:path");
      fs.rmSync(path.join(fresh.runDir, "state", "transform-load.json"), { force: true });
      await assert.rejects(() => load(fresh, { resume: true }), PrereqError);
    } finally {
      await fresh.cleanup();
    }
    // state ada (muat pertama meninggalkan state) → resume sah melewati pengecekan
    const again = await load(p, { resume: true });
    assert.equal(again.exitCode, 0);
  } finally {
    await p.cleanup();
  }
});

test("pengecekan kosong untuk import-users/copy-storage: pgCountAuthUsers dan PgStoragePort.countObjects pada Postgres lokal", opts, async () => {
  const p = await prepare(template, "pe-counts"); // seedAccounts mengisi auth.users
  try {
    await withPool(p.dbUrl, async (pool) => {
      assert.equal(await pgCountAuthUsers(pool), p.data.authUsers.length);
      const store = new PgStoragePort(pool, "/tmp/tidak-dipakai-countObjects", "local");
      assert.equal(await store.countObjects(), 0);
      await pool.query("insert into storage.objects (bucket_id, name, owner, metadata) values ('logos', 'u/f.png', null, '{}'::jsonb)");
      assert.equal(await store.countObjects(), 1);
      await pool.query("delete from auth.users");
      assert.equal(await pgCountAuthUsers(pool), 0);
    });
  } finally {
    await p.cleanup();
  }
});
