/**
 * import-users — tahap "import-users" Fase 9: akun Auth Appwrite -> akun Auth Supabase + public.legacy_user_map.
 *
 * Input (di run-dir hasil export-appwrite):
 *   export/auth/users.jsonl     akun Auth Appwrite apa adanya ($id, email, password = hash PHC argon2id atau kosong,
 *                               emailVerification, ...). WAJIB ada.
 *   export/tables/users.jsonl   opsional; hanya untuk legacy_users_row_id (baris tabel users dengan userId = ID Auth).
 *
 * Perilaku (lihat lib/import-users-run.ts dan lib/import-users-logic.ts):
 *   - email lowercase+trim; email_confirm = Boolean(emailVerification) (Fase 4: Confirm email OFF; sumber kebenaran
 *     verifikasi = public.users.email_verified_at, diisi transform-load).
 *   - password_hash = hash Appwrite apa adanya bila Argon2 PHC (Spike 1 opsi A) dan --no-passwords tidak diset.
 *     Akun Google (tanpa password) dibuat tanpa hash.
 *   - app_metadata = {legacy_user_id, migrated_from:'appwrite'}; role:'admin' HANYA untuk ADMIN_ALLOWLIST (D10).
 *   - Akun tanpa baris tabel users (audit A5) TETAP diimpor. Akun tanpa email = reject `auth_tanpa_email`.
 *   - Idempoten: akun yang sudah ada di legacy_user_map dilewati; "already registered" dicocokkan lewat
 *     app_metadata.legacy_user_id, selain itu reject `email_dipakai_akun_lain`.
 *
 * Flag bersama (lib/cli.ts): --target local|staging|prod, --run-dir/--run-id, --dry-run, --confirm-ref, --only <legacyId,...>,
 *   --resume, --limit, --require-empty (HANYA --target prod; lainnya diabaikan). Khusus:
 *   --no-passwords           jangan impor hash password (default: hash diimpor)
 *   --auth-backend rest|pg   rest (default) = GoTrue admin API via supabase-js. pg = INSERT langsung ke auth.users shim
 *                            harness lokal; HANYA valid dengan --target local dan SUPABASE_STAGING_DB_URL (bukan jalur produksi).
 *   --kind <rehearsal1|rehearsal2|synthetic|cutover|test>  (default: dari run-id, kalau tidak rehearsal1)
 *
 * --target prod (guard di lib/guard.ts): env SUPABASE_PROD_URL + SUPABASE_PROD_SERVICE_ROLE_KEY (+ SUPABASE_PROD_DB_URL opsional),
 *   --confirm-ref = ref prod terkunci dan --require-empty WAJIB (kecuali --dry-run): auth.users dan legacy_user_map harus 0.
 *   Env keluarga staging/lokal yang tercampur ditolak (exit 3). --auth-backend pg tetap hanya local.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (+ SUPABASE_STAGING_REF/--confirm-ref untuk staging);
 *   SUPABASE_STAGING_DB_URL opsional (dipakai untuk legacy_user_map/migration_rejects bila ada; wajib untuk --auth-backend pg).
 * Keluaran: ringkasan JSON {read,created,skipped_existing,adopted,rejected,no_password,admin_marked,...,ms} tanpa PII.
 *   Rejects di <run>/rejects/import-users.jsonl dan tabel migration_rejects.
 * Exit: 0 ok, 1 ada reject / verifikasi peta gagal, 2 salah pakai, 3 guard, 4 jaringan, 5 prasyarat (input tidak ada).
 *
 * Catatan transform-load: admin (ADMIN_ALLOWLIST) juga wajib users.role='admin' dan status='active' di public.users.
 * import-users tidak menyentuh public.users.
 *
 * Jalankan (Node >= 22.18):
 *   cd scripts/migration && npm ci
 *   node import-users.ts --target staging --confirm-ref <ref> --run-dir <run-dir>
 */
import { PgAuthAdmin, pgCountAuthUsers, RestAuthAdmin, restCountAuthUsers, type AuthAdminPort } from "./lib/auth-port.ts";
import { parseCli } from "./lib/cli.ts";
import { GuardError, runMain, UsageError } from "./lib/exit.ts";
import { assertProdWriteFlags } from "./lib/guard.ts";
import { openExportRun } from "./lib/export-common.ts";
import { runImportUsers } from "./lib/import-users-run.ts";
import { PgMapStore, RestMapStore, type LegacyMapStore } from "./lib/import-users-store.ts";
import { createSupabase } from "./lib/supabase.ts";

await runMain(async () => {
  const { common, raw } = parseCli(process.argv.slice(2), {
    "no-passwords": { type: "boolean", default: false },
    "auth-backend": { type: "string", default: "rest" },
    kind: { type: "string" },
  });
  const backend = raw["auth-backend"];
  if (backend !== "rest" && backend !== "pg") throw new UsageError("--auth-backend harus rest atau pg");
  if (backend === "pg" && common.target !== "local") {
    throw new GuardError("--auth-backend pg hanya valid dengan --target local (staging/prod wajib GoTrue lewat rest)");
  }
  if (common.batchSize !== 200) console.error("[info] --batch-size diabaikan oleh import-users (akun dibuat satu per satu)");
  assertProdWriteFlags(common, "import-users");
  if (common.requireEmpty && common.target !== "prod") console.error("[info] --require-empty diabaikan oleh import-users (hanya berlaku untuk --target prod)");

  const { run, kind } = openExportRun(common, raw);
  const sb = createSupabase({ target: common.target, confirmRef: common.confirmRef });
  try {
    let port: AuthAdminPort;
    if (backend === "pg") {
      if (!sb.pool) throw new UsageError("--auth-backend pg butuh env SUPABASE_STAGING_DB_URL (Postgres lokal)");
      port = new PgAuthAdmin(sb.pool, common.target);
    } else {
      port = new RestAuthAdmin(sb.admin);
    }
    const store: LegacyMapStore = sb.pool ? new PgMapStore(sb.pool) : new RestMapStore(sb.admin);

    const countAuthUsers = sb.pool ? () => pgCountAuthUsers(sb.pool as NonNullable<typeof sb.pool>) : () => restCountAuthUsers(sb.admin);
    const summary = await runImportUsers(
      { port, store, countAuthUsers },
      {
        run,
        kind,
        target: common.target,
        noPasswords: Boolean(raw["no-passwords"]),
        dryRun: common.dryRun,
        resume: common.resume,
        requireEmpty: common.target === "prod" && common.requireEmpty,
        only: common.only,
        limit: common.limit,
      },
    );
    console.log(JSON.stringify({ runId: run.runId, ...summary }, null, 2));
    return summary.exitCode;
  } finally {
    await sb.close();
  }
});
