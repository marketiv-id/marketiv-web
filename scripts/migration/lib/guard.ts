import { optionalEnv } from "./env.ts";
import { GuardError } from "./exit.ts";
import type { Target } from "./cli.ts";

/** Project Appwrite yang boleh dibaca (prod read-only, staging). Penolakan = exit 3. */
export const APPWRITE_PROD_PROJECT_ID = "6a8c45ef0023ae195594";
export const APPWRITE_STAGING_PROJECT_ID = "69f9d45b00315cb0ec2f";

/** Ref staging DI-HARDCODE (bukan rahasia; ada di netlify.toml). Env SUPABASE_STAGING_REF hanya boleh sama persis. */
export const SUPABASE_STAGING_REF = "zwrzwkesaetzbnajjxqc";

export function supabaseRefFromUrl(url: string): string {
  return new URL(url).hostname.split(".")[0];
}

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]", "::1"];
/** Parameter query yang dapat membelokkan koneksi pg ke host/user lain (pg-connection-string memprioritaskannya). */
const DANGEROUS_DB_PARAMS = ["host", "hostaddr", "user", "service", "options", "port", "dbname", "password"];

/** Ref staging efektif: konstanta; bila env diset, WAJIB sama persis (salah salin env = penolakan, bukan pergeseran guard). */
export function pinnedStagingRef(): string {
  const fromEnv = optionalEnv("SUPABASE_STAGING_REF");
  if (fromEnv !== undefined && fromEnv !== SUPABASE_STAGING_REF) {
    throw new GuardError("Env SUPABASE_STAGING_REF tidak sama dengan ref staging yang terkunci di guard.ts: ditolak");
  }
  return SUPABASE_STAGING_REF;
}

/**
 * Guard tujuan Supabase.
 *  - local  : SUPABASE_URL harus 127.0.0.1/localhost.
 *  - staging: SUPABASE_URL = https://<ref-staging>.supabase.co persis (bukan substring), dan --confirm-ref sama dengan ref terkunci.
 * SUPABASE_PROD_* tidak pernah dipakai. Pesan menyebut NAMA env, bukan nilainya.
 */
export function assertSupabaseTarget(opts: { target: Target; supabaseUrl: string; confirmRef?: string }): void {
  const u = new URL(opts.supabaseUrl);
  if (opts.target === "local") {
    if (!LOOPBACK.includes(u.hostname)) throw new GuardError("--target local tapi SUPABASE_URL tidak menunjuk 127.0.0.1/localhost");
    return;
  }
  const pin = pinnedStagingRef();
  if (u.protocol !== "https:" || u.hostname !== `${pin}.supabase.co` || u.username || u.password) {
    throw new GuardError("SUPABASE_URL bukan https://<ref-staging>.supabase.co (ref terkunci): ditolak");
  }
  if (opts.confirmRef !== pin) throw new GuardError("--confirm-ref harus sama dengan ref staging terkunci");
  if (process.env.SUPABASE_PROD_URL || process.env.SUPABASE_PROD_SERVICE_ROLE_KEY) {
    console.error("[guard] SUPABASE_PROD_* ada di env: diabaikan, tidak pernah dipakai");
  }
}

/** Guard koneksi Postgres langsung: host/user EFEKTIF harus milik staging terkunci (atau loopback untuk local). */
export function assertDbUrl(opts: { target: Target; dbUrl: string }): void {
  let u: URL;
  try {
    u = new URL(opts.dbUrl);
  } catch {
    throw new GuardError("SUPABASE_STAGING_DB_URL bukan URL yang valid");
  }
  if (!["postgres:", "postgresql:"].includes(u.protocol)) throw new GuardError("SUPABASE_STAGING_DB_URL harus postgres://");
  for (const k of u.searchParams.keys()) {
    if (DANGEROUS_DB_PARAMS.includes(k.toLowerCase())) throw new GuardError("SUPABASE_STAGING_DB_URL memuat parameter yang dapat membelokkan host: ditolak");
  }
  if (u.hostname.includes(",")) throw new GuardError("SUPABASE_STAGING_DB_URL multi-host ditolak");
  if (opts.target === "local") {
    if (!LOOPBACK.includes(u.hostname)) throw new GuardError("--target local tapi SUPABASE_STAGING_DB_URL tidak menunjuk localhost");
    return;
  }
  const pin = pinnedStagingRef();
  const user = decodeURIComponent(u.username);
  const direct = u.hostname === `db.${pin}.supabase.co`;
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname) && user === `postgres.${pin}`;
  if (!direct && !pooler) throw new GuardError("SUPABASE_STAGING_DB_URL tidak menunjuk staging terkunci (db.<ref>.supabase.co atau pooler dengan user postgres.<ref>): ditolak");
}

/** Guard sumber Appwrite: project id harus tepat salah satu yang dikenal. */
export function assertAppwriteProject(projectId: string, kind: "prod" | "staging"): void {
  const want = kind === "prod" ? APPWRITE_PROD_PROJECT_ID : APPWRITE_STAGING_PROJECT_ID;
  if (projectId !== want) {
    throw new GuardError(`APPWRITE_PROJECT_ID bukan project ${kind} yang diizinkan (cek guard.ts)`);
  }
}

/** API key Appwrite hanya boleh dikirim ke Appwrite Cloud lewat https (bukan host sembarang dari env). */
export function assertAppwriteEndpoint(endpoint: string): void {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    throw new GuardError("APPWRITE_ENDPOINT bukan URL yang valid");
  }
  if (u.protocol !== "https:" || !/(^|\.)cloud\.appwrite\.io$/.test(u.hostname) || u.username || u.password) {
    throw new GuardError("APPWRITE_ENDPOINT harus https://<region>.cloud.appwrite.io: ditolak");
  }
}
