/**
 * Uji login hash Argon2id (D1): buat akun uji SINTETIS di Supabase (staging/local Supabase asli) lewat
 * auth.admin.createUser({ password_hash }) untuk KEDUA varian hash prod (m=65536,t=4,p=3 dan m=7168,t=5,p=1),
 * login dengan password uji lewat anon key (harus sukses), password salah (harus ditolak), lalu hapus akun uji.
 * Password uji dibuat acak per-run dan tidak dicetak. Bukan password pengguna asli.
 *
 *   node login-hash-check.ts --target staging --confirm-ref <ref>
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY, SUPABASE_STAGING_REF (opsional).
 * Node >= 24.7 (crypto.argon2Sync). Exit 0 bila semua varian lolos, 1 bila ada yang gagal.
 */
import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

import { parseCli } from "./lib/cli.ts";
import { denyProd } from "./lib/guard.ts";
import { requireEnv } from "./lib/env.ts";
import { EXIT, runMain } from "./lib/exit.ts";
import { createSupabase } from "./lib/supabase.ts";
import { argon2idPhc } from "./lib/transform-fixture.ts";

await runMain(async () => {
  const { common } = parseCli(process.argv.slice(2));
  denyProd(common.target, "login-hash-check"); // membuat akun uji: tidak pernah boleh menyentuh prod
  const sb = createSupabase({ target: common.target, confirmRef: common.confirmRef });
  const env = requireEnv("SUPABASE_ANON_KEY");
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const anon = () => createClient(sb.url, env.SUPABASE_ANON_KEY, opts);
  const variants = [
    { name: "m=65536,t=4,p=3 (11 akun prod)", v: { m: 65536, t: 4, p: 3 } },
    { name: "m=7168,t=5,p=1 (2 akun prod)", v: { m: 7168, t: 5, p: 1 } },
  ];
  let failed = 0;
  const created: string[] = [];
  try {
    for (const [i, { name, v }] of variants.entries()) {
      const password = crypto.randomBytes(12).toString("base64url");
      const email = `login-hash-check-${i}-${crypto.randomBytes(4).toString("hex")}@example.test`;
      const hash = argon2idPhc(password, v, `check-${i}-${email}`);
      const { data, error } = await sb.admin.auth.admin.createUser({ email, email_confirm: true, password_hash: hash, app_metadata: { migrated_from: "login-hash-check" } });
      if (error || !data.user) {
        console.error(`FAIL ${name}: createUser gagal (${error?.status ?? "?"})`);
        failed++;
        continue;
      }
      created.push(data.user.id);
      const ok = await anon().auth.signInWithPassword({ email, password });
      const bad = await anon().auth.signInWithPassword({ email, password: `${password}x` });
      const pass = !ok.error && !!ok.data.session && !!bad.error;
      console.error(`${pass ? "OK  " : "FAIL"} ${name}: login benar=${ok.error ? `ditolak(${ok.error.status})` : "sukses"}, password salah=${bad.error ? "ditolak" : "DITERIMA"}`);
      if (!pass) failed++;
    }
  } finally {
    for (const id of created) await sb.admin.auth.admin.deleteUser(id);
    await sb.close();
  }
  console.log(JSON.stringify({ variants: variants.length, failed, cleaned: created.length }));
  return failed === 0 ? EXIT.OK : EXIT.REJECTS;
});
