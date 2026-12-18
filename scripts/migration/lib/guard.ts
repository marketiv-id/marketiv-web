import type { Target } from "./cli.ts";
import { optionalEnv, supabaseEnvNames } from "./env.ts";
import { GuardError } from "./exit.ts";

/** Project Appwrite yang boleh dibaca (prod read-only, staging). Penolakan = exit 3. */
export const APPWRITE_PROD_PROJECT_ID = "6a8c45ef0023ae195594";
export const APPWRITE_STAGING_PROJECT_ID = "69f9d45b00315cb0ec2f";

/** Ref staging DI-HARDCODE (bukan rahasia; ada di netlify.toml). Env SUPABASE_STAGING_REF hanya boleh sama persis. */
export const SUPABASE_STAGING_REF = "zwrzwkesaetzbnajjxqc";

/**
 * Ref prod (project `marketiv-prod`) DI-HARDCODE, sama alasannya dengan staging: guard tidak boleh bergeser karena
 * salah salin env. Env SUPABASE_PROD_REF (ada di berkas env operator) hanya boleh sama persis dengan konstanta ini.
 * Mengubah nilai ini = mengubah guard prod: wajib review khusus PEMILIK.
 */
export const SUPABASE_PROD_REF = "ysbarznhzltqvyzlduoo";

export function supabaseRefFromUrl(url: string): string {
  return new URL(url).hostname.split(".")[0];
}

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]", "::1"];
/** Parameter query yang dapat membelokkan koneksi pg ke host/user lain (pg-connection-string memprioritaskannya). */
const DANGEROUS_DB_PARAMS = ["host", "hostaddr", "user", "service", "options", "port", "dbname", "password"];
/** Port Postgres Supabase yang sah di URL prod: direct (5432) atau pooler transaksi (6543); kosong = default. */
const PROD_DB_PORTS = ["", "5432", "6543"];

/** Ref staging efektif: konstanta; bila env diset, WAJIB sama persis (salah salin env = penolakan, bukan pergeseran guard). */
export function pinnedStagingRef(): string {
  const fromEnv = optionalEnv("SUPABASE_STAGING_REF");
  if (fromEnv !== undefined && fromEnv !== SUPABASE_STAGING_REF) {
    throw new GuardError("Env SUPABASE_STAGING_REF tidak sama dengan ref staging yang terkunci di guard.ts: ditolak");
  }
  return SUPABASE_STAGING_REF;
}

/** Ref prod efektif: konstanta; bila env SUPABASE_PROD_REF diset dan berbeda = ditolak (bukan override). */
export function pinnedProdRef(): string {
  const fromEnv = optionalEnv("SUPABASE_PROD_REF");
  if (fromEnv !== undefined && fromEnv !== SUPABASE_PROD_REF) {
    throw new GuardError("Env SUPABASE_PROD_REF tidak sama dengan ref prod yang terkunci di guard.ts: ditolak");
  }
  return SUPABASE_PROD_REF;
}

/** Env milik keluarga local/staging yang TIDAK boleh ada saat --target prod (campur = salah tujuan yang menunggu terjadi). */
const PROD_FORBIDDEN_ENV = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_STAGING_REF", "SUPABASE_STAGING_DB_URL"];

/**
 * Pagar env untuk --target prod. Ditolak (exit 3) bila:
 *  - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_STAGING_REF / SUPABASE_STAGING_DB_URL terisi, atau env APPWRITE_STAGING_* terisi
 *    (keluarga staging/lokal tidak pernah dibaca oleh prod; dibiarkan di shell = risiko salah tempel, jadi di-unset dulu);
 *  - APPWRITE_PROJECT_ID terisi tetapi bukan project prod, atau APPWRITE_ENDPOINT bukan Appwrite Cloud https;
 *  - SUPABASE_PROD_REF terisi tetapi berbeda dari ref terkunci.
 * Pesan hanya menyebut NAMA variabel.
 */
export function assertProdEnvClean(): void {
  const bad: string[] = [];
  for (const name of PROD_FORBIDDEN_ENV) if (optionalEnv(name) !== undefined) bad.push(name);
  for (const name of Object.keys(process.env).sort()) if (name.startsWith("APPWRITE_STAGING_") && optionalEnv(name) !== undefined) bad.push(name);
  if (bad.length > 0) {
    throw new GuardError(`--target prod menolak env staging/lokal yang tercampur (unset dulu): ${bad.join(", ")}`);
  }
  const awProject = optionalEnv("APPWRITE_PROJECT_ID");
  if (awProject !== undefined && awProject !== APPWRITE_PROD_PROJECT_ID) {
    throw new GuardError("--target prod: APPWRITE_PROJECT_ID bukan project Appwrite prod yang terkunci: ditolak (env tercampur)");
  }
  const awEndpoint = optionalEnv("APPWRITE_ENDPOINT");
  if (awEndpoint !== undefined) assertAppwriteEndpoint(awEndpoint);
  pinnedProdRef();
}

/** `--target prod` hanya boleh membaca sumber Appwrite PROD (data staging tidak boleh masuk run prod). */
export function assertAppwriteKindForTarget(target: Target, kind: "prod" | "staging"): void {
  if (target === "prod" && kind !== "prod") {
    throw new GuardError("--target prod hanya boleh dengan --appwrite prod (sumber staging tidak boleh masuk run prod)");
  }
}

/** Skrip yang tidak boleh menyentuh prod sama sekali (penghapus data, akun uji). */
export function denyProd(target: Target, script: string): asserts target is Exclude<Target, "prod"> {
  if (target === "prod") throw new GuardError(`${script} tidak boleh dijalankan dengan --target prod`);
}

/**
 * Skrip yang MENULIS ke Supabase (transform-load, import-users, copy-storage upload): pada --target prod wajib
 * --require-empty (pengecekan "prod benar-benar kosong" dilakukan skrip itu sendiri sebelum menulis). Hanya --dry-run
 * yang dikecualikan karena tidak menulis apa pun.
 */
export function assertProdWriteFlags(opts: { target: Target; requireEmpty: boolean; dryRun: boolean }, command: string): void {
  if (opts.target !== "prod" || opts.dryRun) return;
  if (!opts.requireEmpty) {
    throw new GuardError(`${command}: --target prod wajib --require-empty (kecuali --dry-run)`);
  }
}

/** Pada --target prod, --allow-reject berisi wildcard (tabel `*` atau alasan `*`) ditolak: tiap alasan harus disebut eksplisit. */
export function assertNoWildcardAllowReject(target: Target, spec: string | undefined): void {
  if (target !== "prod" || !spec) return;
  for (const raw of spec.split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const i = item.indexOf(":");
    if (i < 0) continue; // format salah ditangani parser masing-masing
    if (item.slice(0, i).trim() === "*" || item.slice(i + 1).trim() === "*") {
      throw new GuardError("--target prod: --allow-reject dengan wildcard (*) ditolak; sebutkan tabel:alasan persis");
    }
  }
}

/**
 * Kunci service role berformat JWT memuat klaim `ref`; bila ada dan bukan ref prod terkunci, ditolak (kunci project lain).
 * Kunci format baru (`sb_secret_...`) tidak memuat ref dan lolos pemeriksaan ini. Nilai kunci tidak pernah dicetak.
 */
export function assertServiceKeyMatchesRef(key: string, pin: string): void {
  const parts = key.split(".");
  if (parts.length !== 3) return;
  let claimRef: unknown;
  try {
    claimRef = (JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { ref?: unknown }).ref;
  } catch {
    return;
  }
  if (typeof claimRef === "string" && claimRef !== pin) {
    throw new GuardError("SUPABASE_PROD_SERVICE_ROLE_KEY milik project lain (klaim ref tidak sama dengan ref prod terkunci): ditolak");
  }
}

/**
 * Guard tujuan Supabase.
 *  - local  : SUPABASE_URL harus 127.0.0.1/localhost.
 *  - staging: SUPABASE_URL = https://<ref-staging>.supabase.co persis (bukan substring), dan --confirm-ref sama dengan ref terkunci.
 *  - prod   : SUPABASE_PROD_URL = https://<ref-prod>.supabase.co persis (https, tanpa userinfo/path/port/query/fragment,
 *             host persis), --confirm-ref WAJIB dan sama persis dengan ref prod terkunci, env staging/Appwrite-staging tidak tercampur.
 * Keluarga env prod (SUPABASE_PROD_*) hanya dibaca saat --target prod; sebaliknya prod tidak pernah memakai SUPABASE_URL dkk.
 * Pesan menyebut NAMA env, bukan nilainya.
 */
export function assertSupabaseTarget(opts: { target: Target; supabaseUrl: string; confirmRef?: string }): void {
  if (opts.target === "prod") {
    assertProdSupabaseTarget(opts);
    return;
  }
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
  if (Object.keys(process.env).some((k) => k.startsWith("SUPABASE_PROD_") && optionalEnv(k) !== undefined)) {
    console.error("[guard] SUPABASE_PROD_* ada di env: tidak dibaca pada --target staging (hanya dipakai --target prod)");
  }
}

function assertProdSupabaseTarget(opts: { supabaseUrl: string; confirmRef?: string }): void {
  assertProdEnvClean();
  const pin = pinnedProdRef();
  if (opts.confirmRef !== pin) throw new GuardError("--target prod: --confirm-ref wajib dan harus sama persis dengan ref prod terkunci");
  const want = `https://${pin}.supabase.co`;
  // Kesetaraan string persis lebih dulu (menolak http, userinfo, port, path, query, fragment, huruf besar, spasi, subdomain lain).
  if (opts.supabaseUrl !== want && opts.supabaseUrl !== `${want}/`) {
    throw new GuardError("SUPABASE_PROD_URL bukan https://<ref-prod>.supabase.co persis (ref terkunci; tanpa userinfo/path/port): ditolak");
  }
  let u: URL;
  try {
    u = new URL(opts.supabaseUrl);
  } catch {
    throw new GuardError("SUPABASE_PROD_URL bukan URL yang valid");
  }
  if (u.protocol !== "https:" || u.hostname !== `${pin}.supabase.co` || u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash) {
    throw new GuardError("SUPABASE_PROD_URL bukan https://<ref-prod>.supabase.co persis (ref terkunci; tanpa userinfo/path/port): ditolak");
  }
}

/**
 * Guard koneksi Postgres langsung: host/user EFEKTIF harus milik project terkunci target-nya
 * (staging untuk --target staging, prod untuk --target prod, loopback untuk local). Ref staging DITOLAK di jalur prod dan sebaliknya.
 */
export function assertDbUrl(opts: { target: Target; dbUrl: string }): void {
  const name = supabaseEnvNames(opts.target).dbUrl;
  let u: URL;
  try {
    u = new URL(opts.dbUrl);
  } catch {
    throw new GuardError(`${name} bukan URL yang valid`);
  }
  if (!["postgres:", "postgresql:"].includes(u.protocol)) throw new GuardError(`${name} harus postgres://`);
  for (const k of u.searchParams.keys()) {
    if (DANGEROUS_DB_PARAMS.includes(k.toLowerCase())) throw new GuardError(`${name} memuat parameter yang dapat membelokkan host: ditolak`);
  }
  if (u.hostname.includes(",")) throw new GuardError(`${name} multi-host ditolak`);
  if (opts.target === "local") {
    if (!LOOPBACK.includes(u.hostname)) throw new GuardError(`--target local tapi ${name} tidak menunjuk localhost`);
    return;
  }
  if (opts.target === "prod") assertProdEnvClean();
  const pin = opts.target === "prod" ? pinnedProdRef() : pinnedStagingRef();
  const kind = opts.target === "prod" ? "prod" : "staging";
  const user = decodeURIComponent(u.username);
  const direct = u.hostname === `db.${pin}.supabase.co`;
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname) && user === `postgres.${pin}`;
  if (!direct && !pooler) throw new GuardError(`${name} tidak menunjuk ${kind} terkunci (db.<ref>.supabase.co atau pooler dengan user postgres.<ref>): ditolak`);
  if (opts.target === "prod" && !PROD_DB_PORTS.includes(u.port)) throw new GuardError(`${name} memakai port selain 5432/6543: ditolak`);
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
