/**
 * Export semua tabel Appwrite (TablesDB) + akun Auth ke JSONL di run-dir (tahap "export" Fase 9).
 *
 * READ-ONLY terhadap Appwrite: hanya list (GET). Logika ada di lib/export-tables.ts.
 *
 * Sumber dan tujuan dipisah:
 *   --appwrite prod|staging   sumber Appwrite (default prod). Env: APPWRITE_* (prod) atau
 *                             APPWRITE_STAGING_* (staging) + APPWRITE_DATABASE_ID; project dikunci guard.
 *   --target local|staging|prod   TUJUAN run (nama run-id; wajib karena parseCli bersama). Bukan sumber. prod = run cutover:
 *                             hanya dengan --appwrite prod dan env tanpa campuran staging (guard exit 3); skrip ini tidak menyentuh Supabase.
 *
 * Folder run (di luar repo; dump berisi PII dan hash password):
 *   --run-dir <dir> | --run-id <id> | --out-dir <dir> (alias lama --run-dir)
 *   --kind rehearsal1|rehearsal2|synthetic|cutover|test   (default: dari run-id, kalau tidak rehearsal1)
 *
 * Opsi lain: --only a,b (tabel; "auth" = akun Auth), --resume, --dry-run (hanya hitung total, tidak menulis data),
 *            --no-auth, --page-size <n> (default 100, maks 5000).
 *
 * Keluaran: <run>/export/tables/<id>.jsonl, <run>/export/auth/users.jsonl, <run>/export/manifest.json.
 * Exit: 0 ok, 1 ada tabel yang jumlah barisnya != total Appwrite, 2 salah pakai, 3 guard, 4 jaringan.
 *
 * Jalankan (Node >= 22.18; di sesi cloud set NODE_USE_ENV_PROXY=1):
 *   cd scripts/migration && npm ci
 *   node export-appwrite.ts --appwrite prod --target staging --kind rehearsal1
 */
import { createAppwrite } from "./lib/appwrite.ts";
import { parseCli } from "./lib/cli.ts";
import { EXIT, runMain } from "./lib/exit.ts";
import { openExportRun, parseAppwriteKind, parsePositiveInt } from "./lib/export-common.ts";
import { runExport } from "./lib/export-tables.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    appwrite: { type: "string", default: "prod" },
    kind: { type: "string" },
    "out-dir": { type: "string" },
    "no-auth": { type: "boolean", default: false },
    "page-size": { type: "string", default: "100" },
  });
  if (common.limit !== undefined) {
    // Export parsial membuat verifikasi total tidak bermakna; --limit hanya untuk export-storage.
    console.error("[UsageError] --limit tidak didukung oleh export-appwrite");
    return EXIT.USAGE;
  }
  const appwriteKind = parseAppwriteKind(raw, common.target);
  const pageSize = parsePositiveInt(raw["page-size"], "--page-size", 5000);
  const { run, kind } = openExportRun(common, raw);

  const ctx = createAppwrite(appwriteKind);
  const summary = await runExport(ctx, {
    run,
    kind,
    target: common.target,
    appwriteKind,
    only: common.only,
    resume: common.resume,
    dryRun: common.dryRun,
    noAuth: Boolean(raw["no-auth"]),
    pageSize,
  });
  console.log(JSON.stringify({ runId: run.runId, ...summary }, null, 2));
  return summary.exitCode;
});
