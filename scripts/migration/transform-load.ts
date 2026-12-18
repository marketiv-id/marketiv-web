/**
 * transform-load — muat hasil export Appwrite (run-dir/export) ke Supabase local/staging/prod (tahap "transform-load").
 * Menggantikan loader Fase 2 `load-staging.ts`. Logika di lib/transform-*.ts.
 *
 * Prasyarat: export-appwrite (export/manifest.json + tables/*.jsonl) dan import-users (public.legacy_user_map terisi).
 *
 * Flag bersama (lib/cli.ts): --target local|staging|prod, --run-dir|--run-id, --dry-run, --confirm-ref (staging/prod),
 *   --only <tabel|tahapN,...>, --batch-size, --resume, --limit, --require-empty.
 * Flag tambahan:
 *   --kind rehearsal1|rehearsal2|synthetic|cutover|test   jenis run (default: dari run-id, lalu rehearsal1)
 *   --refresh                      izinkan ON CONFLICT DO UPDATE (default: DO NOTHING; saldo wallet dan updated_at
 *                                  tidak pernah ditimpa tanpa flag ini). Lewat pg updated_at sumber terjaga
 *                                  (trigger set_updated_at dimatikan sementara); lewat REST updated_at menjadi now().
 *   --allow-reject <tabel:alasan,...>   reject yang dimaklumi (`tabel:*` = semua alasan tabel itu; alasan boleh
 *                                  awalan sebelum ":"). Reject lain = exit 1.
 *
 * --target prod (lib/guard.ts): env SUPABASE_PROD_URL/SUPABASE_PROD_SERVICE_ROLE_KEY (+ SUPABASE_PROD_DB_URL opsional);
 *   --confirm-ref = ref prod terkunci dan --require-empty WAJIB (kecuali --dry-run); pengecekan kosong mencakup semua tabel data
 *   dan tidak dilewati oleh --resume tanpa state; --allow-reject dengan wildcard (*) ditolak.
 *
 * Jalur tulis: SUPABASE_STAGING_DB_URL (prod: SUPABASE_PROD_DB_URL) ada → Postgres langsung (satu transaksi per tahap; guard assertDbUrl).
 *   Tidak ada → REST (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY), fungsional penuh tanpa transaksi per tahap.
 *
 * Keluaran: <run-dir>/reports/transform-load-<ISO>.json, <run-dir>/rejects/<tabel>.jsonl, public.migration_rejects,
 *   state/transform-load.json. Tanpa PII. Exit: 0 ok, 1 ada reject/selisih di luar --allow-reject, 2 salah pakai,
 *   3 guard, 4 jaringan/DB (aman diulang), 5 prasyarat (export/skema/legacy_user_map, atau --require-empty gagal).
 *
 * Contoh lokal (harness local-pg):
 *   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=<apa saja; tidak dipakai di jalur pg> \
 *   SUPABASE_STAGING_DB_URL=$(local-pg/local-pg.sh url) \
 *   node transform-load.ts --target local --run-dir ~/migration-data/<run> --require-empty
 */
import { parseCli } from "./lib/cli.ts";
import { runMain, UsageError } from "./lib/exit.ts";
import { assertNoWildcardAllowReject, assertProdWriteFlags } from "./lib/guard.ts";
import { openExportRun } from "./lib/export-common.ts";
import { createSupabase } from "./lib/supabase.ts";
import { parseAllowReject, type AllowRule } from "./lib/transform-reject.ts";
import { runTransformLoad } from "./lib/transform-run.ts";
import { PgTarget, RestTarget } from "./lib/transform-target.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    kind: { type: "string" },
    refresh: { type: "boolean", default: false },
    "allow-reject": { type: "string" },
  });
  assertProdWriteFlags(common, "transform-load");
  assertNoWildcardAllowReject(common.target, typeof raw["allow-reject"] === "string" ? raw["allow-reject"] : undefined);
  let allowReject: AllowRule[];
  try {
    allowReject = parseAllowReject(typeof raw["allow-reject"] === "string" ? raw["allow-reject"] : undefined);
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  const { run, kind } = openExportRun(common, raw);

  const supa = createSupabase({ target: common.target, confirmRef: common.confirmRef });
  try {
    const db = supa.pool ? new PgTarget(supa.pool) : new RestTarget(supa.admin);
    const { exitCode, report, reportFile } = await runTransformLoad({
      run,
      kind,
      target: common.target,
      db,
      dryRun: common.dryRun,
      only: common.only,
      batchSize: common.batchSize,
      resume: common.resume,
      limit: common.limit,
      requireEmpty: common.requireEmpty,
      refresh: Boolean(raw.refresh),
      allowReject,
    });
    console.table(
      Object.entries(report.tables).map(([tabel, s]) => ({
        tabel,
        dibaca: s.read,
        dimuat: s.loaded,
        sudah_ada: s.existing,
        ditimpa: s.refreshed,
        ditolak: s.rejected,
        digabung: s.merged,
      })),
    );
    console.log(
      JSON.stringify(
        {
          runId: run.runId,
          path: report.path,
          reportFile,
          totalMs: report.totalMs,
          stages: report.stages,
          reconciliationDiffRows: report.reconciliationDiffRows,
          unallowedRejects: report.unallowedRejects,
          exitCode,
        },
        null,
        2,
      ),
    );
    return exitCode;
  } finally {
    await supa.close();
  }
});
