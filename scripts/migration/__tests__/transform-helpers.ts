/**
 * Pembantu uji integrasi transform-load / reset-target (bukan berkas uji; tidak cocok pola *.test.ts).
 *
 * Uji integrasi butuh Postgres lokal (harness local-pg) dan DILEWATI otomatis bila env
 * SUPABASE_STAGING_DB_URL tidak ada. Setiap uji memakai DATABASE SENDIRI (dikloning dari template yang dibuat
 * sekali per berkas uji), sehingga tidak bentrok dengan uji lain / agen lain yang memakai cluster yang sama.
 *
 * Prasyarat harness: `local-pg.sh up` + `reset` sudah pernah dijalankan di cluster itu (memasang ekstensi stub pg_cron).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { buildFixture, writeFixture, type FixtureData, type FixtureOptions } from "../lib/transform-fixture.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATION_DIR = path.resolve(HERE, "..");
const REPO = path.resolve(HERE, "..", "..", "..");

/** URL DB harness dari env (atau undefined → uji integrasi dilewati). */
export const BASE_DB_URL = process.env.SUPABASE_STAGING_DB_URL;
export const SKIP_PG = BASE_DB_URL ? false : "SUPABASE_STAGING_DB_URL tidak diset (uji integrasi butuh Postgres lokal)";

function urlWithDb(base: string, db: string): string {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
}

async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: urlWithDb(BASE_DB_URL as string, "postgres") });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

const sqlText = (file: string): string =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => !l.startsWith("\\")) // meta-command psql (\set ...)
    .join("\n");

/** Buat DB template berisi shim + semua migration (urut numerik). Mengembalikan nama DB. */
export async function createTemplateDb(): Promise<string> {
  const name = `i3_tpl_${process.pid}_${Date.now() % 100000}`;
  await adminQuery(`CREATE DATABASE "${name}"`);
  const run = async (file: string): Promise<void> => {
    const c = new pg.Client({ connectionString: urlWithDb(BASE_DB_URL as string, name) });
    await c.connect();
    try {
      await c.query(sqlText(file));
    } catch (err) {
      if (/pg_cron/.test((err as Error).message)) {
        throw new Error("ekstensi stub pg_cron belum terpasang: jalankan sekali `local-pg/local-pg.sh up && local-pg/local-pg.sh reset` di cluster ini");
      }
      throw err;
    } finally {
      await c.end();
    }
  };
  await run(path.join(MIGRATION_DIR, "local-pg", "shim.sql"));
  const migDir = path.join(REPO, "supabase", "migrations");
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  for (const f of files) await run(path.join(migDir, f));
  return name;
}

/** Klon template → DB baru; mengembalikan URL koneksinya. */
export async function cloneDb(template: string, label: string): Promise<{ url: string; name: string }> {
  const name = `i3_${label}_${process.pid}_${crypto.randomBytes(3).toString("hex")}`;
  await adminQuery(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  // pengaturan level-database (search_path) tidak ikut kloning
  await adminQuery(`ALTER DATABASE "${name}" SET search_path TO "$user", public, extensions`);
  return { url: urlWithDb(BASE_DB_URL as string, name), name };
}

export async function dropDb(name: string): Promise<void> {
  await adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

export function uuidFor(legacyId: string): string {
  const h = crypto.createHash("sha256").update(`uuid:${legacyId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Simulasi import-users: isi auth.users + public.legacy_user_map dari akun Auth fixture. */
export async function seedAccounts(dbUrl: string, data: FixtureData): Promise<Map<string, string>> {
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  const map = new Map<string, string>();
  try {
    for (const a of data.authUsers) {
      const legacy = String(a.$id);
      const uuid = uuidFor(legacy);
      map.set(legacy, uuid);
      await c.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, created_at, updated_at) VALUES ($1, $2, now(), $3::jsonb, now(), now())",
        [uuid, String(a.email), JSON.stringify({ legacy_user_id: legacy, migrated_from: "appwrite" })],
      );
      await c.query("INSERT INTO public.legacy_user_map (legacy_user_id, user_id) VALUES ($1, $2)", [legacy, uuid]);
    }
  } finally {
    await c.end();
  }
  return map;
}

export interface Prepared {
  dbUrl: string;
  dbName: string;
  runDir: string;
  data: FixtureData;
  map: Map<string, string>;
  cleanup: () => Promise<void>;
}

/** Siapkan DB (klon template) + fixture di run-dir sementara + akun/legacy_user_map. */
export async function prepare(template: string, label: string, fx: FixtureOptions = {}): Promise<Prepared> {
  const { url, name } = await cloneDb(template, label);
  const data = buildFixture(fx);
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `i3-run-${label}-`));
  writeFixture(runDir, data);
  const map = await seedAccounts(url, data);
  return {
    dbUrl: url,
    dbName: name,
    runDir,
    data,
    map,
    cleanup: async () => {
      fs.rmSync(runDir, { recursive: true, force: true });
      await dropDb(name);
    },
  };
}

export interface ScriptResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Jalankan skrip migrasi sebagai proses anak (env terkontrol; tanpa rahasia). */
export function runScript(script: string, args: string[], dbUrl: string, extraEnv: Record<string, string> = {}): ScriptResult {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TZ: process.env.TZ,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "local-test-key-not-a-secret",
    SUPABASE_STAGING_DB_URL: dbUrl,
    ...extraEnv,
  };
  const r = spawnSync(process.execPath, [path.join(MIGRATION_DIR, script), ...args], { env, encoding: "utf8", timeout: 180_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export async function withPool<T>(dbUrl: string, fn: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: dbUrl, max: 2 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

/** Hitungan baris + checksum agregat per tabel public (urut id) → untuk membuktikan idempotensi. */
export async function tableChecksums(dbUrl: string, tables: string[]): Promise<Record<string, { n: number; md5: string }>> {
  return withPool(dbUrl, async (pool) => {
    const out: Record<string, { n: number; md5: string }> = {};
    for (const t of tables) {
      const orderBy = t === "legacy_user_map" ? "legacy_user_id" : t === "migration_rejects" ? "source_table, source_id, reason" : "id";
      const r = await pool.query(
        `SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY ${orderBy})), '') AS md5 FROM public."${t}" x`,
      );
      out[t] = r.rows[0] as { n: number; md5: string };
    }
    return out;
  });
}

export async function publicTables(dbUrl: string): Promise<string[]> {
  return withPool(dbUrl, async (pool) => {
    const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1");
    return r.rows.map((x: { table_name: string }) => x.table_name);
  });
}

/** Baca semua baris <runDir>/rejects/<tabel>.jsonl → daftar {table,id,reason}. */
export function readRejectFiles(runDir: string): { table: string; id: string; reason: string }[] {
  const dir = path.join(runDir, "rejects");
  const out: { table: string; id: string; reason: string }[] = [];
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith(".jsonl")) continue;
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as { sourceTable: string; sourceId: string; reason: string };
      out.push({ table: r.sourceTable, id: r.sourceId, reason: r.reason });
    }
  }
  return out.sort((a, b) => `${a.table}|${a.id}|${a.reason}`.localeCompare(`${b.table}|${b.id}|${b.reason}`));
}
