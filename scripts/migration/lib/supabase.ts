import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

import type { Target } from "./cli.ts";
import { optionalEnv, requireEnv, supabaseEnvNames } from "./env.ts";
import { assertDbUrl, assertProdEnvClean, assertServiceKeyMatchesRef, assertSupabaseTarget, pinnedProdRef } from "./guard.ts";

export interface SupabaseCtx {
  url: string;
  admin: SupabaseClient;
  /** Ada bila env DB URL milik target diset (SUPABASE_STAGING_DB_URL; prod: SUPABASE_PROD_DB_URL); skrip harus tetap berfungsi penuh lewat REST bila null. */
  pool: pg.Pool | null;
  close: () => Promise<void>;
}

/**
 * Klien service role + (opsional) pool Postgres. Guard dijalankan SEBELUM koneksi apa pun dibuat.
 * Env dibaca PER TARGET (lib/env.ts supabaseEnvNames): prod hanya membaca SUPABASE_PROD_*, local/staging hanya
 * SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY/SUPABASE_STAGING_DB_URL; tidak ada fallback silang.
 */
export function createSupabase(opts: { target: Target; confirmRef?: string }): SupabaseCtx {
  if (opts.target === "prod") assertProdEnvClean(); // campuran env staging/lokal ditolak SEBELUM membaca env prod
  const names = supabaseEnvNames(opts.target);
  const env = requireEnv(names.url, names.serviceRoleKey);
  const url = env[names.url];
  const serviceKey = env[names.serviceRoleKey];
  assertSupabaseTarget({ target: opts.target, supabaseUrl: url, confirmRef: opts.confirmRef });
  if (opts.target === "prod") assertServiceKeyMatchesRef(serviceKey, pinnedProdRef());
  const dbUrl = optionalEnv(names.dbUrl);
  if (dbUrl) assertDbUrl({ target: opts.target, dbUrl });
  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const pool = dbUrl ? new pg.Pool({ connectionString: dbUrl, max: 4 }) : null;
  return { url, admin, pool, close: async () => void (await pool?.end()) };
}
