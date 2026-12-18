import { UsageError } from "./exit.ts";

/** Ambil env wajib. Pesan error hanya menyebut NAMA variabel, tidak pernah nilainya. */
export function requireEnv(...names: string[]): Record<string, string> {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length > 0) throw new UsageError(`Env wajib belum diset: ${missing.join(", ")}`);
  return Object.fromEntries(names.map((n) => [n, process.env[n] as string]));
}

export function optionalEnv(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === "" ? undefined : v;
}

export type SupabaseTargetName = "local" | "staging" | "prod";

/**
 * Nama env koneksi Supabase PER TARGET. Dua keluarga yang TIDAK PERNAH saling dibaca:
 *   local/staging : SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STAGING_DB_URL
 *   prod          : SUPABASE_PROD_URL, SUPABASE_PROD_SERVICE_ROLE_KEY, SUPABASE_PROD_DB_URL
 * SUPABASE_PROD_REF boleh diset, tetapi hanya sebagai pembanding terhadap ref terkunci di guard.ts (bukan sumber ref).
 */
export interface SupabaseEnvNames {
  url: string;
  serviceRoleKey: string;
  dbUrl: string;
}

export function supabaseEnvNames(target: SupabaseTargetName): SupabaseEnvNames {
  return target === "prod"
    ? { url: "SUPABASE_PROD_URL", serviceRoleKey: "SUPABASE_PROD_SERVICE_ROLE_KEY", dbUrl: "SUPABASE_PROD_DB_URL" }
    : { url: "SUPABASE_URL", serviceRoleKey: "SUPABASE_SERVICE_ROLE_KEY", dbUrl: "SUPABASE_STAGING_DB_URL" };
}

/** Baca env koneksi Supabase milik `target` saja (tanpa fallback ke keluarga lain). Nilai opsional. */
export function readSupabaseEnv(target: SupabaseTargetName): { url?: string; serviceRoleKey?: string; dbUrl?: string; names: SupabaseEnvNames } {
  const names = supabaseEnvNames(target);
  return { url: optionalEnv(names.url), serviceRoleKey: optionalEnv(names.serviceRoleKey), dbUrl: optionalEnv(names.dbUrl), names };
}
