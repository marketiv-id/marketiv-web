/**
 * Salin file hasil export-storage ke Supabase Storage + tulis ulang kolom URL di DB (tahap "copy-storage" Fase 9).
 *
 *   --phase upload|rewrite|all   (default all)
 *   --target local|staging|prod  tujuan
 *   --run-dir | --run-id | --kind   run-dir hasil export-storage (storage/manifest.json wajib ada)
 *   --confirm-ref <ref>          wajib untuk staging dan prod (guard ref terpin; prod: ref prod terkunci di lib/guard.ts)
 *   --require-empty              HANYA --target prod (lainnya diabaikan): WAJIB untuk fase upload/all (kecuali --dry-run);
 *                                semua bucket tujuan harus kosong. Fase rewrite murni tidak butuh (objek sudah ada).
 *   --dry-run                    hitung (HEAD saja) tanpa upload/UPDATE/tulis berkas hasil
 *   --resume                     lanjutkan dari path-map/progres sebelumnya
 *   --only a,b                   bucket Appwrite tertentu;  --limit n  maks n file per bucket
 *   --concurrency n              upload paralel (default 4)
 *   --allow-reject r1,r2         alasan reject yang diterima (selain itu exit 1)
 *   --storage auto|pg|supabase   port Storage. auto: local tanpa SUPABASE_URL/SERVICE_ROLE_KEY = pg (shim, metadata saja),
 *                                selain itu supabase-js. pg HANYA untuk local.
 *
 * Env: SUPABASE_URL (+SERVICE_ROLE_KEY bila lewat supabase-js/REST), SUPABASE_STAGING_DB_URL (pg; opsional);
 *      untuk --target prod: SUPABASE_PROD_URL, SUPABASE_PROD_SERVICE_ROLE_KEY, SUPABASE_PROD_DB_URL (opsional), TIDAK pernah yang lain,
 *      APP_ORIGIN (wajib hanya bila ada URL privat yang ditulis; kalau tidak ada exit 5), MIGRATION_DATA_ROOT.
 *
 * Keluaran: <run>/storage/path-map.jsonl, <run>/rejects/copy-storage.jsonl, state/copy-storage.json,
 *           logs/copy-storage.jsonl, tabel public.migration_rejects. Exit: 0 ok, 1 reject di luar --allow-reject
 *           atau sisa pola lama, 2 pemakaian, 3 guard, 4 jaringan, 5 prasyarat.
 */
import path from "node:path";

import pg from "pg";

import { parseCli } from "./lib/cli.ts";
import { PgDb, PgStoragePort, RestDb, SupabaseStoragePort, type DbPort, type StoragePort } from "./lib/copy-storage-ports.ts";
import { parseAllowReject, parsePhase, runCopyStorage } from "./lib/copy-storage-run.ts";
import { optionalEnv, readSupabaseEnv } from "./lib/env.ts";
import { runMain, UsageError } from "./lib/exit.ts";
import { openExportRun, parsePositiveInt } from "./lib/export-common.ts";
import { assertDbUrl, assertProdWriteFlags, assertSupabaseTarget } from "./lib/guard.ts";
import { dataRoot } from "./lib/run-dir.ts";
import { createSupabase, type SupabaseCtx } from "./lib/supabase.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    phase: { type: "string", default: "all" },
    "allow-reject": { type: "string" },
    concurrency: { type: "string", default: "4" },
    storage: { type: "string", default: "auto" },
    kind: { type: "string" },
    "out-dir": { type: "string" },
  });
  const phase = parsePhase(raw.phase);
  const concurrency = parsePositiveInt(raw.concurrency, "--concurrency", 16);
  const storageMode = raw.storage;
  if (storageMode !== "auto" && storageMode !== "pg" && storageMode !== "supabase") throw new UsageError("--storage harus auto|pg|supabase");
  if (phase !== "rewrite") assertProdWriteFlags(common, "copy-storage");
  const { run, kind } = openExportRun(common, raw);

  // Env dibaca PER TARGET (prod hanya SUPABASE_PROD_*; tidak ada fallback silang).
  const senv = readSupabaseEnv(common.target);
  const dbUrl = senv.dbUrl;
  const supabaseUrlEnv = senv.url;
  const usePgStorage =
    storageMode === "pg" ||
    (storageMode === "auto" && common.target === "local" && (supabaseUrlEnv === undefined || senv.serviceRoleKey === undefined));
  if (usePgStorage && common.target !== "local") throw new UsageError("--storage pg hanya untuk --target local");
  if (usePgStorage && !dbUrl) throw new UsageError("--storage pg butuh SUPABASE_STAGING_DB_URL (Postgres lokal)");

  // Guard dijalankan SEBELUM koneksi apa pun. Staging dan prod selalu lewat createSupabase (ref terpin + --confirm-ref).
  const needSupabase = common.target !== "local" || !dbUrl || !usePgStorage;
  let sb: SupabaseCtx | null = null;
  let pool: pg.Pool | null = null;
  if (needSupabase) {
    sb = createSupabase({ target: common.target, confirmRef: common.confirmRef });
    pool = sb.pool;
  } else {
    if (supabaseUrlEnv) assertSupabaseTarget({ target: common.target, supabaseUrl: supabaseUrlEnv, confirmRef: common.confirmRef });
    assertDbUrl({ target: common.target, dbUrl: dbUrl as string });
    pool = new pg.Pool({ connectionString: dbUrl, max: 4 });
  }

  const ownedPool = pool;
  const db: DbPort = ownedPool
    ? new PgDb(ownedPool, async () => (sb ? sb.close() : void (await ownedPool.end())))
    : new RestDb((sb as SupabaseCtx).admin);
  const storage: StoragePort = usePgStorage
    ? new PgStoragePort(ownedPool as pg.Pool, path.join(dataRoot(), "local-storage"), common.target)
    : new SupabaseStoragePort((sb as SupabaseCtx).admin);

  try {
    const result = await runCopyStorage(
      { db, storage },
      {
        run,
        kind,
        target: common.target,
        phase,
        requireEmpty: common.target === "prod" && common.requireEmpty,
        dryRun: common.dryRun,
        resume: common.resume,
        only: common.only,
        limit: common.limit,
        concurrency,
        allowReject: parseAllowReject(raw["allow-reject"]),
        supabaseUrl: sb?.url ?? supabaseUrlEnv,
        appOrigin: optionalEnv("APP_ORIGIN"),
      },
    );
    console.log(JSON.stringify({ runId: run.runId, ...result }, null, 2));
    return result.exitCode;
  } finally {
    await db.close();
  }
});
