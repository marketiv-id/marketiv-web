import { optionalEnv } from "./env.ts";
import { GuardError } from "./exit.ts";
import type { Target } from "./cli.ts";

/** Project Appwrite yang boleh dibaca (prod read-only, staging). Penolakan = exit 3. */
export const APPWRITE_PROD_PROJECT_ID = "6a7c4a5d00027d86524c";
export const APPWRITE_STAGING_PROJECT_ID = "69f9d45b00315cb0ec2f";

export function supabaseRefFromUrl(url: string): string {
  return new URL(url).hostname.split(".")[0];
}

/**
 * Guard tujuan Supabase. Ref staging DIPIN dari env SUPABASE_STAGING_REF (bukan dari argumen).
 *  - local  : SUPABASE_URL harus 127.0.0.1/localhost.
 *  - staging: ref di SUPABASE_URL === ref pin === --confirm-ref. SUPABASE_PROD_* tidak pernah dipakai.
 * Pesan menyebut NAMA env, bukan nilainya.
 */
export function assertSupabaseTarget(opts: { target: Target; supabaseUrl: string; confirmRef?: string }): void {
  const host = new URL(opts.supabaseUrl).hostname;
  if (opts.target === "local") {
    if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
      throw new GuardError("--target local tapi SUPABASE_URL tidak menunjuk 127.0.0.1/localhost");
    }
    return;
  }
  const pin = optionalEnv("SUPABASE_STAGING_REF");
  if (!pin) throw new GuardError("Env SUPABASE_STAGING_REF (ref staging terpin) belum diset");
  if (supabaseRefFromUrl(opts.supabaseUrl) !== pin) {
    throw new GuardError("Ref di SUPABASE_URL bukan ref staging terpin (SUPABASE_STAGING_REF): ditolak");
  }
  if (opts.confirmRef !== pin) {
    throw new GuardError("--confirm-ref harus sama dengan ref staging terpin (SUPABASE_STAGING_REF)");
  }
  if (process.env.SUPABASE_PROD_URL || process.env.SUPABASE_PROD_SERVICE_ROLE_KEY) {
    // tidak dipakai, hanya diperingatkan; skrip tidak membaca nilai ini.
    console.error("[guard] SUPABASE_PROD_* ada di env: diabaikan, tidak pernah dipakai");
  }
  if (opts.supabaseUrl.includes("supabase.com/dashboard")) throw new GuardError("SUPABASE_URL tidak valid");
}

/** Guard koneksi Postgres langsung: host harus milik ref staging terpin (atau localhost untuk local). */
export function assertDbUrl(opts: { target: Target; dbUrl: string }): void {
  const u = new URL(opts.dbUrl);
  if (opts.target === "local") {
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname)) {
      throw new GuardError("--target local tapi SUPABASE_STAGING_DB_URL tidak menunjuk localhost");
    }
    return;
  }
  const pin = optionalEnv("SUPABASE_STAGING_REF");
  if (!pin) throw new GuardError("Env SUPABASE_STAGING_REF belum diset");
  // host direct: db.<ref>.supabase.co; pooler: user "postgres.<ref>".
  const refInHostOrUser = u.hostname.includes(pin) || decodeURIComponent(u.username).endsWith(`.${pin}`);
  if (!refInHostOrUser) throw new GuardError("SUPABASE_STAGING_DB_URL tidak menunjuk ref staging terpin: ditolak");
}

/** Guard sumber Appwrite: project id harus tepat salah satu yang dikenal. */
export function assertAppwriteProject(projectId: string, kind: "prod" | "staging"): void {
  const want = kind === "prod" ? APPWRITE_PROD_PROJECT_ID : APPWRITE_STAGING_PROJECT_ID;
  if (projectId !== want) {
    throw new GuardError(`APPWRITE_PROJECT_ID bukan project ${kind} yang diizinkan (cek guard.ts)`);
  }
}
