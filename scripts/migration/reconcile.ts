/**
 * Reconcile Appwrite -> Supabase (tahap "reconcile" Fase 9). GO/NO-GO: SATU selisih apa pun = NO-GO.
 *
 * READ-ONLY: hanya SELECT ke DB tujuan, HEAD ke URL file milik tujuan, dan membaca run-dir. Tidak menyentuh
 * Appwrite sama sekali. Laporan hanya berisi angka, ID, dan nama tabel (tanpa email/nama/URL/rekening).
 *
 * Cek: a-rows b-wallet c-escrow-held d-payments-paid e-withdrawals-open f-storage-files g-urls h-orphans
 *      i-cutover-preflight j-rejects k-health  (lihat lib/reconcile-checks.ts).
 *
 * Backend data:
 *   - pg   : SUPABASE_STAGING_DB_URL diset -> semua cek.
 *   - rest : hanya SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY -> cek yang bisa lewat PostgREST. Cek lain = SKIPPED
 *            dan dihitung WARN (dengan --fail-on-warn = NO-GO).
 *
 * Flag bersama (lib/cli.ts): --target local|staging (wajib) --run-dir|--run-id --dry-run --confirm-ref --only a,b
 * Flag tambahan:
 *   --fail-on-warn               WARN dan SKIPPED-yang-dihitung-WARN juga NO-GO
 *   --cutover                    pra-flight cutover: withdrawal processing / escrow releasing / payment pending = FAIL
 *   --allow-reject tabel:alasan,...   reject yang dijelaskan (`tabel:*` = semua alasan)
 *   --rejects-scope auto|all|<run_id> reject mana yang dihitung (default auto: run ini, kalau kosong run terbaru)
 *   --kind rehearsal1|rehearsal2|synthetic|cutover|test
 * Env opsional: APP_ORIGIN (host URL privat), RECONCILE_URL_HOSTS (host tambahan yang boleh di-HEAD, koma),
 *   RECONCILE_SIGNED_CHECK=1 (HEAD objek privat lewat signed URL service role).
 *
 * Keluaran: <run-dir>/reports/reconcile-<ISO>.md + .json. Exit: 0 GO, 1 NO-GO, 2 salah pakai, 3 guard, 4 jaringan.
 *
 *   cd scripts/migration && npm ci
 *   node reconcile.ts --target staging --confirm-ref <ref> --run-dir <dir> [--cutover] [--fail-on-warn]
 */
import pg from "pg";

import { parseCli } from "./lib/cli.ts";
import { optionalEnv } from "./lib/env.ts";
import { EXIT, GuardError, UsageError, runMain } from "./lib/exit.ts";
import { openExportRun } from "./lib/export-common.ts";
import { assertDbUrl } from "./lib/guard.ts";
import { createLogger } from "./lib/logger.ts";
import { parseAllowReject } from "./lib/reconcile-core.ts";
import { pgDb, restDb, supabaseRest } from "./lib/reconcile-data.ts";
import { runReconcile } from "./lib/reconcile-run.ts";
import type { Db } from "./lib/reconcile-types.ts";
import { createSupabase } from "./lib/supabase.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    "fail-on-warn": { type: "boolean", default: false },
    cutover: { type: "boolean", default: false },
    "allow-reject": { type: "string" },
    "rejects-scope": { type: "string", default: "auto" },
    kind: { type: "string" },
    "out-dir": { type: "string" },
  });
  if (common.limit !== undefined || common.resume || common.requireEmpty) throw new UsageError("--limit/--resume/--require-empty tidak berlaku untuk reconcile");
  if (!common.runDir && !common.runId && !raw["out-dir"]) throw new UsageError("--run-dir (atau --run-id) wajib: reconcile membaca export/ dan menulis reports/ di sana");
  const allowSpec = typeof raw["allow-reject"] === "string" ? raw["allow-reject"] : "";
  try {
    parseAllowReject(allowSpec);
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  const signedCheck = optionalEnv("RECONCILE_SIGNED_CHECK") === "1";
  const haveRest = Boolean(optionalEnv("SUPABASE_URL") && optionalEnv("SUPABASE_SERVICE_ROLE_KEY"));
  if (signedCheck && !haveRest) throw new UsageError("RECONCILE_SIGNED_CHECK=1 butuh SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (klien service role untuk signed URL)");

  const { run, kind } = openExportRun(common, raw);
  const log = createLogger(run, "reconcile");

  // --- backend data (guard dijalankan SEBELUM koneksi apa pun) ---
  const dbUrl = optionalEnv("SUPABASE_STAGING_DB_URL");
  let db: Db;
  let close: () => Promise<void> = async () => undefined;
  let supabaseUrl: string | undefined;
  let admin: ReturnType<typeof createSupabase>["admin"] | undefined;
  if (common.target === "staging" || haveRest) {
    const sb = createSupabase({ target: common.target, confirmRef: common.confirmRef });
    supabaseUrl = sb.url;
    admin = sb.admin;
    close = sb.close;
    db = sb.pool ? pgDb(sb.pool) : restDb(supabaseRest(sb.admin));
  } else {
    if (!dbUrl) throw new UsageError("Butuh SUPABASE_STAGING_DB_URL (pg lokal) atau SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY");
    assertDbUrl({ target: common.target, dbUrl });
    const pool = new pg.Pool({ connectionString: dbUrl, max: 2 });
    close = async () => void (await pool.end());
    db = pgDb(pool);
  }

  const hosts = new Set<string>();
  const addHost = (u: string | undefined): void => {
    if (!u) return;
    try {
      hosts.add(new URL(u).hostname.toLowerCase());
    } catch {
      throw new UsageError("URL host tidak valid di env (SUPABASE_URL/APP_ORIGIN)");
    }
  };
  addHost(supabaseUrl);
  addHost(optionalEnv("APP_ORIGIN"));
  for (const h of (optionalEnv("RECONCILE_URL_HOSTS") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) hosts.add(h);
  if (common.target === "local") for (const h of ["127.0.0.1", "localhost", "::1", "[::1]"]) hosts.add(h);

  const signUrl = signedCheck
    ? async (bucket: string, userId: string, storageFileId: string): Promise<string | null> => {
        const { data: list, error } = await admin!.storage.from(bucket).list(userId, { search: storageFileId, limit: 20 });
        if (error) throw new GuardError("list Storage gagal saat cek signed URL");
        const name = (list ?? []).map((o) => o.name).find((n) => n.startsWith(`${storageFileId}.`));
        if (!name) return null;
        const { data, error: e2 } = await admin!.storage.from(bucket).createSignedUrl(`${userId}/${name}`, 120);
        return e2 || !data ? null : data.signedUrl;
      }
    : undefined;

  try {
    const res = await runReconcile({
      run,
      kind,
      targetName: common.target,
      db,
      cutover: Boolean(raw.cutover),
      failOnWarn: Boolean(raw["fail-on-warn"]),
      allowReject: allowSpec.split(",").map((s) => s.trim()).filter(Boolean),
      rejectsScope: String(raw["rejects-scope"] ?? "auto"),
      only: common.only,
      allowedHosts: [...hosts],
      appOrigin: optionalEnv("APP_ORIGIN"),
      signedCheck,
      signUrl,
      dryRun: common.dryRun,
      log,
    });
    console.log(
      JSON.stringify(
        {
          runId: run.runId,
          verdict: res.report.verdict,
          exitCode: res.exitCode,
          counts: res.report.counts,
          durationMs: res.report.durationMs,
          report: res.mdPath,
          reportJson: res.jsonPath,
          failed: res.report.checks.filter((c) => c.status === "FAIL").map((c) => c.id),
        },
        null,
        2,
      ),
    );
    return res.exitCode === 0 ? EXIT.OK : EXIT.REJECTS;
  } finally {
    await close();
  }
});
