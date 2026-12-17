import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

import type { Target } from "./cli.ts";
import { optionalEnv, requireEnv } from "./env.ts";
import { assertDbUrl, assertSupabaseTarget } from "./guard.ts";

export interface SupabaseCtx {
  url: string;
  admin: SupabaseClient;
  /** Ada bila SUPABASE_STAGING_DB_URL diset; skrip harus tetap berfungsi penuh lewat REST bila null. */
  pool: pg.Pool | null;
  close: () => Promise<void>;
}

/** Klien service role + (opsional) pool Postgres. Guard dijalankan SEBELUM koneksi apa pun dibuat. */
export function createSupabase(opts: { target: Target; confirmRef?: string }): SupabaseCtx {
  const env = requireEnv("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");
  assertSupabaseTarget({ target: opts.target, supabaseUrl: env.SUPABASE_URL, confirmRef: opts.confirmRef });
  const dbUrl = optionalEnv("SUPABASE_STAGING_DB_URL");
  if (dbUrl) assertDbUrl({ target: opts.target, dbUrl });
  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const pool = dbUrl ? new pg.Pool({ connectionString: dbUrl, max: 4 }) : null;
  return { url: env.SUPABASE_URL, admin, pool, close: async () => void (await pool?.end()) };
}
