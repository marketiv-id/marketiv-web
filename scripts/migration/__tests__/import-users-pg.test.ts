/**
 * Uji integrasi import-users terhadap Postgres LOKAL harness (local-pg) lewat PgAuthAdmin + PgMapStore.
 * Skip otomatis bila SUPABASE_STAGING_DB_URL kosong. Hanya jalan bila URL menunjuk localhost
 * (assertDbUrl target local); selain itu GuardError. Tidak menyentuh jaringan Appwrite/Supabase.
 *
 * Jalankan: SUPABASE_STAGING_DB_URL=$(local-pg/local-pg.sh url) node --test __tests__/import-users-pg.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { PgAuthAdmin } from "../lib/auth-port.ts";
import { EXIT } from "../lib/exit.ts";
import { assertDbUrl } from "../lib/guard.ts";
import { runImportUsers, type ImportUsersOptions } from "../lib/import-users-run.ts";
import { PgMapStore } from "../lib/import-users-store.ts";
import { tmpRun } from "./export-mock.ts";
import { A5_ID, ADMIN_ID, GOOGLE_ID, IMPOSTER_ID, PII, U2_ID, makeFixture, readAllRunText, writeExport } from "./import-users-mock.ts";

const DB_URL = process.env.SUPABASE_STAGING_DB_URL;
const skip = !DB_URL ? "SUPABASE_STAGING_DB_URL kosong (butuh Postgres lokal harness)" : false;
const IDS = [ADMIN_ID, U2_ID, GOOGLE_ID, A5_ID, IMPOSTER_ID];
const MIGRATION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let pool: pg.Pool;

async function cleanup(runIds: string[] = []): Promise<void> {
  await pool.query("delete from public.legacy_user_map where legacy_user_id = any($1::text[])", [IDS]);
  // DB uji lokal dipakai bersama berkas uji pg lain (data tersisa merujuk auth.users): kosongkan dengan cascade.
  await pool.query("truncate auth.users restart identity cascade");
  await pool.query("delete from public.migration_rejects where run_id = any($1::text[]) or source_table = 'auth_users'", [runIds]);
}

before(async () => {
  if (skip || !DB_URL) return;
  assertDbUrl({ target: "local", dbUrl: DB_URL });
  pool = new pg.Pool({ connectionString: DB_URL, max: 2 });
  await cleanup();
});
after(async () => {
  if (skip || !pool) return;
  await cleanup();
  await pool.end();
});

function mkOpts(run: ReturnType<typeof tmpRun>["run"], extra: Partial<ImportUsersOptions> = {}): ImportUsersOptions {
  return { run, kind: "test", target: "local", noPasswords: false, dryRun: false, resume: false, echo: false, ...extra };
}
const deps = () => ({ port: new PgAuthAdmin(pool, "local"), store: new PgMapStore(pool) });

async function snapshot(): Promise<string> {
  const r = await pool.query(
    `select id, email, encrypted_password, email_confirmed_at is not null as confirmed, raw_app_meta_data
       from auth.users where raw_app_meta_data ->> 'legacy_user_id' = any($1::text[]) order by email`,
    [IDS],
  );
  return JSON.stringify(r.rows);
}

test("pg: impor fixture kecil, peta terisi, hash utuh, run ke-2 identik", { skip }, async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    writeExport(t.run, fx);
    const s1 = await runImportUsers(deps(), mkOpts(t.run));
    assert.equal(s1.exitCode, EXIT.OK);
    assert.deepEqual([s1.read, s1.created, s1.skipped_existing, s1.rejected, s1.no_password, s1.admin_marked], [5, 5, 0, 0, 1, 1]);
    assert.equal(s1.map_total, 5);
    assert.equal(s1.verified, true);

    const map = await pool.query("select legacy_user_id, user_id, legacy_users_row_id from public.legacy_user_map where legacy_user_id = any($1::text[]) order by legacy_user_id", [IDS]);
    assert.equal(map.rowCount, 5);
    const rowIds = Object.fromEntries(map.rows.map((r) => [r.legacy_user_id, r.legacy_users_row_id]));
    assert.equal(rowIds[ADMIN_ID], "rowAdmin000000000001");
    assert.equal(rowIds[A5_ID], null, "A5: tanpa baris tabel users");

    const au = await pool.query(
      `select m.legacy_user_id, u.email, u.encrypted_password, u.email_confirmed_at is not null as confirmed, u.raw_app_meta_data
         from public.legacy_user_map m join auth.users u on u.id = m.user_id where m.legacy_user_id = any($1::text[])`,
      [IDS],
    );
    const by = Object.fromEntries(au.rows.map((r) => [r.legacy_user_id, r]));
    assert.equal(by[ADMIN_ID].email, PII.adminEmail);
    assert.equal(by[ADMIN_ID].encrypted_password, fx.hashes.admin);
    assert.equal(by[U2_ID].encrypted_password, fx.hashes.u2);
    assert.equal(by[A5_ID].encrypted_password, fx.hashes.a5);
    assert.equal(by[GOOGLE_ID].encrypted_password, null);
    assert.equal(by[ADMIN_ID].confirmed, true);
    assert.equal(by[U2_ID].confirmed, false);
    assert.equal(by[ADMIN_ID].raw_app_meta_data.role, "admin");
    assert.equal(by[ADMIN_ID].raw_app_meta_data.legacy_user_id, ADMIN_ID);
    assert.equal(by[ADMIN_ID].raw_app_meta_data.migrated_from, "appwrite");
    for (const id of [U2_ID, GOOGLE_ID, A5_ID, IMPOSTER_ID]) assert.equal(by[id].raw_app_meta_data.role, undefined);

    const snap1 = await snapshot();
    const mapSnap1 = JSON.stringify(map.rows);
    const s2 = await runImportUsers(deps(), mkOpts(t.run));
    assert.deepEqual([s2.created, s2.skipped_existing, s2.rejected, s2.map_total, s2.verified], [0, 5, 0, 5, true]);
    assert.equal(await snapshot(), snap1, "auth.users identik (id, hash, metadata)");
    const map2 = await pool.query("select legacy_user_id, user_id, legacy_users_row_id from public.legacy_user_map where legacy_user_id = any($1::text[]) order by legacy_user_id", [IDS]);
    assert.equal(JSON.stringify(map2.rows), mapSnap1);

    const all = readAllRunText(t.run).toLowerCase();
    assert.ok(!all.includes("contoh-pii.test") && !all.includes("$argon2"));
  } finally {
    await cleanup();
    t.cleanup();
  }
});

test("pg: akun sudah ada di auth.users tapi peta kosong = adopsi lewat legacy_user_id (tanpa user ganda, hash tetap)", { skip }, async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    await runImportUsers(deps(), mkOpts(t.run));
    const snap = await snapshot();
    await pool.query("delete from public.legacy_user_map where legacy_user_id = any($1::text[])", [IDS]);
    const s = await runImportUsers(deps(), mkOpts(t.run));
    assert.deepEqual([s.created, s.adopted, s.rejected, s.map_total, s.verified], [0, 5, 0, 5, true]);
    assert.equal(await snapshot(), snap);
  } finally {
    await cleanup();
    t.cleanup();
  }
});

test("pg: email dipakai akun lain = reject di migration_rejects + berkas rejects, exit 1", { skip }, async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    await pool.query(
      "insert into auth.users (id, aud, role, email, raw_app_meta_data) values (gen_random_uuid(), 'authenticated', 'authenticated', $1, '{\"legacy_user_id\":\"orang-lain\"}'::jsonb)",
      [PII.u2Email],
    );
    const s = await runImportUsers(deps(), mkOpts(t.run));
    assert.equal(s.exitCode, EXIT.REJECTS);
    assert.deepEqual([s.created, s.rejected, s.verified], [4, 1, true]);
    const rj = await pool.query("select run_id, source_table, source_id, reason from public.migration_rejects where run_id = $1", [t.run.runId]);
    assert.deepEqual(rj.rows, [{ run_id: t.run.runId, source_table: "auth_users", source_id: U2_ID, reason: "email_dipakai_akun_lain" }]);
    // run ulang dengan run-id sama: unique (run_id, source_table, source_id, reason) mencegah baris ganda
    await runImportUsers(deps(), mkOpts(t.run));
    const rj2 = await pool.query("select count(*)::int as n from public.migration_rejects where run_id = $1", [t.run.runId]);
    assert.equal(rj2.rows[0].n, 1);
  } finally {
    await cleanup([t.run.runId]);
    t.cleanup();
  }
});

test("pg: CLI end-to-end (--auth-backend pg --target local), dry-run lalu nyata; staging + pg ditolak (exit 3)", { skip }, async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const env = {
      ...process.env,
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_SERVICE_ROLE_KEY: "kunci-uji-lokal-bukan-rahasia",
      SUPABASE_STAGING_DB_URL: DB_URL,
    };
    const cli = (...args: string[]) => spawnSync(process.execPath, ["import-users.ts", "--target", "local", "--auth-backend", "pg", "--run-dir", t.run.root, ...args], { cwd: MIGRATION_DIR, env, encoding: "utf8" });

    const dry = cli("--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    const dryOut = JSON.parse(dry.stdout);
    assert.deepEqual([dryOut.dryRun, dryOut.created, dryOut.would_create], [true, 0, 5]);
    assert.equal((await pool.query("select count(*)::int as n from auth.users where raw_app_meta_data ->> 'legacy_user_id' = any($1::text[])", [IDS])).rows[0].n, 0);

    const real = cli();
    assert.equal(real.status, 0, real.stderr);
    const out = JSON.parse(real.stdout);
    assert.deepEqual([out.created, out.read, out.rejected, out.admin_marked, out.no_password, out.verified], [5, 5, 0, 1, 1, true]);
    assert.ok(typeof out.ms === "number");
    assert.ok(!(real.stdout + real.stderr).includes("contoh-pii.test"));
    assert.ok(!(real.stdout + real.stderr).includes("$argon2"));

    const again = JSON.parse(cli().stdout);
    assert.deepEqual([again.created, again.skipped_existing], [0, 5]);

    // --no-passwords lewat CLI: bersihkan dulu, impor ulang tanpa hash.
    await cleanup();
    const np = JSON.parse(cli("--no-passwords").stdout);
    assert.equal(np.no_password, 5);
    assert.equal((await pool.query("select count(*)::int as n from auth.users where raw_app_meta_data ->> 'legacy_user_id' = any($1::text[]) and encrypted_password is not null", [IDS])).rows[0].n, 0);

    const bad = spawnSync(process.execPath, ["import-users.ts", "--target", "staging", "--auth-backend", "pg", "--run-dir", t.run.root], { cwd: MIGRATION_DIR, env, encoding: "utf8" });
    assert.equal(bad.status, EXIT.GUARD, bad.stderr);
  } finally {
    await cleanup();
    t.cleanup();
  }
});
